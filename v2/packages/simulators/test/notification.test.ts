import { describe, expect, it } from 'vitest';
import { createNotificationSimulator } from '../src/index.js';

describe('OPS-01 INV-H local notification simulator', () => {
  it('fails deterministically then delivers a retried event once', async () => {
    const simulator = createNotificationSimulator({ failFirst: 1 });
    const message = { eventId: 'synthetic-event-1', text: '合成通知' };
    expect(await simulator.send(message)).toEqual({ ok: false, code: 'SIMULATED_FAILURE' });
    expect(await simulator.send(message)).toEqual({ ok: true, deliveryId: 'simulated:synthetic-event-1' });
    expect(await simulator.send(message)).toEqual({ ok: true, deliveryId: 'simulated:synthetic-event-1' });
    expect(simulator.deliveries()).toEqual([message]);
  });
  it('rejects changed event content and returns delivery snapshots without shared mutable state', async () => {
    const simulator = createNotificationSimulator();
    await simulator.send({ eventId: 'synthetic-event', text: '原始合成消息' });
    expect(() => simulator.send({ eventId: 'synthetic-event', text: '不同合成消息' })).toThrow();
    const snapshot = simulator.deliveries();
    const first = snapshot[0];
    if (first) first.text = '被外部修改';
    expect(simulator.deliveries()[0]?.text).toBe('原始合成消息');
  });
  it('does not retain raw sensitive numbers in simulated deliveries', async () => {
    const simulator = createNotificationSimulator();
    await simulator.send({ eventId: 'synthetic-event-2', text: '合成证件 000000000000000000 电话 00000000000' });
    expect(JSON.stringify(simulator.deliveries())).not.toContain('000000000000000000');
    expect(JSON.stringify(simulator.deliveries())).not.toContain('00000000000');
  });
});
