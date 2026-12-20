import { PrintedCardNumberSchema } from '@hms/contracts';
import { shanghaiInputToInstant } from './time';
export interface ManualCardForm {
  localId: string;
  printedCardNumber: string;
  validFrom: string;
  validUntil: string;
  issueKind: 'NEW' | 'COPY';
  confirmedPrepared: boolean;
  replacesCardId: string;
}
export function emptyManualCard(): ManualCardForm {
  return { localId: crypto.randomUUID(), printedCardNumber: '', validFrom: '', validUntil: '', issueKind: 'NEW', confirmedPrepared: false, replacesCardId: '' };
}

export function manualCardPayload(card: ManualCardForm) {
  if (!card.confirmedPrepared) throw new Error('请先在必达软件制卡，并明确确认已经完成。');
  const number = PrintedCardNumberSchema.safeParse(card.printedCardNumber);
  if (!number.success) throw new Error('请核对卡面印刷号码，填写 1–6 位数字（如 31）或 NO.000031。');
  const validFrom = shanghaiInputToInstant(card.validFrom);
  const validUntil = shanghaiInputToInstant(card.validUntil);
  if (validUntil <= validFrom) throw new Error('房卡有效期结束必须晚于开始。');
  return { printedCardNumber: number.data, validFrom, validUntil, issueKind: card.issueKind, confirmedPrepared: true as const, replacesCardId: card.replacesCardId || null };
}
