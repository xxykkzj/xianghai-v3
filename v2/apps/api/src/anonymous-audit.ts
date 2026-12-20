export interface AnonymousAuditSummary { unauthorized: number; forbidden: number; windowMs: number }
/** One bounded budget per process; no map keyed by attacker-controlled addresses or paths. */
export class AnonymousAuditGate {
 private readonly burst: number; private readonly refillMs: number; private readonly aggregateMs: number;
 private readonly now: () => number; private tokens: number; private refilledAt: number; private windowAt: number; private lastTime: number;
 private unauthorized = 0; private forbidden = 0;
 constructor(options: { burst?: number; refillMs?: number; aggregateMs?: number; now?: () => number } = {}) {
  this.burst = options.burst ?? 20; this.refillMs = options.refillMs ?? 3000; this.aggregateMs = options.aggregateMs ?? 60000;
  for (const value of [this.burst, this.refillMs, this.aggregateMs]) if (!Number.isSafeInteger(value) || value < 1) throw new Error('ANONYMOUS_AUDIT_CONFIG_INVALID');
  this.now = options.now ?? (() => performance.now()); this.lastTime = this.now();
  if (!Number.isFinite(this.lastTime)) throw new Error('ANONYMOUS_AUDIT_CONFIG_INVALID');
  this.tokens = this.burst; this.refilledAt = this.lastTime; this.windowAt = this.lastTime;
 }
 record(status: 401 | 403): { write: boolean; summary: AnonymousAuditSummary | null } {
  const observed = this.now(); const now = Number.isFinite(observed) ? Math.max(observed, this.lastTime) : this.lastTime;
  this.lastTime = now;
  const replenished = Math.floor((now - this.refilledAt) / this.refillMs);
  this.tokens = Math.min(this.burst, this.tokens + replenished); this.refilledAt += replenished * this.refillMs;
  let summary: AnonymousAuditSummary | null = null;
  if (now - this.windowAt >= this.aggregateMs) {
   if (this.unauthorized + this.forbidden > 0) summary = { unauthorized: this.unauthorized, forbidden: this.forbidden, windowMs: Math.floor(now - this.windowAt) };
   this.unauthorized = 0; this.forbidden = 0; this.windowAt = now;
  }
  const write = this.tokens > 0;
  if (write) this.tokens--; else if (status === 401) this.unauthorized = Math.min(Number.MAX_SAFE_INTEGER, this.unauthorized + 1);
  else this.forbidden = Math.min(Number.MAX_SAFE_INTEGER, this.forbidden + 1);
  return { write, summary };
 }
}
