import { afterEach, expect, it } from 'vitest';
import { rmSync } from 'node:fs';
import { BridgeRuntime } from '../src/runtime.js';
import { BridgeStore } from '../src/storage.js';
import { BelineAdapter } from '../src/beline-adapter.js';
import { BelineHttpTransport } from '../src/beline-transport.js';
import { BridgeError } from '../src/safety.js';
import type { BridgeTransport } from '../src/transport.js';
import { activate, device, directory, gate, lease } from './helpers.js';
import { rawBelineSimulator } from './beline-wire-simulator.js';
const paths:string[]=[];
afterEach(()=>{for(const path of paths.splice(0))rmSync(path,{recursive:true,force:true});});
function setup(){const path=directory();paths.push(path);const store=new BridgeStore(path),credential=activate(store);return {path,store,credential};}
it('DEV-04: initial silent wire probe completes after local READY and before the first READY heartbeat and claim',async()=>{
 const {store,credential}=setup(),wire=rawBelineSimulator([{body:{code:2,message:'synthetic'}}]);
 const adapter=new BelineAdapter(new BelineHttpTransport(wire.fetcher),'Asia/Shanghai');let localReady=false;const beats:unknown[]=[];
 const transport:BridgeTransport={request:async(route,body)=>{expect(localReady).toBe(true);if(route.endsWith('heartbeat')){beats.push(body);return {device:device(credential.deviceId)};}runtime.stop();return {command:null};}};
 const runtime=new BridgeRuntime(store,transport,adapter,{testMode:true,retryMs:1});await runtime.run(()=>{localReady=true;expect(wire.calls).toHaveLength(0);});
 expect(beats[0]).toMatchObject({adapterState:'READY'});expect(wire.calls).toHaveLength(1);
});
it('DEV-03 DEV-05 KEY-04: raw partial wire cards cross the real runtime journal and retry only the identical server report',async()=>{
 const {path,store,credential}=setup(),command=lease();if(command.payload.kind!=='ISSUE')throw new Error('synthetic issue');command.payload.lockCode='S-101';
 const wire=rawBelineSimulator([{body:{code:2,message:'synthetic'}},{body:{code:2,message:'SYNTHETIC_PRIVATE',data:[{card_id:'000abc-合成',card_no:37,guest_name:'SYNTHETIC_PRIVATE'}]}}]);
 const adapter=new BelineAdapter(new BelineHttpTransport(wire.fetcher),'Asia/Shanghai'),reports:{body:unknown;key:string}[]=[];let claims=0;
 const transport:BridgeTransport={request:async(route,body,key)=>{if(route.endsWith('heartbeat'))return {device:device(credential.deviceId)};if(route.endsWith('claim')){if(++claims===1)return {command};runtime.stop();return {command:null};}expect(store.get(command.id)?.result).toEqual(body);reports.push({body,key});if(reports.length===1)throw new BridgeError('TRANSPORT_FAILED');return {accepted:true};}};
 const runtime=new BridgeRuntime(store,transport,adapter,{testMode:true,retryMs:1});await runtime.run();
 expect(reports).toHaveLength(2);expect(reports[0]).toEqual(reports[1]);expect(wire.calls.map(call=>call.url.split('/').at(-1))).toEqual(['check','issue']);
 const reopened=new BridgeStore(path);try{expect(reopened.get(command.id)).toMatchObject({state:'ACK',result:{kind:'ISSUE',outcome:'FAILED',errorCode:'NO_CARD',cards:[{chipSerial:'000abc-合成',validFrom:'2099-01-01T00:00:00.000Z',validUntil:'2099-01-02T00:00:00.000Z'}]}});expect(JSON.stringify(reopened.get(command.id))).not.toMatch(/PRIVATE|guest_name|card_no/);}finally{reopened.close();}
});
it('DEV-04 DEV-05: a lease and even its timed-out late vendor request exclude subsequent health probes',async()=>{
 const {store,credential}=setup(),command=lease(),physical=gate<Response>(),reported=gate<void>();if(command.payload.kind!=='ISSUE')throw new Error('synthetic issue');command.payload.lockCode='S-101';
 let reads=0,writes=0,claims=0,now=0;
 const fetcher:typeof fetch=async url=>{if(String(url).endsWith('/key/check')){reads++;return new Response(JSON.stringify({code:2,message:'synthetic'}));}writes++;now=40000;return physical.promise;};
 const adapter=new BelineAdapter(new BelineHttpTransport(fetcher),'Asia/Shanghai',()=>now);
 const transport:BridgeTransport={request:async(route,body)=>{if(route.endsWith('heartbeat'))return {device:device(credential.deviceId)};if(route.endsWith('claim')){if(++claims===1)return {command};runtime.stop();return {command:null};}expect(body).toMatchObject({outcome:'UNKNOWN',errorCode:'NETWORK_TIMEOUT'});reported.resolve();return {accepted:true};}};
 const runtime=new BridgeRuntime(store,transport,adapter,{testMode:true,retryMs:1,heartbeatMs:3,physicalTimeoutMs:15}),run=runtime.run();
 try{await reported.promise;expect(reads).toBe(1);expect(writes).toBe(1);expect(claims).toBe(1);physical.resolve(new Response(JSON.stringify({code:0,message:'synthetic',data:[{card_id:'a'},{card_id:'b'}]})));await run;expect(reads).toBe(2);expect(writes).toBe(1);}finally{physical.resolve(new Response('{}'));runtime.stop();await run;}
});
it('DEV-05: STOP while an initial self-check ignores abort returns without any claim or physical write',async()=>{
 const {store}=setup(),entered=gate<void>(),pending=gate<Response>();let calls=0,serverCalls=0;
 const adapter=new BelineAdapter(new BelineHttpTransport(async()=>{calls++;entered.resolve();return pending.promise;}),'Asia/Shanghai');
 const runtime=new BridgeRuntime(store,{request:async()=>{serverCalls++;return {command:null};}},adapter,{testMode:true,retryMs:1});const run=runtime.run();
 try{await entered.promise;runtime.stop();await run;expect(calls).toBe(1);expect(serverCalls).toBe(0);}finally{pending.resolve(new Response(JSON.stringify({code:2,message:'synthetic'})));runtime.stop();await run;}
});

