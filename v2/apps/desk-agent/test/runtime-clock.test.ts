import { afterEach, expect, it, vi } from 'vitest';
import { rmSync } from 'node:fs';
import { normalizedSimulator, disabledAdapter } from '../src/adapter.js';
import { BridgeRuntime } from '../src/runtime.js';
import { BridgeStore } from '../src/storage.js';
import { activate, device, directory, lease, result } from './helpers.js';
const directories:string[]=[];
afterEach(()=>{vi.restoreAllMocks();for(const path of directories.splice(0))rmSync(path,{recursive:true,force:true});});
async function runWithBudget(offsetMs:number,options:{durationMs?:number;claimMs?:number;journalMs?:number;beforePhysicalMs?:number;invalidDate?:boolean}={}){
 const path=directory();directories.push(path);const store=new BridgeStore(path),credential=activate(store),command=lease();
 const serverAt=Date.parse('2026-10-03T00:00:00Z');let monotonic=0;
 command.claimedAt=new Date(serverAt).toISOString();command.unknownAfter=options.invalidDate?'invalid':new Date(serverAt+(options.durationMs??360000)).toISOString();
 vi.spyOn(Date,'now').mockImplementation(()=>serverAt+monotonic+offsetMs);
 const begin=store.begin.bind(store);vi.spyOn(store,'begin').mockImplementation(value=>{const record=begin(value);monotonic+=options.journalMs??0;return record;});
 const execute=vi.fn(async()=>{expect(store.get(command.id)?.state).toBe('INFLIGHT');return result();});
 const reports:unknown[]=[];let claims=0;
 const runtime:BridgeRuntime=new BridgeRuntime(store,{request:async(route,body)=>{
  if(route.endsWith('heartbeat'))return {device:device(credential.deviceId)};
  if(route.endsWith('claim')){if(++claims>1){runtime.stop();return {command:null};}monotonic+=options.claimMs??0;return {command};}
  expect(store.get(command.id)?.result).toEqual(body);reports.push(structuredClone(body));return {accepted:true};
 }},normalizedSimulator(true,execute),{testMode:true,retryMs:1,monotonicNow:()=>monotonic,log:event=>{if(event==='COMMAND_STARTED')monotonic+=options.beforePhysicalMs??0;}});
 try{await runtime.run();}finally{runtime.stop();vi.restoreAllMocks();}
 const reopened=new BridgeStore(path);try{return {executed:execute.mock.calls.length,reports,record:reopened.get(command.id)};}finally{reopened.close();}
}
it.each([-90000,0,90000])('DEV-05 R2: a fresh lease runs once when the local wall clock differs by %i ms',async offset=>{
 const actual=await runWithBudget(offset);expect(actual.executed).toBe(1);expect(actual.reports).toEqual([result()]);expect(actual.record?.state).toBe('ACK');
});
it.each([-1,299999,300000,329999])('DEV-05 R2: a %i ms server lease never bypasses the physical budget and safety reserve',async durationMs=>{
 const actual=await runWithBudget(-90000,{durationMs});expect(actual.executed).toBe(0);expect(actual.reports).toEqual([{kind:'ISSUE',outcome:'UNKNOWN',errorCode:'NETWORK_TIMEOUT',cards:[]}]);expect(actual.record?.state).toBe('ACK');
});
it('DEV-05 R2: the monotonic claim round trip consumes the lease even with a slow local wall clock',async()=>{
 const actual=await runWithBudget(-90000,{claimMs:120000});expect(actual.executed).toBe(0);expect(actual.reports[0]).toMatchObject({outcome:'UNKNOWN',errorCode:'NETWORK_TIMEOUT'});
});
it('DEV-05 R2: durable journal delay also consumes the relative deadline before physical execution',async()=>{
 const actual=await runWithBudget(-90000,{claimMs:25000,journalMs:5001});expect(actual.executed).toBe(0);expect(actual.reports[0]).toMatchObject({outcome:'UNKNOWN',errorCode:'NETWORK_TIMEOUT'});
});
it('DEV-05 R2: an entire 300 second physical budget still runs at the conservative remaining-time boundary',async()=>{
 const actual=await runWithBudget(90000,{claimMs:25000,journalMs:5000});expect(actual.executed).toBe(1);expect(actual.reports).toEqual([result()]);
});
it('DEV-05 R2: a pause after initial budget approval cannot start a now-stale physical call',async()=>{
 const actual=await runWithBudget(-90000,{beforePhysicalMs:30001});expect(actual.executed).toBe(0);expect(actual.reports[0]).toMatchObject({outcome:'UNKNOWN',errorCode:'NETWORK_TIMEOUT'});expect(actual.record?.state).toBe('ACK');
});
it('DEV-05 R2: malformed server dates never reach the journal or the adapter',async()=>{
 const actual=await runWithBudget(0,{invalidDate:true});expect(actual.executed).toBe(0);expect(actual.reports).toEqual([]);expect(actual.record).toBeNull();
});
it('DEV-05 R2: a synthetic monotonic clock cannot be supplied to a production runtime',()=>{
 const path=directory();directories.push(path);const store=new BridgeStore(path);
 try{expect(()=>new BridgeRuntime(store,null,disabledAdapter,{monotonicNow:()=>0})).toThrow('CONFIG_INVALID');}finally{store.close();}
});
