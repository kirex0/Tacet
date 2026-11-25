# AWS first-party "mock AWS" / local emulation offering (state as of 2026-11-23)

Research method note (read first): `aws.amazon.com`, `docs.aws.amazon.com`, `builder.aws.com`, `dev.to`, `news.ycombinator.com`, `theregister.com`, `infoq.com`, `thenewstack.io` were NOT reachable from this session (network allowlist). Only `github.com` was fetchable. Therefore:

- **[PRIMARY]** = read directly by me: the `aws/aws-emulator` GitHub repo (shallow clone at commit `84da19bd`, 2026-11-23T13:24:31Z, tag `v1.0.589`), its release page/assets, and the `scores.json.gz` fidelity file attached to release v1.0.589 (which I downloaded and aggregated myself).
- **[SEARCH]** = taken from web-search result summaries of a page I could not open. Treat exact wording, commands and URLs marked [SEARCH] as needing a direct check against the linked page before they are quoted as fact.

## What is the exact name of AWS's new first-party mock/emulation solution, when was it announced, and is it GA or preview?

### Takeaway
It is **AWS Emulator** — a first-party, free, open-source (CC0) local emulator of the AWS APIs, announced and reported as generally available on **2026-11-11**, with source at `github.com/aws/aws-emulator` and docs at `docs.aws.amazon.com/emulator`. It is 12 days old as of this note, is re-released several times per day (latest tag `v1.0.589`, 2026-11-23), and was reportedly written and is maintained entirely by autonomous AI agents.

