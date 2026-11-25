# Amazon ECS versus Amazon EKS as the home for Tacet worker containers — state as of 2026-11-23

Reading conventions (same as the sibling notes `aws_compute_options.md` and `sandbox_providers.md`, whose findings are not repeated here):

- **(FH)** = read first-hand on 2026-11-23 from the primary page or source file (AWS docs fetched as Markdown with `curl`, AWS Price List bulk API JSON/CSV, GitHub raw files, shallow git clones). **(EX)** = search-result excerpt only; page not opened. **(UNVERIFIED)** = from background knowledge, not confirmed on a primary page today.
- All prices are us-east-1, On-Demand, Linux, read 2026-11-23 from the AWS Price List bulk API (`pricing.us-east-1.amazonaws.com`, which **was reachable**). Offer-file publication dates: AmazonEKS 2026-11-11, AmazonECS 2026-11-11, AmazonEC2 2026-11-23; every rate quoted carries effective date 2026-11-01.
- kubernetes.io was not reachable; Kubernetes facts come from `kubernetes/kubernetes` and `kubernetes/website` source files on GitHub.
- "Worker" = one Tacet worker = one agent CLI process plus its checkout. "Worker-host" = the small in-container supervisor that the earlier notes concluded is needed to bridge the CLI's stdio to the network.
- Researcher caveat: my training knowledge ends mid-2026; Nitro Sandboxes, EKS isolated pods, ECS isolated tasks, Kubernetes 1.36/1.37 and agent-sandbox 1.0 are described only from the pages cited.

## 1. Interactive stream to a worker process: Kubernetes attach/exec/port-forward versus ECS Exec

### Takeaway
Kubernetes can do the one thing ECS cannot: a controller can attach to the **main process's stdin/stdout** of a pod (`stdin: true` in the pod spec, then `pods/attach` over WebSocket), with no hard duration cap in the API server and a 4-hour *idle* timeout in the container runtime; ECS has only ECS Exec (new process, SSM framing, 20-minute idle cut-off, no JS client for the stream). It is still not advisable as Tacet's primary transport: the attach stream dies on any API-server, kubelet or network interruption, has no replay, and would make the Kubernetes path differ from every other backend — the worker dialling out over WebSocket remains the portable choice, with attach/exec/port-forward as a useful Kubernetes-only fallback and debugging door.

