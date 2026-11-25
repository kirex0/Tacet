<a id="top"></a>

<p align="center">
  <img src="../docs/assets/mascot-thinking.svg" width="128" alt="">
</p>

<h1 align="center">Emulate Tacet's AWS seams, not its workers</h1>

<p align="center">
  <img alt="type: research report" src="https://img.shields.io/badge/type-research%20report-2f7df6.svg">
  <img alt="written: 23 Nov 2026" src="https://img.shields.io/badge/written-23%20Nov%202026-5a5a66.svg">
  <img alt="reading time: 26 min" src="https://img.shields.io/badge/reading%20time-26%20min-5a5a66.svg">
</p>

<p align="center">
  <a href="README.md">All reports</a>
  &nbsp;·&nbsp;
  <a href="../README.md">Tacet</a>
  &nbsp;·&nbsp;
  <a href="../docs/README.md">Documentation</a>
</p>

> [!IMPORTANT]
> **At a glance**
>
> - **The answer:** adopt AWS Emulator as the primary engine behind a plain `AWS_ENDPOINT_URL` contract, for contract and integration tests of the storage, artifact, secrets, schedule, notification and token-verification providers.
> - **What it is:** AWS's free, CC0-licensed, single Rust program serving in-memory stand-ins for about 437 service APIs. The services those providers need pass 86–95% of AWS's own fidelity checks at v1.0.589.
> - **What it cannot test:** workers (it runs no containers), security, or a full CDK deployment (its CloudFormation passes 29.3% of its checks).
> - **What comes first:** Tacet has no cloud code yet, has one hard-wired local composition root, and has never passed its suite on Linux.
> - **How to use it:** build fixtures with SDK calls, not CDK; start with one container holding the gateway and its agents; keep a small real-AWS smoke tier for IAM, EFS, the load balancer and Fargate.

## Summary

AWS's new "mock AWS" is **AWS Emulator**: a free, CC0-licensed, single Rust program that serves in-memory stand-ins for about 437 AWS service APIs on one local HTTPS endpoint, reported generally available on 2026-11-11 and so twelve days old as of this report (2026-11-23). It fits exactly one layer of a cloud Tacet well: contract and integration tests of AWS-backed storage, artifact, secrets, schedule, notification and token-verification providers, run without an account or token on a Linux GitHub Actions job, because the services those providers need pass 86–95% of AWS's own published fidelity checks at release v1.0.589. It does not fit the parts that define Tacet: it runs no containers, so nothing about a worker's life is exercised; AWS says not to use it to test security; and its CloudFormation implementation passes only 29.3% of its checks, so deploying a full CDK stack into it proves little. Tacet has no cloud code today (no AWS SDK, no Dockerfile, no infrastructure-as-code, one hard-wired local composition root, and a README that calls Linux untested), so prerequisites come before emulator wiring. The recommendation is to adopt AWS Emulator as the primary engine behind a plain `AWS_ENDPOINT_URL` contract, build fixtures with SDK calls rather than CDK, shape the first cloud slice as one container holding the gateway and its agents so the emulator-covered services are the only AWS dependency, and keep a small real-AWS smoke tier for IAM, EFS, the load balancer and Fargate. One caveat governs everything below: the AWS, LocalStack and news sites could not be opened during research, so the GA date, install commands and documentation wording rest on search-result excerpts, while the emulator's repository, its fidelity file, package registries and Tacet's source were read first-hand.

<details>
<summary><b>Contents</b></summary>

