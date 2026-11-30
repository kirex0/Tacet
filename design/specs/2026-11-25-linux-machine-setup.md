# Spec 1: Set up the Linux machine for testing hosted Tacet

Written 2026-11-25 for an agent working on the owner's spare Linux machine. Read all of it before you start. A second spec, `2026-11-25-linux-machine-tests.md` in this folder, covers the tests to run once setup is done.

## What this is for

Tacet is a conductor that runs coding agents in parallel. It has just gained an opt-in **hosted mode**: a gateway people reach over a network and sign in to through a website's own login. The owner wants one Linux machine on which hosted mode and a local mock of AWS run side by side, so the pieces can be tested without an AWS account.

Your job is to build that machine's setup, exactly as written, and report what happened. You are not asked to change Tacet.

## What done looks like

1. The machine has git, Node 22.13 or later, the AWS CLI version 2 and the usual small tools.
2. Tacet is cloned at `~/tacet-lab/Tacet`, its dependencies are installed, and its web GUI is built.
3. AWS Emulator is installed from a package whose signature you checked, and it runs on `https://127.0.0.1:9297`.
4. A lab folder `~/tacet-lab` holds a throwaway project, two generated secrets, a settings file, five small scripts and a small HTTPS front for one of the test groups.
5. A hosted Tacet gateway runs on `http://127.0.0.1:4747`, and one sign-in through it works (section 8).
6. You have written the report in section 10.

## Rules

Each rule has its reason, so you can judge cases this spec did not foresee.

- **No real AWS credentials on this machine, ever.** The emulator is the only "AWS" here. If `aws sts get-caller-identity` ever prints an account other than `000000000000`, stop: something is pointed at real AWS.
- **Nothing listens beyond this machine.** Every address in this spec is `127.0.0.1`. Do not bind `0.0.0.0`, open a firewall port or publish a container port. The emulator has no real access control, and Tacet's hosted mode lets a signed-in person run commands on the machine.
- **Do not change Tacet's source, tests or lockfile to make a step pass.** If a step fails, that is a finding. Record it and carry on with the steps that do not depend on it.
- **Do not work around a failure silently.** If you had to do something differently from this spec, say what and why in the report.
- **Never print a secret.** The session secret, the server key and any token go into files or shell variables, never into your report, a log you paste, or a command line someone could read back. Report a value's length or its first four characters at most.
- **Do not install or sign in to a real coding agent** (Claude Code, Kiro, Codex). The lab uses Tacet's built-in mock agent. A real agent needs the owner's own login.
- **Use `sudo` only for the package installs this spec names.** If you cannot use `sudo`, stop and report; do not look for another way to install system software.
- **Stay inside `~/tacet-lab`**, apart from the package installs, `~/.aws/emulator` (which the emulator writes itself) and reading `~/.tacet` (which Tacet reads; see section 9).

## What has been checked, and what has not

| Part | Status |
|---|---|
| The Tacet steps (sections 6, 7A and 8) | Run by the author on 2026-11-25 on Linux with Node 22.23.5, from the commands in this document as written. The outputs shown are from that run. This includes the HTTPS front in section 6. Section 4 (`npm ci`, `npm run build:gui`) was run the same day; the clone itself was not. |
| Installing Node and the AWS CLI (section 3) | Standard commands, **not run by the author**. Judge them by the checks given. |
| Installing AWS Emulator (section 5) | Commands copied from AWS's user guide on 2026-11-24. The author ran the download and the signature check, which passed. **Nobody has started the emulator.** |
| The emulator's Cognito (section 7, step C) | Run on 2026-11-25 against AWS Emulator 1.0.611. The first version of this step failed: the emulator's tokens name an issuer host that its certificate does not cover. The step below is the version that then worked, with no change to Tacet (see the note in 7C). The `make-cognito.sh` text below reads the issuer from the discovery document instead of building it by hand; that one change has not yet been run end to end. |

Where something is not checked, expect that it may differ, and treat a difference as a finding, not as your mistake.

## 1. Names used throughout

