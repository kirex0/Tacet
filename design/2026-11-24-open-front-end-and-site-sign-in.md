# Open front end and site sign-in: design

Draft for approval, 2026-11-24. Nothing here is built.

## Intent

Tacet should work three ways from one server:

1. **Your own front end.** Someone builds their own UI against Tacet's API.
2. **Tacet's GUI on a dedicated route**, such as `https://example.com/tacet/`.
3. **Tacet's GUI embedded in an existing website.**

In all three, the people using it are already signed in to that website, and Tacet should accept that sign-in instead of running its own.

Why now: this is the smallest piece of a hosted Tacet, hosting needs it anyway, and it does not depend on the others. It can run today on one machine or one container.

## Where this sits in the whole

Each person may have their own coding-agent login and their own MCP tokens, for Jira and the like. The owner and I settled how Tacet supports that:

- **One gateway carries one identity.** A gateway has one set of agent logins and one set of MCP tokens, as it does today. The core stays single-identity.
- **A team of people gets a gateway each.** A separate front door takes a signed-in person, starts their gateway with their secrets, sends their browser to it, and stops it when they are idle.
- **Personal things arrive through swap points**: sign-in, secrets, storage, workers.

The pieces, in the order I propose to build them:

| Piece | What it is | Design |
|---|---|---|
| 1. Open front end and sign-in | This document, including the two hooks below | This document |
| 2. Front door | A gateway per person, started and stopped on demand, and a place for each person to save their secrets | To be written |
| 3. Cloud storage | State in a database and file store | To be written |
| 4. Cloud workers | Workers in containers | Researched in `reports/Where to run Tacet cloud workers.md` |

Not planned: a shared team view across people's gateways.

This document adds two hooks for piece 2: a gateway can be limited to named owners, and its secrets come through a provider.

## Goals

- The `/v1` API is the one boundary every front end uses, Tacet's own GUI included.
- The GUI can be served under any path and can be embedded by sites the deployer names.
- Tacet accepts a website's existing sign-in in two ways: by checking the site's signed token, or by the site's server vouching for a user.
- Tacet records who did what.
- A gateway can be limited to its owners, and reads its secrets through a provider.
- A company can set a standard MCP list and standard rules for everyone, and can stop people adding their own MCP servers.
- Local mode behaves exactly as it does today, with no configuration.

## Non-goals

- The front door, a store for each person's secrets, cloud storage and cloud workers. They are separate pieces.
- Different agent logins or MCP tokens for different people inside one gateway.
- Roles and permissions. In this version everyone allowed on a gateway has full control of it.
- More than one organisation on one gateway. One gateway still serves one project.
- Signing users out of the sign-in service itself, and ending a session early.
- A checker for AWS load balancer tokens.
- A drop-in UI component. Embedding is by frame in this version.
- Publishing a client package to npm.

## Anti-goals

