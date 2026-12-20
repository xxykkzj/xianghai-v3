import type { NativePlatform } from './runtime.js';
export const wxPlatform:NativePlatform={
  login:()=>new Promise((resolve,reject)=>wx.login({success:result=>{if(result.code)resolve(result.code);else reject(new Error('Login code missing'));},fail:()=>reject(new Error('Native login failed'))})),
  randomBytes:()=>new Promise((resolve,reject)=>wx.getRandomValues({length:16,success:result=>resolve(new Uint8Array(result.randomValues)),fail:()=>reject(new Error('Secure randomness unavailable'))})),
  confirm:(title,message)=>new Promise((resolve,reject)=>wx.showModal({title,content:message,confirmText:'确认完成',cancelText:'返回核对',success:result=>resolve(result.confirm),fail:()=>reject(new Error('Confirmation unavailable'))})),
  storage:{get:key=>{const value:unknown=wx.getStorageSync(key);if(value==='')return null;if(typeof value!=='string')throw new Error('Invalid stored reference');return value;},set:(key,value)=>wx.setStorageSync(key,value),remove:key=>wx.removeStorageSync(key)},
  http:input=>{let task:WechatMiniprogram.RequestTask|undefined;return{promise:new Promise((resolve,reject)=>{task=wx.request({url:input.url,method:input.method,header:input.headers,data:input.body===undefined?'':JSON.stringify(input.body),timeout:15000,dataType:'json',success:response=>resolve({statusCode:response.statusCode,data:response.data}),fail:()=>reject(new Error('Request interrupted'))});}),cancel:()=>task?.abort()};},
};
