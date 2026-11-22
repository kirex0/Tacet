import { useEffect, useMemo, useRef, useState, type FormEvent, type ReactNode } from "react";
import type { Card, Rule, WorkerInfo } from "../../src/core/types.ts";
import { api, useGateway, type Settings, type State } from "./store.ts";

type Tab = "chat" | "board" | "cards" | "rules" | "settings";

const stateLabel = (worker: WorkerInfo) => (worker.waitingOn ? "waiting" : worker.state);

function useAction() {
  const [error, setError] = useState("");
  const run = (work: Promise<unknown>) => {
    setError("");
    work.catch((problem: Error) => setError(problem.message));
  };
  return { error, run };
}

export function App() {
  const { state, settings, connection } = useGateway();
  const [tab, setTab] = useState<Tab>("chat");
  const [selected, setSelected] = useState<string | null>(null);

  useEffect(() => {
    document.title = state.cards.length ? `(${state.cards.length}) Tacet` : "Tacet";
  }, [state.cards.length]);

  if (connection === "signed-out") {
    return (
      <main className="center">
        <h1>Tacet</h1>
        <p>This browser is not signed in.</p>
        <p>
          In the Tacet terminal, type <code>/ui</code> and press Enter. It opens a one-time sign-in link.
        </p>
      </main>
    );
  }
  if (!settings) return <main className="center">{connection === "loading" ? "Connecting…" : "Cannot reach the Tacet gateway. Is it running?"}</main>;

  const tabs: Array<[Tab, string]> = [
    ["chat", "Chat"],
    ["board", "Board"],
    ["cards", `Cards${state.cards.length ? ` (${state.cards.length})` : ""}`],
    ["rules", `Rules${state.rules.length ? ` (${state.rules.length})` : ""}`],
    ["settings", "Settings"],
  ];

  return (
    <div className="app">
      <header>
        <strong className="brand">Tacet</strong>
        <nav>
          {tabs.map(([id, label]) => (
            <button key={id} className={tab === id ? "tab active" : "tab"} onClick={() => setTab(id)}>
              {label}
            </button>
          ))}
        </nav>
        <span className="status">
          <span className={`dot ${connection === "live" ? state.conductor : "failed"}`} />
          {connection === "live" ? `conductor ${state.conductor}${state.conductorTool ? ` · ${state.conductorTool}` : ""}` : "reconnecting…"}
        </span>
      </header>
      {tab === "chat" && <ChatView state={state} selected={selected} onSelect={setSelected} />}
      {tab === "board" && <Board state={state} onOpen={(id) => (setSelected(id), setTab("chat"))} />}
      {tab === "cards" && (
        <section className="page">
          <h2>Cards waiting for you</h2>
          {state.cards.length === 0 && <p className="muted">Nothing needs your attention.</p>}
          {state.cards.map((card) => (
            <CardView key={card.id} card={card} />
          ))}
        </section>
      )}
      {tab === "rules" && <Rules rules={state.rules} settings={settings} />}
      {tab === "settings" && <SettingsView settings={settings} />}
    </div>
  );
}