- [Only GitHub, the registries and Tacet's source were read first-hand](#only-github-the-registries-and-tacets-source-were-read-first-hand)
- [AWS Emulator is a 12-day-old in-memory stand-in for 437 service APIs](#aws-emulator-is-a-12-day-old-in-memory-stand-in-for-437-service-apis)
  - [What it is](#what-it-is)
  - [What it can do](#what-it-can-do)
  - [What it cannot do](#what-it-cannot-do)
- [LocalStack now needs a token; the free rivals run containers but publish no scores](#localstack-now-needs-a-token-the-free-rivals-run-containers-but-publish-no-scores)
- [Tacet has three real seams and no cloud code, so prerequisites come first](#tacet-has-three-real-seams-and-no-cloud-code-so-prerequisites-come-first)
  - [Where Tacet stands](#where-tacet-stands)
  - [Which component maps to which service](#which-component-maps-to-which-service)
  - [The cloud shape that keeps the emulator honest](#the-cloud-shape-that-keeps-the-emulator-honest)
  - [Code changes that are prerequisites](#code-changes-that-are-prerequisites)
- [A Linux-only `test:cloud` job with SDK-built fixtures leaves Windows CI untouched](#a-linux-only-testcloud-job-with-sdk-built-fixtures-leaves-windows-ci-untouched)
  - [Test layers](#test-layers)
  - [Wiring into `node:test`](#wiring-into-nodetest)
  - [Wiring into GitHub Actions](#wiring-into-github-actions)
- [A green emulator run proves API conversations, not a working cloud Tacet](#a-green-emulator-run-proves-api-conversations-not-a-working-cloud-tacet)
- [Conclusion: recommendation and phased plan](#conclusion-recommendation-and-phased-plan)

</details>

## Only GitHub, the registries and Tacet's source were read first-hand

Every claim in this report carries one of four labels. **[verified]** means a researcher read the primary artefact directly on 2026-11-23: the `aws/aws-emulator` repository at commit `84da19bd` (tag `v1.0.589`) and the `scores.json.gz` fidelity file attached to that release, which was downloaded and aggregated; READMEs, licences and docs of other projects on GitHub; PyPI, npm and Docker Hub; and the Tacet checkout. **[excerpt]** means the claim comes from a search-result summary of a page that could not be opened, which covers everything on `aws.amazon.com`, `docs.aws.amazon.com`, `localstack.cloud`, `nodejs.org`, `docs.github.com`, dev.to, Hacker News and the trade press. **[inference]** marks a researcher's or this report's reasoning, and **[general knowledge]** marks AWS background facts nobody checked. Tacet citations are `path:line` in the checkout; the cited source files are unchanged between the commit the codebase notes were taken at (`7d165d7`) and the current `HEAD`, and a handful (`src/settings.ts:151-168`, `src/server/http.ts:93-107`, `src/server/api.ts:56-68`, `.github/workflows/ci.yml`, `test/m4.test.ts:96-113`) were re-read while writing.

> [!WARNING]
> The practical consequence is a split that recurs throughout. What AWS Emulator *is* and how well it scores is verified. How to *install and connect to it* (package URLs, the official Dockerfile, the names of the credential files it writes, the exact Node.js trust setting) is excerpt-only, and no researcher ran the emulator. All code and YAML in this report are **untested sketches**.

## AWS Emulator is a 12-day-old in-memory stand-in for 437 service APIs

### What it is

The repository README describes "a local emulator of the AWS APIs" for testing "without calling AWS, on your own machine, on a development server, or in continuous integration", with no AWS account and "no additional service fee" [verified] ([aws/aws-emulator](https://github.com/aws/aws-emulator)). It is a headless Rust program: a Cargo workspace with **437 `service-*` crates**, each generated from that service's Smithy model, mounted behind one router that picks the service by SigV4 signing name and keeps all state in a shared in-memory engine [verified] ([AGENTS.md](https://github.com/aws/aws-emulator/blob/main/AGENTS.md), [vendor/engine](https://github.com/aws/aws-emulator/blob/main/vendor/engine/src/lib.rs)). Press coverage puts it at 438 API models covering more than 200 services [excerpt] ([InfoWorld](https://www.infoworld.com/article/4247383/aws-unveils-local-emulator-service-to-help-enterprises-accelerate-app-development-and-testing.html)). It serves **HTTPS on `127.0.0.1:9297` with a self-signed certificate**, exposes `GET /__admin/health` for readiness, verifies SigV4 signatures by default (`-a on|off`), and answers unimplemented operations with HTTP 501 rather than a fake success [verified] ([core/router/README.md](https://github.com/aws/aws-emulator/blob/main/core/router/README.md)). The source is CC0-1.0 with an Apache-2.0 vendored framework [verified] ([LICENSE](https://github.com/aws/aws-emulator/blob/main/LICENSE)). Usage telemetry to AWS is **on by default** and is turned off with `--telemetry off` or `EMULATOR_TELEMETRY=off` [verified] ([README](https://github.com/aws/aws-emulator)).

The launch date and status are excerpt-only: an AWS News Blog post titled "Test your applications against AWS locally with AWS Emulator" and several outlets report general availability on **2026-11-11** [excerpt] ([AWS News Blog](https://aws.amazon.com/blogs/aws/test-your-applications-against-aws-locally-with-aws-emulator/), [InfoWorld](https://www.infoworld.com/article/4247383/aws-unveils-local-emulator-service-to-help-enterprises-accelerate-app-development-and-testing.html)). The same coverage reports that autonomous AI agents wrote the whole codebase [excerpt] ([The New Stack](https://thenewstack.io/aws-emulator-ai-agents/)); what is verified is the contribution policy, "We don't accept pull requests: AI agents keep the emulator up to date with AWS" [verified] ([CONTRIBUTING.md](https://github.com/aws/aws-emulator/blob/main/.github/CONTRIBUTING.md)). The version number is a build counter, not semver: 90 release tags run from `v1.0.250` to `v1.0.589`, and ten releases shipped in about 33 hours before this report [verified] ([releases](https://github.com/aws/aws-emulator/releases)). Behaviour therefore changes several times a day, and AWS said more would follow at re:Invent, which starts 2026-11-30 [excerpt] ([InfoWorld](https://www.infoworld.com/article/4247383/aws-unveils-local-emulator-service-to-help-enterprises-accelerate-app-development-and-testing.html)).

### What it can do

AWS publishes a fidelity file with every release, comparing emulator responses with recorded AWS responses. At v1.0.589, **36,407 of 46,037 checks pass (79.1%)**: 85.4% of behavioural checks and 59.9% of wire-level checks, across 356 services [verified] ([scores.json.gz, v1.0.589](https://github.com/aws/aws-emulator/releases/download/v1.0.589/scores.json.gz)). The launch-day figure was reported as 56.5% of 42,937 [excerpt] ([i-scoop](https://www.i-scoop.eu/aws-emulator/)), so fidelity is rising quickly. Two cautions apply. The lower wire-level score suggests error shapes and validation details diverge more than happy paths [inference]. And the scores measure AWS's own corpus, which the same agent system optimises against; they are not an independent measure of fitness for Tacet [inference].

The services a cloud Tacet would call sit at the strong end: DynamoDB 88.5%, S3 86.3%, SQS 86.2%, SNS 89.6%, Secrets Manager 89.5%, KMS 90.2%, EventBridge Scheduler 94.6%, Cognito user pools 89.9%, CloudWatch Logs 83.1% [verified] ([scores.json.gz](https://github.com/aws/aws-emulator/releases/download/v1.0.589/scores.json.gz)). Lambda executes Python and Node.js handlers in-process, and event source mappings for SQS, Kinesis and DynamoDB Streams are implemented with pollers (168 of 191 such checks pass) [verified] ([issues tracker](https://github.com/aws/aws-emulator/tree/main/issues/things-that-do-not-work), [scores.json.gz](https://github.com/aws/aws-emulator/releases/download/v1.0.589/scores.json.gz)). An older issue file and one third-party report say `Invoke` answers `NotImplemented`; later issues show handlers executing, so the older reports look stale, but the conflict was not reconciled. It also models the Bedrock and Bedrock AgentCore APIs at 70–81%, which resolves a gap one researcher left open about whether those services exist in it at all [verified] ([scores.json.gz](https://github.com/aws/aws-emulator/releases/download/v1.0.589/scores.json.gz)).

### What it cannot do

**It runs no containers.** The engine contract states "Containers and external processes are not available to a generated emulator yet"; user code is interpreted in-process with "no isolation boundary" and "no outbound connection to any other host" [verified] ([vendor/engine](https://github.com/aws/aws-emulator/blob/main/vendor/engine/src/lib.rs)). ECS scores 75.6% as an API, but open issue titles include "Fargate tasks never leave RUNNING" and "the awslogs driver never delivers", and `CreateFunction` with `PackageType=Image` is refused [verified] ([issues tracker](https://github.com/aws/aws-emulator/tree/main/issues/things-that-do-not-work)). An excerpt of issue #3 says ECS, Batch, CodeBuild, App Runner and EC2 track resource state but "don't execute your code" [excerpt] ([aws/aws-emulator#3](https://github.com/aws/aws-emulator/issues/3)). In-repo router tests carry names such as `alb_published_address_reaches_its_ecs_task` [verified] ([router tests](https://github.com/aws/aws-emulator/tree/main/core/router/tests/all)), but what answers the HTTP request behind that emulated load balancer was not read, so ECS should be treated as control-plane simulation.

**It is not a security test.** The README says "Don't use it for production workloads or to test security" [verified] ([README](https://github.com/aws/aws-emulator)). The documentation reportedly adds that requests signed with the emulator's own keys are never denied and that resources are not separated by Region or account [excerpt] ([Security in AWS Emulator](https://docs.aws.amazon.com/emulator/latest/userguide/security.html)). "IAM is not enforced" oversimplifies: 93 of 111 checks with "access-denied" in the name pass, yet an open issue records that malformed policy documents are accepted [verified] ([scores.json.gz](https://github.com/aws/aws-emulator/releases/download/v1.0.589/scores.json.gz), [issues tracker](https://github.com/aws/aws-emulator/tree/main/issues/things-that-do-not-work)). Results can be both looser and differently strict than AWS, which is worse for least-privilege testing than a clean "off".

**Infrastructure-as-code is its weakest area.** CloudFormation passes **1,332 of 4,546 checks (29.3%)**; 128 of 172 CDK-named checks pass, but the multi-service "reference estate" deploy fails, Docker-image-asset checks are skipped, and all three OpenTofu smoke checks are skipped [verified] ([scores.json.gz](https://github.com/aws/aws-emulator/releases/download/v1.0.589/scores.json.gz)). Earlier write-ups cite 16–19% at v1.0.322 and a stack that reported success while containing an unusable resource [excerpt] ([dev.to, AWS Builders](https://dev.to/aws-builders/aws-how-far-can-cdkterraform-stacks-run-on-aws-emulator-awsemulator-56dm)).

Three further limits matter to a Node.js project. State is memory-only and vanishes on exit [verified] ([vendor/engine](https://github.com/aws/aws-emulator/blob/main/vendor/engine/src/lib.rs)). The in-process "embedded mode" is Rust-only, so Tacet must talk to a separate process [verified] ([core/embedded/README.md](https://github.com/aws/aws-emulator/blob/main/core/embedded/README.md)). And AWS's own release scoring **skips its three JavaScript SDK v3 smoke checks** with cause `runner-tool-missing`, so Node.js compatibility is evidenced only by community write-ups [verified] ([scores.json.gz](https://github.com/aws/aws-emulator/releases/download/v1.0.589/scores.json.gz)). Packaging is also thin: GitHub releases carry only the score file and source, a source build needs Linux and at least 100 GB of disk, and the README sends Windows and macOS users to Docker [verified] ([README](https://github.com/aws/aws-emulator)). Linux RPM/DEB packages and an official Dockerfile are reported, but no official container image or GitHub Action was found [excerpt] ([Getting started with Docker](https://docs.aws.amazon.com/emulator/latest/userguide/getting-started-docker.html)).

## LocalStack now needs a token; the free rivals run containers but publish no scores

The field changed twice in 2026. LocalStack archived its open-source repository and moved to a single authenticated image on 2026-03-23, with a free "Hobby" plan limited to non-commercial use [verified] ([localstack/localstack](https://github.com/localstack/localstack), [testcontainers-node docs](https://github.com/testcontainers/testcontainers-node/blob/main/docs/modules/localstack.md)). Free replacements appeared within months, and then AWS shipped its own. The table below was read first-hand from project READMEs, licence files and registries unless a cell says otherwise.

| Tool | Licence and cost | Token-free in public CI | Runs your containers | Fidelity evidence | Fit for Tacet |
|---|---|---|---|---|---|
| [AWS Emulator](https://github.com/aws/aws-emulator) | CC0-1.0, free | Yes | **No** | Per-release scores published by AWS, 79.1% overall | Primary engine for provider contract tests |
| [LocalStack](https://github.com/localstack/localstack) | Proprietary image; Hobby free for non-commercial use; Base about $39 and Ultimate about $89 per licence per month [excerpt] ([pricing](https://www.localstack.cloud/pricing)) | **No**: `LOCALSTACK_AUTH_TOKEN` required ([setup-localstack](https://github.com/LocalStack/setup-localstack)) | Yes for ECS, reportedly on paid plans [excerpt] | Longest track record; no published scores | Poor: fork pull requests cannot read the token secret |
| [Floci](https://github.com/floci-io/floci) | MIT, free | Yes | Yes: ECS runs the task image, Lambda, RDS, with the Docker socket mounted | Self-reported only | Fallback, and candidate for a container-running ECS tier |
| [MiniStack](https://github.com/ministackorg/ministack) | MIT, free | Yes | Yes: "ECS runs real Docker containers" | Self-reported only | Same role as Floci |
| [fakecloud](https://github.com/faiscadev/fakecloud) | AGPL-3.0-or-later, free | Yes | Yes: Lambda, ECS, RDS as containers | Self-reported "100% conformance" to Smithy models | Usable as a test dependency; licence needs a conscious decision |
| [Moto server](https://github.com/getmoto/moto/blob/master/docs/docs/server_mode.rst) | Apache-2.0, free | Yes | Lambda only; ECS is state-only [inference] | Per-operation checklists in docs | Mature but Python-centred; weaker fit |
| Older AWS local tools | Free | Yes | SAM `local` and RIE run Lambda only | n/a | Single-service: [DynamoDB Local](https://hub.docker.com/r/amazon/dynamodb-local/tags) is maintained (3.3.2, 2026-10-15); [Step Functions Local](https://hub.docker.com/r/amazon/aws-stepfunctions-local/tags) is frozen since 2024 |
| [aws-sdk-client-mock](https://github.com/m-radzikowski/aws-sdk-client-mock) | MIT, free | Yes (in-process) | n/a | None: it returns what the test tells it to | Unit tier and failure injection |

Three points decide the choice for an open-source repository that accepts fork pull requests. First, a token-gated emulator is awkward even when free, because GitHub does not pass repository secrets to fork-triggered workflows [excerpt] ([LocalStack CI docs](https://docs.localstack.cloud/azure/ci-pipelines/github-actions/)); that, plus the unresolved question of whether an open-source project's CI counts as "non-commercial", rules LocalStack out as the default. Its old wrapper tools (`cdklocal`, `tflocal`, `awslocal`) are also now deprecated in favour of an account-bound CLI [verified] ([aws-cdk-local](https://github.com/localstack/aws-cdk-local), [lstk](https://github.com/localstack/lstk)).

Second, AWS Emulator and the free rivals differ in kind, not degree. AWS Emulator is the only one with **published, versioned, per-service evidence** and an explicit 501 for anything unimplemented, which is the safer failure mode [inference]. Floci, MiniStack and fakecloud are the only free ones that **execute a task image**, but all are under two years old, their numbers are self-reported, no independent benchmark of their ECS or load-balancer behaviour was found, and one excerpt shows Floci's `RunTask` blocking until containers start, which AWS never does [excerpt] ([floci issue #7670](https://github.com/floci-io/floci/issues/7670)). Every free rival leaves IAM enforcement off by default [verified] ([Floci IAM docs](https://github.com/floci-io/floci/blob/main/docs/services/iam.md), [Moto IAM docs](https://github.com/getmoto/moto/blob/master/docs/docs/iam.rst)), so none of them closes AWS Emulator's security gap.

Third, SDK mocks and emulators answer different questions. `aws-sdk-client-mock` was last published in October 2024 but remains the option its README calls "recommended by the AWS SDK for JavaScript team" [verified] ([npm](https://www.npmjs.com/package/aws-sdk-client-mock)); it suits throttling, timeout and error-path tests that no emulator reproduces on demand, and it holds no state across calls, so it cannot catch a wrong key schema or a serialisation bug. Whether it works under `node:test` was not confirmed by a source; it stubs the client prototype and should be runner-agnostic [inference].

The owner's instinct to use AWS's own emulator is sound for the layer it covers. The hedge is architectural rather than a second product: write tests against the plain `AWS_ENDPOINT_URL` contract so the engine stays swappable, given that this field lost LocalStack's free tier in March and gained AWS Emulator in November.

## Tacet has three real seams and no cloud code, so prerequisites come first

### Where Tacet stands

Tacet is one Node process per project that holds all state, binds an HTTP server to `127.0.0.1` (default port 4747), spawns each agent as a child process speaking ACP over stdio, and runs `git` against worktrees under `.tacet/local/worktrees` [verified] (`src/server/http.ts:93`, `src/providers/runner.ts:31-48`, `src/git/worktree.ts:30-56`). Three interfaces are commented as local-versus-cloud swap points: `StorageProvider` ("Local and cloud deployments plug in different ones"), `AuthProvider`, and `RunnerProvider` ("Local runs a child process; cloud runs a container") [verified] (`src/providers/storage.ts:3-16`, `src/providers/auth.ts:8`, `src/providers/runner.ts:21`). All are injected through `GatewayOptions`, and tests already inject fakes that way [verified] (`src/gateway.ts:117-120`, `test/pr.test.ts:18-60`). The README is plain about the rest: "only the local implementations exist" and "macOS and Linux are untested" [verified] (`README.md:647-648`).

Everything cloud-related is greenfield. The lockfile contains no `@aws-sdk`, `@smithy`, `aws-cdk`, `localstack` or `testcontainers` entry, and no tracked file is a Dockerfile, compose file or IaC template [verified] (dependencies at `package.json:54-77`; lockfile and `git ls-files` searched). `createGateway` hard-wires `SqliteStorage`, `LocalTokenAuth`, `LocalProcessRunner` and `AcpAdapter` with no flag or variable to select anything else [verified] (`src/settings.ts:151-168`). A large share of persistence bypasses the seams entirely: rules, schedules, themes, MCP approvals and kept file copies use direct `fs` calls, and git and project checks run in the gateway process [verified] (`src/rules/store.ts:32-40`, `src/schedules.ts:105-155`, `src/files/tracker.ts:558-612`, `src/checks.ts:18-23`).

### Which component maps to which service

The mapping below is inference built on verified code facts; the score column is the verified v1.0.589 pass rate for that service ([scores.json.gz](https://github.com/aws/aws-emulator/releases/download/v1.0.589/scores.json.gz)).

| Tacet component (today) | AWS service | Emulator score | What the emulator can test |
|---|---|---|---|
| Event log and document collections: SQLite (`src/providers/sqlite.ts`) | DynamoDB | 88.5% | The whole `StorageProvider` contract: sequence order, upsert, insertion-ordered `list`, pagination, conditional writes |
| Kept file copies under `.tacet/local/files` (`src/files/tracker.ts`) | S3 | 86.3% | Put, get, ranged get, delete, list; the 5 MB and 50 MB limits enforced in Tacet's code |
| `${env:NAME}` secrets for MCP servers (`src/mcp/registry.ts:163-213`) | Secrets Manager, SSM, KMS | 89.5%, 71.1%, 90.2% | A resolver that pre-fetches values into the map `expandLaunch` already accepts |
| Webhook notice (`src/notify.ts:48-58`) | SNS with an SQS subscriber; SES v2 | 89.6%, 86.2%, 73.0% | `Publish` observed through a queue |
| Schedules: JSON file and a 30-second tick (`src/schedules.ts`, `src/gateway.ts:526`) | EventBridge Scheduler targeting SQS | 94.6% | Expression and state round trips; whether targets actually fire is unknown and needs a spike |
| Single-gateway lock: pid file (`src/commands/background.ts:6-26`) | DynamoDB conditional write | 88.5% | Lease acquire and refuse |
| Sign-in: one random token (`src/providers/auth.ts:18-35`) | Cognito user pools | 89.9% | Token issuance and JWT verification, if the emulator serves a JWKS endpoint to outside clients (unverified) |
| Gateway log and agent stderr | CloudWatch Logs | 83.1% | `PutLogEvents` and reads; not log-driver delivery from tasks |
| Agent process (`src/providers/runner.ts`) | ECS on Fargate, ECR | 75.6%, 76.5% | Only that Tacet issues well-formed `RunTask`, `DescribeTasks`, `StopTask` calls; no task runs |
| Edge: loopback HTTP and SSE (`src/server/api.ts:135-162`) | ALB | 79.1% (ELBv2) | Resource creation only; not streaming, idle timeouts or the Cognito redirect |
| Repository and worktrees (`src/git/*`) | EFS | not captured | Nothing useful: the data plane is NFS |
| Infrastructure definition (none) | CloudFormation via CDK | 29.3% | Too weak for fixtures; synth-level checks instead |

DynamoDB is the emulator-friendly storage choice because it is a pure API with a high score. A port must still reproduce two behaviours the existing test pins down: strictly increasing `seq` that continues after reopen, and `list()` in first-insert order, which a DynamoDB `Query` does not give for free [verified] (`test/m4.test.ts:96-113`, `src/providers/sqlite.ts:35-51`). Worker documents carry a 20,000-character transcript tail plus an unbounded message queue [verified] (`src/gateway.ts:324`), which collides with DynamoDB's 400 KB item cap [general knowledge], so size guards or S3 overflow belong in the provider. If the owner prefers PostgreSQL as a near-literal port of the two SQLite tables, test it against a plain Postgres container rather than emulated RDS (73.9%), whose SQL data plane nobody examined [inference].

### The cloud shape that keeps the emulator honest

The decisive design choice is where agents run. `RunnerProvider` abstracts only a process with stdin and stdout; it does not abstract the workspace. The gateway and every agent share a filesystem namespace (the worktree path, the absolute path of Tacet's MCP helper script, the Node binary) and a loopback network (`TACET_URL=http://127.0.0.1:<port>`) [verified] (`src/config.ts:28-31`, `src/gateway.ts:2399-2413`). The gateway also commits, merges and runs project checks inside each worker's directory [verified] (`src/gateway.ts:2289-2290`, `src/checks.ts:18-23`).

Running **the gateway and its agents in one container** (one ECS task or EC2 instance per project, keeping `LocalProcessRunner`) preserves every one of those assumptions. It also means the only AWS calls Tacet makes are to storage, artifacts, secrets, schedules, notifications and identity, which is exactly the set the emulator scores highest on [inference]. One task per worker is the opposite: ECS has no attach-to-stdin API [general knowledge], so it needs ECS Exec or a stdio-to-socket shim, identical mounts, a non-loopback callback URL, and real containers, none of which AWS Emulator can exercise. Lambda does not fit long-lived stdio sessions with turns of up to 60 minutes (`README.md:451-453`) [inference], and AgentCore Runtime would replace the `AgentAdapter` rather than the runner; nothing in the repo anticipates it.

### Code changes that are prerequisites

Four changes are needed before the first emulator test means anything; all are inference from the verified code. **Linux must pass the existing suite**: CI's required legs are Windows, the Ubuntu leg is `continue-on-error`, and the code has Windows-specific branches such as `taskkill /T /F` for process trees against a plain `SIGKILL` elsewhere [verified] (`.github/workflows/ci.yml:18-30`, `src/checks.ts:30-34`). An emulator job runs on Linux, so without this step early failures will be portability bugs mistaken for cloud bugs. **A second composition root** beside `createGateway` must select providers, ideally from one variable such as `TACET_PROVIDER=local|aws`. **The storage assertions in `test/m4.test.ts:96-113` must become a shared contract function** run against every provider. **AWS SDK clients must be built in one module** that hard-codes no endpoint, loaded by dynamic `import()` and kept out of runtime `dependencies`, to respect "No new runtime dependency without a reason" [verified] (`CONTRIBUTING.md:47`).

A second group is needed before a real deployment but not before emulator tests. The server needs a configurable bind address, public base URL, allowed hosts and origins, a `Secure` cookie, a hard failure instead of the silent fallback to a random port, and an unauthenticated health route; today any non-loopback `Host` gets 403 and the origin check hard-codes `http://` [verified] (`src/server/http.ts:93-107`, `src/server/api.ts:56-86`). `Principal` is returned by `authenticate` and never read, so authorisation and tenant scoping do not exist [verified] (`src/server/api.ts:90-91`). Agents and check commands inherit the gateway's whole environment, so every injected secret is readable by every agent until the runner passes an allow-list [verified] (`src/providers/runner.ts:41`). The event log is never trimmed and the GUI replays it from zero on connect, which becomes a cost problem in a remote store [verified] (`README.md:645`, `gui/src/store.ts:94`). New seams are also needed for artifacts, workspace operations, and the rules, schedule and per-user stores.

## A Linux-only `test:cloud` job with SDK-built fixtures leaves Windows CI untouched

### Test layers

Published guidance and practitioner write-ups converge on three layers (mocks for unit logic, an emulator for integration on every pull request, real AWS for what emulators cannot prove) [excerpt] ([AWS Lambda testing guide](https://docs.aws.amazon.com/lambda/latest/dg/testing-guide.html), [nivelepsilon.com](https://nivelepsilon.com/2026/11/13/the-tests-passed-then-we-deployed-to-aws/)). For Tacet that becomes the following [inference].

| Layer | Runs on | Engine | Covers |
|---|---|---|---|
| Unit | Every OS, every PR | `aws-sdk-client-mock` | Provider logic, throttling, timeouts, size guards |
| Contract, local providers | Every OS, every PR | None | The same contract suites against `MemoryStorage` and `SqliteStorage` |
| Contract, AWS providers | Linux, every PR including forks | AWS Emulator | DynamoDB storage, S3 artifacts, secrets, schedules, notifications, Cognito tokens |
| Cloud-mode end to end | Linux, every PR | AWS Emulator, mock agent, `LocalProcessRunner` | Gateway restart recovery on cloud storage, driven over `/v1` |
| IaC at synth level | Every PR | `cdk synth` and assertions | Template shape, without trusting emulated CloudFormation |
| Real-AWS smoke | Nightly or manual, never forks | A sandbox AWS account | IAM, EFS, ALB, Fargate, Cognito sign-in |

### Wiring into `node:test`

`npm test` names its 39 files explicitly and contributors must add new files to that list by hand [verified] (`package.json:44`, `CONTRIBUTING.md:44`). That gives natural gating: files under `test/cloud/` do not run unless a separate script names them. A second guard inside each test, using `node:test`'s `skip` option, keeps a stray local run green.

```jsonc
// package.json — untested sketch
"test:cloud": "node --import tsx --test test/cloud/*.test.ts"
```

```ts
// test/cloud/storage-contract.ts — untested sketch
import assert from "node:assert/strict";
import { test } from "node:test";
import type { StorageProvider } from "../../src/providers/storage.js";

export function storageContract(name: string, make: () => Promise<StorageProvider>, skip: false | string = false) {
  test(`StorageProvider contract: ${name}`, { skip }, async () => {
    const first = await make();
    await first.appendEvent({ type: "chat.message", from: "human", text: "one" });
    await first.put("things", "a", { n: 1 });
    await first.put("things", "a", { n: 2 });   // upsert keeps its place
    await first.put("things", "b", { n: 3 });
    assert.deepEqual(await first.list("things"), [{ n: 2 }, { n: 3 }]);
    // ...reopen, sequence continues, listEvents(afterSeq), concurrency, large values
  });
}

// test/cloud/storage.test.ts — untested sketch
const on = process.env.TACET_AWS_EMULATOR === "1";
storageContract("memory", async () => new MemoryStorage());
storageContract("dynamodb@emulator", makeDynamoStorage, on ? false : "set TACET_AWS_EMULATOR=1");
```

Start the emulator **outside** the test process. Node's `--test-global-setup` hook is reported as landing in v24 [excerpt] ([nodejs/node PR #57438](https://github.com/nodejs/node/pull/57438)), while Tacet supports Node 22.13 and later (`package.json:27-29`). More importantly, the JavaScript SDK reportedly trusts the emulator's certificate only through `NODE_EXTRA_CA_CERTS`, which must be set before the Node process starts [excerpt] ([Pointing your AWS SDK at AWS Emulator](https://docs.aws.amazon.com/emulator/latest/userguide/point-sdk-to-emulator.html)). Fixtures should be created by SDK calls in test setup (`CreateTable`, `CreateBucket`, `CreateQueue`), with unique names per test, because that path is independent of the 29.3% CloudFormation score.

Client construction needs two emulator-specific switches, both from a third-party action's README rather than AWS documentation: S3 path-style addressing because the endpoint is an IP address, and `useQueueUrlAsEndpoint: false` on SQS "because the emulator returns queue URLs with the real AWS host" [verified: third-party README] ([Run AWS Emulator action](https://github.com/marketplace/actions/run-aws-emulator)). The SQS switch is a safety matter as much as a correctness one: one tester reportedly saw the JavaScript SQS client send requests to real AWS while testing against the emulator [excerpt; attribution uncertain, probably] ([dev.to/devopsdaily](https://dev.to/devopsdaily/we-tested-aws-emulator-it-blocks-more-than-its-docs-say-and-less-than-aws-does-bg6)).

```ts
// src/providers/aws/clients.ts — untested sketch; the only place SDK clients are built.
// Endpoint, region, credentials come from the environment (AWS_ENDPOINT_URL, AWS_REGION, shared files).
export const s3 = () => new S3Client({ forcePathStyle: process.env.TACET_S3_PATH_STYLE === "1" });
export const sqs = () => new SQSClient({ useQueueUrlAsEndpoint: process.env.TACET_SQS_URL_AS_ENDPOINT !== "0" });
```

Unlike LocalStack-family emulators, AWS Emulator does not take dummy `test`/`test` credentials by default: SigV4 verification is on and uses keys generated per run [verified] ([core/router/README.md](https://github.com/aws/aws-emulator/blob/main/core/router/README.md)). It reportedly writes credentials, config and `ca.pem` under `~/.aws/emulator/9297/` [excerpt] ([emulator user guide PDF](https://docs.aws.amazon.com/pdfs/emulator/latest/userguide/emulator-ug.pdf)). Its certificate reportedly names only `localhost`, `127.0.0.1` and `::1`, so the endpoint must be `https://127.0.0.1:9297` and not a container hostname [excerpt, third-party] ([serhiichuk.dev](https://serhiichuk.dev/blog/aws-emulator-container-image/)). A released smoke check named `sdk-connects-with-dummy-creds` passes, which hints at some dummy-credential path; that is unresolved.

### Wiring into GitHub Actions

Add a separate Ubuntu job, since native emulator builds exist for Linux only, and leave the Windows legs alone. The existing workflow already grants only `contents: read`, which is what an emulator job should have: no AWS credentials, no OIDC permission, nothing that could reach a real account. Because no secret is involved, the job runs on fork pull requests.

```yaml
# .github/workflows/ci.yml, additional job — untested sketch
  cloud-emulator:
    name: AWS Emulator · ubuntu-latest · Node 22
    runs-on: ubuntu-latest
    continue-on-error: true          # same policy the repo applies to Linux today; remove once stable
    timeout-minutes: 20
    steps:
      - uses: actions/checkout@v4
      - uses: actions/setup-node@v4
        with: { node-version: 22, cache: npm }
      - name: Give git an identity
        run: |
          git config --global user.name "Tacet CI"
          git config --global user.email "ci@example.invalid"
          git config --global init.defaultBranch main
      - run: npm ci
      - name: Start AWS Emulator and wait for health
        run: ./scripts/ci/start-aws-emulator.sh
      - run: npm run test:cloud
        env: { TACET_AWS_EMULATOR: "1" }
```

```bash
#!/usr/bin/env bash
# scripts/ci/start-aws-emulator.sh — untested sketch.
# The package URL, its checksum, and the file names "credentials" and "config" are NOT verified;
# take them from the official Getting Started page before use. Only ca.pem is named in a source.
set -euo pipefail
PORT=9297; DIR="$HOME/.aws/emulator/$PORT"
curl -fsSL "$AWS_EMULATOR_DEB_URL" -o "$RUNNER_TEMP/aws-emulator.deb"
sudo apt-get install -y "$RUNNER_TEMP/aws-emulator.deb"
aws-emulator -v                                   # record the build in the job log
nohup aws-emulator --telemetry off --idle-timeout 900 -p "$PORT" >"$RUNNER_TEMP/aws-emulator.log" 2>&1 &
for _ in $(seq 1 60); do
  curl -fsS --cacert "$DIR/ca.pem" "https://127.0.0.1:$PORT/__admin/health" >/dev/null 2>&1 && ok=1 && break
  sleep 1
done
[ "${ok:-}" = 1 ] || { cat "$RUNNER_TEMP/aws-emulator.log"; exit 1; }
{
  echo "AWS_ENDPOINT_URL=https://127.0.0.1:$PORT"
  echo "AWS_SHARED_CREDENTIALS_FILE=$DIR/credentials"
  echo "AWS_CONFIG_FILE=$DIR/config"
  echo "NODE_EXTRA_CA_CERTS=$DIR/ca.pem"
  echo "AWS_REGION=us-east-1"
  echo "AWS_EC2_METADATA_DISABLED=true"
} >> "$GITHUB_ENV"
```

The flags in that script (`-v`, `-p`, `--telemetry off`, `--idle-timeout`) and the health route are verified against the repository's READMEs; the install-a-DEB-and-poll pattern is from community write-ups [excerpt] ([dev.to, AWS Builders](https://dev.to/aws-builders/aws-running-ci-integration-testing-for-each-pr-using-aws-emulator-github-actions-5cj5)). The alternative is the unofficial `xSAVIKx/run-aws-emulator@v1` action, which starts a community-built image and exports the same variables [verified: third-party README] ([GitHub Marketplace](https://github.com/marketplace/actions/run-aws-emulator)). It has one star and states it is not affiliated with AWS, so prefer the official package, and pin the action and image by commit SHA and digest if it is used at all.

Three operating rules follow from the emulator's release cadence. Pin the emulator build and bump it deliberately, since behaviour changes several times a day; whether the package channel allows pinning an old build is unknown. Record the build and the scores of the services Tacet depends on alongside results [excerpt] ([dev.to, AWS Builders](https://dev.to/aws-builders/aws-how-far-can-cdkterraform-stacks-run-on-aws-emulator-awsemulator-56dm)). And keep a short in-repo list of known emulator divergences, so drift is written down instead of silently worked around [inference].

Local development needs a note because Tacet is developed on Windows. Native emulator builds are Linux-only and the README says "On Windows and macOS, use Docker" [verified] ([README](https://github.com/aws/aws-emulator)); the reported recipe builds an image from AWS's Dockerfile, publishes the port on loopback only (`-p 127.0.0.1:9297:9297`) and mounts `~/.aws/emulator` so the host sees the credentials and certificate [excerpt] ([emulator user guide PDF](https://docs.aws.amazon.com/pdfs/emulator/latest/userguide/emulator-ug.pdf)). Contributors without Docker lose nothing: `npm test` is unchanged.

## A green emulator run proves API conversations, not a working cloud Tacet

The emulator tier can be mistaken for cloud validation unless its blind spots are listed as the explicit scope of other tests. AWS's own guidance says the same in both directions: mocks and emulators "might pass in desktop environments but fail in the cloud", and with emulation "you must still test in the cloud" [excerpt] ([AWS Lambda testing guide](https://docs.aws.amazon.com/lambda/latest/dg/testing-guide.html)).

| What the emulator will not validate | Why | Test it this way instead |
|---|---|---|
| Worker lifecycle: start-up, hours-long bidirectional stdio, cancellation, exit codes, resume | No containers run; ECS is recorded state | Existing mock-agent tests with `LocalProcessRunner`; later a Docker-backed runner test using plain `docker run`; real Fargate in the smoke tier |
| Shared-filesystem git worktrees on EFS | The data plane is NFS; locking and latency under concurrent `git worktree add` and `merge` are not modelled | A bind mount for functional tests; real EFS in the smoke tier |
| SSE through a load balancer, idle timeouts, the ALB-to-Cognito sign-in redirect | ELBv2 is control plane; open CORS gaps for Cognito and API Gateway v2 [verified issue titles] | Real ALB. Tacet's 25-second heartbeat (`src/server/api.ts:135-162`) is below ALB's default 60-second idle timeout [general knowledge], which is promising and unproven |
| IAM least privilege, task-role isolation, tenant separation | AWS: "Don't use it … to test security" [verified] | Real account only |
| That the CDK stack deploys | CloudFormation 29.3% | `cdk synth` with assertions on every PR; real `cdk deploy` and `cdk destroy` in the smoke tier |
| Limits, throttling, latency, eventual consistency | Not shown to be enforced as on AWS; one write-up measured 14 ms on an emulator against 185 ms on AWS for a DynamoDB round trip [excerpt] ([nivelepsilon.com](https://nivelepsilon.com/2026/11/13/the-tests-passed-then-we-deployed-to-aws/)) | Explicit size guards in Tacet's providers, asserted in unit tests; SDK mocks for throttling and timeouts |
| Cross-Region and cross-account behaviour | Resources are not separated by Region or account [excerpt] | Real account, if ever needed |
| Agent CLI sign-in inside a headless container, and vendor terms for hosted use | Outside AWS; Tacet recognises only `ANTHROPIC_API_KEY` non-interactively (`src/agents/detect.ts:14-15`) | A manual spike per vendor; a legal question, not a test |
| GitHub, model providers, user MCP servers | Outside any AWS emulator | The fakes the repo already has: `FakeGitHub`, the mock ACP agent, the mock MCP server |
| Linux portability of Tacet itself | Not a cloud question | The existing `npm test` on `ubuntu-latest`, made required |

If per-worker containers ever become the goal, a direct Docker runner (the same worker image, `docker run` with a bind-mounted worktree) gives most of the data-plane confidence without depending on any emulator's ECS fidelity, and doubles as a self-hosted mode [inference]. Floci or MiniStack could then stand in for ECS with real containers, with the caveats above. Polling code must be written against the AWS task lifecycle with timeouts, not against an emulator's instant or blocking behaviour [inference].

The real-AWS smoke tier should authenticate through GitHub OIDC to an IAM role restricted by repository, deploy a uniquely named stack to a sandbox account, exercise sign-in through the load balancer, one worker on Fargate with EFS and an SSE stream, then destroy the stack in an always-run step [excerpt] ([GitHub Docs: OIDC in AWS](https://docs.github.com/en/actions/how-tos/secure-your-work/security-harden-deployments/oidc-in-aws)). No sourced cost figure for such a run was found. The strongest counter-position, held by AWS Prescriptive Guidance written before this launch and by practitioners such as Yan Cui, is to skip emulators and test in the cloud as much as possible [excerpt] ([Prescriptive Guidance](https://docs.aws.amazon.com/prescriptive-guidance/latest/serverless-application-testing/best-practices.html), [Yan Cui](https://medium.com/theburningmonk-com/my-testing-strategy-for-serverless-applications-636de3d46b6a)). That advice was written for pay-per-use serverless stacks. Tacet's always-on load balancer, file system and Fargate tasks cost more to stand up per pull request, and fork pull requests cannot hold AWS credentials at all, so the emulator tier earns its place here [inference].

## Conclusion: recommendation and phased plan

**Recommendation.** Build the emulator-backed setup on AWS Emulator, and confine it to what it measurably does well. Concretely: a Linux-only `test:cloud` job that installs the official package, turns telemetry off, and runs provider contract suites for a DynamoDB `StorageProvider`, an S3 artifact store, a secrets resolver, EventBridge Scheduler and SNS adapters, and a Cognito token verifier, plus one cloud-mode end-to-end test using the existing mock agent. Create fixtures with SDK calls. Do not deploy the production CDK stack into the emulator, do not draw any IAM conclusion from it, and do not use it to test workers. Choose "gateway and agents in one container" as the first cloud shape, because it is both the least code and the shape whose AWS surface the emulator covers. Keep every test on the plain endpoint-override contract so Floci or MiniStack can be substituted if AWS Emulator's daily releases prove too unstable.

The insight that changes the plan is that emulator choice was never the hard part. The emulator is free, official and good enough for most of Tacet's AWS touchpoints. The work is that Tacet has no second composition root, has never passed its own suite on Linux, and keeps half its state outside its provider seams. An emulator job added before those are fixed would mostly report Tacet's own gaps. A second, less obvious point: because AWS publishes per-service scores with each build, Tacet can make architecture choices partly on testability, preferring DynamoDB at 88.5% to a design whose correctness rests on ECS at 75.6% with no task execution.

| Phase | Goal | Work | Done when |
|---|---|---|---|
| 0. Verify the unverified | Replace excerpt-only facts with first-hand ones | Open the official Getting Started and SDK pages; install the emulator on an Ubuntu runner; run a short Node 22 script with JavaScript SDK v3 against DynamoDB, S3, SQS, Secrets Manager, Scheduler and Cognito; note the real file names, client options, whether dummy credentials work, whether Scheduler targets fire, whether a JWKS endpoint is served; re-check after re:Invent (from 2026-11-30) | A one-page note of confirmed commands replaces the sketches above |
| 1. Linux green | Remove the platform confound | Fix what fails in `npm test` on `ubuntu-latest`; make that leg required | Ubuntu leg passes without `continue-on-error` |
| 2. First seam under emulation | Prove the pattern end to end | Provider factory beside `createGateway`; shared storage contract lifted from `test/m4.test.ts`; `src/providers/aws/` with a DynamoDB `StorageProvider`; `test:cloud` script; the `cloud-emulator` job as non-blocking | Contract suite passes against memory, SQLite and DynamoDB-on-emulator in CI, including on a fork PR |
| 3. Remaining data seams | Cover everything the emulator scores well on | Artifact store on S3; secrets resolver; schedule and notification adapters; Cognito `AuthProvider`; gateway restart-recovery test on cloud storage with the mock agent; SDK-mock unit tests for throttling and size guards; pinned emulator build and a divergence list | The job is required; emulator build and service scores are recorded per run |
| 4. Deployable shape | Make a real deployment possible | Configurable bind address, hosts, origins, `Secure` cookie, health route, no port fallback; environment allow-list for agents; Dockerfile; CDK app split into data, compute and edge stacks with synth assertions | `cdk synth` assertions pass in CI; the image runs `tacet serve` with the mock agent |
| 5. Real-AWS smoke | Prove what the emulator cannot | OIDC role and sandbox account; nightly or manual deploy, sign-in through ALB and Cognito, one worker on Fargate with EFS, SSE stream, destroy; budget alarm | The smoke run's acceptance list equals the "will not validate" table |
| 6. Optional: per-worker containers | Only if isolation or scale demands it | Docker-backed runner with stdio bridge; ECS control-plane contract against the emulator; Fargate added to the smoke run | A worker survives a full turn, cancel and resume on real Fargate |

---

<p align="center">
  <img src="../docs/assets/mascot-bow.svg" width="88" alt="">
  <br>
  <sub><a href="#top">Back to top</a> &nbsp;·&nbsp; <a href="README.md">All reports</a> &nbsp;·&nbsp; <a href="../README.md">Tacet</a></sub>
</p>
