import { ReservationDraftInputSchema, ReservationDraftViewSchema, type ReservationDraftInput, type ReservationDraftView } from '@hms/contracts';
import { ProtectedDraftPayloadSchema, type ProtectedDraftPayload } from '@hms/contracts/server';
import { IdentityValidationError, maskIdentityDocument, normalizeIdentityDocument } from '../identity.js';
import { containsKnownIdentityText } from '../known-identity-text.js';
export { ProtectedDraftPayloadSchema } from '@hms/contracts/server';
export type { ProtectedDraftPayload } from '@hms/contracts/server';
const draftTextMessage='请把完整证件号码填在专用证件栏，不要写入姓名、联系人、推荐人、团队名称或备注。';
export class ProtectedDraftTextError extends Error {
  readonly code='VALIDATION_ERROR';
  readonly fields:{field:string;message:string}[];
  constructor(fields:readonly string[]){super(draftTextMessage);this.fields=fields.map(field=>({field,message:draftTextMessage}));}
}
/** Only known document values are compared; ordinary alphanumeric text is not classified as an identity. */
export function assertProtectedDraftText(payload:ProtectedDraftPayload,additionalKnownNumbers:readonly string[]=[]):void{
  const known=[...new Set([...additionalKnownNumbers,...payload.members.flatMap(member=>member.document?[member.document.number]:[])])];
  if(!known.length)return;
  const fields:[string,string|null|undefined][]=[['remarks',payload.remarks],['referrer',payload.referrer],['contact.name',payload.contact?.name],['team.name',payload.team?.name],...payload.members.map(member=>[`members.${member.id}.name`,member.name] as [string,string])];
  const invalid=fields.filter(([,value])=>value!=null&&containsKnownIdentityText(value,known)).map(([field])=>field);
  if(invalid.length)throw new ProtectedDraftTextError(invalid);
}
export class DraftDocumentError extends Error {
  readonly code: 'DRAFT_DOCUMENT_MISSING' | 'IDENTITY_INVALID';
  readonly memberId: string;
  readonly rowNumber: number;
  readonly field: string;
  constructor(code: 'DRAFT_DOCUMENT_MISSING' | 'IDENTITY_INVALID', memberId: string, rowNumber: number) {
    super(code === 'IDENTITY_INVALID' ? '证件信息校验失败，请修改标出的字段，也可以先留空再补。' : '原草稿中没有可保留的证件，请重新填写或明确清空。');
    this.code = code; this.memberId = memberId; this.rowNumber = rowNumber;
    this.field = `members.${memberId}.document${code === 'IDENTITY_INVALID' ? '.number' : ''}`;
  }
}
/** Called only after the API checks draft ownership/version; never takes masked data as plaintext. */
export function resolveProtectedDraft(input: ReservationDraftInput, previous?: ProtectedDraftPayload): ProtectedDraftPayload {
  const parsed = ReservationDraftInputSchema.parse(input);
  const previousMembers=previous?ProtectedDraftPayloadSchema.parse(previous).members:[];
  const prior = new Map(previousMembers.map((member) => [member.id, member]));
  const members = parsed.members.map((member, index) => {
    const action = member.document; const old = prior.get(member.id);
    if (action.action === 'KEEP' && (!old || old.personId !== member.personId)) throw new DraftDocumentError('DRAFT_DOCUMENT_MISSING', member.id, index + 1);
    try {
      const document = action.action === 'CLEAR' ? null : action.action === 'KEEP' ? old!.document : normalizeIdentityDocument({ type: action.type, number: action.number });
      return { ...member, document };
    } catch (error) {
      if (error instanceof IdentityValidationError) throw new DraftDocumentError('IDENTITY_INVALID', member.id, index + 1);
      throw error;
    }
  });
  const payload=ProtectedDraftPayloadSchema.parse({ ...parsed, members });
  assertProtectedDraftText(payload,previousMembers.flatMap(member=>member.document?[member.document.number]:[]));
  return payload;
}
export function toProtectedDraftView(payload: ProtectedDraftPayload): ReservationDraftView {
  const parsed = ProtectedDraftPayloadSchema.parse(payload);
  assertProtectedDraftText(parsed);
  return ReservationDraftViewSchema.parse({ ...parsed, members: parsed.members.map((member) => ({ ...member, document: maskIdentityDocument(member.document) })) });
}
