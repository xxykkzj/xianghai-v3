import { ReservationResponseSchema } from '@hms/contracts';
type Summary=NonNullable<ReturnType<typeof ReservationResponseSchema.parse>['walkInSummary']>;
let notice:{reservationId:string;epoch:number;summary:Summary}|null=null;
/** A one-page handoff contains counts only; never writes a response to browser storage. */
export function rememberWalkIn(reservationId:string,epoch:number,summary:Summary){notice={reservationId,epoch,summary:{...summary}};}
export function takeWalkIn(reservationId:string,epoch:number):Summary|null{const value=notice;notice=null;return value?.reservationId===reservationId&&value.epoch===epoch?value.summary:null;}
