/** Synthetic HTTP exercise against the fixed localhost development entry. */
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
const base='http://127.0.0.1:5173';
const statePath=new URL('../../.runtime/dev/m3-restart.json',import.meta.url);
const mode=process.argv[2];assert.ok(['prepare','verify'].includes(mode),'Use prepare before restart, verify after restart.');
const login=await fetch(`${base}/api/dev/login`,{method:'POST',headers:{origin:base,'content-type':'application/json','idempotency-key':randomUUID()},body:JSON.stringify({staffId:'00000000-0000-4000-8000-000000000001'})});
assert.equal(login.status,201);const identity=await login.json();const cookie=login.headers.getSetCookie().map(c=>c.split(';')[0]).join('; ');
async function request(method,path,body,key=randomUUID()){
 const res=await fetch(base+'/api'+path,{method,headers:{cookie,...(method==='GET'?{}:{origin:base,'x-csrf-token':identity.csrfToken,'content-type':'application/json','idempotency-key':key})},...(body===undefined?{}:{body:JSON.stringify(body)})});const result=await res.json();assert.ok(res.ok,`${method} ${path}: ${res.status} ${result.code??''}`);return result;
}
const businessDate=instant=>new Date(instant+8*3600000).toISOString().slice(0,10);
if(mode==='prepare'){
 const from=businessDate(Date.now()),to=businessDate(Date.now()+2*86400000),draftId=randomUUID();
 const members=[0,1].map(i=>({id:randomUUID(),personId:null,name:`合成住宿重启客${i}`,gender:'MALE',phone:null,document:{action:'CLEAR'}}));
 const payload={source:'FRONT_DESK',mode:'PERSON',during:{from,to},contact:null,referrer:null,remarks:'合成M3重启验证',members};
 const draft=await request('PUT',`/reservation-drafts/${draftId}`,{expectedVersion:0,payload});
 let order=(await request('POST','/reservations',{draftId,draftVersion:draft.draft.version})).reservation;
 const building=(await request('GET','/buildings')).buildings.find(b=>b.name==='合成演练A楼');assert.ok(building);
 const floor=(await request('GET',`/buildings/${building.id}/floors`)).floors[0];
 const maleTypes=new Set((await request('GET','/room-types')).roomTypes.filter(t=>t.genderPolicy==='MALE').map(t=>t.id));
 const room=(await request('GET',`/floors/${floor.id}/rooms?date=${from}`)).rooms.find(r=>r.kind==='GUEST'&&r.bedCount>=2&&maleTypes.has(r.roomTypeId));assert.ok(room);
 order=(await request('POST',`/reservations/${order.id}/allocation/commit`,{expectedVersion:order.version,placements:[{clientId:randomUUID(),roomId:room.id,roomVersion:room.version,during:{from,to},mode:'PERSON',allocationMode:'SHARED',memberIds:members.map(m=>m.id)}]})).reservation;
 const stayId=order.stays[0].id;
 order=(await request('POST',`/reservations/${order.id}/stays/${stayId}/manual-cards`,{expectedVersion:order.version,expectedStayVersion:order.stays[0].version,occurrence:{kind:'NOW'},cards:[{serial:`合成重启卡-${randomUUID()}`,issueKind:'NEW',validFrom:`${from}T00:00:00+08:00`,validUntil:`${to}T12:00:00+08:00`,confirmedPrepared:true,replacesCardId:null}]})).reservation;
 order=(await request('POST',`/reservations/${order.id}/stays/check-in`,{expectedVersion:order.version,selections:[{scope:'ROOM',stayId,expectedStayVersion:order.stays[0].version}],occurrence:{kind:'NOW'}})).reservation;
 const key=randomUUID(),body={expectedVersion:order.version,selections:[{scope:'ROOM',stayId,expectedStayVersion:order.stays[0].version,capacityDisposition:'RELEASE',returnCardIds:[]}],occurrence:{kind:'NOW'}};
 const checkout=await request('POST',`/reservations/${order.id}/stays/check-out`,body,key);assert.equal(checkout.reservation.stays[0].status,'CHECKED_OUT');assert.equal(checkout.cleaningTasks.length,1);assert.equal(checkout.pendingReturnCards.length,1);
 const oldSettings=(await request('GET','/stay-settings')).settings;const {version,...fields}=oldSettings;
 const settings=await request('PUT','/stay-settings',{...fields,expectedVersion:version,noShowEnabled:false,reason:'合成重启规则保留验证'});
 const cards=await request('GET',`/key-cards?reservationId=${order.id}`);
 await writeFile(statePath,JSON.stringify({key,body,checkout,cards,settings})+'\n',{mode:0o600});
 console.log(JSON.stringify({synthetic:true,result:'M3_PREPARED',checks:['manual_card','actual_checkin','same_day_checkout','one_cleaning_task','pending_original_card','rule_setting_saved']}));
}else{
 const state=JSON.parse(await readFile(statePath,'utf8')),id=state.checkout.reservation.id;
 assert.deepEqual((await request('GET',`/reservations/${id}`)).reservation,state.checkout.reservation);
 const receipt=await request('GET',`/reservation-operations/${state.key}`);assert.equal(receipt.state,'COMPLETED');assert.equal(receipt.status,200);assert.deepEqual(receipt.body,state.checkout);
 assert.deepEqual(await request('POST',`/reservations/${id}/stays/check-out`,state.body,state.key),state.checkout);
 assert.deepEqual(await request('GET',`/key-cards?reservationId=${id}`),state.cards);
 assert.deepEqual(await request('GET','/stay-settings'),state.settings);
 const list=await request('GET','/stay-worklist');assert.ok(list.items.some(i=>i.reservationId===id&&i.kind==='PENDING_RETURN'));
 console.log(JSON.stringify({synthetic:true,result:'M3_RESTART_VERIFIED',checks:['same_actual_timestamps','same_history_and_bed_ids','same_receipt_and_retry','same_cleaning_identity','same_original_pending_card','same_rule_config','pending_worklist']}));
}
