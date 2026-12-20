import { APPROVAL_ISSUE_MESSAGES, type ApprovalIssue, type ApprovalIssueCode, type ApprovalProcessingState, type ApprovalSourceView, type IdentityDocument, type PersonGender } from '@hms/contracts';
import { parseBusinessDate } from './business-date.js';
import { normalizeIdentityDocument } from './identity.js';
export class ApprovalDomainError extends Error {
 constructor(readonly code:ApprovalIssueCode){super(APPROVAL_ISSUE_MESSAGES[code]);}
}
export function approvalIssue(code:ApprovalIssueCode, details:Partial<Omit<ApprovalIssue,'code'|'message'>>={}):ApprovalIssue {
 return {code,message:APPROVAL_ISSUE_MESSAGES[code],phase:'PARSE',severity:'BLOCKING',blocks:'CREATE',rowId:null,originalRowNumber:null,field:null,...details};
}
export function approvalStayRange(start:string,lastNight:string):{during:{from:string;to:string};nights:number}{
 try{parseBusinessDate(start);parseBusinessDate(lastNight);}catch{throw new ApprovalDomainError('APPROVAL_DATE_INVALID');}
 if(lastNight<start)throw new ApprovalDomainError('APPROVAL_DATE_ORDER');
 if(lastNight==='9999-12-31')throw new ApprovalDomainError('APPROVAL_DATE_OVERFLOW');
 const from=Date.parse(`${start}T00:00:00Z`);const finalNight=Date.parse(`${lastNight}T00:00:00Z`);
 const to=new Date(finalNight+86400000).toISOString().slice(0,10);
 return {during:{from:start,to},nights:Math.round((finalNight-from)/86400000)+1};
}
export function checkDeclaredDuration(declared:unknown,computedNights:number):ApprovalIssue[]{
 const missing=declared===null||declared===undefined||declared==='';
 const value=typeof declared==='number'?declared:typeof declared==='string'&&/^\d+$/.test(declared.trim())?Number(declared.trim()):NaN;
 const code=missing?'DURATION_MISSING':!Number.isSafeInteger(value)||value<1?'DURATION_INVALID':value!==computedNights?'DURATION_MISMATCH':null;
 return code?[approvalIssue(code,{severity:'WARNING',blocks:'NONE',field:'duration'})]:[];
}
/** Validates before deriving the GB 11643 sequence parity. Never fills a missing declared gender. */
export function cnIdentityGender(document:IdentityDocument):PersonGender|null{
 const normalized=normalizeIdentityDocument(document);
 return normalized.type==='CN_ID'?(Number(normalized.number[16])%2===1?'MALE':'FEMALE'):null;
}
export interface ApprovalFacts {processingState:ApprovalProcessingState;source:ApprovalSourceView;reservationId:string|null}
/** Transport actions are hints; only fetched instance details establish agreement/refusal. */
export function reduceApprovalFacts(previous:ApprovalFacts,event:{action:'START'|'AGREE'|'REFUSE'|'REVOKE'|'OTHER';occurredAt:string},authority:'EVENT'|'INSTANCE'='EVENT'):ApprovalFacts{
 if(previous.source.state==='REVOKED')return {...previous,source:{...previous.source}};
 if(event.action==='REVOKE')return {reservationId:previous.reservationId,processingState:previous.reservationId!==null?'CREATED':'REVOKED',source:{state:'REVOKED',revokedAt:event.occurredAt}};
 // A fresh event invalidates an uncreated approval snapshot until a fresh instance fetch verifies it.
 // Created history and a terminal refusal remain intact; REVOKED was handled above.
 if(authority==='EVENT')return {...previous,source:{state:previous.reservationId!==null||previous.source.state==='REFUSED'?previous.source.state:'RUNNING',revokedAt:null}};
 const state=event.action==='AGREE'?'AGREED':event.action==='REFUSE'?'REFUSED':'RUNNING';
 return {reservationId:previous.reservationId,processingState:previous.reservationId!==null?'CREATED':state==='REFUSED'?'IGNORED':state==='RUNNING'?'RECEIVED':previous.processingState,source:{state,revokedAt:null}};
}