it('DEV-04 DEV-05: a self-check timeout permits heartbeat UNKNOWN but cannot claim while the aborted request remains unsettled',async()=>{
 const {store,credential}=setup(),pending=gate<Response>();let vendorCalls=0,claims=0,beats=0;
 const adapter=new BelineAdapter(new BelineHttpTransport(async()=>{vendorCalls++;return pending.promise;}),'Asia/Shanghai');
 const transport:BridgeTransport={request:async(route,body)=>{if(route.endsWith('heartbeat')){beats++;expect(body).toMatchObject({adapterState:'UNKNOWN'});runtime.stop();return {device:device(credential.deviceId)};}claims++;return {command:null};}};
 const runtime=new BridgeRuntime(store,transport,adapter,{testMode:true,retryMs:1,physicalTimeoutMs:15}),run=runtime.run();
 try{await run;expect(beats).toBe(1);expect(claims).toBe(0);expect(vendorCalls).toBe(1);}finally{pending.resolve(new Response(JSON.stringify({code:2,message:'synthetic'})));runtime.stop();await run;}
});

it('DEV-03 KEY-05: incomplete raw READ crosses runtime, durable journal and report without a fabricated start time',async()=>{
 const {path,store,credential}=setup(),command=lease('READ');
 const wire=rawBelineSimulator([{body:{code:2,message:'synthetic'}},{body:{code:0,message:'SYNTHETIC_PRIVATE',data:{card_id:'opaque-read',door_id:'S-101',card_type:1,begin_time:'',end_time:'2099-01-02 08:00',guest_name:'SYNTHETIC_PRIVATE'}}}]);
 const adapter=new BelineAdapter(new BelineHttpTransport(wire.fetcher),'Asia/Shanghai');let report:unknown;
 const transport:BridgeTransport={request:async(route,body)=>{if(route.endsWith('heartbeat'))return {device:device(credential.deviceId)};if(route.endsWith('claim'))return {command};report=body;expect(store.get(command.id)?.result).toEqual(body);runtime.stop();return {accepted:true};}};
 const runtime=new BridgeRuntime(store,transport,adapter,{testMode:true,retryMs:1});await runtime.run();
 const reopened=new BridgeStore(path);try{expect(reopened.get(command.id)).toMatchObject({state:'ACK',result:{kind:'READ',outcome:'UNKNOWN',card:null,observations:[{chipSerial:'opaque-read',lockCode:'S-101',guestCard:true,validFrom:null,validUntil:'2099-01-02T00:00:00.000Z'}]}});expect(reopened.get(command.id)?.result).toEqual(report);expect(JSON.stringify(report)).not.toMatch(/PRIVATE|guest_name/);}finally{reopened.close();}
 expect(wire.calls.map(call=>call.url.split('/').at(-1))).toEqual(['check','check']);
});