| Name | Value |
|---|---|
| Lab folder | `~/tacet-lab` (`$LAB`) |
| Tacet checkout | `~/tacet-lab/Tacet` (`$TACET_HOME`) |
| Throwaway project | `~/tacet-lab/project` |
| Emulator | `https://127.0.0.1:9297`, files in `~/.aws/emulator/9297/` |
| Hosted gateway, public listener | `http://127.0.0.1:4747` |
| HTTPS front (tests group J only) | `https://tacet.lab.test:8443`, on `127.0.0.1`; not started during setup |
| Hosted gateway, loopback listener | a free port chosen at start; recorded in `~/tacet-lab/project/.tacet/local/gateway.json` |
| Tacet branch | `ccr-2943a237-ryz650` (pull request 5 of `kirex0/Tacet`), or `main` once that pull request is merged |

**The gateway's port.** The default is `4747`, and the rest of this spec uses it. If something else on the machine already holds 4747 (for example the owner's own Tacet, as on the first run, where the lab used `4748`), pick another free port and change it in the three files that name it, before the gateway first starts:

- `env.sh`: `GATEWAY="http://127.0.0.1:<port>"`.
- `write-settings.mjs`: both `publicUrl` (`"http://127.0.0.1:<port>"`) and `port: <port>`.
- `proxy/proxy.mjs`: the `port: <port>` it forwards to, and the port in its first-line comment and its log line.

Read 4747 as your port wherever this spec names it, including in the expected outputs. Say in the report which port you used. Do not stop the other program to free 4747.

## 2. Record the machine

Run these and keep the output for the report.

```bash
uname -srm
. /etc/os-release && echo "$PRETTY_NAME"
ldd --version | head -1
nproc; free -h | sed -n 2p; df -h "$HOME" | tail -1
```

Needed: 64-bit Linux on x86_64 or aarch64, glibc 2.17 or later, at least 4 GB of free disk and 4 GB of memory. The steps below are written for Ubuntu or Debian (`apt`). On another distribution use its package manager for section 3 and the RPM package in section 5, and say so in the report.

## 3. System tools

```bash
sudo apt-get update
sudo apt-get install -y git curl unzip gnupg openssl ca-certificates xz-utils
```

**Node 22.** Tacet needs Node 22.13 or later. If `node -v` already prints `v22.13` or later, keep it and skip this block.

```bash
ARCH=$(uname -m); case "$ARCH" in x86_64) NARCH=x64;; aarch64) NARCH=arm64;; *) echo "unsupported: $ARCH"; exit 1;; esac
cd "$(mktemp -d)"
curl -fsSLO https://nodejs.org/dist/latest-v22.x/SHASUMS256.txt
FILE=$(grep -o "node-v22[0-9.]*-linux-$NARCH.tar.xz" SHASUMS256.txt | head -1)
curl -fsSLO "https://nodejs.org/dist/latest-v22.x/$FILE"
grep " $FILE\$" SHASUMS256.txt | sha256sum -c -
sudo mkdir -p /usr/local/lib/nodejs && sudo tar -xJf "$FILE" -C /usr/local/lib/nodejs
echo "export PATH=/usr/local/lib/nodejs/${FILE%.tar.xz}/bin:\$PATH" | sudo tee /etc/profile.d/nodejs.sh
. /etc/profile.d/nodejs.sh
```

The `sha256sum -c` line must print `OK`. If it does not, delete the download and stop.

**AWS CLI version 2.**

```bash
ARCH=$(uname -m)   # x86_64 or aarch64
cd "$(mktemp -d)"
curl -fsSLo awscliv2.zip "https://awscli.amazonaws.com/awscli-exe-linux-$ARCH.zip"
unzip -q awscliv2.zip && sudo ./aws/install
```

**Check.**

```bash
node -v        # v22.13.0 or later
npm -v
git --version
aws --version  # aws-cli/2.x
```

Do not run `aws configure`, and do not create `~/.aws/credentials`. The emulator supplies its own.

## 4. Tacet

```bash
mkdir -p ~/tacet-lab && cd ~/tacet-lab
git clone https://github.com/kirex0/Tacet.git
cd Tacet
git fetch origin
if git merge-base --is-ancestor origin/ccr-2943a237-ryz650 origin/main 2>/dev/null; then
  git checkout main && git pull --ff-only
else
  git checkout ccr-2943a237-ryz650
fi
git log --oneline -1
test -f src/providers/hosted-auth.ts && echo "hosted mode is on this checkout"
grep -c 'mock:start-worker' test/fixtures/mock-agent.ts
npm ci
npm run build:gui
```

