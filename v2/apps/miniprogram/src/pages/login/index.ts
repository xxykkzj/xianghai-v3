import {syntheticUat,auth,subscribeAuth,routeHome} from '../../services.js';
let unsubscribe:(()=>void)|undefined;
Page({data:{syntheticUat,busy:false,error:''},onLoad(){unsubscribe=subscribeAuth(()=>{this.setData({busy:auth.busy,error:auth.failure?.message??''});});},onShow(){this.setData({busy:auth.busy,error:auth.failure?.message??''});},onUnload(){unsubscribe?.();},async login(){await auth.login();if(auth.state!=='SIGNED_OUT')routeHome();}});