### Cited Findings
**Kubernetes pod spec and API**
- Container field `stdin`: "whether this container should allocate a buffer for stdin in the container runtime. If this is not set, reads from stdin in the container will always result in EOF. Default is false." Field `stdinOnce`: "When stdin is true the stdin stream will remain open across multiple attach sessions. If stdinOnce is set to true, stdin is opened on container start, is empty until the first client attaches to stdin, and then remains open and accepts data until the client disconnects, at which time stdin is closed and remains closed until the container is restarted. If this flag is false, a container processes that reads from stdin will never receive an EOF." The source comment also warns these "have very specialized use-cases (e.g. debugging) and shouldn't be used for general purpose containers." (FH) — [k8s.io/api core/v1 types.go](https://github.com/kubernetes/kubernetes/blob/master/staging/src/k8s.io/api/core/v1/types.go)
- The API server classifies `attach`, `exec`, `proxy`, `log` and `portforward` subresources (and `watch`) as long-running requests, so the default 60-second `--request-timeout` does not apply to them (FH) — [pkg/controlplane/apiserver/config.go](https://github.com/kubernetes/kubernetes/blob/master/pkg/controlplane/apiserver/config.go), [kube-apiserver reference](https://github.com/kubernetes/website/blob/main/content/en/docs/reference/command-line-tools-reference/kube-apiserver.md)
- Idle timeout: the kubelet field `streamingConnectionIdleTimeout` is now marked "Deprecated: no longer has any effect. Default: 4h" (FH) — [kubelet config v1beta1 reference](https://github.com/kubernetes/website/blob/main/content/en/docs/reference/config-api/kubelet-config.v1beta1.md), [kubelet types.go](https://github.com/kubernetes/kubernetes/blob/master/pkg/kubelet/apis/config/types.go). The timeout now lives in the container runtime: containerd's CRI plugin has `stream_idle_timeout = "4h"` — "the maximum time a streaming connection can be idle before the connection is automatically closed" (FH) — [containerd CRI config](https://github.com/containerd/containerd/blob/main/docs/cri/config.md)
- WebSocket replaced SPDY (KEP-4006). Feature-gate history in source: `TranslateStreamCloseWebsocketRequests` (exec/attach over WebSocket at the API server) alpha 1.29, beta/default-on 1.30, GA and locked in 1.38; `PortForwardWebsockets` alpha 1.30, beta/default-on 1.31, GA in 1.38; a further gate "Enables the API server to proxy websockets to the kubelet for exec/attach if the kubelet has advertised that it supports them"; and `AuthorizePodWebsocketUpgradeCreatePermission` (beta, default-on from 1.35) "Forces authorization of the `create` verb for pod subresources like exec, attach, and portforward" (FH) — [pkg/features/kube_features.go](https://github.com/kubernetes/kubernetes/blob/master/pkg/features/kube_features.go). The 1.31 blog post says kubectl's default streaming transport switched to WebSockets because SPDY is deprecated and many proxies and gateways do not support it (EX) — [kubernetes.io blog 2024-08-20](https://kubernetes.io/blog/2024/08/20/websockets-transition)
- EKS: the cluster security group must allow the control plane to reach the kubelet API, which is the path used by "`kubectl attach`, `kubectl cp`, `kubectl exec`, `kubectl logs`, and `kubectl port-forward`" (FH) — [EKS cluster endpoint](https://docs.aws.amazon.com/eks/latest/userguide/cluster-endpoint.html)
- EKS isolated pods (Nitro Sandbox): in isolated mode "`exec`, `stdin`, logs, stats, and process listing are all permitted"; in confidential mode "`Exec`, `stdin`, and process listing are denied". With the `network-isolated` annotation the sandbox has no network device at all, yet "Logs, `exec`, `stdin`, and stats continue to work over the vsock channel"; `kubectl port-forward` does not work there, and port-forward to a server bound only to 127.0.0.1 never works in a sandbox (FH) — [EKS sandboxing](https://docs.aws.amazon.com/eks/latest/userguide/sandboxing.html), [EKS sandbox considerations](https://docs.aws.amazon.com/eks/latest/userguide/sandboxing-limitations.html)

**`@kubernetes/client-node`**
- Latest npm release is **2.0.2** (published 2026-11-02), generated from the Kubernetes 1.36 API; `main` is already at 3.0.0 (Kubernetes 1.37 target, unreleased on npm today). 1.0.0 became ESM-only (node-fetch); 2.0.0 moved to `undici` and changed supported Node.js versions (FH) — [npm registry](https://registry.npmjs.org/@kubernetes/client-node/latest), [README compatibility table](https://github.com/kubernetes-client/javascript/blob/main/README.md), [package.json](https://github.com/kubernetes-client/javascript/blob/main/package.json)
- `new Attach(kubeConfig).attach(namespace, podName, containerName, stdout: Writable, stderr: Writable, stdin: Readable, tty: boolean): Promise<WebSocket>` opens `/api/v1/namespaces/{ns}/pods/{pod}/attach?container=…&stdin=…&stdout=…&stderr=…&tty=…` and pipes Node streams (FH) — [src/attach.ts](https://github.com/kubernetes-client/javascript/blob/main/src/attach.ts)
- `new Exec(kubeConfig).exec(namespace, podName, containerName, command, stdout, stderr, stdin, tty, statusCallback?, options?)`; on `main` the options include `pingIntervalMs`, an "Optional websocket keepalive interval" (FH) — [src/exec.ts](https://github.com/kubernetes-client/javascript/blob/main/src/exec.ts)
- The WebSocket handler negotiates subprotocols `v5.channel.k8s.io` down to `channel.k8s.io`; only v5 supports half-closing stdin (FH) — [src/web-socket-handler.ts](https://github.com/kubernetes-client/javascript/blob/main/src/web-socket-handler.ts). `PortForward.portForward(namespace, podName, targetPorts, output, err, input, retryCount)` and `portForwardService` also exist (FH) — [src/portforward.ts](https://github.com/kubernetes-client/javascript/blob/main/src/portforward.ts)

**ECS / AWS SDK for JavaScript v3**
- `@aws-sdk/client-ecs` latest is 3.1176.0, Node.js ≥ 20 (FH) — [npm registry](https://registry.npmjs.org/@aws-sdk/client-ecs/latest)
- `ExecuteCommand` takes `cluster`, `task`, `container`, `command`, `interactive` and returns `session: { sessionId, streamUrl, tokenValue }` — a Session Manager WebSocket URL and token, not a byte stream (FH) — [ECS API: ExecuteCommand](https://docs.aws.amazon.com/AmazonECS/latest/APIReference/API_ExecuteCommand.html). The ECS Exec limits (20-minute idle timeout that cannot be changed, root user, one session per PID namespace, SSM `StartSession` 3 TPS) are in the sibling notes.
- ECS has no API to attach to a task's main-process stdio; `RunTask` container overrides cover `command`, `environment`, cpu/memory only (FH) — [ECS API: RunTask](https://docs.aws.amazon.com/AmazonECS/latest/APIReference/API_RunTask.html)

**How Kubernetes-based agent projects actually connect**
- The kubernetes-sigs/agent-sandbox ACP example drives an agent inside a sandbox pod with `go run . -cmd "kubectl exec -i sandbox-claim-pod -c agent -- gemini --acp"` (exec starts the agent per connection; stdio carried over the exec stream), or connects to an in-cluster ACP server over an in-process port-forward (`kubeservice://<context>/<namespace>/<service>`); it states ACP runs "over `kubectl exec`, port forwarding, or gateway routes" (FH) — [agent-sandbox examples/agentclientprotocol](https://github.com/kubernetes-sigs/agent-sandbox/tree/main/examples/agentclientprotocol)
- agent-sandbox ships a Sandbox Router, "an HTTP reverse proxy that routes traffic from SDKs and external clients to sandbox pods… useful for… runtime environments (like Kata Containers and gVisor) where direct pod port-forwarding is unavailable"; its Claude Code example runs every command through an in-pod HTTP data plane on port 8888 — "no `kubectl exec`" (FH) — [agent-sandbox README](https://github.com/kubernetes-sigs/agent-sandbox), [examples/claude-code-sandbox](https://github.com/kubernetes-sigs/agent-sandbox/tree/main/examples/claude-code-sandbox)

### Inferences
- Attach-to-main-process on Kubernetes is technically sound for hours: the request is exempt from the API-server timeout, and an agent session that emits or receives any byte at least every 4 hours never hits the runtime idle timeout. With `stdin: true, stdinOnce: false` a controller can disconnect and re-attach without the CLI seeing EOF.
- What makes it a poor *primary* channel: (1) the stream crosses client → API-server load balancer → API server → kubelet → containerd; an EKS control-plane patch, node-agent restart or load-balancer idle cut drops it, and EKS documents no SLA or idle value for these streams; (2) attach has no replay — NDJSON emitted while detached is lost unless Tacet also reads it back from `pods/log`; (3) the container's stdout is also the container log, so the whole ACP traffic (prompts, file contents) would be written to node log files and to any log shipper; (4) every stream consumes API-server capacity and needs `pods/attach` `create` RBAC for the gateway; (5) it does not exist on ECS, AgentCore or Lambda MicroVMs, so Tacet would carry two transports.
- `exec`-per-session (`claude --acp`-style process started by exec, as agent-sandbox's example does) has the same fragility and additionally ties the agent's lifetime to the stream: when the exec WebSocket drops, the process is killed. Attach to PID 1, or dial-out, keeps the agent alive across gateway restarts.
- ECS Exec from Node.js needs the Session Manager message protocol implemented by hand (or the `session-manager-plugin` binary spawned as a child), because the SDK only returns `streamUrl` and `tokenValue`. Kubernetes exec/attach is a first-class Node streams API. On this narrow point Kubernetes is clearly better; it matters only if Tacet wants a platform-provided channel at all.
- EKS network-isolated sandboxes keep `stdin`/`exec` working over vsock. That is a capability ECS has no equivalent for (a fully network-less task cannot dial out), but a coding agent needs the model endpoint, so it is relevant only to "hands" sandboxes that execute tool calls for an agent loop running elsewhere.

### Gaps
- No AWS page states an idle or maximum duration for exec/attach/port-forward streams through the **EKS-managed** API endpoint or its load balancer; a 2022 ServerFault thread reports EKS exec sessions not honouring the kubelet timeout (EX) — [serverfault mirror](https://kiwix.lema.org/serverfault.com_en_all_2023-11/questions/1103078/eks-kubectl-exec-does-not-respect-streamingconnectionidletimeout). Needs a soak test (for example an 8-hour attach across a control-plane patch window).
- Whether `pingIntervalMs` is in the released 2.0.2 or only on `main` was not checked; `Attach.attach()` has no ping option, but returns the `ws` socket so a caller can ping itself.
- The Kubernetes version in which the kubelet idle-timeout field stopped having effect was not identified.

## 2. API fit for "one pod/task per worker": Pods, Jobs, agent-sandbox versus ECS RunTask; storage; pause/resume

### Takeaway
ECS `RunTask` and a bare Pod are equally direct for "start one worker" (one call, per-worker env/command/role/tags). Kubernetes pulls ahead on the *stateful* parts Tacet needs — a per-worker EBS volume that outlives the pod, suspend/resume as a declared state, and warm pools — because the agent-sandbox `Sandbox` resource packages exactly that and now runs on EKS including isolated pods; on ECS Tacet would build the equivalent itself from EBS snapshots (and cannot at all on ECS isolated tasks, which have no per-task EBS).

### Cited Findings
**ECS RunTask**
- Per-call parameters: `overrides` (TaskOverride: `containerOverrides` for command/environment, task `cpu`, `memory`, `ephemeralStorage` (Fargate), `taskRoleArn`, `executionRoleArn`; "A total of 8192 characters are allowed for overrides"), `networkConfiguration` (subnets and security groups per call), `tags` (max 50), `startedBy` ("Up to 128 letters…"; filterable in `ListTasks`), `clientToken` (idempotency, 64 chars), `count` (up to 10), `enableExecuteCommand`, `capacityProviderStrategy`, `volumeConfigurations` (EBS configured at launch: size, type, IOPS, throughput, snapshot, encryption) (FH) — [RunTask](https://docs.aws.amazon.com/AmazonECS/latest/APIReference/API_RunTask.html), [TaskOverride](https://docs.aws.amazon.com/AmazonECS/latest/APIReference/API_TaskOverride.html)
- Quotas: task definition size 64 KB; containers per task definition 10; revisions per family 1,000,000; **task-definition modify actions burst 20, sustained 1 per second**; clusters per account 10,000; tags per resource 50 (FH) — [ECS endpoints and quotas](https://docs.aws.amazon.com/general/latest/gr/ecs-service.html). RunTask rate (20/s) and Fargate launch-rate figures are in the sibling notes.
- ECS has no pause or suspend API for a task; EBS-per-task rules (one new volume per task, optionally from a snapshot; not preserved for service tasks) are in the sibling notes.
- ECS isolated tasks: "Attaching an Amazon EBS volume to an individual task is not supported" and ephemeral storage is fixed at 20 GiB (sibling notes, from [ECS ICT considerations](https://docs.aws.amazon.com/AmazonECS/latest/developerguide/ict-considerations-and-limitations.html)).

**Kubernetes / agent-sandbox**
- agent-sandbox latest tag **v1.0.12** (tagged 2026-11-18); v1.0.0 tagged 2026-08-28; v0.1.0 tagged 2025-11-07; last commit on `main` 2026-11-23; API group `agents.x-k8s.io/v1beta1`; SIG Apps project (FH) — [agent-sandbox repo tags](https://github.com/kubernetes-sigs/agent-sandbox/tags)
- `Sandbox` spec: `podTemplate` (a full `PodSpec`), `volumeClaimTemplates` ("PVCs will be created from these templates"; immutable after creation), `operatingMode: Running | Suspended` ("Suspended: the controller terminates the backing Pod while retaining the Sandbox object and its volumes"), `shutdownTime` + `shutdownPolicy`, optional headless `service`, `failedPodPolicy`; status exposes `podIPs`, `nodeName`, conditions (FH) — [docs/api.md](https://github.com/kubernetes-sigs/agent-sandbox/blob/main/docs/api.md), [api/v1beta1/sandbox_types.go](https://github.com/kubernetes-sigs/agent-sandbox/blob/main/api/v1beta1/sandbox_types.go)
- Extensions: `SandboxTemplate`, `SandboxClaim`, `SandboxWarmPool` (`replicas`, HPA-controllable). A claim that specifies its own `volumeClaimTemplates` "forces a cold start because warm pool po[ds]…" cannot be reused (FH) — [docs/api.md](https://github.com/kubernetes-sigs/agent-sandbox/blob/main/docs/api.md)
- Roadmap items still **planned, not shipped**: "Auto Suspend/Resume", "Scale to Zero", "Network Policy 'Attach' at Claim Time", "Sandbox / Pod Identity Association" at claim time, "Storage Customization at Claim Time"; "Typescript SDK Support — In Progress" (FH) — [roadmap.md](https://github.com/kubernetes-sigs/agent-sandbox/blob/main/roadmap.md). The Python SDK's `suspend()`/`resume()` "are not available in the PyPI release 1.0.11" (FH) — [examples/claude-code-sandbox](https://github.com/kubernetes-sigs/agent-sandbox/tree/main/examples/claude-code-sandbox)
- Runs on EKS with isolated pods: the repo's own `nitro-eks-sandbox` example sets `runtimeClassName: isolated-sandbox` in the Sandbox pod template on an EKS Auto Mode cluster — "That one field is the only Nitro-specific line"; "A new Auto Mode cluster comes with the `isolated-sandbox` RuntimeClass… No node pool, DaemonSet installer or RuntimeClass registration is needed" (FH) — [examples/nitro-eks-sandbox](https://github.com/kubernetes-sigs/agent-sandbox/tree/main/examples/nitro-eks-sandbox). AWS: "The Kubernetes SIG project agent-sandbox adds warm-pool management on top of any isolation runtime. Point it at Nitro Sandboxes… This is the recommended path for latency-sensitive agent sessions." (FH) — [AWS Containers Blog, 9 Nov 2026](https://aws.amazon.com/blogs/containers/aws-nitro-sandboxes-hardware-enforced-workload-isolation-on-amazon-eks/)
- Suspend/resume on EKS, per AWS's sample: "`operatingMode: Suspended` terminates the pod and its guest, so you stop paying for the compute, while the controller keeps the `Sandbox` and its EBS volume"; "The resumed pod is a fresh sandbox, not the old one woken up"; "disk state survived even though process memory did not" (FH) — [sample-eks-nitro-sandbox pause-resume](https://github.com/aws-samples/sample-eks-nitro-sandbox/tree/main/examples/agent-sandbox/pause-resume)
- EKS isolated pods storage: EBS PVCs through the EBS CSI driver are supported as raw block devices (use `ReadWriteOncePod`); EFS supported; "Expanding an EBS volume while a pod is running is not supported"; in-place CPU/memory resize not supported; Nitro Sandboxes have no "snapshot and restore, and live migration" (FH) — [EKS sandbox storage](https://docs.aws.amazon.com/eks/latest/userguide/sandboxing-storage.html), [EKS sandbox considerations](https://docs.aws.amazon.com/eks/latest/userguide/sandboxing-limitations.html)
- EKS on Fargate: "You can't mount Amazon EBS volumes to Fargate Pods"; no dynamic PV provisioning (static EFS only); ephemeral storage 20 GiB default, up to 175 GiB (FH) — [EKS Fargate](https://docs.aws.amazon.com/eks/latest/userguide/fargate.html), [Fargate pod configuration](https://docs.aws.amazon.com/eks/latest/userguide/fargate-pod-configuration.html)
- The EKS guide lists a CSI snapshot controller add-on for volume snapshots (FH, index entry only) — [EKS user guide index](https://docs.aws.amazon.com/eks/latest/userguide/llms.txt)

### Inferences
- Mapping of Tacet's worker lifecycle:

  | Tacet operation | ECS | Kubernetes (bare) | Kubernetes + agent-sandbox |
  |---|---|---|---|
  | start worker | `RunTask` with overrides, tags, `startedBy`, `clientToken` | create `Pod` (labels/annotations, env) | create `Sandbox` or `SandboxClaim` |
  | find workers after gateway restart | `ListTasks` filtered by `startedBy` (tags come back from `DescribeTasks`) | list pods by label | list Sandboxes by label |
  | stop | `StopTask` | delete Pod | delete Sandbox / set `shutdownTime` |
  | status / exit code | `DescribeTasks` + EventBridge task-state events | pod status + watch | Sandbox conditions + watch |
  | per-worker disk that survives stop | new EBS volume from a snapshot Tacet takes itself (not on isolated tasks), or EFS directory | PVC (EBS CSI); survives pod deletion | `volumeClaimTemplates`; kept across `Suspended` |
  | pause/resume (process dies, disk kept) | build it: stop task, snapshot, later RunTask from snapshot | delete pod, keep PVC, recreate | `operatingMode: Suspended` / `Running` |
  | warm pool | build it (idle tasks) | build it | `SandboxWarmPool` |

- A Kubernetes `Job` adds nothing for an interactive, resumable worker (its value is retries and completion counting); a bare Pod with `restartPolicy: Never`, or a Sandbox, is the right unit. A StatefulSet of one replica per worker would also give a stable PVC but is clumsier than the Sandbox CRD.
- Neither platform gives memory-preserving pause on AWS; both rely on the agent CLI's own session resume plus persisted disk. Kubernetes makes the "disk kept, compute released" state a first-class object; on ECS it is two or three API calls plus bookkeeping in Tacet's own database.
- ECS per-worker variation must go through `overrides` (8,192-character budget) rather than a task definition per worker, because task-definition writes are throttled to 1 per second sustained. The RunTask page lists only `command` and `environment` (plus task cpu/memory/roles) as overridable; I did not open the `ContainerOverride` page today, but to my knowledge the image cannot be overridden per `RunTask` (UNVERIFIED), so one task-definition family per worker image is the natural shape.
- Depending on agent-sandbox means depending on a v1beta1 API from a project that reached 1.0 three months ago and ships patch releases roughly weekly; using it through plain Kubernetes API calls from `@kubernetes/client-node` (create/patch a custom resource) avoids its still-in-progress TypeScript SDK.

### Gaps
- Not verified today: EBS CSI snapshot/resize behaviour for ordinary (non-sandbox) EKS pods, and whether an EBS PVC pins a suspended worker to one Availability Zone on resume (standard EBS behaviour suggests yes) (UNVERIFIED).
- Who runs agent-sandbox in production on EKS is not documented; named adopters in the sibling notes are GKE users.
- Whether ECS Managed Instances (non-isolated) supports per-task EBS exactly as Fargate does was taken from the sibling notes, not re-read.

## 3. Start-up latency and warm capacity

### Takeaway
Published numbers favour EKS on EC2 with a warm pool: AWS reports Auto Mode nodes ready "in under 25 seconds", an isolated pod on a warm node with a cached image ready in 3.2–3.7 seconds (0.8–0.9 s for an ordinary pod), and warm-pool claims in about 1–2 seconds. ECS has no comparable published figures and no built-in warm pool; Fargate (under ECS or EKS) pulls the whole image for every start.

### Cited Findings
- EKS Auto Mode: "mean Node Ready latency dropped by 39 percent (13 seconds)"; "You should see nodes ready in under 25 seconds on most instance types"; "Karpenter… delivers 43 percent faster scale-out" (FH) — [AWS Containers Blog: Faster nodes, smarter scaling (Auto Mode)](https://aws.amazon.com/blogs/containers/faster-nodes-smarter-scaling-whats-new-inside-amazon-elastic-kubernetes-service-amazon-eks-auto-mode/) (search listing dates it 2026-06-23)
- EKS isolated pods: "On a node that is already up, with the image already pulled, a sandboxed pod took 3.2 to 3.7 seconds from create to Ready, against 0.8 to 0.9 seconds for an ordinary pod"; warm pool: "a pool of pre-booted sandboxes and a claim that adopts one in under 1 second" (FH) — [sample-eks-nitro-sandbox warm-pool](https://github.com/aws-samples/sample-eks-nitro-sandbox/tree/main/examples/getting-started/warm-pool), [sample README](https://github.com/aws-samples/sample-eks-nitro-sandbox). AWS blog: warm pools "keep pre-booted VMs ready to claim in about two seconds" (FH) — [AWS Containers Blog, 9 Nov 2026](https://aws.amazon.com/blogs/containers/aws-nitro-sandboxes-hardware-enforced-workload-isolation-on-amazon-eks/)
- AWS's developer-terminal sample: a developer "gets a live terminal running that agent a second or two later", each session "claimed from a warm pool for that CLI"; "the warm pools keep one pod per CLI running by default" (FH) — [sample-eks-nitro-sandbox coding-agents-for-developers](https://github.com/aws-samples/sample-eks-nitro-sandbox/tree/main/examples/ai-agents/coding-agents-for-developers)
- agent-sandbox roadmap states the current claim latency target path as "200ms ➔ 100ms ➔ 50ms" (planned) (FH) — [roadmap.md](https://github.com/kubernetes-sigs/agent-sandbox/blob/main/roadmap.md)
- EKS Auto Mode static-capacity node pools "maintain a fixed number of nodes regardless of pod demand" (set `replicas` on the NodePool) (FH) — [EKS Auto Mode static capacity](https://docs.aws.amazon.com/eks/latest/userguide/auto-static-capacity.html). Managed node groups can use EC2 Auto Scaling warm pools (FH, index entry) — [EKS user guide index](https://docs.aws.amazon.com/eks/latest/userguide/llms.txt)
- EKS on Fargate limits: one pod per Fargate node; no DaemonSets; no privileged containers; no `HostPort`/`HostNetwork`; no GPUs; private subnets only; no EBS; "Amazon EKS doesn't support Fargate Spot"; requests must equal limits; "Fargate adds 256 MB to each Pod's memory reservation" and rounds up to the next Fargate size (maximum 16 vCPU / 120 GB) (FH) — [EKS Fargate](https://docs.aws.amazon.com/eks/latest/userguide/fargate.html), [Fargate pod configuration](https://docs.aws.amazon.com/eks/latest/userguide/fargate-pod-configuration.html). The EKS guide carries a "Migrate from Fargate" to Auto Mode page (FH, index entry).
- ECS Managed Instances: "placing multiple smaller tasks on larger instances, helping to reduce costs and improve task launch times" (no number) (FH) — [ECS Managed Instances](https://docs.aws.amazon.com/AmazonECS/latest/developerguide/ManagedInstances.html)
- A third-party estimate puts Karpenter node provisioning at 45–90 seconds end to end (EX, vendor blog) — [cast.ai](https://cast.ai/blog/eks-auto-mode/)

### Inferences
- Cold path on EC2-backed capacity (ECS Managed Instances or EKS Auto Mode) is the same physics: launch an instance (tens of seconds), pull a multi-GB image (tens of seconds to minutes), start. The difference is that Kubernetes has ready-made levers — static node pools, `SandboxWarmPool`, image pre-pull via a DaemonSet on self-managed nodes — while on ECS Tacet would keep idle tasks running itself or accept the cold start.
- For Tacet a warm pool has a catch on both platforms: a pre-booted worker has no repository checkout and no per-worker volume (agent-sandbox notes that a claim with its own volume claim "forces a cold start"), so the saving is the image pull and boot, not the `git clone`.
- EKS on Fargate is the weakest option for this workload: Fargate's per-start image pull and lack of privileged mode, plus an EKS control-plane fee, no EBS, no Spot, and a 256 MB tax per pod. It should not be offered as a Tacet mode.

### Gaps
- No AWS-published start-time figure for ECS Managed Instances tasks, ECS isolated tasks, or Fargate with a multi-GB image in 2026; Tacet must measure.
- EKS Auto Mode cold start including image pull for a several-GB image was not found.
- Whether ECS Managed Instances can hold a minimum number of warm instances was not confirmed.

## 4. Isolation: ECS isolated tasks versus EKS isolated pods versus Fargate

### Takeaway
All three give a per-worker microVM. Fargate is the easiest (nothing to configure, AWS-operated hosts) but cannot run Docker; EKS isolated pods are the most capable (privileged-inside-the-VM, per-pod EBS, CPU oversubscription, optional no-network mode, one-line opt-in on Auto Mode); ECS isolated tasks are the same technology with a simpler control plane but tighter limits (Managed Instances only, fixed 20 GiB disk, no per-task EBS).

### Cited Findings
- **ECS isolated tasks**: "supported only for Amazon ECS Managed Instances; they are not available with the Amazon EC2 or Fargate launch types"; the capacity provider's `InstanceLaunchTemplate` must set `nitroEnclavesEnabled: true` and include an instance type that supports Nitro Sandbox; tasks must use `awsvpc`; enable with `trustedExecutionConfiguration.isolationMode: ISOLATED_SANDBOX` in the task definition (FH) — [ECS ICT getting started](https://docs.aws.amazon.com/AmazonECS/latest/developerguide/ict-getting-started.html)
- **EKS isolated pods**: Kubernetes 1.36 or later ("supported on the two latest versions", so 1.36 and 1.37 today); all commercial Regions; EKS Auto Mode "includes Nitro Sandbox support with no additional setup" — set `runtimeClassName: isolated-sandbox`; outside Auto Mode, "build a custom AMI that includes the Nitro Sandbox runtime", use a supported instance type and enable Nitro Enclaves in the launch template (FH) — [EKS sandboxing](https://docs.aws.amazon.com/eks/latest/userguide/sandboxing.html), [isolated pod setup](https://docs.aws.amazon.com/eks/latest/userguide/sandboxing-isolated-setup.html), [EKS version lifecycle](https://docs.aws.amazon.com/eks/latest/userguide/kubernetes-versions.html)
- EKS isolated-pod limits: privileged containers "Supported. The privileges apply inside the Nitro Sandbox only"; user namespaces, `hostNetwork` not supported; GPU passthrough not supported; density caps — total sandbox vCPUs ≤ 5× node vCPUs and sandboxes ≤ 5× node vCPUs; on SMT (Intel/AMD) instances compute is bounded by physical cores, Graviton unaffected; per-pod defaults of 4,096 outbound connections and 100 DNS queries/second; usable memory 1–2% below the request; Auto Mode will not provision sandbox nodes for FIPS AMIs, GPU variants or multi-NUMA types; `r5a`, `r5ad`, `m5ad` temporarily excluded (FH) — [EKS sandbox considerations](https://docs.aws.amazon.com/eks/latest/userguide/sandboxing-limitations.html)
- Docker-in-pod on EKS isolated pods is demonstrated: "a privileged Docker daemon builds and runs container images inside a sandbox… with an EBS layer cache across Job runs"; also GitHub Actions and GitLab runners doing privileged `docker build` per sandbox (FH) — [sample-eks-nitro-sandbox README](https://github.com/aws-samples/sample-eks-nitro-sandbox), [docker-builds blueprint](https://github.com/aws-samples/sample-eks-nitro-sandbox/tree/main/examples/ci-cd/docker-builds)
- EKS on Fargate: "Each Pod that runs on Fargate has its own compute boundary. They don't share the underlying kernel…"; "Privileged containers aren't supported on Fargate" (FH) — [EKS Fargate](https://docs.aws.amazon.com/eks/latest/userguide/fargate.html)
- EKS warns for ordinary pods: "Containers are not a security boundary… Pods assigned to the same node will share a kernel" (FH) — [EKS Pod Identity](https://docs.aws.amazon.com/eks/latest/userguide/pod-identities.html)

### Inferences
- "Easiest strong isolation" ranking: (1) ECS on Fargate — isolation is the default and there is no node; (2) EKS Auto Mode + `runtimeClassName: isolated-sandbox` — one field, but a cluster to own; (3) ECS Managed Instances + isolated tasks — capacity provider and launch-template flags, infrastructure role, instance-type selection; (4) EKS with self-managed nodes — custom AMI.
- "Strong isolation **and** Docker inside the worker" is only available on Nitro Sandboxes (ECS isolated tasks or EKS isolated pods). Of those two, EKS currently has the fuller feature set for Tacet (EBS workspace per pod, documented Docker blueprint, vCPU oversubscription up to 5×, warm pools). The ECS variant's fixed 20 GiB disk (image included) and lack of EBS are the practical blockers for large repositories.
- Graviton nodes avoid the SMT halving for sandboxes, which pushes both isolated options toward ARM64 worker images — the same architecture Fargate ARM pricing favours.

### Gaps
- Docker inside an **ECS** isolated task is not demonstrated in any page read (only "privileged capabilities apply inside the sandbox").
- No independent security assessment of Nitro Sandboxes (two weeks old).
- Whether ECS isolated tasks allow vCPU oversubscription like the EKS 5× rule was not found.

## 5. Cost: fixed floor and 20 workers × 2 vCPU / 4 GB × 8 h/day

### Takeaway
ECS has a $0 fixed floor; EKS costs **$73/month per cluster** before anything runs ($438/month if the cluster is left on a Kubernetes version in extended support). Managed EC2 capacity costs the same 12% surcharge on both sides (ECS Managed Instances fee = EKS Auto Mode fee, to the cent). For the 20-worker scenario the spread is modest — roughly **$280–$350/month on ECS versus $360–$440/month on EKS** at 22 working days and one-to-one CPU packing (about $190 versus $270 if CPU is oversubscribed on EC2-backed capacity) — and Fargate ARM is as cheap as bin-packed managed EC2 unless CPU is oversubscribed.

### Cited Findings (all FH from the Price List bulk API unless stated; us-east-1; effective 2026-11-01)
- EKS cluster fee: **$0.10 per cluster-hour** (`USE1-AmazonEKS-Hours:perCluster`); extended support adds **$0.50** (`…:extendedSupport`), i.e. "$0.60 per cluster per hour (Standard Kubernetes version support + $0.50 per cluster per hour)" — [EKS offer file](https://pricing.us-east-1.amazonaws.com/offers/v1.0/aws/AmazonEKS/current/us-east-1/index.json), [EKS pricing page](https://aws.amazon.com/eks/pricing/)
- EKS Provisioned Control Plane tiers (optional): XL $1.65, 2XL $3.40, 4XL $6.90, 8XL $13.90 per hour, on top of the cluster fee — [EKS offer file](https://pricing.us-east-1.amazonaws.com/offers/v1.0/aws/AmazonEKS/current/us-east-1/index.json)
- EKS Auto Mode management fee per instance-hour, "in addition to the Amazon EC2 instance price… billed per-second, with a one-minute minimum": m7g.large $0.00979; m7g.xlarge $0.01958; m7g.2xlarge $0.03917; c7g.2xlarge $0.0348; c7i.2xlarge $0.04284; m7i.2xlarge $0.04838; m8g.2xlarge $0.04308. "If you intend to use EKS Auto Mode for more than 150 nodes across your organization, please contact your account team" — [EKS offer file](https://pricing.us-east-1.amazonaws.com/offers/v1.0/aws/AmazonEKS/current/us-east-1/index.json), [EKS pricing page](https://aws.amazon.com/eks/pricing/)
- ECS Managed Instances management fee per instance-hour: m7g.xlarge $0.019584; m7g.2xlarge $0.039168; c7g.2xlarge $0.0348; c7i.2xlarge $0.04284; m7i.2xlarge $0.048384; m8g.2xlarge $0.04308 — [ECS offer file](https://pricing.us-east-1.amazonaws.com/offers/v1.0/aws/AmazonECS/current/us-east-1/index.json)
- EC2 On-Demand Linux per hour: t4g.medium $0.0336; m7g.large $0.0816; m7g.xlarge $0.1632; m7g.2xlarge $0.3264 (8 vCPU / 32 GiB); m7g.4xlarge $0.6528; c7g.2xlarge $0.2900 (8 vCPU / 16 GiB); c7i.2xlarge $0.3570; m7i.2xlarge $0.4032; m8g.2xlarge $0.35904 — [EC2 offer file (CSV)](https://pricing.us-east-1.amazonaws.com/offers/v1.0/aws/AmazonEC2/current/us-east-1/index.csv)
- Fargate (identical rates under ECS and EKS): x86 $0.04048 per vCPU-hour and $0.004445 per GB-hour; ARM $0.03238 per vCPU-hour and $0.00356 per GB-hour; ephemeral storage above 20 GB $0.000111 per GB-hour — [ECS offer file](https://pricing.us-east-1.amazonaws.com/offers/v1.0/aws/AmazonECS/current/us-east-1/index.json), [EKS offer file](https://pricing.us-east-1.amazonaws.com/offers/v1.0/aws/AmazonEKS/current/us-east-1/index.json)
- ECS control plane: the ECS-on-EC2 metering rows are priced $0.00; ECS Anywhere external instances $0.01025 per instance-hour — [ECS offer file](https://pricing.us-east-1.amazonaws.com/offers/v1.0/aws/AmazonECS/current/us-east-1/index.json)
- Shared VPC items: NAT gateway $0.045 per hour plus $0.045 per GB; gp3 EBS $0.08 per GB-month; EBS snapshots $0.05 per GB-month; public IPv4 address $0.005 per hour; interface VPC endpoint $0.01 per hour — [EC2 offer file](https://pricing.us-east-1.amazonaws.com/offers/v1.0/aws/AmazonEC2/current/us-east-1/index.csv), [VPC offer file](https://pricing.us-east-1.amazonaws.com/offers/v1.0/aws/AmazonVPC/current/us-east-1/index.csv)
- Nitro Sandboxes add no fee on either service (sibling notes).

### Inferences (my arithmetic from the rates above)
Checks: 12% × $0.3264 = $0.039168 (matches both the ECS MI and EKS Auto Mode rows); 12% × $0.2900 = $0.0348 (matches). So both management fees are 12% of the On-Demand price for these families.

**Fixed monthly floor with zero workers (730 h/month)**

| Deployment | Fixed cost | Working |
|---|---|---|
| ECS cluster (Fargate or Managed Instances, no tasks) | **$0** | no control-plane charge; no instances when idle (assumes the Managed Instances capacity provider scales to zero) |
| EKS cluster, standard support | **$73.00** | $0.10 × 730 |
| EKS cluster left in extended support | **$438.00** | $0.60 × 730 |
| + one always-on small node if an in-cluster controller is needed (agent-sandbox controller, router) | about **$66.71** | (m7g.large $0.0816 + Auto Mode fee $0.00979) × 730 |
| + NAT gateway, if workers sit in private subnets (either platform) | **$32.85** + $0.045/GB | $0.045 × 730 |

So an idle EKS + agent-sandbox install is about $140/month before NAT, against $0 for idle ECS. (The Tacet gateway itself, a database and logs are extra on both and not counted.)

**20 workers × 2 vCPU / 4 GB × 8 h/day** = 160 worker-hours/day = 3,520 worker-hours per 22-day month (4,800 per 30-day month)

| Option | Per worker-hour | Compute, 22 d (30 d) | + fixed EKS fee | Working |
|---|---|---|---|---|
| ECS on Fargate, ARM | $0.0790 | **$278.08** ($379.20) | — | 2×0.03238 + 4×0.00356 |
| ECS on Fargate, x86 | $0.0987 | **$347.56** ($473.95) | — | 2×0.04048 + 4×0.004445 |
| EKS on Fargate, x86 | $0.1032 | $363.21 ($495.29) | **$436.21** ($568.29) | pod is billed as 2 vCPU / 5 GB because of the 256 MB add-on: 0.08096 + 5×0.004445 |
| ECS Managed Instances, m7g.2xlarge, 4 workers per instance (no CPU oversubscription) | $0.0914 | **$321.70** ($438.68) | — | 5 instances × 8 h × 22 d = 880 instance-h × ($0.3264 + $0.039168) |
| EKS Auto Mode, same packing | $0.0914 | $321.70 ($438.68) | **$394.70** ($511.68) | same instance-hours + $73 |
| ECS MI or EKS Auto Mode, m7g.2xlarge, 7 workers per instance (CPU oversubscribed 1.75×, 28 of 32 GiB) | $0.0522 | **$193.02** ($263.21) | EKS: **$266.02** ($336.21) | 3 instances × 8 h × 22 d = 528 instance-h × $0.365568 |
| Self-managed EC2 nodes (no 12% fee), m7g.2xlarge, 4 per instance | $0.0816 | $287.23 ($391.68) | EKS: $360.23 | 880 × $0.3264; you patch the AMI and run the agent/Karpenter yourself |

Other per-worker items, identical on both platforms: a 30 GB gp3 workspace volume kept all month costs 30 × $0.08 = $2.40 per worker ($48 for 20); a public IPv4 per Fargate task costs $0.005 per hour (20 workers × 8 h × 22 d = $17.60), which is cheaper than one NAT gateway ($32.85 + data) at this scale.

- Fargate ARM ($0.0790) is cheaper than managed EC2 at one-to-one packing ($0.0914 on m7g, $0.0812 on c7g.2xlarge if four 4 GB workers fit in 16 GiB, which they do not once system memory is reserved). EC2-backed capacity only wins through CPU oversubscription, Savings Plans/Spot, or near-continuous use. This corrects the sibling notes' "bin-packed EC2 is cheapest" line, which omitted the 12% management fee and memory headroom.
- Kubernetes makes oversubscription natural (requests below limits; isolated pods explicitly allow up to 5× vCPU), which suits agents that wait on a model most of the time. Whether ECS Managed Instances allows the same for tasks was not confirmed.
- The EKS-specific premium at this scale is the $73 cluster fee plus any always-on controller node: roughly +$73 to +$140/month, or 20–45% on a ~$320 compute bill. It shrinks to noise at hundreds of workers and dominates for a single developer running a few workers.
- A neglected EKS cluster silently becomes a $438/month line when its Kubernetes version leaves standard support (14 months after EKS release) — a real risk for self-hosters without a platform team.

### Gaps
- Fargate Spot rates are not in the bulk price list (dynamic) and were not read.
- Whether EKS Auto Mode can run a cluster with literally zero nodes while an agent-sandbox controller Deployment exists is not possible by definition; whether the Tacet gateway could instead drive bare Pods with no in-cluster controller (zero nodes when idle) is a design choice, not a documented figure.
- EKS on Fargate ARM64 support was not checked; the EKS-on-Fargate row uses x86.
- Data transfer, CloudWatch Logs and ECR storage are excluded.

## 6. Operating burden for a self-hosting user, and what AWS says about choosing

### Takeaway
ECS needs a VPC, a cluster (free, versionless), a task definition and two or three IAM roles; nothing ever has to be upgraded. EKS — even with Auto Mode — adds a paid control plane with a Kubernetes version that expires (14 months standard support, then +$0.50/h, then a forced upgrade), cluster and node IAM roles, access entries/RBAC, a network-policy switch, and (for agent-sandbox) a CRD/controller install. AWS's own decision guide (updated 11 November 2026) says to choose ECS "when you prefer not to manage a Kubernetes control plane" and EKS for "the Kubernetes API and ecosystem, portability across clouds".

### Cited Findings
- EKS version lifecycle: "The community releases new Kubernetes minor versions… on average once every four months"; "A minor version is under standard support in Amazon EKS for the first 14 months… extended support for the next 12 months… at an additional cost per cluster hour. If you haven't updated your cluster before the extended support period ends, your cluster is auto-upgraded to the oldest currently supported extended version." "Extended support is enabled by default." Today: standard support 1.34–1.37, extended 1.31–1.33; 1.34 leaves standard support on 2 December 2026; 1.37 was released on EKS 1 October 2026 with standard support to 1 December 2027; in-place upgrades can be rolled back within 7 days (FH) — [EKS Kubernetes version lifecycle](https://docs.aws.amazon.com/eks/latest/userguide/kubernetes-versions.html)
- Nitro Sandboxes on EKS are "supported on the two latest versions" (FH) — same page. 
- EKS Auto Mode: includes "Pod IP address assignments, Pod network policies, local DNS services, GPU plug-ins, health checkers, and EBS CSI storage" as managed core components; "You do not have to install the EKS Pod Identity Agent"; uses "a Cluster IAM Role and a Node IAM Role", with IAM mapped to Kubernetes permissions "through EKS access entries"; nodes cannot be reached by SSH or SSM; "keeps your Kubernetes cluster, nodes, and related components up to date with the latest patches"; "enforces a 21-day maximum node lifetime" (FH) — [EKS Auto Mode](https://docs.aws.amazon.com/eks/latest/userguide/automode.html), [Auto Mode IAM](https://docs.aws.amazon.com/eks/latest/userguide/auto-learn-iam.html)
- Auto Mode consolidates and replaces nodes; a pod annotated `karpenter.sh/do-not-disrupt: "true"` "prevents the node from being consolidated, replaced, or terminated" while it runs; AWS advises it "only for workloads where mid-execution disruption causes data loss or significant rework — for example, long-running batch jobs or stateful processes without checkpointing" (FH) — [Auto Mode cost optimization](https://docs.aws.amazon.com/eks/latest/userguide/auto-cost-control.html)
- Auto Mode network policy is off until enabled: "EKS Auto Mode accepts network policies without enforcing them until the Network Policy Controller is enabled, once per cluster" (FH) — [sample-eks-nitro-sandbox coding-agent](https://github.com/aws-samples/sample-eks-nitro-sandbox/tree/main/examples/getting-started/coding-agent), [Auto Mode network policies](https://docs.aws.amazon.com/eks/latest/userguide/auto-net-pol.html)
- Install paths: an Auto Mode cluster is one command, `eksctl create cluster --name … --version 1.37 --enable-auto-mode` (pass `--version` "because `eksctl` uses an older default version"); agent-sandbox is one `kubectl apply -f …/sandbox-with-extensions.yaml` (a `helm/` directory also exists in the repo) (FH) — [isolated pod setup](https://docs.aws.amazon.com/eks/latest/userguide/sandboxing-isolated-setup.html), [agent-sandbox README](https://github.com/kubernetes-sigs/agent-sandbox)
- ECS Managed Instances prerequisites: "you create the required IAM roles" — an infrastructure role and an instance profile — "and enable Amazon ECS Managed Instances in your AWS account. Then you can create a capacity provider"; instances are drained after 14 days (FH) — [ECS Managed Instances](https://docs.aws.amazon.com/AmazonECS/latest/developerguide/ManagedInstances.html)
- AWS decision guide "Choosing an AWS container service" (Last updated November 11, 2026): "The primary decision is which orchestrator… essentially a choice of operational model: an AWS-native, serverless-oriented model centered on Amazon ECS, or a Kubernetes model centered on Amazon EKS. In practice, many customers use both"; "**Amazon ECS**, for an AWS-native orchestrator with lower operational overhead, when you prefer not to manage a Kubernetes control plane or your team values a simpler, serverless-oriented operational model"; "**Amazon EKS**, for the Kubernetes API and ecosystem, portability across clouds and on-premises environments through standard Kubernetes APIs, or an existing investment in Kubernetes skills and tooling"; "some organizations have the skills and resources to run and manage a Kubernetes implementation. They invest in strong SRE teams… These teams handle frequent cluster upgrades. For example, Kubernetes has about three minor releases a year and deprecates old versions"; "Cross-provider portability: Standard, open APIs, such as the Kubernetes API, can make it easier to move workloads across providers"; ECS Managed Instances and EKS Auto Mode "are not alternatives to each other: one is the Amazon ECS path, the other the Amazon EKS path" (FH) — [AWS decision guide](https://docs.aws.amazon.com/decision-guides/latest/containers-on-aws-how-to-choose/choosing-aws-container-service.html)

### Inferences
- Minimum bill of materials before the first worker runs:

  | | ECS on Fargate | ECS Managed Instances (+ isolated tasks) | EKS Auto Mode (+ isolated pods / agent-sandbox) |
  |---|---|---|---|
  | Network | VPC, subnets, security group (public subnets with a public IP per task work on ECS Fargate — UNVERIFIED today; EKS Fargate requires private subnets) | same | VPC, subnets, security groups; NAT or public nodes |
  | Control plane | cluster (free, no version) | cluster | cluster ($73/month, version to maintain) |
  | Capacity | none | capacity provider + launch template (`nitroEnclavesEnabled`), infrastructure role, instance profile | built-in node pools; optional custom NodePool |
  | IAM | task execution role, task role, gateway's `RunTask`/`PassRole` policy | + infrastructure role, instance profile | cluster role, node role, access entry for the gateway, Pod Identity association per worker role |
  | In-cluster installs | none | none | enable network-policy controller; optional agent-sandbox CRDs + controller; RBAC for the gateway's service identity |
  | Recurring chores | none (Fargate task retirement notices) | none (14-day instance drain) | Kubernetes minor upgrade at least every ~14 months; CRD/controller upgrades; API deprecations |
  | IaC | one CloudFormation/CDK/Terraform stack | one stack | CloudFormation/CDK/Terraform or eksctl for the cluster **plus** Kubernetes manifests/Helm applied after the cluster exists (two-phase) |

- For "a single developer or small team with no platform team", ECS on Fargate is the only option with no recurring maintenance and no idle cost. EKS Auto Mode removes node management but not version management; the forced-upgrade and extended-support fee are the two things a neglected self-hosted install will eventually trip over.
- EKS long-lived workers need explicit protection: without `karpenter.sh/do-not-disrupt` (or a PodDisruptionBudget) Auto Mode may consolidate a node and kill a worker mid-session; with it, the node is pinned until the worker ends (bounded by the 21-day node lifetime). ECS standalone tasks are never moved for consolidation on Fargate; ECS Managed Instances has the 14-day drain.
- A Kubernetes minor upgrade replaces nodes, so every running worker is restarted during an upgrade window; Tacet's stop-and-resume path has to be solid before EKS is offered to self-hosters.

### Gaps
- The "Choosing a modern application strategy" guide and Prescriptive Guidance pages comparing ECS and EKS were not opened (one guessed Prescriptive Guidance URL returned 404).
- Exact IAM policy lists and a line-count comparison of CDK/Terraform for each path were not produced.
- How EKS Auto Mode treats standalone bare Pods (no controller) during node expiry was not read.

## 7. Networking, identity and egress control per worker

### Takeaway
Both give each worker its own IAM role and its own security groups. The differentiator is **domain-level egress**: EKS Auto Mode has a built-in, per-pod FQDN allow-list (`ApplicationNetworkPolicy` with `domainNames`), demonstrated by AWS for a Claude Code agent; ECS has security groups only (IP/port), so a per-worker domain allow-list needs a forward proxy, Route 53 DNS Firewall or Network Firewall that Tacet's deployment would have to add.

### Cited Findings
- ECS: `RunTask` accepts per-call `networkConfiguration` (subnets, security groups) and `overrides.taskRoleArn` / `executionRoleArn` — "The Amazon Resource Name (ARN) of the role that containers in this task can assume" (FH) — [RunTask](https://docs.aws.amazon.com/AmazonECS/latest/APIReference/API_RunTask.html), [TaskOverride](https://docs.aws.amazon.com/AmazonECS/latest/APIReference/API_TaskOverride.html). (This closes the "unverified" role-override gap in the sibling notes.)
- EKS Pod Identity: "you associate an IAM role with a Kubernetes service account"; "Each EKS Pod Identity association maps a role to a service account in a namespace"; simpler than IRSA ("doesn't use OIDC identity providers"); "works unchanged with isolated and confidential pods that run in Nitro Sandboxes" (FH) — [EKS Pod Identity](https://docs.aws.amazon.com/eks/latest/userguide/pod-identities.html). EKS on Fargate cannot use IMDS and uses IRSA (FH) — [EKS Fargate](https://docs.aws.amazon.com/eks/latest/userguide/fargate.html)
- EKS security groups per pod: on Auto Mode (Kubernetes 1.36+) a `SecurityGroupPolicy` (`eks.amazonaws.com/v1`) selects pods by label or service account and gives each "its own branch network interface… carrying only the security groups you specify", implemented with Dynamic Resource Allocation; a different, incompatible `SecurityGroupPolicy` (`vpcresources.k8s.aws/v1beta1`) exists for non-Auto-Mode clusters (FH) — [Auto Mode security groups for Pods](https://docs.aws.amazon.com/eks/latest/userguide/auto-sgp.html)
- EKS network policies: standard `NetworkPolicy` plus admin (cluster-scoped) policies and **DNS-based policies** — "the network policy controller instructs the node agent to filter DNS requests based on the allow-listed domains… Domain names are allow-listed using the FQDN or a domain name that matches a pattern" (FH) — [Auto Mode network policies](https://docs.aws.amazon.com/eks/latest/userguide/auto-net-pol.html). VPC CNI network policies apply "to Amazon EC2 Linux nodes only. You can't apply the policies to Fargate or Windows nodes" (FH) — [EKS network policies](https://docs.aws.amazon.com/eks/latest/userguide/cni-network-policy.html)
- AWS's coding-agent blueprint: "An EKS Auto Mode ApplicationNetworkPolicy is a NetworkPolicy that also accepts hostnames (domainNames) in an egress rule" (`networking.k8s.aws/v1alpha1`); the policy allows DNS only to the cluster DNS address, the Pod Identity credential address 169.254.170.23:80, and HTTPS to `bedrock-runtime.<region>.amazonaws.com`, `github.com`, `api.github.com`; "Port 53 to any address would let the agent reach any DNS server on the internet, and so send data out over DNS" (FH) — [egress-policy.yaml](https://github.com/aws-samples/sample-eks-nitro-sandbox/blob/main/examples/getting-started/coding-agent/egress-policy.yaml)
- EKS isolated pods can alternatively boot with no network device at all (`sandbox.amazonaws.com/network-isolated: "true"`) (FH) — [EKS sandboxing](https://docs.aws.amazon.com/eks/latest/userguide/sandboxing.html)
- agent-sandbox cannot yet attach network policy or identity per claim: both are "Planned" (FH) — [roadmap.md](https://github.com/kubernetes-sigs/agent-sandbox/blob/main/roadmap.md)

### Inferences
- Per-worker IAM role: on ECS it is one field in `RunTask`. On EKS it is indirect — a ServiceAccount per role plus a Pod Identity association (an EKS API call) before the pod starts; per-worker *distinct* roles mean creating ServiceAccounts and associations dynamically. For Tacet, where workers mostly need a model endpoint and a git token rather than AWS APIs, a small fixed set of roles is enough on either platform.
- Per-worker egress allow-list by domain: EKS Auto Mode wins clearly (declarative, per pod label, no extra infrastructure). The API is `v1alpha1` and Auto-Mode-specific, so it is not portable to kind/GKE; a portable Kubernetes runner would need Cilium FQDN policies or a proxy there. On ECS the realistic design is a shared egress proxy (or DNS Firewall + Network Firewall) with security groups forcing workers through it — more moving parts, but identical for Fargate and Managed Instances.
- With the dial-out transport, the gateway's hostname is simply one more entry on the allow-list on both platforms.

### Gaps
- `ApplicationNetworkPolicy` enforcement point and bypass resistance (for example connecting to a raw IP learned elsewhere) were not analysed beyond the sample's comments.
- ECS-side per-task domain filtering options (Network Firewall, DNS Firewall) and their prices were not re-read here.

## 8. Portability and testing the cloud path without a cloud account

### Takeaway
A Kubernetes runner is testable end-to-end for free on kind in GitHub Actions (the agent-sandbox project itself ships a kind test script for a Claude Code sandbox), and the same code would serve GKE, AKS and on-prem clusters. ECS has no official local implementation; third-party emulators (Floci, MiniStack) now run `RunTask` against real Docker, which is enough to test a start/stop/describe adapter but not Fargate or Nitro semantics. Kubernetes gives the better "no cloud account" story; what kind cannot reproduce are exactly the EKS-specific parts (Auto Mode, `isolated-sandbox`, Pod Identity, `ApplicationNetworkPolicy`, EBS).

### Cited Findings
- helm/kind-action: "A GitHub Action for Kubernetes IN Docker"; "Cluster creation requires Docker"; hosted macOS and Windows runners cannot create a cluster (Linux runners only) (FH) — [helm/kind-action README](https://github.com/helm/kind-action)
- agent-sandbox ships `run-test-kind.sh` for its Claude Code example ("Build + kind load + apply + wait, one command") and `EXTENSIONS=true make deploy-kind`; the project states "Each release is built against the latest Kubernetes libraries and tested with the newest Kubernetes release. Intermediate versions are expected to work but are not regularly tested" (FH) — [examples/claude-code-sandbox](https://github.com/kubernetes-sigs/agent-sandbox/tree/main/examples/claude-code-sandbox), [agent-sandbox README](https://github.com/kubernetes-sigs/agent-sandbox)
- The EKS pieces are AWS-only API groups or features: `isolated-sandbox` RuntimeClass pre-installed by Auto Mode; `ApplicationNetworkPolicy` in `networking.k8s.aws/v1alpha1`; `SecurityGroupPolicy` in `eks.amazonaws.com/v1`; `ebs.csi.eks.amazonaws.com` provisioner (FH) — [isolated pod setup](https://docs.aws.amazon.com/eks/latest/userguide/sandboxing-isolated-setup.html), [egress-policy.yaml](https://github.com/aws-samples/sample-eks-nitro-sandbox/blob/main/examples/getting-started/coding-agent/egress-policy.yaml), [sandbox storage](https://docs.aws.amazon.com/eks/latest/userguide/sandboxing-storage.html)
- agent-sandbox includes an `irsa-simulation-localstack` example and runtime examples for gVisor/Kata on GKE and AKS, i.e. the same CRD is exercised across clouds (FH, directory listing) — [agent-sandbox examples](https://github.com/kubernetes-sigs/agent-sandbox/tree/main/examples)
- **Floci** (MIT): local AWS emulator; "Lambda, RDS, Neptune, ElastiCache, MSK, ECS, EC2, EKS, OpenSearch, CodeBuild… use real Docker-backed execution instead of shallow mocks"; security groups on ECS `awsvpc` tasks are stored but "do not filter traffic" unless an enforcement flag is set (FH) — [floci-io/floci README](https://github.com/floci-io/floci)
- **MiniStack** (MIT): "ECS runs real Docker containers"; supported ECS actions include `RegisterTaskDefinition`, `RunTask`, `StopTask`, `DescribeTasks`, `ListTasks`, `ExecuteCommand`, `TagResource`, capacity-provider calls; "RunTask" injects task-metadata and container-credential endpoints; it also emulates the EKS management API (`CreateCluster`, node groups, add-ons) (FH) — [ministackorg/ministack README](https://github.com/ministackorg/ministack)
- ECS Anywhere registers your own Linux servers (Amazon Linux 2023, Ubuntu 20/22/24, RHEL 9) to a real ECS control plane in AWS; $0.01025 per instance-hour (FH) — [ECS Anywhere](https://docs.aws.amazon.com/AmazonECS/latest/developerguide/ecs-anywhere.html), [ECS offer file](https://pricing.us-east-1.amazonaws.com/offers/v1.0/aws/AmazonECS/current/us-east-1/index.json)
- AWS's decision guide lists EKS Anywhere and EKS Hybrid Nodes as the Kubernetes routes to on-premises, and ECS Anywhere as the ECS route (FH) — [AWS decision guide](https://docs.aws.amazon.com/decision-guides/latest/containers-on-aws-how-to-choose/choosing-aws-container-service.html)

### Inferences
- Realism of kind in CI for Tacet: high for the runner's own logic (create/watch/delete Pod or Sandbox, labels, env, PVC via kind's default local-path storage class, worker dialling the gateway, attach/exec through the real API server). Not covered: node provisioning latency, EBS semantics (AZ pinning, attach limits), Nitro isolation, Pod Identity, FQDN policies, Auto Mode disruption. Those need a scheduled test against a real EKS cluster, exactly as the ECS path needs a real account for Fargate behaviour.
- ECS-in-CI with MiniStack or Floci would exercise the AWS SDK calls (`RunTask` overrides, tags, `DescribeTasks`, `StopTask`) against real containers, which is most of a start/stop/describe adapter. Both are young third-party emulators with no AWS backing; fidelity for task state transitions, EventBridge events, EBS `volumeConfigurations` or Managed Instances capacity providers is unknown. ECS Anywhere is not a local test tool (it needs an AWS account and a control plane).
- A Kubernetes runner is also Tacet's only route to non-AWS clouds and on-prem without writing a new adapter per provider. That is a larger strategic benefit than the CI story, and it is independent of whether AWS users are steered to ECS.

### Gaps
- Neither emulator was run; their ECS fidelity claims are from their READMEs.
- k3d, minikube and Docker Desktop were not examined separately (kind taken as representative).

## 9. What comparable projects chose

### Takeaway
The open-source and vendor ecosystem for agent sandboxes is consolidating on Kubernetes (agent-sandbox CRD, OpenHands Enterprise, Coder, NVIDIA OpenShell, AWS's own EKS blueprints, GKE Agent Sandbox). ECS/Fargate appears as one backend among several in AWS's multi-backend coding-agent sample and in evaluation harnesses, not as anyone's flagship. The one prominent "left Kubernetes" account (Gitpod/Ona, 2024) was about exactly this workload class — stateful, spiky, root-needing developer environments.

### Cited Findings
- AWS `sample-eks-nitro-sandbox` blueprints on EKS: "Claude Code in a sandbox that reads a GitHub issue, fixes it and opens a pull request"; "a web app where a developer picks a coding agent and gets a browser terminal, each session in its own sandbox claimed from a warm pool, with a per-session S3 Files workspace"; Claude Managed Agents and OpenAI Agents API self-hosted sandboxes; Coder workspaces "where every developer workspace is its own sandbox with Claude Code on Amazon Bedrock through EKS Pod Identity and a home volume that survives stop and start"; NVIDIA OpenShell on EKS; a Temporal workflow that creates, suspends, resumes and deletes a sandbox (FH) — [aws-samples/sample-eks-nitro-sandbox](https://github.com/aws-samples/sample-eks-nitro-sandbox). No equivalent ECS-isolated-task blueprint repository was found.
- AWS ABCA sample lists EKS among eight compute options with cost model "EKS control + EC2" and the note "Max flexibility", but implements AgentCore, ECS and Lambda MicroVMs backends, not EKS (FH; sibling notes) — [ABCA COMPUTE.md](https://github.com/aws-samples/sample-autonomous-cloud-coding-agents/blob/main/docs/design/COMPUTE.md)
- `aws-samples/remote-swe-agents` uses neither: "The Worker Manager provisions a Worker Unit consisting of an EC2 instance and EBS volume… dedicated EC2 instances per worker ensures resource isolation" (FH) — [remote-swe-agents README](https://github.com/aws-samples/remote-swe-agents)
- agent-sandbox example directories include `claude-code-sandbox`, `aider-sandbox`, `agentclientprotocol`, `managed-agents`, `deepagents`, `langchain`, `hermes-agent`, `nemoclaw-sandbox`, `docker-sbx`, `firecracker-sandbox`, `kata-aks`, `kata-gke-sandbox`, `nitro-eks-sandbox`, `ci-runner-sandbox` (FH) — [agent-sandbox examples](https://github.com/kubernetes-sigs/agent-sandbox/tree/main/examples). OpenHands' current SDK has an `agent_sandbox` workspace implementation (sibling notes).
- OpenHands Enterprise installs with a Helm chart on Kubernetes; "each conversation runs in its own sandbox pod" in a separate `openhands-runtimes` namespace, default 3072Mi memory and 10Gi ephemeral storage per sandbox, with an ingress per sandbox (EX) — [docs.openhands.dev resource limits](https://docs.openhands.dev/enterprise/k8s-install/resource-limits)
- NVIDIA NeMo documents an "ECS Fargate" sandbox backend for agent evaluation (EX) — [docs.nvidia.com NeMo Gym](https://docs.nvidia.com/nemo/gym/infrastructure/sandbox/ecs-fargate); SWE-ReX has a Fargate deployment (sibling notes).
- Gitpod (now Ona), "We're leaving Kubernetes" (31 October 2024), after six years and 1.5 million users: development environments "are exceptionally stateful, have unpredictable resource usage, and require far-reaching permissions"; spiky CPU and root access clashed with Kubernetes; the replacement was a home-grown runner architecture (Gitpod Flex); the post still calls Kubernetes a fine choice for application workloads (EX) — [ona.com: We are leaving Kubernetes](https://ona.com/stories/we-are-leaving-kubernetes), [InfoQ summary](https://www.infoq.com/news/2024/12/gitpod-kubernetes-flex)
- Daytona's open-source repository was frozen in June 2026 and Coder provisions workspaces through Terraform onto "EC2 VMs, Kubernetes Pods, Docker Containers" (sibling notes).

### Inferences
- Momentum and reusable examples are on the Kubernetes side: a Tacet Kubernetes runner could borrow the Sandbox CRD, warm pools, AWS's network-policy and Pod Identity patterns, and be listed alongside those integrations. An ECS runner has no ecosystem to lean on beyond AWS's ABCA sample, but needs none — it is three API calls.
- Gitpod's complaints (statefulness, spiky CPU, root, node-level noisy neighbours) are the problems Nitro Sandbox isolated pods (privileged inside a VM, hardware-enforced slices) and agent-sandbox (stateful singleton with a PVC) were built to address two years later; the account is a caution about operating Kubernetes for this workload at scale, not evidence that the 2026 stack fails.
- Projects that expect to be self-hosted by enterprises (OpenHands Enterprise, Coder) ship Helm charts because their customers already run Kubernetes. Tacet's "single developer or small team" self-hoster is a different audience, for whom a CloudFormation/CDK ECS stack is the lower barrier.

### Gaps
- No first-hand account was found of a team choosing ECS over EKS (or the reverse) specifically for coding-agent workers.
- I could not open docs.openhands.dev, ona.com or InfoQ; those items are excerpts. The legacy OpenHands `runtime/impl/kubernetes` path returned 404 in the current repository.
- What Cursor, OpenAI Codex cloud, Claude Code on the web and Kiro cloud sessions run on is not public in anything read.

## 10. Decision table and the "both behind one interface" option

### Takeaway
ECS on Fargate wins for the default self-hosted install (zero idle cost, zero upkeep, isolation by default). EKS with isolated pods and agent-sandbox wins for a hosted multi-user service that needs Docker-in-worker, per-worker domain egress rules, warm starts and persistent volumes, and for any non-AWS or on-prem deployment. Building both behind one Tacet interface is realistic because, with a dial-out worker-host, everything except start/stop/describe is shared.

### Cited Findings
The table is a synthesis; each cell rests on findings cited in sections 1–9 or in the sibling notes.

| Criterion | ECS on Fargate | ECS Managed Instances + isolated tasks | EKS Auto Mode, standard pods | EKS Auto Mode, isolated pods (+ agent-sandbox) |
|---|---|---|---|---|
| Per-worker isolation | microVM, default | microVM (Nitro Sandbox), opt-in | shared kernel | microVM (Nitro Sandbox), one field |
| Docker inside worker | no | privileged inside sandbox (not demonstrated) | privileged = host risk | yes, AWS blueprint |
| Worker disk | 20–200 GiB ephemeral; EBS per task; EFS | fixed 20 GiB; **no EBS**; EFS | PVC on EBS; EFS | PVC on EBS (`ReadWriteOncePod`); EFS |
| Suspend / resume (disk kept) | build with snapshots | EFS only | PVC + recreate | `operatingMode: Suspended` |
| Warm start | none (image pull per task) | image cache on warm instance | warm nodes, pre-pull | `SandboxWarmPool`; ~1–2 s claim, 3.2–3.7 s on warm node |
| Platform stdio channel | ECS Exec only | ECS Exec only | attach / exec / port-forward | attach / exec (also with no network) |
| Per-worker IAM role | `overrides.taskRoleArn` | same | ServiceAccount + Pod Identity | same |
| Per-worker domain egress | proxy / DNS Firewall to add | same | `ApplicationNetworkPolicy` (FQDN) | same, or no network at all |
| Fixed monthly floor | $0 | $0 | $73 (+ ~$67 if a controller node) | $73 + ~$67 |
| 20 workers × 8 h × 22 d | $278 (ARM) / $348 (x86) | $322 at 4 per m7g.2xlarge | $395 same packing; $266 oversubscribed | same as left; Graviton advised |
| Upkeep | none | none; 14-day instance drain | Kubernetes upgrade ≥ every ~14 months; 21-day nodes | same; must stay on the two latest Kubernetes versions |
| Maturity (Nov 2026) | years | isolated tasks: 2 weeks | Auto Mode: ~2 years | isolated pods: 2 weeks; agent-sandbox 1.0: 3 months |
| Local / CI test | emulators (Floci, MiniStack) | none | kind | kind without isolation |
| Portability beyond AWS | none | none | any Kubernetes | any Kubernetes with a sandbox RuntimeClass (gVisor/Kata) |

- AWS's ABCA sample already implements the multi-backend shape with one image source and a `ComputeStrategy` interface (sibling notes) — [ABCA COMPUTE.md](https://github.com/aws-samples/sample-autonomous-cloud-coding-agents/blob/main/docs/design/COMPUTE.md)
- AWS's decision guide: "In practice, many customers use both to varying degrees" (FH) — [AWS decision guide](https://docs.aws.amazon.com/decision-guides/latest/containers-on-aws-how-to-choose/choosing-aws-container-service.html)

### Inferences
**When each wins**
- **ECS on Fargate** — self-hosted single developer or small team; intermittent use; no platform skills; projects whose tests do not need Docker; cost floor must be zero. Also the right first cloud backend to ship, because it is the smallest thing that works everywhere on AWS.
- **ECS Managed Instances + isolated tasks** — an ECS-only shop that needs Docker-in-worker or bin-packing and can live with 20 GiB per worker and EFS for persistence. Today it is the weakest of the four for Tacet (new, no EBS, no blueprint) and is worth revisiting after re:Invent (30 November 2026) rather than building for now.
- **EKS Auto Mode, standard pods** — only acceptable when all workers belong to one trust domain (a single team's own cluster) and the team already runs Kubernetes; otherwise the shared kernel is the wrong boundary for agent-written code.
- **EKS isolated pods + agent-sandbox** — the owner's hosted multi-user service at tens to hundreds of concurrent workers; users who need Docker in tests, per-worker domain allow-lists, fast warm starts and persistent workspaces; organisations that already run EKS; and (minus the Nitro parts) GKE, AKS and on-prem.

**Testing the owner's lean toward ECS**
- Supported by: $0 idle cost versus $73–$140/month; no version treadmill or forced upgrades; one IaC stack; per-task role and security groups in a single API call; Fargate ARM price parity with managed EC2; AWS's own guidance for teams that "prefer not to manage a Kubernetes control plane".
- Challenged by: Docker-in-worker with isolation is better served on EKS today; per-worker FQDN egress, suspend/resume with a retained volume and warm pools exist ready-made on EKS and must be hand-built on ECS; the ecosystem (AWS blueprints included) is publishing coding-agent patterns for EKS, not ECS; and only a Kubernetes runner extends Tacet beyond AWS and into free CI.
- Net: ECS is the right **default**; it is not sufficient as the **only** cloud backend if the hosted service must run Docker-dependent test suites or enforce domain-level egress per worker without extra infrastructure.

**Implementing both behind one interface — shared versus compute-specific**

| Layer | Shared | Compute-specific |
|---|---|---|
| Worker image (agent CLIs, toolchains, worker-host) | one multi-arch OCI image | registry location; ECS task-definition registration vs. pod template; optional SOCI index for Fargate |
| In-container worker-host (spawns CLI, owns stdio, reconnects, replays) | 100% | none, if configured only by environment variables |
| Gateway ⇄ worker protocol (dial-out WebSocket carrying ACP NDJSON, auth token, sequence numbers) | 100% | none; optional Kubernetes-only attach/exec for debugging |
| Lifecycle driver: start, stop, describe, list, watch | interface and state machine | ECS: `RunTask` / `StopTask` / `DescribeTasks` / `ListTasks` + EventBridge or polling. Kubernetes: create / delete / get / list / watch Pod or Sandbox |
| Per-worker config injection | env/secret names | ECS `overrides` (8,192 chars) + Secrets Manager refs; Kubernetes env + Secret/ConfigMap |
| Workspace persistence | "checkout on local disk; persist on stop" policy | ECS: EBS-from-snapshot or EFS, coded by Tacet. Kubernetes: PVC / `volumeClaimTemplates` |
| Suspend / resume | agent-CLI session resume logic | ECS: stop + snapshot + new task. Kubernetes: `operatingMode` patch or delete/recreate pod |
| Identity and egress | which secrets and hosts a worker needs | ECS: task role ARN, security groups, proxy. Kubernetes: ServiceAccount, Pod Identity, NetworkPolicy |
| Deployment artefacts | none | ECS: CloudFormation/CDK stack. Kubernetes: Helm chart or manifests (+ optional EKS stack) |
| Tests | protocol and worker-host tests against local child processes and plain Docker | ECS adapter against an emulator + periodic real-account run; Kubernetes adapter on kind in CI + periodic EKS run |

- Rough proportion: the lifecycle driver is a thin adapter on each side (a handful of SDK calls and a status mapping); the bulk of remote-worker code — worker-host, transport, reconnect/replay, session resume, credential brokering — is shared, and is the same code a local `docker run` backend would use. The real cost of the second backend is not code volume but the second **deployment and test matrix** (IaC, docs, CI against real clusters, support burden).
- A sensible order: (1) remote-worker protocol + worker-host, validated with a plain Docker runner; (2) ECS/Fargate runner as the default AWS path; (3) Kubernetes runner using bare Pods + PVCs through `@kubernetes/client-node`, tested on kind, with agent-sandbox and EKS isolated pods as opt-in pod-template settings rather than hard dependencies.

### Gaps
- No measurement backs the start-up, packing or cost cells for Tacet's actual image and repositories; all are from AWS-published numbers or arithmetic on list prices.
- re:Invent 2026 (starts 30 November) may change the ECS isolated-task limits (EBS, disk size) that currently tip the Docker-in-worker case toward EKS.
- The maturity row is a judgement from release dates, not from incident data.
