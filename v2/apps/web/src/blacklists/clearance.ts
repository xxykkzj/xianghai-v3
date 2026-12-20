import { BlacklistClearanceSchema, type Capability, type Reservation } from '@hms/contracts';
type ReservationMember=Reservation['members'][number];
export function canClearMember(member:Pick<ReservationMember,'blacklistClearanceRequirement'|'blacklistCleared'|'blacklistMatchesComplete'>,has:(capability:Capability)=>boolean){
 if(!member.blacklistMatchesComplete||member.blacklistCleared||!has('reservations.manage'))return false;
 return member.blacklistClearanceRequirement==='STAFF'||(member.blacklistClearanceRequirement==='ADMIN'&&has('blacklist.clearance'));
}
export function clearanceBody(member:ReservationMember,reservationVersion:number,reason:string){return BlacklistClearanceSchema.parse({expectedVersion:reservationVersion,expectedPersonVersion:member.blacklistPersonVersion,expectedMatches:member.blacklistMatches.map(({id,version,kind})=>({id,version,kind})),reason});}
