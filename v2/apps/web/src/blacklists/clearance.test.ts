import { expect, it } from 'vitest';
import { capabilitiesForRoles, ReservationMemberSchema } from '@hms/contracts';
import { canClearMember, clearanceBody } from './clearance';
const id='00000000-0000-4000-8000-000000000001';
it('Q13 IDC-03 放行权限使用服务端需求，前台仅疑似、确认及混合仅管理员',()=>{
 for(const role of ['ADMIN','FRONT_DESK','HOUSEKEEPING'] as const){const caps=capabilitiesForRoles([role]);for(const requirement of ['NONE','STAFF','ADMIN'] as const)expect(canClearMember({blacklistCleared:false,blacklistMatchesComplete:true,blacklistClearanceRequirement:requirement},cap=>caps.includes(cap))).toBe(requirement==='STAFF'?role!=='HOUSEKEEPING':requirement==='ADMIN'&&role==='ADMIN');}
 expect(canClearMember({blacklistCleared:true,blacklistMatchesComplete:true,blacklistClearanceRequirement:'STAFF'},()=>true)).toBe(false);
});
it('Q13 IDC-03 放行冻结客档版本与每条命中id/version/kind，不只冻结编号',()=>{
 const member=ReservationMemberSchema.parse({id,personId:id,name:'合成访客',gender:null,phone:null,document:{protected:false,type:null,masked:null},status:'ACTIVE',blacklistCleared:false,blacklistMatchCount:1,blacklistMatchesComplete:true,blacklistPersonVersion:7,blacklistClearanceRequirement:'ADMIN',blacklistMatches:[{id,version:3,kind:'EXACT',reason:'合成核对原因'}]});
 expect(clearanceBody(member,4,'已核对合成资料')).toEqual({expectedVersion:4,expectedPersonVersion:7,expectedMatches:[{id,version:3,kind:'EXACT'}],reason:'已核对合成资料'});
});

it('IDC-03 超出展示上限时管理员也不能用部分匹配集合放行',()=>{expect(canClearMember({blacklistCleared:false,blacklistMatchesComplete:false,blacklistClearanceRequirement:'ADMIN'},()=>true)).toBe(false);});
