import { expect, it } from 'vitest';
import { personalDataConfig, personalDataServices } from './personal-data.js';
const synthetic = { V2_PERSONAL_KEY_VERSION: 'synthetic-v1', V2_IDENTITY_ENCRYPTION_KEY: '1'.repeat(64), V2_IDENTITY_HMAC_KEY: '2'.repeat(64), V2_DRAFT_ENCRYPTION_KEY: '3'.repeat(64) };
it('IDC-04 RES-07: missing protection configuration disables services; partial or shared secrets are rejected', () => {
  expect(personalDataConfig({})).toBeUndefined(); expect(personalDataServices()).toBeUndefined();
  expect(() => personalDataConfig({ V2_PERSONAL_KEY_VERSION: 'v1' })).toThrow('PERSONAL_DATA_CONFIG_INVALID');
  expect(() => personalDataServices(personalDataConfig({ ...synthetic, V2_DRAFT_ENCRYPTION_KEY: synthetic.V2_IDENTITY_ENCRYPTION_KEY }))).toThrow('INDEPENDENT');
  expect(() => personalDataServices(personalDataConfig({ ...synthetic, V2_DRAFT_ENCRYPTION_KEY: synthetic.V2_IDENTITY_HMAC_KEY }))).toThrow('INDEPENDENT');
});
it('IDC-04 RES-07: stable independently configured vaults recover only their authenticated context across runtime restarts', () => {
  const first = personalDataServices(personalDataConfig(synthetic))!;
  const next = personalDataServices(personalDataConfig(synthetic))!;
  const context = { draftId: '00000000-0000-4000-8000-000000000099', actorId: '00000000-0000-4000-8000-000000000001' };
  const sealed = first.drafts.encrypt({ marker: 'synthetic-protected' }, context);
  expect(next.drafts.decrypt(sealed, context)).toEqual({ marker: 'synthetic-protected' });
  expect(() => next.drafts.decrypt(sealed, { ...context, actorId: '00000000-0000-4000-8000-000000000002' })).toThrow();
});
it('IDC-04 PPL-04: retained identity and payload keys allow old envelopes after rotation without changing reliable identity hashes',()=>{
 const old=personalDataServices(personalDataConfig(synthetic))!;
 const context={personId:'00000000-0000-4000-8000-000000000099',documentType:'PASSPORT'};
 const envelope=old.identity.encrypt('SYNTHETICKEY123',context);
 const payloadContext={key:'00000000-0000-4000-8000-000000000090',actorId:context.personId};
 const payload=old.personalExports.encrypt({marker:'synthetic-export'},payloadContext);
 const next=personalDataServices(personalDataConfig({...synthetic,V2_PERSONAL_KEY_VERSION:'synthetic-v2',V2_IDENTITY_ENCRYPTION_KEY:'4'.repeat(64),V2_DRAFT_ENCRYPTION_KEY:'5'.repeat(64),V2_IDENTITY_PREVIOUS_KEYS:JSON.stringify({'synthetic-v1':synthetic.V2_IDENTITY_ENCRYPTION_KEY}),V2_DRAFT_PREVIOUS_KEYS:JSON.stringify({'synthetic-v1':synthetic.V2_DRAFT_ENCRYPTION_KEY})}))!;
 expect(next.identity.decrypt(envelope,context)).toBe('SYNTHETICKEY123');expect(next.personalExports.decrypt(payload,payloadContext)).toEqual({marker:'synthetic-export'});
 expect(next.identity.encrypt('SYNTHETICKEY123',context).keyVersion).toBe('synthetic-v2');expect(next.identity.fingerprint('PASSPORT','SYNTHETICKEY123')).toBe(old.identity.fingerprint('PASSPORT','SYNTHETICKEY123'));
 expect(next.availableIdentityKeyVersions).toEqual(['synthetic-v1','synthetic-v2']);
});
it('IDC-04: previous key maps reject malformed, colliding, oversized and non-independent configuration without echoing values',()=>{
 for(const value of ['bad-json','[]','null','{"old":"bad"}',JSON.stringify({'synthetic-v1':'4'.repeat(64)}),JSON.stringify(Object.fromEntries(Array.from({length:20},(_,i)=>['old'+i,'4'.repeat(64)])))]){
  expect(()=>personalDataConfig({...synthetic,V2_IDENTITY_PREVIOUS_KEYS:value})).toThrow('PERSONAL_DATA_CONFIG_INVALID');
 }
 expect(()=>personalDataConfig({V2_IDENTITY_PREVIOUS_KEYS:'{}'})).toThrow('PERSONAL_DATA_CONFIG_INVALID');
 expect(()=>personalDataServices(personalDataConfig({...synthetic,V2_DRAFT_PREVIOUS_KEYS:JSON.stringify({old:synthetic.V2_IDENTITY_HMAC_KEY})}))).toThrow('INDEPENDENT');
});
