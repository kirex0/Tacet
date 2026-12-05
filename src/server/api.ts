import { createReadStream, existsSync, statSync } from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import { extname, join, normalize, sep } from "node:path";
import type { Actor, ModelChoice, Rule } from "../core/types.js";
import { contentTypeOf } from "../files/kinds.js";
import type { Gateway } from "../gateway.js";
import type { Principal } from "../providers/auth.js";
import { HostedAuth } from "../providers/hosted-auth.js";
import { COMPANY_RULE_FIXED } from "../rules/store.js";
import { bearerFrom, cookieFrom, SESSION_COOKIE } from "./credentials.js";
import { readJson, sendJson, type RouteHandler } from "./http.js";
import { handleLogin, isLoginRoute } from "./login.js";
import { handleSession, pagePolicy } from "./session.js";
import type { ServerSettings } from "./settings.js";

/** Which listener an API serves: the loopback one, or the public one of hosted mode with its settings. */
export type ApiAccess = { kind: "local" } | { kind: "public"; settings: ServerSettings };

/**
 * Browsers scope cookies by host, not port, so two gateways on one machine would overwrite
 * each other's session cookie. Naming the cookie after the port keeps them apart.
 */
const cookieName = (req: IncomingMessage) => `tacet_session_${/:(\d+)$/.exec(req.headers.host ?? "")?.[1] ?? "0"}`;
const MIME: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".svg": "image/svg+xml",
  ".json": "application/json",
  ".map": "application/json",
  ".ico": "image/x-icon",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
};

const text = (value: unknown, name: string): string => {
  if (typeof value !== "string" || !value.trim()) throw new HttpError(400, `"${name}" must be a non-empty string`);
  return value.trim();
};

class HttpError extends Error {
  constructor(readonly status: number, message: string) {
    super(message);
  }
}

function tokenFrom(req: IncomingMessage): string | undefined {
  return bearerFrom(req) ?? cookieFrom(req, cookieName(req));
}

const META_LOCAL = { api: 1, mode: "local" };

/**
 * The public API under /v1 and the built GUI. Both front ends use only this.
 *
 * Protection, given that the server is loopback-only:
 * - every /v1 request needs the session cookie or a bearer token;
 * - the Host header must be a loopback name, which blocks DNS-rebinding;
 * - a request that carries an Origin must come from this server's own origin, which blocks other sites.
 */
export function createApi(gateway: Gateway, staticDir: string, access: ApiAccess = { kind: "local" }): RouteHandler {
  if (access.kind === "public") return createPublicApi(gateway, staticDir, access.settings);
  const isLoopbackHost = (host: string | undefined) => /^(127\.0\.0\.1|localhost|\[::1\])(:\d+)?$/.test(host ?? "");

  return async (req, res, url) => {
    const path = url.pathname;
    if (!isLoopbackHost(req.headers.host)) {
      sendJson(res, 403, { ok: false, error: "unexpected Host header" });
      return true;
    }
    const origin = req.headers.origin;
    if (origin && origin !== `http://${req.headers.host}`) {
      sendJson(res, 403, { ok: false, error: "cross-origin requests are not accepted" });
      return true;
    }

    // One-time sign-in link: trades a short-lived code for the session cookie.
    const auth = /^\/auth\/([a-f0-9]+)$/.exec(path);
    if (auth && req.method === "GET") {
      const token = gateway.redeemLoginCode(auth[1]!);
      if (!token) {
        res.writeHead(403, { "content-type": "text/plain; charset=utf-8" });
        res.end("This sign-in link has expired or was already used. Get a new one with /ui in the Tacet terminal.");
        return true;
      }
      res.writeHead(302, {
        location: "/",
        "set-cookie": `${cookieName(req)}=${encodeURIComponent(token)}; HttpOnly; SameSite=Strict; Path=/`,
        "cache-control": "no-store",
      });
      res.end();
      return true;
    }

    if (path === "/v1/meta" && req.method === "GET") {
      sendJson(res, 200, { ok: true, result: META_LOCAL });
      return true;
    }

    if (path.startsWith("/v1/")) {
      try {
        const principal = await gateway.authenticate(tokenFrom(req));
        if (!principal) throw new HttpError(401, "not signed in");
        await route(gateway, req, res, url, principal);
      } catch (error) {
        const status = error instanceof HttpError ? error.status : 400;
        if (!res.headersSent) sendJson(res, status, { ok: false, error: error instanceof Error ? error.message : String(error) });
      }
      return true;
    }

    if (req.method === "GET") return serveStatic(staticDir, path, res);
    return false;
  };
}

