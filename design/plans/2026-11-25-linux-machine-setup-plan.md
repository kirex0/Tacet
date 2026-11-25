# Plan: Linux machine setup for testing hosted Tacet

Work breakdown for `design/specs/2026-11-25-linux-machine-setup.md` (the "spec"). Written 2026-11-25. Nothing has been implemented.

## What kind of work this is

The spec changes **no Tacet code**. Its rule is explicit: "Do not change Tacet's source, tests or lockfile to make a step pass." The deliverables are system packages, a clone, and files under `~/tacet-lab` on the target Linux machine, followed by a report. So a "package" here is a slice of the runbook that one agent runs on that machine. Its output is files in `~/tacet-lab`, installed software, running processes and a section of the report. It produces no commits in this repository.

All packages run **on the same machine as the same user**, because every path is `$HOME`-relative. Packages are therefore separated by the paths and ports they own, not by worktrees.

## Checked against the code (this repository, main at dcd4ac7)

- `origin/ccr-2943a237-ryz650` is already an ancestor of `origin/main`. Section 4's `if` therefore takes the `main` branch.
- `src/providers/hosted-auth.ts` exists. `grep -c 'mock:start-worker' test/fixtures/mock-agent.ts` prints `2`, so group H of the tests spec can run.
- `src/server/settings.ts` accepts every key `write-settings.mjs` writes: `publicUrl`, `port`, `owners`, `sessionSecretEnv`, `auth.serverKeys` (64-character lower-case hex), `auth.issuers[].{issuer,audience,jwksUri,require}` (`jwksUri` optional) with `require[].{claim,contains}`, `standard.mcp`, `standard.rules`, and `policy.mcpSources ∈ {all, company-and-project, company-only}`.
- `src/cli.ts` has `serve`, `stop`, `status`, `--server-config`, `--cwd`, `--conductor`, `--worker` and `--trust`.
- Tests and fixtures the lab uses exist: `test/fixtures/mock-agent.ts`, `test/fixtures/mock-mcp.ts`, and `npm run test:cloud`.

## How the project's checks are run

These come from `package.json`. The spec does not run them; the tests spec's group A does. Run them from `$TACET_HOME` in a shell where `emulator-env.sh` is **not** sourced.

- `npm ci` installs dependencies. Never use `npm install`, which can change the lockfile.
- `npm run build:gui` builds the web GUI with Vite. It ends with `✓ built in …`; chunk-size warnings are normal.
- `npm run typecheck` runs `tsc --noEmit && tsc --noEmit -p gui`.
- `npm test` runs `node --import tsx --test <explicit file list>`. Files not in that list do not run.
- `npm run test:cloud` runs `node --import tsx --test "test/cloud/*.test.ts"` and skips itself without the emulator.
- `npm run build` runs the GUI build and then `tsc -p tsconfig.build.json`.
- Tacet itself always runs as `npx tsx src/cli.ts …` from the checkout, wrapped by `tacet()` in `env.sh`.

"Verification" for each package below means the spec's own checks, run and recorded. No new tests are written, because the spec forbids changing the Tacet checkout.

---

## Shared contract

All packages must use exactly these values. Each is quoted from the spec.

### Paths

| Name | Value | Owner |
|---|---|---|
| `$LAB` | `$HOME/tacet-lab` | WP-D creates; WP-B and WP-C may `mkdir -p` it |
| `$TACET_HOME` | `$LAB/Tacet` | WP-B |
| Throwaway project | `$LAB/project` (git repo, branch `main`, contains `app.ts`, `.gitignore` = `.tacet/local/`, `.tacet/config.json` with MCP `project-tool`) | WP-D |
| Secrets | `$LAB/secrets/` mode 700; `session-secret`, `server-key`, each `openssl rand -hex 32`, mode 600 | WP-D |
| Downloads | `$LAB/downloads/` | WP-C |
| Logs | `$LAB/logs/emulator.log` (WP-C), `$LAB/logs/gateway.log` (written by `start-gateway.sh`) | — |
| Emulator files | `~/.aws/emulator/9297/{emulator_credentials,config,ca.pem,truststore.p12}`, written by the emulator itself | WP-C (running process) |
| Settings | `$LAB/server.json`, generated only by `write-settings.mjs` | WP-E runs it |
| Cognito record | `$LAB/cognito.json` = `{ "issuer": "<iss from the discovery document, e.g. https://cognito-idp.<region>.localhost:9297/<poolId>>", "jwksUri": "https://127.0.0.1:9297/<poolId>/.well-known/jwks.json", "poolId", "clientId" }`. It is the switch that makes `write-settings.mjs` add `auth.issuers` | WP-E |
| HTTPS front | `$LAB/proxy/{key.pem,cert.pem,proxy.mjs}`. **Not started during setup** | WP-D |
| Gateway runtime | `$LAB/project/.tacet/local/{gateway.json,tacet.db}`, written by Tacet | — |
| Report | `$LAB/setup-report.md` | WP-E assembles |
| Per-package notes | `$LAB/logs/wp-<A..E>-notes.md` (see "Hand-off format") | each package |

