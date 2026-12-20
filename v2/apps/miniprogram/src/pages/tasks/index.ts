import {syntheticUat,api,auth,routeHome,subscribeAuth} from '../../services.js';
import {NativeTasks,viewTask} from '../../core/tasks.js';
let controller:NativeTasks|null=null;let unsubscribe:(()=>void)|undefined;let redirecting=false;
Page({
 data:{syntheticUat,tasks:[] as ReturnType<typeof viewTask>[],buildings:[{id:'',name:'全部楼栋'}],floors:[{id:'',name:'全部楼层'}],buildingIndex:0,floorIndex:0,loading:false,error:'',more:false,name:''},
 onLoad(){redirecting=false;controller=new NativeTasks(api,()=>{if(controller)this.setData({tasks:controller.tasks.map(viewTask),buildings:[{id:'',name:'全部楼栋'},...controller.options.buildings.map(({id,name})=>({id,name}))],floors:[{id:'',name:'全部楼层'},...(controller.options.buildings.find(item=>item.id===controller?.buildingId)?.floors??[])],loading:controller.loading,error:controller.failure?.message??'',more:controller.nextCursor!==null});});unsubscribe=subscribeAuth(()=>{if(auth.state!=='SIGNED_OUT')return;controller?.dispose();controller=null;this.setData({tasks:[],buildings:[{id:'',name:'全部楼栋'}],floors:[{id:'',name:'全部楼层'}],buildingIndex:0,floorIndex:0,loading:false,error:auth.failure?.message??'',more:false,name:''});const pages=getCurrentPages();if(!redirecting&&pages[pages.length-1]===this){redirecting=true;routeHome();}});},
 async onShow(){await auth.refresh();if(!auth.session?.capabilities.includes('tasks.read')){if(!redirecting){redirecting=true;routeHome();}return;}this.setData({name:auth.session.staff.name});await controller?.loadOptions();await controller?.load();},
 onUnload(){unsubscribe?.();unsubscribe=undefined;controller?.dispose();controller=null;},
 building(event:WechatMiniprogram.PickerChange){if(!controller)return;const index=Number(event.detail.value);controller.buildingId=this.data.buildings[index]?.id??'';controller.floorId='';this.setData({buildingIndex:index,floorIndex:0});void controller.load();},
 floor(event:WechatMiniprogram.PickerChange){if(!controller)return;const index=Number(event.detail.value);controller.floorId=this.data.floors[index]?.id??'';this.setData({floorIndex:index});void controller.load();},
 refresh(){void controller?.load();},more(){void controller?.load(true);},
 detail(event:WechatMiniprogram.TouchEvent){const id:unknown=event.currentTarget.dataset['id'];if(typeof id==='string'&&/^[\da-f-]{36}$/i.test(id))wx.navigateTo({url:`/pages/task-detail/index?id=${id}`});},
 async logout(){await auth.logout();if(!redirecting){redirecting=true;routeHome();}},
});
