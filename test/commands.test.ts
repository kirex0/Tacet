/**
 * The shared command list, what is offered while typing, and workflows typed as commands.
 */
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import type { AgentAdapter, AgentCommand, AgentSession, StartSessionOptions } from "../src/adapters/adapter.js";
import { COMMANDS, complete, parseCommand, workflowOf, type CompletionContext } from "../src/core/commands.js";
import type { AgentProfile } from "../src/core/types.js";
import { Gateway } from "../src/gateway.js";
import { LocalTokenAuth } from "../src/providers/auth.js";
import { LocalProcessRunner } from "../src/providers/runner.js";
import { MemoryStorage } from "../src/providers/storage.js";

const context = (over: Partial<CompletionContext> = {}): CompletionContext => ({
  surface: "tui",
  workflows: [],
  models: [],
  schedules: [],
  workers: [],
  hasTextCard: false,
  ...over,
});
const labels = (input: string, over: Partial<CompletionContext> = {}) => complete(input, context(over))?.items.map((i) => i.label);

test("a bare slash lists the commands for the surface, then the workflows", () => {
  const flows = [{ name: "review", description: "Review a change" }, { name: "/ship" }];
  const tui = complete("/", context({ surface: "tui", workflows: flows }))!;
  assert.equal(tui.from, 0);
  assert.deepEqual(
    tui.items.map((i) => i.label),
    ["/help", "/clear", "/model", "/schedules", "/theme", "/motion", "/scene", "/stop", "/a", "/ui", "/files", "/copy", "/workers", "/review", "/ship"],
  );
  assert.deepEqual(tui.items.filter((i) => i.group === "Workflows").map((i) => i.detail), ["Review a change", undefined]);
  assert.ok(!labels("/", { surface: "gui" })!.includes("/ui"), "/ui is terminal only");
  assert.ok(!labels("/", { surface: "tui" })!.includes("/dashboard"), "/dashboard is web only");
  assert.deepEqual(labels("/", { surface: "gui" }), ["/help", "/clear", "/model", "/schedules", "/theme", "/motion", "/scene", "/stop", "/a", "/dashboard", "/rules", "/settings"]);
});

test("insert has a trailing space only for commands that take an argument", () => {
  const byLabel = Object.fromEntries(complete("/", context())!.items.map((i) => [i.label, i.insert]));
  assert.equal(byLabel["/clear"], "/clear");
  assert.equal(byLabel["/ui"], "/ui");
  assert.equal(byLabel["/help"], "/help");
  assert.equal(byLabel["/model"], "/model ");
  assert.equal(byLabel["/a"], "/a ");
  const flow = complete("/re", context({ workflows: [{ name: "review" }] }))!.items.find((i) => i.group === "Workflows");
  assert.equal(flow?.insert, "/review ");
});

test("names that start with the text come before names that contain it, case-insensitively", () => {
  // "s" starts schedules, stop and settings (gui); "help" has no s; "dashboard" and "rules" contain one.
  assert.deepEqual(labels("/S", { surface: "gui" }), ["/schedules", "/scene", "/stop", "/settings", "/dashboard", "/rules"]);
  assert.deepEqual(labels("/cl"), ["/clear"]);
  assert.deepEqual(labels("/zzz"), []);
  const mixed = labels("/re", { workflows: [{ name: "resume-work" }, { name: "prereview" }] });
  assert.deepEqual(mixed, ["/resume-work", "/prereview"]);
});

test("a workflow named like a Tacet command or alias is left out", () => {
  const flows = [{ name: "clear" }, { name: "/Model" }, { name: "answer" }, { name: "ui" }, { name: "plan" }, { name: "plan" }];
  const workflows = complete("/", context({ surface: "gui", workflows: flows }))!.items.filter((i) => i.group === "Workflows");
  assert.deepEqual(workflows.map((i) => i.label), ["/plan"], "shadowed names go, and so do repeats");
});