### Scripts (WP-D writes them with the exact text from spec section 6 or 7C; WP-E runs them)

| File | Interface |
|---|---|
| `$LAB/env.sh` | Sourced. Exports `LAB`, `TACET_HOME`, `GATEWAY=http://127.0.0.1:4747`; defines `tacet <args…>` → `(cd $TACET_HOME && npx tsx src/cli.ts <args> --cwd $LAB/project)` with ExperimentalWarning filtered from stderr |
| `$LAB/emulator-env.sh` | Sourced only by shells that run `aws`. Sets `AWS_ENDPOINT_URL=https://127.0.0.1:9297`, `AWS_SHARED_CREDENTIALS_FILE`, `AWS_CONFIG_FILE`, `AWS_CA_BUNDLE`, `NODE_EXTRA_CA_CERTS` (all under `~/.aws/emulator/9297/`), `AWS_EC2_METADATA_DISABLED=true`, `AWS_DISABLE_HOST_PREFIX_INJECTION=true`, `AWS_REGION=AWS_DEFAULT_REGION=us-east-1`; unsets `AWS_ACCESS_KEY_ID AWS_SECRET_ACCESS_KEY AWS_SESSION_TOKEN AWS_PROFILE` |
| `$LAB/write-settings.mjs` | `node write-settings.mjs [all\|company-and-project\|company-only]` (default `company-and-project`); env `LAB`, `TACET_HOME` required; optional `LAB_OWNERS=a,b`, `LAB_PUBLIC_URL=…`; reads `secrets/server-key` and optional `cognito.json` (copies its optional `jwksUri` into the issuer entry); writes `server.json`; prints one `wrote … (mcpSources …, passes only \| with the emulator's Cognito)` line |
| `$LAB/start-gateway.sh` | Extra args are passed to `tacet serve`. Exports `TACET_SESSION_SECRET` from the file, `COMPANY_DB_KEY=lab-shared-key`, and `NODE_EXTRA_CA_CERTS` if the emulator CA exists. Runs `serve --server-config $LAB/server.json --cwd $LAB/project --conductor mock --worker mock` under nohup and polls `/healthz` 60 × 0.5 s. Exit 0 prints `gateway is up at http://127.0.0.1:4747` |
| `$LAB/stop-gateway.sh` | `tacet stop` |
| `$LAB/make-cognito.sh` | Refuses unless `sts get-caller-identity` gives `000000000000`. Creates pool `tacet-lab`, client `tacet-lab` (flows `ALLOW_ADMIN_USER_PASSWORD_AUTH ALLOW_REFRESH_TOKEN_AUTH`), group `tacet`, users `lab-member` (in `tacet`) and `lab-outsider`, password `Example-Passw0rd!`; reads `issuer` from `$AWS_ENDPOINT_URL/<poolId>/.well-known/openid-configuration`, checks `jwksUri` answers at `127.0.0.1`, writes `cognito.json` |
| `$LAB/id-token.sh <user>` | Prints an ID token on stdout. Always capture it: `T=$(…)` |

Spec section 6 calls these "five small scripts", but it lists six script files plus the proxy: `env.sh`, `emulator-env.sh`, `write-settings.mjs`, `start-gateway.sh`, `stop-gateway.sh`, `proxy/proxy.mjs`, and in 7C `make-cognito.sh` and `id-token.sh`. WP-D writes all of them, copied verbatim. See open question 3.

### Ports (all `127.0.0.1`, never `0.0.0.0` or `localhost`)

