import { nativeParseOptions } from './runtime.js';
import { TaskOptionsSchema,TaskPageSchema,TaskResponseSchema,TaskOperationReceiptSchema,type TaskSummary,type TaskOptions,type TaskResponse } from '@hms/contracts/housekeeping';
import { MiniClient,LatestRead,NativeOperation,MiniFailure,failureOf } from './runtime.js';
export const typeLabels={CLEANING:'清扫',MAINTENANCE:'维修',INSPECTION:'巡房'} as const;
export const statusLabels={PENDING:'待处理',IN_PROGRESS:'进行中',DONE:'已完成',CANCELLED:'已取消'} as const;
export function viewTask(task:TaskSummary){return {...task,typeLabel:typeLabels[task.type],statusLabel:statusLabels[task.status],canClaim:task.allowedActions.includes('CLAIM'),canStart:task.allowedActions.includes('START'),canComplete:task.type!=='MAINTENANCE'&&task.allowedActions.includes('COMPLETE')};}

const taskStoragePrefix=(principal:string)=>`hms:mini:task:${principal}:`;
function taskOperation(api:MiniClient,taskId:string,principal:string,accept:(body:unknown)=>void,changed:()=>void):NativeOperation{
 return new NativeOperation(api,taskStoragePrefix(principal)+taskId,key=>`/api/mini/tasks/${taskId}/operations/${key}`,TaskOperationReceiptSchema,accept,changed,`/api/mini/tasks/${taskId}/complete`);
}

function completeTask(operation:NativeOperation,task:TaskSummary):Promise<void>{
 return operation.run(`/api/mini/tasks/${task.id}/complete`,{expectedVersion:task.version,confirmed:true},TaskResponseSchema,{
  title:'确认完成任务',
  message:`${task.room.buildingName} ${task.room.floorName} ${task.room.number}：请确认已实际完成${typeLabels[task.type]}。`,
 },task.room);
}

type TaskCompletion={operation:NativeOperation;refresh:boolean};

export class NativeTasks {
 tasks:TaskSummary[]=[];
 options:TaskOptions={buildings:[],assignees:[]};
 nextCursor:string|null=null;
 loading=false;
 failure:MiniFailure|null=null;
 completionError='';
 completionSuccess='';
 private readonly completions=new Map<string,TaskCompletion>();
 private filters={buildingId:'',floorId:''};
 private readonly completedIds=new Set<string>();
 private readonly listRead=new LatestRead();
 private readonly optionRead=new LatestRead();
 private readonly stopInvalidation:()=>void;

 constructor(private readonly api:MiniClient,private readonly changed:()=>void){this.stopInvalidation=api.onSessionInvalidated(error=>{this.clearAccess(error);});}
 get buildingId():string{return this.filters.buildingId;}
 get floorId():string{return this.filters.floorId;}
 completionBlocked(taskId:string):boolean{return this.completions.has(taskId);}
 get recoveries(){
  return [...this.completions].flatMap(([id,{operation,refresh}])=>{
   if(!operation.pending&&operation.failure?.code!=='RECOVERY_UNAVAILABLE')return [];
   const room=this.tasks.find(task=>task.id===id)?.room;
   return [{id,room:room?`${room.buildingName} ${room.number}`:operation.roomLabel||'房间待确认',busy:operation.busy||refresh,pending:!!operation.pending,error:operation.failure?.message??''}];
  });
 }

 private clearAccess(error:MiniFailure):void{
  this.clear();
  this.failure=error;
  this.changed();
 }

 async loadOptions():Promise<void>{try{await this.optionRead.run(this.api.read('/api/mini/tasks/options',TaskOptionsSchema),value=>{this.options=value;this.changed();},error=>{if(error.status===401||error.status===403){this.clearAccess(error);return;}this.failure=error;this.changed();});}catch(error:unknown){this.failure=failureOf(error);this.changed();}}

 async filterBy(buildingId:string,floorId:string):Promise<void>{
  if(buildingId===this.buildingId&&floorId===this.floorId)return;
  this.filters={buildingId,floorId};
  await this.load();
 }

