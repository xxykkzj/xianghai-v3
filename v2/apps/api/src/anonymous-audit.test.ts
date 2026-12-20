import { describe, expect, it } from 'vitest';
import { AnonymousAuditGate } from './anonymous-audit.js';
describe('M0-N2 bounded anonymous denial audit', () => {
 it('reserves the global burst synchronously before concurrent database writes', async () => {
  const gate = new AnonymousAuditGate({ now: () => 0 });
  const decisions = await Promise.all(Array.from({ length: 1000 }, async (_, i) => gate.record(i % 2 ? 401 : 403)));
  expect(decisions.filter(d => d.write)).toHaveLength(20);
  expect(decisions.every(d => d.summary === null)).toBe(true);
 });
 it('bounds sustained traffic and reports exact dropped totals without attacker-controlled keys', () => {
  let now = 0; const gate = new AnonymousAuditGate({ now: () => now });
  let writes = 0, unauthorized = 0, forbidden = 0;
  for (; now < 60000; now++) {
   const status = now % 2 ? 401 : 403; const decision = gate.record(status);
   if (decision.write) writes++; else if (status === 401) unauthorized++; else forbidden++;
   expect(decision.summary).toBeNull();
  }
  expect(writes).toBe(39);
  expect(gate.record(401)).toEqual({ write: true, summary: { unauthorized, forbidden, windowMs: 60000 } });
 });
 it('caps idle refill and never refills from clock rollback', () => {
  let now = 100; const gate = new AnonymousAuditGate({ burst: 2, refillMs: 100, aggregateMs: 500, now: () => now });
  expect(gate.record(401).write).toBe(true); expect(gate.record(403).write).toBe(true);
  now = 50; expect(gate.record(401).write).toBe(false);
  now = 150; expect(gate.record(403).write).toBe(false);
  now = 200; expect(gate.record(401).write).toBe(true);
  now = 10000; expect(gate.record(401).write).toBe(true); expect(gate.record(401).write).toBe(true);
  expect(gate.record(401).write).toBe(false);
 });
 it('rejects invalid budgets instead of silently disabling audit protection', () => {
  for (const options of [{ burst: 0 }, { burst: 1.5 }, { refillMs: 0 }, { aggregateMs: -1 }]) {
   expect(() => new AnonymousAuditGate(options)).toThrow('ANONYMOUS_AUDIT_CONFIG_INVALID');
  }
 });
});
