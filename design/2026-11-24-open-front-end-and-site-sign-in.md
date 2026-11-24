# Open front end and site sign-in: design

Draft for approval, 2026-11-24. Nothing here is built.

## Intent

Tacet should work three ways from one server:

1. **Your own front end.** Someone builds their own UI against Tacet's API.
2. **Tacet's GUI on a dedicated route**, such as `https://example.com/tacet/`.
3. **Tacet's GUI embedded in an existing website.**

In all three, the people using it are already signed in to that website, and Tacet should accept that sign-in instead of running its own.

Why now: this is the smallest of the four pieces of a hosted Tacet (open front end, sign-in, cloud storage, cloud workers), hosting needs it anyway, and it does not depend on the other three. It can run today on one machine or one container.

## Goals

- The `/v1` API is the one boundary every front end uses, Tacet's own GUI included.
- The GUI can be served under any path and can be embedded by sites the deployer names.
- Tacet accepts a website's existing sign-in in two ways: by checking the site's signed token, or by the site's server vouching for a user.
- Tacet records who did what.
- Local mode behaves exactly as it does today, with no configuration.

## Non-goals

- Cloud storage and cloud workers. They are separate projects.
- Roles and permissions. In this version everyone who can sign in to a deployment has full control of it.
- More than one organisation on one gateway. One gateway still serves one project.
- Tacet running a redirect sign-in of its own ("Sign in with ..."). The sign-in interface leaves room for it later.
- A drop-in UI component. Embedding is by frame in this version.
- Publishing a client package to npm.

## Anti-goals

- **Weakening local mode.** The loopback-only checks are what protect a gateway on a developer's machine. No setting in a repository may loosen them.
- **Hand-written token checking.** It is a classic source of security holes.
- **Tokens in URLs or logs**, other than a one-time, short-lived pass.
- **Implying this is safe for strangers.** Anyone who can sign in can make agents run commands on the gateway's machine with its credentials. Hosted mode in this version is for a team that trusts its members.

## Constraints

- Node 22.13 or later, TypeScript, `node:test`. New runtime dependencies need a reason (`CONTRIBUTING.md:47`).
- The existing test suite must pass unchanged in local mode.
- The GUI's page policy forbids inline scripts (`src/server/api.ts`, `serveStatic`), so runtime settings cannot be injected as script.
- A browser's built-in event stream cannot send an `Authorization` header, and `<img>`, `<video>` and download links cannot either.
- `.tacet/config.json` is committed to the repository and must be treated as untrusted for anything that exposes the gateway.

## Approaches considered

### How a website's sign-in reaches Tacet

| Approach | Trade-off | Decision |
|---|---|---|
| A. Tacet checks the site's signed token against the sign-in service's published keys | Standard, no shared secret; needs a standards-based sign-in service | **Chosen** |
| B. The site's server holds a Tacet key and asks for a short-lived pass for a user | Works with any login; the site adds a little server code and keeps a secret | **Chosen** |
| C. A proxy in front signs users in and forwards a signed token in a header | No site code; only safe if Tacet is reachable no other way | Supported as a variant of A |
| Read the site's session cookie | Same domain only; ties Tacet to each site's format | Rejected |
| Tacet runs the redirect sign-in itself | Breaks inside an embedded frame | Deferred |

The owner picked A plus B. Both end the same way: Tacet verifies a signed, short-lived token. In A the signer is the site's sign-in service; in B it is Tacet.

### How the GUI is embedded

| Approach | Trade-off | Decision |
|---|---|---|
| Frame | Styles and scripts stay isolated from the host site; least code | **Chosen** (my call) |
| Drop-in component | Deeper integration; needs style isolation and a published package | Later |

## Design

### Two modes, chosen outside the repository

- **Local** (default): today's behaviour, unchanged.
- **Hosted**: on only when a server settings file is given with `tacet serve --server-config <file>` or the `TACET_SERVER_CONFIG` environment variable.