test("/model offers conductor, then default and the catalogue", () => {
  const models = ["opus", "sonnet", "fable"];
  const first = complete("/model ", context({ models }))!;
  assert.equal(first.from, "/model ".length);
  assert.deepEqual(first.items.map((i) => [i.label, i.insert]), [["conductor", "conductor "]]);
  assert.deepEqual(labels("/model co"), ["conductor"]);

  const values = complete("/model conductor ", context({ models }))!;
  assert.equal(values.from, "/model conductor ".length);
  assert.deepEqual(values.items.map((i) => i.label), ["default", "opus", "sonnet", "fable"]);
  assert.ok(values.items.every((i) => i.group === "Values"));
  const typed = complete("/model conductor SON", context({ models }))!;
  assert.equal(typed.from, "/model conductor ".length);
  assert.deepEqual(typed.items.map((i) => i.insert), ["sonnet"]);
  assert.deepEqual(labels("/model conductor d", { models: ["claude-opus"] }), ["default", "claude-opus"]);
  assert.deepEqual(labels("/model nope x"), [], "nothing after a word that is not conductor");
  assert.deepEqual(labels("/models conductor ", { models: ["m"] }), ["default", "m"], "the plural form works");
});

test("/schedules offers the actions, then names, and filters pause and resume", () => {
  const schedules = [{ name: "daily check", paused: false }, { name: "audit", paused: true }, { name: "prs", paused: false }];
  assert.deepEqual(labels("/schedules ", { schedules }), ["run", "pause", "resume", "daily check", "audit", "prs"]);
  assert.deepEqual(labels("/schedule ", { schedules })!.length, 6, "the singular form works");
  assert.deepEqual(complete("/schedules ", context({ schedules }))!.items.slice(0, 3).map((i) => i.insert), ["run ", "pause ", "resume "]);
  assert.deepEqual(labels("/schedules aud", { schedules }), ["audit"], "names narrow with the verbs");
  assert.deepEqual(labels("/schedules a", { schedules }), ["audit", "pause", "daily check"], "prefix, then contains");

  const run = complete("/schedules run ", context({ schedules }))!;
  assert.equal(run.from, "/schedules run ".length);
  assert.deepEqual(run.items.map((i) => i.label), ["daily check", "audit", "prs"]);
  assert.deepEqual(labels("/schedules pause ", { schedules }), ["daily check", "prs"], "paused ones cannot be paused");
  assert.deepEqual(labels("/schedules resume ", { schedules }), ["audit"], "only paused ones can be resumed");
  assert.deepEqual(complete("/schedules resume ", context({ schedules }))!.items[0]!.detail, "paused");

  // A name with a space: the rest of the line is the name, and it is inserted as it is.
  const spaced = complete("/schedules run daily c", context({ schedules }))!;
  assert.equal(spaced.from, "/schedules run ".length);
  assert.deepEqual(spaced.items.map((i) => i.insert), ["daily check"]);
  const bare = complete("/schedules daily c", context({ schedules }))!;
  assert.equal(bare.from, "/schedules ".length);
  assert.deepEqual(bare.items.map((i) => i.insert), ["daily check"]);
});

test("/theme offers each theme and mode, then the modes; /motion and /scene offer their values", () => {
  const themes = [{ id: "tacet", name: "Tacet" }, { id: "forest", name: "Forest" }];
  const list = complete("/theme ", context({ themes }))!;
  assert.equal(list.from, "/theme ".length);
  assert.deepEqual(list.items.map((i) => [i.label, i.insert, i.detail]), [["tacet", "tacet", "Tacet"], ["forest", "forest", "Forest"], ["mode", "mode ", "auto, dark or light"], ["colors", "colors ", "pick colours apart from the theme"]]);
  assert.deepEqual(labels("/theme fo", { themes }), ["forest"]);
  assert.deepEqual(labels("/theme "), ["mode", "colors"], "no themes known yet");
  const colors = complete("/theme colors ", context({ themes }))!;
  assert.equal(colors.from, "/theme colors ".length);
  assert.deepEqual(colors.items.map((i) => i.label), ["theme", "tacet", "forest"]);
  assert.deepEqual(labels("/theme colors fo", { themes }), ["forest"]);
  const modes = complete("/theme mode ", context({ themes }))!;
  assert.equal(modes.from, "/theme mode ".length);
  assert.deepEqual(modes.items.map((i) => i.label), ["auto", "dark", "light"]);
  assert.deepEqual(labels("/theme mode d", { themes }), ["dark"]);
  assert.deepEqual(labels("/motion "), ["off", "calm", "full"]);
  assert.deepEqual(labels("/scene "), ["off", "small", "tall"]);
  assert.deepEqual(labels("/scene t"), ["tall"]);
  for (const surface of ["tui", "gui"] as const) {
    const names = labels("/", { surface })!;
    for (const name of ["/theme", "/motion", "/scene"]) assert.ok(names.includes(name), `${name} on ${surface}`);
  }
});

