import { describe, expect, it } from 'vitest';
import { personalText, StayReasonSchema, TeamTextSchema, TaskTextSchema, CreateBuildingSchema, PhoneSchema, IdentityDocumentSchema } from '@hms/contracts';
import { redactSensitive, redactSensitiveText } from '../src/privacy.js';
import { renderNotificationTemplate } from '../src/notification-template.js';

const phone = '13800000000';
const document = '00000020000101000X';
const fullwidth = (text: string) => text.replace(/[0-9X]/g, c => String.fromCharCode(c.charCodeAt(0) + 0xfee0));
const variants = (text: string) => [text, [...text].join(' '), [...text].join('-'), fullwidth([...text].join('－')), [...text].join('\u00a0'), [...text].join('\u2011')];

describe('M1-R3 shared personal-number boundaries', () => {
  it.each(variants(phone).map((value, index) => ({ value, index })))('rejects and redacts synthetic mobile spelling $index across all free text', ({ value }) => {
    for (const schema of [personalText(500), StayReasonSchema, TeamTextSchema, TaskTextSchema]) expect(schema.safeParse(`合成 ${value}`).success).toBe(false);
    expect(CreateBuildingSchema.safeParse({ name: `合成 ${value}`, keyMode: 'MANUAL' }).success).toBe(false);
    expect(redactSensitiveText(`Ａ房 ${value} 结束`)).toBe('Ａ房 138****0000 结束');
    expect(() => renderNotificationTemplate('{{ruleName}}', { ruleName: value })).toThrow();
  });
  it.each(variants(document).map((value, index) => ({ value, index })))('rejects and redacts synthetic identity spelling $index with the same rule', ({ value }) => {
    expect(personalText(500).safeParse(value).success).toBe(false);
    expect(redactSensitiveText(`合成:${value}。`)).toBe('合成:000000********000X。');
    expect(() => renderNotificationTemplate('{{status}}', { status: value })).toThrow();
  });
  it('leaves dedicated fields usable and preserves non-sensitive typography, dates, rooms and masked values', () => {
    expect(PhoneSchema.safeParse('138 0000-0000').success).toBe(true);
    expect(IdentityDocumentSchema.safeParse({ type: 'CN_ID', number: document }).success).toBe(true);
    const ordinary = 'Ａ房 301-302，2026-10-04，138****0000，①号';
    expect(personalText(500).safeParse(ordinary).success).toBe(true);
    expect(redactSensitiveText(ordinary)).toBe(ordinary);
  });
  it('private keys still win; canonical operational IDs never grant exemptions to free text', () => {
    const id = '20fdf2fd-1067-48fc-bf72-b19663169562';
    expect(redactSensitive({ requestId: id, reference: `XH-${id}` })).toEqual({ requestId: id, reference: `XH-${id}` });
    expect(redactSensitive({ identity_number: fullwidth(document), authorization: id })).toEqual({ identity_number: '[已隐藏]', authorization: '[已隐藏]' });
    expect(redactSensitive({ 'ｉｄｅｎｔｉｔｙ＿ｎｕｍｂｅｒ': document, 'ＰＡＳＳＷＯＲＤ': 'synthetic', 'identity‐number': document })).toEqual({ 'ｉｄｅｎｔｉｔｙ＿ｎｕｍｂｅｒ': '[已隐藏]', 'ＰＡＳＳＷＯＲＤ': '[已隐藏]', 'identity‐number': '[已隐藏]' });
    expect(JSON.stringify(redactSensitive({ remarks: id, customId: id }))).not.toContain('19663169562');
    expect(redactSensitive({ note: '+８６ １３８ ００００ ００００' })).toEqual({ note: '138****0000' });
  });
});
