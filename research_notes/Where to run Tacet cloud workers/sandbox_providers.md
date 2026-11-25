# Non-AWS-native sandbox providers and self-hostable sandbox runtimes for Tacet cloud workers (state as of 2026-11-23)

**How to read these notes**

- Every price, limit and status below was accessed on **2026-11-23** unless another date is given.
- Evidence labels on each finding:
  - **[F]** read first-hand this session on the vendor's own page or in the project's own repository (fetched with curl / git clone).
  - **[S]** primary page fetched through a summarising fetch tool (I saw a model-written extract of the page, not the raw text).
  - **[X]** search-result excerpt only; the page itself could not be opened from this session. Treat as unverified.
- Network limits of this session: only github.com, raw.githubusercontent.com, e2b.dev, modal.com, www.daytona.io, developers.cloudflare.com, fly.io, docs.github.com, code.claude.com, plus (through the fetch tool) docker.com and cloud.google.com were reachable. **Blocked**: docs.e2b.dev, docs.fly.io, vercel.com, docs.runloop.ai, docs.docker.com, learn.microsoft.com, northflank.com, upstash.com, news.ycombinator.com, and every other vendor site. For E2B and Fly docs I read the source repositories instead (e2b-dev/E2B, e2b-dev/infra, superfly/docs, superfly/sprites-docs). Vercel, Runloop, Morph, Blaxel, Northflank, Freestyle, CodeSandbox, Koyeb, Depot, Namespace, Codespaces and Azure are therefore mostly [X] or README-only.
- AWS-native compute (ECS, Fargate, AgentCore, Lambda, EKS) is out of scope here and only mentioned where a provider self-hosts on AWS.

---

## 1. Isolation technology and stated suitability for untrusted / LLM-written code

### Takeaway
Almost every purpose-built agent sandbox in 2026 gives each session its own kernel (Firecracker or another KVM microVM); the notable exceptions are Modal's default runtime (gVisor) and Daytona's default sandbox class (a shared-kernel container), both of which now also offer a VM class. Anthropic's own guidance ranks plain containers as "setup dependent" and gVisor / VMs as "excellent (with correct setup)", and stresses that isolation does not protect what you place inside the sandbox.

### Cited Findings

