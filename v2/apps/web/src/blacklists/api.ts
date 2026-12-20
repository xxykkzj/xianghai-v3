import { onScopeDispose, ref, shallowRef } from 'vue';
import { BlacklistEntriesResponseSchema, BlacklistListQuerySchema, BlacklistOperationReceiptSchema } from '@hms/contracts';
import { request, toFailure, type RequestFailure } from '../api';
import { useSession } from '../stores/session';
import { useProtectedOperation } from '../reservations/operation';
export function useBlacklistOperation(scope:string,recovered:(body:unknown)=>Promise<void>){return useProtectedOperation(`blacklist:${scope}`,recovered,{url:key=>`/api/blacklist-operations/${key}`,schema:BlacklistOperationReceiptSchema,allowReentry:(url,method)=>{
 if(scope==='maintenance')return(method==='POST'&&url==='/api/blacklist-entries')||(method==='PUT'&&/^\/api\/blacklist-entries\/[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(url));
 if(scope==='import')return(method==='PUT'&&/^\/api\/blacklist-imports\/[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(url))||(method==='POST'&&/^\/api\/blacklist-imports\/[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}\/commit$/i.test(url));
 return false;
 }});}
export function useBlacklistSearch(){
 const session=useSession(),epoch=session.epoch,value=shallowRef<ReturnType<typeof BlacklistEntriesResponseSchema.parse>|null>(null),failure=shallowRef<RequestFailure|null>(null),loading=ref(false);
 let alive=true,sequence=0,controller:AbortController|null=null;
 async function search(input:ReturnType<typeof BlacklistListQuerySchema.parse>){const current=++sequence;controller?.abort();controller=new AbortController();value.value=null;failure.value=null;const csrfToken=session.session?.csrfToken;if(!alive||session.epoch!==epoch||!session.has('blacklist.manage')||!csrfToken)return;loading.value=true;try{const result=await request('/api/blacklist-entries/search',BlacklistEntriesResponseSchema,{method:'POST',body:BlacklistListQuerySchema.parse(input),csrfToken,idempotencyKey:crypto.randomUUID(),signal:controller.signal});if(alive&&current===sequence&&session.epoch===epoch)value.value=result;}catch(error:unknown){if(alive&&current===sequence&&session.epoch===epoch){failure.value=toFailure(error);if([401,403].includes(failure.value.httpStatus??0))await session.refresh();}}finally{if(current===sequence)loading.value=false;}}
 onScopeDispose(()=>{alive=false;sequence++;controller?.abort();value.value=null;});return{value,failure,loading,search};
}