 async load(more=false,keepRows=false):Promise<void>{
  if(more&&(this.loading||!this.nextCursor))return;
  if(!more){
   this.listRead.cancel();
   if(!keepRows){
    this.tasks=[];
    this.nextCursor=null;
   }
  }
  const params=[this.buildingId?`buildingId=${this.buildingId}`:'',this.floorId?`floorId=${this.floorId}`:'',more&&this.nextCursor?`after=${this.nextCursor}`:''].filter(Boolean).join('&');
  this.loading=true;
  this.failure=null;
  this.changed();
  let continuation:Promise<void>|undefined;
  try{
   await this.listRead.run(this.api.read('/api/mini/tasks'+(params?'?'+params:''),TaskPageSchema),value=>{
    // A read started before completion can still contain the finished task.
    const tasks=value.tasks.filter(task=>!this.completedIds.has(task.id));
    this.tasks=more?[...this.tasks,...tasks]:tasks;
    this.nextCursor=value.nextCursor;
    this.loading=false;
    if(!this.tasks.length&&this.nextCursor)continuation=this.load(true);
    else this.changed();
   },error=>{
    if(error.status===401||error.status===403){this.clearAccess(error);return;}
    this.failure=error;
    this.loading=false;
    this.changed();
   });
  }catch(error:unknown){
   this.failure=failureOf(error);
   this.loading=false;
   this.changed();
  }
  await continuation;
 }

 private openCompletion(taskId:string,principal:string):TaskCompletion{
  const operation=taskOperation(this.api,taskId,principal,body=>{
   const response=TaskResponseSchema.safeParse(body,nativeParseOptions);
   if(!response.success||response.data.task.id!==taskId){
    throw new MiniFailure('unknown','RESPONSE_UNRECOGNIZED','无法确认该任务的处理结果，请核对原操作。');
   }
   if(response.data.task.status!=='DONE'){
    // The same storage key can hold a detail-page claim or start.
    completion.refresh=true;
    return;
   }
   this.completedIds.add(taskId);
   this.tasks=this.tasks.filter(item=>item.id!==taskId);
  },this.changed);
  const completion={operation,refresh:false};
  this.completions.set(taskId,completion);
  return completion;
 }

 restoreCompletions(principal:string,readKeys:()=>readonly string[]):boolean{
  const prefix=taskStoragePrefix(principal);
  try{
   // A successful completion can already be absent from the pending-task list.
   for(const key of readKeys()){
    if(!key.startsWith(prefix))continue;
    const taskId=key.slice(prefix.length);
    if(/^[a-f\d]{8}(-[a-f\d]{4}){3}-[a-f\d]{12}$/i.test(taskId)&&!this.completions.has(taskId)){
     const {operation}=this.openCompletion(taskId,principal);
     if(!operation.blocked)this.completions.delete(taskId);
    }
   }
  }catch{
   this.clearAccess(new MiniFailure('rejected','RECOVERY_UNAVAILABLE','无法读取本机核对编号，请联系管理员。'));
   return false;
  }
  this.changed();
  return true;
 }

 async reconcilePending():Promise<void>{
  await Promise.all([...this.completions.keys()].map(id=>this.reconcile(id)));
 }

 async reconcile(taskId:string):Promise<void>{
  const completion=this.completions.get(taskId);
  if(!completion?.operation.pending||completion.operation.busy||completion.refresh)return;
  const {operation}=completion;
  await operation.reconcile();
  await this.finishCompletion(taskId,completion);
  if(this.completions.get(taskId)!==completion||!operation.pending||operation.room?.buildingName)return;
  // Older entries can contain only the key or room number, and the row may be outside the filter.
  try{
   const task=this.tasks.find(task=>task.id===taskId)
    ??(await this.api.read(`/api/mini/tasks/${taskId}`,TaskResponseSchema).promise).task;
   if(task.id!==taskId||this.completions.get(taskId)!==completion)return;
   operation.room=task.room;
   this.changed();
  }catch{
   // The original key is still needed when the connection returns.
  }
 }

