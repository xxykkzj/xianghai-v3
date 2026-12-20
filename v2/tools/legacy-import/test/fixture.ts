import {fingerprint} from '../src/fingerprint.js';
import type {SourceSnapshot,Supplement} from '../src/model.js';
export const key=Buffer.alloc(32,71);
export function fixture(profile:SourceSnapshot['profile']='SINGLE_FK'):{snapshot:SourceSnapshot;supplement:Supplement}{
 const tables:SourceSnapshot['tables']={
 buildings:[{building_id:'1',building_name:'合成迁移楼',status:'0',del_flag:'0'}],
 building_floors:[{floor_id:'1',building_id:'1',floor_name:'合成层',floor_number:1,del_flag:'0',status:'0',plan_image_url:null}],
 room_types:[{room_type_id:'1',type_name:'合成房型',allowed_gender:'ANY',default_price:'0.00',del_flag:'0',status:'0'}],
 rooms:[{room_id:'1',building_id:'1',floor_id:'1',room_type_id:'1',room_number:'合成甲',capacity:2,status:'0',del_flag:'0',tags:null,plan_coordinates:null}],
 guests:[{guest_id:'9007199254740993',...(profile==='SINGLE_FK'?{booking_item_id:'1'}:{}),guest_name:'合成来客甲',gender:'MALE',phone:null,id_card_type:'PASSPORT',id_card_number:'AB1234567',remarks:null,preference_tags:null,del_flag:'0'}, {guest_id:'2',...(profile==='SINGLE_FK'?{booking_item_id:'2'}:{}),guest_name:'合成来客乙',gender:'MALE',phone:null,id_card_type:null,id_card_number:null,remarks:null,preference_tags:null,del_flag:'0'}],
 bookings:[{booking_id:'1',contact_name:'合成联系人',contact_phone:null,start_date:'2030-01-01',end_date:'2030-01-04',status:'CHECKED_IN',del_flag:'0'}, {booking_id:'2',contact_name:'合成联系人',contact_phone:null,start_date:'2030-02-01',end_date:'2030-02-03',status:'CONFIRMED',del_flag:'0'}],
 booking_items:[{booking_item_id:'1',booking_id:'1',room_type_id:'1',room_id:'1',status:'CHECKED_IN',del_flag:'0'}, {booking_item_id:'2',booking_id:'2',room_type_id:'1',room_id:null,status:'PENDING_ASSIGNMENT',del_flag:'0'}],
 sys_user:[{user_id:'1',nick_name:'合成迁移前台',status:'0',del_flag:'0'}],blacklist:[],
 };
 if(profile==='MANY_TO_MANY')tables['booking_item_guests']=[{booking_item_id:'1',guest_id:'9007199254740993'},{booking_item_id:'2',guest_id:'2'}];
 const snapshot:SourceSnapshot={serverVersion:null,profile,tables,fingerprint:fingerprint(key,tables),schemaFingerprint:fingerprint(key,profile)};
 const verification={reviewerId:'11111111-1111-4111-a111-111111111111',reviewedAt:'2030-01-02T00:00:00Z'};
 const supplement:Supplement={...verification,snapshotFingerprint:snapshot.fingerprint,cutoverDate:'2030-01-02',cutoverAt:'2030-01-02T01:00:00Z',buildingModes:{'1':'MANUAL'},roomTypeBeds:{'1':2},bookingModes:{'1':'PERSON','2':'PERSON'},bookingSources:{'1':'FRONT_DESK','2':'FRONT_DESK'},staffRoles:{'1':['FRONT_DESK']},identities:[{...verification,staffId:'1',corpId:'synthetic-corp',userId:'synthetic-front'}],items:[{...verification,itemId:'1',gender:'MALE',actual:{state:'KNOWN',checkIn:'2030-01-01T10:00:00Z'},cards:{state:'KNOWN',values:[]}}, {...verification,itemId:'2',gender:'MALE',actual:{state:'NOT_ARRIVED'},cards:{state:'KNOWN',values:[]}}]};
 return {snapshot,supplement};
}
