import { randomBytes } from "node:crypto";

export const LEASE_TTL_MS = 90_000;

export interface Lease {
  id: string;
  token: string;
  createdAt: number;
}

/**
 * Which MCP bridges are attached. A bridge that stops heartbeating (the IDE crashed) is dropped after the TTL,
 * so nothing waits on a host that is gone. Each lease holds the conductor token it was given.
 */
export class LeaseTracker {
  private readonly leases = new Map<string, Lease & { timer: NodeJS.Timeout }>();

  constructor(
    private readonly onGone: (lease: Lease, why: "released" | "expired") => void,
    private readonly ttlMs = LEASE_TTL_MS,
  ) {}

  get count(): number {
    return this.leases.size;
  }

  register(token: string): Lease {
    const lease = { id: `lease-${randomBytes(8).toString("hex")}`, token, createdAt: Date.now() };
    this.leases.set(lease.id, { ...lease, timer: this.arm(lease.id) });
    return lease;
  }

  byToken(token: string): Lease | undefined {
    for (const lease of this.leases.values()) if (lease.token === token) return lease;
    return undefined;
  }

  /** False when the lease is unknown or belongs to another token. */
  heartbeat(leaseId: string, token: string): boolean {
    const lease = this.leases.get(leaseId);
    if (!lease || lease.token !== token) return false;
    clearTimeout(lease.timer);
    lease.timer = this.arm(leaseId);
    return true;
  }

  release(token: string): boolean {
    const lease = this.byToken(token);
    if (!lease) return false;
    this.drop(lease.id, "released");
    return true;
  }

  private arm(id: string): NodeJS.Timeout {
    const timer = setTimeout(() => this.drop(id, "expired"), this.ttlMs);
    timer.unref();
    return timer;
  }

  private drop(id: string, why: "released" | "expired"): void {
    const lease = this.leases.get(id);
    if (!lease) return;
    clearTimeout(lease.timer);
    this.leases.delete(id);
    this.onGone({ id: lease.id, token: lease.token, createdAt: lease.createdAt }, why);
  }

  close(): void {
    for (const lease of this.leases.values()) clearTimeout(lease.timer);
    this.leases.clear();
  }
}
