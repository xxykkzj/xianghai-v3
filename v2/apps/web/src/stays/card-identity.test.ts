import { expect, it } from 'vitest';
import { canSupplementPrintedNumber, cardIdentityLabel, cardMatchesSearch, legacyCardNumber } from './card-identity';

it('KEY-02 历史 serial 即使形似卡面号也只显示旧记录号，不猜其类型', () => {
  const card = { serial: 'NO.000031', printedCardNumber: null, chipSerial: null };
  expect(cardIdentityLabel(card)).toBe('旧记录号 NO.000031（类型未确认）');
  expect(legacyCardNumber(card)).toBe('NO.000031');
});

it('KEY-02 芯片号精确保留且不假填卡面号，补填后仍可按两种号查找', () => {
  const device = { serial: 'historical-untyped', printedCardNumber: null, chipSerial: '00aBc031', roomNumber: '合成101', buildingName: '合成东楼' };
  expect(cardIdentityLabel(device)).toBe('芯片序列号 00aBc031（卡面号未登记）');
  const supplemented = { ...device, printedCardNumber: 'NO.000031' };
  expect(cardIdentityLabel(supplemented)).toBe('卡面号 NO.000031');
  expect(cardMatchesSearch(supplemented, '00aBc031')).toBe(true);
  expect(cardMatchesSearch(supplemented, 'NO.000031')).toBe(true);
  expect(cardMatchesSearch(supplemented, '00ABC031')).toBe(false);
  expect(cardMatchesSearch(supplemented, 'historical-untyped')).toBe(false);
  expect(device.chipSerial).toBe('00aBc031');
});

it('KEY-09 按清单显示的楼栋和房号查找同号原卡', () => {
  const card = { serial: '合成卡', printedCardNumber: null, chipSerial: null, roomNumber: '101' };
  expect(cardMatchesSearch({ ...card, buildingName: '合成东楼' }, '合成东楼/101')).toBe(true);
  expect(cardMatchesSearch({ ...card, buildingName: '合成西楼' }, '合成东楼/101')).toBe(false);
  expect(cardMatchesSearch({ ...card, buildingName: '合成西楼' }, '101')).toBe(true);
});

it('KEY-02 只给尚无卡面号的设备卡显示首次补填，人工及已有卡面号不得改写', () => {
  expect(canSupplementPrintedNumber({ source: 'DEVICE', printedCardNumber: null })).toBe(true);
  expect(canSupplementPrintedNumber({ source: 'DEVICE', printedCardNumber: 'NO.000031' })).toBe(false);
  expect(canSupplementPrintedNumber({ source: 'MANUAL', printedCardNumber: null })).toBe(false);
});