- **Weakening local mode.** The loopback-only checks are what protect a gateway on a developer's machine. No setting in a repository may loosen them.
- **Hand-written token checking.** It is a classic source of security holes.
- **Tokens in URLs or logs**, other than a one-time, short-lived pass.
- **Implying a shared gateway is safe for strangers.** Anyone allowed on a gateway can make agents run commands on its machine with its logins and tokens. A gateway shared by several people is for a team that trusts its members and shares one set of credentials. People with their own credentials get a gateway each.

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
| C. A proxy in front signs users in and forwards a signed token in a header | No site code; only safe if Tacet is reachable no other way | Partly covered, see below |
| Read the site's session cookie | Same domain only; ties Tacet to each site's format | Rejected |
| D. Tacet runs the redirect sign-in itself | Breaks inside an embedded frame; works on a dedicated route | **Chosen for the dedicated route** (my recommendation, at the owner's request) |

The owner picked A plus B. Both end the same way: Tacet verifies a signed, short-lived token. In A the signer is the site's sign-in service; in B it is Tacet.

On C: a proxy that passes the sign-in service's own token in the `Authorization` header is approach A with no extra code, checked on every request. AWS's load balancer is different. It signs its own token, sends it in `x-amzn-oidc-data`, publishes each key separately as a PEM file, has no audience claim, and must be checked against the load balancer's own identifier ([AWS docs, read 2026-11-24](https://docs.aws.amazon.com/elasticloadbalancing/latest/application/listener-authenticate-users.html)). That is a separate verifier, not in this version unless the owner asks for it.

### How the GUI is embedded

| Approach | Trade-off | Decision |
|---|---|---|
| Frame | Styles and scripts stay isolated from the host site; least code | **Chosen** (my call) |
| Drop-in component | Deeper integration; needs style isolation and a published package | Later |

## Design

### Two modes, chosen outside the repository

- **Local** (default): today's behaviour, unchanged.
- **Hosted**: on only when a server settings file is given with `tacet serve --server-config <file>` or the `TACET_SERVER_CONFIG` environment variable. It applies to `tacet serve` and to `tacet start`, which runs the same server in the background. The terminal UI always runs local and says so if the variable is set. (My call.)

Server settings never come from `.tacet/config.json`. A cloned repository must not be able to open the gateway to a network or name who may sign in. This follows the rule Tacet already applies to project MCP servers.

Server settings (names are the builder's to finalise):

| Setting | Meaning | Default |
|---|---|---|
| `publicUrl` | The address users reach, including any base path, e.g. `https://example.com/tacet` | required in hosted mode |
| `bind`, `port` | Address and port to listen on. In hosted mode a taken port is an error, not a silent switch to another | `127.0.0.1`, project port |
| `additionalHosts` | Extra host names the public listener answers to, for callers inside the network such as a site's server requesting passes | none |
| `allowedOrigins` | Other sites whose pages may call the API | none |
| `frameAncestors` | Sites that may embed the GUI | none |
| `signInUrl` | Where the GUI sends a signed-out user on a dedicated route | none: the GUI shows a plain "signed out" message |
| `auth.issuers` | Sign-in services whose tokens are accepted: issuer address, audience, which claim holds the audience, which claim names the user, required claims | none |
| `auth.serverKeys` | Hashes of keys that a site's server may use to request passes | none |
| `standard.mcp`, `standard.rules` | The company's MCP servers and rules, applied to everyone | none |
| `policy.mcpSources` | Which MCP servers may run besides the company's: `all`, `company-and-project`, or `company-only` | `all` |
| `sessionSecret` | Secret Tacet signs its own tokens with; read from an environment variable or a file, never written in the settings file | required in hosted mode |

### The server

- **Two listeners in hosted mode.** The agent callback endpoints (`/internal/tool`, `/internal/tools`) stay on a loopback-only listener, so agents are configured exactly as now. The public listener serves the API, sign-in and GUI. Today these share one server and rely on its loopback binding (`src/server/http.ts:47-107`).
- **Same-machine commands keep working.** The loopback listener also serves `/v1` to holders of the local token, exactly as today. `tacet stop`, `status`, `open` and the "already running" guard depend on that token (`src/commands/background.ts:41-54`, `src/cli.ts:37-50`), and without it two gateways could open one database. The local token is never accepted on the public listener. In hosted mode `tacet open` prints `publicUrl`.
- **Host check.** Local: loopback names, as now. Hosted: the host in `publicUrl` plus any `additionalHosts`. The health route is exempt, because load balancers probe by address.
- **Base path.** Everything public sits under the path in `publicUrl`: the GUI, `/v1`, `/auth`.
- **Origin rules.**
  - A request signed in by cookie must come from Tacet's own origin. For anything other than a read, the `Origin` header must be present and match.
  - A request carrying a bearer token may also come from a site in `allowedOrigins`. Those get cross-origin headers that name that one site, never a wildcard, and never allow cookies.
- **Health.** `GET <base>/healthz` answers 200 with no sign-in and no detail, for load balancers.
- **Discovery.** `GET /v1/meta`, with no sign-in, returns the API version, the mode, and which sign-in methods are on. It returns no names, counts or project detail.
- **Local-only routes.** `POST /v1/login-link` and `POST /v1/shutdown` exist for other `tacet` commands on the same machine. In hosted mode the public listener refuses them; the loopback listener still serves them.

### Sign-in

The `AuthProvider` interface (`src/providers/auth.ts:8-16`) stays the swap point. Local mode keeps `LocalTokenAuth`. Hosted mode uses a new provider that accepts two kinds of token:

| Token | Signed by | Checked how |
|---|---|---|
| Site token (approach A, and C) | The site's sign-in service | Signature against the service's published keys, fetched over HTTPS and cached; issuer and audience must match exactly; expiry checked with a small allowance; only asymmetric algorithms accepted |
| Tacet token (approach B, and sessions) | Tacet, with `sessionSecret` | Signature and expiry |

Token checking uses the `jose` library, loaded only in hosted mode. Reason for the new dependency: see anti-goals. (My call.)

`Principal` gains an optional display name: `{ userId, tenantId, name? }`. `tenantId` is recorded and otherwise unused in this version.

**Audience.** Each issuer entry names which claim must equal the configured audience: `aud` by default, or `client_id`. Cognito needs this: its ID tokens carry `aud`, its access tokens carry `client_id` and no `aud` ([AWS docs, read 2026-11-24](https://docs.aws.amazon.com/cognito/latest/developerguide/amazon-cognito-user-pools-using-tokens-verifying-a-jwt.html)).

**Who may sign in.** This is the only access control in this version, so it is deliberately narrow (my call):

- Each issuer entry lists required claims. Two tests only: a text claim equals one of the listed values, or a list claim contains one of them. No pattern or suffix matching.
- Matching on an email domain is not offered, because a suffix match on an unverified email would let strangers in. Use a group or role claim.
- An issuer entry with no required claims stops the gateway from starting, unless it says `allowAnyUser: true` in so many words.
- A valid token that fails the required claims is refused.
- **Owners.** The settings may list the user ids this gateway belongs to. When the list is present, a user who passes every other check but is not on it is refused. A personal gateway lists one person. Leaving the list out gives a gateway shared by everyone the required claims allow.

### Secrets through a provider

Today secrets are read straight from the gateway's environment: the `${env:NAME}` values in MCP entries (`src/mcp/registry.ts:177-213`), and whatever the agents inherit (`src/providers/runner.ts:41`). This version adds a `SecretsProvider` beside the other providers, with one implementation that reads the environment exactly as now.

- MCP entries get their values from the provider instead of from `process.env` directly. The code already takes the map as a parameter, so this is a small change.
- Agent profiles get the credential variables they name from the provider.
- Nothing else changes in this version. A provider that reads a person's saved secrets from a store arrives with the front door, which is also where saving them belongs.

### Company standards

A company may want one standard setup for everyone, in place of each person's own: a fixed list of MCP servers and house rules such as its design standards. Today Tacet has two layers, the project (in the repository) and the person (in their home folder), and the person always has the last word. This version adds a third layer above both, set by whoever deploys the gateway, in the server settings.

| Layer | Set by | Where | Who can change it |
|---|---|---|---|
| Company | The deployer | Server settings, outside any repository | Only the deployer |
| Project | The team | `.tacet/` in the repository | Anyone who can commit |
| Person | Each person | Their own settings | That person |

What the company layer holds in this version:

- **Standard MCP servers.** Same shape as a project entry. They start without an approval card, because the deployer controls the settings file. Their names are reserved: a project or personal entry with the same name is ignored and listed as overridden by the company.
- **Which other MCP servers are allowed.** One setting with three values: company, project and personal (the default, and today's behaviour); company and project only; or company only. Under "company only" a project's `mcp` entries and a person's own list are ignored and listed as not allowed, and no approval card is raised for them.
- **Standard rules.** Standing rules given to every matching worker, in the same form as today's rules. They are shown as the company's, cannot be removed from the chat, and sit beside the project's own rules in `.tacet/rules.json`, which keep working as now.

How it meets the gateway-per-person plan: the front door hands the same company layer to every person's gateway, so the standard is one file for the whole deployment.

**A company server with each person's own key.** The company defines the server once; the key it uses can still be each person's, as Jira needs.

- The entry names its secrets as today, for example `${env:JIRA_TOKEN}`, and may mark any of them as personal.
- A secret marked personal is only ever filled from that person's own saved secrets, never from a company-wide value. If the person has not provided it, the server is unavailable for them with the reason "JIRA_TOKEN is not set", which is today's behaviour for a missing value. It does not fall back to anyone else's key.
- The lock on MCP servers limits which servers may run. It does not stop people supplying their own keys for the company's servers.
- In this version secrets come from the gateway's environment, so a personal key is personal because the gateway is: each person's gateway is started with their key. The listing of MCP servers shows which personal secrets a server needs. Saving a key through the GUI, and filling it from a store, arrive with the front door.

Not in this version (my calls):

- **Standard steering and agent files.** These already work with no code: a file in the repository applies to that project, and one in the gateway's home folder (`~/.kiro/steering/`, `~/.claude/`) applies to every project on that gateway. The front door and the worker image will carry the company's copies later.
- **Company control of agent choice, models and trust level.** Left to the project settings for now.
- **Local mode.** The company layer exists only where server settings exist. A developer running Tacet on their own machine is not affected.

### How identity arrives in each mode

| Mode | How Tacet learns who the user is | What the browser holds |
|---|---|---|
| Own front end | A bearer token on every request: the site's token (A), or a Tacet token the site's server obtained (B) | Whatever that front end chooses |
| Embedded GUI | The host page hands a token to the frame: its own (A), or a Tacet token its server obtained (B) | The token, in memory only. No cookie |
| Dedicated route | Tacet sends the user to the sign-in service and back (D), or the site's server sends the user to a one-time pass address (B), or a proxy puts the sign-in service's token on every request (A through a proxy) | A session cookie (D and B), or nothing (proxy) |

A dedicated route with no server code and no proxy uses the redirect sign-in (approach D, below). A plain link cannot carry a token safely.

**The embedded GUI never uses a cookie.** (My call, after review.) A cookie inside a frame on another site is a third-party cookie, which browsers block or partition in ways that differ and that I have not verified. Holding the token in memory works the same in every browser and on any domain. The cost is that the GUI needs a way to load files without a cookie; see "The GUI".

**Passes (approach B).** The site's server calls `POST /v1/passes` with a server key and the user's id and name. Tacet returns two things: a Tacet bearer token for that user, for an embedded frame or the site's own front end; and a one-time address, `<publicUrl>/auth/<code>`, valid for 60 seconds, for sending a browser to a dedicated route. The one-time address generalises today's sign-in link (`src/gateway.ts:545-558`), which already trades a short-lived code for a cookie; the code now carries a user.

**Token hand-off to a frame.** The frame tells its parent it is ready; the parent replies with a token; the frame keeps it in memory and asks again shortly before it expires or after a reload. The frame accepts messages only from sites in `frameAncestors`. Tacet serves a small helper script that creates the frame and does this exchange, so a host page needs a few lines and a function that returns a current token.

**Session cookie (dedicated route only).** Holds a Tacet token, not the site's. `HttpOnly`; `Secure` when `publicUrl` is HTTPS; path limited to the base path; `SameSite=Lax`; lifetime capped at 8 hours. When it expires the GUI sends the user to `signInUrl` if one is set.

There is no early revocation in this version: a Tacet token ends at expiry, or for everyone when `sessionSecret` is changed.

### Redirect sign-in (approach D, dedicated route only)

For a team that opens Tacet directly, with no surrounding website. The deployer names one of the configured issuers as the sign-in service and gives an app id, and a secret if the service requires one (read from an environment variable or a file).

- `GET <base>/auth/login` sends the browser to the sign-in service. The values that protect the round trip are kept in a short-lived, signed, `HttpOnly` cookie, so the gateway holds nothing in memory for it.
- `GET <base>/auth/callback` exchanges the returned code, checks the resulting token with the same verifier and the same required claims as everything else, sets the session cookie and returns the user to the GUI.
- `POST /v1/session/end` clears the session cookie. It does not sign the user out of the sign-in service in this version.
- When this is configured, `signInUrl` defaults to `<base>/auth/login`.
- Both routes refuse to load inside a frame. Embedded use always goes through the token hand-off.
- The round trip uses a maintained, certified library, not hand-written code, for the same reason as token checking. The builder picks which.

### Cognito and the mock

Cognito is the first sign-in service this is built and tested against.

- **Real Cognito.** The issuer is `https://cognito-idp.<region>.amazonaws.com/<pool id>`, and its keys and sign-in addresses are found from the discovery document at that address. Group membership arrives as a list in the `cognito:groups` claim, which fits the "list contains" test for who may sign in.
- **AWS Emulator's Cognito.** By the emulator's own issue tracker at release v1.0.589, read 2026-11-24 and not run by me:
  - It issues signed tokens and serves a discovery document and keys for each user pool.
  - Its tokens name the emulator's own address as issuer, for example `https://127.0.0.1:9297/<pool id>`, where real Cognito names the `cognito-idp` address. The issuer is a setting in Tacet, so this is a different value in the test settings, not different code.
  - Its hosted sign-in pages are reported incomplete. The redirect sign-in is therefore tested against a stand-in service in the unit tests and by hand against real Cognito, not against the emulator.
- **Trusting the emulator.** The gateway fetches keys over HTTPS, and the emulator uses its own certificate, so the gateway process needs `NODE_EXTRA_CA_CERTS` set to the emulator's `ca.pem`, as in the setup guide.
- **An explicit key address.** Each issuer entry may give the address of its keys directly, for services with no discovery document.

### The GUI

- **Any path.** Assets are built with relative addresses. When serving `index.html` the server sets the page's base address and a settings tag (base path, mode). The GUI reads those instead of assuming the site root (`gui/src/store.ts:46`, `:94`, `gui/src/files.ts:148`).
- **One client module.** `gui/src/store.ts` is split so that the API calls and the event stream live in a module with no React in it, taking a base address and an optional token source. The GUI uses it; it is also the reference for anyone building their own front end.
- **Event stream by fetch.** The client reads the stream with `fetch` and resumes with `Last-Event-ID`, so it works with a bearer token. The server side of `/v1/events` does not change.
- **Embedding.** The page policy's `frame-ancestors` comes from settings and stays `'none'` by default.
- **Files without a cookie.** Images, previews, downloads and "open in new tab" are plain addresses today (`gui/src/markdown.tsx:200`, `gui/src/viewer.tsx:196-201`, `:298`, `gui/src/blocks.tsx:130`), which cannot carry a token. When the GUI holds a token instead of a cookie it fetches the bytes with the token and shows them from memory. The same path serves anyone building their own front end. Limits in that mode: seeking in audio and video needs the whole file loaded first.
- **HTML previews when embedded.** Today a preview is a nested frame whose response carries a strict policy, including `frame-ancestors 'self'` (`src/server/api.ts:306`, pinned by `test/files-api.test.ts:163`). Inside another site's page that rule blocks it. In token mode the preview is rendered from fetched bytes in a sandboxed frame instead. The rule for the builder: the preview must be no weaker than today's (no scripts, no network loads). If that cannot be shown with a test, token mode shows the file's source text and offers no rendered preview.
- **Signed out.** The current screen tells people to type `/ui` in the terminal (`gui/src/App.tsx:67-71`). In hosted mode it sends them to `signInUrl` on a dedicated route, or asks the parent for a token when embedded.

### Who did what

The purpose is attribution on screen plus a basic record of who acted. (My call.)

- **A new field, `actor: { userId, name? }`**, on every event caused by an API request. It is not called `by`, because `question.answered` already has `by: "human" | "conductor"`, read by both front ends (`src/core/types.ts:387`, `gui/src/reducer.ts:243`, `src/tui/app.tsx:256`). That field stays as it is.
- **Covered:** chat messages, chat clear, interrupt, card answers, question answers, rule changes, model changes, and schedule run-now, pause, resume and delete.
- **Three new event types**, because nothing is emitted for these today: a person's message to a worker (`src/gateway.ts:1268-1279`), a person's request to stop a worker, and a sign-in. Adding event types is allowed; the builder checks that both front ends ignore types they do not know.
- Local mode records the user as `local`. The GUI shows the name on other people's chat messages and card answers.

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
  - Session cookie attributes on a dedicated route; no cookie set in token mode.
  - Local-only routes refused on the public listener and served on loopback; internal endpoints absent from the public listener; the local token refused on the public listener.
  - Same-machine commands (`status`, `stop`, the "already running" guard) against a hosted gateway.
  - Required claims: each test, the refusal to start without them, and `allowAnyUser`. Owners: a valid user who is not listed is refused.
  - Company standards: a standard MCP server starts with no approval card; a project or personal entry of the same name is ignored and reported; each `policy.mcpSources` value; a standard rule reaches a worker and cannot be removed through the API.
  - Secrets provider: MCP entries and agent profiles read through it; a missing value behaves as a missing environment variable does today.
  - `actor` recorded on each kind of event, and the three new event types.
  - The client module's stream reader: resume after a dropped connection.
  - Token mode in the GUI: files, downloads and previews loaded with a token; the preview rule above.
- **By hand, before release:** the GUI embedded by a page on a different domain in current Chrome, Firefox and Safari.

  - Redirect sign-in: the whole round trip against a small stand-in sign-in service started by the test; refused state, refused nonce, a user who fails the required claims.
- **Against the mock AWS, optional and Linux only:** create a Cognito user pool, app client, group and user in AWS Emulator, sign the user in through the API, and have Tacet verify the resulting token. See "Cognito and the mock" for what this rests on.
- **By hand, before release:** the GUI embedded by a page on a different domain in current Chrome, Firefox and Safari; and the redirect sign-in against a real Cognito user pool.

## Decisions from the owner (2026-11-24)

1. **Redirect sign-in on a dedicated route.** The owner asked for my view; I recommended including it and it is in the design. Strike the "Redirect sign-in" section at approval to leave it out.
2. **First sign-in service: Cognito**, provided it can be mocked; otherwise a home-grown login. It can be mocked for token checking (see "Cognito and the mock"). A home-grown login is covered by passes in any case.
3. **Personal agent logins and MCP tokens.** The owner asked whether these are in scope and whether adapters are enough. Answer agreed in conversation: in scope; the gateway stays single-identity and each person gets a gateway of their own, with a separate front door. The owner then asked which design to go with, and this document is my recommendation. The owner accepted it ("That works").
4. **Company standards.** The owner added that a company may want its standard setup and MCP list used in place of individual setups. The "Company standards" section is my answer; its details are my calls.

## Left to the builder

- Final names and validation messages for the settings.
- Whether `src/server/api.ts` is split into several files.
- The exact message names in the frame hand-off.
- Which maintained library runs the redirect sign-in.
- Layout of the API reference.

## Order of work

1. Server settings, the two modes, two listeners, host and origin rules, health and discovery. Local behaviour pinned by the existing tests.
2. Base path and the client module; GUI served under a prefix.
3. Hosted sign-in provider: site tokens, Tacet tokens, required claims, owners. The secrets provider with its environment implementation.
4. Passes and the session cookie.
5. Redirect sign-in on a dedicated route.
6. Token mode in the GUI: files, downloads and previews without a cookie.
7. Embedding: frame policy, token hand-off, helper script.
8. `actor` on events and in the GUI; the three new event types.
9. Company standards: the MCP list, the allowed-sources setting, standard rules.
10. API reference and hosted-mode guide.
