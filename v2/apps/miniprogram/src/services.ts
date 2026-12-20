import type { NativeApp } from './core/context.js';
// Each native page bundle reads the same App instance, never a second token store.
export const {api,auth,syntheticUat,subscribeAuth}=getApp<NativeApp>().globalData.services;
export function homePath():string{return auth.state==='UNBOUND'?'/pages/bind/index':auth.state==='SIGNED_OUT'?'/pages/login/index':auth.session?.capabilities.includes('tasks.read')?'/pages/tasks/index':'/pages/pending-role/index';}
export function routeHome():void{wx.reLaunch({url:homePath()});}
