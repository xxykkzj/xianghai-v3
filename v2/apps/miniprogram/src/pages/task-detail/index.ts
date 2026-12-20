import {syntheticUat,api,auth,routeHome,subscribeAuth} from '../../services.js';
import {NativeTaskDetail,viewTask} from '../../core/tasks.js';
import {displayBeijingInstant} from '../../core/time.js';
let controller:NativeTaskDetail|null=null;let unsubscribe:(()=>void)|undefined;let redirecting=false;
const stateLabels={AVAILABLE:'可入住',CLOSED:'停用',IN_HOUSE:'在住',NEEDS_CLEANING:'待清扫',HELD:'已预留',NON_GUEST:'辅助房'} as const;
Page({
 data:{syntheticUat,task:null as ReturnType<typeof viewTask>|null,loading:false,error:'',success:'',pending:false,busy:false,blocked:false,roomState:'',completedAt:''},
 onLoad(options){redirecting=false;const id=options['id'];if(!id||!/^[\da-f-]{36}$/i.test(id)||!auth.session){routeHome();return;}controller=new NativeTaskDetail(api,id,`${auth.session.staff.id}:${auth.session.bindingId}`,()=>{if(!controller)return;const task=controller.value?.task;this.setData({task:task?viewTask(task):null,loading:controller.loading,error:(controller.operation.failure??controller.failure)?.message??'',success:controller.operation.success,pending:controller.operation.pending!==null,busy:controller.operation.busy,blocked:controller.operation.blocked,roomState:controller.value?stateLabels[controller.value.roomState.baseState]:'',completedAt:task?.completedAt?displayBeijingInstant(task.completedAt):''});});unsubscribe=subscribeAuth(()=>{if(auth.state!=='SIGNED_OUT')return;controller?.dispose();controller=null;this.setData({task:null,loading:false,error:auth.failure?.message??'',success:'',pending:false,busy:false,blocked:true,roomState:'',completedAt:''});const pages=getCurrentPages();if(!redirecting&&pages[pages.length-1]===this){redirecting=true;routeHome();}});},
 async onShow(){
  await auth.refresh();
  if(!auth.session?.capabilities.includes('tasks.read')){if(!redirecting){redirecting=true;routeHome();}return;}
  const current=controller;
  if(current?.operation.pending){
   await current.operation.reconcile();
   if(controller!==current||current.operation.success)return;
  }
  await current?.load();
 },
 onUnload(){unsubscribe?.();unsubscribe=undefined;controller?.dispose();controller=null;},
 refresh(){void controller?.load();},claim(){void controller?.act('claim');},start(){void controller?.act('start');},complete(){void controller?.act('complete');},reconcile(){void controller?.operation.reconcile();},
});
