import type { KeyCard } from '@hms/contracts';
import { roomLabel } from '../ledger/form';

type Identity = Pick<KeyCard, 'serial' | 'printedCardNumber' | 'chipSerial'>;
export function legacyCardNumber(card: Identity): string | null {
  return card.printedCardNumber === null && card.chipSerial === null ? card.serial : null;
}
export function cardIdentityLabel(card: Identity): string {
  if (card.printedCardNumber !== null) return `卡面号 ${card.printedCardNumber}`;
  if (card.chipSerial !== null) return `芯片序列号 ${card.chipSerial}（卡面号未登记）`;
  return `旧记录号 ${card.serial}（类型未确认）`;
}
export function cardMatchesSearch(card: Identity & Pick<KeyCard, 'roomNumber' | 'buildingName'>, value: string): boolean {
  const query = value.trim();
  return !query || [roomLabel(card), card.printedCardNumber, card.chipSerial, legacyCardNumber(card)].some(part => part?.includes(query));
}
export function canSupplementPrintedNumber(card: Pick<KeyCard, 'source' | 'printedCardNumber'>): boolean {
  return card.source === 'DEVICE' && card.printedCardNumber === null;
}
