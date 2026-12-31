/**
 * The MCP server the gateway injects into every agent session.
 * It holds no state: each tool call is forwarded to the gateway's loopback endpoint,
 * and the token decides who the caller is and what it may do.
 *
 * TACET_URL, TACET_TOKEN  where and how to reach the gateway
 * TACET_ROLE              "conductor" or "worker": which tools to offer
 */
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";

const url = process.env.TACET_URL;
const token = process.env.TACET_TOKEN;
const role = process.env.TACET_ROLE;
if (!url || !token || (role !== "conductor" && role !== "worker")) {
  console.error("tacet mcp server: TACET_URL, TACET_TOKEN and TACET_ROLE must be set");
  process.exit(2);
}

async function call(tool: string, args: Record<string, unknown>) {
  let text: string;
  let isError = false;
  try {
    const response = await fetch(`${url}/internal/tool`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${token}` },
      body: JSON.stringify({ tool, args }),
    });
    const body = (await response.json()) as { ok: boolean; result?: unknown; error?: string };
    isError = !body.ok;
    text = body.ok ? JSON.stringify(body.result, null, 2) : `Error: ${body.error}`;
  } catch (error) {
    isError = true;
    text = `Error: could not reach the Tacet gateway (${error instanceof Error ? error.message : String(error)})`;
  }
  return { content: [{ type: "text" as const, text }], isError };
}

const mcpField = (who: string) => `MCP servers this ${who} needs, by name from mcp_list. Give only what the task needs; each one adds tools to the ${who}'s context.`;

const server = new McpServer({ name: `tacet-${role}`, version: "0.0.1" });

if (role === "conductor") {
  server.registerTool(
    "worker_start",
    {
      description:
        "Start a worker agent on a task. Returns at once with a worker_id; the worker's report arrives later as a new message. The brief must stand alone: the worker sees nothing of the chat. When the human has rules for you tied to the workflow it runs, they come back as rules_for_this_workflow: follow them.",
      inputSchema: {
        task: z.string().describe("Short task id or title, e.g. a ticket key"),
        brief: z.string().describe("Complete instructions for the worker"),
        profile: z.string().optional().describe("The agent the human named for this work. Only for that: your own choice goes in pick. Omit to let rules, the human's default or Tacet decide"),
        tags: z.array(z.string()).optional().describe('Words for what the work involves, e.g. ["frontend", "angular"]'),
        kind: z.string().optional().describe('What kind of work this is: "frontend", "backend", "tests", "docs", "bugfix" or "refactor". Tacet keeps each agent\'s record by kind and uses it to choose. Omit when none fits.'),
        pick: z
          .object({ profile: z.string(), reason: z.string().optional().describe("A few words, shown to the human") })
          .optional()
          .describe("Your own choice of agent, used only in auto mode and only until Tacet has enough results to compare agents on this kind of work. Choose from what you know of the task, among profiles worker_list does not mark offered: false for the kind."),
        label: z.string().optional().describe('A few words for what this worker builds, such as "Notes API" or "Empty-title check"; at most 40 characters. It is how the human tells workers apart. Omit and Tacet takes the first words of the brief.'),
        phase: z.string().optional().describe('"analysis", "implementation" or "review"'),
        command: z
          .string()
          .optional()
          .describe('A workflow command of the agent to run, such as "/review". The brief becomes its arguments. See workflow_list.'),
        model: z.string().optional().describe('The model to run, as the human said it, such as "fable" or "sonnet". Tacet works out the exact id. Omit unless the human named one.'),
        mcp: z.array(z.string()).optional().describe(mcpField("worker")),
        accept: z
          .array(
            z.object({
              file: z.string().optional().describe('A path, relative to the worker\'s directory, that must exist as a file, such as "docs/plan.md"'),
              changed: z.string().optional().describe('A glob; at least one file the worker changed must match it, such as "src/auth/**"'),
              only: z.array(z.string()).optional().describe('1 to 20 globs; every file the worker changed must match one of them'),
            }),
          )
          .min(1)
          .max(10)
          .optional()
          .describe("What must be true for this task to count as done, checked by Tacet itself when the worker reports done. Each item has exactly one of file, changed or only. Omit unless the project's checks cannot judge the result."),
      },
    },
    (args) => call("worker_start", args),
  );
  server.registerTool(
    "mcp_list",
    {
      description:
        "List the MCP servers the human has set up: name, one-line description, where it runs, status (with the reason when it is not usable), when it is attached on its own, and how many tools it has. Never the tools themselves. Use it to choose what to pass as mcp.",
      inputSchema: {},
    },
    () => call("mcp_list", {}),
  );
  server.registerTool(
    "model_list",
    {
      description: "List the models an agent profile offers, with the conductor's model and the model aliases. Use it when the human asks what is available.",
      inputSchema: { profile: z.string().optional().describe("Agent profile; omit for the default worker agent") },
    },
    (args) => call("model_list", args),
  );
  server.registerTool(
    "workflow_list",
    {
      description: "List the workflow commands (slash commands, skills) an agent profile offers, so one can be passed to worker_start as command.",
      inputSchema: { profile: z.string().optional().describe("Agent profile; omit for the default worker agent") },
    },
    (args) => call("workflow_list", args),
  );
  server.registerTool(
    "worker_list",
    { description: "List every worker with its task, state and latest report, plus the available agent profiles.", inputSchema: {} },
    () => call("worker_list", {}),
  );
  server.registerTool(
    "worker_read",
    {
      description: "Read one worker's state, latest report, recent output and recent tool calls.",
      inputSchema: { worker_id: z.string() },
    },
    (args) => call("worker_read", args),
  );
  server.registerTool(
    "worker_handoff",
    {
      description:
        "Continue a failed or stopped worker's task on another agent. The new worker gets the same task, brief and tools, works in the old worker's worktree and branch when it still exists, and is told to finish and not start over. Stop an open worker first. Returns the new worker_id.",
      inputSchema: {
        worker_id: z.string().describe("The worker that failed or was stopped"),
        profile: z.string().optional().describe("The agent to continue on. It may be the same agent, to retry after the human logged in again. Omit to let Tacet pick another one."),
        note: z.string().optional().describe("Anything the next agent should know, added to the handover"),
      },
    },
    (args) => call("worker_handoff", args),
  );
  server.registerTool(
    "worker_send",
    {
      description: "Send a follow-up message to a worker. It is delivered as the worker's next turn.",
      inputSchema: { worker_id: z.string(), message: z.string() },
    },
    (args) => call("worker_send", args),
  );
  server.registerTool(
    "worker_stop",
    {
      description:
        "Stop a worker and close its session. If it is part-way through a task it first summarises where it got to; that summary and the files it changed arrive later as a report with status \"stopped\".",
      inputSchema: {
        worker_id: z.string(),
        now: z.boolean().optional().describe("Stop at once without asking for a summary. Only when the human asks for that."),
      },
    },
    (args) => call("worker_stop", args),
  );
  server.registerTool(
    "rule_set",
    {
      description:
        "Propose a standing rule. The human confirms it on a card before it is active. Instruction rules are added to the briefs of matching workers; routing rules choose the agent and/or model for matching workers. A rule can be for workers, reviewers or you (when.roles), for work under a workflow command (when.commands), and for files (when.paths).",
      inputSchema: {
        text: z.string().describe("The rule, in the words the human used"),
        when: z
          .object({
            roles: z.array(z.enum(["worker", "reviewer", "conductor"])).optional(),
            tags: z.array(z.string()).optional(),
            phases: z.array(z.string()).optional(),
            agents: z.array(z.string()).optional(),
            paths: z.array(z.string()).optional().describe("Globs matched against the files a worker changed"),
            commands: z.array(z.string()).optional().describe("Workflow commands, such as review"),
          })
          .optional()
          .describe("When the rule applies; every field given must fit. Leave out for every worker and reviewer."),
        title: z.string().optional().describe("A short name for the rule, up to 80 characters"),
        doc: z.string().optional().describe("A file in the project, as a relative path, read as the rule's full text"),
        scope: z.string().optional().describe('Older form of when: "all", "tag:<name>", "agent:<name>" or "phase:<name>"'),
        kind: z.enum(["instruction", "routing", "lesson"]),
        agent: z.string().optional().describe("Routing only: agent profile to use"),
        model: z.string().optional().describe("Routing only: model id to use"),
      },
    },
    (args) => call("rule_set", args),
  );
  server.registerTool("rule_list", { description: "List the active standing rules.", inputSchema: {} }, () => call("rule_list", {}));
  server.registerTool(
    "rule_remove",
    { description: "Propose removing a standing rule. The human confirms on a card.", inputSchema: { rule_id: z.string() } },
    (args) => call("rule_remove", args),
  );
  server.registerTool(
    "question_answer",
    {
      description: "Answer a question a worker asked that was routed to you. Only when the answer is clearly established; otherwise escalate.",
      inputSchema: { question_id: z.string(), answer: z.string() },
    },
    (args) => call("question_answer", args),
  );
  server.registerTool(
    "question_escalate",
    { description: "Pass a worker question to the human as a card. Their answer goes straight to the worker.", inputSchema: { question_id: z.string() } },
    (args) => call("question_escalate", args),
  );
  server.registerTool(
    "card_raise",
    {
      description: "Ask the human a question without blocking. Their answer arrives as a new message.",
      inputSchema: { title: z.string(), body: z.string().optional(), options: z.array(z.string()).optional() },
    },
    (args) => call("card_raise", args),
  );
  server.registerTool(
    "card_withdraw",
    {
      description: "Withdraw a card you raised with card_raise that no longer needs an answer, e.g. the human answered it in the chat.",
      inputSchema: { card_id: z.string() },
    },
    (args) => call("card_withdraw", args),
  );
  server.registerTool(
    "task_contract_set",
    {
      description: "Set the shared contract for a task (API shapes, file ownership, naming). It is added to the brief of every worker started on that task afterwards.",
      inputSchema: { task: z.string(), contract: z.string() },
    },
    (args) => call("task_contract_set", args),
  );
  server.registerTool(
    "ledger_record",
    {
      description:
        "Update your record for a task. Only the fields you pass change; note and rejected are appended. Use it so the state of a task survives a restart or a long conversation.",
      inputSchema: {
        task: z.string(),
        goal: z.string().optional().describe("What the task is for"),
        phase: z.string().optional().describe("Where it stands, e.g. analysis, implementation, review, done"),
        next_step: z.string().optional(),
        note: z.string().optional().describe("One thing worth remembering; appended"),
        rejected: z.string().optional().describe("An approach that was ruled out, and why; appended"),
        contract: z.string().optional().describe("Shared contract for the workers on this task"),
      },
    },
    (args) => call("ledger_record", args),
  );
  server.registerTool(
    "ledger_read",
    { description: "Read your record for one task, or for all tasks when no task is given.", inputSchema: { task: z.string().optional() } },
    (args) => call("ledger_read", args),
  );
  server.registerTool(
    "checks_run",
    {
      description: "Run the project's checks on a worker's branch now and get the real results. Use it to confirm a fix, or before merging work that was changed after it last reported.",
      inputSchema: { worker_id: z.string() },
    },
    (args) => call("checks_run", args),
  );
  server.registerTool(
    "schedule_set",
    {
      description:
        "Have Tacet send you a prompt on a timer, for work the human wants done regularly. The human confirms it on a card. A schedule with the same name is replaced.",
      inputSchema: {
        name: z.string().describe("A short name, such as \"morning PR check\""),
        prompt: z.string().describe("What you should do each time. It must stand alone: you will not remember this conversation."),
        every: z.string().optional().describe('An interval: "30m", "2h", "1d". At least 5 minutes. Give this or "at".'),
        at: z.string().optional().describe('A time of day in local time, "HH:MM". Give this or "every".'),
        days: z.array(z.string()).optional().describe('With "at": the days it runs, from mon, tue, wed, thu, fri, sat, sun. Left out: every day.'),
      },
    },
    (args) => call("schedule_set", args),
  );
  server.registerTool("schedule_list", { description: "List the schedules: when each runs, whether it is paused, when it is next due and how its last run went.", inputSchema: {} }, (args) => call("schedule_list", args));
  server.registerTool(
    "schedule_remove",
    { description: "Remove a schedule by name. Takes effect at once.", inputSchema: { name: z.string() } },
    (args) => call("schedule_remove", args),
  );
  server.registerTool(
    "schedule_pause",
    { description: "Stop a schedule from firing on its timer. Takes effect at once and needs no card. It can still be run by hand.", inputSchema: { name: z.string() } },
    (args) => call("schedule_pause", args),
  );
  server.registerTool(
    "schedule_resume",
    { description: "Let a paused schedule fire again. Runs it missed while paused are not made up. Takes effect at once.", inputSchema: { name: z.string() } },
    (args) => call("schedule_resume", args),
  );
  server.registerTool(
    "schedule_runs",
    {
      description:
        "Recent runs of the schedules, newest first: when each ran, how it ended, what you said then and what the workers it started reported. Use it to answer what a schedule did or found.",
      inputSchema: {
        name: z.string().optional().describe("Only this schedule. Left out: all of them."),
        limit: z.number().int().optional().describe("How many runs. Default 5, at most 20."),
      },
    },
    (args) => call("schedule_runs", args),
  );
  server.registerTool(
    "pr_open",
    {
      description:
        "Open a pull request for a task's integration branch. The human is asked on a card first; it is opened when they agree. Afterwards Tacet watches its checks and comments and tells you what happens.",
      inputSchema: {
        task: z.string(),
        title: z.string(),
        body: z.string().optional().describe("What changed and why, and how it was checked, for a reviewer who has not seen this chat"),
        base: z.string().optional().describe("Branch to merge into. Default: the repository's default branch."),
      },
    },
    (args) => call("pr_open", args),
  );
  server.registerTool(
    "task_land",
    {
      description:
        "Merge a task's integration branch into the branch the human has checked out in their project folder. The human is asked on a card first, and the folder changes only if they agree. Tacet refuses, in words, when it cannot be done cleanly: the folder is not on a branch, is mid-merge, has uncommitted changes to tracked files, or a worker on the task still holds unmerged changes. It never pushes. You are told when it is done or why it was not.",
      inputSchema: { task: z.string() },
    },
    (args) => call("task_land", args),
  );
  server.registerTool(
    "pr_update",
    {
      description: "Push a task's integration branch again, so fixes merged since the pull request was opened appear in it.",
      inputSchema: { task: z.string() },
    },
    (args) => call("pr_update", args),
  );
  server.registerTool(
    "pr_status",
    {
      description: "Read where a task's pull request stands now: open or merged, each check, and comments.",
      inputSchema: { task: z.string() },
    },
    (args) => call("pr_status", args),
  );
  server.registerTool(
    "review_start",
    {
      description:
        "Start an independent review of a worker's finished changes. A second agent with none of the worker's context reads the changes and reports a verdict (approve or request changes) with findings. Returns at once; the review arrives later as a report.",
      inputSchema: {
        worker_id: z.string().describe("The worker whose changes are reviewed. It must be idle or stopped."),
        focus: z.string().optional().describe("Anything the reviewer should look at especially"),
        profile: z.string().optional().describe("Agent profile for the reviewer. Default: the project's review agent, else the same agent as the worker."),
        model: z.string().optional().describe('The model the reviewer runs, as the human said it, such as "sonnet". Omit unless the human named one.'),
        mcp: z.array(z.string()).optional().describe(mcpField("reviewer")),
      },
    },
    (args) => call("review_start", args),
  );
  server.registerTool(
    "task_merge",
    {
      description: "Commit the changes of an idle worker and merge its branch into the integration branch of its task. Reports conflicting files instead of merging when there is a conflict. The result says which branch holds the work and whether it is in the human's branch yet; it is not until task_land or a pull request puts it there.",
      inputSchema: { worker_id: z.string() },
    },
    (args) => call("task_merge", args),
  );
  server.registerTool(
    "chat_block",
    {
      description:
        "Attach a structured block to your reply: a live worker list, a plan checklist, a summary of changed files, a link, a small table, an artifact with its preview, or a mockup card. It is shown under the reply of the turn you call it in. At most 4 per turn.",
      inputSchema: {
        type: z.enum(["workers", "plan", "changes", "link", "table", "artifact", "mockup"]),
        data: z
          .record(z.string(), z.unknown())
          .describe(
            'workers: { task, title? }. changes: { worker_id } or { task }. plan: { title?, items: [{ text, status: "done" | "doing" | "todo" }] }, 1 to 12 items. link: { title, url, source?, state? }. table: { title?, columns: string[], rows: string[][] }, 2 to 6 columns and 1 to 20 rows. artifact: { worker_id, file_id }, a file or diagram a worker made or declared, shown with a preview (an HTML file is drawn as a page); the worker gives you the file_id its artifact call returned. mockup: { worker_id, title, device? }, a card for the UI mockup a worker is making; it shows the mockup being drawn, then the page, then each revision. title is at most 80 characters; device is "desktop" (default), "tablet" or "phone".',
          ),
      },
    },
    (args) => call("chat_block", args),
  );
} else {
  server.registerTool(
    "ask",
    {
      description:
        "Ask for a decision the task does not give you, instead of guessing. After calling it, end your turn; the answer arrives as your next message.",
      inputSchema: {
        question: z.string(),
        category: z
          .enum(["acceptance_criteria", "scope", "destructive", "spend_or_publish", "other"])
          .optional()
          .describe("What kind of decision this is"),
        options: z.array(z.string()).optional().describe("Possible answers, if you can name them"),
        recommendation: z.string().optional().describe("What you would choose and why"),
      },
    },
    (args) => call("ask", args),
  );
  server.registerTool(
    "lesson",
    {
      description:
        "Record one thing you found out about this project that the next worker would otherwise have to find out again: how its tests are really run, an unwritten convention, a trap. One sentence, about the project and not about your task. The human decides whether it is kept.",
      inputSchema: {
        text: z.string().describe("The fact, in one sentence"),
        applies_to: z.string().optional().describe('Only for workers with this tag, for example "frontend". Leave out if it applies to everyone.'),
      },
    },
    (args) => call("lesson", args),
  );
  server.registerTool(
    "rule_read",
    {
      description: "Read one of the human's standing rules in full, with the file it points to, when your brief names it. Give its id or its title.",
      inputSchema: { rule: z.string().describe("The rule's id or title") },
    },
    (args) => call("rule_read", args),
  );
  // Offered when the gateway asks for it, which it does for every worker it starts.
  if (process.env.TACET_ARTIFACTS === "1") {
    server.registerTool(
      "artifact",
      {
        description:
          "Optional. Point the human at something you made that is worth reading, such as a plan, a spec or a diagram, so it is shown to them with a title. Give either path (a file in your working directory, or an absolute path) or content with name (text of at most 1 MB for output that has no file, such as a Mermaid diagram). Files you create or change are listed for the human anyway; this only picks one out. Returns file_id.",
        inputSchema: {
          title: z.string().describe("What it is, in a few words"),
          path: z.string().optional().describe("A file that exists, relative to your working directory or absolute"),
          content: z.string().optional().describe("The text itself, when there is no file. Needs name."),
          name: z.string().optional().describe('A file name for the content, such as "flow.mmd". No folder.'),
          description: z.string().optional().describe("One sentence on what to look at"),
        },
      },
      (args) => call("artifact", args),
    );
  }
  server.registerTool(
    "report",
    {
      description:
        'Report to the conductor. Call once with status "done" or "blocked" when you finish or cannot continue, then end your turn. Status "progress" is for interim notes.',
      inputSchema: {
        summary: z.string().describe("What you did and found, in a few sentences"),
        status: z.enum(["done", "blocked", "progress"]).optional(),
      },
    },
    (args) => call("report", args),
  );
}

await server.connect(new StdioServerTransport());