- If the clone asks for a login, the repository is private to you: stop and report. Do not paste a token into a command.
- The `test -f` line must print its message. If it does not, you are on a commit without hosted mode: stop and report.
- The `grep` must print a number above `0`. It shows that the mock agent on this checkout can start a worker when a chat message asks it to, which the tests spec's group H needs. If it prints `0`, the checkout is older than that change: carry on, and say in the report that group H cannot run.
- `npm ci` must end without errors. `npm run build:gui` must end with a line like `✓ built in 2s`; warnings about chunk size are normal.

In this lab Tacet is always run from the checkout as `npx tsx src/cli.ts`, because the mock agent exists only in a source checkout. Section 6 wraps that in a shell function called `tacet`.

## 5. AWS Emulator

AWS Emulator is AWS's own free, local mock of the AWS APIs. It keeps everything in memory and forgets it when it stops.

**Download and check the signature.** Use `arm64` in place of `amd64` on an aarch64 machine.

```bash
mkdir -p ~/tacet-lab/downloads && cd ~/tacet-lab/downloads
BASE=https://downloads.aws.com/aws-emulator/packages/aws-emulator/LTS/latest
PACKAGE_FILE=aws-emulator_amd64.deb
curl -fsSLO "$BASE/$PACKAGE_FILE"
curl -fsSLO "$BASE/$PACKAGE_FILE.sig"
curl -fsSLo aws-publishing.asc https://downloads.aws.com/keys/gpg/current.asc
gpg --import aws-publishing.asc
gpg --fingerprint ssm-publishing@amazon.com
gpg --verify "$PACKAGE_FILE.sig" "$PACKAGE_FILE"
```

- The fingerprint must be `98BC F336 A3BE 53B7 34E9 67C5 2E5B F49B D940 F624`.
- The last command must say `Good signature from "SSM Publishing <ssm-publishing@amazon.com>"`. It also warns that the key is not certified; AWS says to ignore that once the fingerprint matches.
- If the fingerprint differs or it says `BAD signature`, delete both files and stop. Do not install.

The package is about 220 MB and unpacks to about 1.2 GB.

**Install.**

```bash
sudo apt-get install -y ./"$PACKAGE_FILE"
aws-emulator -v
```

Record the three lines `aws-emulator -v` prints (version, release date, commit). The emulator is released many times a day, so the version matters to anyone reading your results.

**Start it.** It runs in the foreground, so start it in the background with its log in the lab folder.

```bash
mkdir -p ~/tacet-lab/logs
nohup aws-emulator --telemetry off > ~/tacet-lab/logs/emulator.log 2>&1 &
for i in $(seq 30); do
  curl -sf --cacert ~/.aws/emulator/9297/ca.pem https://127.0.0.1:9297/__admin/health && break
  sleep 1
done; echo
ls -l ~/.aws/emulator/9297/
```

- The loop must print `ok`.
- The folder must hold `emulator_credentials`, `config`, `ca.pem` and `truststore.p12`. The credentials and the certificate are new on every start.
- `--telemetry off` matters: usage reporting to AWS is on by default.
- If port 9297 is taken the emulator exits with `Address already in use`. Find what holds the port; do not pick another port, because the rest of this spec assumes 9297.

## 6. The lab folder

Create the folder, a throwaway project for Tacet to work on, and two secrets.

```bash
export LAB="$HOME/tacet-lab"
mkdir -p "$LAB/secrets" "$LAB/logs" "$LAB/project" && chmod 700 "$LAB/secrets"

cd "$LAB/project" && git init -q -b main
git config user.name "Tacet Lab" && git config user.email "lab@example.invalid"
printf 'export const app = 1;\n' > app.ts
printf '.tacet/local/\n' > .gitignore
mkdir -p .tacet && cat > .tacet/config.json <<'EOF'
{
  "mcp": {
    "project-tool": {
      "description": "A project server, to show what the company setting does to it",
      "command": "node",
      "args": ["-e", "setInterval(() => {}, 1000)"]
    }
  }
}
EOF
git add -A && git commit -q -m "Lab project"

cd "$LAB"
( umask 077; openssl rand -hex 32 > secrets/session-secret; openssl rand -hex 32 > secrets/server-key )
ls -l secrets    # both files -rw-------
```

The two secrets are:

- **The session secret.** Tacet signs its own sign-in tokens with it. Whoever holds it can sign in as anyone.
- **The server key.** It stands in for a website's server, which uses it to ask Tacet for a sign-in pass for a user. Tacet's settings hold only its SHA-256 hash.

