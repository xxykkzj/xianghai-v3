import { expect, it } from 'vitest';
import { emptyManualCard, manualCardPayload } from './card-form';

const period = { validFrom: '2026-10-03T09:00', validUntil: '2026-10-05T12:00' };

it('KEY-03 人工卡未明确确认线下已制卡时，不把勾选伪造为 true', () => {
  const card = { ...emptyManualCard(), printedCardNumber: '31', ...period };
  expect(() => manualCardPayload(card)).toThrow('必达软件');
  expect(manualCardPayload({ ...card, confirmedPrepared: true })).toEqual({ printedCardNumber: 'NO.000031', validFrom: '2026-10-03T01:00:00.000Z', validUntil: '2026-10-05T04:00:00.000Z', issueKind: 'NEW', confirmedPrepared: true, replacesCardId: null });
});

it('KEY-02 KEY-03 数字与印刷卡面写法统一，payload 不再发送无法判断类型的 serial', () => {
  for (const printedCardNumber of ['31', '000031', 'NO.000031', ' no.31 ']) {
    const payload = manualCardPayload({ ...emptyManualCard(), printedCardNumber, ...period, confirmedPrepared: true });
    expect(payload.printedCardNumber).toBe('NO.000031');
    expect(payload).not.toHaveProperty('serial');
  }
});

it('KEY-02 卡面输入拒绝旧自由编号、芯片十六进制、超长数字和未填值', () => {
  for (const printedCardNumber of ['', 'SYNTH-CARD', 'A1b2C3', '1234567', '-31', '31.0']) {
    expect(() => manualCardPayload({ ...emptyManualCard(), printedCardNumber, ...period, confirmedPrepared: true })).toThrow(/卡面/);
  }
});

it('KEY-07 Q5 人工登记保留实际 NEW 或 COPY，不按首次或后续登记改写方式', () => {
  const cards = ['COPY', 'NEW', 'NEW'].map((issueKind, index) => manualCardPayload({ ...emptyManualCard(), printedCardNumber: String(31 + index), ...period, confirmedPrepared: true, issueKind: issueKind as 'NEW' | 'COPY' }));
  expect(cards.map(card => card.issueKind)).toEqual(['COPY', 'NEW', 'NEW']);
  expect(cards.map(card => card.printedCardNumber)).toEqual(['NO.000031', 'NO.000032', 'NO.000033']);
});

it('KEY-03 未填写真实有效期或结束不晚于开始时不允许补登记', () => {
  const card = { ...emptyManualCard(), printedCardNumber: '31', confirmedPrepared: true };
  expect(() => manualCardPayload(card)).toThrow();
  expect(() => manualCardPayload({ ...card, validFrom: period.validFrom, validUntil: period.validFrom })).toThrow('有效期');
});