 async complete(taskId:string,principal:string):Promise<void>{
  const task=this.tasks.find(item=>item.id===taskId);
  if(task?.type!=='CLEANING'||!task.allowedActions.includes('COMPLETE')||this.completions.has(taskId))return;
  const completion=this.openCompletion(taskId,principal);
  const {operation}=completion;
  if(operation.blocked){this.changed();return;}
  this.completionError='';
  this.completionSuccess='';
  await completeTask(operation,task);
  await this.finishCompletion(taskId,completion);
 }

 private async finishCompletion(taskId:string,completion:TaskCompletion):Promise<void>{
  if(this.completions.get(taskId)!==completion)return;
  const {operation,refresh}=completion;
  const settled=!operation.blocked;
  if(refresh||operation.failure?.code==='RESPONSE_UNRECOGNIZED'||(settled&&operation.failure?.status)){
   completion.refresh=true;
   await this.load(false,true);
   if(this.completions.get(taskId)!==completion)return;
  }
  completion.refresh=false;
  if(settled){
   this.completions.delete(taskId);
   operation.dispose();
   this.completionError=operation.failure?.message??'';
   this.completionSuccess=refresh?'':operation.success;
  }
  this.changed();
  if(this.completedIds.has(taskId)&&!this.tasks.length)await this.load(true);
 }

 private clear():void{
  this.listRead.cancel();
  this.optionRead.cancel();
  for(const {operation} of this.completions.values())operation.dispose();
  this.completions.clear();
  this.completionError='';
  this.completionSuccess='';
  this.tasks=[];
  this.completedIds.clear();
  this.options={buildings:[],assignees:[]};
  this.filters={buildingId:'',floorId:''};
  this.nextCursor=null;
  this.loading=false;
 }

 dispose():void{this.stopInvalidation();this.clear();}
}
export class NativeTaskDetail {
 value:TaskResponse|null=null;loading=false;failure:MiniFailure|null=null;operation:NativeOperation;private read=new LatestRead();private readonly stopInvalidation:()=>void;
 constructor(private readonly api:MiniClient,readonly taskId:string,principal:string,private readonly changed:()=>void){this.operation=taskOperation(api,taskId,principal,body=>{this.read.cancel();this.value=TaskResponseSchema.parse(body,nativeParseOptions);this.loading=false;},changed);this.stopInvalidation=api.onSessionInvalidated(error=>{this.read.cancel();this.value=null;this.loading=false;this.failure=error;this.operation.invalidate(error);this.changed();});}
 async load():Promise<void>{this.loading=true;this.failure=null;this.changed();try{await this.read.run(this.api.read(`/api/mini/tasks/${this.taskId}`,TaskResponseSchema),value=>{this.value=value;this.loading=false;this.changed();},error=>{if(error.status===401||error.status===403){this.value=null;this.operation.success='';}this.failure=error;this.loading=false;this.changed();});}catch(error:unknown){this.failure=failureOf(error);this.loading=false;this.changed();}}
 async act(action:'claim'|'start'|'complete'):Promise<void>{const task=this.value?.task;if(!task||!task.allowedActions.includes(action.toUpperCase() as 'CLAIM'|'START'|'COMPLETE')||(action==='complete'&&task.type==='MAINTENANCE')){this.failure=new MiniFailure('rejected','FORBIDDEN','当前任务不允许此操作，请刷新任务。');this.changed();return;}if(action==='complete')await completeTask(this.operation,task);else await this.operation.run(`/api/mini/tasks/${task.id}/${action}`,{expectedVersion:task.version},TaskResponseSchema,undefined,task.room);if(this.operation.failure?.status===401||this.operation.failure?.status===403){this.value=null;this.operation.success='';this.changed();}}
 dispose():void{this.stopInvalidation();this.read.cancel();this.operation.dispose();this.value=null;}
}
