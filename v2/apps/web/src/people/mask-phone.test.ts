import { expect, it } from 'vitest';
import { maskPhone } from './mask-phone';

it.each(['', '123', '1234567'])('PPL-04 短电话 %s 不在列表展示原文', value => {
  expect(maskPhone(value)).toBe('[已隐藏]');
});
it.each([
  ['13800001234', '138****1234'],
  ['12345678', '123*5678'],
  ['+86 13800001234', '+86********1234'],
])('PPL-04 列表电话显示沿用domain前3后4规则', (value, masked) => {
  expect(maskPhone(value)).toBe(masked);
  expect(value).not.toBe(masked);
});