/**
 * The public listener of hosted mode. Every request passes these checks in this order:
 * health, Host, base path, Origin, then for /v1 the credentials, the sign-in and the machine-only routes.
 * The local token is never accepted here: the gateway checks credentials with its public provider.
 */
function createPublicApi(gateway: Gateway, staticDir: string, settings: ServerSettings): RouteHandler {
  const base = settings.basePath;
  const policy = pagePolicy(settings);
  // The sign-in routes need the provider that mints Tacet's own tokens; with another provider they are not offered.
  const hosted = gateway.publicAuth instanceof HostedAuth ? gateway.publicAuth : undefined;
  const login = hosted !== undefined && settings.login !== undefined;
  const signInUrl = settings.signInUrl ?? (login ? `${settings.publicUrl}/auth/login` : undefined);
  const meta = {
    api: 1,
    mode: "hosted",
    signIn: {
      tokens: settings.issuers.length > 0,
      passes: settings.serverKeyHashes.length > 0,
      login,
      ...(signInUrl ? { signInUrl } : {}),
    },
    frameAncestors: settings.frameAncestors,
  };
  const fail = (res: ServerResponse, status: number, error: string) => sendJson(res, status, { ok: false, error });

  return async (req, res, url) => {
    const method = req.method ?? "GET";

    // 1. Health: load balancers probe by address, so this comes before the Host check.
    if (method === "GET" && url.pathname === `${base}/healthz`) {
      res.writeHead(200, { "content-type": "text/plain", "cache-control": "no-store" });
      res.end("ok");
      return true;
    }

    // 2. Host: only the names in the settings, which blocks DNS rebinding.
    if (!settings.hosts.includes((req.headers.host ?? "").toLowerCase())) {
      fail(res, 403, "unexpected Host header");
      return true;
    }

    // 3. Base path: everything public sits under it. The rest of the pipeline sees the path without it.
    if (base && url.pathname !== base && !url.pathname.startsWith(`${base}/`)) return false;
    const inner = new URL(url.href);
    inner.pathname = url.pathname.slice(base.length) || "/";
    const path = inner.pathname;
    // The internal tool endpoints live on the loopback listener only; here they are not found, by any method or spelling.
    if (path.split("/").find(Boolean) === "internal") {
      fail(res, 404, "not found");
      return true;
    }

    // 4. Origin: Tacet's own, or a site allowed to call with a bearer token. Those get headers naming that site, never cookies.
    const origin = req.headers.origin;
    if (origin !== undefined && origin !== settings.origin) {
      if (!settings.allowedOrigins.includes(origin)) {
        fail(res, 403, "cross-origin requests are not accepted");
        return true;
      }
      res.setHeader("access-control-allow-origin", origin);
      res.setHeader("vary", "Origin");
      res.setHeader("access-control-expose-headers", "x-tacet-truncated");
      if (method === "OPTIONS") {
        res.writeHead(204, {
          "access-control-allow-methods": "GET, POST, PUT, DELETE",
          "access-control-allow-headers": "authorization, content-type, last-event-id",
          "access-control-max-age": "600",
        });
        res.end();
        return true;
      }
    }

    // Sign-in routes: /auth/<code>, POST /v1/passes, POST /v1/session/end, and with login settings GET /auth/login
    // and GET /auth/callback. They read the path by its segments, as `routeOf` does.
    if (hosted && (await handleSession(gateway, hosted, settings, req, res, path))) return true;
    if (login && hosted && (await handleLogin(gateway, hosted, settings, req, res, path, inner))) return true;
    if (!login && isLoginRoute(method, path)) {
      fail(res, 404, "not found");
      return true;
    }

    // 5. Discovery, with no sign-in.
    if (method === "GET" && path === "/v1/meta") {
      sendJson(res, 200, { ok: true, result: meta });
      return true;
    }

    if (path.startsWith("/v1/")) {
      try {
        // 6. Credentials: a bearer header, else the session cookie. Browsers send cookies on their own,
        // so a cookie counts only from Tacet's own origin, and for a write only when that Origin is present.
        let token = bearerFrom(req);
        if (token === undefined) {
          token = cookieFrom(req, SESSION_COOKIE);
          const ownOrigin = origin === settings.origin;
          const read = method === "GET" || method === "HEAD";
          if (token !== undefined && (origin !== undefined ? !ownOrigin : !read)) {
            throw new HttpError(403, "a request signed in by cookie must carry this site's own Origin header");
          }
        }
        // 7. Sign-in, with the public provider only. A good token for someone the settings do not let in is told so.
        let principal: Principal | null;
        let expiresAt: number | undefined;
        if (hosted) {
          const verdict = await hosted.check(token);
          if (!verdict.ok) throw verdict.reason === "not_allowed" ? new HttpError(403, "not allowed to use this Tacet") : new HttpError(401, "not signed in");
          ({ principal, expiresAt } = verdict);
        } else principal = await gateway.authenticate(token, "public");
        if (!principal) throw new HttpError(401, "not signed in");
        // 8. Routes for other `tacet` commands on the same machine.
        // Decided on the key `route` itself dispatches on, so no spelling of the path (`/v1/shutdown/`, `/v1//shutdown`) slips past.
        if (MACHINE_ONLY.has(routeOf(method, path).key)) throw new HttpError(403, "only available on this machine");
        // 9. The API itself.
        await route(gateway, req, res, inner, principal, expiresAt);
      } catch (error) {
        const status = error instanceof HttpError ? error.status : 400;
        if (!res.headersSent) fail(res, status, error instanceof Error ? error.message : String(error));
      }
      return true;
    }

    if (method === "GET") return serveStatic(staticDir, path, res, policy);
    return false;
  };
}

