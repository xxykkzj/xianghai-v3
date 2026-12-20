import { teamImportBlacklistMatches } from './team-import-blacklist.js';
import { assertReservationDraftText, loadKnownPersonNumbers } from './reservation-personal-text.js';
import type { TeamRosterImportError,TeamRosterImportWarning,TeamRosterImportPreviewResponse } from '@hms/contracts';
import type { ProtectedTeamRosterImportPayload,ProtectedDraftPayload } from '@hms/contracts/server';
import { containsKnownIdentityText, maskIdentityDocument } from '@hms/domain';
import type { Runtime } from './runtime.js';
import { dateInterval,requirePersonalData,type ReservationDatabase } from './reservation-common.js';
/** Includes actual identity, roster and blacklist reads; callers time the entire preflight, not only XLSX parsing. */
export async function validateTeamImport(db:ReservationDatabase,runtime:Runtime,payload:ProtectedTeamRosterImportPayload,draft:ProtectedDraftPayload,reservationId:string|null){
 const vault=requirePersonalData(runtime).identity;const errors:TeamRosterImportError[]=[...payload.errors];const warnings:TeamRosterImportWarning[]=[];
 const known=[...payload.rows.flatMap(row=>row.document?[row.document.number]:[]),...draft.members.flatMap(member=>member.document?[member.document.number]:[]),...await loadKnownPersonNumbers(db,runtime,draft.members.flatMap(member=>member.personId?[member.personId]:[]))];
 assertReservationDraftText(draft,known);
 // An immutable preflight refusal remains protected even if its original draft document was later cleared.
 const rejectedNames=new Set(payload.errors.filter(error=>error.column==='姓名').map(error=>error.rowNumber));
 const rows=payload.rows.map(row=>{if(rejectedNames.has(row.rowNumber))return {...row,name:''};if(!containsKnownIdentityText(row.name,known))return row;
  errors.push({rowNumber:row.rowNumber,column:'姓名',code:'IDENTITY_IN_TEXT',message:'请把证件号码填在专用证件栏，不要写入姓名。',relatedRowNumbers:[],relatedMemberIds:[]});return {...row,name:''};});
 const hashes=new Map(rows.flatMap(r=>r.document?[[r.memberId,vault.fingerprint(r.document.type,r.document.number)] as const]:[]));
 const existingHashes=new Map(draft.members.flatMap(m=>m.document?[[vault.fingerprint(m.document.type,m.document.number),m.id] as const]:[]));
 const fingerprintRows=new Map<string,typeof rows>();for(const row of rows){const hash=hashes.get(row.memberId);if(hash)fingerprintRows.set(hash,[...(fingerprintRows.get(hash)??[]),row]);}
 for(const row of rows){const hash=hashes.get(row.memberId);if(!hash)continue;const duplicates=(fingerprintRows.get(hash)??[]).filter(r=>r.memberId!==row.memberId);const existing=existingHashes.get(hash);
  if(duplicates.length||existing)errors.push({rowNumber:row.rowNumber,column:'身份证号',code:'DUPLICATE_DOCUMENT',message:'证件与本批次或已有草稿成员重复，请核对行号后修正，不会自动合并。',relatedRowNumbers:duplicates.map(r=>r.rowNumber),relatedMemberIds:existing?[existing]:[]});
 }
 if(draft.members.length+rows.length>500)errors.push({rowNumber:0,column:'文件',code:'TEAM_ROSTER_LIMIT',message:'追加后名单超过500人，请减少本批人数。',relatedRowNumbers:[],relatedMemberIds:[]});
 const fingerprints=[...new Set(hashes.values())],names=[...new Set(rows.map(r=>r.name).filter(Boolean))],phones=[...new Set(rows.flatMap(r=>r.phone?[r.phone]:[]))];
 const identities=fingerprints.length?await db.selectFrom('person_identity as i').innerJoin('person as p','p.id','i.person_id').select(['i.number_hmac','i.person_id','p.archived_at']).where('i.number_hmac','in',fingerprints).execute():[];
 const personIds=[...new Set(identities.map(i=>i.person_id))];
 const [blacklist,people,roster]=await Promise.all([
  teamImportBlacklistMatches(db,rows,hashes),
  names.length||phones.length?db.selectFrom('person').select(['id','name','phone']).where('archived_at','is',null).where(eb=>eb.or([...(names.length?[eb('name','in',names)]:[]),...(phones.length?[eb('phone','in',phones)]:[])])).execute():[],
  personIds.length?db.selectFrom('reservation_member as m').innerJoin('reservation as r','r.id','m.reservation_id').select(['m.person_id','m.during','r.id','r.reference']).where('m.person_id','in',personIds).where('m.status','=','ACTIVE').where('r.status','!=','CANCELLED').where('r.id','!=',reservationId??'00000000-0000-0000-0000-000000000000').execute():[],
 ]);
 const byHash=new Map(identities.map(i=>[i.number_hmac,i]));
 for(const row of rows){
  const hash=hashes.get(row.memberId),identity=hash?byHash.get(hash):undefined;
  const warn=(kind:TeamRosterImportWarning['kind'],message:string,extra:Partial<Pick<TeamRosterImportWarning,'reservationId'|'reservationReference'|'during'|'matchIds'>>={})=>warnings.push({rowNumber:row.rowNumber,memberId:row.memberId,kind,message,reservationId:null,reservationReference:null,during:null,matchIds:[],...extra});
  if(identity?.archived_at)errors.push({rowNumber:row.rowNumber,column:'身份证号',code:'IDENTITY_ARCHIVED',message:'对应客档已归档，请由管理员核对后再导入。',relatedRowNumbers:[],relatedMemberIds:[]});
  if(row.gender===null)warn('GENDER_MISSING','这一位尚未填写性别，可先保留名单，按人分房前需要补齐。');
  const matches=blacklist.get(row.memberId);
  if(matches)warn(matches.exact?'BLACKLIST_EXACT':'BLACKLIST_POSSIBLE',matches.exact?'这一位命中黑名单，建单后需逐人核对并由管理员附原因放行。':'这一位与黑名单姓名相同，请逐人核对；仅可能匹配可由前台附非空原因放行，确切匹配须管理员处理。',{matchIds:matches.matchIds});
  const overlap=roster.find(r=>{const d=dateInterval(r.during);return r.person_id===identity?.person_id&&d.from<draft.during.to&&draft.during.from<d.to;});
  if(overlap)warn('ROSTER_OVERLAP','这一位同时在另一订单名单内，请核对；名单可以保留，实际住宿仍须避免重叠。',{reservationId:overlap.id,reservationReference:overlap.reference,during:dateInterval(overlap.during)});
  const same=(other:{name:string;phone:string|null})=>other.name===row.name||(!!row.phone&&other.phone===row.phone);
  if(people.some(p=>p.id!==identity?.person_id&&same(p))||rows.some(r=>r.memberId!==row.memberId&&same(r))||draft.members.some(same))warn('POSSIBLE_DUPLICATE','存在同名或相同电话的成员，请核对；系统没有自动合并。');
 }
 // Preflight errors are immutable evidence; rechecking may rediscover the same issue.
 const merged=new Map<string,TeamRosterImportError>();
 for(const entry of errors){const key=JSON.stringify([entry.rowNumber,entry.column,entry.rowNumber===0?entry.code:null]),old=merged.get(key);merged.set(key,old?{...old,relatedRowNumbers:[...new Set([...old.relatedRowNumbers,...entry.relatedRowNumbers])].sort((a,b)=>a-b),relatedMemberIds:[...new Set([...old.relatedMemberIds,...entry.relatedMemberIds])].sort()}:{...entry,relatedRowNumbers:[...entry.relatedRowNumbers].sort((a,b)=>a-b),relatedMemberIds:[...entry.relatedMemberIds].sort()});}
 const uniqueErrors=[...merged.values()];
 const invalid=new Set(uniqueErrors.filter(e=>e.rowNumber>0).map(e=>e.rowNumber));
 const counts:TeamRosterImportPreviewResponse['counts']={totalRows:rows.length,validRows:rows.filter(r=>!invalid.has(r.rowNumber)).length,errorRows:rows.filter(r=>invalid.has(r.rowNumber)).length,male:rows.filter(r=>r.gender==='MALE').length,female:rows.filter(r=>r.gender==='FEMALE').length,unknownGender:rows.filter(r=>r.gender===null).length};
 return {rows:rows.map(row=>({...row,document:maskIdentityDocument(row.document)})),errors:uniqueErrors,warnings,counts,canCommit:uniqueErrors.length===0&&rows.length>0};
}