Now write five files into `$LAB`.

**`env.sh`** sets the lab's variables and defines `tacet`. Source it in every shell you use for Tacet.

```bash
cat > "$LAB/env.sh" <<'EOF'
export LAB="$HOME/tacet-lab"
export TACET_HOME="$LAB/Tacet"
export GATEWAY="http://127.0.0.1:4747"
# Tacet from the checkout, working on the lab project.
tacet() { ( cd "$TACET_HOME" && npx tsx src/cli.ts "$@" --cwd "$LAB/project" ) 2> >(grep -v -i 'ExperimentalWarning\|trace-warnings' >&2); }
EOF
```

**`emulator-env.sh`** points the AWS CLI at the emulator. Source it only in shells that run `aws`.

```bash
cat > "$LAB/emulator-env.sh" <<'EOF'
export AWS_ENDPOINT_URL=https://127.0.0.1:9297
export AWS_SHARED_CREDENTIALS_FILE="$HOME/.aws/emulator/9297/emulator_credentials"
export AWS_CONFIG_FILE="$HOME/.aws/emulator/9297/config"
export AWS_CA_BUNDLE="$HOME/.aws/emulator/9297/ca.pem"
export NODE_EXTRA_CA_CERTS="$HOME/.aws/emulator/9297/ca.pem"
export AWS_EC2_METADATA_DISABLED=true
export AWS_DISABLE_HOST_PREFIX_INJECTION=true
export AWS_REGION=us-east-1
export AWS_DEFAULT_REGION=us-east-1
unset AWS_ACCESS_KEY_ID AWS_SECRET_ACCESS_KEY AWS_SESSION_TOKEN AWS_PROFILE
EOF
```

Use `127.0.0.1`, never `localhost`: the emulator's certificate and its S3 handling both depend on it.

**`write-settings.mjs`** writes Tacet's server settings file, `$LAB/server.json`. Hosted mode is switched on only by naming this file when Tacet starts.

```bash
cat > "$LAB/write-settings.mjs" <<'EOF'
// Writes $LAB/server.json. Adds the emulator's Cognito as a sign-in service when $LAB/cognito.json exists.
// Usage: node write-settings.mjs [all | company-and-project | company-only]     (default company-and-project)
//        LAB_OWNERS=user-1,user-2 node write-settings.mjs                        (limit the gateway to those users)
//        LAB_PUBLIC_URL=https://tacet.lab.test:8443 node write-settings.mjs      (the address people use, when a front sits before the gateway)
import { createHash } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const lab = process.env.LAB;
const tacetHome = process.env.TACET_HOME;
if (!lab || !tacetHome) throw new Error("Set LAB and TACET_HOME first (source env.sh).");
const sources = process.argv[2] ?? "company-and-project";
const serverKey = readFileSync(join(lab, "secrets", "server-key"), "utf8").trim();
const mockServer = {
  command: join(tacetHome, "node_modules", ".bin", "tsx"),
  args: [join(tacetHome, "test", "fixtures", "mock-mcp.ts")],
};
const settings = {
  publicUrl: process.env.LAB_PUBLIC_URL ?? "http://127.0.0.1:4747",
  port: 4747,
  sessionSecretEnv: "TACET_SESSION_SECRET",
  auth: { serverKeys: [createHash("sha256").update(serverKey).digest("hex")] },
  standard: {
    mcp: {
      "company-db": { description: "The company's internal database (one shared key)", ...mockServer, env: { PROBE: "${env:COMPANY_DB_KEY}" } },
      jira: { description: "Jira (each person's own key)", ...mockServer, env: { PROBE: "${env:JIRA_TOKEN}" }, personalSecrets: ["JIRA_TOKEN"] },
    },
    rules: [{ text: "Follow the company design standards for every user interface." }],
  },
  policy: { mcpSources: sources },
};
if (process.env.LAB_OWNERS) settings.owners = process.env.LAB_OWNERS.split(",");
const cognitoFile = join(lab, "cognito.json");
if (existsSync(cognitoFile)) {
  const { issuer, clientId, jwksUri } = JSON.parse(readFileSync(cognitoFile, "utf8"));
  // jwksUri (optional): the emulator's tokens name a host its certificate does not cover, so the keys are fetched from 127.0.0.1.
  settings.auth.issuers = [{ issuer, audience: clientId, ...(jwksUri ? { jwksUri } : {}), require: [{ claim: "cognito:groups", contains: ["tacet"] }] }];
}
writeFileSync(join(lab, "server.json"), `${JSON.stringify(settings, null, 2)}\n`);
console.log(`wrote ${join(lab, "server.json")} (mcpSources ${sources}${settings.owners ? `, owners ${settings.owners}` : ""}${settings.auth.issuers ? ", with the emulator's Cognito" : ", passes only"})`);
EOF
```

