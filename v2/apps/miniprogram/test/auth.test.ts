import { expect,it } from 'vitest';
import { NativeAuth } from '../src/core/auth.js';
import { MiniClient,type NativePlatform } from '../src/core/runtime.js';
it('IAM-03 binding promotes same in-memory token and never persists invitation/code/token',async()=>{
 const writes:string[]=[];const storage=new Map<string,string>();let currentToken='';
 const session={scope:'MINIPROGRAM',staff:{id:'00000000-0000-4000-8000-000000000003',name:'合成保洁',status:'ACTIVE'},bindingId:'10000000-0000-4000-8000-000000000001',capabilities:['session.read','tasks.read'],expiresAt:'2030-01-01T00:00:00Z'};
 const p:NativePlatform={login:async()=>'synthetic-native-code',randomBytes:async()=>new Uint8Array(16).fill(1),confirm:async()=>true,storage:{get:k=>storage.get(k)??null,set:(k,v)=>{storage.set(k,v);},remove:k=>{storage.delete(k);}},http:input=>{writes.push(input.url);currentToken=input.headers['Authorization']??'';return{promise:Promise.resolve({statusCode:200,data:input.url.endsWith('/auth/login')?{state:'UNBOUND',token:'a'.repeat(64),expiresAt:'2030-01-01T00:00:00Z'}:input.url.endsWith('/binding')?{bound:true,bindingId:session.bindingId,staff:{id:session.staff.id,name:session.staff.name}}:{session}}),cancel(){}};}};
 const auth=new NativeAuth(new MiniClient(p,'https://synthetic.example.test'),()=>{});await auth.login();expect(auth.state).toBe('UNBOUND');await auth.bind('A'.repeat(43));expect(auth.state).toBe('BOUND');expect(currentToken).toBe('Bearer '+'a'.repeat(64));expect(writes.at(-1)).toMatch(/mini\/session$/);expect(storage.size).toBe(0);
});
it('IAM-04 delayed session read cannot restore a session after logout',async()=>{
 let release:(value:{statusCode:number;data:unknown})=>void=()=>{};const late=new Promise<{statusCode:number;data:unknown}>(resolve=>{release=resolve;});const session={scope:'MINIPROGRAM',staff:{id:'00000000-0000-4000-8000-000000000003',name:'合成保洁',status:'ACTIVE'},bindingId:'10000000-0000-4000-8000-000000000001',capabilities:['session.read','tasks.read'],expiresAt:'2030-01-01T00:00:00Z'};
 const p:NativePlatform={login:async()=>'synthetic',randomBytes:async()=>new Uint8Array(16),confirm:async()=>true,storage:{get:()=>null,set(){},remove(){}},http:input=>({promise:input.url.endsWith('/session')?late:Promise.resolve({statusCode:200,data:{ok:true}}),cancel(){}})};const api=new MiniClient(p,'https://synthetic.example.test');api.setToken('a'.repeat(64));const auth=new NativeAuth(api,()=>{});const read=auth.refresh();await auth.logout();release({statusCode:200,data:{session}});await read;expect(auth.state).toBe('SIGNED_OUT');expect(auth.session).toBeNull();
});
it('IAM-03 logout response loss clears local credentials but explicitly keeps the server outcome unconfirmed',async()=>{
 const p:NativePlatform={login:async()=>'synthetic',randomBytes:async()=>new Uint8Array(16),confirm:async()=>true,storage:{get:()=>null,set(){},remove(){}},http:()=>({promise:Promise.reject(new Error('Synthetic lost response')),cancel(){}})};
 const api=new MiniClient(p,'https://synthetic.example.test');api.setToken('a'.repeat(64));const auth=new NativeAuth(api,()=>{});await auth.logout();expect(api.hasToken()).toBe(false);expect(auth.state).toBe('SIGNED_OUT');expect(auth.failure?.code).toBe('LOGOUT_UNCONFIRMED');
});