function ChatView({ state, selected, onSelect }: { state: State; selected: string | null; onSelect: (id: string | null) => void }) {
  const [text, setText] = useState("");
  const { error, run } = useAction();
  const end = useRef<HTMLDivElement>(null);
  const workers = Object.values(state.workers);
  const tasks = useMemo(() => {
    const byTask = new Map<string, WorkerInfo[]>();
    for (const worker of workers) byTask.set(worker.taskId, [...(byTask.get(worker.taskId) ?? []), worker]);
    return [...byTask.entries()];
  }, [state.workers]);

  // Braces matter: newer browsers return a promise from scrollIntoView, and React would treat a returned value as a cleanup function.
  useEffect(() => {
    end.current?.scrollIntoView({ block: "end" });
  }, [state.lines.length, state.streaming, state.cards.length]);

  const send = (event: FormEvent) => {
    event.preventDefault();
    const message = text.trim();
    if (!message) return;
    setText("");
    run(api("POST", "/chat/messages", { text: message }));
  };

  return (
    <div className="chat-layout">
      <aside className="tasks">
        <h3>Tasks</h3>
        {tasks.length === 0 && <p className="muted">No workers yet. Ask the conductor to start something.</p>}
        {tasks.map(([task, list]) => (
          <div key={task} className="task">
            <div className="task-name">{task}</div>
            {list.map((worker) => (
              <button key={worker.id} className={selected === worker.id ? "worker active" : "worker"} onClick={() => onSelect(selected === worker.id ? null : worker.id)}>
                <span className={`pill ${stateLabel(worker)}`}>{stateLabel(worker)}</span>
                <span>{worker.agent}</span>
                <span className="muted">{worker.id}</span>
              </button>
            ))}
          </div>
        ))}
      </aside>

      <section className="chat">
        <div className="log">
          {state.lines.length === 0 && <p className="muted">Say what you want done. Paste a ticket link, or describe a task.</p>}
          {state.lines.map((line) => (
            <div key={line.seq} className={`line ${line.who}`}>
              {line.who !== "info" && <span className="who">{line.who === "you" ? "You" : "Conductor"}</span>}
              <span className="text">{line.text}</span>
            </div>
          ))}
          {state.streaming.trim() && (
            <div className="line conductor">
              <span className="who">Conductor</span>
              <span className="text">{state.streaming}</span>
            </div>
          )}
          {state.cards.map((card) => (
            <CardView key={card.id} card={card} />
          ))}
          <div ref={end} />
        </div>
        {error && <p className="error">{error}</p>}
        <form className="composer" onSubmit={send}>
          <input value={text} onChange={(e) => setText(e.target.value)} placeholder="Message the conductor" aria-label="Message the conductor" autoFocus />
          {state.conductor === "thinking" && (
            <button type="button" className="quiet" onClick={() => run(api("POST", "/chat/interrupt"))}>
              Interrupt
            </button>
          )}
          <button type="submit" disabled={!text.trim()}>
            Send
          </button>
        </form>
      </section>

      <aside className="context">
        {selected && state.workers[selected] ? (
          <WorkerPanel worker={state.workers[selected]} tools={state.tools[selected] ?? []} onClose={() => onSelect(null)} />
        ) : (
          <>
            <h3>Details</h3>
            <p className="muted">Select a worker to see what it is doing, message it or stop it.</p>
          </>
        )}
      </aside>
    </div>
  );
}

function WorkerPanel({ worker, tools, onClose }: { worker: WorkerInfo; tools: State["tools"][string]; onClose: () => void }) {
  const [output, setOutput] = useState("");
  const [text, setText] = useState("");
  const { error, run } = useAction();
  const open = worker.state !== "stopped" && worker.state !== "failed";

  // The transcript is fetched, not streamed: refresh it whenever the worker's state or turn changes.
  useEffect(() => {
    let current = true;
    api<{ recentOutput: string }>("GET", `/workers/${worker.id}`)
      .then((read) => current && setOutput(read.recentOutput))
      .catch(() => {});
    return () => {
      current = false;
    };
  }, [worker.id, worker.state, worker.turns, worker.lastReport?.at]);

  const send = (event: FormEvent) => {
    event.preventDefault();
    const message = text.trim();
    if (!message) return;
    setText("");
    run(api("POST", `/workers/${worker.id}/messages`, { text: message }));
  };

  return (
    <>
      <div className="panel-head">
        <h3>
          Worker {worker.id} <span className={`pill ${stateLabel(worker)}`}>{stateLabel(worker)}</span>
        </h3>
        <button className="quiet" onClick={onClose} aria-label="Close details">
          Close
        </button>
      </div>
      <dl>
        <Row name="Task">{worker.taskId}</Row>
        <Row name="Agent">
          {worker.agent}
          {worker.model ? ` · ${worker.model}` : ""}
        </Row>
        {worker.workspaceRemoved ? (
          <Row name="Branch">removed when the worker stopped, because it made no changes</Row>
        ) : (
          <>
            <Row name="Branch">{worker.branch ?? "main checkout (no worktree)"}</Row>
            <Row name="Folder">
              <code>{worker.cwd}</code>
            </Row>
          </>
        )}
        {worker.tags.length > 0 && <Row name="Tags">{worker.tags.join(", ")}</Row>}
        <Row name="Turns">{worker.turns}</Row>
        {worker.usage?.contextSize ? (
          <Row name="Context">
            {Math.round(((worker.usage.contextUsed ?? 0) / worker.usage.contextSize) * 100)}% of {worker.usage.contextSize.toLocaleString()} tokens
          </Row>
        ) : null}
        {worker.usage?.cost && (
          <Row name="Cost">
            {worker.usage.cost.amount} {worker.usage.cost.currency}
          </Row>
        )}
        {worker.error && <Row name="Error">{worker.error}</Row>}
      </dl>
      {worker.lastReport && (
        <>
          <h4>Latest report · {worker.lastReport.status}</h4>
          <p className="report">{worker.lastReport.summary}</p>
        </>
      )}
      {tools.length > 0 && (
        <>
          <h4>Recent tool calls</h4>
          <ul className="tools">
            {tools.map((tool) => (
              <li key={tool.id}>
                {tool.title} <span className="muted">{tool.status}</span>
              </li>
            ))}
          </ul>
        </>
      )}
      {output && (
        <>
          <h4>Recent output</h4>
          <pre className="output">{output}</pre>
        </>
      )}
      {error && <p className="error">{error}</p>}
      {open && (
        <form className="composer stacked" onSubmit={send}>
          <input value={text} onChange={(e) => setText(e.target.value)} placeholder="Message this worker" aria-label="Message this worker" />
          <div className="actions">
            <button type="submit" disabled={!text.trim()}>
              Send
            </button>
            <button type="button" className="danger" onClick={() => run(api("POST", `/workers/${worker.id}/stop`))}>
              Stop worker
            </button>
          </div>
        </form>
      )}
    </>
  );
}