What the settings model, so you can read the results later:

- **`company-db`** is a company MCP server that uses **one shared key** for everyone, `COMPANY_DB_KEY`, which the gateway is started with.
- **`jira`** is a company MCP server whose key is **personal**. The lab never sets `JIRA_TOKEN`, so it must show as unavailable. That is the intended result.
- Both run Tacet's own test MCP server, so nothing is downloaded and no real service is touched.
- **`project-tool`**, in the project's own config, shows what the company setting does to a project's server.
- The company rule shows a rule nobody on the gateway can remove.

**`start-gateway.sh`** and **`stop-gateway.sh`**.

```bash
cat > "$LAB/start-gateway.sh" <<'EOF'
#!/usr/bin/env bash
# Starts the hosted gateway in the background and waits until it answers.
# Anything after the script's name is passed on to "tacet serve", for example: start-gateway.sh --trust ask
set -euo pipefail
. "$HOME/tacet-lab/env.sh"
export TACET_SESSION_SECRET="$(cat "$LAB/secrets/session-secret")"
export COMPANY_DB_KEY="lab-shared-key"          # the shared key for company-db; JIRA_TOKEN is left unset on purpose
CA="$HOME/.aws/emulator/9297/ca.pem"            # lets the gateway trust the emulator when it checks a Cognito token
[ -f "$CA" ] && export NODE_EXTRA_CA_CERTS="$CA"
cd "$TACET_HOME"
nohup npx tsx src/cli.ts serve --server-config "$LAB/server.json" --cwd "$LAB/project" \
  --conductor mock --worker mock "$@" > "$LAB/logs/gateway.log" 2>&1 &
for i in $(seq 60); do
  if curl -sf "$GATEWAY/healthz" > /dev/null; then echo "gateway is up at $GATEWAY"; exit 0; fi
  sleep 0.5
done
echo "the gateway did not come up; see $LAB/logs/gateway.log" >&2; exit 1
EOF

cat > "$LAB/stop-gateway.sh" <<'EOF'
#!/usr/bin/env bash
set -euo pipefail
. "$HOME/tacet-lab/env.sh"
tacet stop
EOF
chmod +x "$LAB/start-gateway.sh" "$LAB/stop-gateway.sh"
```

**An HTTPS front**, for the tests spec's group J. In any real deployment people reach the gateway through an HTTPS address that a proxy or load balancer serves. The lab stands in for that with a certificate it makes for itself and a 20-line Node program. Nothing is installed, and it listens on `127.0.0.1` only. It is not a real proxy: it shows that Tacet behaves correctly behind an HTTPS address, not that any particular proxy is set up correctly.

```bash
. "$LAB/env.sh"
mkdir -p "$LAB/proxy" && cd "$LAB/proxy"
( umask 077; openssl req -x509 -newkey rsa:2048 -nodes -keyout key.pem -out cert.pem -days 30 \
    -subj "/CN=tacet.lab.test" -addext "subjectAltName=DNS:tacet.lab.test" 2> /dev/null )
openssl x509 -in cert.pem -noout -subject -ext subjectAltName

cat > "$LAB/proxy/proxy.mjs" <<'EOF'
// The lab's HTTPS front: https://tacet.lab.test:8443 on this machine, passing every request to the gateway on port 4747.
import { readFileSync } from "node:fs";
import { request } from "node:http";
import { createServer } from "node:https";
import { join } from "node:path";

const lab = process.env.LAB;
if (!lab) throw new Error("Set LAB first (source env.sh).");
const tls = { key: readFileSync(join(lab, "proxy", "key.pem")), cert: readFileSync(join(lab, "proxy", "cert.pem")) };

createServer(tls, (req, res) => {
  const upstream = request(
    { host: "127.0.0.1", port: 4747, method: req.method, path: req.url, headers: req.headers },
    (answer) => {
      res.writeHead(answer.statusCode ?? 502, answer.headers);
      answer.pipe(res);
    },
  );
  upstream.on("error", () => {
    if (!res.headersSent) res.writeHead(502, { "content-type": "text/plain" });
    res.end("the gateway did not answer");
  });
  res.on("close", () => upstream.destroy());
  req.pipe(upstream);
}).listen(8443, "127.0.0.1", () => console.log("proxy: https://tacet.lab.test:8443 -> http://127.0.0.1:4747 (this machine only)"));
EOF
cd "$LAB"
```