test("/stop offers open workers, then now after one", () => {
  const workers = [{ id: "w-1", taskId: "T-9", state: "working" }, { id: "w-2", taskId: "T-4", state: "idle" }];
  const list = complete("/stop ", context({ workers }))!;
  assert.equal(list.from, "/stop ".length);
  assert.deepEqual(list.items.map((i) => [i.label, i.insert, i.detail]), [["w-1", "w-1", "T-9 · working"], ["w-2", "w-2", "T-4 · idle"]]);
  assert.deepEqual(labels("/stop t-4", { workers }), ["w-2"], "the task id matches too");
  assert.deepEqual(labels("/stop w", { workers }), ["w-1", "w-2"]);

  const now = complete("/stop w-1 ", context({ workers }))!;
  assert.equal(now.from, "/stop w-1 ".length);
  assert.deepEqual(now.items.map((i) => i.label), ["now"]);
  assert.deepEqual(labels("/stop w-1 no", { workers }), ["now"]);
  assert.deepEqual(labels("/stop w-1 x", { workers }), []);
  assert.deepEqual(labels("/stop ghost ", { workers }), [], "not an open worker");
});

test("commands with free text, screens and workflows give an empty list; unknown ones give nothing", () => {
  for (const input of ["/a ", "/a hello there", "/help ", "/clear ", "/ui ", "/review something"]) {
    const found = complete(input, context({ workflows: [{ name: "review" }] }));
    assert.deepEqual(found?.items, [], input);
  }
  assert.deepEqual(complete("/a hello", context())!.from, 3);
  assert.deepEqual(complete("/dashboard ", context({ surface: "gui" }))?.items, []);
  assert.equal(complete("/dashboard ", context({ surface: "tui" })), undefined, "not a command in the terminal");
  assert.equal(complete("/nonesuch ", context()), undefined);
});

test("nothing is offered without a leading slash or with a newline", () => {
  assert.equal(complete("", context()), undefined);
  assert.equal(complete("hello", context()), undefined);
  assert.equal(complete(" /clear", context()), undefined);
  assert.equal(complete("/model\nconductor ", context()), undefined);
  assert.equal(complete("/a one\ntwo", context()), undefined);
});

test("never more than 50 items", () => {
  const workflows = Array.from({ length: 80 }, (_, i) => ({ name: `flow-${i}` }));
  assert.equal(complete("/", context({ workflows }))!.items.length, 50);
  const models = Array.from({ length: 80 }, (_, i) => `m${i}`);
  assert.equal(complete("/model conductor ", context({ models }))!.items.length, 50);
  const schedules = Array.from({ length: 80 }, (_, i) => ({ name: `s${i}`, paused: false }));
  assert.equal(complete("/schedules ", context({ schedules }))!.items.length, 50);
});

test("parseCommand resolves aliases and plurals for the surface", () => {
  assert.equal(parseCommand("/clear", "tui")?.command.name, "clear");
  assert.deepEqual(parseCommand("/models", "tui")?.command.name, "model");
  assert.deepEqual(parseCommand("/model conductor fable", "gui"), { command: COMMANDS.find((c) => c.name === "model")!, args: "conductor fable" });
  assert.equal(parseCommand("/schedule run x", "tui")?.command.name, "schedules");
  assert.equal(parseCommand("/schedule run x", "tui")?.args, "run x");
  assert.equal(parseCommand("/answer yes please", "gui")?.command.name, "a");
  assert.equal(parseCommand("/ANSWER yes", "gui")?.args, "yes");
  assert.equal(parseCommand("  /a  spaced  ", "tui")?.args, "spaced");
  assert.equal(parseCommand("/a", "tui")?.args, "");
  assert.equal(parseCommand("/ui", "gui"), undefined);
  assert.equal(parseCommand("/dashboard", "tui"), undefined);
  assert.equal(parseCommand("/board", "gui")?.command.name, "dashboard", "the Board's old command opens the Dashboard");
  assert.equal(parseCommand("/board", "tui"), undefined);
  assert.equal(parseCommand("/review", "tui"), undefined);
  assert.equal(parseCommand("hello", "tui"), undefined);
  assert.equal(parseCommand("/", "tui"), undefined);
});