/**
 * What `route` dispatches on for a /v1 path: the segments after `v1`, empty ones dropped, and the key that
 * names the route, with every second segment as `:id`. Every check on which route a request reaches uses this.
 */
function routeOf(method: string, pathname: string): { parts: string[]; key: string } {
  const parts = pathname.split("/").filter(Boolean).slice(1);
  return { parts, key: `${method} /${parts.map((p, i) => (i % 2 === 1 ? ":id" : p)).join("/")}` };
}

/** Routes for other `tacet` commands on the same machine, which the public listener refuses. */
const MACHINE_ONLY = new Set(["POST /login-link", "POST /shutdown", "POST /conductor/:id"]);

/**
 * A site token accepted inside the clock allowance may already be past its expiry; its stream gets this
 * long rather than being closed at once.
 */
const STREAM_GRACE_MS = 60_000;
/** The longest delay a Node timer takes; a longer one would fire at once. */
const MAX_TIMER_MS = 2_147_483_647;

/** Calls `then` at the time `at` (ms since the epoch), however far off. Returns what cancels it. */
function at(time: number, then: () => void): () => void {
  let timer: NodeJS.Timeout;
  const wait = () => {
    const left = time - Date.now();
    if (left <= 0) return then();
    timer = setTimeout(wait, Math.min(left, MAX_TIMER_MS));
  };
  wait();
  return () => clearTimeout(timer);
}

/**
 * `principal` is who is asking, as the listener's sign-in found it. `expiresAt` (ms), given on the public
 * listener, is when the token the request came with expires: an event stream is ended then.
 */