The `openssl x509` line must print `subject=CN = tacet.lab.test` (spacing varies with the OpenSSL version) and `DNS:tacet.lab.test`. The name `tacet.lab.test` is never added to the machine's hosts file: the tests tell `curl` where it lives. The front passes the `Host` header through unchanged, which is what Tacet's check of the public address relies on. Do not start it now; group J starts and stops it.

## 7. Start the gateway

**A. Write the settings and start.**

```bash
. ~/tacet-lab/env.sh
node "$LAB/write-settings.mjs"
"$LAB/start-gateway.sh"
grep -v -i 'ExperimentalWarning\|trace-warnings' "$LAB/logs/gateway.log"
```

Expected, from the author's run:

```
wrote /home/<you>/tacet-lab/server.json (mcpSources company-and-project, passes only)
gateway is up at http://127.0.0.1:4747
Tacet gateway listening on http://127.0.0.1:4747 (hosted)
conductor: mock   workers: mock   project: /home/<you>/tacet-lab/project
```

- The word `(hosted)` must be there. If the log shows a one-time sign-in link instead, the settings file was not picked up.
- In hosted mode the gateway prints **no** sign-in link. That is correct.
- A warning about SQLite being experimental is normal.

**B. If it does not start.** The log names the reason. The common ones:

| Log says | Meaning |
|---|---|
| `could not use server settings ...` followed by lines | A problem in `server.json`, one line each. `sessionSecretEnv names TACET_SESSION_SECRET, which is not set` means the secret file is empty or missing. |
| `port 4747 is already in use` | Something else holds the port. Tacet does not pick another. If it is a gateway from this lab, stop it; otherwise move the lab to another port as described under "The gateway's port" in section 1. |
| `Tacet is already running for this project` | A gateway from an earlier attempt is still up. Run `~/tacet-lab/stop-gateway.sh`. |

**C. Add the emulator's Cognito as a sign-in service.** This creates a user pool, an app, a group and two users in the emulator, so the gateway can be tested with tokens from a sign-in service. Do steps A and B first; they do not depend on this.

Why `cognito.json` holds both an `issuer` and a `jwksUri`: AWS Emulator 1.0.611 puts `https://cognito-idp.<region>.localhost:9297/<poolId>` in its tokens' `iss` and in its discovery document, not `https://127.0.0.1:9297/<poolId>`. Its certificate covers only `localhost`, `127.0.0.1` and `::1`, and the emulator has no setting for either, so Tacet cannot fetch the keys at the address the discovery document gives. Tacet's issuer entries take an optional `jwksUri` (`docs/hosted-mode.md`): with it, Tacet fetches the keys from that address, skips the discovery document, and still checks `iss` against `issuer` exactly. So `issuer` is the name the tokens use, and `jwksUri` is the same keys at `127.0.0.1`. No hosts-file change is needed. `make-cognito.sh` reads the issuer from the discovery document, which it fetches at `127.0.0.1`, rather than building the host name itself.

