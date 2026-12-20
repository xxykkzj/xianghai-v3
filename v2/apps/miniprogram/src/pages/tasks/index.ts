import {syntheticUat,api,auth,routeHome,subscribeAuth} from '../../services.js';
import {NativeTasks,viewTask} from '../../core/tasks.js';

let controller:NativeTasks|null=null;
let unsubscribe:(()=>void)|undefined;
let redirecting=false;
const allBuildings={id:'',name:'全部楼栋'};
const allFloors={id:'',name:'全部楼层'};
const emptyList={
 tasks:[] as (ReturnType<typeof viewTask>&{completionBlocked:boolean})[],
 buildings:[allBuildings],
 floors:[allFloors],
 buildingIndex:0,
 floorIndex:0,
 loading:false,
 error:'',
 more:false,
 completionError:'',
 completionSuccess:'',
 recoveries:[] as NativeTasks['recoveries'],
};

Page({
 data:{syntheticUat,...emptyList,name:''},
 onLoad(){
  redirecting=false;
  controller=new NativeTasks(api,()=>{
   const current=controller;
   if(!current)return;
   const {tasks,options,buildingId,floorId,loading,failure,nextCursor,completionError,completionSuccess,recoveries}=current;
   const buildings=[allBuildings,...options.buildings.map(({id,name})=>({id,name}))];
   const floors=[allFloors,...(options.buildings.find(item=>item.id===buildingId)?.floors??[])];
   this.setData({
    tasks:tasks.map(task=>({...viewTask(task),completionBlocked:current.completionBlocked(task.id)})),
    buildings,
    floors,
    buildingIndex:Math.max(0,buildings.findIndex(item=>item.id===buildingId)),
    floorIndex:Math.max(0,floors.findIndex(item=>item.id===floorId)),
    loading,
    error:failure?.message??'',
    more:nextCursor!==null,
    completionError,
    completionSuccess,
    recoveries,
   });
  });
  unsubscribe=subscribeAuth(()=>{
   if(auth.state!=='SIGNED_OUT')return;
   controller?.dispose();
   controller=null;
   this.setData({...emptyList,error:auth.failure?.message??'',name:''});
   const pages=getCurrentPages();
   if(!redirecting&&pages[pages.length-1]===this){redirecting=true;routeHome();}
  });
 },
 async onShow(){
  await auth.refresh();
  const session=auth.session;
  if(!session?.capabilities.includes('tasks.read')){
   if(!redirecting){redirecting=true;routeHome();}
   return;
  }
  this.setData({name:session.staff.name});
  const current=controller;
  if(!current?.restoreCompletions(`${session.staff.id}:${session.bindingId}`,()=>wx.getStorageInfoSync().keys))return;
  await Promise.all([current.loadOptions(),current.load(),current.reconcilePending()]);
 },
 onUnload(){unsubscribe?.();unsubscribe=undefined;controller?.dispose();controller=null;},
 building(event:WechatMiniprogram.PickerChange){
  const id=this.data.buildings[Number(event.detail.value)]?.id;
  if(id!==undefined&&id!==controller?.buildingId)void controller?.filterBy(id,'');
 },
 floor(event:WechatMiniprogram.PickerChange){
  const id=this.data.floors[Number(event.detail.value)]?.id;
  if(controller&&id!==undefined)void controller.filterBy(controller.buildingId,id);
 },
 refresh(){void controller?.load();},
 more(){void controller?.load(true);},
 complete(event:WechatMiniprogram.TouchEvent){
  const id:unknown=event.currentTarget.dataset['id'];
  const session=auth.session;
  if(typeof id==='string'&&session)void controller?.complete(id,`${session.staff.id}:${session.bindingId}`);
 },
 reconcile(event:WechatMiniprogram.TouchEvent){
  const id:unknown=event.currentTarget.dataset['id'];
  if(typeof id==='string')void controller?.reconcile(id);
 },
 detail(event:WechatMiniprogram.TouchEvent){
  const id:unknown=event.currentTarget.dataset['id'];
  if(typeof id==='string'&&/^[\da-f-]{36}$/i.test(id)&&!controller?.completionBlocked(id))wx.navigateTo({url:`/pages/task-detail/index?id=${id}`});
 },
 async logout(){await auth.logout();if(!redirecting){redirecting=true;routeHome();}},
});