async function route(gateway: Gateway, req: IncomingMessage, res: ServerResponse, url: URL, principal: Principal, expiresAt?: number): Promise<void> {
  const actor: Actor = { userId: principal.userId, ...(principal.name ? { name: principal.name } : {}) };
  const method = req.method ?? "GET";
  const { parts, key } = routeOf(method, url.pathname);
  const id = parts[1] ?? "";
  const ok = (result: unknown = {}) => sendJson(res, 200, { ok: true, result });

  switch (key) {
    case "GET /state":
      return ok(await gateway.snapshot());

    // For other `tacet` commands on this machine, which hold the local token: a fresh sign-in link, and a clean exit.
    case "POST /login-link":
      return ok({ url: gateway.loginLink() });
    case "POST /shutdown":
      return ok({ stopping: gateway.requestShutdown() });
    // A headless gateway's MCP bridge: a conductor token of its own, and where its inbox cursor stands.
    // Keyed `/conductor/:id` because `routeOf` calls every second segment an id; only "token" is a route.
    case "POST /conductor/:id":
      if (id !== "token") throw new HttpError(404, "not found");
      if (!gateway.isHeadless) throw new HttpError(409, "this gateway has its own conductor; headless MCP needs a gateway started with --headless");
      return ok(gateway.registerConductor());

    case "GET /themes":
      return ok(gateway.listThemes());
    case "GET /appearance":
      return ok(gateway.getAppearance());
    case "PUT /appearance": {
      const body = await readJson(req);
      try {
        return ok(gateway.setAppearance(body as never));
      } catch (error) {
        throw new HttpError(400, error instanceof Error ? error.message : String(error));
      }
    }

    case "GET /events": {
      const after = Number(req.headers["last-event-id"] ?? url.searchParams.get("after") ?? 0) || 0;
      res.writeHead(200, {
        "content-type": "text/event-stream",
        "cache-control": "no-store",
        connection: "keep-alive",
        "x-accel-buffering": "no",
      });
      res.write(": connected\n\n");
      const unsubscribe = await gateway.subscribe((event) => {
        res.write(`id: ${event.seq}\ndata: ${JSON.stringify(event)}\n\n`);
      }, after);
      // A named event with no id: appearance is a setting, so it is not replayed after a reconnect.
      // A note (a theme file that would not load) travels with the state so the page can say so in the chat.
      const sendAppearance = (state: unknown, note?: string) => res.write(`event: appearance\ndata: ${JSON.stringify(note ? { ...(state as object), note } : state)}\n\n`);
      sendAppearance(gateway.getAppearance());
      const unwatch = gateway.onAppearance((state, note) => sendAppearance(state, note));
      // Everything above this line is history. The page waits for it before animating anything, so a worker
      // that started and ended before it connected does not play a leave animation.
      res.write("event: ready\ndata: {}\n\n");
      const heartbeat = setInterval(() => res.write(": ping\n\n"), 25_000);
      let stopExpiry = () => {};
      let open = true;
      const stop = () => {
        if (!open) return;
        open = false;
        stopExpiry();
        clearInterval(heartbeat);
        unwatch();
        unsubscribe();
      };
      // A stream must not outlive the token it was opened with; the page signs in again and reconnects.
      if (expiresAt !== undefined) {
        const now = Date.now();
        stopExpiry = at(expiresAt > now ? expiresAt : now + STREAM_GRACE_MS, () => {
          stop();
          res.end();
        });
      }
      req.on("close", stop);
      return;
    }

    case "POST /chat/:id": {
      if (id === "messages") {
        gateway.chat(text((await readJson(req)).text, "text"), actor);
        return ok();
      }
      if (id === "interrupt") {
        await gateway.interruptConductor(actor);
        return ok();
      }
      if (id === "clear") return ok(await gateway.clearConversation(actor));
      break;
    }

    case "POST /cards/:id/answer": {
      const body = await readJson(req);
      await gateway.answerCard(
        id,
        {
          optionId: typeof body.optionId === "string" ? body.optionId : undefined,
          text: typeof body.text === "string" ? body.text : undefined,
        },
        actor,
      );
      return ok();
    }

    case "GET /tasks": {
      const since = queryDate(url, "since");
      const quietDays = queryNumber(url, "quietDays");
      return ok(await gateway.dashboard.tasks({
        ...(since !== undefined ? { since } : {}),
        archived: url.searchParams.get("archived") === "1",
        ...(quietDays !== undefined ? { quietDays } : {}),
      }));
    }
    case "POST /tasks/:id/archive":
    case "POST /tasks/:id/unarchive": {
      const task = decodeSegment(parts[1]);
      const archived = parts[2] === "archive";
      if (!(await gateway.dashboard.setArchived(task, archived, actor))) throw new HttpError(404, `no task "${task}"`);
      return ok({ archived });
    }
    // Asks; it never merges. The same card the conductor's task_land raises, answered through POST /cards/:id/answer.
    case "POST /tasks/:id/land": {
      const task = decodeSegment(parts[1]);
      if (!(await gateway.dashboard.tasks({ archived: true })).some((t) => t.task === task)) throw new HttpError(404, `no task "${task}"`);
      const outcome = await gateway.requestLand(task);
      if (outcome.kind === "refused") throw new HttpError(409, outcome.reason);
      return ok(outcome.kind === "card" ? { pending_card: outcome.card } : { checking: true });
    }
    case "GET /attention":
      return ok(await gateway.dashboard.attention());
    case "POST /attention/:id/dismiss": {
      const item = decodeSegment(parts[1]);
      const result = await gateway.dashboard.dismiss(item, actor);
      if (result === "unknown") throw new HttpError(404, `nothing that needs you has id "${item}"`);
      if (result === "card") throw new HttpError(400, "a card is answered, not dismissed");
      return ok({ dismissed: true });
    }
    case "GET /artifacts":
      return ok(gateway.dashboard.artifacts({ limit: queryNumber(url, "limit"), before: queryDate(url, "before") }));
    case "GET /dashboard/:id":
      if (parts[1] !== "outcomes") throw new HttpError(404, "not found");
      return ok(gateway.dashboard.outcomes());
    case "GET /metrics":
      return ok(await gateway.dashboard.metrics());

    case "GET /workers/:id":
      return ok(gateway.readWorker(id));
    case "GET /workers/:id/files":
      if (!gateway.hasWorker(id)) throw new HttpError(404, `no worker with id "${id}"`);
      return ok(gateway.listWorkerFiles(id));
    case "GET /workers/:id/files/:id":
      return sendFile(gateway, req, res, url, id, decodeSegment(parts[3]));
    case "GET /workers/:id/files/:id/diff": {
      if (!gateway.hasWorker(id)) throw new HttpError(404, `no worker with id "${id}"`);
      const diff = await gateway.workerFileDiff(id, decodeSegment(parts[3]));
      if (!diff) throw new HttpError(404, "there is no diff for this file: it is not a changed text file of a worker with its own branch");
      return ok(diff);
    }
    case "POST /workers/:id/messages":
      await gateway.sendToWorker(id, text((await readJson(req)).text, "text"), "human", actor);
      return ok();
    case "POST /workers/:id/stop": {
      // A worker stopped part-way first writes a summary, which can take a minute, so this does not wait for it.
      const now = (await readJson(req)).now === true;
      const finished = gateway.stopWorker(id, { now, actor });
      finished.catch(() => {});
      return ok({ stopping: gateway.readWorker(id).worker.stopping === true });
    }

    case "GET /commands":
      // The first call can take a few seconds while the agent is asked; after that it is cached.
      return ok(await gateway.workflowCommands());

    case "GET /models": {
      const profile = url.searchParams.get("profile");
      if (profile) return ok({ profile, models: await gateway.listModels(profile), details: await gateway.listModelChoices(profile) });
      const settings = (await gateway.snapshot()).models;
      const catalogue: Record<string, string[]> = {};
      // The same lists with the agent's own name for each model, which is what a human recognises.
      const details: Record<string, ModelChoice[]> = {};
      // An agent that is not installed has no list to show; that is not an error here.
      for (const name of new Set([settings.conductor.profile, settings.worker.profile])) {
        if (!name) continue;
        catalogue[name] = await gateway.listModels(name).catch(() => []);
        details[name] = await gateway.listModelChoices(name).catch(() => []);
      }
      return ok({ settings, catalogue, details });
    }
    case "PUT /models": {
      const body = await readJson(req);
      const field = (name: string) => {
        const value = body[name];
        if (value === undefined || value === null || typeof value === "string") return value;
        throw new HttpError(400, `"${name}" must be a string or null`);
      };
      if ("workerModel" in body) throw new HttpError(400, "there is no default model for workers: name a model for a piece of work in chat, or add a routing rule");
      return ok(await gateway.setModels({ conductorModel: field("conductorModel") }, actor));
    }

    // No route creates a schedule: the conductor proposes one in chat and the human confirms it on a card.
    case "GET /schedules":
      return ok(gateway.listSchedules());
    case "GET /schedules/:id/runs":
      return ok(gateway.listScheduleRuns(scheduleName(gateway, id)));
    case "POST /schedules/:id/run":
      return ok(await gateway.runScheduleNow(scheduleName(gateway, id), actor));
    case "POST /schedules/:id/pause":
      return ok(await gateway.setSchedulePaused(scheduleName(gateway, id), true, actor));
    case "POST /schedules/:id/resume":
      return ok(await gateway.setSchedulePaused(scheduleName(gateway, id), false, actor));
    case "DELETE /schedules/:id":
      await gateway.removeSchedule(scheduleName(gateway, id), actor);
      return ok({ removed: true });

    case "POST /rules": {
      return ok(await gateway.addRule(await ruleBody(req), actor));
    }
    case "PUT /rules/:id": {
      if (gateway.isFixedRule(id)) throw new HttpError(403, COMPANY_RULE_FIXED);
      const body = await ruleBody(req);
      const saved = await gateway.updateRule(id, body, actor);
      if (!saved) throw new HttpError(404, `no rule with id "${id}"`);
      return ok(saved);
    }
    case "DELETE /rules/:id":
      if (gateway.isFixedRule(id)) throw new HttpError(403, COMPANY_RULE_FIXED);
      if (!(await gateway.removeRule(id, actor))) throw new HttpError(404, `no rule with id "${id}"`);
      return ok();
  }
  throw new HttpError(404, "not found");
}