```bash
cat > "$LAB/make-cognito.sh" <<'EOF'
#!/usr/bin/env bash
# Creates a Cognito user pool with two users in the emulator and writes $LAB/cognito.json.
set -euo pipefail
. "$HOME/tacet-lab/env.sh"; . "$LAB/emulator-env.sh"
A() { aws --endpoint-url "$AWS_ENDPOINT_URL" "$@"; }
ACCOUNT=$(A sts get-caller-identity --query Account --output text)
[ "$ACCOUNT" = "000000000000" ] || { echo "account is $ACCOUNT, not the emulator's. Stopping; nothing was created." >&2; exit 1; }
PASSWORD='Example-Passw0rd!'
POOL=$(A cognito-idp create-user-pool --pool-name tacet-lab --query UserPool.Id --output text)
CLIENT=$(A cognito-idp create-user-pool-client --user-pool-id "$POOL" --client-name tacet-lab \
  --explicit-auth-flows ALLOW_ADMIN_USER_PASSWORD_AUTH ALLOW_REFRESH_TOKEN_AUTH --query UserPoolClient.ClientId --output text)
A cognito-idp create-group --user-pool-id "$POOL" --group-name tacet > /dev/null
for U in lab-member lab-outsider; do
  A cognito-idp admin-create-user --user-pool-id "$POOL" --username "$U" --message-action SUPPRESS > /dev/null
  A cognito-idp admin-set-user-password --user-pool-id "$POOL" --username "$U" --password "$PASSWORD" --permanent
done
A cognito-idp admin-add-user-to-group --user-pool-id "$POOL" --username lab-member --group-name tacet
# The issuer is whatever the emulator's discovery document says; its tokens use the same name. The keys are fetched
# from 127.0.0.1, because the emulator's certificate does not cover the host the discovery document names.
ISSUER=$(curl -sf --cacert "$AWS_CA_BUNDLE" "$AWS_ENDPOINT_URL/$POOL/.well-known/openid-configuration" \
  | node -pe 'JSON.parse(require("fs").readFileSync(0,"utf8")).issuer')
JWKS="$AWS_ENDPOINT_URL/$POOL/.well-known/jwks.json"
curl -sf -o /dev/null --cacert "$AWS_CA_BUNDLE" "$JWKS" || { echo "the emulator's keys did not answer at $JWKS" >&2; exit 1; }
printf '{ "issuer": "%s", "jwksUri": "%s", "poolId": "%s", "clientId": "%s" }\n' "$ISSUER" "$JWKS" "$POOL" "$CLIENT" > "$LAB/cognito.json"
echo "wrote $LAB/cognito.json for pool $POOL"
EOF

cat > "$LAB/id-token.sh" <<'EOF'
#!/usr/bin/env bash
# Prints an ID token for lab-member or lab-outsider. Capture it in a variable; do not let it reach the screen.
set -euo pipefail
. "$HOME/tacet-lab/env.sh"; . "$LAB/emulator-env.sh"
POOL=$(node -pe 'JSON.parse(require("fs").readFileSync(process.argv[1],"utf8")).poolId' "$LAB/cognito.json")
CLIENT=$(node -pe 'JSON.parse(require("fs").readFileSync(process.argv[1],"utf8")).clientId' "$LAB/cognito.json")
aws --endpoint-url "$AWS_ENDPOINT_URL" cognito-idp admin-initiate-auth --user-pool-id "$POOL" --client-id "$CLIENT" \
  --auth-flow ADMIN_USER_PASSWORD_AUTH --auth-parameters "USERNAME=$1,PASSWORD=Example-Passw0rd!" \
  --query AuthenticationResult.IdToken --output text
EOF
chmod +x "$LAB/make-cognito.sh" "$LAB/id-token.sh"

"$LAB/make-cognito.sh"
```

Then check that the token names the issuer the settings will use, and restart the gateway with it:

```bash
T=$("$LAB/id-token.sh" lab-member)
node -e 'const p=JSON.parse(Buffer.from(process.argv[1].split(".")[1],"base64url"));console.log("iss:",p.iss,"\naud:",p.aud,"\ngroups:",p["cognito:groups"])' "$T"
cat "$LAB/cognito.json"; unset T

"$LAB/stop-gateway.sh"
node "$LAB/write-settings.mjs"       # now says: with the emulator's Cognito
"$LAB/start-gateway.sh"
```

Expected, from the 2026-11-25 run (your pool id and client id will differ):

```
iss: https://cognito-idp.us-east-1.localhost:9297/us-east-1_<pool>
aud: <clientId>
groups: [ 'tacet' ]
{ "issuer": "https://cognito-idp.us-east-1.localhost:9297/us-east-1_<pool>", "jwksUri": "https://127.0.0.1:9297/us-east-1_<pool>/.well-known/jwks.json", "poolId": "us-east-1_<pool>", "clientId": "<clientId>" }
wrote /home/<you>/tacet-lab/server.json (mcpSources company-and-project, with the emulator's Cognito)
gateway is up at http://127.0.0.1:4747
```

