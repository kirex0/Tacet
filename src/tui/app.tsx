import { Box, Text, useApp, useInput } from "ink";
import { useEffect, useMemo, useState } from "react";
import type { Card, ChatBlock, ConductorState, GatewayEvent, ModelSettings, ScheduleInfo, ScheduleRun, WorkerInfo } from "../core/types.js";
import { blockLines, wrap } from "./blocks.js";

/** The part of the gateway the TUI needs. An HTTP client can stand in for it later. */
export interface TuiGateway {
  subscribe(listener: (event: GatewayEvent) => void, afterSeq?: number): Promise<() => void>;
  chat(text: string): void;
  clearConversation(): Promise<{ cleared: boolean }>;
  answerCard(cardId: string, answer: { optionId?: string; text?: string }): Promise<void>;
  snapshot(): Promise<{ models: ModelSettings }>;
  listModels(profile: string): Promise<string[]>;
  setModels(change: { conductorModel?: string | null }): Promise<ModelSettings>;
  listSchedules(): ScheduleInfo[];
  listScheduleRuns(name?: string, limit?: number): ScheduleRun[];
  runScheduleNow(name: string): Promise<ScheduleRun>;
  setSchedulePaused(name: string, paused: boolean): Promise<ScheduleInfo>;
  loginLink(): string;
  shutdown(): Promise<void>;
}

type Entry = { who: "you" | "conductor" | "info"; text: string } | { who: "block"; block: ChatBlock };

export interface AppProps {
  gateway: TuiGateway;
  title: string;
  /** Messages to send on start, one after another as typed. */
  initialMessages?: string[];
  /** Opens a URL in the user's browser. */
  openUrl?: (url: string) => void;
}

const WORKER_PANE = 34;

const RUN_STATUS: Record<ScheduleRun["status"], string> = { running: "running", needs_you: "waiting on a card", done: "done", failed: "failed" };

/** "in 40 min", "in 3 hours", or "due now". */
function untilDue(iso: string): string {
  const minutes = Math.ceil((Date.parse(iso) - Date.now()) / 60_000);
  if (minutes <= 0) return "due now";
  if (minutes < 60) return `in ${minutes} min`;
  const hours = Math.round(minutes / 60);
  return hours < 48 ? `in ${hours} hour${hours === 1 ? "" : "s"}` : `in ${Math.round(hours / 24)} days`;
}

const modelLine = (who: string, slot: { profile: string | null; model: string | null }) =>
  `${who}: ${slot.profile ? `${slot.profile}, ${slot.model ?? "the agent's default model"}` : "asks which agent each time"}`;

const stateColor = (worker: WorkerInfo) =>
  worker.waitingOn
    ? "magenta"
    : worker.state === "running" || worker.state === "starting"
      ? "yellow"
      : worker.state === "idle"
        ? "green"
        : worker.state === "failed"
          ? "red"
          : "gray";

