import { integrationPersonalDataConfig } from './personal-data-test-config.js';
import { randomUUID } from 'node:crypto';
import { inject, expect } from 'vitest';
import { DraftResponseSchema, ReservationResponseSchema } from '@hms/contracts';
import { createDevelopmentApplication } from '../dev-application.js';
export const origin = 'http://127.0.0.1:5173';
export const staff = { admin: '00000000-0000-4000-8000-000000000001', front: '00000000-0000-4000-8000-000000000002', cleaner: '00000000-0000-4000-8000-000000000003' };
export type Identity = { cookie: string; csrf: string };
export async function teamFixture() {
 const app=await createDevelopmentApplication({connectionString:inject('databaseUrl'),origin,secureCookies:false,developmentKey:'synthetic-team-session-key-32-bytes',personalData:integrationPersonalDataConfig()});
 async function login(id:string) {const r=await app.app.inject({method:'POST',url:'/api/dev/login',headers:{origin,'idempotency-key':randomUUID()},payload:{staffId:id}});expect(r.statusCode,r.body).toBe(201);return {cookie:r.cookies.map(c=>`${c.name}=${c.value}`).join('; '),csrf:r.json<{csrfToken:string}>().csrfToken};}
 const admin=await login(staff.admin),front=await login(staff.front),cleaner=await login(staff.cleaner);
 function write(url:string,payload:object,who=front,method:'POST'|'PUT'='POST',key:string=randomUUID()){return app.app.inject({method,url:`/api${url}`,payload,headers:{cookie:who.cookie,origin,'x-csrf-token':who.csrf,'idempotency-key':key}});}
 function read(url:string,who=front){return app.app.inject({url:`/api${url}`,headers:{cookie:who.cookie}});}
 async function draft(payload:object){const id=randomUUID();const r=await write(`/reservation-drafts/${id}`,{expectedVersion:0,payload},front,'PUT');expect(r.statusCode,r.body).toBe(200);return DraftResponseSchema.parse(r.json()).draft;}
 async function create(payload:object){const d=await draft(payload);const r=await write('/reservations',{draftId:d.id,draftVersion:d.version});expect(r.statusCode,r.body).toBe(201);return ReservationResponseSchema.parse(r.json()).reservation;}
 return {app,admin,front,cleaner,login,write,read,draft,create};
}
export function teamPayload(count=0,mode:'PERSON'|'ROOM_BLOCK'='ROOM_BLOCK') {return {source:'TEAM',mode,during:{from:'2099-09-01',to:'2099-09-05'},contact:{name:'合成班主任',phone:null},referrer:null,remarks:'合成团队',members:Array.from({length:count},(_,i)=>({id:randomUUID(),personId:null,name:`合成团员${i+1}`,gender:i%2?'FEMALE':'MALE',phone:null,document:{action:'CLEAR'}}))};}
