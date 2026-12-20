import { describe,it,expect } from 'vitest';
import { containsKnownIdentityText } from '../src/known-identity-text.js';
describe('IDC-04 context-known identity text boundary',()=>{
 it('finds known complete identifiers with case, spaces, hyphens and equivalent width changes',()=>{for(const text of ['合成abcd1234备注','合成 A B C D 1-2-3-4','合成ＡＢＣＤ１２３４','合成ABCD\u200b1234'])expect(containsKnownIdentityText(text,['ABCD1234'])).toBe(true);});
 it('does not ban arbitrary alphanumeric prose or guess unknown and partial identities',()=>{expect(containsKnownIdentityText('合成ABCD5678或1234',['ABCD1234'])).toBe(false);expect(containsKnownIdentityText('合成ABCD1234',[])).toBe(false);expect(containsKnownIdentityText('合成普通说明',['','ABC'])).toBe(false);});
});
