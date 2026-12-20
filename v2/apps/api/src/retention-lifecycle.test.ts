import { randomUUID } from 'node:crypto';
import { expect, it } from 'vitest';
import { ProtectedDraftPayloadSchema } from '@hms/contracts/server';
import type { JsonValue } from '@hms/db';
import { decryptDraft } from './reservation-drafts.js';
import { personalDataServices } from './personal-data.js';
import { integrationPersonalDataConfig } from './integration/personal-data-test-config.js';
import type { Runtime } from './runtime.js';
const id=randomUUID(),actor=randomUUID(),services=personalDataServices(integrationPersonalDataConfig())!;
const payload=ProtectedDraftPayloadSchema.parse({source:'FRONT_DESK',mode:'PERSON',during:{from:'2026-10-04',to:'2026-10-05'},contact:null,referrer:null,remarks:'合成过期草稿',members:[]});
const row={id,actor_id:actor,payload_encrypted:JSON.parse(JSON.stringify(services.drafts.encrypt(payload,{draftId:id,actorId:actor}))) as JsonValue,reservation_id:null,reservation_version:null,version:1,created_at:new Date(),updated_at:new Date(),retired_at:new Date()};
it('OPS-04 IDC-04 retired draft is an explicit 410 even if an original valid envelope remains',()=>{
 expect(()=>decryptDraft({personalData:services} as Runtime,row)).toThrowError(expect.objectContaining({status:410,code:'RETAINED_DATA_EXPIRED'}));
});
it('OPS-04 IDC-04 a retired empty payload never falls through to a missing-key 503 or recreates the old draft',()=>{
 expect(()=>decryptDraft({personalData:undefined} as Runtime,{...row,payload_encrypted:null})).toThrowError(expect.objectContaining({status:410,code:'RETAINED_DATA_EXPIRED'}));
});
it('IDC-04 active draft still requires original keys and returns only authenticated data',()=>{
 expect(decryptDraft({personalData:services} as Runtime,{...row,retired_at:null})).toEqual(payload);
 expect(()=>decryptDraft({personalData:undefined} as Runtime,{...row,retired_at:null})).toThrowError(expect.objectContaining({status:503,code:'PERSONAL_DATA_UNAVAILABLE'}));
});