Server settings never come from `.tacet/config.json`. A cloned repository must not be able to open the gateway to a network or name who may sign in. This follows the rule Tacet already applies to project MCP servers.

Server settings (names are the builder's to finalise):

| Setting | Meaning | Default |
|---|---|---|
| `publicUrl` | The address users reach, including any base path, e.g. `https://example.com/tacet` | required in hosted mode |
| `bind`, `port` | Address and port to listen on. In hosted mode a taken port is an error, not a silent switch to another | `127.0.0.1`, project port |
| `allowedOrigins` | Other sites whose pages may call the API | none |
| `frameAncestors` | Sites that may embed the GUI | none |
| `auth.issuers` | Sign-in services whose tokens are accepted: issuer address, audience, which claim names the user, optional required claims | none |
| `auth.serverKeys` | Hashes of keys that a site's server may use to request passes | none |
| `sessionSecret` | Secret Tacet signs its own tokens with; read from an environment variable or a file, never written in the settings file | required in hosted mode |

### The server

- **Two listeners in hosted mode.** The agent callback endpoints (`/internal/tool`, `/internal/tools`) stay on a loopback-only listener, so agents are configured exactly as now. The public listener serves the API, sign-in and GUI. Today these share one server and rely on its loopback binding (`src/server/http.ts:47-107`).
- **Host check.** Local: loopback names, as now. Hosted: the host in `publicUrl`.
- **Base path.** Everything public sits under the path in `publicUrl`: the GUI, `/v1`, `/auth`.
- **Origin rules.**
  - A request signed in by cookie must come from Tacet's own origin. For anything other than a read, the `Origin` header must be present and match.
  - A request carrying a bearer token may also come from a site in `allowedOrigins`. Those get cross-origin headers that name that one site, never a wildcard, and never allow cookies.
- **Health.** `GET <base>/healthz` answers 200 with no sign-in and no detail, for load balancers.
- **Discovery.** `GET /v1/meta`, with no sign-in, returns the API version, the mode, and which sign-in methods are on. It returns no names, counts or project detail.
- **Local-only routes.** `POST /v1/login-link` and `POST /v1/shutdown` exist for other `tacet` commands on the same machine. In hosted mode they are refused.

### Sign-in

The `AuthProvider` interface (`src/providers/auth.ts:8-16`) stays the swap point. Local mode keeps `LocalTokenAuth`. Hosted mode uses a new provider that accepts two kinds of token:

| Token | Signed by | Checked how |
|---|---|---|
| Site token (approach A, and C) | The site's sign-in service | Signature against the service's published keys, fetched over HTTPS and cached; issuer and audience must match exactly; expiry checked with a small allowance; only asymmetric algorithms accepted |
| Tacet token (approach B, and sessions) | Tacet, with `sessionSecret` | Signature and expiry |

Token checking uses the `jose` library, loaded only in hosted mode. Reason for the new dependency: see anti-goals. (My call.)

`Principal` gains an optional display name: `{ userId, tenantId, name? }`. `tenantId` is recorded and otherwise unused in this version.

**Who may sign in.** Each issuer entry can require claims, for example a group or an email domain. A valid token that fails them is refused. This is the only access control in this version.

### How identity arrives in each mode

| Mode | How Tacet learns who the user is | What the browser holds |
|---|---|---|
| Own front end | A bearer token on every request: the site's token (A), or a Tacet token the site's server obtained (B) | Whatever that front end chooses |
| Embedded GUI | The host page hands its token to the frame (A), or the frame is opened on a one-time pass address (B) | A session cookie on Tacet's origin |
| Dedicated route | The site's server sends the user to a one-time pass address (B), or a proxy forwards a signed token (C) | A session cookie on Tacet's origin |

A dedicated route with approach A and no server code or proxy is not covered in this version, because a plain link cannot carry a token safely. That case needs the deferred redirect sign-in.

**Passes (approach B).** The site's server calls `POST /v1/passes` with a server key and the user's id and name. Tacet returns a one-time address, `<publicUrl>/auth/<code>`, valid for 60 seconds, and optionally a Tacet bearer token for own-front-end use. This generalises today's one-time sign-in link (`src/gateway.ts:545-558`), which already trades a short-lived code for a cookie; the code now carries a user.

**Token hand-off to a frame (approach A).** The frame tells its parent it is ready; the parent replies with the token; the frame exchanges it at `POST /v1/session` for a session cookie and asks again shortly before expiry. The frame accepts messages only from sites in `frameAncestors`. Tacet serves a small helper script that creates the frame and does this exchange, so a host page needs a few lines.

**Session cookie.** Holds a Tacet token, not the site's. `HttpOnly`; `Secure` when `publicUrl` is HTTPS; path limited to the base path; lifetime capped at 8 hours and never longer than the site token it came from. `SameSite=Lax` by default. Only when a site in `frameAncestors` is on a different registrable domain does it become `SameSite=None; Partitioned`.

There is no early revocation in this version: a session ends at expiry, or for everyone when `sessionSecret` is changed.

### The GUI

- **Any path.** Assets are built with relative addresses. When serving `index.html` the server sets the page's base address and a settings tag (base path, mode). The GUI reads those instead of assuming the site root (`gui/src/store.ts:46`, `:94`, `gui/src/files.ts:148`).
- **One client module.** `gui/src/store.ts` is split so that the API calls and the event stream live in a module with no React in it, taking a base address and an optional token source. The GUI uses it; it is also the reference for anyone building their own front end.
- **Event stream by fetch.** The client reads the stream with `fetch` and resumes with `Last-Event-ID`, so it works with a bearer token. The server side of `/v1/events` does not change.
- **Embedding.** The page policy's `frame-ancestors` comes from settings and stays `'none'` by default.
- **Files for own front ends.** A front end using bearer tokens fetches file bytes with the header and shows them itself. Seeking in large audio and video is not supported that way in this version. Tacet's own GUI is unaffected because it uses the cookie.

### Who did what

Every event caused by an API request gains `by: { userId, name? }`: chat messages, card answers, worker messages and stops, rule changes, schedule changes, model changes. The field is additive; local mode records `local`. The GUI shows the name on other people's chat messages and card answers.

Appearance stays one setting for the whole deployment in this version. (My call; per-user appearance belongs with per-user storage.)

### Documentation

- An API reference covering every `/v1` route and every event type, stated as the contract for other front ends.
- A hosted-mode guide: the settings file, each sign-in method, embedding with the helper script, and the security notes from the anti-goals.
- The README's security notes updated to describe both modes.

## Testing

- **Unchanged:** the whole existing suite, in local mode.
- **New, all with `node:test` and no cloud:**
  - Host, origin and cross-origin rules as a table of cases for both modes.
  - Base path: GUI and API served under a prefix.
  - Site tokens: a key pair generated in the test and a local key server; cases for wrong issuer, wrong audience, expired, wrong algorithm, failed required claim, key rotation.
  - Passes: issue, redeem once, refuse reuse and expiry, refuse a bad server key.
  - Session cookie attributes for same-site and cross-site embedding.
  - Local-only routes refused in hosted mode; internal endpoints absent from the public listener.
  - `by` recorded on each kind of event.
  - The client module's stream reader: resume after a dropped connection.
- **By hand, before release:** an embedded frame in current Chrome, Firefox and Safari on a different domain, because partitioned cookie behaviour differs between browsers and I have not verified it.

## Left to the builder

- Final names and validation messages for the settings.
- Whether `src/server/api.ts` is split into several files.
- The exact message names in the frame hand-off.
- Layout of the API reference.

## Order of work

1. Server settings, the two modes, two listeners, host and origin rules, health and discovery. Local behaviour pinned by the existing tests.
2. Base path and the client module; GUI served under a prefix.
3. Hosted sign-in provider: site tokens, Tacet tokens, required claims.
4. Passes and the session cookie.
5. Embedding: frame policy, token hand-off, helper script.
6. `by` on events and in the GUI.
7. API reference and hosted-mode guide.