const Row = ({ name, children }: { name: string; children: ReactNode }) => (
  <>
    <dt>{name}</dt>
    <dd>{children}</dd>
  </>
);

function CardView({ card }: { card: Card }) {
  const [text, setText] = useState("");
  const { error, run } = useAction();
  const answer = (reply: { optionId?: string; text?: string }) => run(api("POST", `/cards/${card.id}/answer`, reply));
  return (
    <div className="card" role="group" aria-label={card.title}>
      <div className="card-kind">{card.kind.replace("_", " ")}</div>
      <div className="card-title">{card.title}</div>
      {card.body && <p>{card.body}</p>}
      {card.recommendation && <p className="muted">Recommended: {card.recommendation}</p>}
      <div className="actions">
        {card.options.map((option) => (
          <button key={option.id} onClick={() => answer({ optionId: option.id })}>
            {option.label}
          </button>
        ))}
      </div>
      {card.allowText && (
        <form
          className="composer"
          onSubmit={(event) => {
            event.preventDefault();
            if (text.trim()) answer({ text: text.trim() });
          }}
        >
          <input value={text} onChange={(e) => setText(e.target.value)} placeholder="Or answer in your own words" aria-label="Answer in your own words" />
          <button type="submit" disabled={!text.trim()}>
            Answer
          </button>
        </form>
      )}
      {error && <p className="error">{error}</p>}
    </div>
  );
}

function Board({ state, onOpen }: { state: State; onOpen: (workerId: string) => void }) {
  const workers = Object.values(state.workers);
  const columns: Array<[string, (w: WorkerInfo) => boolean]> = [
    ["Working", (w) => !w.waitingOn && (w.state === "running" || w.state === "starting")],
    ["Waiting on an answer", (w) => Boolean(w.waitingOn)],
    ["Reported, still open", (w) => !w.waitingOn && w.state === "idle"],
    ["Closed", (w) => w.state === "stopped" || w.state === "failed"],
  ];
  return (
    <section className="page">
      <h2>Board</h2>
      {workers.length === 0 && <p className="muted">No work has been started yet.</p>}
      <div className="board">
        {columns.map(([title, match]) => {
          const list = workers.filter(match);
          return (
            <div key={title} className="column">
              <h3>
                {title} <span className="muted">{list.length}</span>
              </h3>
              {list.map((worker) => (
                <button key={worker.id} className="tile" onClick={() => onOpen(worker.id)}>
                  <strong>{worker.taskId}</strong>
                  <span className="muted">
                    {worker.agent} · {worker.id}
                    {worker.state === "failed" ? " · failed" : ""}
                  </span>
                  {worker.lastReport && <span className="tile-report">{worker.lastReport.summary.slice(0, 160)}</span>}
                </button>
              ))}
            </div>
          );
        })}
      </div>
      {state.cards.length > 0 && (
        <p>
          {state.cards.length} card{state.cards.length === 1 ? "" : "s"} waiting for you. Open the Cards tab to answer.
        </p>
      )}
    </section>
  );
}

