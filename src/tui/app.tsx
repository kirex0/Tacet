import { Box, Text, useApp, useInput } from "ink";
import { useEffect, useMemo, useState } from "react";
import type { ConductorState, GatewayEvent, WorkerInfo } from "../core/types.js";

/** The part of the gateway the TUI needs. An HTTP client can stand in for it later. */
export interface TuiGateway {
  subscribe(listener: (event: GatewayEvent) => void, afterSeq?: number): Promise<() => void>;
  chat(text: string): void;
  shutdown(): Promise<void>;
}

interface Entry {
  who: "you" | "conductor" | "info";
  text: string;
}

export interface AppProps {
  gateway: TuiGateway;
  title: string;
  /** Messages to send on start, one after another as typed. */
  initialMessages?: string[];
}

const WORKER_PANE = 34;

function wrap(text: string, width: number): string[] {
  const lines: string[] = [];
  for (const paragraph of text.split("\n")) {
    let line = "";
    for (const word of paragraph.split(" ")) {
      if (line && line.length + 1 + word.length > width) {
        lines.push(line);
        line = "";
      }
      line = line ? `${line} ${word}` : word;
      while (line.length > width) {
        lines.push(line.slice(0, width));
        line = line.slice(width);
      }
    }
    lines.push(line);
  }
  return lines;
}

const stateColor = (state: WorkerInfo["state"]) =>
  state === "running" || state === "starting" ? "yellow" : state === "idle" ? "green" : state === "failed" ? "red" : "gray";

export function App({ gateway, title, initialMessages = [] }: AppProps) {
  const { exit } = useApp();
  const stdout = process.stdout;
  const [size, setSize] = useState({ columns: stdout.columns ?? 100, rows: stdout.rows ?? 30 });
  const [entries, setEntries] = useState<Entry[]>([]);
  const [streaming, setStreaming] = useState("");
  const [workers, setWorkers] = useState<Map<string, WorkerInfo>>(new Map());
  const [conductor, setConductor] = useState<ConductorState>("idle");
  const [input, setInput] = useState("");

  useEffect(() => {
    const onResize = () => setSize({ columns: stdout.columns ?? 100, rows: stdout.rows ?? 30 });
    stdout.on("resize", onResize);
    return () => void stdout.off("resize", onResize);
  }, [stdout]);

  useEffect(() => {
    const add = (entry: Entry) => setEntries((all) => [...all, entry].slice(-500));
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
        case "conductor.state":
          setConductor(event.state);
          break;
        case "worker.started":
          putWorker({ ...event.worker, state: "running" });
          add({ who: "info", text: `worker ${event.worker.id} started on ${event.worker.taskId} (${event.worker.agent})` });
          break;
        case "worker.turn_ended":
        case "worker.ended":
          putWorker(event.worker);
          if (event.type === "worker.ended" && event.worker.state === "failed") {
            add({ who: "info", text: `worker ${event.worker.id} failed: ${event.worker.error}` });
          }
          break;
        case "worker.report":
          add({ who: "info", text: `worker ${event.workerId} reported ${event.report.status}` });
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

  useInput((typed, key) => {
    if (key.ctrl && typed === "c") {
      void gateway.shutdown().finally(() => exit());
      return;
    }
    if (key.return) {
      const message = input.trim();
      if (message) gateway.chat(message);
      setInput("");
    } else if (key.backspace || key.delete) {
      setInput((text) => text.slice(0, -1));
    } else if (typed && !key.ctrl && !key.meta && !key.escape && !key.tab) {
      setInput((text) => text + typed);
    }
  });

  const chatWidth = Math.max(20, size.columns - WORKER_PANE - 6);
  const chatHeight = Math.max(4, size.rows - 6);
  const lines = useMemo(() => {
    const all: Array<{ who: Entry["who"]; text: string; first: boolean }> = [];
    const push = (entry: Entry) => {
      const label = entry.who === "info" ? "" : `${entry.who}: `;
      wrap(label + entry.text, chatWidth).forEach((text, index) => all.push({ who: entry.who, text, first: index === 0 }));
    };
    entries.forEach(push);
    if (streaming.trim()) push({ who: "conductor", text: streaming });
    return all.slice(-chatHeight);
  }, [entries, streaming, chatWidth, chatHeight]);

  const list = [...workers.values()];
  const running = list.filter((w) => w.state === "running" || w.state === "starting").length;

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
          {list.slice(-(chatHeight - 1)).map((worker) => (
            <Text key={worker.id} wrap="truncate">
              <Text color={stateColor(worker.state)}>{worker.state.padEnd(8)}</Text> {worker.taskId} <Text dimColor>{worker.agent} {worker.id}</Text>
            </Text>
          ))}
        </Box>
      </Box>
      <Box paddingX={1} justifyContent="space-between">
        <Text>
          <Text color="cyan">{"> "}</Text>
          {input}
          <Text inverse> </Text>
        </Text>
        <Text dimColor>
          conductor {conductor} · {running} running · Ctrl+C quits
        </Text>
      </Box>
    </Box>
  );
}
