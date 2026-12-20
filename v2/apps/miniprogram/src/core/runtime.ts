import { apiErrorSchema as ApiErrorSchema } from '@hms/contracts/errors';
import { TaskCompleteSchema, TaskResponseSchema, type TaskSummary } from '@hms/contracts/housekeeping';
// Native engines can expose a stub Function constructor; use Zod's interpreter for every validation.
export const nativeParseOptions = { jitless: true } as const;
export type Schema<T> = { parse(value: unknown, options?: { jitless: boolean }): T };
export interface HttpInput { url:string; method:'GET'|'POST'; headers:Record<string,string>; body?:unknown }
export interface ReadHandle<T> { promise:Promise<T>; cancel():void }
export interface NativePlatform {
  login():Promise<string>;
  randomBytes():Promise<Uint8Array>;
  confirm(title:string,message:string):Promise<boolean>;
  http(input:HttpInput):ReadHandle<{statusCode:number;data:unknown}>;
  storage:{get(key:string):string|null;set(key:string,value:string):void;remove(key:string):void};
}
const failureBrand = Symbol.for('hms.mini.failure');
export class MiniFailure extends Error {
  readonly [failureBrand] = true;
  constructor(readonly kind:'rejected'|'unknown',readonly code:string,message:string,readonly status?:number) { super(message);this.name='MiniFailure'; }
}
export function failureOf(value:unknown):MiniFailure {
  if(value instanceof MiniFailure)return value;
  // App and page bundles have different constructors; only our branded, validated errors cross this boundary.
  if(typeof value==='object'&&value!==null&&failureBrand in value&&value[failureBrand]===true&&'kind'in value&&(value.kind==='rejected'||value.kind==='unknown')&&'code'in value&&typeof value.code==='string'&&'message'in value&&typeof value.message==='string'&&(!('status'in value)||value.status===undefined||(typeof value.status==='number'&&Number.isInteger(value.status)&&value.status>=100&&value.status<=599)))return new MiniFailure(value.kind,value.code,value.message,'status'in value?value.status as number|undefined:undefined);
  return new MiniFailure('unknown','CONNECTION_INTERRUPTED','连接中断，结果尚未确认。请核对原操作，勿重复提交。');
}
export class MiniClient {
  private token:string|null=null;private generation=0;private sessionListeners=new Set<(failure:MiniFailure)=>void>();
  constructor(readonly platform:NativePlatform,private readonly baseUrl:string,private readonly additionalOrigin?: (origin:string)=>boolean) {}
  setToken(value:string):void { ++this.generation;this.token=value; }
  hasToken():boolean{return this.token!==null;}
  clear():void{++this.generation;this.token=null;}
  onSessionInvalidated(listener:(failure:MiniFailure)=>void):()=>void{this.sessionListeners.add(listener);return()=>{this.sessionListeners.delete(listener);};}
  private call<T>(path:string,schema:Schema<T>,method:'GET'|'POST',body?:unknown,key?:string):ReadHandle<T>{
    if(!/^\/api\/mini\/[a-z\d/?=&%-]+$/i.test(path)||path.includes('..'))throw new MiniFailure('rejected','FORBIDDEN','此凭据只能访问保洁小程序。');
    if(!/^https:\/\/[^/?#]+(?:\/[^?#]*)?$/.test(this.baseUrl)&&!this.additionalOrigin?.(this.baseUrl))throw new MiniFailure('rejected','SERVICE_UNCONFIGURED','服务地址尚未配置，请联系管理员。');
    const requestToken=this.token,requestGeneration=this.generation;
    const headers:Record<string,string>={'Accept':'application/json'};if(this.token)headers['Authorization']=`Bearer ${this.token}`;if(key)headers['idempotency-key']=key;if(body!==undefined)headers['Content-Type']='application/json';
    const handle=this.platform.http({url:this.baseUrl.replace(/\/$/,'')+path,method,headers,...(body===undefined?{}:{body})});
    const promise=handle.promise.then(response=>{
      if(requestToken!==null&&requestGeneration!==this.generation)throw new MiniFailure('rejected','SESSION_EXPIRED','原会话已失效，请重新登录后核对。',401);
      if(response.statusCode===401){const parsed=ApiErrorSchema.safeParse(response.data,nativeParseOptions);const failure=new MiniFailure('rejected',parsed.success?parsed.data.code:'SESSION_EXPIRED',parsed.success?parsed.data.message:'登录会话已失效，请重新登录。',401);if(requestToken!==null){this.clear();for(const listener of [...this.sessionListeners])listener(failure);}throw failure;}
      if(response.statusCode<200||response.statusCode>=300){const parsed=ApiErrorSchema.safeParse(response.data,nativeParseOptions);if(!parsed.success)throw new MiniFailure('unknown','RESPONSE_UNRECOGNIZED','未能识别服务器结果，请核对后再继续。');throw new MiniFailure(response.statusCode>=500?'unknown':'rejected',parsed.data.code,parsed.data.message,response.statusCode);}
      try{return schema.parse(response.data,nativeParseOptions);}catch{throw new MiniFailure('unknown','RESPONSE_UNRECOGNIZED','服务器结果不完整，请核对后再继续。');}
    }).catch((error:unknown)=>{throw failureOf(error);});
    return {promise,cancel:()=>handle.cancel()};
  }
  read<T>(path:string,schema:Schema<T>):ReadHandle<T>{return this.call(path,schema,'GET');}
  send<T>(path:string,body:unknown,schema:Schema<T>,key:string):Promise<T>{return this.call(path,schema,'POST',body,key).promise;}
}
export async function createOperationId(platform:NativePlatform):Promise<string>{
  try {const bytes=await platform.randomBytes();if(bytes.length!==16)throw new Error('length');bytes[6]=(bytes[6]!&15)|64;bytes[8]=(bytes[8]!&63)|128;const text=Array.from(bytes,byte=>byte.toString(16).padStart(2,'0')).join('');return `${text.slice(0,8)}-${text.slice(8,12)}-${text.slice(12,16)}-${text.slice(16,20)}-${text.slice(20)}`;}
  catch{throw new MiniFailure('rejected','RANDOM_UNAVAILABLE','无法建立安全操作编号，尚未提交。请更新微信后重试。');}
}
export class LatestRead {
  private epoch=0;private handle:ReadHandle<unknown>|null=null;
  async run<T>(handle:ReadHandle<T>,accept:(value:T)=>void,reject?:(error:MiniFailure)=>void):Promise<void>{this.cancel();const current=this.epoch;this.handle=handle;try{const value=await handle.promise;if(current===this.epoch)accept(value);}catch(error:unknown){if(current===this.epoch)reject?.(failureOf(error));}finally{if(current===this.epoch)this.handle=null;}}
  cancel():void{++this.epoch;this.handle?.cancel();this.handle=null;}
}
export type OperationReceipt = {state:'NOT_FOUND'}|{state:'COMPLETED';status:number;body:unknown};
type OperationRoom = Pick<TaskSummary['room'], 'buildingName'|'number'>;
export class NativeOperation {
  pending:string|null=null;busy=false;failure:MiniFailure|null=null;success='';
  room:OperationRoom|null=null;
  private memory:{path:string;body:unknown;schema:Schema<unknown>}|null=null;
  private restoredCompletion: unknown;
  private alive=true;
  constructor(private readonly api:MiniClient,private readonly storageKey:string,private readonly receiptPath:(key:string)=>string,private readonly receiptSchema:Schema<OperationReceipt>,private readonly accept:(body:unknown)=>void,private readonly changed:()=>void,private readonly completionPath?:string){
    try {
      const stored = api.platform.storage.get(storageKey);
      if (stored === null) return;
      let key: unknown = stored;
      if (completionPath && stored.startsWith('{')) {
        const record = JSON.parse(stored) as { key?: unknown; action?: unknown; expectedVersion?: unknown; buildingName?: unknown; roomNumber?: unknown };
        key = record.key;
        if (typeof record.roomNumber === 'string') this.room = { buildingName: typeof record.buildingName === 'string' ? record.buildingName : '', number: record.roomNumber };
        if (record.action === 'complete') {
          const input = TaskCompleteSchema.safeParse({ expectedVersion: record.expectedVersion, confirmed: true }, nativeParseOptions);
          if (input.success) this.restoredCompletion = input.data;
        }
      }
      if (typeof key !== 'string' || !/^[a-f\d]{8}(-[a-f\d]{4}){3}-[a-f\d]{12}$/i.test(key)) throw new Error('key');
      this.pending=key;this.failure=new MiniFailure('unknown','OUTCOME_UNKNOWN','上次提交结果尚未确认，请先核对原操作。');
    } catch { this.failure=new MiniFailure('rejected','RECOVERY_UNAVAILABLE','无法读取本机核对编号，请联系管理员。'); }
  }
  get blocked():boolean{return !this.alive||this.busy||this.pending!==null||this.failure?.code==='RECOVERY_UNAVAILABLE';}
  get roomLabel():string{return [this.room?.buildingName,this.room?.number].filter(Boolean).join(' ');}
  private notify():void{if(this.alive)this.changed();}
  private clear():void{try{this.api.platform.storage.remove(this.storageKey);this.pending=null;this.memory=null;this.restoredCompletion=undefined;}catch{throw new MiniFailure('rejected','RECOVERY_UNAVAILABLE','服务器结果已确认，但本机核对编号无法清理。请保留编号并联系管理员。');}}
  private complete(body:unknown):void{this.accept(body);this.clear();this.failure=null;this.success='操作已确认，任务已更新。';}
  private reject(error:unknown,receipt=false):void{
    this.failure=failureOf(error);
    if(receipt&&this.failure.status!==401&&this.failure.status!==403){this.failure=new MiniFailure('unknown',this.failure.code,'尚未确认原操作结果，请继续核对。'+this.failure.message,this.failure.status);return;}
    if(this.failure.code==='OPERATION_ABANDONED')this.failure=new MiniFailure('rejected',this.failure.code,'上次操作没有送达，请重新办理',this.failure.status);
    if(this.failure.kind==='rejected'&&![401,403].includes(this.failure.status??0)&&this.failure.code!=='RECOVERY_UNAVAILABLE'&&this.failure.code!=='IDEMPOTENCY_CONFLICT'){try{this.clear();}catch(e:unknown){this.failure=failureOf(e);}}
  }
  async run(path:string,body:unknown,schema:Schema<unknown>,confirmation?:{title:string;message:string},room?:OperationRoom):Promise<void>{
    if(this.blocked)return;this.busy=true;this.failure=null;this.success='';this.notify();
    try {
      if (confirmation && !await this.api.platform.confirm(confirmation.title,confirmation.message)) return;
      if (!this.alive) return;
      const key = await createOperationId(this.api.platform);
      if (!this.alive) return;
      try {
        const location = room ? { buildingName: room.buildingName, roomNumber: room.number } : {};
        const stored = path === this.completionPath
          ? JSON.stringify({ key, action: 'complete', ...location, at: new Date().toISOString(), expectedVersion: TaskCompleteSchema.parse(body, nativeParseOptions).expectedVersion })
          : room && this.completionPath ? JSON.stringify({ key, ...location }) : key;
        this.api.platform.storage.set(this.storageKey, stored);
        if (room) this.room = room;
      } catch { throw new MiniFailure('rejected','RECOVERY_UNAVAILABLE','无法保存核对编号，尚未提交。请恢复存储后再试。'); }
      this.pending=key;this.memory={path,body,schema};
      await this.transmit(this.memory,key);
    } catch(error:unknown) {if(this.alive)this.reject(error);} finally {this.busy=false;this.notify();}
  }
  private async transmit(input:NonNullable<NativeOperation['memory']>,key:string):Promise<void>{
    try { const result=await this.api.send(input.path,input.body,input.schema,key);if(this.alive)this.complete(result); }
    catch(error:unknown) { if(this.alive)this.reject(error); }
  }
  async reconcile():Promise<void>{
    if (!this.alive || !this.pending || this.busy) return;
    const key = this.pending;
    this.busy=true;this.failure=null;this.notify();
    try {
      if (this.memory && !this.completionPath) { await this.transmit(this.memory,key); return; }
      const path=this.receiptPath(key);
      let receipt=await this.api.read(path,this.receiptSchema).promise;
      if (!this.alive) return;
      if (receipt.state === 'NOT_FOUND' && this.completionPath) {
        const original = this.memory ?? (this.restoredCompletion === undefined ? null : {
          path: this.completionPath, body: this.restoredCompletion, schema: TaskResponseSchema,
        });
        if (original) { await this.transmit(original,key); return; }
        receipt = await this.api.send(path+'/abandon',{},this.receiptSchema,key);
        if (!this.alive) return;
      }
      if (receipt.state === 'NOT_FOUND') {
        this.failure=new MiniFailure('unknown','OUTCOME_UNKNOWN','尚未找到回执，不能判定原操作未执行。请稍后继续核对。');
      } else if (receipt.status >= 400) {
        const error=ApiErrorSchema.parse(receipt.body,nativeParseOptions);
        this.reject(new MiniFailure(receipt.status>=500?'unknown':'rejected',error.code,error.message,receipt.status));
      } else this.complete(receipt.body);
    } catch(error:unknown) { if(this.alive)this.reject(error,true); }
    finally { this.busy=false;this.notify(); }
  }
  invalidate(failure:MiniFailure):void{this.alive=false;this.memory=null;this.busy=false;this.failure=failure;this.success='';}
  dispose():void{this.alive=false;this.memory=null;}
}