function Rules({ rules, settings }: { rules: Rule[]; settings: Settings }) {
  const [text, setText] = useState("");
  const [scope, setScope] = useState("all");
  const [agent, setAgent] = useState("");
  const [model, setModel] = useState("");
  const { error, run } = useAction();
  const routing = Boolean(agent || model);

  const add = (event: FormEvent) => {
    event.preventDefault();
    run(
      api("POST", "/rules", { text, scope, kind: routing ? "routing" : "instruction", agent, model }).then(() => {
        setText("");
        setAgent("");
        setModel("");
      }),
    );
  };

  return (
    <section className="page">
      <h2>Standing rules</h2>
      <p className="muted">Tacet adds matching instruction rules to every worker's brief. Routing rules choose the agent and model.</p>
      {rules.length === 0 && <p>No rules yet. Tell the conductor "from now on…", or add one here.</p>}
      {rules.length > 0 && (
        <table>
          <thead>
            <tr>
              <th>Applies to</th>
              <th>Rule</th>
              <th>Routes to</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {rules.map((rule) => (
              <tr key={rule.id}>
                <td>
                  <code>{rule.scope}</code>
                </td>
                <td>{rule.text}</td>
                <td>{rule.kind === "routing" ? [rule.agent, rule.model].filter(Boolean).join(" · ") : ""}</td>
                <td>
                  <button className="quiet" onClick={() => run(api("DELETE", `/rules/${rule.id}`))}>
                    Remove
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      <h3>Add a rule</h3>
      <form className="rule-form" onSubmit={add}>
        <label>
          Rule
          <input value={text} onChange={(e) => setText(e.target.value)} placeholder="Only use Angular Material for UI" required />
        </label>
        <label>
          Applies to
          <input value={scope} onChange={(e) => setScope(e.target.value)} placeholder="all, tag:frontend, agent:kiro, phase:analysis" required />
        </label>
        <label>
          Route to agent (optional)
          <select value={agent} onChange={(e) => setAgent(e.target.value)}>
            <option value="">No routing</option>
            {settings.profiles.map((profile) => (
              <option key={profile.name} value={profile.name}>
                {profile.name}
              </option>
            ))}
          </select>
        </label>
        <label>
          Route to model (optional)
          <input value={model} onChange={(e) => setModel(e.target.value)} placeholder="model id" />
        </label>
        <button type="submit" disabled={!text.trim()}>
          Add rule
        </button>
      </form>
      {error && <p className="error">{error}</p>}
    </section>
  );
}

function SettingsView({ settings }: { settings: Settings }) {
  const [permission, setPermission] = useState(typeof Notification === "undefined" ? "unsupported" : Notification.permission);
  return (
    <section className="page">
      <h2>Settings</h2>
      <dl>
        <Row name="Project">
          <code>{settings.projectRoot}</code>
        </Row>
        <Row name="Conductor runs on">{settings.conductorProfile ?? "none"}</Row>
        <Row name="Default worker agent">{settings.defaultWorkerProfile ?? "ask on a card when several are available"}</Row>
        <Row name="Trust mode">{settings.trustMode}</Row>
        <Row name="Worker limit">{settings.maxWorkers}</Row>
        <Row name="Turn budget">
          {settings.budget.maxTurnsPerDay ? `${settings.budget.maxTurnsPerDay} per day` : "no daily limit"}
          {settings.budget.maxTurnsPerTask ? `, ${settings.budget.maxTurnsPerTask} per task` : ", no per-task limit"}
        </Row>
        <Row name="Always ask you about">{settings.alwaysHuman.map((c) => c.replace(/_/g, " ")).join(", ")}</Row>
      </dl>
      <h3>Agents</h3>
      <table>
        <thead>
          <tr>
            <th>Profile</th>
            <th>Tags</th>
            <th>Detected on this machine</th>
          </tr>
        </thead>
        <tbody>
          {settings.profiles.map((profile) => (
            <tr key={profile.name}>
              <td>{profile.name}</td>
              <td>{profile.tags.join(", ")}</td>
              <td>{profile.available ? "Yes" : "No"}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <h3>Notifications</h3>
      {permission === "granted" && <p>Desktop notifications are on for new cards while this tab is in the background.</p>}
      {permission === "denied" && <p>Notifications are blocked for this site in your browser settings.</p>}
      {permission === "unsupported" && <p>This browser does not support notifications.</p>}
      {permission === "default" && <button onClick={() => void Notification.requestPermission().then(setPermission)}>Turn on notifications for cards</button>}
      <p className="muted">These settings are set when Tacet starts. Editing them here comes in a later milestone.</p>
    </section>
  );
}
