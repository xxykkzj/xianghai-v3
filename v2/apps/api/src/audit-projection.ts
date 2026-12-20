import { errorCodes } from '@hms/contracts';
import type { JsonValue } from '@hms/db';
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u;
const booleans = new Set(['dateChanged','enabled','active','archived','cleared','allowed','ended','changed','includeFullDocument','autoDeleteEnabled','noShowEnabled','overdueAutoCheckoutEnabled','protected','hasQuery','hasDocument','reused','complete','pending','unknown','notify']);
const counts = new Set(['reservationVersion','beforeVersion','resourceCount','receiptCount','pendingCount','inserted','differences','version','expectedVersion','settingsVersion','count','rowCount','personCount','roomCount','bedCount','confirmedCount','unverifiedCount','verifiedCount','boundCount','amount','attempts','invalidCount','successCount','failureCount','identityRetentionDays','phoneRetentionDays','exportRetentionHours']);
const ids = new Set(['cardId','keyCardId','sourceEventId','cancellationEventId','id','actorId','personId','staffId','roomId','buildingId','floorId','roomTypeId','reservationId','stayId','roomStayId','sourceStayId','targetStayId','memberId','occupantId','bedId','taskId','eventId','reasonEventId','commandId','readCommandId','deviceId','deskId','preparationId','intentId','operationId','batchId','failureId','subjectId']);
const idLists = new Set(['roles','memberIds','personIds','stayIds','roomIds','staffIds','recipientStaffIds','affectedStayIds','affectedOccupantIds','createdStayIds','replacedStayIds','restoredStayIds','restoredOccupantIds','addedStayIds','occupantIds','cancelledMemberIds','removedMemberIds','matchIds','cardIds']);
const enums = new Set(['CHECKED_OUT','MOVED','IN_PROGRESS','SUCCEEDED','PARTIALLY_CANCELLED','RETURNED','REVOKED','LOST','CLAIMED','DISABLE','COPY','CLEANING','MAINTENANCE','INSPECTION','STAYS_CHECKED_IN','STAYS_CHECKED_OUT','STAY_MOVED','STAY_EXTENDED','STAY_UNUSED','MANUAL_CARDS_RECORDED','CARD_RETURNED','CARD_REVOKED','CARD_LOST','ADMIN','FRONT_DESK','HOUSEKEEPING','ACTIVE','DISABLED','RESERVED','IN_HOUSE','DEPARTED','UNUSED','REPLACED','CANCELLED','PENDING','PROCESSING','DONE','FAILED','UNKNOWN','SENT','SKIPPED','SUBMITTING','PREVIEW','IMPORTED','AVAILABLE','HELD','OCCUPIED','DIRTY','BLOCKED','MALE','FEMALE','ANY','PERSON','ROOM_BLOCK','EXCLUSIVE','SHARED','MANUAL','DEVICE','NONE','SET','KEEP','CLEAR','CN_ID','PASSPORT','HK_MACAO','TAIWAN','OTHER','POSSIBLE','CONFIRMED','STAFF','ISSUE','READ','REVOKE','CHECKOUT','NEW','ADDITIONAL','SUCCESS','NO_CHANGE','APPLIED','REQUIRES_RECONCILIATION','NO_SHOW','OVERDUE','RULE_FAILURE','CHECK_IN','CHECK_OUT','MOVE','EXTEND','CREATE','UPDATE','ARCHIVE','RESTORE']);
const enumFields = new Set(['issueKind','status','state','mode','allocationMode','keyMode','gender','genderPolicy','documentType','documentAction','kind','type','decision','requirement','clearanceRequirement','businessState','rule','topic','source','outcome']);
const dates = new Set(['from','to','businessDate','actualCheckInAt','actualCheckOutAt','plannedFrom','plannedTo','expiresAt','completedAt','occurredAt','recordedAt','noShowLocalTime','cardExpiryLocalTime']);
const structures = new Set(['beforeDuring','afterDuring','before','after','current','during','settings','summary']);
booleans.add('markedDisabledInLock').add('needsReview').add('manualFallback').add('confirmRoomCardsCleared');
idLists.add('confirmedRoomIds');
counts.add('cardCount').add('returnedCount').add('headcount');
dates.add('expiresOn');
enumFields.add('purpose');
enums.add('VISITOR').add('GUEST').add('GUEST_AND_LEADER');
const codes = new Set<string>(errorCodes);
export function projectAuditDetails(input: unknown): JsonValue {
 let omitted = false;
 function project(value: unknown, depth: number): { [key: string]: JsonValue } {
  const result: { [key: string]: JsonValue } = {};
  if (!value || typeof value !== 'object' || Array.isArray(value) || depth > 4) { omitted = true; return result; }
  for (const [key, item] of Object.entries(value)) {
   if (structures.has(key)) { result[key] = project(item, depth + 1); continue; }
   if (booleans.has(key) && typeof item === 'boolean') { result[key] = item; continue; }
   if (counts.has(key) && (item === null || typeof item === 'number' && Number.isSafeInteger(item) && item >= 0 && item <= 1_000_000_000)) { result[key] = item; continue; }
   if (ids.has(key) && (item === null || typeof item === 'string' && uuid.test(item))) { result[key] = item; continue; }
   if (key === 'reference' && typeof item === 'string' && item.startsWith('XH-') && uuid.test(item.slice(3))) { result[key] = item; continue; }
   if (idLists.has(key) && Array.isArray(item) && item.length <= 500 && item.every(v => typeof v === 'string' && (key === 'roles' ? ['ADMIN','FRONT_DESK','HOUSEKEEPING'].includes(v) : uuid.test(v)))) { result[key] = item as string[]; continue; }
   if (enumFields.has(key) && (item === null || typeof item === 'string' && enums.has(item))) { result[key] = item; continue; }
   if ((key === 'errorCode' || key === 'code') && (item === null || typeof item === 'string' && codes.has(item))) { result[key] = item; continue; }
   if (dates.has(key) && (item === null || typeof item === 'string' && (/^\d{4}-\d{2}-\d{2}(?:T\d{2}:\d{2}:\d{2}(?:\.\d{1,6})?(?:Z|[+-]\d{2}:\d{2}))?$/u.test(item) || /^\d{2}:\d{2}$/u.test(item)))) { result[key] = item; continue; }
   omitted = true;
  }
  return result;
 }
 const details = project(input, 0);
 return omitted ? { ...details, privateDetailsOmitted: true } : details;
}
