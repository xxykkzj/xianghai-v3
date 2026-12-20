import { describe, expect, it } from 'vitest';
import { historicalReleaseReasonText, safeReleaseReason, safeReservationReasonResponse } from './reservation-reason-view.js';
import { protectedStayReasonText } from './stay-reasons.js';
describe('IDC-04 narrow historical release reason projection',()=>{
 it('preserves null, protected references and exact known system explanations',()=>{expect(safeReleaseReason(null)).toBeNull();expect(safeReleaseReason(protectedStayReasonText)).toBe(protectedStayReasonText);expect(safeReleaseReason('前台登记退房')).toBe('前台登记退房');expect(safeReleaseReason('SYNTHPASSPORTOLD')).toBe(historicalReleaseReasonText);});
 it('projects only reservation stay occupant releaseReason and never mutates the stored body',()=>{const body={reservation:{stays:[{occupants:[{id:'synthetic',releaseReason:'SYNTHPASSPORTOLD'},{releaseReason:null}],reason:'retain business field'}],reason:'retain reservation field'},reason:'retain outer field'};const copy=structuredClone(body);expect(safeReservationReasonResponse(body)).toEqual({...body,reservation:{...body.reservation,stays:[{...body.reservation.stays[0],occupants:[{id:'synthetic',releaseReason:historicalReleaseReasonText},{releaseReason:null}]}]}});expect(body).toEqual(copy);});
 it('does not reinterpret ordinary business errors or unrelated response shapes',()=>{for(const value of [null,[],{code:'SYNTHETIC',details:{reason:'retain error reason'}},{preparation:{move:{reason:'other wrapper owns this'}}}])expect(safeReservationReasonResponse(value)).toBe(value);});
});