/** The body POST and PUT /rules share. */
async function ruleBody(req: IncomingMessage): Promise<Omit<Rule, "id" | "createdAt">> {
  const body = await readJson(req);
  return {
    text: text(body.text, "text"),
    scope: text(body.scope, "scope"),
    kind: body.kind === "routing" ? "routing" : "instruction",
    agent: typeof body.agent === "string" && body.agent ? body.agent : undefined,
    model: typeof body.model === "string" && body.model ? body.model : undefined,
  };
}

/** A query value that must be a positive whole number; absent is undefined, anything else is a 400 that names it. */
const queryNumber = (url: URL, name: string): number | undefined => {
  const raw = url.searchParams.get(name);
  if (raw === null) return undefined;
  if (!/^[0-9]+$/.test(raw) || Number(raw) < 1) throw new HttpError(400, `"${name}" must be a positive whole number`);
  return Number(raw);
};

/** A query value that must be a date; absent is undefined. Given back as an ISO stamp, the form it is compared with. */
const queryDate = (url: URL, name: string): string | undefined => {
  const raw = url.searchParams.get(name);
  if (raw === null) return undefined;
  if (Number.isNaN(Date.parse(raw))) throw new HttpError(400, `"${name}" must be a date`);
  return new Date(raw).toISOString();
};