test("workflowOf finds a known workflow at the start, never a Tacet command", () => {
  const flows = [{ name: "review" }, { name: "/ship" }, { name: "clear" }, { name: "pr:open" }];
  assert.deepEqual(workflowOf("/review the auth module", flows), { name: "review", rest: "the auth module" });
  assert.deepEqual(workflowOf("/SHIP", flows), { name: "ship", rest: "" });
  assert.deepEqual(workflowOf("/pr:open  now\nplease", flows), { name: "pr:open", rest: "now\nplease" });
  assert.equal(workflowOf("/clear", flows), undefined, "a Tacet command wins");
  assert.equal(workflowOf("/answer x", [{ name: "answer" }]), undefined, "and so does its alias");
  assert.equal(workflowOf("/unknown thing", flows), undefined);
  assert.equal(workflowOf("review the code", flows), undefined);
  assert.equal(workflowOf("please /review", flows), undefined, "only the first word counts");
});

// ---- the gateway ------------------------------------------------------------

class Session implements AgentSession {
  readonly sessionId = `s-${Math.random().toString(36).slice(2, 8)}`;
  readonly capabilities = { resume: false, needsLogin: false };
  readonly availableModels: string[] = [];
  readonly exited = new Promise<{ code: number | null }>(() => {});
  readonly prompts: string[] = [];
  readonly commands: AgentCommand[];
  constructor(readonly options: StartSessionOptions, adapter: World) {
    this.commands = adapter.commands;
  }
  async prompt(text: string) {
    this.prompts.push(text);
    return { stopReason: "end_turn" };
  }
  async cancel() {}
  async close() {}
}

class World implements AgentAdapter {
  sessions: Session[] = [];
  commands: AgentCommand[] = [{ name: "review", description: "Review a change" }, { name: "/ship" }, { name: "clear" }];
  async start(options: StartSessionOptions) {
    const session = new Session(options, this);
    this.sessions.push(session);
    return session;
  }
  /** What the conductor has been told; the workflow probe's own session is not the conductor. */
  get toldConductor(): string {
    return this.sessions.filter((s) => s.options.profile.name === "boss").flatMap((s) => s.prompts).join("\n");
  }
  get probes(): number {
    return this.sessions.filter((s) => s.options.profile.name === "alpha").length;
  }
}

const profiles: AgentProfile[] = [
  { name: "boss", agent: "boss", command: "x" },
  { name: "alpha", agent: "claude-code", command: "x" },
];
let dir: string;
let world: World;
let auth: LocalTokenAuth;
let gateway: Gateway;
const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const until = async (what: () => boolean, label: string) => {
  for (let i = 0; i < 200 && !what(); i++) await pause(25);
  assert.ok(what(), `timed out waiting for: ${label}`);
};

async function fresh(over: Partial<ConstructorParameters<typeof Gateway>[0]> = {}): Promise<void> {
  await gateway?.shutdown();
  world = new World();
  auth = new LocalTokenAuth();
  gateway = new Gateway({
    auth,
    storage: new MemoryStorage(),
    runner: new LocalProcessRunner(),
    adapter: world,
    profiles,
    projectRoot: dir,
    conductorProfile: "boss",
    defaultWorkerProfile: "alpha",
    availableProfiles: ["boss", "alpha"],
    rulesFile: join(dir, `rules-${Math.random().toString(36).slice(2)}.json`),
    ...over,
  });
  await gateway.listen();
}