| Port | What | Owner |
|---|---|---|
| 9297 | AWS Emulator (HTTPS, CA `~/.aws/emulator/9297/ca.pem`) | WP-C |
| 4747 | Hosted gateway, public listener (the default; if taken, the spec's section 1 says how to move the lab to another port in `env.sh`, `write-settings.mjs` and `proxy/proxy.mjs`) | WP-E |
| random | Gateway loopback listener, recorded in `gateway.json` | Tacet |
| 8443 | HTTPS front `tacet.lab.test` | WP-D creates; nobody starts it in setup |

### Gateway HTTP surface used by setup (from spec section 8; matches `src/server/api.ts`)

- `GET /healthz` returns `ok`.
- `GET /v1/meta` returns `{"ok":true,"result":{"api":1,"mode":"hosted","signIn":{"tokens":<bool>,"passes":true,"login":false},"frameAncestors":[]}}`. `tokens` is `true` only when the Cognito issuer is configured.
- `POST /v1/passes` with `Authorization: Bearer <server-key>` and body `{"userId","name"}` returns `{result:{token}}`.
- `GET /v1/state` returns `200` with `Bearer <token>` and `401` without it.

### Rules every package follows (from the spec, summarised)

- Never print a secret. At most give a length or the first four characters.
- Use `sudo` only for the named installs.
- Stay in `~/tacet-lab`.
- No real AWS credentials, and no `aws configure`.
- Do not install a real coding agent.
- Never modify the Tacet checkout. A failure is a finding: record it and continue with whatever does not depend on it.

### Hand-off format

Each package writes `$LAB/logs/wp-<X>-notes.md` with:

1. A status line: `done`, `done differently`, or `failed`.
2. For each spec section it covers: done as written, done differently (what and why), or failed (exact command and output, secrets removed).
3. The outputs the report needs. These are listed per package below.

WP-E builds `setup-report.md` from these notes.

---

## Work packages

### WP-A — Machine record and system tools (spec sections 2 and 3)

- **Goal:** record the machine, then install git, curl, unzip, gnupg, openssl, ca-certificates and xz-utils with apt, Node ≥ 22.13 (verified tarball into `/usr/local/lib/nodejs`, plus `/etc/profile.d/nodejs.sh`) and AWS CLI v2.
- **Owns:** `/usr/local/lib/nodejs/`, `/etc/profile.d/nodejs.sh`, the AWS CLI install (`/usr/local/aws-cli`, `/usr/local/bin/aws`), the apt packages, temporary `mktemp -d` folders, and `$LAB/logs/wp-A-notes.md`.
- **Must not touch:** anything else in `$LAB`, `~/.aws` (no `aws configure`, no `~/.aws/credentials`), `~/.tacet`.
- **Depends on:** nothing. It needs working `sudo`; without it, stop and report the run as blocked at section 3.
- **Verify:** `sha256sum -c` prints `OK`; `node -v` ≥ v22.13.0; `npm -v`; `git --version`; `aws --version` starts with `aws-cli/2.`. On a distribution without apt, record which package manager was used.
- **Report outputs:** the four section 2 commands (`uname -srm`, `PRETTY_NAME`, `ldd --version | head -1`, `nproc`/`free`/`df`) and the versions of Node, npm, git and the AWS CLI. Flag it if the machine has less than 4 GB of disk or memory, or glibc older than 2.17.

### WP-B — Tacet checkout (spec section 4)

- **Goal:** clone `https://github.com/kirex0/Tacet.git` to `$LAB/Tacet`, choose the branch with the spec's merge-base check (expected result: `main`), confirm hosted mode is present and the `mock:start-worker` count, then run `npm ci` and `npm run build:gui`.
- **Owns:** `$LAB/Tacet/` (all of it, read-only after `npm ci` and `build:gui`) and `$LAB/logs/wp-B-notes.md`.
- **Must not touch:** any tracked file in the checkout (`git status --short` must stay empty; `node_modules` and the GUI build output are ignored files), and everything else in `$LAB`.
- **Depends on:** WP-A's git and Node 22.13+.
- **Verify:** `test -f src/providers/hosted-auth.ts` prints its message, or **stop**; the `grep -c` result is above 0 (otherwise note "group H cannot run"); `npm ci` exits 0; `build:gui` prints `✓ built in`; `git status --short` is empty. If the clone asks for a login, stop and report.
- **Report outputs:** `git log --oneline -1`, the branch name, the grep count, and any `npm ci` warnings.

### WP-C — AWS Emulator (spec section 5)

- **Goal:** download `aws-emulator_<amd64|arm64>.deb` and its `.sig`, import the AWS key, check fingerprint `98BC F336 A3BE 53B7 34E9 67C5 2E5B F49B D940 F624` and `Good signature from "SSM Publishing <ssm-publishing@amazon.com>"`, install with apt, and start `aws-emulator --telemetry off` in the background until `/__admin/health` returns `ok`.
- **Owns:** `$LAB/downloads/`, `$LAB/logs/emulator.log`, the emulator process on port 9297, `~/.aws/emulator/` (written by the emulator), the `aws-emulator` apt package, and the import into the user's GPG keyring. `$LAB/logs/wp-C-notes.md`.
- **Must not touch:** `$LAB/Tacet`, `$LAB/project`, `$LAB/secrets`, the lab scripts, `~/.aws/credentials` and `~/.aws/config`.
- **Depends on:** WP-A's curl, gnupg and `sudo`. It does **not** need Node, Tacet or the AWS CLI. If the fingerprint is wrong or the signature is BAD: delete both files and do not install. WP-E's step 7C is then skipped.
- **Verify:** the health loop prints `ok`; `ls -l ~/.aws/emulator/9297/` shows the four files; port 9297 is bound to `127.0.0.1` only (`ss -ltnp | grep 9297`); optionally, with `emulator-env.sh` sourced (once WP-D has written it), `aws sts get-caller-identity` gives account `000000000000`.
- **Report outputs:** the three lines of `aws-emulator -v`, the fingerprint seen, the signature result, and the emulator PID.

### WP-D — Lab folder, secrets, scripts and HTTPS front (spec section 6, plus writing the two 7C scripts)

- **Goal:** create `$LAB/{secrets,logs,project}`, the throwaway project with its commit, the two secrets, the scripts listed in the contract (exact text from the spec), and the self-signed certificate and `proxy.mjs`.
- **Owns:** `$LAB/project/` (before the gateway first starts), `$LAB/secrets/`, `$LAB/env.sh`, `$LAB/emulator-env.sh`, `$LAB/write-settings.mjs`, `$LAB/start-gateway.sh`, `$LAB/stop-gateway.sh`, `$LAB/make-cognito.sh`, `$LAB/id-token.sh`, `$LAB/proxy/`, and `$LAB/logs/wp-D-notes.md`.
- **Must not touch:** `$LAB/Tacet`, `$LAB/downloads`, `~/.aws`. It must not start the gateway, the proxy or `make-cognito.sh`, and must not create `server.json` or `cognito.json`.
- **Depends on:** WP-A's openssl and git. None of these files need Tacet or the emulator to exist, so it can run alongside WP-B and WP-C.
- **Verify:** `ls -l $LAB/secrets` shows both files as `-rw-------` and the folder as `drwx------`; `wc -c` gives 65 bytes each (64 hex characters plus a newline); `git -C $LAB/project log --oneline` shows one commit, `Lab project`; `openssl x509 … -subject -ext subjectAltName` prints `CN = tacet.lab.test` and `DNS:tacet.lab.test`; `bash -n` passes on every `.sh`; `node --check` passes on `write-settings.mjs` and `proxy.mjs`; the scripts are executable. **Do not run** `write-settings.mjs` to test it. Running it is WP-E's job, and it needs `TACET_HOME` to exist.
- **Report outputs:** the secret lengths, the `openssl x509` lines, and `diff` results showing each script matches the spec text. Mention any place where the heredoc had to be changed.

### WP-E — Gateway start, Cognito, sign-in check and report (spec sections 7, 8, 9 checks, 10)

- **Goal:** in this order:
  1. 7A: `write-settings.mjs` and `start-gateway.sh`; the log says `(hosted)`.
  2. 7B: diagnose if it does not start.
  3. 7C: `make-cognito.sh`, check the token's `iss`, `aud` and `groups`, rewrite the settings and restart. On any difference, record it exactly, delete `cognito.json` and fall back to passes only.
  4. Section 8: the sign-in check.
  5. Section 9: the log secret check and the `~/.tacet` check.
  6. Section 10: write `setup-report.md` from all the notes files and give it as the final answer.
- **Owns:** `$LAB/server.json`, `$LAB/cognito.json`, `$LAB/logs/gateway.log`, the gateway process on port 4747 and its loopback listener, `$LAB/project/.tacet/local/` (from Tacet), `$LAB/setup-report.md`, and `$LAB/logs/wp-E-notes.md`.
- **Must not touch:** the Tacet checkout, the scripts written by WP-D (if a script is wrong, that is a finding and is reported, not fixed), the emulator process (WP-E may restart it only by re-running WP-C's start block, then repeating 7C), and `~/.tacet` (read only).
- **Depends on:** WP-B (the checkout is built) and WP-D (scripts and secrets) for 7A, 7B and 8. Step 7C also needs WP-C (emulator healthy) and WP-A (AWS CLI). The report needs the notes from WP-A to WP-D.
- **Verify:** the section 8 output matches: `ok`, `/v1/meta` with `mode: hosted` and `tokens` true after 7C (false with passes only), `200`, `401`, and `tacet status` showing a loopback address, `0 open worker(s)` and one card `Allow the MCP server "project-tool"…`. `grep -c -f secrets/session-secret logs/gateway.log` prints `0`, and the same for `server-key`. `ss -ltn` shows only `127.0.0.1` listeners for 4747, 9297 and the loopback port. `cd $TACET_HOME && git status --short` is empty.
- **Report outputs:** the whole of `setup-report.md` with the seven headings from spec section 10.

---

## Ordering

```
WP-A ──┬──> WP-B ──┐
       ├──> WP-C ──┼──> WP-E (7A/7B/8 need B+D; 7C also needs C)
       └──> WP-D ──┘
```

- **Can start immediately:** WP-A only. Everything else needs at least one of its tools. If the machine already has git, Node 22.13+, curl, gnupg and openssl, WP-B, WP-C and WP-D can start at once and WP-A can finish the AWS CLI in parallel.
- **After WP-A, in parallel:** WP-B, WP-C and WP-D. They share no files, and none of them binds a port that another one uses.
- **Last:** WP-E. It can start 7A as soon as WP-B and WP-D are done, without waiting for WP-C, because the spec says 7A and 7B do not depend on 7C. It does 7C once WP-C reports a healthy emulator.
- **Concurrency hazard:** WP-A and WP-C both use `sudo apt-get`, and apt holds a lock. Either run WP-C's `apt-get install ./…deb` after WP-A's apt steps finish, or have WP-C retry while the dpkg lock is held. Downloading and verifying the signature can overlap with WP-A.

---

## Open questions

1. **Which machine?** The spec is written for "the owner's spare Linux machine". The worker that wrote this plan ran on a Linux box at `/home/shockey-dev/...` (Linux 6.17, a Tacet checkout already present). Should the implementing workers run on that machine, or on a different spare machine? The setup installs system packages with `sudo` and starts an emulator and a gateway that let a signed-in person run commands, so the answer matters.
2. **Can the workers use `sudo`, and how?** WP-A and WP-C need `sudo` for apt, the Node tarball and the AWS CLI installer. Unattended agents cannot type a password. Is there passwordless `sudo`, will the human run those steps, or should the run stop and report as the spec says?
3. **"Five small scripts".** Section 6 says the lab folder holds five small scripts, but sections 6 and 7C define `env.sh`, `emulator-env.sh`, `write-settings.mjs`, `start-gateway.sh`, `stop-gateway.sh`, `make-cognito.sh`, `id-token.sh` and `proxy/proxy.mjs`. This plan writes all of them as given. Confirm that the count is just loose wording and nothing is missing.
4. **Branch.** PR 5 (`ccr-2943a237-ryz650`) is already merged, so section 4 checks out `main`. `main` now also has the dashboard work (PR 10). The spec author's "Seen" results come from the PR branch. Is `main` at its current head acceptable, or should the run pin the commit the author used? The spec does not name that commit.
5. **Package granularity.** This is a sequential runbook on one shared `$HOME`, not code. Splitting it gains little: only WP-B, WP-C and WP-D run in parallel, and they finish within minutes of each other. Should the conductor run all five packages, or give the whole spec to a single worker with this plan as a checklist? A single worker also avoids the apt-lock and shared-shell hazards.
6. **Emulator package URL and Cognito behaviour.** Resolved by the 2026-11-25 run: AWS Emulator 1.0.611's tokens and discovery document name `https://cognito-idp.<region>.localhost:9297/<poolId>`, a host its certificate does not cover, so the first 7C failed. The spec now has `make-cognito.sh` read the issuer from the discovery document at `127.0.0.1` and write a `jwksUri` at `127.0.0.1`, which `write-settings.mjs` passes on; that worked with no change to Tacet. If a worker still hits a difference, the spec says to fall back to passes only.
7. **Leaving things running.** The spec ends with the emulator and the gateway left running for the tests spec. Is the same conductor run going straight on to `2026-11-25-linux-machine-tests.md`, or should WP-E stop the processes once the report is written?