- `iss` must equal the `issuer` in `cognito.json`, character for character. `aud` must equal `clientId`. `groups` must be `[ 'tacet' ]`.
- `jwksUri` must start with `https://127.0.0.1:9297/`. The gateway trusts the emulator's certificate through `NODE_EXTRA_CA_CERTS`, which `start-gateway.sh` sets.
- If a later emulator names `https://127.0.0.1:9297/<poolId>` as its issuer, the same script still works: `issuer` and `jwksUri` then share a host.
- **If any `aws` or `curl` call fails, or the issuer, audience or groups differ:** do not change Tacet. Record the exact command, the error or the differing values (these are not secret), delete `$LAB/cognito.json`, re-run `node "$LAB/write-settings.mjs"` and restart the gateway with passes only. Then continue; the tests spec marks which tests need Cognito.
- An error naming HTTP 501 means the emulator has not implemented that operation.
- The emulator forgets everything when it stops. After any emulator restart, run `make-cognito.sh` again, then `write-settings.mjs`, then restart the gateway: the pool id, and with it the issuer, will have changed.

## 8. Confirm the setup with one sign-in

```bash
. ~/tacet-lab/env.sh
curl -s "$GATEWAY/healthz"; echo
curl -s "$GATEWAY/v1/meta"; echo
PASS=$(curl -s -X POST "$GATEWAY/v1/passes" -H "Authorization: Bearer $(cat "$LAB/secrets/server-key")" \
  -H "Content-Type: application/json" -d '{"userId":"user-1","name":"Uma Example"}')
TOKEN=$(printf '%s' "$PASS" | node -pe 'JSON.parse(require("fs").readFileSync(0,"utf8")).result.token')
curl -s -o /dev/null -w '%{http_code}\n' "$GATEWAY/v1/state" -H "Authorization: Bearer $TOKEN"
curl -s -o /dev/null -w '%{http_code}\n' "$GATEWAY/v1/state"
tacet status
```

Expected:

```
ok
{"ok":true,"result":{"api":1,"mode":"hosted","signIn":{"tokens":true,"passes":true,"login":false},"frameAncestors":[]}}
200
401
Running at http://127.0.0.1:<some port> (pid <n>).
0 open worker(s), 0 closed, 1 open card(s).
  card <id>  Allow the MCP server "project-tool" from this project?
```

- `"tokens"` is `true` once step 7C succeeded (as shown), `false` if you fell back to passes only.
- The address `tacet status` prints is the loopback listener, not 4747 (or the port you chose). That is correct: commands on the same machine use it.
- One open card is the gateway asking whether to allow `project-tool`. Leave it.

If all of that matches, setup is complete. Leave the emulator and the gateway running and go on to the tests spec.

## 9. Things to know while it runs

- **Stopping and starting.** `~/tacet-lab/stop-gateway.sh`, then `~/tacet-lab/start-gateway.sh`. To stop the emulator, find it with `pgrep -x aws-emulator` and send it `kill <pid>` (a plain `kill`, so it cleans up its files).
- **What survives a restart.** Tacet keeps its state in `~/tacet-lab/project/.tacet/local/tacet.db`. The emulator keeps nothing.
- **Tacet reads `~/.tacet/` in the home folder** for a person's own MCP servers, their approvals and their appearance settings. On a fresh machine it does not exist. If it does, its MCP servers will show up in listings as personal servers; note that in the report and do not delete anything there.
- **Logs.** `~/tacet-lab/logs/gateway.log` and `~/tacet-lab/logs/emulator.log`. Check that neither contains the session secret or the server key before you quote from them: `grep -c -f ~/tacet-lab/secrets/session-secret ~/tacet-lab/logs/gateway.log` must print `0`.
- **The guide.** `~/tacet-lab/Tacet/docs/hosted-mode.md` explains every setting and each way of signing in.

## 10. Report back

Write `~/tacet-lab/setup-report.md` with these headings, and give the same text as your final answer.

1. **Result:** one line: setup complete, complete with exceptions, or blocked at section N.
2. **Machine:** the output of section 2.
3. **Versions:** Node, npm, git, AWS CLI, the three lines of `aws-emulator -v`, and Tacet's `git log --oneline -1` with its branch.
4. **Each section 3 to 8:** done as written, done differently (what and why), or failed (the exact command and its output, with secrets removed).
5. **Cognito (step 7C):** worked, or what differed. This is the answer nobody has yet, so be exact.
6. **Anything you changed outside `~/tacet-lab`.**
7. **Left running:** which processes, on which ports.

Do not include the session secret, the server key or any token.