### Cited Findings
- [PRIMARY] The repo README describes it as: "AWS Emulator is a local emulator of the AWS APIs. You use it to test your software without calling AWS, on your own machine, on a development server, or in continuous integration (CI). You don't need an AWS account... AWS Emulator has no additional service fee." — [aws/aws-emulator README](https://github.com/aws/aws-emulator)
- [SEARCH] Launch date 2026-11-11, generally available; announcing AWS News Blog post is titled "Test your applications against AWS locally with AWS Emulator". — [AWS News Blog](https://aws.amazon.com/blogs/aws/test-your-applications-against-aws-locally-with-aws-emulator/); date/GA corroborated by [GIGAZINE 2026-11-13](https://gigazine.net/gsc_news/en/20261113-aws-emulator/), [thelettertwo 2026-11-11](https://thelettertwo.com/2026/11/11/aws-emulator-test-cloud-apps-locally), [The New Stack](https://thenewstack.io/aws-emulator-ai-agents/)
- [SEARCH] Official user guide: "What is AWS Emulator?" — [docs.aws.amazon.com/emulator](https://docs.aws.amazon.com/emulator/latest/userguide/what-is-service.html); PDF at [emulator-ug.pdf](https://docs.aws.amazon.com/pdfs/emulator/latest/userguide/emulator-ug.pdf)
- [PRIMARY] Current version: latest GitHub release is **v1.0.589**, published 2026-11-23 15:40 UTC by the `aws-emulator-ci` account and marked "Latest". There are 90 release tags from `v1.0.250` to `v1.0.589`; ten releases were cut in the ~33 hours between 2026-11-22 06:38 and 2026-11-23 15:40. — [releases page](https://github.com/aws/aws-emulator/releases)
- [PRIMARY] Each release ships exactly three assets: `scores.json.gz` (1.15 MB, fidelity results) plus GitHub's source zip/tarball. No binaries, RPMs, DEBs or Dockerfiles are attached to GitHub releases. — [v1.0.589 assets](https://github.com/aws/aws-emulator/releases/expanded_assets/v1.0.589)
- [PRIMARY] Repo stats on 2026-11-23: ~10.0k stars, 493 forks, 575 GitHub issues, 40,122 commits on `main`. — [aws/aws-emulator](https://github.com/aws/aws-emulator)
- [PRIMARY] "We don't accept pull requests: AI agents keep the emulator up to date with AWS, with regular updates." Issues are accepted via two forms: "Behavior differs from AWS" and "Feature request"; no commitment on fix timing. — [CONTRIBUTING.md](https://github.com/aws/aws-emulator/blob/main/.github/CONTRIBUTING.md)
- [SEARCH] The codebase was written entirely by autonomous AI agents; agents run on Amazon Bedrock AgentCore in three teams; no human wrote the code. — [The New Stack](https://thenewstack.io/aws-emulator-ai-agents/), [Help Net Security 2026-11-12](https://www.helpnetsecurity.com/2026/11/12/aws-ai-agents-built-emulator/), [GeekWire](https://www.geekwire.com/2026/aws-gives-developers-a-free-local-stand-in-for-its-cloud-built-from-scratch-by-ai-agents/)
- [SEARCH] Trade press frames this as AWS's first direct offering of this capability (previously left to LocalStack etc.); AWS said it would share more at re:Invent, which starts 2026-11-30. — [InfoWorld](https://www.infoworld.com/article/4247383/aws-unveils-local-emulator-service-to-help-enterprises-accelerate-app-development-and-testing.html)

### Inferences
- "AWS's new mock AWS solution" almost certainly means AWS Emulator: it is the only first-party product that is (a) new within the last two weeks, (b) general-purpose across services, and (c) explicitly a local stand-in for AWS.
- The version number is a CI build counter, not semver: pinning to a specific tag/commit matters because behaviour changes multiple times a day.
- re:Invent 2026 (starts 2026-11-30) may bring further changes one week after this note; re-check then.

### Gaps
- I could not open the AWS News Blog post itself, so author, exact GA wording and Region/platform statement are unverified first-hand.
- No "What's New" post URL was found.

## If several candidates exist, which is the most likely match for "AWS's new mock AWS solution" and why? Rank them.

### Takeaway
Rank 1 by a wide margin is AWS Emulator (2026-11-11). Rank 2 is the AWS Toolkit for VS Code's LocalStack integration (2025-09-11), which is an AWS-endorsed integration of a third-party emulator, not a first-party emulator. The older single-service tools were not re-verified in this session.

### Cited Findings
- **Rank 1 — AWS Emulator** (first-party, multi-service, GA 2026-11-11). See section above. — [aws/aws-emulator](https://github.com/aws/aws-emulator)
- **Rank 2 — LocalStack integration in AWS Toolkit for VS Code** [SEARCH]: announced 2025-09-11; requires Toolkit v3.74.0+; no additional AWS cost; Toolkit gained the ability to target custom endpoints; a guided walkthrough installs the LocalStack extension; available in all commercial Regions except GovCloud. This is AWS integrating a third-party product. — [AWS What's New 2025-09](https://aws.amazon.com/about-aws/whats-new/2025/09/localstack-integration-vs-code-ide-local-testing), [AWS News Blog](https://aws.amazon.com/blogs/aws/accelerate-serverless-testing-with-localstack-integration-in-vs-code-ide), [InfoQ 2025-09](https://www.infoq.com/news/2025/09/aws-localstack-integration), [Toolkit docs](https://docs.aws.amazon.com/toolkit-for-vscode/latest/userguide/lambda-localstack.html)
- [SEARCH] Context that makes Rank 2 less attractive in 2026: LocalStack "this year put its free version behind an account requirement and limited it to noncommercial use" (as reported in coverage of the AWS Emulator launch). — [InfoQ, Steef-Jan Wiggers, 2026-11-20](https://www.infoq.com/) (exact article URL not captured), [The New Stack](https://thenewstack.io/aws-emulator-ai-agents/)
- [SEARCH] An agent-facing entry point exists for Rank 1: `aws agent-toolkit add-skill --skill-name aws-emulator --region us-east-1` (needs AWS CLI 2.35.0+), i.e. the "sandbox for AI coding agents" candidate is the same product, not a separate one. [PRIMARY for the command] — [README](https://github.com/aws/aws-emulator)

### Inferences
- The "agent-oriented sandbox", "Smithy-model-generated mock server" and "AWS local emulation" candidates in the brief all collapse into AWS Emulator: it is generated from per-service Smithy models (`services/service-*/smithy-model/<name>.json`) and marketed for coding agents.

### Gaps
- Not re-verified this session (tool budget went to the primary product): current status of SAM CLI `sam local`, Lambda remote debugging, Step Functions Local / TestState mocking, DynamoDB Local, ECS local container endpoints, Innovation Sandbox on AWS, Kiro-specific sandboxes. None surfaced in searches as "new mock AWS" launches in Nov 2026, but absence of search hits is weak evidence.
- Whether AWS Toolkit / Kiro / SAM CLI have added native AWS Emulator integration since 2026-11-11: not found.

## What exactly is it and how does it work?

### Takeaway
A single headless Rust program that mounts ~437 generated per-service crates behind one self-signed HTTPS endpoint (`https://127.0.0.1:9297`), keeps all state in memory, verifies SigV4 signatures, and routes by SigV4 signing name. It also has an in-process "embedded mode" (Rust only). It does not run containers or external processes: user code (Lambda) is interpreted in-process.

### Cited Findings
- [PRIMARY] "The emulator is a local program that serves an AWS API endpoint. It has no graphical interface. After you start the emulator, you set environment variables to point the AWS CLI or an AWS SDK at its endpoint." — [README](https://github.com/aws/aws-emulator)
- [PRIMARY] "The emulator serves HTTPS on `127.0.0.1:9297` (self-signed certificate)." Readiness endpoint: `GET /__admin/health` on the same port. Port override: `EMULATOR_DATA_PORT` or `-p`. — [README](https://github.com/aws/aws-emulator), [core/router/README.md](https://github.com/aws/aws-emulator/blob/main/core/router/README.md)
- [PRIMARY] Router CLI options: `-h` help, `-v` version, `-b <ip>` bind address, `-p <port>`, `-a on|off` SigV4 request authentication with this run's keys (default **on**), `-t on|off` telemetry, `--idle-timeout 900` (exit after 900 s without an API call). — [core/router/README.md](https://github.com/aws/aws-emulator/blob/main/core/router/README.md)
- [PRIMARY] Architecture: Cargo workspace, one crate per AWS service under `services/service-<name>/` with its Smithy model, `build.rs` codegen, in-memory `state.rs`, one file per operation in `src/ops/`; `core/router` is the binary; `core/embedded` is the in-process facade; `vendor/` is the framework ("EmulatorCore", v0.1.0). `MultiServiceRouter` picks the service by SigV4 signing name. — [README](https://github.com/aws/aws-emulator), [AGENTS.md](https://github.com/aws/aws-emulator/blob/main/AGENTS.md)
- [PRIMARY] Service count: 437 `service-*` directories under `services/` at commit `84da19bd` (439 entries minus `.gitkeep` and `common`; my count). Press reports "438 public AWS API models covering more than 200 services". — [services/](https://github.com/aws/aws-emulator/tree/main/services); [InfoWorld](https://www.infoworld.com/article/4247383/aws-unveils-local-emulator-service-to-help-enterprises-accelerate-app-development-and-testing.html) [SEARCH]
- [PRIMARY] State is a single shared `InMemoryEngine` (per-service state in `Arc<Mutex<T>>`). [SEARCH] Docs: "The emulator runs on your machine and keeps all resources in memory... the emulator deletes all resources when it stops." — [vendor/engine/src/lib.rs](https://github.com/aws/aws-emulator/blob/main/vendor/engine/src/lib.rs); [What is AWS Emulator?](https://docs.aws.amazon.com/emulator/latest/userguide/what-is-service.html)
- [PRIMARY] Execution model, from the engine contract: "Containers and external processes are not available to a generated emulator yet". User code (Lambda `Invoke`, ECS `RunTask`) and native data-plane protocols (SQL database, key-value cache, message broker, search engine) are to be served **in-process** via interpreters/engines from maintained crates; the core opens extra TCP/HTTP listeners (e.g. "the Postgres port an RDS instance hosts, or an API Gateway invoke endpoint") and reports host:port in the control-plane endpoint fields. In-process execution has "no isolation boundary", so executions are time/step bounded and may reach only the emulator's own endpoints ("no outbound connection to any other host"). — [vendor/engine/src/lib.rs](https://github.com/aws/aws-emulator/blob/main/vendor/engine/src/lib.rs)
- [PRIMARY] "The emulator verifies every request signature"; presigned URLs and resource endpoints returned by operations are meant to point back at the emulator, never `<service>.<region>.amazonaws.com`. — [AGENTS.md](https://github.com/aws/aws-emulator/blob/main/AGENTS.md)
- [PRIMARY] Unimplemented operations answer HTTP 501 (`scaffolded.rs` is "the 501 channel"). 397 of the 4,329 open issue files have "stub" in the title. — [AGENTS.md](https://github.com/aws/aws-emulator/blob/main/AGENTS.md), [issues/things-that-do-not-work](https://github.com/aws/aws-emulator/tree/main/issues/things-that-do-not-work)
- [PRIMARY] Embedded mode: `AwsEmulatorEmbedded::new(EmbeddedOptions::default())` returns an `http_client()` to hand to the AWS SDK for **Rust**; defaults are authentication off, telemetry on; one isolated instance per test; no socket. — [core/embedded/README.md](https://github.com/aws/aws-emulator/blob/main/core/embedded/README.md)
- [PRIMARY] Telemetry is **on by default** and reports usage data to AWS; README states it excludes request/response contents, code, credentials and personal data. Disable with `aws-emulator --telemetry off`, `EMULATOR_TELEMETRY=off`, or `[telemetry] enabled = false` in `~/.aws/emulator/config.toml` (`EMULATOR_CONFIG` overrides the path). — [README](https://github.com/aws/aws-emulator)

### Inferences
- Embedded mode is Rust-only; a Node.js 22 project must use the standalone process (or a container wrapping it).
- "No containers yet" means ECS/Fargate tasks and container-image Lambdas cannot run real images in the emulator today; anything that depends on an actual container starting is control-plane simulation at best.

### Gaps
- Memory/CPU footprint of the binary: only a third-party hint (community GitHub Action defaults to a 2 GB memory cap; a Linux guide "recommends a memory cap"). — [run-aws-emulator action](https://github.com/marketplace/actions/run-aws-emulator), [computingforgeeks](https://computingforgeeks.com/aws-emulator-linux/) [SEARCH]

## What services/APIs does it cover, and what are the gaps (fidelity)?

### Takeaway
Breadth is very wide (≈437 service crates, 356 with scored checks) but depth is uneven and explicitly incomplete: at release v1.0.589 (2026-11-23) 79.1% of 46,037 published fidelity checks pass (up from a reported 56.5% of 42,937 at launch). Core app services score roughly 82–94%; CloudFormation is the outlier at 29%. IAM policy evaluation is partial and explicitly not AWS-equivalent; Lambda only executes Python and Node.js handlers in-process; no real containers run.

### Cited Findings
- [PRIMARY — my aggregation of `scores.json.gz` for v1.0.589, commit `84da19bd`, scoredAt 2026-11-23T14:13:51Z] Total units 46,037: pass 36,407 (79.1%), fail 9,543, skipped 87. By kind: behavioral 34,657 (29,588 pass = 85.4%), wire 11,380 (6,819 pass = 59.9%). 356 distinct services appear; median per-service pass rate 84.4%; 40 services at 100%. — [scores.json.gz, v1.0.589](https://github.com/aws/aws-emulator/releases/download/v1.0.589/scores.json.gz)
- [PRIMARY — same file] Per-service pass rate (pass/total; a check touching several services counts for each):

  | Service | Pass/Total | % |
  |---|---|---|
  | S3 | 2580/2988 | 86.3 |
  | DynamoDB | 2459/2778 | 88.5 |
  | DynamoDB Streams | 36/46 | 78.3 |
  | SQS | 1383/1604 | 86.2 |
  | SNS | 606/676 | 89.6 |
  | EventBridge | 906/1006 | 90.1 |
  | EventBridge Scheduler | 193/204 | 94.6 |
  | Secrets Manager | 426/476 | 89.5 |
  | KMS | 515/571 | 90.2 |
  | SSM | 582/819 | 71.1 |
  | IAM | 1123/1377 | 81.6 |
  | STS | 241/294 | 82.0 |
  | Cognito user pools (cognito-idp) | 949/1056 | 89.9 |
  | Cognito identity | 365/398 | 91.7 |
  | Lambda | 2604/3112 | 83.7 |
  | API Gateway (REST) | 1173/1283 | 91.4 |
  | API Gateway v2 (HTTP/WebSocket) | 325/443 | 73.4 |
  | ELBv2 (ALB/NLB) | 605/765 | 79.1 |
  | ECS | 765/1012 | 75.6 |
  | ECR | 391/511 | 76.5 |
  | EC2 (incl. VPC) | 1784/2639 | 67.6 |
  | CloudFormation | 1332/4546 | **29.3** |
  | Cloud Control API | 167/190 | 87.9 |
  | CloudWatch | 1256/1406 | 89.3 |
  | CloudWatch Logs | 1083/1303 | 83.1 |
  | Step Functions | 943/1035 | 91.1 |
  | RDS | 602/815 | 73.9 |
  | Route 53 | 174/221 | 78.7 |
  | ACM | 337/363 | 92.8 |
  | CloudFront | 763/904 | 84.4 |
  | SES v2 | 232/318 | 73.0 |
  | Bedrock (control) | 192/238 | 80.7 |
  | Bedrock Runtime | 129/185 | 69.7 |
  | Bedrock AgentCore (data) | 73/100 | 73.0 |
  | Bedrock AgentCore Control | 145/206 | 70.4 |

  — [scores.json.gz, v1.0.589](https://github.com/aws/aws-emulator/releases/download/v1.0.589/scores.json.gz)
- [SEARCH] Launch-day figure: 56.5% of 42,937 fidelity test units passed (another outlet: 56.6%). — [i-scoop](https://www.i-scoop.eu/aws-emulator/), [dev.to/frankchu](https://dev.to/frankchu/426-services-0-humans-awss-emulator-is-written-by-agents-4cmh)
- [SEARCH] AWS compares emulator responses with recorded AWS responses and publishes the versioned tests and success rates. Behaviour is checked against AWS in us-west-2 only (global services in us-east-1). — [casrai](https://casrai.org/news/aws-emulator-local-agent-cloud-testing-launch-2026), [What is AWS Emulator?](https://docs.aws.amazon.com/emulator/latest/userguide/what-is-service.html)
- [PRIMARY] Gap tracker in-repo: 4,329 files in `issues/things-that-do-not-work/` and 19,721 in `issues/things-that-now-work/` at commit `84da19bd`. — [issues/](https://github.com/aws/aws-emulator/tree/main/issues)
- **IAM / security** [SEARCH]: Docs state "The emulator doesn't evaluate AWS Identity and Access Management (IAM) policies and resource-based policies the way AWS does. Don't use it to test security." "Some services in the emulator evaluate IAM policies for IAM users and roles that you create in the emulator, but not the same way as AWS." "Requests signed with the emulator's own keys are never denied." — [What is AWS Emulator?](https://docs.aws.amazon.com/emulator/latest/userguide/what-is-service.html), [Security page](https://docs.aws.amazon.com/emulator/latest/userguide/security.html)
- [SEARCH] Independent test: a user with no policies could assume an admin role, then write to S3 and create an IAM user — AWS would refuse. Title: "It Blocks More Than Its Docs Say, and Less Than AWS Does". — [dev.to/devopsdaily](https://dev.to/devopsdaily/we-tested-aws-emulator-it-blocks-more-than-its-docs-say-and-less-than-aws-does-bg6)
- [PRIMARY] Evidence that some IAM evaluation exists: Lambda's crate depends on the IAM crate to authorize invocations against identity-based policies and to check an event-source mapping against the execution role; 93 of 111 behavioral checks with "access-denied" in the name pass (e.g. `apigateway__sqs...role-missing-sendmessage-denied-surfaces-access-denied` passes). Open gaps include "IAM: malformed IAM policy documents are accepted" and an AWS_IAM-authorized API Gateway stage GET that never returns. — [lambda Cargo.toml](https://github.com/aws/aws-emulator/tree/main/services/service-com-amazonaws-lambda-awsgirapiservice), [scores.json.gz](https://github.com/aws/aws-emulator/releases/download/v1.0.589/scores.json.gz), [issues](https://github.com/aws/aws-emulator/tree/main/issues/things-that-do-not-work)
- **Accounts/Regions** [SEARCH]: "The emulator accepts any Region and account ID in a request, but it doesn't keep resources separate by Region or account." No cross-account/cross-Region behaviour. — [What is AWS Emulator?](https://docs.aws.amazon.com/emulator/latest/userguide/what-is-service.html), [mallory.ai](https://mallory.ai/stories/01a1f7cb-842f-7a81-9dd9-eb9cf13b5081)
- **Lambda execution** [PRIMARY]: handlers are interpreted in-process; source files exist for `python.rs` and `node.rs` only. An open issue states the engine "resolves the `python…` and `nodejs…` runtime families"; a function on a compiled/native runtime (Go on `provided.al2`, also .NET/Java/Ruby per sibling issues) "runs nothing and is answered with the modelled `InvalidRuntimeException`". — [issue file 20261109T172143Z](https://github.com/aws/aws-emulator/tree/main/issues/things-that-do-not-work)
- [PRIMARY] Open issue (filed 2026-11-11): the emulated Node.js Lambda runtime's bundled `@aws-sdk/client-s3` binds only six S3 operations (GetObject, HeadObject, PutObject, CopyObject, DeleteObject, ListObjectsV2); other commands throw `UnrecognizedClientException`; also missing paginator, presigner and some Node builtins. — [issue file 20261111T040849Z](https://github.com/aws/aws-emulator/tree/main/issues/things-that-do-not-work)
- [PRIMARY] Open issue (2026-11-11): `CreateFunction` with `PackageType=Image` is refused even for an image pushed to the emulator's own ECR. Lambda event source mappings (SQS, Kinesis, DynamoDB Streams, Amazon MQ) are implemented with pollers; 168 of 191 "esm" checks pass. — [issue file 20261111T020136Z](https://github.com/aws/aws-emulator/tree/main/issues/things-that-do-not-work), [scores.json.gz](https://github.com/aws/aws-emulator/releases/download/v1.0.589/scores.json.gz)
- **ECS/Fargate/ALB** [PRIMARY]: cross-service router tests exist named `alb_published_address_reaches_its_ecs_task`, `alb_path_rules_fan_out_to_two_ecs_services`, `cloudformation_alb_fargate_service_converges`, `batch_fargate_job_runs_as_an_ecs_task`; open issues include "Fargate tasks never leave RUNNING", "the awslogs driver never delivers", "ELBv2: ten control-plane operation families answer 501", Fargate ephemeral-storage bounds unenforced. — [core/router/tests/all](https://github.com/aws/aws-emulator/tree/main/core/router/tests/all), [issues](https://github.com/aws/aws-emulator/tree/main/issues/things-that-do-not-work)
- **Networking/VPC** [PRIMARY]: VPC resources are EC2 control-plane records (e.g. attaching a Lambda to a VPC writes ENI records into the EC2 inventory); 374 of 480 checks with "vpc" in the name pass; open issues include `route53resolver: every in-VPC DNS data-plane check` and several `CreateVpcEndpoint` gaps. — [lambda Cargo.toml comments](https://github.com/aws/aws-emulator/tree/main/services/service-com-amazonaws-lambda-awsgirapiservice), [scores.json.gz](https://github.com/aws/aws-emulator/releases/download/v1.0.589/scores.json.gz)
- **Cognito / API Gateway** [PRIMARY]: router tests cover Cognito user-pool authorizers on API Gateway (`apigateway_cognito_user_pools_authorizer`, `..._attribute_claims`, `..._app_client_audience`), IAM-authorized invoke, DynamoDB/Kinesis service integrations; open issues include CORS preflight gaps for Cognito (8 causes, 2026-11-17), API Gateway v2 CORS, and S3/DynamoDB browser-edge CORS headers. — [core/router/tests/all](https://github.com/aws/aws-emulator/tree/main/core/router/tests/all), [issues](https://github.com/aws/aws-emulator/tree/main/issues/things-that-do-not-work)
- [SEARCH] HN commenter: the build they tested did not expose CORS headers, and the AWS console uses a proxy endpoint not covered by public API endpoints. — [HN thread](https://news.ycombinator.com/item?id=50456631)

### Inferences
- "IAM is not enforced" (as several news summaries put it) is an oversimplification: SigV4 signatures are verified and some services evaluate policies for emulator-created principals, but results can be both more permissive and differently restrictive than AWS. Do not use it to validate least-privilege policies.
- For a Node.js Lambda workload, in-function AWS SDK calls beyond basic S3 object I/O may fail inside the emulated runtime (as of the 2026-11-11 issue); application code calling the emulator from outside (tests, an ECS-style service run locally as a normal process) is not affected by that limitation.
- ECS/Fargate "task execution" is simulated state, not a real container run; ALB→ECS routing tests pass in-repo but what answers the HTTP request behind the ALB is unverified.
- The 59.9% wire-level pass rate vs 85.4% behavioral suggests error shapes/validation details diverge more than happy-path workflows.

### Gaps
- An old open issue file (2026-10-22) says "Lambda Invoke refuses every real invocation with NotImplemented"; later issues clearly show Python/Node handlers executing. The older file is probably stale but still sits in `things-that-do-not-work/`; not reconciled.
- I did not read the ECS "Fargate tasks never leave RUNNING" issue body or determine how ECS tasks are simulated.
- No official per-service coverage table was retrieved from the docs (host blocked); the docs' "Checking whether your project works with AWS Emulator" page ([check-project](https://docs.aws.amazon.com/emulator/latest/userguide/check-project.html)) was not read.

## How do you install and run it locally and in CI, and how do AWS SDK for JavaScript v3 clients (Node.js 22+) get pointed at it?

### Takeaway
Install the prebuilt Linux package (RPM/DEB) or build a Docker image around it (macOS/Windows), start `aws-emulator`, then point tools at `https://127.0.0.1:9297` via `AWS_ENDPOINT_URL` plus the credentials/config/CA files the emulator writes under `~/.aws/emulator/9297/`. Node.js needs `NODE_EXTRA_CA_CERTS` (not `AWS_CA_BUNDLE`) for the self-signed CA. Exact package URLs come only from secondary sources and must be checked against the official Getting Started page.

### Cited Findings
- [PRIMARY] Official doc entry points (not readable from this session): [Getting started](https://docs.aws.amazon.com/emulator/latest/userguide/getting-started.html), [Getting started with Docker](https://docs.aws.amazon.com/emulator/latest/userguide/getting-started-docker.html), [Pointing your AWS SDK at AWS Emulator](https://docs.aws.amazon.com/emulator/latest/userguide/point-sdk-to-emulator.html), [Getting started with an AI coding agent](https://docs.aws.amazon.com/emulator/latest/userguide/getting-started-agent.html), [embedded mode](https://docs.aws.amazon.com/emulator/latest/userguide/getting-started-embedded.html) — all linked from the [README](https://github.com/aws/aws-emulator)
- [PRIMARY] Agent install: `aws agent-toolkit add-skill --skill-name aws-emulator --region us-east-1` (AWS CLI ≥ 2.35.0), then ask the agent to set up the emulator. — [README](https://github.com/aws/aws-emulator)
- [PRIMARY] From source (Linux x86_64/aarch64 only): `cargo build -p aws-emulator-router` / `cargo run -p aws-emulator-router`; needs Rust, a C compiler, **≥100 GB free disk** for `target/`, multi-core machine. "On Windows and macOS, use Docker." — [README](https://github.com/aws/aws-emulator)
- [SEARCH] Packaging: available for Linux as RPM or Debian package; on macOS and Windows as a Docker image you build yourself from AWS's Dockerfile (Amazon Linux 2023 base installing the RPM). No official prebuilt image name was found. — [lavx.hu](https://news.lavx.hu/article/aws-launches-local-emulator-for-testing-applications-against-aws-services), [builder.aws.com "in practice"](https://builder.aws.com/content/3M3qSo4KH3KNMJdJ6SExYVuylnA/aws-emulator-in-practice-test-aws-on-your-machine-with-no-account-and-no-cost)
- [SEARCH] CI pattern used by several write-ups: `curl` the `aws-emulator_amd64.deb` from `downloads.aws.com`, install with `apt-get`, run `aws-emulator --telemetry off --idle-timeout 900` in the background, poll `/__admin/health` with `curl --cacert`. Exact download URL not confirmed on an AWS page. — [dev.to aws-builders CI post](https://dev.to/aws-builders/aws-running-ci-integration-testing-for-each-pr-using-aws-emulator-github-actions-5cj5), [dev.to/sadebare](https://dev.to/sadebare/testing-aws-code-locally-with-awss-new-emulator-docker-and-github-actions-2067)
- [SEARCH] Amazon Linux 2023: install the x86-64 RPM with `dnf`, check with `aws-emulator -v`. — [zeniteq](https://www.zeniteq.com/aws-emulator-launches-with-ai-written-code-w5e3lp)
- [SEARCH] On start the emulator writes credentials, config and certificate to `~/.aws/emulator/9297/` (directory named after the port). If port 9297 is taken the emulator won't start; choose another with `-p <port>`. — [builder.aws.com vs LocalStack](https://builder.aws.com/content/3M6cFw8bnnKEH1O7kuAxuRqj5EQ/aws-emulator-vs-localstack-the-new-era-of-local-aws-development), [emulator-ug.pdf](https://docs.aws.amazon.com/pdfs/emulator/latest/userguide/emulator-ug.pdf)
- [SEARCH] Environment for CLI/SDKs (official guide, macOS/Linux): `AWS_ENDPOINT_URL=https://127.0.0.1:9297`, `AWS_SHARED_CREDENTIALS_FILE`, `AWS_CONFIG_FILE` and `AWS_CA_BUNDLE` pointing at files under `~/.aws/emulator/9297/`; region `us-east-1`; disable EC2 metadata; unset `AWS_ACCESS_KEY_ID`, `AWS_SECRET_ACCESS_KEY`, `AWS_SESSION_TOKEN`, `AWS_PROFILE` so calls cannot reach real AWS. Use `127.0.0.1`, not `localhost`, "since the SDKs otherwise put bucket names in the hostname". — [point-sdk-to-emulator](https://docs.aws.amazon.com/emulator/latest/userguide/point-sdk-to-emulator.html), [dev.to/patricet](https://dev.to/patricet/aws-emulator-hands-on-66-of-72-checks-pass-and-terraform-still-hits-a-wall-4l58)
- **JavaScript SDK v3 / Node.js** [SEARCH]: official guide — set `NODE_EXTRA_CA_CERTS` to `~/.aws/emulator/9297/ca.pem`; Node.js does not use `AWS_CA_BUNDLE`; it must be set before the Node process starts. "Only for a few operations with a host prefix do you also need `disableHostPrefix`." — [point-sdk-to-emulator](https://docs.aws.amazon.com/emulator/latest/userguide/point-sdk-to-emulator.html), [dev.to aws-builders CI post](https://dev.to/aws-builders/aws-running-ci-integration-testing-for-each-pr-using-aws-emulator-github-actions-5cj5), [dev.to/sascha-ms](https://dev.to/sascha-ms/aws-emulator-test-serverless-code-locally-without-an-account-13cd)
- [PRIMARY — third-party action README] JS SDK v3 caveats documented by a community action: SQS clients need `useQueueUrlAsEndpoint: false` "because the emulator returns queue URLs with the real AWS host"; S3 should use path-style (`forcePathStyle`) because the endpoint is an IP; do not set `AWS_ACCESS_KEY_ID`/`AWS_SECRET_ACCESS_KEY`/`AWS_PROFILE` in the job. — [Run AWS Emulator action](https://github.com/marketplace/actions/run-aws-emulator)
- **GitHub Actions** [PRIMARY — third-party]: unofficial action `xSAVIKx/run-aws-emulator@v1` (v1.1.1, Apache-2.0, 1 star, "not affiliated with or endorsed by Amazon Web Services"). Runs community image `ghcr.io/xsavikx/aws-emulator:latest` (amd64+arm64, cosign-signed). Inputs: `image`, `port` (9297), `region` (us-east-1), `telemetry` (off), `memory` (2g), `wait-timeout` (60), `pull`, `engine`. Exports `AWS_ENDPOINT_URL`, `AWS_SHARED_CREDENTIALS_FILE`, `AWS_CONFIG_FILE`, `AWS_CA_BUNDLE`, `NODE_EXTRA_CA_CERTS`, `SSL_CERT_FILE`, `JAVA_TOOL_OPTIONS`, `AWS_REGION`, `AWS_DEFAULT_REGION`, `AWS_EC2_METADATA_DISABLED=true`, `AWS_DISABLE_HOST_PREFIX_INJECTION=true`. Minimal usage: `- uses: xSAVIKx/run-aws-emulator@v1` then `- run: aws sts get-caller-identity`. — [GitHub Marketplace](https://github.com/marketplace/actions/run-aws-emulator)
- [SEARCH] Docker: publish the port bound to loopback (e.g. `-p 127.0.0.1:9297:9297`) because publishing without that binding exposes the emulator to the whole network; mount `~/.aws/emulator` so the host gets the credentials/CA files. Append `--telemetry off` after the image name. — [emulator-ug.pdf](https://docs.aws.amazon.com/pdfs/emulator/latest/userguide/emulator-ug.pdf); telemetry flag placement [PRIMARY] [README](https://github.com/aws/aws-emulator)
- [SEARCH] Caveats: AWS CLI v1 ignores `AWS_ENDPOINT_URL` for RDS in us-east-1 (use CLI v2 or `--endpoint-url`); older boto3 ignores the variable. — [dev.to/patricet](https://dev.to/patricet/aws-emulator-hands-on-66-of-72-checks-pass-and-terraform-still-hits-a-wall-4l58), [mayhemcode](https://www.mayhemcode.com/2026/11/best-way-to-practice-aws-in-2026.html)
- [PRIMARY] In the v1.0.589 score file the three JS SDK v3 smoke checks (`_smoke.js-sdk-v3-drop-in`, `...-batch-copy-and-query-operations`, `...-typed-writes-read-back-by-boto3`) are **skipped** with cause `runner-tool-missing`; CLI and (Python) SDK smoke checks pass; `_smoke.sigv4-query-presigned-requests-identify-the-account` fails. — [scores.json.gz](https://github.com/aws/aws-emulator/releases/download/v1.0.589/scores.json.gz)

### Inferences
- Likely working Node.js 22 setup (assembled from the sources above, not run by me): start emulator; `export AWS_ENDPOINT_URL=https://127.0.0.1:9297 AWS_SHARED_CREDENTIALS_FILE=~/.aws/emulator/9297/credentials AWS_CONFIG_FILE=~/.aws/emulator/9297/config NODE_EXTRA_CA_CERTS=~/.aws/emulator/9297/ca.pem AWS_REGION=us-east-1 AWS_EC2_METADATA_DISABLED=true`; construct v3 clients normally (they read `AWS_ENDPOINT_URL`), with `forcePathStyle: true` on S3 and `useQueueUrlAsEndpoint: false` on SQS. File names `credentials`/`config` inside the directory are my assumption; only `ca.pem` is named in a source.
- Because SigV4 auth is on by default and uses per-run keys written to disk, the common LocalStack habit of dummy `test`/`test` credentials will not work unless auth is turned off (`-a off`) — the released smoke check named `sdk-connects-with-dummy-creds` passes, which suggests some dummy-credential path exists; not resolved.
- AWS's own release scoring does not currently exercise JS SDK v3, so Node.js compatibility is evidenced only by community write-ups.

### Gaps
- Exact RPM/DEB download URLs, package repo setup, and the official Dockerfile were not verified (docs host blocked).
- No official AWS GitHub Action or official container image found.
- Whether an `-a off` unauthenticated mode accepts arbitrary credentials: not confirmed.

## Does it support deploying infrastructure-as-code (CloudFormation, CDK, SAM, Terraform) against the emulator?

### Takeaway
Yes in principle — it implements the CloudFormation API and is tested with CDK, SAM-transform templates and OpenTofu — but this is its weakest area: CloudFormation passes only 29.3% of its checks at v1.0.589, and there are open issues for CDK asset publishing and Terraform-blocking 501s.

### Cited Findings
- [PRIMARY] CloudFormation: 1,332 of 4,546 checks pass (29.3%; 3,193 fail, 21 skipped) at v1.0.589. — [scores.json.gz](https://github.com/aws/aws-emulator/releases/download/v1.0.589/scores.json.gz)
- [PRIMARY] CDK: `_smoke.cdk-synth` passes; of 172 behavioral checks with "cdk" in the id, 128 pass, 37 fail, 7 skipped. Passing examples: `cloudformation__lambda__sqs.cdk-deploy-lambda-sqs-event-source-processes-and-drains`. Failing: `...cdk-reference-estate-deploys-serves-and-destroys` (API Gateway + DynamoDB + Lambda + S3 + SSM + Step Functions). Docker-image-asset CDK checks are skipped. — [scores.json.gz](https://github.com/aws/aws-emulator/releases/download/v1.0.589/scores.json.gz)
- [PRIMARY] Open issue (2026-11-06): "cloudformation__ec2: every CDK deploy fails at asset..." affecting CDK L2 VPC stacks (`cdk destroy`, `cdk diff`, NAT gateway variants); another: "the CDK VPC context provider". — [issues/things-that-do-not-work](https://github.com/aws/aws-emulator/tree/main/issues/things-that-do-not-work)
- [PRIMARY] SAM: 53 checks with "sam-" in the id: 23 pass, 13 fail, 17 skipped. These exercise SAM-transform templates through CloudFormation (e.g. `sam-serverless-api-request-authorizer-missing-identity-rejected` passes; `sam-api-event-auth-none-overrides-default-iam` fails). Open issue: a SAM SQS event's generated EventSourceMapping never appears. — [scores.json.gz](https://github.com/aws/aws-emulator/releases/download/v1.0.589/scores.json.gz), [issues](https://github.com/aws/aws-emulator/tree/main/issues/things-that-do-not-work)
- [PRIMARY] Terraform/OpenTofu: three OpenTofu smoke checks exist (`_smoke.opentofu-provider-connects`, `...-assume-role-resolves-the-role-session`, `...-caller-identity-arn-user-id-and-region-match-sdk`) but all are **skipped** in the v1.0.589 scoring. — [scores.json.gz](https://github.com/aws/aws-emulator/releases/download/v1.0.589/scores.json.gz)
- [SEARCH] GitHub issue #422: "EC2: DescribeInstanceCreditSpecifications returns 501, so every Terraform aws_instance with a T2/T3/T3a/T4g type fails". — [aws/aws-emulator#422](https://github.com/aws/aws-emulator/issues/422)
- [SEARCH] Community results: "AWS Emulator, hands-on: 66 of 72 checks pass, and Terraform still hits a wall"; a Linux guide tested AWS Emulator 1.0.553 with AWS CLI 2.42.1 and OpenTofu 1.13.9; "How far can CDK/Terraform stacks run on AWS Emulator?"; "Testing Terraform with AWS Emulator". For CDK, set `AWS_ENDPOINT_URL` to route CDK requests to the emulator. — [dev.to/patricet](https://dev.to/patricet/aws-emulator-hands-on-66-of-72-checks-pass-and-terraform-still-hits-a-wall-4l58), [computingforgeeks](https://computingforgeeks.com/aws-emulator-linux/), [dev.to aws-builders](https://dev.to/aws-builders/aws-how-far-can-cdkterraform-stacks-run-on-aws-emulator-awsemulator-56dm), [hatedabamboo](https://notes.hatedabamboo.me/terraform-tests-with-aws-emulator/)

### Inferences
- Small serverless stacks (Lambda + SQS/DynamoDB/API Gateway) deployed with CDK or raw CloudFormation have a reasonable chance of working; larger estates (VPC, ECS/ALB, multi-service) are likely to hit failures today. Creating resources directly via SDK calls in test setup is the lower-risk path.
- Terraform works at the provider-connect level per community posts, but individual resources can fail on unimplemented (501) read-back calls the provider makes.

### Gaps
- Content of the community CDK/Terraform write-ups was not readable; which resource types failed is unknown.
- `sam local`/`sam deploy` CLI integration with the emulator: no evidence found either way.
- Status of issue #422 (open/fixed) not verified.

## What does it cost and what are the licence terms?

### Takeaway
Free: no AWS account, no service fee, source licensed CC0-1.0 (public-domain dedication) except the vendored framework in `vendor/`, which is Apache-2.0. Usage telemetry to AWS is on by default.

### Cited Findings
- [PRIMARY] "You don't need an AWS account... AWS Emulator has no additional service fee. You pay only for AWS resources when you deploy on AWS." — [README](https://github.com/aws/aws-emulator)
- [PRIMARY] "This software is licensed under the CC0 1.0 Universal (CC0-1.0) License, except the code in the `vendor/` directory, which is under the Apache License 2.0." `LICENSE` is the CC0 1.0 legal code; source files carry `SPDX-License-Identifier: CC0-1.0`; `vendor/engine` files carry "Copyright Amazon.com, Inc. or its affiliates" + Apache-2.0. — [LICENSE](https://github.com/aws/aws-emulator/blob/main/LICENSE), [vendor/README.md](https://github.com/aws/aws-emulator/blob/main/vendor/README.md)
- [PRIMARY] Telemetry on by default; opt-out via flag, env var or config file; README asks tool authors who bundle the emulator to disclose telemetry and offer an opt-out. — [README](https://github.com/aws/aws-emulator)
- [SEARCH] "AWS Emulator is free with no feature tier", contrasted with LocalStack's free community edition plus paid tiers. — [dev.to/chenyuan20509](https://dev.to/chenyuan20509/awss-official-emulator-vs-localstack-160-rust-crates-fidelity-scores-per-release-and-a-2jk5)
- [SEARCH] An AWS Marketplace listing appeared in search results alongside the launch; its content was not inspected. — [AWS Marketplace prodview-q4jbitfapsqqq](https://aws.amazon.com/marketplace/pp/prodview-q4jbitfapsqqq)

### Inferences
- CC0 imposes no attribution or copyleft obligations; it can be vendored into CI images or forked freely. CC0 provides no patent grant and no warranty.
- No AWS credentials are needed; the emulator generates its own per-run credentials.

### Gaps
- Whether AWS Support plans cover the emulator, and any SLA: not found.
- What the Marketplace listing is (possibly unrelated): unverified.

## Documented limitations, known issues, and early community reception

### Takeaway
AWS itself positions it as build/test only — not for production, not for security testing — and publishes its own failure list. Reception is positive on price/licence and official status, sceptical about AI-written unreviewed code, launch-day fidelity (~56%), IAM gaps and default-on telemetry.

### Cited Findings
- [PRIMARY] "AWS Emulator is for building and testing. Don't use it for production workloads or to test security." — [README](https://github.com/aws/aws-emulator)
- [SEARCH] Does not reproduce IAM and resource-policy enforcement or cross-account/cross-Region behaviour; unimplemented calls return HTTP 501; full application and security testing must still happen on AWS before production. — [casrai](https://casrai.org/news/aws-emulator-local-agent-cloud-testing-launch-2026), [itbrief.asia](https://itbrief.asia/story/aws-launches-emulator-for-local-testing-of-api-calls)
- [PRIMARY] No persistence (in-memory only); no containers/external processes; Lambda limited to Python/Node interpreters; source build needs ≥100 GB disk; native builds Linux-only; PRs not accepted. — [README](https://github.com/aws/aws-emulator), [vendor/engine/src/lib.rs](https://github.com/aws/aws-emulator/blob/main/vendor/engine/src/lib.rs)
- [SEARCH] Hacker News: commenters hoped it becomes a free replacement for LocalStack and Floci; one who tried it "moved away from it, but still rated it better than LocalStack"; one reported missing CORS headers and that the AWS console's proxy endpoint is not covered. — [HN item 50456631](https://news.ycombinator.com/item?id=50456631)
- [SEARCH] Critical headlines: "AWS Emulator was built by AI agents nobody reviewed, and its own test scores show where to trust it" (i-scoop); "AWS Releases AI-Built Local Emulator With Gaps in IAM Enforcement" (mallory.ai); "What AWS Emulator Promises — Fidelity Scores, 501 Not Implemented, and the Checks It Skips" (hidekazu-konishi.com). — [i-scoop](https://www.i-scoop.eu/aws-emulator/), [mallory.ai](https://mallory.ai/stories/01a1f7cb-842f-7a81-9dd9-eb9cf13b5081), [hidekazu-konishi](https://hidekazu-konishi.com/entry/what_aws_emulator_promises.html)
- [SEARCH] InfoQ (Steef-Jan Wiggers, 2026-11-20) quotes a commenter that the emulator landscape "has been full of slopware and low trust anyway". — [InfoQ](https://www.infoq.com/) (article URL not captured)
- [SEARCH] Competing emulators responded with their own posts (e.g. MiniStack "AWS launches AWS Emulator"). — [ministack.org blog](https://ministack.org/blog/aws-emulator)
- [SEARCH] AWS-community perspective: "Will AWS Emulator Replace the AWS Blocks Mocks? What Running Both Revealed About a Third Testing Layer". — [dev.to aws-builders](https://dev.to/aws-builders/will-aws-emulator-replace-the-aws-blocks-mocks-what-running-both-revealed-about-a-third-testing-2h9c)

### Inferences
- Fidelity is improving quickly (reported 56.5% at launch on 2026-11-11 → 79.1% measured by me on 2026-11-23, on a test corpus that itself grew from 42,937 to 46,037 units), so any hands-on review older than a few days may understate current behaviour — and behaviour can also regress between builds.
- The published pass rates measure AWS's own corpus, which the same agent system optimises against; they are not an independent measure of fitness for a given application.

### Gaps
- No Reddit r/aws thread was found. No LocalStack official response was found. No article from The Register was readable (a Register URL appeared in search results but could not be opened).
- HN thread size/score and the full range of comments were not read directly.
- "AWS Blocks Mocks" (mentioned in a dev.to title) is an AWS-related mocking layer I did not investigate; it may be another relevant first-party testing tool worth a follow-up.
