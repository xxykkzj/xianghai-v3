import type { IdentityDocument } from '@hms/contracts';
import type { StaffRole } from '@hms/db';
export type Row = Record<string, string | number | boolean | null>;
export interface SourceSnapshot {serverVersion:string|null;profile:'SINGLE_FK'|'MANY_TO_MANY'; tables:Record<string,Row[]>; fingerprint:string; schemaFingerprint:string}
export interface Verification {reviewerId:string;reviewedAt:string}
export interface CardFact {printedCardNumber:string;chipSerial:string|null;validFrom:string;validUntil:string;issuedAt:string;issueKind:'NEW'|'COPY';source:'MANUAL'|'DEVICE';state:'ISSUED'|'LOST'|'RETURNED'|'REVOKED';issuedBy:string|null}
export interface ItemFacts extends Verification {itemId:string;gender:'MALE'|'FEMALE'|null;actual:{state:'KNOWN';checkIn:string;checkOut?:string|null|undefined}|{state:'UNKNOWN';reasonCode:string}|{state:'NOT_ARRIVED'};cards:{state:'KNOWN';values:CardFact[]}|{state:'UNKNOWN';reasonCode:string}}
export interface Supplement extends Verification {
 snapshotFingerprint:string;cutoverDate:string;cutoverAt:string;
 buildingModes:Record<string,'NONE'|'MANUAL'|'DEVICE'>;roomTypeBeds:Record<string,number>;
 bookingModes:Record<string,'PERSON'|'ROOM_BLOCK'>;bookingSources:Record<string,'FRONT_DESK'|'WALK_IN'|'DINGTALK'|'TEAM'>;staffRoles:Record<string,StaffRole[]>;
 identities:Array<Verification&{staffId:string;corpId:string;userId:string}>;
 items:ItemFacts[];
}
export interface Difference {entity:string;sourceKey:string;code:string;severity:'BLOCKING'|'UNBOUND'}
export interface Entity {kind:string;sourceKey:string;id:string;values:Record<string,unknown>}
export interface PersonFact {id:string;name:string;gender:'MALE'|'FEMALE'|null;phone:string|null;document:IdentityDocument|null;archived:boolean;remarks:string;preferences:string[]}
export interface Plan {namespace:string;snapshotFingerprint:string;schemaFingerprint:string;supplementFingerprint:string;transformVersion:'legacy-v1';entities:Entity[];differences:Difference[];persons:PersonFact[];sourceCounts:Record<string,number>;cutoverAt:string}
export class MigrationError extends Error {constructor(readonly code:string){super(code);this.name='MigrationError';}}