before(() => {
  dir = mkdtempSync(join(tmpdir(), "tacet-cmd-"));
});
after(async () => {
  await gateway?.shutdown();
  rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
});

test("chat adds a note when the message starts with a known workflow", async () => {
  await fresh();
  await gateway.workflowCommands(); // fills the cache
  gateway.chat("/review the auth module");
  await until(() => world.toldConductor.includes("/review the auth module"), "the conductor to hear it");
  const told = world.toldConductor;
  assert.match(told, /\[human\] \/review the auth module/);
  assert.match(told, /\[tacet\] this message starts with \/review, one of the human's own claude-code workflows\. Start a worker with command "\/review" and the rest of the message as its brief, unless they clearly mean something else\./);

  gateway.chat("/ship it");
  await until(() => world.toldConductor.includes("/ship it"), "the second message");
  assert.match(world.toldConductor, /starts with \/ship, one of the human's own claude-code workflows/, "a name the agent gave with a slash is normalised");
});

test("chat adds no note for an unknown command, a Tacet command or an ordinary message", async () => {
  await fresh();
  await gateway.workflowCommands();
  gateway.chat("/nonesuch do a thing");
  gateway.chat("/clear the table");
  gateway.chat("please /review this");
  await until(() => world.toldConductor.includes("please /review this"), "the conductor to hear all three");
  const told = world.toldConductor;
  assert.match(told, /\[human\] \/nonesuch do a thing/, "an unknown command is sent as plain text");
  assert.match(told, /\[human\] \/clear the table/);
  assert.doesNotMatch(told, /\[tacet\] this message starts with/, "clear is a Tacet command, even though the agent also has one");
});

test("chat does not wait for the workflow list: with none cached it sends without a note and fetches", async () => {
  await fresh();
  assert.equal(world.probes, 0);
  gateway.chat("/review first");
  await until(() => world.toldConductor.includes("/review first"), "the conductor to hear it");
  assert.doesNotMatch(world.toldConductor, /starts with \/review/);
  await until(() => world.probes === 1, "the background fetch");
  const listed = await gateway.workflowCommands();
  assert.equal(world.probes, 1, "one probe, shared");

  gateway.chat("/review second");
  await until(() => world.toldConductor.includes("/review second"), "the second message");
  assert.match(world.toldConductor, /starts with \/review, one of the human's own claude-code workflows/);
  assert.equal(listed.agent, "claude-code");
});

test("GET /v1/commands lists the workflows and the agent", async () => {
  await fresh();
  const call = async () => {
    const response = await fetch(`${gateway.url}/v1/commands`, { headers: { authorization: `Bearer ${auth.token}` } });
    return { status: response.status, body: (await response.json()) as { ok: boolean; result?: unknown } };
  };
  const got = await call();
  assert.equal(got.status, 200);
  assert.deepEqual(got.body.result, {
    workflows: [
      { name: "review", description: "Review a change", agents: ["alpha", "boss"] },
      { name: "ship", agents: ["alpha", "boss"] },
      { name: "clear", agents: ["alpha", "boss"] },
    ],
    agent: "claude-code",
  });

  const unauthenticated = await fetch(`${gateway.url}/v1/commands`);
  assert.equal(unauthenticated.status, 401);

  // With no default worker (workers in "ask" mode) the conductor's agent is the one asked.
  await fresh({ defaultWorkerProfile: undefined, availableProfiles: ["boss"] });
  const ask = await call();
  assert.equal((ask.body.result as { agent: string }).agent, "boss");
});

test("an agent that cannot be probed gives an empty list, not an error", async () => {
  await fresh();
  world.start = async () => {
    throw new Error("not installed");
  };
  const response = await fetch(`${gateway.url}/v1/commands`, { headers: { authorization: `Bearer ${auth.token}` } });
  assert.equal(response.status, 200);
  assert.deepEqual(((await response.json()) as { result: unknown }).result, { workflows: [], agent: "claude-code" });
});

test("an agent that lists its own \"default\" model does not make default appear twice", () => {
  assert.deepEqual(labels("/model conductor ", { models: ["default", "opus", "sonnet"] }), ["default", "opus", "sonnet"]);
});
