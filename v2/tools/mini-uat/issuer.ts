import { timingSafeEqual } from 'node:crypto';
import { createWechatSimulator } from '../../packages/simulators/src/index.js';
export class UatRequestFailure extends Error { constructor(readonly status:number,readonly code:string,readonly safeMessage:string){super(code);} }
export function windowBudget(limit:number, now:()=>number=Date.now) {
 let reset=now()+60000,used=0;
 return ()=>{const time=now();if(time>=reset){reset=time+60000;used=0;}if(used>=limit)return false;used++;return true;};
}
export function requireUatKey(key:string,accessKey:unknown): asserts accessKey is string {
 if(typeof accessKey!=='string'||! /^[a-f0-9]{64}$/.test(accessKey)||!timingSafeEqual(Buffer.from(key,'hex'),Buffer.from(accessKey,'hex')))throw new UatRequestFailure(403,'UAT_ACCESS_DENIED','合成 UAT 访问凭据无效。');
}
export function createUatIssuer(key:string,now:()=>number=Date.now) {
 const simulator=createWechatSimulator({now}),outstanding=new Map<string,number>(),budget=windowBudget(30,now);
 return {
  appId:simulator.appId,
  async issue(accessKey:unknown,input:unknown) {
   requireUatKey(key,accessKey);
   if(!budget())throw new UatRequestFailure(429,'UAT_RATE_LIMITED','合成 UAT 请求过于频繁，请稍后重试。');
   if(typeof input!=='object'||input===null||Object.keys(input).length!==1||!('installationId'in input)||typeof input.installationId!=='string'||!/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i.test(input.installationId))throw new UatRequestFailure(400,'VALIDATION_ERROR','请提供本次安装的随机 UUID。');
   for(const [code,expires] of outstanding)if(expires<=now()){outstanding.delete(code);await simulator.exchange(code).catch(()=>undefined);}
   if(outstanding.size>=128)throw new UatRequestFailure(429,'UAT_RATE_LIMITED','合成登录码暂时过多，请稍后重试。');
   const code=simulator.issueCode(`synthetic-uat-${input.installationId.toLowerCase()}`);outstanding.set(code,now()+300000);return{code};
  },
  async exchange(code:string){outstanding.delete(code);return simulator.exchange(code);},
 };
}
