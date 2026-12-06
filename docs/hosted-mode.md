# Hosted mode

Hosted mode lets people reach one Tacet gateway over a network, signed in through a service you already run. This guide is for the person who deploys that gateway. It covers the settings file, each way of signing in, the company layer, and what you must understand before you let anyone else onto a gateway.

Read [Security notes](#security-notes) before you open a gateway to anyone but yourself.

## What hosted mode is

Local mode is the default and does not change. The gateway listens on `127.0.0.1` only, and a person signs in with a one-time link that `tacet` prints.

Hosted mode is off unless you name a server settings file. It is on for `tacet serve` and `tacet start` only when you give one of these:

```sh
tacet serve --server-config /etc/tacet/server.json
TACET_SERVER_CONFIG=/etc/tacet/server.json tacet start
```

Nothing in a project's `.tacet/config.json` can turn hosted mode on or loosen a check. A cloned repository cannot open your gateway to a network. The terminal UI is always local: if a settings file is named, it says that it ignores it.

In hosted mode the gateway runs two listeners:

- The public listener binds `bind` and `port` from the server settings. It serves the API, the sign-in routes and the web GUI. It never accepts the local token.
- The loopback listener stays up on `127.0.0.1`. Agents call back into the gateway through it, and `tacet status`, `tacet stop` and `tacet open` use it from the same machine.

The public listener binds the `port` in the server settings (default 4747), not the port written in `publicUrl`. Behind a proxy the two usually differ. `--port`, `TACET_PORT` and the project's `.tacet/config.json` do not move it in hosted mode. If you pass `--port` together with a settings file, `tacet` prints a notice and ignores it. A port that is already taken is an error; the gateway does not pick another one.

`tacet open` in hosted mode prints the public address and does not make a local sign-in link. `tacet mcp list`, `tacet mcp test` and `tacet doctor` show the company layer when you name a settings file with `--server-config` or `TACET_SERVER_CONFIG`. They load the whole file, so the session secret (and any client secret) it names must be available to them too. `tacet mcp list` also names each server's personal secrets. An empty `--server-config ""` is an error, not local mode.

## Put it behind HTTPS

`publicUrl` must be an `https://` address in any real deployment. Run Tacet behind a reverse proxy or load balancer that ends TLS, and point `publicUrl` at the address people type. The settings loader accepts `http://` for `publicUrl` so you can test on your own machine, and accepts `http://` for a sign-in service only on `127.0.0.1` or `localhost`.

The proxy must pass the `Host` header through unchanged. The gateway refuses any request whose `Host` is not the host in `publicUrl` or one of `additionalHosts`. The one exception is `GET <base>/healthz`, which answers `ok` without signing in so a load balancer can probe it.

When the address is `https://`, the session cookie is marked `Secure`. When `publicUrl` is `http://`, the cookie has no `Secure` flag, and a browser sends it over plain HTTP. `tacet serve` and `tacet start` print a warning at start when `publicUrl` is `http://` and its host is not `127.0.0.1`, `localhost` or `[::1]`.

The public listener answers 400 to a request whose target does not start with exactly one `/`, such as `//x/v1/state` or a full address. Such a target could be read as a host name, so a proxy's path rules and Tacet could disagree about what is asked for.

## Settings reference

The settings file is JSON. Every unknown key is refused, and every problem is reported at once, one line each. A secret is never written in the file: the file names an environment variable or a file that holds it.

| Key | What it does | Default |
| --- | --- | --- |
| `publicUrl` | The address people use, with any path. No query or fragment. | required |
| `bind` | The address the public listener binds. Use `0.0.0.0` inside a container. | `127.0.0.1` |
| `port` | The port the public listener binds. `0` means any free port. | `4747` |
| `additionalHosts` | Other host names, each with an optional `:port`, that the public listener answers to. A site's server that calls from inside your network needs one. | none |
| `allowedOrigins` | Other sites whose pages may call the API with a bearer token. Each is a scheme, host and optional port, such as `https://app.example.com`. They never get cookies. | none |
| `frameAncestors` | Sites that may put the GUI in a frame. | none (`'none'`) |
| `signInUrl` | Where a signed-out person is sent. `GET /v1/meta` reports it. | `<publicUrl>/auth/login` when `auth.login` is set, else none |
| `owners` | User ids this gateway belongs to. When present, anyone else is refused, whatever else they pass. | none: anyone the sign-in rules allow |
| `auth.issuers` | Sign-in services whose tokens are accepted. See the next table. | none |
| `auth.serverKeys` | SHA-256 hashes of the keys a site's server may use to buy passes. Each is 64 lower-case hex characters. | none |
| `auth.login` | Turns on redirect sign-in. See the table after next. | none |
| `sessionSecretEnv` | The name of the environment variable that holds the session secret. | one of this and `sessionSecretFile` is required |
| `sessionSecretFile` | A file that holds the session secret, relative to the settings file. One trailing newline is dropped. | one of this and `sessionSecretEnv` is required |
| `standard.mcp` | The company's MCP servers, by name. | none |
| `standard.rules` | The company's standing rules. | none |
| `policy.mcpSources` | Which MCP servers may run besides the company's: `all`, `company-and-project` or `company-only`. | `all` |

You need at least one issuer or one server key, or nobody could sign in. Give exactly one of `sessionSecretEnv` and `sessionSecretFile`. The secret must be at least 32 characters. Changing it ends every session and every token Tacet has issued.

Each entry in `auth.issuers`:

| Key | What it does | Default |
| --- | --- | --- |
| `issuer` | The sign-in service's address, exactly as it names itself. `https://`, or `http://` for `127.0.0.1` or `localhost`. | required |
| `audience` | The value tokens must be issued for. | required |
| `audienceClaim` | The claim that must equal `audience`: `aud` or `client_id`. | `aud` |
| `jwksUri` | The address of the service's signing keys. Use it for a service with no discovery document. | found from the issuer's discovery document |
| `userClaim` | The claim that holds the user's id. Use a claim the service assigns and the user cannot change, such as `sub`. | `sub` |
| `nameClaim` | The claim that holds the user's display name. | `name` |
| `require` | A list of claim rules. Every rule must pass. Each rule has a `claim` and exactly one of `equals` (a text claim equal to one of these) or `contains` (a list claim holding at least one of these). | none |
| `allowAnyUser` | `true` lets every user of this service in. | none |

An issuer needs a non-empty `require` list, or `allowAnyUser: true` written in so many words, but not both. Each issuer is listed once. `sessionSecretEnv` and `clientSecretEnv` must be shaped like the name of an environment variable (letters, digits and `_`, not starting with a digit); anything else is refused without being repeated, in case a secret was typed there by mistake. Matching on an email domain is not offered, because a suffix match on an unverified email would let strangers in. Use a group or role claim.

`auth.login` turns on redirect sign-in:

| Key | What it does | Default |
| --- | --- | --- |
| `issuer` | Must equal the `issuer` of one entry in `auth.issuers`. | required |
| `clientId` | The app id registered with the sign-in service. | required |
| `clientSecretEnv` | The name of an environment variable that holds the client secret, if the service wants one. | none: a public client with PKCE |
| `clientSecretFile` | A file that holds the client secret. Give only one of the two. | none |
| `scopes` | The scopes to ask for. | `openid`, `profile`, `email` |

Each entry in `standard.rules` has `text` (required), `when` (an object with the optional lists `roles`, `tags`, `phases`, `agents`, `paths` and `commands`; default every worker and reviewer), `title`, `doc`, `kind` (`instruction` or `routing`; default `instruction`), and optional `agent` and `model`. The older `scope` (`all`, `tag:<name>`, `agent:<name>` or `phase:<name>`) is still read when there is no `when`. See [Rules and lessons](rules-and-lessons.md#when-a-rule-applies). The kind `lesson` is refused: lessons are learned by a project, not set by the server.

## Which sign-in method fits

| Method | Use it when | What the browser holds |
| --- | --- | --- |
| Site token | Your own front end already has a token from your sign-in service and sends it as `Authorization: Bearer`. | Whatever your front end chooses |
| Pass | Your website has a server. It asks Tacet for a pass for the signed-in user and sends the browser to the pass's address. | A session cookie |
| Redirect sign-in | A team opens Tacet directly, with no website around it and no server code. | A session cookie |

You can turn on more than one. `GET /v1/meta` answers without signing in. It returns the API version, the mode (`hosted`), which sign-in methods are on (site tokens, passes, redirect sign-in), `signInUrl` when there is one, and `frameAncestors`.

## Sign in with a site token

Tacet checks a token's signature against the sign-in service's published keys, which it finds from the service's discovery document and caches. The issuer and audience must match exactly. Only asymmetric algorithms are accepted, and a one-minute allowance covers clock drift. Tacet does not check tokens by hand: the checking is done by the `jose` library.

An issuer for a Cognito user pool, letting in only members of the `tacet` group:

<!-- settings -->
```json
{
  "publicUrl": "https://tacet.example.com",
  "bind": "0.0.0.0",
  "port": 4747,
  "sessionSecretEnv": "TACET_SESSION_SECRET",
  "auth": {
    "issuers": [
      {
        "issuer": "https://cognito-idp.us-east-1.amazonaws.com/us-east-1_EXAMPLE",
        "audience": "EXAMPLE_APP_CLIENT_ID",
        "audienceClaim": "client_id",
        "require": [{ "claim": "cognito:groups", "contains": ["tacet"] }]
      }
    ]
  }
}
```

Start it with the secret in the environment:

```sh
export TACET_SESSION_SECRET="<at least 32 characters, from your secret store>"
tacet serve --server-config /etc/tacet/server.json
```

What to set for Cognito:

- The issuer is `https://cognito-idp.<region>.amazonaws.com/<pool id>`.
- A Cognito access token carries the app id in `client_id` and has no `aud`, so an issuer for access tokens uses `"audienceClaim": "client_id"`. An ID token carries it in `aud`, which is the default.
- Group membership arrives as a list in `cognito:groups`, so use `contains`.
- The person's id is `sub` unless you set `userClaim`. This is also the id that `owners` lists. Keep `userClaim` on a claim the service assigns and the user cannot edit. `owners` lists bare user ids, so a claim a user can change, such as an unverified email, would let one person take another's id.

Limits:

- The service's discovery document must name exactly the `issuer` you wrote. A trailing slash that differs is refused, and it shows only as every token being invalid.
- After a key rotation at the sign-in service, new tokens can be refused for up to 5 seconds. Tacet fetches the keys again when it meets an unknown key, but not more often than that.
- A token that is not valid (a bad signature, the wrong issuer or audience, expired, junk) or no token gets 401 "not signed in". A valid token for someone the settings do not let in, because they fail `require` or are not in `owners`, gets 403 "not allowed to use this Tacet". Tacet does not say more than that.
- An event stream (`GET /v1/events`) ends when the token it was opened with expires; the page signs in again and reconnects. A site token accepted inside the one-minute clock allowance gets one more minute rather than being closed at once.

### If every token is refused

- The `issuer` must be spelled exactly as the service's discovery document names it. A trailing slash matters.
- The gateway must trust the service's certificate. For the emulator, start Node with `NODE_EXTRA_CA_CERTS` pointing at its `ca.pem`.
- The audience and `audienceClaim` must match the kind of token you send: Cognito puts the app id in `client_id` on an access token and in `aud` on an ID token.
- The user must be in the group, or have the claim, that `require` asks for. If they are not, the answer is 403, not 401.

## Sign in with a pass

A pass lets your website's server sign a person in without handling a token in a URL. Your server calls Tacet with a server key and the person's id. Tacet answers with two things:

- A Tacet bearer token for that person, valid for 1 hour, for your own front end.
- A one-time address, `<publicUrl>/auth/<code>`, valid for 60 seconds. Sending the browser there sets a session cookie that lasts 8 hours and redirects to the GUI.

A server key is a long random string that you keep on your website's server. Tacet stores only its SHA-256 hash. Make a key and its hash like this:

```sh
export TACET_SERVER_KEY="$(openssl rand -hex 32)"
printf '%s' "$TACET_SERVER_KEY" | sha256sum | cut -d ' ' -f 1
```

Put the printed hash in `auth.serverKeys`. Keep the key itself out of the settings file, out of logs and out of the browser. Write the key without a trailing newline, as `printf '%s'` does, or the hash will not match. To rotate, list the new hash beside the old one, switch your server over, then remove the old hash.

<!-- settings -->
```json
{
  "publicUrl": "https://tacet.example.com",
  "additionalHosts": ["tacet.example.invalid:4747"],
  "bind": "0.0.0.0",
  "port": 4747,
  "owners": ["user-1234"],
  "sessionSecretEnv": "TACET_SESSION_SECRET",
  "auth": {
    "serverKeys": ["0000000000000000000000000000000000000000000000000000000000000000"]
  }
}
```

The hash above is a placeholder of 64 `0` characters. Replace it with the one you printed. `additionalHosts` lets your server call by an internal name; leave it out if your server calls the public address.

Your server asks for a pass like this:

```sh
curl -sS -X POST "https://tacet.example.com/v1/passes" \
  -H "Authorization: Bearer $TACET_SERVER_KEY" \
  -H "Content-Type: application/json" \
  -d '{ "userId": "user-1234", "name": "Uma Example" }'
```

The answer has this shape:

```json
{ "ok": true, "result": { "token": "<tacet token>", "expiresAt": 1790000000000, "url": "https://tacet.example.com/auth/<code>" } }
```

Rules for the call:

- `userId` is required. `name` is optional. Each can be at most 256 characters.
- The call is for servers. A request that carries an `Origin` header is refused, so a browser cannot make it.
- When `owners` is set, a `userId` that is not on the list is refused. That person cannot be given a pass.
- Use the `url` once, soon after you get it. The first request to it uses it up, including a link preview or a prefetch, and a second request is refused. If a chat tool or a mail scanner opens the link first, the person sees "expired or already used". Redirect the browser to it directly from your server instead of showing it as a link.
- The address answers with a redirect that carries `Referrer-Policy: no-referrer`, so the code does not leak onward.

`POST /v1/session/end` clears the session cookie. It does not end the session itself: a copy of the cookie stays valid until it expires. See [Security notes](#security-notes).

## Sign in by redirect

Redirect sign-in is for a team that opens Tacet directly. Tacet sends the browser to your sign-in service and takes it back, so you write no server code. You name one of the issuers in `auth.issuers` as the sign-in service, and give the app id registered with it.

- `GET <publicUrl>/auth/login` sends the browser to the service. The values that protect the round trip travel in a signed, `HttpOnly` cookie named `tacet_login`, so the gateway keeps nothing in memory for it.
- `GET <publicUrl>/auth/callback` exchanges the code the service returns, checks the result with the same verifier and the same `require` rules as every other token, sets the session cookie and returns the person to the GUI.
- Register `<publicUrl>/auth/callback` as the app's callback address with the sign-in service, and turn on its authorization code flow.
- Both routes refuse to load inside a frame.

<!-- settings -->
```json
{
  "publicUrl": "https://tacet.example.com",
  "bind": "0.0.0.0",
  "port": 4747,
  "sessionSecretEnv": "TACET_SESSION_SECRET",
  "auth": {
    "issuers": [
      {
        "issuer": "https://cognito-idp.us-east-1.amazonaws.com/us-east-1_EXAMPLE",
        "audience": "EXAMPLE_APP_CLIENT_ID",
        "require": [{ "claim": "cognito:groups", "contains": ["tacet"] }]
      }
    ],
    "login": {
      "issuer": "https://cognito-idp.us-east-1.amazonaws.com/us-east-1_EXAMPLE",
      "clientId": "EXAMPLE_APP_CLIENT_ID",
      "clientSecretEnv": "TACET_CLIENT_SECRET"
    }
  }
}
```

Leave out `clientSecretEnv` if the app is a public client with no secret. Tacet then uses PKCE alone.

Limits you will meet:

- Redirect sign-in checks an ID token. The issuer named in `auth.login` must use the `aud` claim, and its `audience` must equal `login.clientId`. The settings loader refuses anything else. An issuer entry set up for access tokens (`"audienceClaim": "client_id"`) cannot also serve redirect sign-in in this version.
- The callback arrives as a cross-site navigation from the sign-in service. The login cookie is `SameSite=Lax` so that it comes along, and it lasts 10 minutes. It cannot be turned into a session by itself.
- If the service cannot be reached or describes itself wrongly, `GET /auth/login` answers 503 "Sign-in did not complete. Try again." Any failure in the callback answers the same text with 403, and a person who signs in but fails `require` or `owners` is told they are not allowed.
- `POST /v1/session/end` clears the cookie. It does not sign the person out of the sign-in service.
- This sign-in has been tested against a stand-in service only. It has not been tested against a real Cognito user pool.

## Testing against AWS Emulator's Cognito

You can try a Cognito issuer without an AWS account by using AWS Emulator's Cognito. This section follows the emulator's own issue tracker at release v1.0.589. The optional check below was run against v1.0.611; see there for what differed.

The emulator issues signed tokens and serves a discovery document and keys for each user pool. By that tracker its tokens name the emulator's own address plus the pool id as the issuer (`https://127.0.0.1:9297/<pool>`). In v1.0.611 they name `https://cognito-idp.<region>.localhost:9297/<pool>` instead. That host is outside the emulator's certificate, so the keys are fetched from the emulator's own address through `jwksUri`, as in the example below (see Running the optional check). The issuer is a setting, so this is a different value in the settings file and not different code. Its hosted sign-in pages are reported incomplete, so try a site token or a pass against it, not redirect sign-in.

<!-- settings -->
```json
{
  "publicUrl": "http://127.0.0.1:4747",
  "port": 4747,
  "sessionSecretEnv": "TACET_SESSION_SECRET",
  "auth": {
    "issuers": [
      {
        "issuer": "https://cognito-idp.us-east-1.localhost:9297/us-east-1_EXAMPLE",
        "jwksUri": "https://127.0.0.1:9297/us-east-1_EXAMPLE/.well-known/jwks.json",
        "audience": "EXAMPLE_APP_CLIENT_ID",
        "audienceClaim": "client_id",
        "require": [{ "claim": "cognito:groups", "contains": ["tacet"] }]
      }
    ]
  }
}
```

The gateway fetches keys over HTTPS, and the emulator uses its own certificate. Start the gateway with `NODE_EXTRA_CA_CERTS` set to the emulator's `ca.pem`:

```sh
NODE_EXTRA_CA_CERTS=/path/to/emulator/ca.pem \
TACET_SESSION_SECRET="<at least 32 characters>" \
tacet serve --server-config ./emulator.json
```

The `issuer` must be the `issuer` in the pool's discovery document, character for character. Read it from `https://127.0.0.1:9297/<pool>/.well-known/openid-configuration`, which the emulator serves on its own address. With `jwksUri` set, the gateway fetches keys from there, skips discovery, and still checks `iss` exactly.

### Running the optional check

`test/cloud/cognito-emulator.test.ts` signs in two users against the emulator's Cognito and checks that `HostedAuth` accepts one and refuses the other. It uses the AWS CLI, so the CLI must be installed. Start the emulator, then in a shell set up as in step 4 of `reports/AWS mock setup guide.md` (`AWS_ENDPOINT_URL`, `AWS_SHARED_CREDENTIALS_FILE` and `AWS_CONFIG_FILE` from the emulator's folder, `AWS_CA_BUNDLE` and `NODE_EXTRA_CA_CERTS` both set to its `ca.pem`, and `AWS_REGION` and `AWS_DEFAULT_REGION` set to `us-east-1`), run:

```sh
TACET_AWS_EMULATOR=1 npm run test:cloud
```

The settings example above checks access tokens, so its issuer uses `"audienceClaim": "client_id"`. The optional check signs in with an ID token, whose app id is in `aud`. Both are valid ways to set up an issuer; use the one that matches the tokens you send.

Without `TACET_AWS_EMULATOR=1` the test is skipped. Before it creates anything it checks that the AWS account is the emulator's `000000000000` and that `AWS_ENDPOINT_URL` is this machine, and it deletes its user pool afterwards.

If it fails, do not change the sign-in code to suit the emulator. Write down what differed (the issuer, the key address, a claim) in this section, and change only a setting if the difference is a setting.

What differed, against AWS Emulator 1.0.611: its tokens' `iss` is `https://cognito-idp.<region>.localhost:<port>/<pool>`, not `AWS_ENDPOINT_URL/<pool>`. That host is outside the emulator's certificate, so discovery against the issuer fails TLS. In practice it also reaches `::1` first: Node's lookup returns `::1` before `127.0.0.1`. The pool's discovery document is also served at `AWS_ENDPOINT_URL/<pool>/.well-known/openid-configuration`, and its `issuer` is the token's `iss`. So the check reads the issuer from there, requires the token's `iss` to match it exactly, and sets `jwksUri` to `AWS_ENDPOINT_URL/<pool>/.well-known/jwks.json`. Only settings differ; with them the check passes (2 of 2) against 1.0.611.

If the suite's setup fails, both tests are reported as cancelled and `npm run test:cloud` exits 1. Read the exit code of `npm` itself: piped into `tail` or `grep`, `$?` is that command's.

## Owners

By default a gateway belongs to everyone the sign-in rules allow. List user ids in `owners` and only those people get in, even with a valid token or a pass. Use this for a gateway that is one person's. The id is the one the sign-in service puts in `userClaim` (default `sub`), or the `userId` your server gives when it buys a pass. Choose a `userClaim` the user cannot change; see [Sign in with a site token](#sign-in-with-a-site-token).

## Company standards

A company can fix one standard setup for everyone on a gateway: MCP servers, and standing rules. These sit above the project's own settings and above each person's, and they come from the settings file, outside any repository.

| Layer | Set by | Where | Who can change it |
| --- | --- | --- | --- |
| Company | You, the deployer | The server settings file | Only you |
| Project | The team | `.tacet/` in the repository | Anyone who can commit |
| Person | Each person | Their own settings | That person |

Company MCP servers are written like a project's `mcp` entries (see [MCP servers](mcp-servers.md#declaring-servers)). They start with no approval card, because you control the file. A project or personal entry with the same name is ignored, and it is listed as overridden: "the company's server of the same name is used instead".

A secret that all the servers share can come from the gateway's environment as `${env:NAME}`. A secret that must belong to each person is named in `personalSecrets`. The names there must be ones the entry reads through `${env:NAME}`.

<!-- settings -->
```json
{
  "publicUrl": "https://tacet.example.com",
  "bind": "0.0.0.0",
  "port": 4747,
  "sessionSecretEnv": "TACET_SESSION_SECRET",
  "auth": {
    "issuers": [
      {
        "issuer": "https://cognito-idp.us-east-1.amazonaws.com/us-east-1_EXAMPLE",
        "audience": "EXAMPLE_APP_CLIENT_ID",
        "audienceClaim": "client_id",
        "require": [{ "claim": "cognito:groups", "contains": ["tacet"] }]
      }
    ]
  },
  "standard": {
    "mcp": {
      "design-docs": {
        "description": "Search the company's design standards",
        "url": "https://docs.example.invalid/mcp",
        "headers": { "Authorization": "Bearer ${env:DESIGN_DOCS_KEY}" },
        "tools": { "allow": ["search_*"] }
      },
      "jira": {
        "description": "Read and update the company's Jira tickets",
        "command": "npx",
        "args": ["-y", "example-jira-mcp"],
        "env": { "JIRA_TOKEN": "${env:JIRA_TOKEN}" },
        "personalSecrets": ["JIRA_TOKEN"]
      }
    },
    "rules": [
      { "text": "Follow the company design standards for every user interface.", "title": "Design standards", "when": { "paths": ["gui/**"] }, "kind": "instruction" },
      { "text": "Write no secrets into code or tests.", "when": { "tags": ["backend"] }, "kind": "instruction" }
    ]
  },
  "policy": { "mcpSources": "company-and-project" }
}
```

In this file `design-docs` uses one key for everyone: `DESIGN_DOCS_KEY` is set in the gateway's environment. `jira` lists `JIRA_TOKEN` as personal.

What `personalSecrets` does in this version:

- It is listed, so people can see what they must supply for a server. Nothing else is enforced about it. The value still comes from the gateway's environment.
- A personal key is therefore personal because the gateway is: start each person's gateway with that person's key. A person who has not set it sees the server unavailable with the reason "JIRA_TOKEN is not set". It does not fall back to anyone else's key.
- Saving a key in the GUI, and filling it from a secret store, are not here yet.

Company rules are shown as the company's on the Rules page, with no Remove button, and they are never written to the project's `.tacet/rules.json`. The project's own rules keep working beside them. A company rule for the conductor (`when: { roles: ["conductor"] }`) reaches Tacet's own conductor like a project's, and a headless conductor reads the standing ones from `tacet_status` as `rules`. In headless mode a conductor rule that is added, changed or removed is always queued to the inbox, since a headless conductor has no first turn to carry it. Only the settings file can make a rule the company's: a rule in `.tacet/rules.json` that says it is the company's is treated as the project's own, and can be removed.

### Which MCP servers may run: `policy.mcpSources`

| Value | What runs | What the others get |
| --- | --- | --- |
| `all` (default) | Company, project and personal servers | Nothing is blocked, except a name the company has taken |
| `company-and-project` | Company and project servers | A personal server is listed as unavailable: "this deployment only runs MCP servers the company set up" |
| `company-only` | Company servers only | Project and personal servers are listed as unavailable with the same reason, and no approval card is raised for them |

This setting limits which servers may run. It does not stop people supplying their own keys for the company's servers.

It governs the MCP servers Tacet itself runs and offers to its agents. It does not stop an agent loading MCP servers from its own configuration files: Claude Code or Kiro can still start servers from a `.mcp.json` committed to the repository, or from the person's home folder. To prevent that, control the agents' own configuration on the machine as well.

## Security notes

- **Anyone allowed on a gateway can make agents run commands on its machine, with its logins and tokens.** That is what the gateway is for. Signing in does not make a person safe to trust.
- **A shared gateway is for a team that trusts its members.** They share one machine, one set of credentials and one set of project files. It is not for strangers.
- **People with their own credentials get a gateway each.** Use `owners` to name the one person a gateway belongs to, and start it with that person's keys.
- **Sessions and Tacet tokens cannot be ended early.** A session cookie lasts 8 hours and a bearer token lasts 1 hour. `POST /v1/session/end` only clears the cookie in that browser. Changing the session secret ends all of them at once, for everyone.
- **Put the gateway behind HTTPS.** Without it a cookie or a token can be read on the way. Do not expose the public listener on plain HTTP.
- **Keep every secret out of the settings file.** The file names an environment variable or a file. Tacet never logs a secret, never puts one in an event of its own and never returns one from the API. An agent that reads a secret can still repeat it in a chat message, which is an event, so the next point matters.
- **Agents can read the session secret, however you supply it.** Agents, checks and MCP servers run as the same operating-system account as the gateway and can read whatever it can: the session secret and the sign-in client secret, from an environment variable (for example through `/proc/<gateway pid>/environ` on Linux) or from a file. The gateway that serves removes the secrets' variables from its own environment before it starts anything, but that only stops them being passed on directly; it is not a barrier. Whoever holds the session secret can sign in as anyone, so change the session secret whenever you remove a person from a gateway, whatever its source. This is one more reason a shared gateway is only for a team that trusts its members. A real barrier would be running the agents under a different account or in their own containers; that is not in this version and belongs to the later cloud-workers work.
- **`company-only` covers Tacet's servers, not the agents' own.** An agent can still load MCP servers from its own configuration files, such as a committed `.mcp.json` or the person's home folder.
- **A pass address and a server key are credentials while they are live.** The address works once for 60 seconds. The key works until you remove its hash.
- **Local mode is not weakened.** In local mode the gateway listens on loopback only, and nothing in a repository can loosen that.

## What is not here yet

- The web GUI works in hosted mode only when `publicUrl` has no path, and signed in by pass or by redirect. Serving the GUI under a base path, embedding it in another site, and a GUI that holds a token instead of a cookie come with the next plan.
- The API itself is already served under a base path. `<base>/healthz`, `<base>/v1`, and `<base>/auth` all sit under the path in `publicUrl`.
- `frameAncestors` is accepted and sets the page policy, but there is no helper that creates the frame and hands it a token yet.
- A front door that starts a gateway for each person, and saving a person's keys, are not here.
- Redirect sign-in is tested against a stand-in service only. Run it against your own sign-in service before you rely on it.
