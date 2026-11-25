# Emulator-backed test harness practice for an AWS deployment of Tacet (state as of 2026-11-23)

> **Method caveat (read first).** In this session direct page fetches were blocked for every host tried (aws.amazon.com, docs.aws.amazon.com, docs.localstack.cloud, blog.localstack.cloud, node.testcontainers.org; GitHub access was limited to the Tacet repo). Every finding below therefore comes from **web-search result excerpts/summaries of the cited URL, not from a full read of the page**. Exact flags, YAML and code were mostly *not* retrievable verbatim. Anything shown as a code block under "Inferences" is a **researcher-composed, untested sketch** built from the cited config keys, not a copy from official docs. Items marked UNVERIFIED need a check against the live page before being quoted in a report.
> Several key facts post-date mid-2026 (AWS Emulator GA on 2026-11-11; LocalStack auth-token change 2026-03-23) and rest entirely on those search results.

## 1. AWS SDK for JavaScript v3 endpoint override: mechanisms, versions, gotchas

### Takeaway
Prefer environment-level overrides (`AWS_ENDPOINT_URL`, `AWS_ENDPOINT_URL_<SERVICE>`) over hard-coded `endpoint` so the same Tacet binary runs against AWS, LocalStack-style emulators (HTTP :4566, dummy creds) or the new first-party AWS Emulator (HTTPS :9297, emulator-issued creds + CA cert). S3 is the main trap: path-style vs virtual-host addressing, the 2025 default CRC32 checksums, and presigned-URL host/signature mismatches.