export function App({ gateway, title, initialMessages = [], openUrl }: AppProps) {
  const { exit } = useApp();
  const stdout = process.stdout;
  const [size, setSize] = useState({ columns: stdout.columns ?? 100, rows: stdout.rows ?? 30 });
  const [entries, setEntries] = useState<Entry[]>([]);
  const [streaming, setStreaming] = useState("");
  const [workers, setWorkers] = useState<Map<string, WorkerInfo>>(new Map());
  const [cards, setCards] = useState<Card[]>([]);
  const [conductor, setConductor] = useState<ConductorState>("idle");
  const [input, setInput] = useState("");

  const add = (entry: Entry) => setEntries((all) => [...all, entry].slice(-500));

  useEffect(() => {
    const onResize = () => setSize({ columns: stdout.columns ?? 100, rows: stdout.rows ?? 30 });
    stdout.on("resize", onResize);
    return () => void stdout.off("resize", onResize);
  }, [stdout]);

  useEffect(() => {
    const putWorker = (worker: WorkerInfo) => setWorkers((all) => new Map(all).set(worker.id, worker));
    const handle = (event: GatewayEvent) => {
      switch (event.type) {
        case "chat.message":
          setStreaming("");
          add({ who: event.from === "human" ? "you" : "conductor", text: event.text });
          break;
        case "chat.delta":
          setStreaming((text) => text + event.text);
          break;
        case "chat.block":
          add({ who: "block", block: event.block });
          break;
        case "chat.cleared":
          setStreaming("");
          // A new conversation starts on an empty pane. The earlier one is still in the web GUI.
          setEntries([{ who: "info", text: "new conversation · the earlier one is kept in the web GUI (/ui)" }]);
          break;
        case "conductor.state":
          setConductor(event.state);
          break;
        case "worker.started":
          putWorker({ ...event.worker, state: "running" });
          add({ who: "info", text: `worker ${event.worker.id} started on ${event.worker.taskId} (${event.worker.agent}${event.worker.model ? `, ${event.worker.model}` : ""})` });
          break;
        case "gateway.restarted":
          add({ who: "info", text: `Tacet restarted: ${event.workers} open worker(s) and ${event.openCards} open card(s) carried over` });
          break;
        case "worker.recovered":
          putWorker(event.worker);
          add({ who: "info", text: `worker ${event.worker.id} was ${event.how} after a restart` });
          break;
        case "worker.turn_started":
        case "worker.turn_ended":
        case "worker.ended":
          putWorker(event.worker);
          if (event.type === "worker.ended" && event.worker.state === "failed") {
            add({ who: "info", text: `worker ${event.worker.id} failed: ${event.worker.error}` });
          }
          break;
        case "notify.sent":
          if (!event.sent) add({ who: "info", text: `a notification could not be sent: ${event.error}` });
          break;
        case "schedule.ran":
          add({ who: "info", text: `schedule "${event.name}" is due; the conductor has been sent it` });
          break;
        case "pr.changed":
          add({ who: "info", text: `pull request #${event.pr.number} for ${event.pr.task}: ${event.note} (${event.pr.url})` });
          break;
        case "worker.overlap": {
          const other = event.overlaps.at(-1)?.with;
          if (event.fresh.length && other && event.workerId < other) add({ who: "info", text: `workers ${event.workerId} and ${other} have both changed ${event.fresh.slice(0, 4).join(", ")}` });
          break;
        }
        case "worker.review": {
          const status = event.review?.status;
          if (status === "running") add({ who: "info", text: `worker ${event.review!.by} is reviewing worker ${event.workerId}'s changes` });
          if (status === "approved") add({ who: "info", text: `review of worker ${event.workerId}'s changes: approved` });
          if (status === "changes_requested") add({ who: "info", text: `review of worker ${event.workerId}'s changes: changes requested` });
          break;
        }
        case "worker.stuck":
          if (event.stuck?.reason === "repeating") add({ who: "info", text: `worker ${event.workerId} may be stuck: ${event.stuck.detail}` });
          break;
        case "worker.checks": {
          const { status, checks } = event.verification;
          if (status === "passed") add({ who: "info", text: `checks passed on worker ${event.workerId}'s branch` });
          if (status === "failed") add({ who: "info", text: `checks failed on worker ${event.workerId}'s branch: ${checks.filter((c) => !c.passed).map((c) => c.name).join(", ")}` });
          break;
        }
        case "worker.report":
          add({ who: "info", text: `worker ${event.workerId} reported ${event.report.status}` });
          break;
        case "question.asked":
          add({ who: "info", text: `worker ${event.workerId} asked a question (${event.route === "card" ? "card for you" : "sent to the conductor"})` });
          break;
        case "question.answered":
          add({ who: "info", text: `question answered by ${event.by === "human" ? "you" : "the conductor"}: ${event.answer}` });
          break;
        case "rule.changed":
          add({ who: "info", text: `standing rules: ${event.rules.length}` });
          break;
        case "card.raised":
          setCards((all) => [...all, event.card]);
          break;
        case "card.resolved":
          setCards((all) => all.filter((card) => card.id !== event.card.id));
          break;
      }
    };
    let unsubscribe: (() => void) | undefined;
    void gateway.subscribe(handle, 0).then((off) => {
      unsubscribe = off;
      for (const message of initialMessages) gateway.chat(message);
    });
    return () => unsubscribe?.();
  }, [gateway]);

  const card = cards[0];
  const answer = (reply: { optionId?: string; text?: string }) => {
    if (!card) return;
    gateway.answerCard(card.id, reply).catch((error: Error) => add({ who: "info", text: `could not answer: ${error.message}` }));
  };

  useInput((typed, key) => {
    if (key.ctrl && typed === "c") {
      void gateway.shutdown().finally(() => exit());
      return;
    }
    if (key.return) {
      const message = input.trim();
      setInput("");
      if (!message) return;
      const reply = /^\/(?:a|answer)\s+(.+)$/s.exec(message);
      if (message === "/clear") {
        // No confirmation, even mid-turn: Ctrl+C is just as final here.
        gateway
          .clearConversation()
          .then(({ cleared }) => !cleared && add({ who: "info", text: "nothing to clear" }))
          .catch((error: Error) => add({ who: "info", text: `could not clear: ${error.message}` }));
      } else if (message === "/ui") {
        const link = gateway.loginLink();
        openUrl?.(link);
        add({ who: "info", text: `opening the web GUI. If no browser opens, use this one-time link: ${link}` });
      } else if (/^\/models?(\s|$)/.test(message)) {
        const [, who, ...words] = message.split(/\s+/);
        const name = words.join(" ");
        const key = who === "conductor" ? "conductorModel" : undefined;
        if (!who) {
          gateway
            .snapshot()
            .then(({ models }) => {
              add({ who: "info", text: `${modelLine("conductor", models.conductor)}\nworkers run on whatever your agent and workflows are set up to use, unless you name a model for a piece of work or a routing rule does\nchange the conductor's with /model conductor <name>; "default" clears` });
            })
            .catch((error: Error) => add({ who: "info", text: `could not read the models: ${error.message}` }));
        } else if (!key || !name) add({ who: "info", text: "usage: /model, /model conductor <name>; use \"default\" to clear. Workers have no default model: name one for a piece of work in chat." });
        else {
          gateway
            .setModels({ [key]: name.toLowerCase() === "default" ? null : name })
            .then(({ conductor }) => {
              add({ who: "info", text: `the conductor now uses ${conductor.model ?? "the agent's default model"}` });
            })
            .catch((error: Error) => add({ who: "info", text: `could not change the model: ${error.message}` }));
        }
      } else if (/^\/schedules?(\s|$)/.test(message)) {
        const [, first, ...rest] = message.split(/\s+/);
        const action = ["run", "pause", "resume"].includes(first ?? "") ? first : undefined;
        const name = (action ? rest : first ? [first, ...rest] : []).join(" ");
        const tell = (text: string) => add({ who: "info", text });
        const fail = (error: Error) => tell(`${error.message}`);
        if (action && !name) tell(`usage: /schedules ${action} <name>`);
        else if (action === "run") {
          gateway.runScheduleNow(name).then((run) => tell(`schedule "${run.schedule}" is running now; see it with /schedules ${run.schedule}`)).catch(fail);
        } else if (action) {
          gateway.setSchedulePaused(name, action === "pause").then((info) => tell(`schedule "${info.name}" ${info.paused ? "paused" : "resumed"}`)).catch(fail);
        } else if (!name) {
          const all = gateway.listSchedules();
          tell(
            all.length
              ? all.map((s) => `${s.name}: ${s.when} · ${s.paused ? "paused" : s.nextDue ? `next ${untilDue(s.nextDue)}` : "not scheduled"} · last run ${s.lastRunStatus ? RUN_STATUS[s.lastRunStatus] : "none yet"}`).join("\n")
              : "no schedules. Ask the conductor to do something regularly, for example: every weekday at 9, check the open pull requests.",
          );
        } else {
          const all = gateway.listSchedules();
          const found = all.find((s) => s.name.toLowerCase() === name.toLowerCase());
          if (!found) tell(`no schedule named "${name}"`);
          else {
            const runs = gateway.listScheduleRuns(found.name, 5);
            tell(
              runs.length
                ? [`${found.name}: last ${runs.length} run${runs.length === 1 ? "" : "s"}`, ...runs.map((r) => `${new Date(r.startedAt).toLocaleString()} · ${RUN_STATUS[r.status]}${r.error ? ` · ${r.error}` : ""}${r.replies.at(-1) ? `\n  ${r.replies.at(-1)!.slice(0, 300)}` : ""}`)].join("\n")
                : `${found.name} has not run yet. /schedules run ${found.name} starts it now.`,
            );
          }
        }
      } else if (reply) {
        if (!card) add({ who: "info", text: "there is no open card to answer" });
        else answer({ text: reply[1] });
      } else gateway.chat(message);
    } else if (key.backspace || key.delete) {
      setInput((text) => text.slice(0, -1));
    } else if (card && input === "" && /^[1-9]$/.test(typed) && card.options[Number(typed) - 1]) {
      // With an empty input line, a digit answers the card on screen.
      answer({ optionId: card.options[Number(typed) - 1]!.id });
    } else if (typed && !key.ctrl && !key.meta && !key.escape && !key.tab) {
      setInput((text) => text + typed);
    }
  });

  const chatWidth = Math.max(20, size.columns - WORKER_PANE - 6);
  const cardLines = useMemo(() => {
    if (!card) return [];
    const lines = [...wrap(card.title, chatWidth), ...wrap(card.body, chatWidth).slice(0, 5)];
    card.options.forEach((option, index) => lines.push(...wrap(`${index + 1}. ${option.label}`, chatWidth)));
    if (card.recommendation) lines.push(...wrap(`Recommended: ${card.recommendation}`, chatWidth));
    const how = [card.options.length ? "press a number" : "", card.allowText ? "type /a <your answer>" : ""].filter(Boolean).join(" or ");
    lines.push(`${how}${cards.length > 1 ? `   (${cards.length - 1} more waiting)` : ""}`);
    return lines;
  }, [card, cards.length, chatWidth]);

  const chatHeight = Math.max(4, size.rows - 6 - (card ? cardLines.length + 2 : 0));
  const lines = useMemo(() => {
    const all: Array<{ who: Entry["who"]; text: string }> = [];
    const push = (entry: Entry) => {
      if (entry.who === "block") {
        // Drawn from current worker state on every render, so a workers block stays live.
        for (const text of blockLines(entry.block, workers.values(), chatWidth)) all.push({ who: "block", text });
        return;
      }
      const label = entry.who === "info" ? "" : `${entry.who}: `;
      for (const text of wrap(label + entry.text, chatWidth)) all.push({ who: entry.who, text });
    };
    entries.forEach(push);
    if (streaming.trim()) push({ who: "conductor", text: streaming });
    return all.slice(-chatHeight);
  }, [entries, streaming, workers, chatWidth, chatHeight]);

  const list = [...workers.values()];
  const running = list.filter((w) => w.state === "running" || w.state === "starting").length;
  const status = `conductor ${conductor} · ${running} running · ${cards.length} card${cards.length === 1 ? "" : "s"} · /ui opens the browser`;
  // /clear is named only when the line has room for it; the README lists it either way.
  const withClear = `${status} · /clear starts over · /model · /schedules · Ctrl+C quits`;
  const hint = withClear.length + input.length + 6 <= size.columns ? withClear : `${status} · Ctrl+C quits`;

  return (
    <Box flexDirection="column" width={size.columns} height={size.rows - 1}>
      <Box flexGrow={1}>
        <Box flexDirection="column" flexGrow={1} borderStyle="single" paddingX={1}>
          <Text bold>{title}</Text>
          {lines.map((line, index) => (
            <Text key={index} dimColor={line.who === "info"} color={line.who === "you" ? "cyan" : undefined}>
              {line.text || " "}
            </Text>
          ))}
        </Box>
        <Box flexDirection="column" width={WORKER_PANE} borderStyle="single" paddingX={1}>
          <Text bold>Workers</Text>
          {list.length === 0 ? <Text dimColor>none yet</Text> : null}
          {list.slice(-(Math.max(4, size.rows - 7))).map((worker) => (
            <Text key={worker.id} wrap="truncate">
              <Text color={stateColor(worker)}>{(worker.stopping ? "stopping" : worker.waitingOn ? "waiting" : worker.state).padEnd(8)}</Text> {worker.taskId}{" "}
              <Text dimColor>
                {worker.agent} {worker.id}
              </Text>
            </Text>
          ))}
        </Box>
      </Box>
      {card ? (
        <Box flexDirection="column" borderStyle="round" borderColor="magenta" paddingX={1}>
          {cardLines.map((line, index) => (
            <Text key={index} bold={index === 0} dimColor={index === cardLines.length - 1}>
              {line || " "}
            </Text>
          ))}
        </Box>
      ) : null}
      <Box paddingX={1} justifyContent="space-between">
        <Text>
          <Text color="cyan">{"> "}</Text>
          {input}
          <Text inverse> </Text>
        </Text>
        <Text dimColor>{hint}</Text>
      </Box>
    </Box>
  );
}
