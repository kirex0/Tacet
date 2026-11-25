<a id="top"></a>

<p align="center">
  <img src="../docs/assets/mascot-conducting.svg" width="128" alt="">
</p>

<h1 align="center">Setting up a mock AWS to try a hosted Tacet</h1>

<p align="center">
  <img alt="type: guide" src="https://img.shields.io/badge/type-guide-2f7df6.svg">
  <img alt="written: 24 Nov 2026" src="https://img.shields.io/badge/written-24%20Nov%202026-5a5a66.svg">
  <img alt="reading time: 11 min" src="https://img.shields.io/badge/reading%20time-11%20min-5a5a66.svg">
  <img alt="status: draft" src="https://img.shields.io/badge/status-draft-f0b454.svg">
</p>

<p align="center">
  <a href="README.md">All reports</a>
  &nbsp;·&nbsp;
  <a href="../README.md">Tacet</a>
  &nbsp;·&nbsp;
  <a href="../docs/README.md">Documentation</a>
</p>

> [!TIP]
> **At a glance**
>
> | Part | What you do | Needed? |
> |---|---|---|
> | [1. Set up the mock](#part-1-set-up-the-mock) | Install AWS Emulator on a Linux machine and point a shell at it | Yes |
> | [2. What a hosted Tacet would look like](#part-2-what-a-hosted-tacet-would-look-like) | Create the proposed storage layout in the mock and check Node can reach it | Yes |
> | [3. Seeing a worker container run](#part-3-seeing-a-worker-container-run-optional) | Add Floci, which really starts containers | Optional |
> | [4. What you can test today](#part-4-what-you-can-test-today-and-what-comes-first) | What works now and what Tacet must build first | Read |

This guide gets a mock AWS running on a spare machine and lays out, inside it, where every piece of a hosted Tacet would be stored. It ends with what you can test on it today and what has to be built first.

<details>
<summary><b>Contents</b></summary>

- [What you end up with](#what-you-end-up-with)
- [Part 1: Set up the mock](#part-1-set-up-the-mock)
- [Part 2: What a hosted Tacet would look like](#part-2-what-a-hosted-tacet-would-look-like)
- [Part 3: Seeing a worker container run (optional)](#part-3-seeing-a-worker-container-run-optional)
- [Part 4: What you can test today, and what comes first](#part-4-what-you-can-test-today-and-what-comes-first)
- [Limits to keep in mind](#limits-to-keep-in-mind)
- [Sources](#sources)

</details>

> [!IMPORTANT]
> **Two things to know before you start**
>
> - **Tacet has no cloud code yet.** There is no AWS SDK in the project and gateway start-up is hard-wired to the local providers (`src/settings.ts:151-168`). So this guide gives you the mock, the storage layout and a way to look at it. It cannot make Tacet run in hosted mode today.
> - **How far these steps were checked.** The install and connection commands are copied from AWS's own user guide, read on 2026-11-24. I downloaded the package and ran the signature check here, and it passed. I could not start the emulator in my session (it was blocked), so everything from "Start it" onwards is unrun. The storage layout in part 2 is my proposal, not something in the code.

## What you end up with

| Piece | What it is | Where it listens |
|---|---|---|
| AWS Emulator | AWS's own free mock of the AWS APIs. Holds the database tables, file bucket, secrets, schedules and sign-in pool. | `https://127.0.0.1:9297` |
| Floci (optional) | A third-party mock that really starts containers. Only needed to see a worker container run, because AWS Emulator records ECS tasks without running them. | `http://localhost:4566` |
| A Tacet checkout | The existing Tacet, in local mode, for comparison. | `http://127.0.0.1:4747` |

## Part 1: Set up the mock

### 1. Set the machine up as Linux

Use Linux, and I suggest Ubuntu 24.04 LTS. The reasons:

- **The emulator runs natively on Linux only.** On Windows it has to run inside Docker, which adds a layer and puts its files at different paths.
- **A hosted Tacet runs on Linux.** Tacet has only been run on Windows so far, so a Linux machine also shows you what breaks there.
- **The optional container mock in part 3 needs Linux containers.**
- **It is what I checked.** The package I verified is the Debian one, on Ubuntu 24.04.

What the machine needs:

- **Processor:** x86_64 or Arm, with glibc 2.17 or later (any current Ubuntu has it).
- **Room:** the Debian package is a 219 MB download and unpacks to about 1.2 GB (measured here). AWS says it uses about 160 MiB of memory when idle and grows as you create things.
- **Privacy:** AWS says to run it on a machine nobody else can sign in to. Other users and programs on the same machine can reach its ports.
- **Tools:** the AWS CLI version 2, Node 22.13 or later, git, and Docker if you want part 3.

### 2. Install it

Download the package and its signature, then check the signature before installing. Swap `amd64` for `arm64` on an Arm machine.

```bash
BASE=https://downloads.aws.com/aws-emulator/packages/aws-emulator/LTS/latest
PACKAGE_FILE=aws-emulator_amd64.deb
curl -fsSLO $BASE/$PACKAGE_FILE
curl -fsSLO $BASE/$PACKAGE_FILE.sig
curl -fsSLo aws-publishing.asc https://downloads.aws.com/keys/gpg/current.asc
gpg --import aws-publishing.asc
gpg --fingerprint ssm-publishing@amazon.com
gpg --verify $PACKAGE_FILE.sig $PACKAGE_FILE
```

The fingerprint must be `98BC F336 A3BE 53B7 34E9 67C5 2E5B F49B D940 F624` and the last command must say `Good signature`. It will also warn that the key is not certified; AWS says to ignore that once the fingerprint matches. If it says `BAD signature`, delete both files and stop.

```bash
sudo apt-get install -y ./$PACKAGE_FILE
aws-emulator -v
```

The emulator is released many times a day. The newest packaged version on 2026-11-24 was `1.0.603.1`. To install one exact version, replace the file name with `aws-emulator_<version>-1_amd64.deb` under `.../LTS/` (without `latest/`); the full list is at `https://downloads.aws.com/aws-emulator/packages/aws-emulator/LTS/versions.json`. AWS publishes security fixes only in the latest release.

### 3. Start it

```bash
aws-emulator --telemetry off
```

It stays in that terminal and serves HTTPS on `127.0.0.1:9297`, reachable only from the same machine.

- **Usage reporting is on by default.** `--telemetry off` turns it off for this run; `export EMULATOR_TELEMETRY=off` does the same for every run from that shell.
- **It writes four files** to `~/.aws/emulator/9297/`: `emulator_credentials`, `config`, `ca.pem` and `truststore.p12`. The keys and certificate are new on every start.
- **Nothing is kept.** Everything you create lives in memory and is gone when it stops (Ctrl+C). That is why part 2 puts the layout in a script you can re-run.
- **Memory cap (optional):** `systemd-run --user --scope -p MemoryMax=2G -p MemorySwapMax=0 aws-emulator --telemetry off`.

### 4. Point a shell at it

In a second terminal on the same machine:

```bash
export AWS_ENDPOINT_URL=https://127.0.0.1:9297
export AWS_SHARED_CREDENTIALS_FILE=~/.aws/emulator/9297/emulator_credentials
export AWS_CONFIG_FILE=~/.aws/emulator/9297/config
export AWS_CA_BUNDLE=~/.aws/emulator/9297/ca.pem
export NODE_EXTRA_CA_CERTS=~/.aws/emulator/9297/ca.pem
export AWS_EC2_METADATA_DISABLED=true
export AWS_DISABLE_HOST_PREFIX_INJECTION=true
export AWS_REGION=us-east-1
export AWS_DEFAULT_REGION=us-east-1
unset AWS_ACCESS_KEY_ID AWS_SECRET_ACCESS_KEY AWS_SESSION_TOKEN AWS_PROFILE
```

Save these lines as a file such as `~/emulator-env.sh` and run `source ~/emulator-env.sh` in each new terminal.

- **`NODE_EXTRA_CA_CERTS` is the one Tacet needs.** Node ignores `AWS_CA_BUNDLE`, and it must be set before the Node process starts.
- **Use `127.0.0.1`, not `localhost`.** With `localhost` the JavaScript SDK puts the bucket name in the host name and S3 requests miss the emulator.
- **The `unset` line matters.** If real AWS keys are in the environment, the SDK signs with them and the emulator rejects the request. And if `AWS_ENDPOINT_URL` is missing, your commands go to real AWS.

Check that you are talking to the mock:

```bash
curl --cacert ~/.aws/emulator/9297/ca.pem https://127.0.0.1:9297/__admin/health
aws sts get-caller-identity
```

The first prints `ok`. The second must show account `000000000000`. If it shows your own account number, stop: you are talking to real AWS.

### 5. Reaching it from your main machine (optional)

The emulator only listens on the machine it runs on, and AWS says not to open it to the network. Two ways to work with it from elsewhere, neither tested:

- **Simplest:** sign in to the spare machine over SSH and work there.
- **Tunnel:** on your main machine run `ssh -N -L 9297:127.0.0.1:9297 <user>@<spare-machine>`, copy `emulator_credentials` and `ca.pem` from the spare machine's `~/.aws/emulator/9297/` with `scp`, and set the variables from step 4 to the copies. Leave `AWS_CONFIG_FILE` unset, because the emulator's `config` file holds paths from the other machine. The files change on every emulator start, so copy them again each time.

## Part 2: What a hosted Tacet would look like

This is a proposal. The resource names are mine and nothing here exists in Tacet's code.

### Where everything would live

| What | Today (local) | Hosted |
|---|---|---|
| Steering files, `AGENTS.md`, `CLAUDE.md`, the `.claude/` and `.kiro/` folders | In your repository | **Stay in the repository.** Each worker clones the repo into its own container, so the agent loads them exactly as it does now. |
| Your personal steering and agent settings (`~/.kiro/steering/`, `~/.claude/`, `~/.codex/`) | Your home folder | **These do not exist in a worker container.** Team-wide ones get built into the worker image; personal ones go to the file bucket per user and are copied into the worker's home folder when it starts. Kiro's own docs say its cloud sandbox cannot read the personal steering folder and offer an upload for the same reason. |
| Project settings and agent profiles | `.tacet/config.json` in the repo | Stay in the repository. |
| MCP servers the project declares | The `mcp` part of `.tacet/config.json` | Stay in the repository. |
| MCP servers you use in every project | `~/.tacet/mcp.json` | Database, one record per user. |
| Your approvals of project MCP servers | `~/.tacet/approved-mcp.json` | Database, one record per user. Today's rule that approval is kept outside the project still holds. |
| Secrets that MCP entries read with `${env:NAME}` | The gateway's environment | Secrets Manager, one secret per name. |
| Where MCP servers run | Started by the gateway, on your machine | Started by the gateway, in the gateway's container. Workers reach them through the gateway, as they do now. |
| Standing rules and lessons | `.tacet/rules.json` in the repo | Database. Tacet writes these while it runs, and a hosted gateway has no checkout to write into. Export to the repo could stay as an option. |
| Schedules | `.tacet/schedules.json` plus a 30-second timer | EventBridge Scheduler, firing into a queue the gateway reads. |
| Event log and worker, card, question and pull-request records | SQLite at `.tacet/local/tacet.db` | Database (DynamoDB). |
| Kept copies of workers' files and artifacts | `.tacet/local/files/` | File bucket (S3). |
| Each agent's own saved session, needed to resume a worker | The agent's folder in your home directory | File bucket, copied back in before a resume. |
| Worktrees | `.tacet/local/worktrees/` | Each worker's own clone inside its container. Its branch is pushed to your git host. |
| Themes and appearance | `~/.tacet/` and `.tacet/themes/` | Project themes stay in the repo; personal ones go to the database per user. |
| Sign-in | One random token per run | Cognito user pool. |
| Notices | One webhook | SNS topic. |
| Logs | `.tacet/local/gateway.log` | CloudWatch Logs. |
| Workers | Processes on your machine | ECS tasks. |

Three things change for MCP servers once the gateway is no longer on your own machine:

- **Servers that drive something on your computer stop working.** A desktop app or a local browser is not reachable from a hosted gateway. Servers reached by URL, and ones that only need a command and a secret, carry over.
- **Servers that need to see a worker's files will not see them.** The server runs beside the gateway and the files are in the worker's container. This limit exists today for worktrees; hosting makes it stricter.
- **Commands a server needs must be in the gateway's image.** An entry such as `npx -y @modelcontextprotocol/server-postgres` needs Node and network access wherever the gateway runs.

### Build that layout in the mock

Save this as a script on the spare machine and run it in the shell from step 4. Re-run it after every emulator restart. `demo` stands for one project.

```bash
#!/usr/bin/env bash
# Untested sketch: creates the proposed hosted-Tacet layout in the mock.
set -euo pipefail
aws sts get-caller-identity --query Account --output text | grep -qx 000000000000 \
  || { echo "Not talking to the emulator. Stopping."; exit 1; }

# Database: event log, documents, per-user settings
aws dynamodb create-table --table-name tacet-events --billing-mode PAY_PER_REQUEST \
  --attribute-definitions AttributeName=project,AttributeType=S AttributeName=seq,AttributeType=N \
  --key-schema AttributeName=project,KeyType=HASH AttributeName=seq,KeyType=RANGE
aws dynamodb create-table --table-name tacet-docs --billing-mode PAY_PER_REQUEST \
  --attribute-definitions AttributeName=pk,AttributeType=S AttributeName=id,AttributeType=S \
  --key-schema AttributeName=pk,KeyType=HASH AttributeName=id,KeyType=RANGE
aws dynamodb create-table --table-name tacet-users --billing-mode PAY_PER_REQUEST \
  --attribute-definitions AttributeName=userId,AttributeType=S AttributeName=item,AttributeType=S \
  --key-schema AttributeName=userId,KeyType=HASH AttributeName=item,KeyType=RANGE

# File bucket: kept worker files, agent sessions, personal agent settings
aws s3api create-bucket --bucket tacet-files

# Secrets, schedules, notices, sign-in, logs, workers
aws secretsmanager create-secret --name tacet/demo/env/DEV_DB_URL --secret-string 'postgres://example.invalid/dev'
aws sqs create-queue --queue-name tacet-schedule-fires
aws scheduler create-schedule-group --name tacet-demo
aws sns create-topic --name tacet-notices
aws cognito-idp create-user-pool --pool-name tacet-users
aws logs create-log-group --log-group-name /tacet/gateway
aws ecs create-cluster --cluster-name tacet

# A few sample records so there is something to look at
aws dynamodb put-item --table-name tacet-docs --item \
  '{"pk":{"S":"demo#rules"},"id":{"S":"rule-1"},"body":{"S":"{\"text\":\"Only use Angular Material for UI\"}"}}'
aws dynamodb put-item --table-name tacet-users --item \
  '{"userId":{"S":"user-1"},"item":{"S":"mcp#figma"},"body":{"S":"{\"url\":\"https://example.invalid/mcp\"}"}}'
echo "kept worker file" > /tmp/sample.txt
aws s3 cp /tmp/sample.txt s3://tacet-files/projects/demo/workers/w-0001/files/f-0001
aws s3 cp /tmp/sample.txt s3://tacet-files/users/user-1/agent-home/.kiro/steering/personal.md
```

Then look at it:

```bash
aws dynamodb list-tables
aws dynamodb scan --table-name tacet-docs
aws s3 ls s3://tacet-files --recursive
aws secretsmanager list-secrets --query 'SecretList[].Name'
aws scheduler list-schedule-groups
aws cognito-idp list-user-pools --max-results 10
aws ecs list-clusters
```

If a command answers with HTTP 501, the emulator has not implemented that operation yet. Note which one; that is useful to know before building against it.

### Check that Node can reach it

Tacet is a Node program, and AWS's own release checks skip the JavaScript SDK, so confirm this early. In a scratch folder outside the Tacet checkout, in the shell from step 4:

```bash
mkdir ~/tacet-mock-check && cd ~/tacet-mock-check
npm init -y && npm install @aws-sdk/client-dynamodb @aws-sdk/client-s3
```

```js
// check.mjs — untested sketch
import { DynamoDBClient, ListTablesCommand } from "@aws-sdk/client-dynamodb";
import { S3Client, ListObjectsV2Command } from "@aws-sdk/client-s3";

const tables = await new DynamoDBClient({}).send(new ListTablesCommand({}));
console.log("tables:", tables.TableNames);

const objects = await new S3Client({ forcePathStyle: true }).send(
  new ListObjectsV2Command({ Bucket: "tacet-files" }));
console.log("files:", (objects.Contents ?? []).map((o) => o.Key));
```

```bash
node check.mjs
```

A certificate error means `NODE_EXTRA_CA_CERTS` was not set before Node started.

## Part 3: Seeing a worker container run (optional)

AWS Emulator will accept `aws ecs run-task` and record it, but no container starts. To watch one actually run, start Floci on the same machine. It needs Docker and, from its README, the Docker socket:

```bash
docker run -d --name floci -p 127.0.0.1:4566:4566 \
  -v /var/run/docker.sock:/var/run/docker.sock -u root floci/floci:latest
```

Use it from a **separate terminal**, because it takes a different address and any made-up keys:

```bash
export AWS_ENDPOINT_URL=http://localhost:4566
export AWS_DEFAULT_REGION=us-east-1
export AWS_ACCESS_KEY_ID=test
export AWS_SECRET_ACCESS_KEY=test
```

Things to know:

- **The two mocks do not share anything.** A secret or table created in AWS Emulator does not exist in Floci.
- **Floci is a third-party project with no independent track record,** and mounting the Docker socket gives it control of Docker on that machine. Use a machine you do not mind that on.
- **I have not run it.** The command above is from its README, with the port limited to the machine itself.
- **Tacet cannot start workers through it yet.** That needs the worker changes described in `reports/Where to run Tacet cloud workers.md`.

## Part 4: What you can test today, and what comes first

| You can do now | Needs building in Tacet first |
|---|---|
| Stand the mock up and confirm Node and the AWS CLI reach it | A storage provider that uses the database instead of SQLite |
| Create the layout above and see which AWS operations the mock supports | A file store on the bucket; a secrets reader; schedule and notice adapters; a Cognito sign-in provider |
| Clone Tacet on the spare machine and run `npm ci && npm test` | A way to choose cloud providers at start-up, and a gateway that can listen on more than `127.0.0.1` |
| | Workers in containers: the workspace changes in the cloud-workers report |

The third item in the left column is worth doing on a Linux machine for its own sake. Tacet's CI only requires Windows today and the README calls Linux untested, and a hosted version runs on Linux.

## Limits to keep in mind

- **Not a security test.** AWS says the emulator does not evaluate permissions the way AWS does.
- **One Region, one account.** Use `us-east-1` for everything.
- **Not for long runs.** AWS has not tested it for long-running use; restart it between test sessions. `--idle-timeout <seconds>` makes it stop by itself.
- **Test data only.** No real AWS keys and no real customer data.
- **Passing on the mock is not passing on AWS.** A small real-AWS check is still needed before anyone relies on a hosted Tacet.

## Sources

<details>
<summary>The pages this guide was written from</summary>

- AWS Emulator User Guide, read 2026-11-24: [Setting up](https://docs.aws.amazon.com/emulator/latest/userguide/setting-up.html), [Linux](https://docs.aws.amazon.com/emulator/latest/userguide/getting-started-linux.html), [Docker, if you ever need it on Windows or macOS](https://docs.aws.amazon.com/emulator/latest/userguide/getting-started-docker.html), [Pointing your SDK](https://docs.aws.amazon.com/emulator/latest/userguide/point-sdk-to-emulator.html), [Command reference](https://docs.aws.amazon.com/emulator/latest/userguide/cli-reference.html), [Versions](https://docs.aws.amazon.com/emulator/latest/userguide/versioning.html), [Security](https://docs.aws.amazon.com/emulator/latest/userguide/security.html), [Telemetry](https://docs.aws.amazon.com/emulator/latest/userguide/telemetry.html)
- [Floci README](https://github.com/floci-io/floci), read 2026-11-24
- [Kiro steering docs](https://kiro.dev/docs/steering/), read 2026-11-24
- Tacet's current storage locations: `research_notes/Tacet cloud testing with AWS emulation/tacet_codebase_cloud_seams.md`, section 3

</details>

---

<p align="center">
  <img src="../docs/assets/mascot-bow.svg" width="88" alt="">
  <br>
  <sub><a href="#top">Back to top</a> &nbsp;·&nbsp; <a href="README.md">All reports</a> &nbsp;·&nbsp; <a href="../README.md">Tacet</a></sub>
</p>