### Cited Findings
- `AWS_ENDPOINT_URL` routes all services to a custom endpoint; `AWS_ENDPOINT_URL_<SERVICE>` (service identifier) routes one service and **overrides** the global variable; the shared-config equivalent is `endpoint_url` (global or in a `services` section). The compatibility table lists JavaScript 3.x as supported (2.x not; v2 is end-of-support). — [AWS SDKs and Tools Reference Guide: Service-specific endpoints](https://docs.aws.amazon.com/sdkref/latest/guide/feature-ss-endpoints.html)
- The list of `<SERVICE>` identifiers is on a separate "Identifiers for service-specific endpoints" page (not retrieved). — [sdkref ss-endpoints table](https://docs.aws.amazon.com/he_il/sdkref/latest/guide/ss-endpoints-table.md)
- A 2023 GitHub issue requesting `AWS_ENDPOINT_URL` in the JS SDK is "Closed as not planned" and does not show the release that added support; the search did not surface the minimum SDK version. — [aws-sdk-js-v3 issue #5364](https://github.com/aws/aws-sdk-js-v3/issues/5364)
- Current JS SDK releases are in the v3.1160+ range (e.g. v3.1163.0), so any 2026 install is far past whatever minimum applies. — [aws-sdk-js-v3 release v3.1163.0](https://github.com/aws/aws-sdk-js-v3/releases/tag/v3.1163.0)
- S3 + single global endpoint: "S3 requests fail against emulators such as LocalStack if they use virtual-host-style S3 requests with a single endpoint for all services"; SDK PR #7137 forces path style when it detects a custom endpoint URL unless the hostname is S3-prefixed. A service-specific `AWS_ENDPOINT_URL_S3` with an `s3.` prefix worked in the reported case. (Merge status/version of the PR not confirmed.) — [aws-sdk-js-v3 PR #7137](https://github.com/aws/aws-sdk-js-v3/pull/7137)
- LocalStack docs: virtual-hosted style is its default/recommended S3 mode; for JS SDK v3 set `forcePathStyle: true`, or set `AWS_ENDPOINT_URL_S3` so requests go to `<bucket>.s3.localhost.localstack.cloud`, which LocalStack handles "including pre-signed URLs"; fall back to `http://localhost:4566` + `forcePathStyle: true` if the wildcard DNS record does not resolve. — [LocalStack S3 docs](https://docs.localstack.cloud/aws/services/s3/); [LocalStack JS SDK docs](https://docs.localstack.cloud/aws/connecting/aws-sdks/javascript/)
- Testcontainers' official Node LocalStack example builds `S3Client` with `endpoint: container.getConnectionUri()`, `forcePathStyle: true`, region `us-east-1`, and `"test"`/`"test"` credentials. — [Testcontainers for NodeJS: Localstack module](https://node.testcontainers.org/modules/localstack/)
- 2025 checksum default: from `@aws-sdk/client-s3` v3.729.0 the SDK adds a CRC32 checksum to uploads by default (`WHEN_SUPPORTED`), which broke `PutObject`/`UploadPart` on several S3-compatible stores (Cloudflare R2, older MinIO/Ceph, Garage, Backblaze B2 → `InvalidDigest` or silent failures). — [Cloudflare community thread](https://community.cloudflare.com/t/aws-sdk-client-s3-v3-729-0-breaks-uploadpart-and-putobject-r2-s3-api-compatibility/758637); [documenso issue #3282](https://github.com/documenso/documenso/issues/3282); [bucketcode issue #5](https://github.com/AbderrahmaneMouzoune/bucketcode/issues/5)
- Workaround: `requestChecksumCalculation: "WHEN_REQUIRED"` and `responseChecksumValidation: "WHEN_REQUIRED"` on the client. It is not a full opt-out (DeleteObjects still sends a checksum because S3 marks it required), and hard-coding it breaks buckets with Object Lock, which *need* checksums. — [documenso issue #3282](https://github.com/documenso/documenso/issues/3282); [devhunt SDK v3 guide](https://devhunt.org/blog/aws-sdk-v3-js-getting-started-guide)
- Presigned URLs: the default stamps `x-amz-checksum-crc32` (CRC32 of an empty body) into the signed query of a presigned PutObject; setting `WHEN_REQUIRED` on the signing client fixes it. — [objectstack PR #21164](https://github.com/objectstack-ai/objectstack/pull/21164)
- Same release also caused a regression for PutObject with Node.js streams. — [Matt Summers, 2025](https://mattsumme.rs/2025/aws-sdk-v3-put-object-stream-regression/)
- Presigned-URL failure modes in container tests: "host rewritten after signing" → signature mismatch; "signed internal container host exposed to test client" → connection refused. The host must be identical at signing and use. — [qaskills: presigned URLs with Testcontainers + LocalStack](https://qaskills.sh/blog/testcontainers-localstack-s3-presigned-url-testing) (third-party guide)
- **First-party AWS Emulator differs from LocalStack on transport and auth**: it serves all services on one **HTTPS** endpoint, `https://127.0.0.1:9297` by default; `aws-emulator -p <port>` changes it (`0` = OS-assigned). — [AWS Emulator command reference](https://docs.aws.amazon.com/emulator/latest/userguide/cli-reference.html); [Getting started](https://docs.aws.amazon.com/emulator/latest/userguide/getting-started.html). One secondary outlet instead said HTTP port 2772 — conflicts with the official docs; treat 9297/HTTPS as authoritative. — [casrai.org](https://casrai.org/news/aws-emulator-local-agent-cloud-testing-launch-2026)
- AWS Emulator writes its certificate (and credentials) under `~/.aws/emulator/<port>/`; `AWS_CA_BUNDLE` makes the AWS CLI, Boto3 and Go SDK trust it; for JS SDK v3 the guide says to use the certificate the emulator wrote for that port, and a third-party guide says this is done via `NODE_EXTRA_CA_CERTS` on Node.js. — [AWS Emulator User Guide PDF](https://docs.aws.amazon.com/pdfs/emulator/latest/userguide/emulator-ug.pdf); [Medium: AWS Emulator with Docker](https://medium.com/@pavankumar.tadakaluru/aws-emulator-with-docker-overview-setup-and-service-guide-5fb85b3c769d) (JS variable UNVERIFIED against official page)
- The emulator's certificate only names `localhost`, `127.0.0.1` and `::1`; use `https://127.0.0.1:<port>` as the endpoint (a docker-compose service name will fail TLS hostname verification). — [search summary of AWS Emulator Docker guides](https://serhiichuk.dev/blog/aws-emulator-container-image/) (third-party; UNVERIFIED which page states it)
- AWS Emulator **requires SigV4-signed requests** and rejects keys it does not accept; it "never denies a request signed with its own key" and does not evaluate IAM/resource policies as AWS does. A third-party issue mentions `-a off` to turn signature validation off (UNCONFIRMED in AWS docs). — [Security in AWS Emulator](https://docs.aws.amazon.com/emulator/latest/userguide/security.html); [conduit issue #783](https://github.com/lopatnov/conduit/issues/783)
- Each AWS Emulator instance behaves as a single account with no cross-account or cross-Region behaviour; state is in memory and erased on stop. — [Security in AWS Emulator](https://docs.aws.amazon.com/emulator/latest/userguide/security.html); [InfoWorld](https://www.infoworld.com/article/4247383/aws-unveils-local-emulator-service-to-help-enterprises-accelerate-app-development-and-testing.html)

### Inferences
- Tacet's AWS adapters should construct clients with **no** hard-coded endpoint and read everything from the environment (`AWS_ENDPOINT_URL`, `AWS_REGION`, credentials chain, CA bundle). Only S3 needs an explicit, config-driven switch (`forcePathStyle`, checksum mode), because the right value differs between real AWS (defaults), LocalStack (path-style or `s3.`-prefixed endpoint) and other S3-compatibles.
- "Dummy credentials" (`test`/`test`) is LocalStack-family advice. For the first-party AWS Emulator the harness must load the credentials + CA that the emulator generated for its port; a harness that supports both needs a per-emulator "connection profile" object rather than constants.
- Sketch (researcher-composed, untested):
  ```ts
  // aws-clients.ts — the only place SDK clients are built
  const s3 = new S3Client({
    // endpoint/region/credentials come from env: AWS_ENDPOINT_URL[_S3], AWS_REGION, AWS_ACCESS_KEY_ID...
    forcePathStyle: process.env.TACET_S3_FORCE_PATH_STYLE === "1",
    ...(process.env.TACET_S3_CHECKSUMS === "when_required"
      ? { requestChecksumCalculation: "WHEN_REQUIRED", responseChecksumValidation: "WHEN_REQUIRED" }
      : {}),
  });
  ```
- Presigned URLs handed to browsers (Tacet's web GUI) must be signed against the hostname the *browser* will use; test this explicitly, with the test client outside the emulator's Docker network.

### Gaps
- Minimum `@aws-sdk/*` version that honours `AWS_ENDPOINT_URL` / `AWS_ENDPOINT_URL_<SERVICE>` / `endpoint_url`: not found. (Researcher's unverified recollection: it landed in late 2023; irrelevant for any 2026 install but should be confirmed in the SDK changelog before stating a number.)
- Env-var equivalents of the checksum options (recollection: `AWS_REQUEST_CHECKSUM_CALCULATION`, `AWS_RESPONSE_CHECKSUM_VALIDATION`) were not confirmed in this session.
- Whether current LocalStack and AWS Emulator accept the SDK's default CRC32 checksums without any override: no source found; needs a direct test.
- Exact official wording for trusting the AWS Emulator certificate from Node.js (`NODE_EXTRA_CA_CERTS` vs. a client option) — page not retrievable.
- Whether SDK PR #7137 (auto path-style on custom endpoint) is merged and in which version.

## 2. Structuring application code so cloud providers are swappable and testable

### Takeaway
No source prescribes a layout for this exact shape of app, but AWS guidance and practitioner write-ups converge on isolating AWS calls behind narrow interfaces, unit-testing logic with mocks, and proving the integration against something that behaves like AWS. The decisive constraint for Tacet is that the first-party emulator does **not execute containers**, so the "worker runner" port needs a local-Docker (or local-process) implementation regardless of emulator choice.

### Cited Findings
- AWS's Lambda testing guide: mocks are useful for failure conditions that are hard to simulate, but "tests that use mocks might pass in desktop environments but fail in the cloud"; with emulation "you must still test in the cloud to verify configuration and to test interactions with cloud services that emulators can't fully reproduce." — [AWS Lambda testing guide](https://docs.aws.amazon.com/lambda/latest/dg/testing-guide.html)
- AWS Prescriptive Guidance: do not use mocks to check service integrations — "test cloud service calls in the cloud to validate the correct configuration and functional implementation"; mock frameworks, like emulators, cannot detect IAM policy or quota limits. — [Prescriptive Guidance: best practices](https://docs.aws.amazon.com/prescriptive-guidance/latest/serverless-application-testing/best-practices.html); [techniques](https://docs.aws.amazon.com/prescriptive-guidance/latest/serverless-application-testing/techniques.html)
- AWS Emulator tracks API/resource state for ECS, Batch, CodeBuild, App Runner and EC2 but tasks/jobs/builds/instances "don't execute your code"; code runs only in Lambda, and only for Zip-packaged Python and Node.js functions (container images do not run). This is an open feature request. — [aws/aws-emulator issue #3](https://github.com/aws/aws-emulator/issues/3)
- A community tool exists specifically to "run your CDK-built app locally, no deploy needed", including ECS-style containers and AgentCore Runtime, by running the containers on the developer machine rather than in an emulator; it has a proposed `--emulator-endpoint <url>` flag to wire the local run to an AWS API emulator. — [go-to-k/cdk-local](https://github.com/go-to-k/cdk-local); [cdkd issue #6132](https://github.com/go-to-k/cdkd/issues/6132)
- A November 2026 practitioner piece frames the emulator as "a third testing layer" between mocks and real AWS rather than a replacement for mocks. — [dev.to (AWS Builders): Will AWS Emulator replace the AWS Blocks mocks?](https://dev.to/aws-builders/will-aws-emulator-replace-the-aws-blocks-mocks-what-running-both-revealed-about-a-third-testing-2h9c)

### Inferences
- Suggested ports for Tacet (derived from its current local design): `StateStore` (SQLite ↔ DynamoDB/Aurora), `ArtifactStore` (disk ↔ S3), `WorkspaceVolume` (local worktree dir ↔ EFS path), `WorkerRunner` (child process ↔ ECS RunTask / AgentCore session), `SecretStore` (file/env ↔ Secrets Manager/SSM), `Scheduler` (in-process timers ↔ EventBridge Scheduler), `Notifier` (local ↔ SNS/SES), `Queue` (in-memory ↔ SQS), `IdentityProvider` (local sign-in ↔ Cognito/ALB headers), `LogSink` (file ↔ CloudWatch Logs).
- Write one **contract test suite per port** as a function taking a factory, and run it (a) always against the `local` adapter on Linux and Windows, (b) against the `aws` adapter pointed at an emulator on Linux CI only, (c) against real AWS in a nightly/manual smoke job. The contract suite is what keeps "local" and "aws" behaviourally aligned; the emulator only makes (b) cheap.
  ```ts
  // researcher-composed sketch
  export function artifactStoreContract(name: string, make: () => Promise<ArtifactStore>, opts = {}) {
    describe(`ArtifactStore contract: ${name}`, opts, () => { /* put/get/list/delete/presign cases */ });
  }
  artifactStoreContract("local", makeLocal);
  artifactStoreContract("aws@emulator", makeAws, { skip: !process.env.TACET_AWS_EMULATOR });
  ```
- Split `WorkerRunner` for AWS into two concerns: the *control-plane conversation* (RegisterTaskDefinition, RunTask, DescribeTasks, StopTask, log retrieval) and the *data-plane behaviour* (a container actually running the agent CLI, streaming output, mounting a worktree). The first is emulator-testable everywhere; the second needs real Docker (LocalStack/Floci/MiniStack-style ECS, or a direct `docker run` adapter) or real Fargate.
- Keep provider selection in one composition root (`TACET_PROVIDER=local|aws`) so that the emulator harness changes only environment variables, never code paths.

### Gaps
- No primary source found that documents ports/adapters + shared contract tests specifically for AWS SDK v3 / `node:test`; the structure above is inference. AWS's "hexagonal architecture" prescriptive guidance was not retrieved in this session.
- No public example found of a gateway-spawns-agent-CLI system (Claude Code/Codex/Kiro workers) tested this way.

## 3. Starting and waiting for an emulator in `node:test` and in GitHub Actions (Linux-only gating)

### Takeaway
Three workable launch patterns: Testcontainers (`@testcontainers/localstack`) inside the test process, a workflow-level step/action that starts the emulator before `node --test`, or a package install of the first-party emulator on the runner. Container-based options are Linux-runner-only on GitHub Actions; Windows jobs must skip or use a non-container path.

### Cited Findings
- Node's test runner has global setup/teardown: a module passed with `--test-global-setup` exporting `globalSetup` (runs once before tests) and `globalTeardown` (once after). If `globalSetup` throws, no tests run, the process exits non-zero and teardown is **not** called. — [Node.js test runner docs](https://nodejs.org/api/test.html)
- The feature was added by PR #57438 ("test_runner: add global setup and teardown functionality"); a third-party article says it "landed in v24" and was marked early-development at the time. — [nodejs/node PR #57438](https://github.com/nodejs/node/pull/57438); [dev.to: node --test](https://dev.to/grimicorn/node-test-the-test-runner-you-already-have-installed-544a)
- Testcontainers Node: `LocalstackContainer` from `@testcontainers/localstack`, `container.getConnectionUri()` as endpoint; example uses `await using` for disposal. Docs note LocalStack moved to authenticated images on 2026-03-23: "older pinned tags may continue to work without `LOCALSTACK_AUTH_TOKEN`, but newer releases require it." — [Testcontainers for NodeJS: Localstack](https://node.testcontainers.org/modules/localstack/)
- Testcontainers' own global-setup guide is written for Vitest (start once in `setup`, stop in `teardown`, pass serializable values because global setup runs in a different scope from test files). — [Testcontainers for NodeJS: Global setup](https://node.testcontainers.org/quickstart/global-setup/)
- Third-party pattern for the token: pass it with `.withEnvironment({ LOCALSTACK_AUTH_TOKEN })` and pin the image tag. — [qaskills Testcontainers/LocalStack guide](https://qaskills.sh/blog/testcontainers-localstack-aws-mocking-guide) (not official)
- LocalStack since 2026-03-23 ships a single image that needs an auth token (`LOCALSTACK_AUTH_TOKEN`, or a CI auth token stored as a repo secret); release 2026.03.0; the temporary bypass ended 2026-04-06. — [LocalStack blog: single image next steps](https://blog.localstack.cloud/localstack-single-image-next-steps/); [LocalStack 2026.03.0 release](https://blog.localstack.cloud/localstack-for-aws-release-2026-03-0/)
- GitHub does not pass repository secrets to pull requests from forks (and Dependabot PRs only get Dependabot secrets), so a token-requiring emulator start fails on those runs. — [LocalStack docs: GitHub Actions](https://docs.localstack.cloud/azure/ci-pipelines/github-actions/)
- `localstack/setup-localstack` is the official action; README examples pass `LOCALSTACK_AUTH_TOKEN` from secrets and support `state-action` save/load/start/stop; a LocalStack blog example uses `image-tag: 'latest'` and a pinned `@v0.2.4`. — [setup-localstack README](https://github.com/localstack/setup-localstack/blob/main/README.md); [LocalStack blog: Terraform testing with GitHub Actions](https://blog.localstack.cloud/automate-terraform-testing-localstack-github-actions/)
- LocalStack's new `lstk` CLI replaces the `localstack`/`awslocal`/`tflocal`/`cdklocal`/`samlocal` wrappers (`lstk start`, `lstk cdk bootstrap`, `lstk cdk deploy`). — [lstk migration guide](https://docs.localstack.cloud/aws/developer-tools/running-localstack/lstk/migration/)
- GitHub docs: workflows using Docker container actions, job containers or **service containers must use a Linux runner** (Ubuntu on GitHub-hosted; self-hosted must be Linux with Docker). — [GitHub Docs: about service containers](https://docs.github.com/en/actions/guides/about-service-containers)
- On Windows runners a container job fails with "Container operations are only supported on Linux runners"; GitHub staff: Windows VMs lack nested virtualization so Linux containers cannot run; the standard workaround is to split into an Ubuntu job with the service and a Windows job without it. — [actions/runner issue #904](https://github.com/actions/runner/issues/904); [community discussion #25491](https://github.com/orgs/community/discussions/25491); [community discussion #187246](https://github.com/orgs/community/discussions/187246)
- First-party AWS Emulator in CI: AWS publishes **no public Docker image and no GitHub Action**; the official Docker guide has you build an image from a Dockerfile that installs the RPM on Amazon Linux 2023 (third-party copies show `ENTRYPOINT ["aws-emulator", "-b", "0.0.0.0"]`; x86_64 RPM default, aarch64 package for Arm). A second port range for resource endpoints is passed via `EMULATOR_LISTENER_PORT_RANGE`. — [AWS Emulator: Getting started with Docker](https://docs.aws.amazon.com/emulator/latest/userguide/getting-started-docker.html); [AWS Emulator User Guide PDF](https://docs.aws.amazon.com/pdfs/emulator/latest/userguide/emulator-ug.pdf); [serhiichuk.dev](https://serhiichuk.dev/blog/aws-emulator-container-image/)
- Practitioner CI recipes (Nov 2026): install the emulator's Debian package on the Linux runner, start it in the background, poll the health route using the emulator's CA from the home directory, then export env vars and run integration tests; the author notes the official docs contain no workflow example. — [dev.to (AWS Builders): CI per PR with AWS Emulator](https://dev.to/aws-builders/aws-running-ci-integration-testing-for-each-pr-using-aws-emulator-github-actions-5cj5); [dev.to: AWS Emulator without an account](https://dev.to/sascha-ms/aws-emulator-test-serverless-code-locally-without-an-account-13cd)
- Health route for AWS Emulator is reported as `/__admin/health`. — [search summary citing AWS Emulator docs/third-party posts](https://docs.aws.amazon.com/emulator/latest/userguide/cli-reference.html) (exact page UNVERIFIED)
- Unofficial community packaging: image `ghcr.io/xsavikx/aws-emulator:latest` (multi-arch) and Marketplace action `xSAVIKx/run-aws-emulator@v1`, which "starts the image, waits until it's healthy and exports `AWS_ENDPOINT_URL`, the credentials, the config and the CA". — [GitHub Marketplace: Run AWS Emulator](https://github.com/marketplace/actions/run-aws-emulator); [xsavikx.github.io/aws-emulator-docker](https://xsavikx.github.io/aws-emulator-docker/)
- A sample three-phase pipeline (image build → emulator start → API tests → Terraform apply against the emulator) exists. — [vivekmittal514/cicd-with-aws-emulator](https://github.com/vivekmittal514/cicd-with-aws-emulator)

### Inferences
- Because Tacet supports Node ≥ 22.13 and `--test-global-setup` is only confirmed for v24+, the portable option is to start the emulator **outside** the test process (workflow step or an npm script wrapper) and let tests discover it through env vars; use `--test-global-setup` only if CI's emulator job pins Node 24+.
- Gate at two levels: (1) workflow — a separate `integration-aws-emulator` job with `runs-on: ubuntu-latest`, not part of the Windows matrix; (2) test — `describe(..., { skip: !process.env.TACET_AWS_EMULATOR })` so a plain `npm test` on Windows/macOS/fork PRs passes without Docker.
- The first-party emulator is the only option here that could, in principle, also run on a Windows runner without Docker — but only if AWS ships a Windows binary; search results say macOS and Windows users "build a Docker image", implying Linux packages only (UNVERIFIED).
- For an open-source repo, fork PRs are the deciding factor: a token-gated emulator (LocalStack ≥ 2026.03) cannot start on fork PRs, whereas the token-less first-party emulator or MIT-licensed emulators can. Design the job to skip cleanly when the secret is absent.
- Workflow sketch (researcher-composed, untested; verify install commands against the official guide):
  ```yaml
  jobs:
    unit:                      # runs everywhere, no Docker
      strategy: { matrix: { os: [ubuntu-latest, windows-latest] } }
      runs-on: ${{ matrix.os }}
      steps: [ { uses: actions/checkout@v4 }, { run: npm ci }, { run: npm test } ]
    aws-emulator:              # Linux only
      runs-on: ubuntu-latest
      steps:
        - uses: actions/checkout@v4
        - run: npm ci
        - name: Start emulator (package install or container) and wait for health
          run: ./scripts/ci/start-aws-emulator.sh   # polls https://127.0.0.1:9297/__admin/health with the emulator CA
        - run: npm run test:aws-emulator
          env: { TACET_AWS_EMULATOR: "1" }           # plus AWS_ENDPOINT_URL, creds, CA exported by the start script
  ```

### Gaps
- Whether `--test-global-setup` was backported to any Node 22.x release: not confirmed.
- Verbatim official YAML for `setup-localstack` (current major version, inputs) and verbatim Testcontainers TypeScript snippet: pages not retrievable; only fragments seen.
- Exact AWS Emulator install commands (RPM/DEB URLs), the official Dockerfile, the health-route path and the credential/CA file names: not retrievable verbatim.
- Whether AWS Emulator has native macOS/Windows binaries.
- No example found of `node:test` (as opposed to Vitest/Jest) wired to Testcontainers global setup.

## 4. Deploying AWS CDK (TypeScript) stacks into an emulator

### Takeaway
`cdk bootstrap`/`cdk deploy` do work against both LocalStack (via `cdklocal` or the newer `lstk cdk`) and the first-party AWS Emulator, and are fast (tens of seconds), but CloudFormation fidelity is the weak point: the AWS Emulator's published CloudFormation score is ~16% and "successful" stacks can contain unusable resources. For test fixtures, SDK-created resources are lower-risk than deploying the full production stack.

### Cited Findings
- LocalStack classic path: `npm install -g aws-cdk-local aws-cdk`; `cdklocal bootstrap aws://000000000000/us-east-1`; `cdklocal deploy --require-approval never`. — [aws-cdk-local on npm](https://npmjs.com/package/aws-cdk-local); [aws-cdk-local README](https://github.com/localstack/aws-cdk-local/blob/main/README.md)
- For CDK ≥ 2.177.0 the wrapper only sets environment variables (`AWS_ENDPOINT_URL`, with special handling via `AWS_ENDPOINT_URL_S3`) instead of patching CDK internals; older versions were monkey-patched. — [DeepWiki summary of localstack/aws-cdk-local](https://deepwiki.com/localstack/aws-cdk-local) (secondary; the LocalStack CDK docs also flag "issues for aws-cdk >= 2.177.0" — [LocalStack CDK docs](https://docs.localstack.cloud/user-guide/integrations/aws-cdk/))
- LocalStack now lists the wrapper scripts as deprecated in favour of `lstk` (`cdklocal bootstrap|deploy` → `lstk cdk bootstrap|deploy`), which needs AWS CDK CLI ≥ 2.177.0 on PATH. — [LocalStack: deprecated wrapper scripts](https://docs.localstack.cloud/aws/connecting/infrastructure-as-code/deprecated-wrapper-scripts/); [lstk migration guide](https://docs.localstack.cloud/aws/developer-tools/running-localstack/lstk/migration/)
- `cdklocal` supports Lambda code mounting (`LAMBDA_MOUNT_CODE=1`, `__local__` bucket marker / `BUCKET_MARKER_LOCAL`). — [aws-cdk-local README](https://github.com/localstack/aws-cdk-local/blob/main/README.md)
- LocalStack sample: CDK app deploying a containerised Node.js service on ECS Fargate behind an ALB, with code-mounting and remote debugging. — [localstack-samples/sample-cdk-ecs-fargate-hot-reloading-debugging](https://github.com/localstack-samples/sample-cdk-ecs-fargate-hot-reloading-debugging)
- AWS Emulator + CDK (CDK 2.275.0, emulator 1.0.322 in Docker): `cdk bootstrap` succeeded in 17 s (CDKToolkit stack created, SSM version parameter readable); simple stacks (DynamoDB, S3, Lambda, API Gateway) deployed. Published fidelity at the time: CloudFormation 16% (414/2,612 operations), ECR 233/287, SSM 92/452. Some resources reported as created were not usable (e.g. an alarm). — [dev.to (AWS Builders): How far can CDK/Terraform stacks run on AWS Emulator?](https://dev.to/aws-builders/aws-how-far-can-cdkterraform-stacks-run-on-aws-emulator-awsemulator-56dm)
- In GitHub Actions, bootstrap + deploy against AWS Emulator took 29–40 s together; `cdk diff` reported no differences (change-set creation works); `cdk destroy` took 10–14 s. — [dev.to (AWS Builders): CI per PR with AWS Emulator](https://dev.to/aws-builders/aws-running-ci-integration-testing-for-each-pr-using-aws-emulator-github-actions-5cj5)
- Another measurement: `cdk bootstrap` against the emulator took 6.7 s; the emulator's CloudFormation "completes almost instantly". — [cdkd issue #6132](https://github.com/go-to-k/cdkd/issues/6132)
- AWS's fidelity documentation: fidelity for data-plane APIs and support for IaC tools (CloudFormation, Terraform, CDK) "varies by service"; AWS publishes per-service fidelity results per release, and a pass means the same response as AWS for that call set, not that your system behaves the same in production. — [AWS Emulator fidelity page (as quoted)](https://docs.aws.amazon.com/emulator/latest/userguide/fidelity.html); [pickuma explainer](https://pickuma.com/for-dev/aws-emulator-fidelity-scores-explained/)
- Terraform against AWS Emulator is also being exercised in public samples; AWS Prescriptive Guidance documents LocalStack + Terraform Tests for S3/Lambda/Step Functions/DynamoDB. — [vivekmittal514/cicd-with-aws-emulator](https://github.com/vivekmittal514/cicd-with-aws-emulator); [dev.to: AWS emulators are useful, but they are not AWS](https://dev.to/jamilxt/aws-emulators-are-useful-but-they-are-not-aws-3j8k)

### Inferences
- Since CDK CLI ≥ 2.177 honours `AWS_ENDPOINT_URL` natively (that is what the wrappers now rely on), plain `cdk` with the endpoint/credential/CA env vars is likely sufficient for both emulators; wrappers mainly add convenience (account `000000000000`, S3 endpoint handling).
- Three fixture tiers, in increasing fidelity/cost: (a) SDK-created fixtures in test setup (CreateTable, CreateBucket, CreateQueue…) — fastest and independent of CloudFormation coverage; (b) deploy a **reduced "data-plane" CDK stack** (tables, buckets, queues, secrets, schedules) to the emulator to catch naming/wiring errors; (c) `cdk synth` + assertions (`aws-cdk-lib/assertions`) and `cdk diff` for the full stack, with the real deploy reserved for the cloud smoke tier. Deploying the full production stack (VPC, ALB, Cognito, ECS service, EFS) to an emulator is where coverage gaps will concentrate.
- Splitting the CDK app into `DataStack` / `ComputeStack` / `EdgeStack` makes tier (b) natural.

### Gaps
- CloudFormation resource-type coverage tables for LocalStack (per-resource) and for AWS Emulator for the specific types Tacet needs (`AWS::ECS::*`, `AWS::ElasticLoadBalancingV2::*`, `AWS::Cognito::*`, `AWS::EFS::*`, `AWS::Scheduler::*`): not retrieved.
- How CDK **asset publishing** behaves (Docker image assets → emulated ECR, file assets → bootstrap bucket) on either emulator, and whether emulated ECR can serve images to anything: no source found. No ECS-via-CDK deployment result on AWS Emulator was found.
- Apparent tension between "`lstk cdk` requires CDK ≥ 2.177" and "cdklocal has issues with CDK ≥ 2.177" in LocalStack's own docs is unresolved.
- No measured CDK-on-LocalStack deploy timings for an ECS/ALB stack found.

## 5. Emulating container orchestration (ECS/Fargate RunTask, ALB + Cognito, streaming)

### Takeaway
This is the deciding area for Tacet. The first-party AWS Emulator records ECS API state but never runs a container. LocalStack does run ECS tasks as real containers on the local Docker engine (paid plans), but ECS Exec is not implemented, EFS is API-level only, and ALB-Cognito authentication support is unconfirmed. Worker lifecycle, streaming and worktree-mount behaviour therefore need either a Docker-backed runner under test or real Fargate.

### Cited Findings
- AWS Emulator: ECS (and Batch, CodeBuild, App Runner, EC2) APIs and resource state are tracked but tasks do not execute; container images do not run anywhere in the emulator; container support is an open feature request. — [aws/aws-emulator issue #3](https://github.com/aws/aws-emulator/issues/3)
- AWS Emulator does not evaluate IAM/resource policies like AWS; a request AWS would deny can succeed locally; no multi-account/multi-Region behaviour — so task-role/least-privilege testing is out of scope. — [Security in AWS Emulator](https://docs.aws.amazon.com/emulator/latest/userguide/security.html)
- Conflicting detail on Lambda in AWS Emulator: issue #3 says Zip-packaged Python/Node.js functions run; a third-party issue says "Lambda Invoke answers NotImplemented". — [aws/aws-emulator issue #3](https://github.com/aws/aws-emulator/issues/3); contradicted by [cdkd issue #6132](https://github.com/go-to-k/cdkd/issues/6132)
- LocalStack ECS: Fargate launch type is assumed by default and "the local Docker engine is used for deployment of applications" — tasks are real containers. — [LocalStack ECS docs](https://docs.localstack.cloud/aws/services/ecs/); [LocalStack ECS/ECR tutorial](https://docs.localstack.cloud/aws/tutorials/ecs-ecr-container-app/)
- Networking: task containers join the LocalStack Docker network by default; `MAIN_DOCKER_NETWORK` sets the network; if tasks call LocalStack services, the task network should be the LocalStack container's network. — [LocalStack ECS docs](https://docs.localstack.cloud/aws/services/ecs/)
- `ECS_DOCKER_FLAGS` passes extra `docker run` flags to task containers (e.g. `-e NODE_OPTIONS=--inspect-brk=0.0.0.0:9229 -p 9229:9229`); `ECS_REMOVE_CONTAINERS` (default 1) removes task containers after execution — set to 0 and dump container logs to debug failing tasks. — [LocalStack configuration reference](https://docs.localstack.cloud/references/configuration/); [LocalStack blog: debugging ECS tasks](https://blog.localstack.cloud/developing-debugging-aws-ecs-tasks-localstack-vs-code/)
- LocalStack needs the Docker socket (`DOCKER_SOCK`, default `/var/run/docker.sock`) to start such containers. — [LocalStack configuration reference](https://docs.localstack.cloud/references/configuration/)
- Host directories can be bind-mounted into ECS task containers ("mounting local directories", used for hot reload); the ECS docs also mention `s3filesVolumeConfiguration` volumes. — [LocalStack ECS docs](https://docs.localstack.cloud/aws/services/ecs/); [LocalStack blog: debugging ECS tasks](https://blog.localstack.cloud/developing-debugging-aws-ecs-tasks-localstack-vs-code/)
- **ECS Exec**: LocalStack's API coverage table lists `ExecuteCommand | Not implemented`. — [LocalStack ECS docs](https://docs.localstack.cloud/aws/services/ecs/)
- Private registries: `repositoryCredentials` supported in task definitions as of LocalStack 4.13.0. — [LocalStack ECS docs](https://docs.localstack.cloud/user-guide/aws/ecs)
- Services can be linked to ELB target groups (`--load-balancers`); sample apps run ECS Fargate behind an ALB. — [LocalStack ECS/ECR tutorial](https://docs.localstack.cloud/aws/tutorials/ecs-ecr-container-app/); [sample-ollama-ecs-fargate-alb](https://github.com/localstack-samples/sample-ollama-ecs-fargate-alb)
- Kubernetes executor (`ECS_TASK_EXECUTOR=kubernetes`) is Enterprise-image only; under it volumes and `repositoryCredentials` are not supported. — [LocalStack Kubernetes executor docs](https://docs.localstack.cloud/aws/customization/kubernetes/kubernetes-executor/)
- **EFS**: LocalStack emulates EFS APIs via Moto (file systems, lifecycle config, policies). Issue reports (2023–2024, backlog) describe EFS file systems not mounting into ECS containers/Lambda and mount-target calls "not implemented". — [LocalStack EFS docs](https://docs.localstack.cloud/aws/services/efs/); [localstack issue #10342](https://github.com/localstack/localstack/issues/10342); [localstack issue #10915](https://github.com/localstack/localstack/issues/10915)
- Behavioural drift example: "Simple ECS task runs to completion under AWS but container gets aborted under LocalStack." — [localstack issue #9893](https://github.com/localstack/localstack/issues/9893)
- **ALB + Cognito auth**: a 2022 feature request states ALB and Cognito exist in LocalStack Pro but ALB `authenticate-cognito` user authentication was not supported; no current doc found either way. — [localstack issue #6671](https://github.com/localstack/localstack/issues/6671)
- LocalStack plan structure (third-party summaries; the other researcher owns pricing): Hobby free/non-commercial ~30+ services; Base ~55+; Ultimate ~110+; the LocalStack homepage says all plans allow unlimited CI use since March 2026. — [srvrlss.io LocalStack pricing](https://www.srvrlss.io/provider/localstack/); [localstack.cloud](https://www.localstack.cloud/)
- Other emulators that claim Docker-backed ECS: Floci ("ECS runs on real Docker", Cognito in-process) and MiniStack ("ECS starts real Docker containers"). — [floci-io/floci](https://github.com/floci-io/floci); [ministackorg/ministack](https://github.com/ministackorg/ministack)
- Timing-semantics drift: on AWS, RunTask/StartTask return within a second or two before images are pulled; Floci's RunTask blocks until images are pulled and containers started, and its mock mode (`FLOCI_SERVICES_ECS_MOCK=true`) reports RUNNING immediately, "which AWS never does". — [floci issue #7670](https://github.com/floci-io/floci/issues/7670)
- Real ALB behaviour to preserve in tests: ALB natively supports WebSocket (`ws://`/`wss://`) and HTTP/2 and streams rather than buffers. — [AWS News Blog: Application Load Balancer](https://aws.amazon.com/blogs/aws/new-aws-application-load-balancer)
- AWS's own older tool for running task containers locally with task-metadata and task-role credential endpoints (including a LocalStack compose example). — [awslabs/amazon-ecs-local-container-endpoints](https://github.com/awslabs/amazon-ecs-local-container-endpoints/blob/mainline/examples/docker-compose.localstack.yml)

### Inferences
- With the first-party emulator, Tacet can test only that it *issues the right ECS calls* and handles the returned task state machine as the emulator models it; nothing about the worker's actual life (startup, stdout streaming, exit codes, cancellation) is exercised.
- With LocalStack-style Docker-backed ECS, the harness needs: Docker socket mounted into the emulator, a shared user-defined network so the gateway under test, the emulator and task containers resolve each other, the worker image pre-built/loaded locally, and a **bind mount standing in for EFS** (e.g. via `ECS_DOCKER_FLAGS=-v …` or the docs' local-directory mounting). That means the EFS path in the task definition is not what is being tested.
- Things to treat as **cloud-only test targets** for Tacet: EFS mount semantics (NFS locking, access points, performance with git worktrees), task IAM role enforcement, ECS Exec, ALB `authenticate-cognito` flow and ALB idle-timeout behaviour for long SSE/WebSocket streams, Fargate startup latency and capacity errors, CloudWatch Logs delivery delay.
- A direct `DockerWorkerRunner` adapter (same worker image, `docker run` with a bind-mounted worktree) gives most of the data-plane confidence without depending on any emulator's ECS fidelity, and doubles as a self-hosted deployment mode.
- RunTask polling code must not assume emulator timing (instant RUNNING, or blocking RunTask); write it against the AWS lifecycle (PROVISIONING → PENDING → RUNNING → STOPPED) with timeouts.

### Gaps
- Which LocalStack plan tier includes ECS, ECR, ELBv2, Cognito, EFS (per-service tiering): not confirmed from the official pricing/coverage pages.
- LocalStack: whether `awslogs` log driver output is captured into emulated CloudWatch Logs; whether task-role credentials are injected into task containers; whether `efsVolumeConfiguration` in a task definition is honoured, ignored or errors; current status of ALB `authenticate-cognito`; whether the emulated ALB proxies WebSocket/SSE. No sources found — needs a direct spike.
- AWS Emulator: service-by-service list (does it model ELBv2, Cognito, EFS, EventBridge Scheduler, SES, CloudWatch Logs at all, and at what fidelity?) was not retrievable.
- Independent verification of Floci/MiniStack ECS behaviour (networking, volumes, logs): none found.

## 6. Bedrock AgentCore and Bedrock model invocation under emulation

### Takeaway
No emulator was found that implements AgentCore Runtime; the established practice is to run the agent container itself locally (it is just an HTTP server with `/invocations` and `/ping` on port 8080) using the AgentCore CLI, and to stub or mock model calls. Emulated Bedrock coverage is thin and paid-tier.

### Cited Findings
- AgentCore Runtime contract: the agent must expose `POST /invocations` and `GET /ping` and be packaged as a Docker container; test locally with uvicorn or `docker run -p 8080:8080 <image>` and `curl http://localhost:8080/ping`; keep the payload identical between local and Runtime invocation. — [AgentCore: get started without the CLI](https://docs.aws.amazon.com/bedrock-agentcore/latest/devguide/getting-started-custom.html); [AgentCore Runtime troubleshooting](https://docs.aws.amazon.com/bedrock-agentcore/latest/devguide/runtime-troubleshooting.html)
- AgentCore CLI: `agentcore dev` runs the Runtime locally with hot reload (headless by default; `--mode browser` opens an agent inspector); container templates need Docker, Podman or Finch; invoke with `agentcore invoke --runtime agent --local --port 8081`. — [AgentCore Runtime: get started with the AgentCore CLI](https://docs.aws.amazon.com/bedrock-agentcore/latest/devguide/runtime-get-started-cli.html); [AgentCore get started](https://docs.aws.amazon.com/bedrock-agentcore/latest/devguide/agentcore-get-started-cli.html)
- Older starter toolkit: `agentcore launch -l` builds the image, runs it locally, serves on `http://localhost:8080`; docs now recommend the AgentCore CLI for new projects. — [AgentCore starter toolkit docs](https://docs.aws.amazon.com/bedrock-agentcore/latest/devguide/runtime-getting-started-toolkit.html); [starter toolkit dev quickstart](https://aws.github.io/bedrock-agentcore-starter-toolkit/user-guide/dev/quickstart.html)
- AWS ships a .NET package with embedded emulator servers, including an in-memory AgentCore **Memory** emulator, "to test your agent without deploying to AWS" (no Node equivalent found). — [AWS.AgentCore.Testing](https://aws.github.io/aws-dotnet-ai/src/AWS.AgentCore.Testing); [NuGet](https://www.nuget.org/packages/AWS.AgentCore.Testing/)
- "There is no official local emulator for AgentCore Gateway" (statement from a third-party MCP server listing). — [glama.ai listing](https://glama.ai/mcp/servers/eitic43aih)
- Community: `cdk-local` (`cdkl`) runs a CDK-defined AgentCore Runtime locally. — [Classmethod: cdk-local で Bedrock AgentCore Runtime](https://dev.classmethod.jp/articles/cdk-local-bedrock-agentcore-runtime/); [go-to-k/cdk-local](https://github.com/go-to-k/cdk-local)
- LocalStack has a Bedrock service page; a third-party post (by a competing emulator's author) claims LocalStack's Bedrock support is Ultimate-plan only and covers four operations. — [LocalStack Bedrock docs](https://docs.localstack.cloud/aws/services/bedrock/); [dev.to: LocalStack Ultimate covers 4 Bedrock ops](https://dev.to/vieiralucas/localstack-ultimate-covers-4-bedrock-ops-heres-why-thats-the-wrong-bet-for-tests-2dga) (biased source)
- Operational note for cloud sandboxes: Innovation Sandbox account cleanup (aws-nuke based) quarantines accounts when Bedrock AgentCore runtimes with endpoints exist (issue against v1.3.6, Nov 2026). — [innovation-sandbox-on-aws issue #211](https://github.com/aws-solutions/innovation-sandbox-on-aws/issues/211)

### Inferences
- If Tacet's workers target AgentCore Runtime, the worker container should implement the `/invocations` + `/ping` contract and be tested by running that container directly (same harness as the Docker worker runner in §5); the AgentCore control plane (create runtime, sessions, identity) stays a real-AWS smoke test.
- Tacet's workers are third-party agent CLIs calling model APIs; for deterministic CI the model endpoint should be replaced by a local stub server (Tacet-owned), independent of any AWS emulator.

### Gaps
- Whether the first-party AWS Emulator models `bedrock`, `bedrock-runtime` or `bedrock-agentcore*` APIs (it claims 200+ services) and with what behaviour: not found.
- Current LocalStack Bedrock behaviour (backing model, supported operations, tier) from official docs: not retrievable.
- No TypeScript/Node first-party local test kit for AgentCore Memory/Gateway/Identity found.

## 7. Recommended test pyramid and what AWS and practitioners say about emulators vs. the cloud

### Takeaway
Published AWS guidance still says: mock for unit logic, use emulators sparingly, and prove integrations in the cloud — and AWS's own emulator documentation repeats that a fidelity pass is not production proof. The defensible pyramid is unit (mocks) → emulator-backed contract/integration → a thin real-AWS layer (OIDC-federated, ephemeral stacks in a sandbox account).

### Cited Findings
- AWS Prescriptive Guidance (serverless testing): three techniques — mock testing, testing in the cloud, emulation; "we recommend that you focus on testing in the cloud as much as possible"; heading "Avoid the use of emulators" / use them sparingly; do not use mocks to validate service integrations. — [Prescriptive Guidance: best practices](https://docs.aws.amazon.com/prescriptive-guidance/latest/serverless-application-testing/best-practices.html); [techniques](https://docs.aws.amazon.com/prescriptive-guidance/latest/serverless-application-testing/techniques.html); [Serverless Land: Emulators](https://serverlessland.com/content/testing/guidance/7-emulators)
  - *Dating flag:* this guidance predates the November 2026 AWS Emulator launch and is serverless-focused; whether AWS has revised it since is not confirmed.
- AWS Lambda testing guide: when using emulation "you must still test in the cloud". — [AWS Lambda testing guide](https://docs.aws.amazon.com/lambda/latest/dg/testing-guide.html)
- AWS Emulator's own positioning: for development and testing, not production, not for IAM/security testing; fidelity varies by service; published per-service fidelity scores. — [InfoWorld](https://www.infoworld.com/article/4247383/aws-unveils-local-emulator-service-to-help-enterprises-accelerate-app-development-and-testing.html); [AWS Emulator security page](https://docs.aws.amazon.com/emulator/latest/userguide/security.html); [AWS News Blog launch post](https://aws.amazon.com/blogs/aws/test-your-applications-against-aws-locally-with-aws-emulator/)
- Practitioner framing after launch: "Use the AWS emulator for speed, not for proof." — [daramola.substack.com](https://daramola.substack.com/p/use-the-aws-emulator-for-speed-not); "AWS emulators are useful, but they are not AWS." — [dev.to](https://dev.to/jamilxt/aws-emulators-are-useful-but-they-are-not-aws-3j8k)
- Yan Cui (2022): simulating AWS locally "takes too much effort to set up" and is brittle; teams lose weeks on LocalStack behaviour differences; prefers temporary per-feature environments in real AWS ("remocal"). In 2024 he praised LocalStack v3 (IAM enforcement, fault injection) but still favours ephemeral environments and notes it is "never 1:1". — [My testing strategy for serverless applications](https://medium.com/theburningmonk-com/my-testing-strategy-for-serverless-applications-636de3d46b6a); [LinkedIn post on LocalStack v3](https://www.linkedin.com/posts/theburningmonk_localstack-v3-is-here-and-its-kinda-amazing-activity-7180987348376006659-_a8E)
  - *Dating flag:* 2022–2024 opinions about pay-per-use serverless; Tacet's always-on Fargate/ALB/EFS/Aurora stack is costlier to spin up per PR, which weakens the "just deploy it" argument.
- Unit layer: the AWS SDK for JavaScript team recommends `aws-sdk-client-mock` for mocking SDK v3 (`mockClient(S3Client)`, `.on(GetObjectCommand).resolves(...)`, `.reset()`); it uses Sinon internally; npm version 4.1.0. Examples use Jest/Mocha/Vitest. — [AWS Developer Tools Blog: Mocking modular AWS SDK for JavaScript (v3) in unit tests](https://aws.amazon.com/blogs/developer/mocking-modular-aws-sdk-for-javascript-v3-in-unit-tests); [aws-sdk-client-mock on npm](https://npmjs.com/package/aws-sdk-client-mock)
- Real-AWS layer, auth: GitHub OIDC → IAM role. Add provider `https://token.actions.githubusercontent.com` with audience `sts.amazonaws.com`; restrict the trust policy on `token.actions.githubusercontent.com:sub` (e.g. `repo:octo-org/octo-repo:*`); job needs `permissions: id-token: write` (+ `contents: read`); use `aws-actions/configure-aws-credentials` with `role-to-assume`, `role-session-name`, `aws-region`. — [GitHub Docs: OIDC in AWS](https://docs.github.com/en/actions/how-tos/secure-your-work/security-harden-deployments/oidc-in-aws)
- Sandbox hygiene: Innovation Sandbox on AWS leases pooled accounts and cleans them with a CodeBuild job running AWS Nuke (three successful passes by default, configurable via AppConfig); failed cleanups move the account to a Quarantine OU; it cannot create accounts itself. — [Innovation Sandbox: account cleaner components](https://docs.aws.amazon.com/solutions/latest/innovation-sandbox-on-aws/account-cleaner-component.html); [Implementation guide PDF](https://docs.aws.amazon.com/pdfs/solutions/latest/innovation-sandbox-on-aws/innovation-sandbox-on-aws.pdf)
- A community "ephemeral AWS account vending machine" pattern exists as an alternative. — [benoitboure.com](https://benoitboure.com/i-built-a-serverless-ephemeral-aws-account-vending-machine)

### Inferences
- Proposed pyramid for Tacet:
  1. **Unit** (all OSes, every PR): pure logic + adapters with `aws-sdk-client-mock`; error/throttle/timeout injection lives here.
  2. **Port contract tests, local adapters** (all OSes, every PR).
  3. **Port contract tests, AWS adapters vs emulator** (Linux only, every PR, token-less emulator so fork PRs work): DynamoDB, S3, SQS, SNS, Secrets Manager/SSM, Scheduler, and ECS *control-plane* calls.
  4. **Docker-backed worker tests** (Linux only): real worker image via Docker runner (or Docker-backed ECS emulation) for lifecycle/streaming/worktree behaviour.
  5. **Synth-level IaC checks**: CDK assertions/snapshots, `cdk diff`.
  6. **Real-AWS smoke** (nightly, on `main`, or label-triggered; never on fork PRs): OIDC role → `cdk deploy` of a uniquely named stack in a sandbox account → sign-in through ALB+Cognito, start one worker task on Fargate with EFS, stream output over SSE/WebSocket, ECS Exec, schedule fire, notification → `cdk destroy` in an `always()` step, plus periodic aws-nuke/budget alarms as a backstop.
- Everything the emulators cannot prove (IAM, EFS, ALB auth, Fargate timing, quotas) should be explicitly listed as the acceptance scope of tier 6, so the emulator tier is not mistaken for cloud validation.
- `aws-sdk-client-mock` is runner-agnostic (Sinon stubs on the client prototype), so it should work under `node:test`; not confirmed by a source.

### Gaps
- No Jeremy Daly or other AWS Hero statement specifically on AWS Emulator found. No post-launch (Nov 2026) statement from Yan Cui found.
- No official AWS guidance found on per-PR `cdk deploy`/`cdk destroy` workflows or on OIDC behaviour for fork PRs (`pull_request` vs `pull_request_target`).
- No AWS Prescriptive Guidance document specific to testing ECS/container applications against emulators was found; the cited guidance is serverless-oriented.
- Whether the Prescriptive Guidance text was updated after the AWS Emulator launch.

## 8. Cost, speed and flakiness data points

### Takeaway
Hard, independent numbers are scarce. Available data: LocalStack ~1 GB image and seconds-to-tens-of-seconds startup; lightweight alternatives start in ≤3 s with tens of MB; AWS Emulator CDK bootstrap+deploy in ~30–40 s on GitHub Actions. Flakiness evidence is anecdotal and mostly about behavioural drift and licensing/token breakage rather than random failures.

### Cited Findings
- LocalStack: vendor-style figures cite ~3.3 s startup, ~143 MiB idle memory, ~1 GB image; an independent April 2026 comparison measured ~15–30 s startup and ~500 MB memory after load. — [dev.to: MiniStack vs Floci vs LocalStack benchmark (2026-04-03)](https://dev.to/nahuel990/ministack-vs-floci-vs-localstack-honest-performance-benchmark-april-3rd-2026-479p) (author affiliation unknown; treat as directional)
- Floci: advertises 24 ms native / 684 ms JVM startup and 13 MiB / 78 MiB idle memory, ~90 MB image; the April 2026 Docker-image benchmark found ~3 s startup, 56 MB after load, 276 MB image; another hands-on check measured ~130 ms rather than 24 ms. — [same benchmark](https://dev.to/nahuel990/ministack-vs-floci-vs-localstack-honest-performance-benchmark-april-3rd-2026-479p); [byreference.net](https://byreference.net/floci/)
- MiniStack: ~211 MB image, <2 s startup, ~39 MB after load (project-advertised ~30 MB idle). — [same benchmark](https://dev.to/nahuel990/ministack-vs-floci-vs-localstack-honest-performance-benchmark-april-3rd-2026-479p); [factualminds.com](https://www.factualminds.com/blog/ministack-free-localstack-alternative-aws-emulator/)
- AWS Emulator: single Rust binary generated from ~400–438 public API models (sources differ), 200+ services, CC0-licensed on GitHub, free, no account; implementation written by AI agents with an open evaluation suite (`aws-emulator-evaluation-suite`). — [InfoQ](https://www.infoq.com/news/2026/11/aws-emulator-agents/); [InfoWorld](https://www.infoworld.com/article/4247383/aws-unveils-local-emulator-service-to-help-enterprises-accelerate-app-development-and-testing.html)
- AWS Emulator timings: `cdk bootstrap` 17 s (Docker, local) / 6.7 s (another report); bootstrap + deploy 29–40 s and destroy 10–14 s in GitHub Actions. — [dev.to: CDK/Terraform on AWS Emulator](https://dev.to/aws-builders/aws-how-far-can-cdkterraform-stacks-run-on-aws-emulator-awsemulator-56dm); [dev.to: CI per PR](https://dev.to/aws-builders/aws-running-ci-integration-testing-for-each-pr-using-aws-emulator-github-actions-5cj5); [cdkd issue #6132](https://github.com/go-to-k/cdkd/issues/6132)
- False-positive risk: on AWS Emulator, stacks reached success while some resources were unusable; CloudFormation fidelity 16% at v1.0.322. — [dev.to: CDK/Terraform on AWS Emulator](https://dev.to/aws-builders/aws-how-far-can-cdkterraform-stacks-run-on-aws-emulator-awsemulator-56dm)
- Supply/licensing-induced breakage: the March 2026 LocalStack token requirement broke existing Testcontainers pipelines (testcontainers-python had no built-in way to pass the token at the time); legacy Community images no longer receive updates or CVE patches. — [dev.to: LocalStack broke your Testcontainers pipeline](https://dev.to/peytongreen_dev/localstack-broke-your-testcontainers-pipeline-heres-every-fix-path-1mdk); [LocalStack blog: the road ahead](https://blog.localstack.cloud/the-road-ahead-for-localstack/)
- LocalStack cost context (third-party; other researcher owns this): Base ~$39 and Ultimate ~$89 per licence/month billed annually; a critique argues LocalStack can cost more than testing on AWS. — [srvrlss.io](https://www.srvrlss.io/provider/localstack/); [huncoding.com](https://huncoding.com/localstack-more-expensive-than-aws-en/)

### Inferences
- For CI wall-clock, emulator start is not the bottleneck with any current option (<30 s); image pull (~1 GB for LocalStack), worker-image build and any Docker-backed task start will dominate. Cache/pull the worker image explicitly.
- Stability levers: pin emulator versions (the first-party emulator is days old and at v1.0.x with fast-moving fidelity; LocalStack tags are now calendar-versioned), make tests create uniquely named resources rather than relying on a clean emulator, and keep a quarantined "known emulator divergence" list so drift is recorded rather than worked around silently.
- The real-AWS smoke tier's cost for Tacet's architecture is dominated by always-on resources (ALB, NAT, Aurora if used, EFS, Fargate task-minutes); keeping the stack alive only for the test window and preferring DynamoDB over Aurora in the smoke stack keeps per-run cost small. No sourced figure — estimate separately.

### Gaps
- No measured AWS Emulator cold-start time, memory footprint or package/image size found.
- No controlled, same-hardware CI benchmark across LocalStack, AWS Emulator and the alternatives; no flake-rate statistics for any emulator in CI.
- No sourced per-run cost for an ephemeral ECS/ALB/EFS smoke stack.
- GitHub-hosted runner resource limits relative to emulator + worker containers were not researched.
