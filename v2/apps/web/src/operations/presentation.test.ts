import { expect, it } from 'vitest';
import { auditFacts, auditAction } from './presentation';
it('AUD-01 展示可读前后状态，绝不通用渲染历史自由文本或密文', () => {
 const facts=auditFacts({before:{enabled:true,roles:['ADMIN']},after:{enabled:false,roles:['FRONT_DESK']},reason:'synthetic-private-body',name:'synthetic-private-name',numberEncrypted:{ciphertext:'secret'},privateDetailsOmitted:true});
 expect(facts).toContain('变更前 · 账号启用：是'); expect(facts).toContain('变更后 · 岗位：前台');
 expect(facts.join(' ')).not.toMatch(/synthetic|secret|ciphertext/u);
 expect(auditAction('people.updated:00000000-0000-4000-8000-000000000001')).toBe('修改客档');
 expect(auditAction('unknown-synthetic-private')).toBe('已记录操作');
});
it('OPS-01 房源与住宿办理显示已知中文动作，未知历史动作仍不回显原文', () => {
 expect(auditAction('inventory.room.updated:00000000-0000-4000-8000-000000000001')).toBe('修改房间');
 expect(auditAction('reservation.stays.checked_out:00000000-0000-4000-8000-000000000001')).toBe('办理离店');
 expect(auditAction('reservation.blacklist.cleared:00000000-0000-4000-8000-000000000001')).toBe('核对黑名单并放行');
 expect(auditAction('inventory.room.UNKNOWN-private')).toBe('已记录操作');
});
it('OPS-01 关联清扫和团队记录保留已知动作与真实状态，未知状态不展示',()=>{
 expect(auditAction('task.start')).toBe('开始清扫或维修');
 expect(auditAction('task.complete')).toBe('完成清扫或维修');
 expect(auditAction('reservation.team-roster.updated')).toBe('修改团队名单及日期');
 expect(auditAction('reservation.team-rooms.added')).toBe('团队增加房间');
 expect(auditAction('reservation.team-room.removed')).toBe('团队减少房间');
 expect(auditFacts({state:'IN_PROGRESS',status:'MOVED',issueKind:'COPY',beforeDuring:{from:'2099-01-01',to:'2099-01-02'},afterDuring:{from:'2099-01-02',to:'2099-01-03'}})).toEqual(expect.arrayContaining(['处理状态：进行中','状态：已换房','发卡方式：补卡','原计划日期 · 开始日期：2099-01-01','新计划日期 · 结束日期：2099-01-03']));
 expect(auditFacts({state:'UNKNOWN_PRIVATE_STATE',reason:'synthetic-private'})).toEqual([]);
});