**Hosted providers**
- **E2B**: one Firecracker microVM per sandbox, each in its own cgroup and network namespace, with a per-sandbox nftables egress firewall; README states the runtime is for "untrusted agent code" [F] — [e2b-dev/infra README](https://github.com/e2b-dev/infra)
- **Daytona**: three classes. *Container* (default): "runs as a Linux container and shares the kernel of the host"; code runs as root inside. *Linux VM / Windows*: "full virtual machine with its own kernel"; VM-only features are pause/resume, fork, hot snapshots, nested KVM (KVM must be enabled per organisation by support). *GPU*: container with exclusive GPU [F] — [Daytona isolation docs](https://www.daytona.io/docs/en/isolation.md), [Linux sandboxes](https://www.daytona.io/docs/en/linux-sandboxes.md)
- Daytona VM sandboxes "can currently only be created from existing VM snapshots"; declarative image builds are container-only [F] — [Daytona sandboxes docs](https://www.daytona.io/docs/en/sandboxes.md)
- **Modal Sandboxes**: two runtimes, selectable with `runtime="vm"` or `"gvisor"`. gVisor "provides strong isolation and is suitable for most workloads"; the VM runtime has its own Linux kernel and is required for Docker-in-sandbox, FUSE and nested cgroups; GPU sandboxes are gVisor-only [F] — [Modal sandbox guide](https://modal.com/docs/guide/sandbox)
- Modal's shared-responsibility table tells customers to "run untrusted code, such as LLM-generated or end-user-submitted code, using those primitives and with guardrails such as egress restrictions, resource limits, and timeouts. Keep Secrets and credentials out of untrusted workloads." [F] — [Modal security](https://modal.com/docs/guide/security)
- **Cloudflare Sandbox (Containers)**: "Each instance is a microVM with its own kernel and network, so no other workload shares it." Description line: "Execute untrusted or generated code in Linux virtual machines or isolated Workers." [F] — [Sandboxes on Cloudflare](https://developers.cloudflare.com/sandbox/)
- Cloudflare warns that inside a sandbox every process has root-equivalent capabilities, so "the sandbox is therefore the smallest unit of trust" (one sandbox per user or job) [F] — [Cloudflare sandbox security](https://developers.cloudflare.com/sandbox/concepts/security/)
- **Fly.io Sprites**: "persistent, hardware-isolated Linux VMs on Fly.io for AI agents, dev environments and untrusted code" [F] — [sprites-docs index.mdx](https://github.com/superfly/sprites-docs/blob/main/index.mdx)
- **Vercel Sandbox**: "run arbitrary code in isolated Linux microVMs… Internally, it is a Firecracker MicroVM" [F] — [vercel/sandbox README](https://github.com/vercel/sandbox)
- **Runloop**: "secure microVM sandboxes (devboxes)" [F] — [runloopai/api-client-ts README](https://github.com/runloopai/api-client-ts)
- **CodeSandbox SDK (Together AI)**: "uses the microVM infrastructure of CodeSandbox" [F] — [codesandbox-sdk README](https://github.com/codesandbox/codesandbox-sdk)
- **Docker Sandboxes (`sbx`) / Cloud Sandboxes**: agents run in a microVM "with its own kernel and Docker daemon"; the hypervisor is not named on the page [S] — [Docker blog, 2026-09-24](https://www.docker.com/blog/introducing-cloud-sandboxes/). On Linux the installer adds the user to the `kvm` group [F] — [docker/sbx-releases README](https://github.com/docker/sbx-releases)
- **GKE Agent Sandbox**: natively gVisor, default-deny network policy, pluggable for Kata Containers [S] — [Google Cloud blog, 2026-05-20](https://cloud.google.com/blog/products/containers-kubernetes/bringing-you-agent-sandbox-on-gke-and-agent-substrate)
- **Azure Container Apps dynamic sessions**: custom-container sessions start "in their own Hyper-V sandboxes" [X] — [learn.microsoft.com sessions-custom-container](https://learn.microsoft.com/azure/container-apps/sessions)
- **Freestyle**: "runs as a KVM Linux VM" [X] — [Upstash 15-provider comparison](https://upstash.com/blog/ai-agent-sandbox-providers-compared-2026)
- **Blaxel**: grouped with E2B as "hardware VMs with their own kernel" [X] — [Upstash comparison](https://upstash.com/blog/ai-agent-sandbox-providers-compared-2026)

**Self-hostable runtimes and building blocks**
- **Firecracker**: KVM-based microVMs for "secure, multi-tenant, minimal-overhead execution"; used by AWS Lambda and AWS Fargate [F] — [firecracker README](https://github.com/firecracker-microvm/firecracker)
- **Cloud Hypervisor**: Rust VMM on KVM and Microsoft Hypervisor (MSHV), virtio-only "modern cloud workloads" [F] — [cloud-hypervisor README](https://github.com/cloud-hypervisor/cloud-hypervisor)
- **Kata Containers**: "lightweight Virtual Machines (VMs) that feel and perform like containers", Apache-2.0 [F] — [kata-containers README](https://github.com/kata-containers/kata-containers)
- **gVisor**: "an application kernel" written in Go that runs in userspace, with OCI runtime `runsc` [F] — [gvisor README](https://github.com/google/gvisor)
- **kubernetes-sigs/agent-sandbox**: "a *sandbox orchestrator*. It delegates low-level container isolation to secure 'Sandbox Runtimes' (like gVisor or Kata Containers) by managing Pods configured to use these runtimes (via `RuntimeClass`)" [F] — [agent-sandbox README](https://github.com/kubernetes-sigs/agent-sandbox)
- **microsandbox**: "runs untrusted workloads inside fast, local microVMs"; hardware isolation; Linux, macOS and Windows; embeddable with "no setup server, no long-running daemon" [F] — [microsandbox README](https://github.com/zerocore-ai/microsandbox)
- **Arrakis**: self-hosted sandboxes on `cloud-hypervisor`, Linux + `/dev/kvm` only [F] — [arrakis README](https://github.com/abshkbh/arrakis)
- **BoxLite**: "hardware-isolated micro-VM that runs any OCI image", KVM / Hypervisor.framework, daemonless library [F] — [boxlite README](https://github.com/boxlite-ai/boxlite)
- **Gondolin** (Earendil): local Linux micro-VMs (`libkrun` where available, QEMU otherwise) with programmable network and filesystem control [F] — [gondolin README](https://github.com/earendil-works/gondolin)
- **Alibaba OpenSandbox**: Docker locally, Kubernetes in production; optional Firecracker "fast sandbox" runtime [F] — [OpenSandbox README](https://github.com/alibaba/OpenSandbox)
- **Anthropic `sandbox-runtime` (srt)**: OS-level sandbox "without requiring a container" using `sandbox-exec` on macOS and `bubblewrap` on Linux plus proxy-based network filtering; labelled "Beta Research Preview" [F] — [sandbox-runtime README](https://github.com/anthropic-experimental/sandbox-runtime)
- Anthropic lists srt's limits: same host kernel ("if you need kernel-level isolation, use gVisor or a separate VM"), no TLS inspection by default (domain-fronting risk), and credentials for allowed domains remain usable for exfiltration [F] — [Securely deploying AI agents](https://code.claude.com/docs/en/agent-sdk/secure-deployment)
- Anthropic's isolation table: Containers (Docker) = "Setup dependent" strength, low overhead; gVisor = "Excellent (with correct setup)", medium/high overhead; VMs (Firecracker, QEMU) = "Excellent (with correct setup)", high overhead [F] — [Securely deploying AI agents](https://code.claude.com/docs/en/agent-sdk/secure-deployment)
- gVisor overhead quoted by Anthropic: CPU-bound ~0%; simple syscalls ~2× slower; "File I/O intensive: up to 10-200× slower for heavy open/close patterns" [F] — [Securely deploying AI agents](https://code.claude.com/docs/en/agent-sdk/secure-deployment)
- **Coder**: self-hosted workspaces defined in Terraform as "EC2 VMs, Kubernetes Pods, Docker Containers, etc."; isolation is whatever the template provisions [F] — [coder README](https://github.com/coder/coder)

### Inferences
- A Fargate task is itself a Firecracker microVM (Firecracker README names Fargate), so on the isolation axis alone ECS-on-Fargate is in the same class as E2B, Vercel, Cloudflare and Sprites. The purpose-built providers differ on lifecycle (snapshot/pause), API and price, not on the isolation boundary.
- gVisor's file-I/O penalty matters for Tacet: git checkouts, `npm install` and test runs are open/close-heavy. Modal's default gVisor runtime and GKE Agent Sandbox are the two places where this applies; Modal's `runtime="vm"` avoids it.
- Daytona's default class is a shared-kernel container. For LLM-written code that is weaker than the microVM providers unless the VM class is used, and the VM class has restrictions (snapshot-only creation).

### Gaps
- The hypervisor used by Daytona VM sandboxes, Docker Sandboxes, Runloop, Blaxel, Koyeb, Morph, Northflank and Namespace was not confirmed first-hand (vendor docs blocked). Third-party posts say Northflank offers Kata / gVisor / Firecracker / Cloud Hypervisor, but I could not open them.
- A search excerpt reports an arXiv study finding Daytona's default runc runtime deploys with `Privileged: true`; I could not verify it — [search result citing towardsai](https://pub.towardsai.net/e2b-vs-daytona-vs-modal-vs-docker-how-ai-agent-sandboxes-actually-differ-bd1ea9bb3333) [X].

---

## 2. Cold start and resume; snapshot / pause / fork; maximum session duration; idle auto-stop and idle billing

### Takeaway
The providers split into three lifecycle families: (a) memory-preserving pause with zero compute billing while paused (E2B, Sprites warm state, Daytona VM class, Runloop suspend, Blaxel standby, Docker Cloud pause); (b) filesystem-only snapshot and restart (Cloudflare, Vercel, Modal filesystem snapshots, Daytona containers); (c) plain stop/start. Hard session ceilings of 24 hours are common (E2B Pro, Modal, Vercel, Docker Cloud), so "many hours with idle gaps" needs either pause/resume or snapshot/restore. Idle detection is network-activity based on several platforms, so a worker that is busy but silent can be stopped.

### Cited Findings

**E2B**
- Hobby: "sessions up to 1 hour", 10 concurrent sandboxes. Pro ($150/month): "sessions up to 24 hours", 100 concurrent, expandable to 1,100 (+$500/month for 600, +$1,000/month for 1,100). Enterprise: "multi-day and persistent sessions", from a $2,000/month commit with 500 concurrent [F] — [E2B pricing](https://e2b.dev/pricing)
- SDK source confirms: "Maximum time a sandbox can be kept alive is 24 hours … for Pro users and 1 hour … for Hobby users" [F] — [E2B js-sdk sandboxApi.ts](https://github.com/e2b-dev/E2B/blob/main/packages/js-sdk/src/sandbox/sandboxApi.ts)
- `pause()` is a non-beta method (`betaPause` is deprecated). Pause modes: default `'full'` (memory + disk) or `'filesystem'` (resume cold-boots, losing processes). `lifecycle.onTimeout: 'pause' | 'kill'` (API default currently `kill`); `autoResume` wakes a paused sandbox on inbound traffic, only with full snapshots [F] — [E2B js-sdk sandboxApi.ts](https://github.com/e2b-dev/E2B/blob/main/packages/js-sdk/src/sandbox/sandboxApi.ts), [sandbox/index.ts](https://github.com/e2b-dev/E2B/blob/main/packages/js-sdk/src/sandbox/index.ts)
- Runtime design: "A sandbox is a resumed snapshot"; pause "diffs memory and disk against the template and ships the diff to object storage"; "idle sandboxes auto-pause, and incoming traffic wakes them transparently"; fork "checkpoints a live sandbox in place and starts new sandboxes from that snapshot, up to a hundred per request" [F] — [e2b-dev/infra README](https://github.com/e2b-dev/infra)
- Billing: "We charge per second of a running sandbox" [F] — [E2B pricing](https://e2b.dev/pricing). Fly's comparison states "billing stops the moment a sandbox is paused, killed or times out" (vendor comparison, 2026-09-09) [F, third-party] — [Fly: AI sandbox pricing compared](https://fly.io/learn/ai-sandbox-pricing/)
- Cold start claims of ~150 ms / "sub-200 ms" versus "300–500 ms when launching a fresh microVM" conflict across third-party posts [X] — [search results incl. tech-insider](https://tech-insider.org/e2b-vs-modal-vs-daytona-2026/), [morphllm comparison](https://www.morphllm.com/comparisons/e2b-vs-daytona)

**Daytona**
- Container sandbox creation marketed as "<90ms" [F, vendor-self-reported] — [Daytona sandboxes docs](https://www.daytona.io/docs/en/sandboxes.md)
- Lifecycle automation: auto-stop interval (default **15 minutes** of inactivity; 0 disables), auto-pause (VM only), auto-archive (containers only), auto-delete, and a wall-clock TTL; "Update sandbox last activity" API resets the idle timer [F] — [Daytona sandboxes docs](https://www.daytona.io/docs/en/sandboxes.md)
- Containers: "Memory persists only while the sandbox is running… Pause is not supported." Linux VM: "pausing freezes the VM with memory intact, resuming continues all processes from the point they were frozen"; memory is cleared on every stop [F] — [Daytona Linux sandboxes](https://www.daytona.io/docs/en/linux-sandboxes.md)
- Billing by state: Started = vCPU + RAM + disk; Stopped = disk only; Paused (VM) = disk only, "the preserved memory state is not billed"; Archived (containers) = not billed [F] — [Daytona billing docs](https://www.daytona.io/docs/en/billing.md)
- Warm pools are a documented feature [F] — [Daytona docs index](https://www.daytona.io/docs/llms.txt)

**Modal**
- "Sandboxes have a default timeout of 5 minutes… you can pass a `timeout` of up to 24 hours"; beyond 24 h Modal recommends filesystem snapshots and restoring into a new sandbox [F] — [Modal sandbox guide](https://modal.com/docs/guide/sandbox)
- `idle_timeout`: a sandbox counts as active if it has an active `exec`, its stdin is being written to, or it has an open TCP connection over a tunnel [F] — [Modal sandbox guide](https://modal.com/docs/guide/sandbox)
- Snapshots: filesystem and directory snapshots (default TTL 30 days since SDK v1.5 / JS v0.8.0, can be made indefinite); memory snapshots are **alpha**, expire after 7 days and cannot be extended [F] — [Modal sandbox snapshots](https://modal.com/docs/guide/sandbox-snapshots)
- No pause primitive is documented; idle sandboxes are billed at `max(request, actual)`, with a default request of 0.125 cores and 128 MiB [F] — [Modal sandbox resources](https://modal.com/docs/guide/sandbox-resources)
- Third-party benchmark numbers for Modal creation conflict: "400 ms" versus 2,437 ms measured create time [X] — [superagent benchmark](https://www.superagent.sh/blog/ai-code-sandbox-benchmark-2026)

**Cloudflare Sandbox / Containers**
- After the owning Durable Object goes inactive, the instance keeps running for the `setInactivityTimeout()` value, "up to 6 hours" [F] — [Cloudflare sandbox lifetime](https://developers.cloudflare.com/sandbox/concepts/lifetime/)
- "Code that runs inside the instance does not count as activity. If no requests arrive, the instance stops when the inactivity timeout ends, even while a build, a test suite, or an agent task still runs inside it." Workaround: a Durable Object alarm more frequent than the timeout [F] — [Cloudflare sandbox lifetime](https://developers.cloudflare.com/sandbox/concepts/lifetime/)
- "Cloudflare does not guarantee that an instance runs for a set time"; a platform event such as a server restart can stop it [F] — [Cloudflare sandbox lifetime](https://developers.cloudflare.com/sandbox/concepts/lifetime/)
- Snapshots (public beta) save "the writable root filesystem… It does not save separately mounted filesystems, memory, or processes"; snapshots expire 30 days after creation or last restore; free during the beta [F] — [Cloudflare sandbox lifetime](https://developers.cloudflare.com/sandbox/concepts/lifetime/), [Containers pricing](https://developers.cloudflare.com/containers/pricing/)
- "An idle instance is still billed" for memory and disk while running; a stopped instance is not billed [F] — [Cloudflare sandbox lifetime](https://developers.cloudflare.com/sandbox/concepts/lifetime/)

**Fly.io Sprites and Machines**
- Sprite states: active → after "about 30 seconds" idle → **warm** (VM suspended with memory, compute billing stops, wake in 100–500 ms, processes resume) → later **cold** (memory dropped, wake in 1–2 s, processes start fresh). "You don't choose between them and you can't see the transition." [F] — [sprites-docs lifecycle.mdx](https://github.com/superfly/sprites-docs/blob/main/concepts/lifecycle.mdx)
- "Open TCP connections do not survive a pause, warm or cold." [F] — [sprites-docs lifecycle.mdx](https://github.com/superfly/sprites-docs/blob/main/concepts/lifecycle.mdx)
- Activity that keeps a Sprite awake: active exec/console commands, open TCP connections, running TTY sessions, services with open connections. A Tasks API holds a Sprite active for background work [F] — [sprites-docs working-with-sprites.mdx](https://github.com/superfly/sprites-docs/blob/main/working-with-sprites.mdx), [keeping-sprites-running.mdx](https://github.com/superfly/sprites-docs/blob/main/keeping-sprites-running.mdx)
- Checkpoints are disk-only, copy-on-write, stored in object storage [F] — [sprites-docs checkpoints.mdx](https://github.com/superfly/sprites-docs/blob/main/concepts/checkpoints.mdx)
- No session-length cap is documented for Sprites; fixed shape of 8 vCPU and 100 GB storage per Sprite [F] — [sprites-docs lifecycle.mdx](https://github.com/superfly/sprites-docs/blob/main/concepts/lifecycle.mdx)
- Fly Machines: billed per second while started; "Stopped or suspended Machine: $0.15/GB/month of rootfs" [F] — [superfly/docs about/pricing.mdx](https://github.com/superfly/docs/blob/main/about/pricing.mdx)

**Others**
- **Vercel Sandbox**: max duration 45 minutes on Hobby, 24 hours on Pro/Enterprise (raised from 5 hours); default timeout 5 minutes; 10 concurrent on Hobby, 10,000 on paid plans (August 2026 changelog); only region `iad1` [X] — [vercel.com/docs/sandbox/pricing](https://vercel.com/docs/sandbox/pricing), [changelog: 24 hours](https://vercel.com/changelog/vercel-sandbox-can-now-run-for-up-to-24-hours)
- Vercel: "Sandboxes are persistent by default: the filesystem is snapshotted when a…" (sentence continues in README) [F] — [vercel/sandbox README](https://github.com/vercel/sandbox). Snapshots expire 30 days after last use and the session cap "reset[s] each time a sandbox stops and resumes" [F, third-party] — [Fly comparison](https://fly.io/learn/ai-sandbox-pricing/)
- **Docker Cloud Sandboxes**: "run for 1 hour by default and up to 24 hours per session"; "a paused sandbox costs nothing"; `sbx move <name> --to cloud` moves the filesystem between laptop and cloud [S] — [Docker blog, 2026-09-24](https://www.docker.com/blog/introducing-cloud-sandboxes/)
- **Runloop**: "Devboxes run for hours or days, and `suspend()` / `resume()` keeps the whole machine state between sessions"; blueprints and disk snapshots [F] — [runloopai/api-client-ts README](https://github.com/runloopai/api-client-ts). Default max lifetime 1 hour, configurable [X] — [docs.runloop.ai](https://docs.runloop.ai/devboxes/start-stop)
- **Blaxel**: sandboxes "scale to zero after inactivity and resume in under 25ms" [F, vendor-self-reported] — [blaxel sdk-typescript README](https://github.com/blaxel-ai/sdk-typescript)
- **CodeSandbox SDK**: VM snapshot/restore "within 1 second", clone "within 2 seconds", hibernation [F, vendor-self-reported] — [codesandbox-sdk README](https://github.com/codesandbox/codesandbox-sdk)
- **Koyeb sandboxes**: `idle_timeout` seconds before scale-to-zero (0 disables); experimental light sleep with deep sleep at 3,900 s [F] — [koyeb-sandbox-sdk-js README](https://github.com/koyeb/koyeb-sandbox-sdk-js). "Sandboxes auto-delete after 24 hours max" [X, competitor claim] — [blaxel.ai/blog/koyeb-alternatives](https://blaxel.ai/blog/koyeb-alternatives)
- **GKE Agent Sandbox**: up to 300 sandboxes per second per cluster, "90% of allocations complete in 200 milliseconds" with warm pools; Pod Snapshots suspend idle agents and resume "in seconds" [S, vendor-self-reported] — [Google Cloud blog, 2026-05-20](https://cloud.google.com/blog/products/containers-kubernetes/bringing-you-agent-sandbox-on-gke-and-agent-substrate). Pod Snapshots availability (limited preview vs. available) conflicts across sources [X] — [Google Cloud blog search results](https://cloud.google.com/blog/products/containers-kubernetes/agentic-ai-on-kubernetes-and-gke/)
- **kubernetes-sigs/agent-sandbox**: Sandbox controller manages "creation, scheduled deletion, pausing and resuming"; `SandboxWarmPool` + `SandboxClaim` for pre-warmed allocation [F] — [agent-sandbox README](https://github.com/kubernetes-sigs/agent-sandbox)
- **microsandbox**: "average boot times under 100 milliseconds"; fork and snapshot of live sandboxes; detached long-running mode [F, vendor-self-reported] — [microsandbox README](https://github.com/zerocore-ai/microsandbox)
- **OpenSandbox**: Firecracker creation "64 ms P50 (serial) / 125.4 ms P99 (10 concurrent)"; pause/resume with memory and disk preserved [F, self-reported] — [OpenSandbox README](https://github.com/alibaba/OpenSandbox)
- **Arrakis**: snapshot-and-restore restores processes and files "as is" [F] — [arrakis README](https://github.com/abshkbh/arrakis)
- **Azure dynamic sessions**: third-party directory lists a 220-second limit per code execution and a 300–3,600 s idle cooldown [X, unverified] — [developersdigest.tech](https://www.developersdigest.tech/agent-sandboxes/azure-dynamic-sessions)

### Inferences
- For Tacet's profile (long-lived CLI process, idle gaps, resumable later) there are two workable models: keep the process alive across idle with a memory-preserving pause (E2B, Sprites warm, Daytona VM, Runloop), or let the process die and rely on the agent's own session resume plus a persisted filesystem (works everywhere, including ECS + a volume or snapshot). The second model is the portable one, because memory pause is not universal and ComputeSDK models it as an optional capability (see section 9).
- Open connections do not survive a pause (stated by Sprites; implied for all snapshot-based resumes). The stdio bridge between controller and worker must therefore reconnect and replay, whatever the provider.
- Network-activity-based idle detection (Cloudflare, Sprites, Modal idle_timeout) can stop a worker that is running a long local build with no traffic. A heartbeat or keep-alive call from the controller is needed on those platforms.
- 24-hour ceilings (E2B Pro, Modal, Vercel, Docker Cloud) mean "many hours" fits, but multi-day workers need snapshot-and-recreate logic on those platforms.

### Gaps
- No first-hand cold-start measurements. All start-time figures are vendor-reported or from third-party blogs that conflict with each other.
- E2B's maximum paused-sandbox retention and pause/resume latency were not confirmed (docs.e2b.dev blocked).
- Daytona pause/resume latency and Runloop, Morph, Northflank, Namespace, Depot, Freestyle limits not confirmed first-hand.
- GitHub Codespaces idle timeout/retention and GitHub-hosted runner job-time limits were not re-verified this session.

---

## 3. API shape: starting a process and getting a bidirectional byte stream; TypeScript SDK; connectivity in both directions

### Takeaway
Every hosted provider has an official TypeScript/JavaScript SDK with `create` + `exec`, but stdin streaming to a long-lived process is provider-specific: E2B, Modal, Sprites and Cloudflare expose it directly; Daytona offers it through sessions or a PTY; several others only document run-and-return or background exec. All of them let a controller reach a port inside the sandbox through a per-port HTTPS URL or tunnel, and all allow outbound connections by default, so "worker dials the controller" works everywhere.

### Cited Findings

| Provider | Start a process / stream I/O | Inbound reachability | TS SDK |
|---|---|---|---|
| **E2B** [F] | `sandbox.commands.run(cmd, { background, stdin, onStdout, onStderr, timeoutMs })`, `commands.sendStdin(pid, data)`, `commands.closeStdin(pid)`, `commands.connect(pid)`; `sandbox.pty.create/connect/sendInput/resize/kill`. Transport: in-VM `envd` over Connect RPC and REST | `sandbox.getHost(port)` → `https://<port>-<sandbox>.<domain>`, per-sandbox access tokens | `e2b` (npm), Apache-2.0 |
| **Daytona** [F] | `process.executeCommand(cmd, cwd, env, timeout)`; sessions with `runAsync`, `getSessionCommandLogs` (streaming) and `sendSessionCommandInput(sessionId, cmdId, data)`; `process.createPty`/`connectPty` with `sendInput` | Preview URL `https://{port}-{sandboxId}.{proxyDomain}` for any port 1–65535 (HTTP and WebSocket), token header or signed URL; token-based SSH; VPN connections listed | `@daytona/sdk`; also Python, Go, Ruby, Java |
| **Modal** [F] | `sb.exec(...)` returns a process with `stdin.write()/write_eof()/drain()` (Python) or `p.stdin.writeText()/close()` (JS) and stdout/stderr streams | Tunnels (`encrypted_ports`, raw TLS sockets), Sandbox Connect Tokens, `inbound_cidr_allowlist` | `modal` (npm); JS/Go SDKs moved to `modal-labs/modal-client` |
| **Cloudflare** [F] | From a Worker/Durable Object: `container.exec([...], { cwd, env, stdin })` → process with `output()`; stdin accepts a string or stream; docs show piping a browser WebSocket into `tmux` stdin | Only through your Worker ("HTTP from the Internet reaches the instance only through your Worker"); SSH guide exists | `@cloudflare/sandbox` 1.x (0.x has a migration guide) |
| **Fly Sprites** [F] | `sprite.spawn(cmd, args, opts)` mirrors Node `child_process.spawn` with `stdin: Writable`; `exec`, `execFile`; detachable sessions (`createSession`, `attachSession`, `listSessions`); WebSocket transport, with an HTTP exec fallback the README says to avoid | Per-Sprite HTTPS URL (private to org by default); `sprite proxy` port forwarding, also "tunnels stdin and stdout for things like SSH" | `@fly/sprites` (MIT), Go SDK |
| **Vercel Sandbox** [F] | `sandbox.runCommand({ cmd, args, detached })` | `sandbox.domain(port)` for ports declared at create | `@vercel/sandbox` (Apache-2.0) |
| **Runloop** [F] | `devbox.cmd.exec(...)` (blocking) and `devbox.cmd.execAsync(...)` → execution handle with `getState()` | "public URLs for ports" | `@runloop/api-client` |
| **Koyeb** [F] | `sandbox.exec(...)`; exposed port (`http`/`http2`), optional TCP proxy on port 3031 | exposed port + TCP proxy | `@koyeb/sandbox-sdk` (Apache-2.0) |
| **CodeSandbox** [F] | `client.commands.run(...)`, terminals | not confirmed | `@codesandbox/sdk` |
| **Docker sbx / Cloud** [S] | Controlled through the `sbx` CLI and a web console; no programmatic API mentioned | not stated | none found |

Sources for the table: [E2B js-sdk commands](https://github.com/e2b-dev/E2B/blob/main/packages/js-sdk/src/sandbox/commands/index.ts), [E2B pty.ts](https://github.com/e2b-dev/E2B/blob/main/packages/js-sdk/src/sandbox/commands/pty.ts), [e2b-dev/infra README](https://github.com/e2b-dev/infra); [Daytona process docs](https://www.daytona.io/docs/en/process-code-execution.md), [Daytona PTY](https://www.daytona.io/docs/en/pty.md), [Daytona preview](https://www.daytona.io/docs/en/preview.md), [Daytona SSH](https://www.daytona.io/docs/en/ssh-access.md); [Modal sandbox-spawn](https://modal.com/docs/guide/sandbox-spawn), [Modal tunnels](https://modal.com/docs/guide/tunnels), [Modal sandbox networking](https://modal.com/docs/guide/sandbox-networking), [modal-labs/libmodal README](https://github.com/modal-labs/libmodal); [Cloudflare Sandboxes](https://developers.cloudflare.com/sandbox/), [Cloudflare sandbox docs (llms-full)](https://developers.cloudflare.com/sandbox/llms-full.txt); [sprites-js README](https://github.com/superfly/sprites-js), [sprites-docs networking.mdx](https://github.com/superfly/sprites-docs/blob/main/concepts/networking.mdx); [vercel/sandbox README](https://github.com/vercel/sandbox); [runloopai/api-client-ts README](https://github.com/runloopai/api-client-ts); [koyeb-sandbox-sdk-js README](https://github.com/koyeb/koyeb-sandbox-sdk-js); [codesandbox-sdk README](https://github.com/codesandbox/codesandbox-sdk); [Docker blog](https://www.docker.com/blog/introducing-cloud-sandboxes/).

Further findings:
- Daytona's standard preview token "is not restricted to the port you requested it for. It authenticates any port of that sandbox, including the ports that control the sandbox itself: the web terminal on 22222, the toolbox API on 2280" [F] — [Daytona preview docs](https://www.daytona.io/docs/en/preview.md)
- Cloudflare's coding-agent tutorial runs Claude Code as a background process that writes its event stream to `stdout.log` and has the Durable Object read the file, instead of holding a live stdio pipe [F] — [Build a coding agent runner](https://developers.cloudflare.com/sandbox/get-started/build-a-coding-agent-runner/)
- Cloudflare ships guides for running Claude Code, Codex, Cursor Cloud Agents, Devin, OpenCode, Pi and Claude Managed Agents in its sandboxes [F] — [Cloudflare sandbox docs index](https://developers.cloudflare.com/sandbox/llms.txt)
- Sprites documents integrations for Claude Managed Agents (self-hosted environment with a poller or webhook worker) and Cursor Cloud Agents [F] — [sprites-docs integrations](https://github.com/superfly/sprites-docs/tree/main/integrations)
- **Rivet Sandbox Agent** takes the opposite approach to SDK exec: "A server that runs inside your sandbox. Your app connects remotely to control Claude Code, Codex, OpenCode, Cursor, Amp, or Pi" over HTTP + SSE; a static Rust binary installable inside E2B, Daytona, Modal, Cloudflare Containers or Docker. Its stated motivation: "SSH breaks TTY handling and streaming, and every agent has a different API" [F] — [rivet-dev/sandbox-agent README](https://github.com/rivet-dev/sandbox-agent/tree/main/sandbox-agent). The repo also contains an `acp-http-client` SDK directory [F] — [sdks directory](https://github.com/rivet-dev/sandbox-agent/tree/main/sandbox-agent/sdks)
- **SWE-ReX** likewise starts its own server inside each deployment and talks to it over HTTP on a port (Fargate config: `port: int = 8880`; Daytona: 8000) [F] — [SWE-ReX deployment/config.py](https://github.com/SWE-agent/SWE-ReX/blob/main/src/swerex/deployment/config.py)
- Anthropic's hosting guide: the Agent SDK "spawns a claude CLI subprocess over stdio inside the container"; "expose an HTTP or WebSocket port on the container. Your application handles client requests on that port and calls the SDK internally; the subprocess itself does not listen on the network" [F] — [Hosting the Agent SDK](https://code.claude.com/docs/en/agent-sdk/hosting)
- Coder's AgentAPI (HTTP control of Claude Code, Goose, Aider, etc.) is "deprecated and no longer maintained" [F] — [coder/agentapi README](https://github.com/coder/agentapi)

### Inferences
- There are two integration shapes for an ACP/NDJSON worker: (1) provider-native exec with stdin streaming, which needs a per-provider adapter and holds a provider-specific long-lived connection; (2) a small bridge process inside the sandbox that owns the CLI's stdio and exposes it over a single WebSocket/HTTP stream, either listening on a provider-exposed port or dialling out to the Tacet controller. Rivet Sandbox Agent, SWE-ReX and Anthropic's own hosting guide all use shape 2. It is the same shape an ECS task would need, so it is the provider-neutral choice.
- Dial-out from sandbox to controller avoids every provider's inbound URL/token scheme and works wherever egress is allowed, but conflicts with strict egress allow-lists unless the controller host is on the list. It also interacts with idle detection: an open outbound connection is not always counted as "activity" (Cloudflare counts only Durable Object activity; Modal counts tunnel connections, exec and stdin writes).
- Docker Sandboxes has no documented API or SDK, so it is a developer-laptop product today and not something Tacet could drive as a backend.

### Gaps
- Whether Vercel Sandbox, Runloop, Koyeb, Blaxel and CodeSandbox support writing to stdin of a running command was not confirmed (docs blocked; READMEs only show run/exec).
- WebSocket idle timeouts and maximum connection lifetimes on each provider's port proxy were not found.

---

## 4. Filesystem: persistent volumes, size limits, git-heavy workloads, Docker inside

### Takeaway
Local sandbox disks are small by default on the hosted APIs (Daytona 3–10 GiB, E2B 10–20 GiB, Cloudflare 2–20 GB) and network volumes are generally FUSE or object-store backed, which vendors themselves say is slower than local disk. Sprites is the outlier with a persistent 100 GB ext4 disk. Docker-in-sandbox needs a real VM class (Modal `runtime="vm"`, Daytona VM, Docker Sandboxes, E2B/Sprites microVMs).

### Cited Findings
- **E2B**: disk 10 GiB on Hobby, 20 GiB on Pro, listed as free; "persistent volumes" that "outlive sandboxes" exist in the runtime [F] — [E2B pricing](https://e2b.dev/pricing), [e2b-dev/infra README](https://github.com/e2b-dev/infra)
- **Daytona**: default 1 vCPU / 1 GB / 3 GiB disk; organisation default per-sandbox maximum 4 vCPU / 8 GB / **10 GB disk** [F] — [Daytona sandboxes docs](https://www.daytona.io/docs/en/sandboxes.md)
- Daytona volumes "are FUSE-based mounts… stored in an S3-compatible object store… cannot be used for applications that require block storage access… generally slower for both read and write operations compared to the local sandbox file system"; last write wins on concurrent writes [F] — [Daytona volumes docs](https://www.daytona.io/docs/en/volumes.md)
- Daytona documents "Run Docker in a sandbox" and "Run Kubernetes in a sandbox" [F] — [Daytona docs index](https://www.daytona.io/docs/llms.txt)
- **Modal**: Volumes and CloudBucketMounts attach to sandboxes; volumes cost $0.09/GiB/month with 1 TiB free; "Use the VM runtime to run Docker in a Sandbox… `/var/lib/docker` is included in Filesystem Snapshots" [F] — [Modal sandbox files](https://modal.com/docs/guide/sandbox-files), [Modal pricing](https://modal.com/pricing), [Modal sandbox guide](https://modal.com/docs/guide/sandbox)
- **Cloudflare**: instance disk 2 GB (lite) to 20 GB (standard-4); disk is ephemeral ("its processes and the files on its disk end with it"); persistence through root-filesystem snapshots (beta) or mounted R2 buckets; 50 GB total image storage per account [F] — [Containers limits](https://developers.cloudflare.com/containers/platform-details/limits/), [Cloudflare sandbox lifetime](https://developers.cloudflare.com/sandbox/concepts/lifetime/)
- **Sprites**: "Every Sprite has an ext4 filesystem. It behaves like real local disk… SQLite works in every mode"; NVMe while running, continuously synced to durable object storage; 100 GB fixed ceiling, TRIM-friendly billing for bytes written [F] — [sprites-docs lifecycle.mdx](https://github.com/superfly/sprites-docs/blob/main/concepts/lifecycle.mdx)
- **Fly Machines**: volumes $0.15/GB/month provisioned, snapshots $0.08/GB/month with the first 10 GB free [F] — [superfly/docs about/pricing.mdx](https://github.com/superfly/docs/blob/main/about/pricing.mdx)
- **Docker Sandboxes**: each microVM has "its own kernel and Docker daemon"; cloud volumes are free [S] — [Docker blog](https://www.docker.com/blog/introducing-cloud-sandboxes/)
- **kubernetes-sigs/agent-sandbox**: Sandbox CRD gives "persistent storage that survives restarts" (PVC-backed, so whatever the cluster's storage class provides) [F] — [agent-sandbox README](https://github.com/kubernetes-sigs/agent-sandbox)
- Anthropic's sizing guidance per agent: "1 GiB RAM, 5 GiB disk, and 1 CPU per agent is a reasonable starting point… a floor, not the ceiling" [F] — [Hosting the Agent SDK](https://code.claude.com/docs/en/agent-sdk/hosting)

### Inferences
- A repository checkout plus `node_modules` plus build output can exceed Daytona's 10 GB default per-sandbox cap and Cloudflare's smaller shapes; this is a practical limit to check before choosing either for build-and-test workers.
- Checkouts should live on the sandbox's local disk, not on a FUSE/object-store volume: the vendors' own docs warn those are slower and non-transactional, and git is small-file and metadata heavy. Persist the workspace with snapshot/pause, or by pushing a branch, not by mounting the repo from a network volume.
- On gVisor runtimes the git/npm small-file penalty in section 1 applies in addition.

### Gaps
- No published git clone / install benchmarks per provider were found; "git-heavy performance" is inferred from storage architecture, not measured.
- E2B volume type, size limits and pricing not confirmed (docs blocked). Vercel, Runloop, Blaxel, Northflank disk limits not confirmed.

---

## 5. Pricing for a 2 vCPU / 4 GB sandbox per hour, and for 20 concurrent sandboxes 8 hours/day

### Takeaway
At list price a fully reserved 2 vCPU / 4 GiB sandbox costs about $0.07–$0.34 per hour; E2B and Daytona are identical at $0.1656/h, and the cheapest workable options for a mostly-waiting coding agent are the usage-metered ones (Sprites, Modal with default requests, Cloudflare active-CPU). For 20 sandboxes × 8 h/day (160 sandbox-hours/day, 3,520/month at 22 working days) the raw compute is roughly $180–$1,200/month before plan fees. Anthropic notes that token cost "typically dominates container infrastructure cost by an order of magnitude or more".

### Cited Findings

**Source rates (all read 2026-11-23)**
- **E2B**: 2 vCPU $0.000028/s; 4 GiB $0.0000180/s (i.e. $0.0504/vCPU-h, $0.0162/GiB-h); disk free; Pro plan $150/month; Hobby one-time $100 credit [F] — [E2B pricing](https://e2b.dev/pricing)
- **Daytona**: $0.0504/vCPU-h, $0.0162/GiB-h, storage $0.000108/GiB-h after the first 5 GiB; per-second billing; $200 free compute; no plan fee [F] — [Daytona pricing](https://www.daytona.io/pricing)
- Daytona tier pools (vCPU / RAM / storage across all running sandboxes): Tier 1 10 / 10 GiB / 30 GiB (email verified); Tier 2 100 / 200 GiB / 300 GiB (card + $25 top-up); Tier 3 250 / 500 / 2,000 ($500 top-up); Tier 4 500 / 1,000 / 5,000 ($2,000 top-up every 30 days) [F] — [Daytona limits](https://www.daytona.io/docs/en/limits.md)
- **Modal Sandboxes**: $0.00003942 per physical core-second (1 core = 2 vCPU) and $0.00000667 per GiB-second, i.e. "non-preemptible rates of 3x list price"; billed on `max(request, actual)`; minimum 0.125 core and 128 MiB; Starter plan $0 with $30/month credits [F] — [Modal pricing](https://modal.com/pricing). Team plan $250/month [F, third-party] — [Fly comparison](https://fly.io/learn/ai-sandbox-pricing/)
- **Cloudflare Containers** (Workers Paid, $5/month): memory $0.0000025/GiB-s (25 GiB-h included), CPU $0.000020/vCPU-s on **active usage only** (375 vCPU-min included), disk $0.00000007/GB-s (200 GB-h included); memory and disk billed on provisioned shape; billed per 10 ms while running. Shapes: standard-1 ½ vCPU / 4 GiB / 8 GB; standard-2 1 / 6 GiB / 12 GB; standard-3 2 / 8 GiB / 16 GB; standard-4 4 / 12 GiB / 20 GB; custom instance types also exist. Page "last updated Nov 13, 2026" [F] — [Containers pricing](https://developers.cloudflare.com/containers/pricing/), [Containers limits](https://developers.cloudflare.com/containers/platform-details/limits/)
- **Fly Sprites**: $0.0385 per CPU-hour of cumulative CPU actually used; $0.021875 per GB-hour of memory actually used; hot storage $0.000683/GB-h (awake only), cold $0.000027/GB-h; effective October 1, 2026 ("A Sprite running flat out on 2 vCPU and 4GB of memory for a 720-hour month costs $118.08, down from $226.80") [F] — [fly.io/pricing](https://fly.io/pricing), [Fly 2026 pricing update](https://fly.io/pricing-update/)
- **Fly Machines**: performance-2x with 4 GB $0.0917/h ($66.00/month); shared-cpu-2x with 2 GB $13.39/month; stopped Machine $0.15/GB/month of rootfs [F] — [fly.io/pricing](https://fly.io/pricing), [superfly/docs pricing.mdx](https://github.com/superfly/docs/blob/main/about/pricing.mdx)
- **Vercel Sandbox**: $0.128 per Active-CPU-hour, $0.0212 per provisioned GB-hour (2 GB per vCPU, 1-minute minimum), $0.60 per million creations, snapshots $0.08/GB-month; Pro plan $20/month credit; rates "checked 2026-10-05" by Fly [F, third-party; Vercel's own page not opened] — [Fly comparison](https://fly.io/learn/ai-sandbox-pricing/)
- **Docker Cloud Sandboxes**: Small (default) 2 vCPU / 4 GiB **$0.14/h**; Micro 1/2 $0.07; Medium 4/8 $0.28; Large 8/16 $0.56; XL 16/32 $1.12; per-second metering; volumes and egress free; paused = $0 [S] — [Docker blog, 2026-09-24](https://www.docker.com/blog/introducing-cloud-sandboxes/)
- **Northflank**: about $0.01667/vCPU-h and $0.00833/GB-h self-serve; BYOC management fee $0.01389/vCPU-h and $0.00139/GB-h on top of your cloud bill; "as of May 2026" [X] — [northflank.com/blog/ai-sandbox-pricing](https://northflank.com/blog/ai-sandbox-pricing)
- **Morph Cloud**: billed in MCUs at $0.05 each per hour; units = max(vCPU, ⌈RAM/4 GiB⌉, ⌈disk/16 GiB⌉) [X] — [search excerpt, morphllm.com](https://www.morphllm.com/e2b-pricing)
- **Blaxel**: about $0.0000115 per GB-RAM-second with CPU included; standby not charged for compute; snapshot storage $0.20/GB-month (figure disputed across sources) [X] — [developersdigest.tech](https://www.developersdigest.tech/agent-sandboxes/blaxel)
- **GitHub-hosted Actions runners**: Linux 2-core x64 $0.006/min; Linux 4-core $0.012/min [F] — [GitHub Actions runner pricing](https://docs.github.com/en/billing/reference/actions-runner-pricing)
- **Azure dynamic sessions**: $0.03 per session-hour for the built-in container; custom containers billed on Dedicated-plan session-pool compute [X, unverified] — [developersdigest.tech](https://www.developersdigest.tech/agent-sandboxes/azure-dynamic-sessions)
- Fly's comparison (2026-09-09, a vendor article) reports the same E2B, Daytona, Modal and Cloudflare rates I read first-hand, and prices 100 sandbox-hours at 2 vCPU / 4 GB: E2B $16.56, Daytona $16.56, Modal $23.79, Vercel $14.88–$34.08, Cloudflare standard-3 $11.20–$22.00, Sprites $5.21–$16.45 (range = 25% CPU / 1.5 GB used vs. fully loaded) [F, third-party] — [Fly comparison](https://fly.io/learn/ai-sandbox-pricing/)
- "Anthropic token cost typically dominates container infrastructure cost by an order of magnitude or more. A minimally provisioned container runs roughly $0.05 per hour, while a single long agent session can spend dollars in tokens." [F] — [Hosting the Agent SDK](https://code.claude.com/docs/en/agent-sdk/hosting)

**Arithmetic (mine, from the rates above; 160 sandbox-hours/day; month = 22 working days = 3,520 h)**

| Provider (shape) | Active $/h | Idle $/h | 20 × 8 h per day | Per month (22 days) | Fixed fees |
|---|---|---|---|---|---|
| E2B (2 vCPU, 4 GiB) | 2×0.0504 + 4×0.0162 = **0.1656** | 0.1656 running; 0 compute when paused | 160 × 0.1656 = $26.50 | $582.91 | + $150 Pro (Hobby allows only 10 concurrent and 1 h sessions) |
| Daytona (2 vCPU, 4 GiB, 10 GiB disk) | 0.1656 + 5×0.000108 = **0.1661** | 0.1661 running; stopped/paused = disk only ≈ $0.0005/h | $26.58 | $584.81 | none; 40 vCPU / 80 GiB needs Tier 2 |
| Modal, fully used (1 core + 4 GiB) | 0.1419 + 4×0.0240 = **0.2380** | default request only: 0.125×0.1419 + 0.125×0.0240 = 0.0207 | $38.07 | $837.60 | $0 Starter / $250 Team |
| Modal, 25% CPU and 1.5 GiB average | 0.25×0.1419 + 1.5×0.0240 = **0.0715** | 0.0207 | $11.44 | $251.68 | as above |
| Cloudflare standard-3 (2 vCPU, 8 GiB, 16 GB), CPU fully busy | 2×0.072 + 8×0.009 + 16×0.000252 = **0.2200** | running but idle 0.0760; asleep 0 | $35.21 | $774.59 | + $5 Workers Paid (small allowances) |
| Cloudflare standard-3, 25% CPU | 0.036 + 0.072 + 0.004 = **0.1120** | 0.0760 / 0 | $17.93 | $394.35 | as above |
| Fly Sprites, flat out on 2 CPU / 4 GB | 2×0.0385 + 4×0.021875 = **0.1645** | 0 compute when warm/cold; storage only | $26.32 | $579.04 | none (optional plans) |
| Fly Sprites, 25% of 2 CPU and 1.5 GB | 0.01925 + 0.0328 = **0.0521** | 0 | $8.33 | $183.26 | none |
| Fly Machine performance-2x 4 GB | **0.0917** | stopped: rootfs $0.15/GB-month | $14.67 | $322.78 | none |
| Vercel (2 vCPU → 4 GB), CPU fully active | 2×0.128 + 4×0.0212 = **0.3408** | CPU line stops; memory 0.0848 while running | $54.53 | $1,199.62 | $20 Pro credit |
| Vercel, 25% CPU active | 0.064 + 0.0848 = **0.1488** | 0.0848 | $23.81 | $523.78 | as above |
| Docker Cloud Sandbox, Small | **0.14** | paused 0 | $22.40 | $492.80 | pay-as-you-go plan |
| Northflank (2 vCPU, 4 GB) [X rates] | 2×0.01667 + 4×0.00833 = **0.0667** | not confirmed | $10.67 | $234.65 | not confirmed |
| Morph (2 MCU) [X rates] | 2×0.05 = **0.10** | not confirmed | $16.00 | $352.00 | not confirmed |
| Blaxel (4 GB) [X rates] | 4×0.0000115×3600 = **0.1656** | standby 0 compute | $26.50 | $582.91 | not confirmed |
| GitHub Actions Linux 2-core | 0.006×60 = **0.36** | n/a (job-scoped) | $57.60 | $1,267.20 | plan minutes excluded |

Notes on the arithmetic: Modal's physical core equals 2 vCPU, so one core is used for a 2-vCPU sandbox. Cloudflare has no predefined 2 vCPU / 4 GiB shape; standard-3 is the nearest predefined shape with 2 vCPU. Sprites are a fixed 8-vCPU shape billed on use, so "2 vCPU / 4 GB" there means consumption, not a reservation. With a 30-day month multiply the daily figure by 30 (for example E2B $795, Sprites $250–$790).

### Inferences
- The decisive variable is the billing model, not the headline rate: E2B and Daytona bill reserved resources for every running second, so an agent blocked on a model call costs the same as one compiling. Modal (max of request and usage), Cloudflare and Vercel (active CPU) and Sprites (actual CPU and memory) get cheaper as the worker idles. Coding agents spend much of their wall-clock time waiting on the model, so the usage-metered options should land near the low ends above.
- On reserved-billing platforms the saving comes from pausing or stopping during idle gaps, which is exactly the lifecycle feature section 2 compares.
- Plan floors matter at this scale: 20 concurrent sandboxes forces E2B Pro ($150/month, about 26% on top of compute) and Daytona Tier 2.
- Infrastructure cost at this scale (hundreds of dollars a month) is small relative to model tokens, per Anthropic's guidance, so isolation, lifecycle and operational fit should outweigh a 2× price difference.

### Gaps
- The Fly comparison says E2B Hobby caps at 20 concurrent sandboxes; E2B's own pricing page read today says 10. I used E2B's page.
- Vercel, Northflank, Morph, Blaxel rates are not first-hand. Runloop, Koyeb, Depot, Namespace, Freestyle, CodeSandbox and Codespaces per-hour prices were not found in a citable form (Namespace reportedly bills units of 1 vCPU + 2 GB per minute; Koyeb reportedly does not charge paused services [X] — [Upstash comparison](https://upstash.com/blog/ai-agent-sandbox-providers-compared-2026)).
- Docker's per-hour figures conflict in search results ($0.07, $0.14, $0.28 headlines); the size table from Docker's blog reconciles them, but I saw it only through the summarising fetch.
- Egress, snapshot storage and log costs are excluded from the arithmetic.

---

## 6. Self-hosting / bring-your-own-cloud and licences

### Takeaway
Among the hosted leaders only E2B currently pairs a hosted service with a maintained, permissively licensed (Apache-2.0) runtime that ships Terraform for AWS; Daytona's open-source repository was frozen in June 2026 and BYOC is now an enterprise feature. For a self-host-first open-source project, the maintained neutral building blocks are kubernetes-sigs/agent-sandbox (Apache-2.0, v1.0.x), E2B Embed, microsandbox, OpenSandbox and Coder.

### Cited Findings
- **E2B runtime**: "written in Go, licensed under Apache-2.0… The same code serves the public cloud, dedicated enterprise deployments, and the single-machine Embed package" [F] — [e2b-dev/infra README](https://github.com/e2b-dev/infra)
- **E2B Embed**: "the whole E2B stack, every feature included, on a single machine"; delivered as Docker Compose, Terraform on GCP, **Terraform on AWS**, Terraform on Azure, or a Kubernetes manifest; "Same SDK, same API as E2B Cloud"; requires Linux x86-64 with KVM; "Embed is one machine by design" and scaling to production means talking to E2B enterprise [F] — [E2B Embed README](https://github.com/e2b-dev/infra/blob/main/embed/README.md), [e2b.dev/enterprise](https://e2b.dev/enterprise)
- **E2B BYOC**: "Enterprise plan. E2B provisions and operates the cluster in your AWS, GCP, or Azure account"; data path "client to your VPC, never through E2B Cloud. Aggregate CPU and memory metrics and control-plane API traffic reach E2B"; internal load balancer with VPC peering or Private Link; E2B Cloud itself runs on Google Cloud [F] — [e2b.dev/enterprise](https://e2b.dev/enterprise)
- **Daytona OSS**: the repository README now opens with "**This repository is no longer maintained.** As of June 2026, Daytona's core development has moved to a private codebase. This repository will receive no further updates, fixes, or releases. It remains public and free to use, fork, and build on under the LICENSE [v0.190.0], as is and without support or warranty." Last commit 2026-06-25 [F] — [daytonaio/daytona README](https://github.com/daytonaio/daytona)
- Daytona's pricing page lists BYOC under Enterprise ("larger limits, SSO, audit logs, or BYOC") [F] — [Daytona pricing](https://www.daytona.io/pricing). The docs paths I tried for OSS deployment and customer-managed compute returned 404 [F] — [Daytona docs](https://www.daytona.io/docs/llms.txt)
- **kubernetes-sigs/agent-sandbox**: Apache-2.0; under SIG Apps; `agents.x-k8s.io/v1beta1` API (v1alpha1 removed in v1.0.0); latest tags v1.0.10–v1.0.12; clients in Go, Python and TypeScript; optional Sandbox Router reverse proxy; active (commit on 2026-11-23) [F] — [agent-sandbox repo](https://github.com/kubernetes-sigs/agent-sandbox), [API migration guide](https://github.com/kubernetes-sigs/agent-sandbox/blob/main/docs/api-migration-guide.md)
- **GKE Agent Sandbox** is the managed form of the same project, GA since May 2026 [S] — [Google Cloud blog](https://cloud.google.com/blog/products/containers-kubernetes/bringing-you-agent-sandbox-on-gke-and-agent-substrate)
- **microsandbox**: Apache-2.0 [F] — [microsandbox LICENSE](https://github.com/zerocore-ai/microsandbox/blob/main/LICENSE)
- **Arrakis**: AGPL-3.0 [F] — [arrakis LICENSE](https://github.com/abshkbh/arrakis/blob/main/LICENSE)
- **Coder**: AGPL-3.0; self-hosted; workspaces on "EC2 VMs, Kubernetes Pods, Docker Containers"; "Coder Agents" runs a native agent loop in the control plane with "no LLM credentials in workspaces" [F] — [coder repo](https://github.com/coder/coder)
- **OpenSandbox** (Alibaba): Apache-2.0; Docker locally, Kubernetes operator in production; SDKs for Python, Java/Kotlin, TypeScript, C# and Go; documented Claude Code and Codex CLI examples; published sandbox lifecycle and execution API specs [F] — [OpenSandbox repo](https://github.com/alibaba/OpenSandbox)
- **BoxLite**, **Gondolin**, **agent-infra/sandbox**, **sandbox-runtime**, **Firecracker**, **Kata**, **gVisor**: Apache-2.0 [F] — [boxlite](https://github.com/boxlite-ai/boxlite), [gondolin](https://github.com/earendil-works/gondolin), [agent-infra/sandbox](https://github.com/agent-infra/sandbox), [sandbox-runtime](https://github.com/anthropic-experimental/sandbox-runtime), [kata-containers](https://github.com/kata-containers/kata-containers)
- **Docker Sandboxes**: binary releases under "Copyright © 2026 Docker Inc. All rights reserved"; local use is described as free and standalone; a forum thread reports confusion over whether commercial use needs a subscription [F for licence file; X for forum] — [docker/sbx-releases LICENSE](https://github.com/docker/sbx-releases/blob/main/LICENSE), [Docker forum thread](https://forums.docker.com/t/docker-sandbox-pricing-unclear/151790)
- **Northflank**: BYOC with a per-vCPU/GB management fee on top of the customer's cloud bill [X] — [northflank.com/blog/ai-sandbox-pricing](https://northflank.com/blog/ai-sandbox-pricing)
- **Sprites**, **Modal**, **Vercel Sandbox**, **Cloudflare**: hosted only; no self-host or BYOC option appears in the pages I read [F for absence in pages read] — [fly.io/sprites](https://fly.io/sprites), [Modal pricing](https://modal.com/pricing), [Sandboxes on Cloudflare](https://developers.cloudflare.com/sandbox/)
- SDK licences: E2B SDK Apache-2.0; `@vercel/sandbox` Apache-2.0; `@fly/sprites` MIT; Blaxel SDK MIT; Koyeb SDK Apache-2.0; Morph TS SDK Apache-2.0; Runloop client MIT-style [F] — [E2B](https://github.com/e2b-dev/E2B), [vercel/sandbox](https://github.com/vercel/sandbox), [sprites-js](https://github.com/superfly/sprites-js), [blaxel sdk](https://github.com/blaxel-ai/sdk-typescript), [koyeb sdk](https://github.com/koyeb/koyeb-sandbox-sdk-js), [morph sdk](https://github.com/morph-labs/morph-typescript-sdk), [runloop client](https://github.com/runloopai/api-client-ts)

### Inferences
- Firecracker-based self-hosting on AWS (E2B Embed, microsandbox, Arrakis, OpenSandbox fast runtime) needs `/dev/kvm`, which on EC2 means bare-metal instances or instance types with nested virtualisation; it cannot run inside Fargate. That is a real operational cost against "just run an ECS task".
- The only maintained, vendor-neutral, permissively licensed control-plane API for sandboxes is the Kubernetes `Sandbox` CRD; it runs on EKS with gVisor or Kata, but it means operating Kubernetes.
- Daytona's move to a private codebase is the kind of licence/availability change an open-source orchestrator should design around: keep each provider behind an adapter and do not depend on one vendor's self-host story.

### Gaps
- The licence text of Daytona at v0.190.0 was not re-read (the LICENSE file is no longer on the default branch).
- E2B BYOC pricing and whether the multi-node (non-Embed) deployment is supported for self-operators without an enterprise contract are not stated in what I read. Fly's article calls E2B's AWS Terraform "beta"; the Embed README lists AWS without a beta label [F, conflicting] — [Fly comparison](https://fly.io/learn/ai-sandbox-pricing/), [E2B Embed README](https://github.com/e2b-dev/infra/blob/main/embed/README.md)
- Runloop, Blaxel, Morph, Freestyle, Depot, Namespace BYOC options not confirmed.

---

## 7. Egress control and secret injection

### Takeaway
Per-sandbox egress allow-lists are now standard (E2B, Daytona, Modal, Cloudflare, Sprites, srt), and the stronger pattern — a proxy outside the sandbox that injects credentials so the agent never holds them — is first-class on Cloudflare, E2B, Docker Cloud Sandboxes, microsandbox, BoxLite and Gondolin, and is the pattern Anthropic recommends. Hostname-based filtering without TLS inspection is a known weak point.

### Cited Findings
- **Anthropic guidance**: "rather than giving an agent direct access to an API key, you could run a proxy outside the agent's environment that injects the key into requests"; for containers use `--network none` and mount a Unix socket to a host proxy that can "enforce domain allowlists, inject credentials, and log all traffic"; "Within your proxy's allowlist, the agent can send data to any allowed domain" [F] — [Securely deploying AI agents](https://code.claude.com/docs/en/agent-sdk/secure-deployment)
- **E2B**: `network.allowOut` / `denyOut` (domains, CIDRs, or callbacks), `allowInternetAccess: false`, per-domain `rules` with a `transform` that rewrites outbound requests (for example adding an `Authorization` header from a workload-identity token "without the SDK ever seeing its value"); runtime implements "SNI/Host-inspecting domain allow and deny lists"; secrets are "metadata-only on the control plane" [F] — [E2B js-sdk sandboxApi.ts](https://github.com/e2b-dev/E2B/blob/main/packages/js-sdk/src/sandbox/sandboxApi.ts), [e2b-dev/infra README](https://github.com/e2b-dev/infra)
- **Daytona**: `networkBlockAll`, `networkAllowList` (CIDR), `domainAllowList`, changeable while running; `outboundProxyUrl` chains HTTP(S) egress to a proxy you control (set only at create; clients that ignore `HTTP_PROXY` bypass it unless a domain allow-list is also set). Tier 1 and Tier 2 organisations have restricted networking that cannot be overridden per sandbox; full control starts at Tier 3 ($500 top-up) [F] — [Daytona network limits](https://www.daytona.io/docs/en/network-limits.md), [Daytona limits](https://www.daytona.io/docs/en/limits.md)
- **Modal**: `block_network=True`, `outbound_cidr_allowlist`, `outbound_domain_allowlist` (Beta, TLS port 443 only); DNS is unrestricted unless all traffic is blocked; experimental `proxy_traffic_via_sidecar` for HTTPS inspection; experimental dynamic policy updates [F] — [Modal sandbox networking](https://modal.com/docs/guide/sandbox-networking)
- **Cloudflare**: containers start with `enableInternet: false`; `interceptOutboundHttp` / `interceptOutboundHttps` route requests through a Worker entrypoint that can allow, block or add credentials. The coding-agent tutorial keeps the model-gateway token in the Worker so "the token never enters the sandbox" and returns 403 for every other host [F] — [Cloudflare sandbox security](https://developers.cloudflare.com/sandbox/concepts/security/), [Build a coding agent runner](https://developers.cloudflare.com/sandbox/get-started/build-a-coding-agent-runner/)
- Cloudflare's worked example of why this matters: a token in a git clone URL is saved in `.git/config`, where "code from a test dependency reads it" [F] — [Cloudflare sandbox security](https://developers.cloudflare.com/sandbox/concepts/security/)
- **Sprites**: outbound unrestricted by default; opt-in DNS-based allow/deny policy, applied from outside and read-only inside at `/.sprite/policy/network.json`; raw IP connections blocked unless resolved from an allowed domain; "Connectors" for external services [F] — [sprites-docs networking.mdx](https://github.com/superfly/sprites-docs/blob/main/concepts/networking.mdx), [fly.io/sprites](https://fly.io/sprites)
- **Docker Cloud Sandboxes**: "Store keys or tokens once. The Cloud Sandboxes proxy injects them per request, so agents never see the actual secret"; endpoint policies; an MCP gateway; centralised governance "coming soon" [S] — [Docker blog](https://www.docker.com/blog/introducing-cloud-sandboxes/)
- **microsandbox**: "Secrets that can't leak: unexploitable secret keys that never enter the VM" [F] — [microsandbox README](https://github.com/zerocore-ai/microsandbox)
- **BoxLite**: "egress allow-list (`allow_net`) · secret injection — real values never enter the VM" [F] — [boxlite README](https://github.com/boxlite-ai/boxlite)
- **Gondolin**: "The guest only sees a placeholder token. The real secret is injected by the…" host-side network layer [F] — [gondolin README](https://github.com/earendil-works/gondolin)
- **sandbox-runtime**: domain allow-list through a built-in proxy; no TLS termination by default [F] — [sandbox-runtime README](https://github.com/anthropic-experimental/sandbox-runtime)
- **ComputeSDK** adds a portable egress shim inside the instance: `InstanceEgressOptions { injectorUrl, injectorToken?, credentialedHosts: string[], mode?: 'passthrough' | 'allowlist', port? }`, which terminates TLS for listed hosts and relays to an external injector [F] — [computesdk universal-instance.ts](https://github.com/computesdk/computesdk/blob/main/packages/computesdk/src/types/universal-instance.ts)
- **GKE Agent Sandbox**: default-deny Kubernetes network policy [S] — [Google Cloud blog](https://cloud.google.com/blog/products/containers-kubernetes/bringing-you-agent-sandbox-on-gke-and-agent-substrate)
- **Vercel Sandbox**: a third-party briefing dated 2026-10-13 reports a network-filtering flaw disclosed by security firm AIR that lets an agent exfiltrate data through allow-listed servers by abusing certificate validation, with no patch at that time [X, unconfirmed] — [techjacksolutions briefing](https://techjacksolutions.com/wp-content/uploads/2026/10/scc-sty-2026-0587-3.pdf)

### Inferences
- The credential-injecting proxy is implementable outside any provider (a Tacet-run proxy plus `HTTPS_PROXY`/base-URL settings in the worker), so it can be a Tacet feature that works identically on ECS and on sandboxes; providers differ only in whether they enforce that all traffic must pass through it.
- An in-sandbox shim such as ComputeSDK's is weaker than a provider-enforced intercept, because code inside the sandbox runs as root and can bypass or read it. Enforcement outside the guest (Cloudflare, E2B, Docker Cloud, microsandbox) is the stronger form.
- Domain allow-lists based on SNI/Host without TLS inspection are bypassable by domain fronting, as Anthropic's docs and the reported Vercel flaw both indicate.

### Gaps
- Runloop, Blaxel, Morph, Northflank, Koyeb, CodeSandbox and Azure egress controls were not confirmed first-hand.
- The Vercel flaw report is a single secondary source; Vercel's own bulletin was not reachable.

---

## 8. Maturity signals: funding, users, incidents, licence changes

### Takeaway
The category consolidated quickly in 2026: Modal and Daytona are heavily funded, several smaller providers changed hands or status (Blaxel, Koyeb, possibly Runloop), and Daytona closed its source. Outage history I could verify is short control-plane outages at E2B; I found no confirmed sandbox-escape incident at any provider.

### Cited Findings
- **Modal**: $355M Series C at a $4.65B valuation in May 2026 (General Catalyst, Redpoint); one tracker reports a $750M Series D at $15.75B on 2026-10-14 (single source) [X] — [SiliconANGLE, 2026-05-21](https://siliconangle.com/2026/05/21/serverless-ai-infrastructure-startup-modal-labs-seals-355m-funding-round/), [Sacra](https://sacra.com/c/modal-labs/)
- **Daytona**: $60M Series B at a $1B valuation (dated October 2026 by Sacra), about $91M total [X] — [Dealroom](https://dealroom.co/news/164304-daytona-raises-60m-series-b-at-1b-valuation-to-build-the-agentic-cloud/), [Sacra](https://sacra.com/c/daytona/)
- **Daytona** closed its open-source development in June 2026 [F] — [daytonaio/daytona README](https://github.com/daytonaio/daytona)
- **E2B**: $21M Series A on 2025-07-28, $35M total [X] — [CB Insights](https://www.cbinsights.com/company/e2b/financials). "3B+ sandboxes started"; SOC 2 and HIPAA listed [F, vendor-self-reported] — [E2B pricing](https://e2b.dev/pricing). SOC 2 Type II [F] — [e2b.dev/enterprise](https://e2b.dev/enterprise)
- **E2B outage, 2026-01-13**: a production rollout destabilised control-plane nodes; Nomad and Consul lost quorum; new sandbox creation failed and "existing ones started malfunctioning" from 5:12 PM to 5:35 PM PST, recovery complete by 5:46 PM [F] — [E2B postmortem](https://e2b.dev/blog/postmortem-service-disruption-on-jan-13-2026)
- E2B: about 29 minutes of API / provisioning / dashboard unavailability on 2026-06-24 and a roughly 10-minute EU incident in August 2026 [X] — [status.e2b.dev write-up](https://status.e2b.dev/incidents/01KVYDD98RNPD48XQ9RREZFPN3/write-up), [isdown.app](https://isdown.app/status/e2b/incidents/642335-sandbox-startup-failures-in-the-eu-region)
- **Modal**: SOC 2 Type II; HIPAA on Enterprise [F] — [Modal security](https://modal.com/docs/guide/security). Modal publishes an eviction SLO for bursting sandboxes: "less than 0.0001% per minute… (about 1 eviction per 694 Sandbox-days)" [F] — [Modal sandbox resources](https://modal.com/docs/guide/sandbox-resources)
- **Runloop**: one roundup says Runloop "is winding down as of November 2026"; a Runloop docs snippet in search results says support for existing customers continues "through November 13, 2026 at 11:59 PM PT"; a follow-up search found no announcement. Status aggregators list several 2026 devbox lifecycle and blueprint outages [X, unconfirmed and conflicting] — [Upstash comparison](https://upstash.com/blog/ai-agent-sandbox-providers-compared-2026), [docs.runloop.ai](https://docs.runloop.ai/devboxes/start-stop), [isdown.app Runloop](https://isdown.app/status/runloop/incidents/630234-investigating-sudden-devbox-terminations)
- **Blaxel**: a competitor's comparison says Baseten acquired Blaxel on 2026-09-10 (single source) [X] — [northflank.com/blog/northflank-vs-blaxel](https://northflank.com/blog/northflank-vs-blaxel)
- **Koyeb**: "transitioning into Mistral Compute", with restricted new sign-ups as of September 2026 (competitor's blog) [X] — [blaxel.ai/blog/koyeb-alternatives](https://blaxel.ai/blog/koyeb-alternatives)
- **GKE Agent Sandbox**: GA May 2026; "sandbox usage on GKE grew more than 16x in under 5 months"; named users LangChain and Lovable [S, vendor-self-reported] — [Google Cloud blog](https://cloud.google.com/blog/products/containers-kubernetes/bringing-you-agent-sandbox-on-gke-and-agent-substrate)
- **Cloudflare**: the sandbox container scheduling policy ("Durable Object scheduling policy") and container snapshots are both "public beta"; the Sandbox SDK had a breaking 0.x → current migration [F] — [Sandboxes on Cloudflare](https://developers.cloudflare.com/sandbox/)
- **Sprites**: launched January 2026 (fly.io blog); price cut effective 2026-10-01 [F] — [Fly blog: code and let live](https://fly.io/blog/code-and-let-live/), [Fly pricing update](https://fly.io/pricing-update/)
- **Docker Cloud Sandboxes**: announced 2026-09-24 [S] — [Docker blog](https://www.docker.com/blog/introducing-cloud-sandboxes/)
- **Coder AgentAPI**: deprecated and unmaintained [F] — [coder/agentapi README](https://github.com/coder/agentapi)
- **Vercel**: an April 2026 security incident involving unauthorised access to internal systems through a compromised third-party AI tool (separate from the sandbox flaw in section 7) [X] — [search result summary citing Vercel bulletin](https://vercel.com/kb/bulletin)
- Coding-agent products documented as running on these platforms: Claude Code, Codex, Cursor Cloud Agents, Devin, OpenCode, Pi on Cloudflare; Claude Managed Agents and Cursor Cloud Agents on Sprites; Claude Code, Codex, Copilot, Antigravity, OpenCode, Hermes as Docker "Kits"; Claude Code and Codex CLI examples for OpenSandbox [F / S as labelled above] — [Cloudflare sandbox docs index](https://developers.cloudflare.com/sandbox/llms.txt), [sprites-docs integrations](https://github.com/superfly/sprites-docs/tree/main/integrations), [Docker blog](https://www.docker.com/blog/introducing-cloud-sandboxes/), [OpenSandbox README](https://github.com/alibaba/OpenSandbox)

### Inferences
- Vendor churn is the main maturity risk: within one year Daytona went closed-source, and Blaxel, Koyeb and possibly Runloop changed ownership or status. This strengthens the case for a thin provider adapter and for keeping a first-party backend (local Docker, ECS) that does not depend on any sandbox vendor.
- Hosted sandbox control planes fail as a unit (E2B's January outage broke running sandboxes, not only creation). A worker design that can resume from a pushed branch or snapshot tolerates this; one that depends on a single long-lived sandbox does not.

### Gaps
- Which third-party coding-agent products run on E2B, Daytona or Modal as customers (Cursor, Manus, Lovable and similar) could not be confirmed from sources I could open; E2B's enterprise page shows customer stories but I did not extract names.
- GitHub star counts were not retrievable (GitHub API blocked for these repositories).
- The Runloop, Blaxel and Koyeb status items each rest on one unverified excerpt.

---

## 9. Abstraction layers: actual interfaces and the lowest common denominator

### Takeaway
Six independent abstractions converge on the same small core — create, run a command to completion (stdout, stderr, exit code), read/write files, get a URL for a port, destroy — and all treat streaming stdin, pause/resume, snapshots, volumes and lifetime extension as optional capabilities. The two projects that drive real coding-agent CLIs (Rivet Sandbox Agent, SWE-ReX) avoid provider exec for the agent itself and instead run their own server inside the sandbox.

### Cited Findings

**ComputeSDK** (MIT, TypeScript, active on 2026-11-23; adapters for roughly 80 providers including e2b, daytona, modal, cloudflare, vercel, sprites, runloop, blaxel, northflank, namespace, freestyle, codesandbox, microsandbox, docker, k8s, aws, agentcore, cloud-run) [F] — [computesdk repo](https://github.com/computesdk/computesdk), [universal-instance.ts](https://github.com/computesdk/computesdk/blob/main/packages/computesdk/src/types/universal-instance.ts)
```ts
export interface Instance {
  readonly instanceId: string;
  readonly provider: string;
  runCommand(command: string, options?: RunCommandOptions): Promise<CommandResult>;
  startProcess(command: string, options?: StartProcessOptions): Promise<ProcessHandle>;
  getInfo(): Promise<InstanceInfo>;
  getUrl(options: { port: number; protocol?: string; public?: boolean; label?: string }): Promise<string>;
  destroy(): Promise<void>;
  readonly filesystem: InstanceFileSystem;   // readFile, writeFile, readdir, mkdir, exists, remove
  readonly egress?: InstanceEgressInfo;
  attachVolume?(volume, mountPath): Promise<void>;   // "present only on providers that support runtime attach"
  detachVolume?(volume, mountPath?): Promise<void>;
  pause?(): Promise<void>;                            // "present only on providers with native pause"
  resume?(): Promise<void>;
  extendLifetime?(ms: number): Promise<void>;         // "present only on providers that can extend a lifetime"
}
export interface ProcessHandle {
  readonly pid: number | null; readonly jobId: string; readonly runtime?: ProcessTier;
  write(data: string | Uint8Array): Promise<void>;
  closeStdin(): Promise<void>;
  status(): Promise<ProcessStatus>;
  wait(options?: { timeout?: number }): Promise<CommandResult & { signal: string | null }>;
  kill(signal?: string): Promise<void>;
}
export type ProcessTier = 'native' | 'shell' | 'daemond';
```
- ComputeSDK's comment on `ProcessTier`: "`native`: the provider's own process/streaming API; `shell`: the default POSIX-shell process records, built on plain `runCommand`; `daemond`: the in-box daemon" — that is, interactive processes are emulated over plain `runCommand` when the provider has no streaming API, with a status-polling fallback (`pollIntervalMs`, default 500) [F] — [universal-instance.ts](https://github.com/computesdk/computesdk/blob/main/packages/computesdk/src/types/universal-instance.ts)
- Capability descriptors make the differences explicit: `SnapshotCapabilities { scope: 'rootfs' | 'volume'; memory: boolean; destroysSource: boolean; fork?: boolean; readiness?: 'immediate' | 'eventual' }`, `LifetimeCapabilities { defaultMs?; maxMs?; extendable }`, `PauseCapabilities { memory: boolean }` [F] — [universal-instance.ts](https://github.com/computesdk/computesdk/blob/main/packages/computesdk/src/types/universal-instance.ts)
- Provider interface: `instances` (create, getById, list, destroy) is required; `template?`, `snapshot?`, `volume?` managers are optional [F] — [provider.ts](https://github.com/computesdk/computesdk/blob/main/packages/computesdk/src/provider/types/provider.ts)
- ComputeSDK's lifecycle guide: "Providers differ in snapshot support, what a snapshot captures and how it is restored. Do not assume that every provider supports pausing, memory snapshots…" [F] — [docs/guides/lifecycle.md](https://github.com/computesdk/computesdk/blob/main/docs/guides/lifecycle.md)
- Resource options are not normalised: the type carries `cpu`, `cpus`, `vcpus`, `memory`, `memoryMiB`, `memMiB`, `memoryMb`, `diskMiB`, `diskMb`, `size`, `vmTier` and vendor-specific blocks for Runloop and Vercel [F] — [universal-instance.ts](https://github.com/computesdk/computesdk/blob/main/packages/computesdk/src/types/universal-instance.ts)

**Vercel AI SDK 7 — `Experimental_SandboxSession`** ("experimental and can change in patch releases") [F] — [AI SDK reference: sandbox](https://github.com/vercel/ai/blob/main/content/docs/07-reference/01-ai-sdk-core/34-sandbox.mdx)
```ts
type Experimental_SandboxSession = {
  readonly description: string;
  readonly run:   (o: { command: string; workingDirectory?: string; env?: Record<string,string>; abortSignal?: AbortSignal })
                    => PromiseLike<{ exitCode: number; stdout: string; stderr: string }>;
  readonly spawn: (o: { command: string; workingDirectory?: string; env?: Record<string,string>; abortSignal?: AbortSignal; stdin?: boolean })
                    => PromiseLike<Experimental_SandboxProcess>;
  readonly readFile / readBinaryFile / readTextFile / writeFile / writeBinaryFile / writeTextFile / stat / listDirectory / deleteFile
};
```
- The session has no create/stop/pause in it; lifecycle sits in a separate provider contract (`HarnessV1SandboxProvider`, implemented by `@ai-sdk/sandbox-vercel`). E2B ships `@e2b/ai-sdk-sandbox` [F for the Vercel class; X for the E2B adapter] — [vercel/ai sandbox-vercel](https://github.com/vercel/ai/tree/main/packages/sandbox-vercel), [docs.e2b.dev agents/vercel-ai-sdk](https://docs.e2b.dev/agents/vercel-ai-sdk)
- A separate TanStack project, `@tanstack/ai-sandbox`, defines its own provider-agnostic contract [X] — [unpkg contracts.ts](https://app.unpkg.com/@tanstack/ai-sandbox@1.0.0/files/src/contracts.ts)

**SWE-ReX** (Python) splits *deployment* from *runtime* [F] — [runtime/abstract.py](https://github.com/SWE-agent/SWE-ReX/blob/main/src/swerex/runtime/abstract.py), [deployment/abstract.py](https://github.com/SWE-agent/SWE-ReX/blob/main/src/swerex/deployment/abstract.py)
```py
class AbstractDeployment(ABC):
    async def is_alive(self, *, timeout=None) -> IsAliveResponse
    async def start(self, *args, **kwargs)
    async def stop(self, *args, **kwargs)
    @property
    def runtime(self) -> AbstractRuntime
class AbstractRuntime(ABC):
    async def is_alive(...); async def create_session(request); async def run_in_session(action) -> Observation
    async def close_session(request); async def execute(command: Command) -> CommandResponse
    async def read_file(request); async def write_file(request); async def upload(request); async def close()
```
- Deployments shipped: local, docker, modal, **fargate**, daytona ("WIP"), remote, dummy. Each one's only job is to boot a container and make the SWE-ReX server inside reachable; the runtime protocol is identical everywhere [F] — [SWE-ReX README](https://github.com/SWE-agent/SWE-ReX), [deployment/config.py](https://github.com/SWE-agent/SWE-ReX/blob/main/src/swerex/deployment/config.py)

**OpenHands Software Agent SDK** — `BaseWorkspace` [F] — [workspace/base.py](https://github.com/OpenHands/software-agent-sdk/blob/main/openhands-sdk/openhands/sdk/workspace/base.py)
- Methods: `execute_command(command, cwd, timeout)`, `file_upload(src, dst)`, `file_download(src, dst)`, `git_changes(path)`, `git_diff(path)`, `pause()`, `resume()`, plus context-manager enter/exit. Implementations: local, docker, apptainer, remote API, cloud, and `agent_sandbox` (Kubernetes agent-sandbox) [F] — [openhands-workspace](https://github.com/OpenHands/software-agent-sdk/tree/main/openhands-workspace/openhands/workspace)

**LangChain Deep Agents** — `SandboxBackendProtocol` [F] — [backends/protocol.py](https://github.com/langchain-ai/deepagents/blob/main/libs/deepagents/deepagents/backends/protocol.py), [backends/sandbox.py](https://github.com/langchain-ai/deepagents/blob/main/libs/deepagents/deepagents/backends/sandbox.py)
- Protocol: `id`, `execute(command, ...) -> ExecuteResponse` (+ `aexecute`), `upload_files(list[(path, bytes)])`, `download_files(paths)`, and file tools `ls`, `read`, `grep`, `glob`, `write`, `edit`, `delete`.
- "Concrete subclasses implement `execute()` and `upload_files()`; all other operations are derived from those" — listing, grep, glob and read are built from shell commands through `execute()`. Partner packages: daytona, modal, runloop, vercel.

**Rivet Sandbox Agent** — `SandboxProvider` (Apache-2.0, active on 2026-11-20) [F] — [providers/types.ts](https://github.com/rivet-dev/sandbox-agent/blob/main/sandbox-agent/sdks/typescript/src/providers/types.ts)
```ts
export interface SandboxProvider {
  name: string;
  create(): Promise<string>;
  destroy(sandboxId: string): Promise<void>;
  reconnect?(sandboxId: string): Promise<void>;
  pause?(sandboxId: string): Promise<void>;        // "When omitted, callers should fall back to destroy()"
  kill?(sandboxId: string): Promise<void>;
  getUrl?(sandboxId: string): Promise<string>;      // base URL of the in-sandbox server
  getFetch?(sandboxId: string): Promise<typeof globalThis.fetch>;  // "Providers that cannot expose a URL"
  ensureServer?(sandboxId: string): Promise<void>;  // idempotently (re)start the in-sandbox server
  defaultCwd?: string;
}
```
- Providers implemented: agentcomputer, cloudflare, computesdk, daytona, docker, e2b, local, modal, sprites, vercel. The provider contract has **no exec and no file methods at all**: everything else goes through the HTTP/SSE API of the server running inside the sandbox [F] — [providers directory](https://github.com/rivet-dev/sandbox-agent/tree/main/sandbox-agent/sdks/typescript/src/providers)

**Specification efforts**
- Kubernetes `Sandbox` CRD (`agents.x-k8s.io/v1beta1`) with `SandboxTemplate`, `SandboxClaim`, `SandboxWarmPool` is the only standards-body API found [F] — [agent-sandbox README](https://github.com/kubernetes-sigs/agent-sandbox)
- OpenSandbox publishes "defined sandbox lifecycle and execution APIs" as specs for custom runtimes [F] — [OpenSandbox README](https://github.com/alibaba/OpenSandbox)

### Inferences

Lowest common denominator across the six abstractions (present in all or all but one):

| Operation | ComputeSDK | AI SDK | SWE-ReX | OpenHands | Deep Agents | Rivet |
|---|---|---|---|---|---|---|
| create / destroy | yes | separate provider contract | start / stop | context manager | by provider package | create / destroy |
| run command → stdout, stderr, exit code | `runCommand` | `run` | `execute` | `execute_command` | `execute` | via in-sandbox server |
| file read / write (or upload / download) | `filesystem.*` | read/write family | read_file / write_file / upload | file_upload / file_download | upload_files / download_files | via in-sandbox server |
| URL for a port | `getUrl` | no | deployment-specific | no | no | `getUrl` or `getFetch` |
| long-lived process with stdin | `startProcess` (3 tiers) | `spawn({stdin})` | sessions (`run_in_session`) | no | no | via in-sandbox server |
| pause / resume | optional | no | no | `pause` / `resume` | no | optional |
| snapshot / fork / volumes / extend lifetime | optional, capability-described | no | no | no | no | no |

- Operations that proved **not** portable, on the evidence of these interfaces: streaming stdin to a running process (ComputeSDK needs three implementations; Deep Agents and OpenHands omit it), pause with memory, snapshots (rootfs vs. volume, memory or not, source destroyed or not), runtime volume attach, lifetime extension, resource sizing vocabulary, and inbound URLs (Rivet needs a `getFetch` escape hatch for providers that cannot expose one, which matches Cloudflare's Worker-only ingress).
- For Tacet, whose workers are stdio-driven ACP processes, the interface that needs the least from each provider is the Rivet/SWE-ReX shape: `create`, `destroy`, optional `pause`/`reconnect`, `ensureServer`, and one way to reach an in-sandbox bridge (`getUrl`, `getFetch`, or dial-out). Exec and file APIs then become bootstrap conveniences (install and start the bridge), not the data path. An ECS task fits the same contract with no special casing.
- A capability-descriptor object per provider (ComputeSDK's `SnapshotCapabilities`, `PauseCapabilities`, `LifetimeCapabilities`) is a proven way to expose non-portable features without widening the mandatory interface.

### Gaps
- `Experimental_SandboxProcess` (the AI SDK spawn handle) and `HarnessV1SandboxProvider` method lists were not extracted; they live in packages I did not check out.
- Whether Rivet Sandbox Agent speaks ACP to the agents it wraps, or only its own universal schema, was not confirmed beyond the presence of an `acp-http-client` package.
- The older OpenHands (V0) runtime abstraction (`All-Hands-AI/OpenHands` runtime plugins) was not re-read; findings here are for the current Software Agent SDK.

---

## 10. Containers-as-a-service (ECS/Fargate, Cloud Run) versus purpose-built agent sandboxes: what practitioners say in 2026

### Takeaway
I found no independent 2026 benchmark that compares Fargate with agent sandboxes for coding agents. The guidance that exists says: purpose-built sandboxes win on start latency, pause/snapshot and metered idle; containers-as-a-service wins when you already run the cloud account, need VPC/IAM control and sessions are long enough that start time and per-second precision do not matter. Anthropic's own hosting guide treats both as valid and makes the session pattern, not the vendor, the deciding factor.

### Cited Findings
- Anthropic names four session patterns: **ephemeral** (container per task), **long-running** (persistent containers, often several SDK processes each), **hybrid** ("ephemeral containers that hydrate from a `SessionStore` on startup and persist updates back. Best for sessions that span many interactions but sit idle between them"), and multi-agent containers [F] — [Hosting the Agent SDK](https://code.claude.com/docs/en/agent-sdk/hosting)
- Anthropic's provider checklist: who runs the sandbox; "Cold-start latency… Ephemeral patterns need sub-second starts. Long-running patterns tolerate more"; persistent storage ("the hybrid pattern needs durable storage somewhere, whether in the sandbox or alongside it"); "Per-second pricing suits bursty ephemeral workloads. Hourly suits long-running sessions"; networking (custom egress rules, outbound proxies, private VPC peering) [F] — [Hosting the Agent SDK](https://code.claude.com/docs/en/agent-sdk/hosting)
- Anthropic: three kinds of agent state live on the container filesystem and "none of them survive a container restart, a scale-down, or a move to a different node"; its cookbook ships deployable hosting code for Docker, Modal and Kubernetes [F] — [Hosting the Agent SDK](https://code.claude.com/docs/en/agent-sdk/hosting)
- A third-party engineering guide: "for DIY at scale where the per-sandbox economics matter more than the DX, Fargate or Fly Machines with your own pool fit"; air-gapped or on-prem "calls for self-hosted Firecracker, gVisor containers, or Kata Containers, which makes you the platform team"; "most production agents need both" [X] — [Modern AI engineer guide: agent runtimes & sandboxes](https://tonyx1998.github.io/modern-ai-engineer-guide/docs/stack/agent-runtimes)
- Freestyle (a sandbox vendor) argues Fargate tasks are "designed to run containers" and fit long-lived agent sessions poorly, and notes that "ECS Exec sessions have a 20-minute idle timeout that cannot be changed" [X, vendor post] — [freestyle.sh blog](https://www.freestyle.sh/blog/product/aws-fargate-alternative-ai-agents)
- An AWS Builder Center post reports a platform reclaiming a microVM "out from under a running job" when the worker sat thinking without network traffic [X] — [builder.aws.com: where should Claude Code actually run](https://builder.aws.com/content/3GWrLIiQKBHb77gcsu6B8ACWKLW/where-should-claude-code-actually-run-lambda-microvms-vs-agentcore-runtime-vs-a-box-of-your-own)
- The same failure mode is documented first-hand by Cloudflare ("code that runs inside the instance does not count as activity") [F] — [Cloudflare sandbox lifetime](https://developers.cloudflare.com/sandbox/concepts/lifetime/)
- Existing Fargate-as-sandbox implementations use an in-container server or sidecar, not ECS Exec: SWE-ReX's Fargate deployment exposes its server on port 8880 with a 15-minute default container timeout; NVIDIA NeMo Gym runs each sandbox as a Fargate task "reached over an SSH sidecar" [F for SWE-ReX; X for NeMo Gym] — [SWE-ReX deployment/config.py](https://github.com/SWE-agent/SWE-ReX/blob/main/src/swerex/deployment/config.py), [NVIDIA NeMo Gym docs](https://docs.nvidia.com/nemo/gym/infrastructure/sandbox/ecs-fargate.md)
- Fly's pricing analysis (vendor): "Agents spend most of their time waiting on model calls, so active and actual-usage billing gets cheaper as utilization drops. Wall-clock billing does not"; "Memory dominates almost everywhere, because an agent waiting on a model call still holds its RAM"; "the plan fee usually beats the compute" at a few hundred sessions a month [F, vendor] — [Fly: AI sandbox pricing compared](https://fly.io/learn/ai-sandbox-pricing/)
- A vendor comparison's rule of thumb: quick snippet execution fits E2B; agents that "build, test, and iterate across multiple files over longer sessions" fit Daytona-style persistent environments [X, vendor-adjacent] — [morphllm E2B vs Daytona](https://www.morphllm.com/comparisons/e2b-vs-daytona)
- Rivet's stated reason for an in-sandbox server: "Existing SDKs assume local execution, SSH breaks TTY handling and streaming, and every agent has a different API"; and "Agent transcripts live in the sandbox. When the process ends, you lose everything" [F] — [rivet-dev/sandbox-agent README](https://github.com/rivet-dev/sandbox-agent/tree/main/sandbox-agent)
- Google positions Kubernetes itself as the neutral substrate (Agent Sandbox CRD, warm pools, Pod Snapshots), with LangChain and Lovable named as users [S] — [Google Cloud blog](https://cloud.google.com/blog/products/containers-kubernetes/bringing-you-agent-sandbox-on-gke-and-agent-substrate)

### Inferences
When each is the better fit, synthesised from the findings above:

| Situation | Better fit | Why |
|---|---|---|
| Users self-host in their own AWS account; VPC, IAM and private networking matter | Containers-as-a-service (ECS/Fargate) or Kubernetes agent-sandbox | No third party in the data path; no vendor plan floor; hosted sandboxes' BYOC is enterprise-only (E2B, Daytona, Northflank) |
| Sessions last hours, start time of tens of seconds is acceptable | Either | Anthropic: long-running patterns tolerate slower cold starts and hourly-style billing |
| Many short tasks, or interactive latency on start | Purpose-built sandbox | Sub-second create from snapshot; per-second billing |
| Long idle gaps with the process kept alive | Sandbox with memory pause (E2B, Sprites, Daytona VM, Runloop) | CaaS has no memory-preserving pause; you pay for the running task or lose the process |
| Long idle gaps, process may be restarted | Either, using the hybrid pattern | Persist transcript and workspace externally, stop the container, resume the agent session later |
| Untrusted repositories, strict egress and credential isolation | Sandbox with provider-enforced egress intercept, or CaaS plus your own proxy | Section 7 |
| Docker-in-worker for builds and tests | MicroVM sandbox or self-managed VM/Kubernetes with Kata | Fargate does not offer privileged/nested Docker; Modal needs `runtime="vm"` |
| Zero vendor dependency for an open-source project | CaaS, Kubernetes agent-sandbox, or E2B Embed | Section 8 churn |

- A provider-neutral Tacet design that treats a worker as "a place that runs my bridge process and can reach, or be reached by, the controller" makes ECS and any sandbox interchangeable. The features that then differentiate backends are optional capabilities: memory pause, snapshot, start latency, egress enforcement.
- ECS Exec is not a suitable transport for a long-lived ACP stdio stream (reported fixed idle timeout; existing Fargate sandbox projects avoid it). This is consistent with the bridge approach and is an AWS-side point for the other researcher to confirm.

### Gaps
- No Hacker News threads or other first-hand practitioner reports could be opened (news.ycombinator.com blocked); practitioner opinion here rests on Anthropic's guide, vendor posts and search excerpts.
- No source measured Fargate task start time, idle cost or reliability against agent sandboxes for coding agents.
- Google Cloud Run sandbox offerings, GitHub Codespaces as an agent host, Depot and Namespace were not covered beyond the single excerpts noted; their docs were unreachable and search results were thin.
