import { createReadStream, existsSync, statSync } from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import { extname, join, normalize, sep } from "node:path";
import type { ModelChoice } from "../core/types.js";
import type { Gateway } from "../gateway.js";
import { readJson, sendJson, type RouteHandler } from "./http.js";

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
  const bearer = /^Bearer (.+)$/.exec(req.headers.authorization ?? "")?.[1];
  if (bearer) return bearer;
  for (const part of (req.headers.cookie ?? "").split(";")) {
    const [name, ...rest] = part.trim().split("=");
    if (name === cookieName(req)) return decodeURIComponent(rest.join("="));
  }
  return undefined;
}

/**
 * The public API under /v1 and the built GUI. Both front ends use only this.
 *
 * Protection, given that the server is loopback-only:
 * - every /v1 request needs the session cookie or a bearer token;
 * - the Host header must be a loopback name, which blocks DNS-rebinding;
 * - a request that carries an Origin must come from this server's own origin, which blocks other sites.
 */
export function createApi(gateway: Gateway, staticDir: string): RouteHandler {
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

    if (path.startsWith("/v1/")) {
      try {
        const principal = await gateway.authenticate(tokenFrom(req));
        if (!principal) throw new HttpError(401, "not signed in");
        await route(gateway, req, res, url);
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

async function route(gateway: Gateway, req: IncomingMessage, res: ServerResponse, url: URL): Promise<void> {
  const method = req.method ?? "GET";
  const parts = url.pathname.split("/").filter(Boolean).slice(1);
  const key = `${method} /${parts.map((p, i) => (i % 2 === 1 ? ":id" : p)).join("/")}`;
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
      req.on("close", () => {
        clearInterval(heartbeat);
        unwatch();
        unsubscribe();
      });
      return;
    }

    case "POST /chat/:id": {
      if (id === "messages") {
        gateway.chat(text((await readJson(req)).text, "text"));
        return ok();
      }
      if (id === "interrupt") {
        await gateway.interruptConductor();
        return ok();
      }
      if (id === "clear") return ok(await gateway.clearConversation());
      break;
    }

    case "POST /cards/:id/answer": {
      const body = await readJson(req);
      await gateway.answerCard(id, {
        optionId: typeof body.optionId === "string" ? body.optionId : undefined,
        text: typeof body.text === "string" ? body.text : undefined,
      });
      return ok();
    }

    case "GET /workers/:id":
      return ok(gateway.readWorker(id));
    case "POST /workers/:id/messages":
      await gateway.sendToWorker(id, text((await readJson(req)).text, "text"), "human");
      return ok();
    case "POST /workers/:id/stop": {
      // A worker stopped part-way first writes a summary, which can take a minute, so this does not wait for it.
      const now = (await readJson(req)).now === true;
      const finished = gateway.stopWorker(id, { now });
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
      return ok(await gateway.setModels({ conductorModel: field("conductorModel") }));
    }

    // No route creates a schedule: the conductor proposes one in chat and the human confirms it on a card.
    case "GET /schedules":
      return ok(gateway.listSchedules());
    case "GET /schedules/:id/runs":
      return ok(gateway.listScheduleRuns(scheduleName(gateway, id)));
    case "POST /schedules/:id/run":
      return ok(await gateway.runScheduleNow(scheduleName(gateway, id)));
    case "POST /schedules/:id/pause":
      return ok(await gateway.setSchedulePaused(scheduleName(gateway, id), true));
    case "POST /schedules/:id/resume":
      return ok(await gateway.setSchedulePaused(scheduleName(gateway, id), false));
    case "DELETE /schedules/:id":
      await gateway.removeSchedule(scheduleName(gateway, id));
      return ok({ removed: true });

    case "POST /rules": {
      const body = await readJson(req);
      const kind = body.kind === "routing" ? "routing" : "instruction";
      return ok(
        await gateway.addRule({
          text: text(body.text, "text"),
          scope: text(body.scope, "scope"),
          kind,
          agent: typeof body.agent === "string" && body.agent ? body.agent : undefined,
          model: typeof body.model === "string" && body.model ? body.model : undefined,
        }),
      );
    }
    case "DELETE /rules/:id":
      if (!(await gateway.removeRule(id))) throw new HttpError(404, `no rule with id "${id}"`);
      return ok();
  }
  throw new HttpError(404, "not found");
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

function serveStatic(staticDir: string, path: string, res: ServerResponse): boolean {
  if (!existsSync(join(staticDir, "index.html"))) {
    res.writeHead(503, { "content-type": "text/plain; charset=utf-8" });
    res.end("The Tacet web GUI has not been built yet. Run: npm run build:gui");
    return true;
  }
  const requested = normalize(join(staticDir, decodeURIComponent(path)));
  const inside = requested === staticDir || requested.startsWith(staticDir + sep);
  const isFile = inside && existsSync(requested) && statSync(requested).isFile();
  // Unknown paths get the app shell, so a reload on any screen works.
  const file = isFile ? requested : join(staticDir, "index.html");
  res.writeHead(200, {
    "content-type": MIME[extname(file)] ?? "application/octet-stream",
    "cache-control": file.includes(`${sep}assets${sep}`) ? "public, max-age=31536000, immutable" : "no-store",
    "x-content-type-options": "nosniff",
    "content-security-policy": "default-src 'self'; style-src 'self' 'unsafe-inline'; frame-ancestors 'none'",
  });
  createReadStream(file).pipe(res);
  return true;
}
