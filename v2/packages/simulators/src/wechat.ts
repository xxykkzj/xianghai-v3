import { randomBytes } from 'node:crypto';
/** One-use code provider for synthetic local tests. No WeChat transport or credentials. */
export function createWechatSimulator(options:{appId?:string;now?:()=>number}={}) {
 const appId=options.appId??'synthetic-hms-mini',now=options.now??Date.now;
 const codes=new Map<string,{openid:string;expires:number}>();
 return {appId,
  issueCode(openid:string){if(!openid.startsWith('synthetic-')||openid.length>256)throw new Error('SYNTHETIC_WECHAT_ID_REQUIRED');const code=`synthetic-${randomBytes(24).toString('hex')}`;codes.set(code,{openid,expires:now()+300000});return code;},
  async exchange(code:string){const value=codes.get(code);codes.delete(code);if(!value||value.expires<=now())throw new Error('SYNTHETIC_WECHAT_CODE_INVALID');return{appId,openid:value.openid};},
 };
}
