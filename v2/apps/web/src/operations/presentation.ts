const fields: Record<string,string> = {issueKind:'发卡方式',dateChanged:'计划日期变更',enabled:'账号启用',active:'有效',archived:'归档',cleared:'已核对放行',allowed:'允许',ended:'结束',changed:'发生变更',includeFullDocument:'包含完整证件',autoDeleteEnabled:'自动清理',noShowEnabled:'自动标记未到',overdueAutoCheckoutEnabled:'逾期自动退房',version:'版本',beforeVersion:'原版本',expectedVersion:'预期版本',count:'数量',rowCount:'行数',personCount:'人数',roomCount:'房间数',bedCount:'床位数',roles:'岗位',status:'状态',state:'处理状态',mode:'安排方式',keyMode:'房卡方式',gender:'性别',documentAction:'证件处理',kind:'类型',outcome:'结果',from:'开始日期',to:'结束日期',businessDate:'业务日期',actualCheckInAt:'实际入住',actualCheckOutAt:'实际离店',settingsVersion:'设置版本'};
const values:Record<string,string>={IN_PROGRESS:'进行中',MOVED:'已换房',SUCCEEDED:'执行成功',COPY:'补卡',NEW:'新卡',PARTIALLY_CANCELLED:'部分取消',RETURNED:'已收回',REVOKED:'已注销',LOST:'已遗失',CLAIMED:'已领取',DISABLE:'逐卡注销',ADMIN:'管理员',FRONT_DESK:'前台',HOUSEKEEPING:'保洁',ACTIVE:'有效',DISABLED:'停用',RESERVED:'待入住',IN_HOUSE:'在住',CHECKED_OUT:'已退房',CANCELLED:'已取消',UNUSED:'未使用',PENDING:'待处理',DONE:'完成',FAILED:'失败',UNKNOWN:'结果待核对',SENT:'已发送',SKIPPED:'已跳过',PERSON:'按人安排',ROOM_BLOCK:'按房安排',MANUAL:'人工登记',DEVICE:'设备发卡',NONE:'不发卡',MALE:'男众',FEMALE:'女众',KEEP:'保留',SET:'设置',CLEAR:'清除'};
const actions:Record<string,string>={'people.created':'建立客档','people.updated':'修改客档','people.archived':'归档客档','people.restored':'恢复客档','people.viewed':'查看客档','people.identity.viewed':'查看完整证件','people.export.created':'建立资料导出','people.export.downloaded':'下载资料导出','staff.access':'调整员工岗位','session.logout':'退出登录','reservation.created':'建立预订','reservation.updated':'修改预订','reservation.cancelled':'取消预订','reservation.restored':'恢复预订','reservation.allocated':'安排房间'};
Object.assign(actions, {
 'task.create':'建立清扫或维修任务','task.claim':'领取清扫或维修','task.start':'开始清扫或维修','task.complete':'完成清扫或维修','task.assign':'分派清扫或维修','task.cancel':'取消房间任务',
 'reservation.team-roster.updated':'修改团队名单及日期','reservation.team-rooms.added':'团队增加房间','reservation.team-room.removed':'团队减少房间',
 'device-command.created':'建立设备命令','device-move.prepared':'准备设备换房','device-move.command.created':'创建换房发卡命令','device-move.result.recorded':'记录换房发卡结果','device-move.reconciled':'核对换房卡片','device-move.consumed-card.recovered':'补登记换房卡片',
 'inventory.building.created':'建立楼栋', 'inventory.building.updated':'修改楼栋', 'inventory.building.archived':'归档楼栋',
 'inventory.floor.created':'建立楼层', 'inventory.floor.updated':'修改楼层', 'inventory.floor.archived':'归档楼层', 'inventory.floor.plan':'更新楼层平面图',
 'inventory.room_type.created':'建立房型', 'inventory.room_type.updated':'修改房型', 'inventory.room_type.archived':'归档房型',
 'inventory.room.created':'建立房间', 'inventory.room.updated':'修改房间', 'inventory.room.archived':'归档房间', 'inventory.room.beds':'修改床位',
 'inventory.closure.preview':'核对关闭房间', 'inventory.closure.created':'关闭房间', 'inventory.closure.cancelled':'取消关闭房间',
 'inventory.import.preview':'预览房源导入', 'inventory.import.committed':'导入房源',
 'reservation.created.from_approval':'从审批建立预订', 'reservation.draft.saved':'保存预订草稿', 'reservation.draft.created':'建立预订编辑草稿',
 'reservation.allocation.preview':'核对分房方案', 'reservation.allocation.recommend':'生成分房建议', 'reservation.stay.unused':'标记住宿段未使用',
 'reservation.warnings.acknowledged':'核对预订提醒', 'reservation.blacklist.cleared':'核对黑名单并放行', 'reservation.walk_in':'办理临时到访',
 'reservation.stays.checked_in':'办理入住', 'reservation.stays.checked_out':'办理离店',
 'reservation.stay.extend.preview':'核对续住方案', 'reservation.stay.extended':'办理续住', 'reservation.stay.move.preview':'核对换房方案', 'reservation.stay.moved':'办理换房',
 'reservation.cards.recorded':'登记人工房卡', 'reservation.card.printed-number':'补记卡面号码', 'reservation.card.returned':'登记收回房卡', 'reservation.card.revoked':'登记作废房卡', 'reservation.card.lost':'登记房卡遗失', 'reservation.stay_settings.updated':'修改住宿规则',
 'notification.retry':'重试通知', 'notification.settings':'修改通知设置', 'notification.template':'修改通知模板',
 'device.desk.created':'建立桌位', 'device.desk.updated':'修改桌位', 'device.revoked':'吊销设备', 'device.pairing.revoked':'撤销设备配对',
 'device.command.cancelled':'取消设备命令', 'device.command.claimed':'设备领取命令', 'device.command.reported':'设备回报结果', 'device.command.timeout':'设备执行超时待核对',
});
for (const [action, title] of Object.entries({"access.denied": "拒绝无权访问", "access.denied.suppressed": "限制重复的无权访问记录", "staff.access.changed": "调整员工岗位", "staff.identity.discovered": "登记新员工身份", "session.login": "登录系统", "session.login.failed": "登录未通过", "session.challenge.created": "发起登录核对", "people.searched": "查询客档", "people.visits.viewed": "查看来寺记录", "people.settings.updated": "修改个人资料保留设置", "people.settings.viewed": "查看个人资料设置", "people.identities.rotated": "轮换证件保护密钥", "people.export": "建立个人资料导出", "blacklist.created": "建立黑名单记录", "reservation.created.from_approval": "由审批建立预订", "reservation.walk_in": "办理散客入住", "reservation.stays.checked_in": "办理入住", "reservation.stays.checked_out": "办理退房", "reservation.stay.moved": "办理换房", "reservation.stay_settings.updated": "修改住宿规则", "reservation.blacklist.cleared": "核对黑名单并放行", "approval.ignored": "忽略审批收件", "approval.retry": "重新处理审批", "approval.backfill.created": "建立审批补漏", "approval.source.revoked": "记录来源审批撤销", "notification.retry": "重新处理通知", "notification.settings": "修改通知设置", "notification.template": "修改通知模板", "inventory.building.created": "建立楼栋", "inventory.floor.created": "建立楼层", "inventory.room.created": "建立房间", "inventory.room_type.created": "建立房型", "inventory.import.preview": "预检房源导入", "inventory.room.imported": "导入房间", "device.command.applied": "登记设备操作业务结果", "device.command.cancelled": "取消设备命令", "device.command.claimed": "桌位领取设备命令", "device.command.rejected": "拒绝设备命令", "device.command.reported": "接收设备执行结果", "device.command.timeout": "设备结果超时待核对", "device.desk.created": "建立桌位", "device.heartbeat": "接收桌位状态", "device.paired": "完成设备配对", "device.pairing.created": "建立设备配对", "room.checkout.requested": "请求整房退卡", "room.checkout.queued": "整房退卡进入待办", "room.checkout.completed": "完成整房退卡", "room.checkout.reconfirmed": "重新核对整房退卡影响", "stay.rule.failed": "住宿自动规则处理失败", "stay.rule.no_show": "自动核对未到", "stay.rule.overdue": "自动核对逾期", "wechat.binding.created": "建立微信岗位绑定", "wechat.binding.revoked": "解除微信岗位绑定", "wechat.invitation.created": "建立微信绑定邀请", "wechat.invitation.revoked": "撤销微信绑定邀请", "mini.session.created": "登录小程序", "mini.session.ended": "退出小程序", "mini.login.failed": "小程序登录未通过", "report.export": "建立统计导出", "report.export.downloaded": "下载统计导出", "legacy.import.applied": "完成旧库迁移", "operations.backup.created": "完成加密备份", "operations.recovery.reconciled": "完成恢复前核对", "retention.previewed": "预览过期资料清理", "retention.completed": "完成受控资料清理"})) actions[action] ??= title;
export function auditAction(action:string):string{return actions[action.split(':')[0]??'']??'已记录操作';}
export function auditFacts(input:unknown):string[]{
 const output:string[]=[];
 const render=(value:unknown):string|null=>{
  if(value===null)return '未登记';
  if(typeof value==='boolean')return value?'是':'否';
  if(typeof value==='number'&&Number.isSafeInteger(value)&&value>=0&&value<=1_000_000_000)return String(value);
  if(typeof value==='string')return values[value]??(/^\d{4}-\d{2}-\d{2}(?:T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2}))?$/u.test(value)?value:null);
  if(Array.isArray(value)&&value.every(v=>typeof v==='string'&&values[v]))return value.map(v=>values[v as string]).join('、')||'无';
  return null;
 };
 const walk=(value:unknown,prefix:string,depth:number)=>{
  if(!value||typeof value!=='object'||Array.isArray(value)||depth>4)return;
  for(const [key,item] of Object.entries(value)){
   const group=({beforeDuring:'原计划日期',afterDuring:'新计划日期',before:'变更前',after:'变更后',current:'当前',during:'日期',settings:'设置',summary:'摘要'} as Record<string,string>)[key];
   if(group){walk(item,prefix+group+' · ',depth+1);continue;}
   if(!fields[key])continue;
   const shown=render(item);if(shown!==null)output.push(prefix+fields[key]+'：'+shown);
  }
 };walk(input,'',0);return output;
}
export const operationAlerts:Record<string,string>={BACKUP_MISSING:'尚无成功备份记录',BACKUP_OVERDUE:'今日备份尚未完成',BACKUP_FAILED:'最近一次备份失败，请运维核对',BACKUP_STALLED:'备份超时，请核对执行状态',RESTORE_MISSING:'尚无成功恢复演练',RESTORE_OVERDUE:'本月恢复演练尚未完成',RESTORE_FAILED:'最近一次恢复演练失败，请运维核对',RESTORE_STALLED:'恢复演练超时，请核对执行状态'};
export function localTime(value:string|null):string{return value?new Intl.DateTimeFormat('zh-CN',{timeZone:'Asia/Shanghai',dateStyle:'medium',timeStyle:'medium'}).format(new Date(value)):'暂无记录';}