const decodeSegment = (segment: string | undefined): string => {
  try {
    return decodeURIComponent(segment ?? "");
  } catch {
    return "";
  }
};

/** Inline text is cut here; a download is the whole file. */
const INLINE_TEXT_LIMIT = 2 * 1024 * 1024;
const HTML_EXTENSION = /\.html?$/i;

/**
 * The bytes of one of a worker's files, found by the id in its own list and never by a path from the request.
 * Everything comes back as something the page cannot run: text as plain text, and a policy that allows nothing.
 */
async function sendFile(gateway: Gateway, req: IncomingMessage, res: ServerResponse, url: URL, workerId: string, fileId: string): Promise<void> {
  if (!gateway.hasWorker(workerId)) throw new HttpError(404, `no worker with id "${workerId}"`);
  const located = await gateway.locateWorkerFile(workerId, fileId);
  if (!located) {
    const listed = gateway.listWorkerFiles(workerId).files.some((f) => f.id === fileId);
    throw new HttpError(404, listed ? "this file can no longer be read: it is not on disk and no copy was kept" : `worker ${workerId} has no file with id "${fileId}"`);
  }
  const { file } = located;
  const download = url.searchParams.get("download") === "1";
  const preview = !download && url.searchParams.get("preview") === "1" && !file.binary && HTML_EXTENSION.test(file.path);
  const served = contentTypeOf(file.path, file.binary);
  const type = preview ? "text/html; charset=utf-8" : served.type;
  const text = type.startsWith("text/");
  // A PDF in a sandbox cannot open in the browser's own viewer.
  const policy = preview
    ? "default-src 'none'; img-src data:; style-src 'unsafe-inline'; sandbox; frame-ancestors 'self'"
    : served.type === "application/pdf"
      ? "default-src 'none'; style-src 'unsafe-inline'"
      : "default-src 'none'; style-src 'unsafe-inline'; sandbox";
  const name = file.path.split("/").pop() || "file";
  const headers: Record<string, string> = {
    "content-type": type,
    "x-content-type-options": "nosniff",
    "cache-control": "no-store",
    "content-security-policy": policy,
  };
  if (download || !served.inline) {
    const plain = name.replace(/[^\x20-\x7e]|["\\]/g, "_");
    headers["content-disposition"] = `attachment; filename="${plain}"; filename*=UTF-8''${encodeURIComponent(name)}`;
  }

  // Seeking in audio and video needs ranges. Only a file read from disk can be asked for part of itself.
  const range = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range ?? "");
  if (range && !download && located.from.type === "path" && /^(audio|video)\//.test(type)) {
    const size = statSync(located.from.path).size;
    let start = range[1] ? Number(range[1]) : size - Number(range[2] || 0);
    const end = range[1] && range[2] ? Math.min(Number(range[2]), size - 1) : size - 1;
    start = Math.max(0, start);
    if (!(start <= end) || start >= size) {
      res.writeHead(416, { ...headers, "content-range": `bytes */${size}` });
      res.end();
      return;
    }
    res.writeHead(206, { ...headers, "accept-ranges": "bytes", "content-range": `bytes ${start}-${end}/${size}`, "content-length": String(end - start + 1) });
    createReadStream(located.from.path, { start, end }).on("error", () => res.destroy()).pipe(res);
    return;
  }

  const opened = await gateway.openWorkerFile(located, !download && text ? INLINE_TEXT_LIMIT : undefined);
  headers["content-length"] = String(opened.truncated ? INLINE_TEXT_LIMIT : opened.size);
  if (opened.truncated) headers["x-tacet-truncated"] = "1";
  if (/^(audio|video)\//.test(type)) headers["accept-ranges"] = "bytes";
  res.writeHead(200, headers);
  opened.stream.on("error", () => res.destroy()).pipe(res);
}

/** The schedule a URL names, as the store spells it. Names may hold spaces, so they arrive URL-encoded. */
function scheduleName(gateway: Gateway, encoded: string): string {
  let name: string;
  try {
    name = decodeURIComponent(encoded);
  } catch {
    throw new HttpError(400, "the schedule name is not valid URL encoding");
  }
  const found = gateway.listSchedules().find((s) => s.name.toLowerCase() === name.trim().toLowerCase());
  if (!found) throw new HttpError(404, `no schedule named "${name}"`);
  return found.name;
}

/** `policy` replaces the page's own policy; given, it is sent on every answer, the "not built" one included. */
function serveStatic(staticDir: string, path: string, res: ServerResponse, policy?: string): boolean {
  let decodedPath: string;
  try {
    decodedPath = decodeURIComponent(path);
  } catch {
    sendJson(res, 400, { ok: false, error: "malformed URL path" });
    return true;
  }
  if (!existsSync(join(staticDir, "index.html"))) {
    res.writeHead(503, { "content-type": "text/plain; charset=utf-8", ...(policy ? { "content-security-policy": policy } : {}) });
    res.end("The Tacet web GUI has not been built yet. Run: npm run build:gui");
    return true;
  }
  const requested = normalize(join(staticDir, decodedPath));
  const inside = requested === staticDir || requested.startsWith(staticDir + sep);
  const isFile = inside && existsSync(requested) && statSync(requested).isFile();
  // Unknown paths get the app shell, so a reload on any screen works.
  const file = isFile ? requested : join(staticDir, "index.html");
  res.writeHead(200, {
    "content-type": MIME[extname(file)] ?? "application/octet-stream",
    "cache-control": file.includes(`${sep}assets${sep}`) ? "public, max-age=31536000, immutable" : "no-store",
    "x-content-type-options": "nosniff",
    "content-security-policy": policy ?? "default-src 'self'; img-src 'self' data:; style-src 'self' 'unsafe-inline'; frame-ancestors 'none'",
  });
  createReadStream(file).pipe(res);
  return true;
}
