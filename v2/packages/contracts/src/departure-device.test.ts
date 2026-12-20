import { describe, expect, it } from 'vitest';
import { TeamRoomRemoveSchema } from './teams.js';
import { DepartureDevicePreviewRequestSchema, DepartureDevicePreviewResponseSchema } from './departure-device.js';
const stayId='00000000-0000-4000-8000-000000000001';
const input={operation:'CHECK_OUT',expectedVersion:1,selections:[{scope:'ROOM',stayId,expectedStayVersion:1}],occurrence:{kind:'NOW'}};
describe('KEY-09 departure device preview contracts',()=>{
 it('accepts source ROOM and PEOPLE selection without device or target instructions',()=>{expect(DepartureDevicePreviewRequestSchema.safeParse(input).success).toBe(true);expect(DepartureDevicePreviewRequestSchema.safeParse({...input,operation:'MOVE',selections:[{scope:'PEOPLE',stayId,expectedStayVersion:1,occupantIds:[stayId]}]}).success).toBe(true);expect(DepartureDevicePreviewRequestSchema.safeParse({...input,deviceCheckouts:[]}).success).toBe(false);});
 it('rejects duplicate stays and empty selections',()=>{expect(DepartureDevicePreviewRequestSchema.safeParse({...input,selections:[input.selections[0],input.selections[0]]}).success).toBe(false);expect(DepartureDevicePreviewRequestSchema.safeParse({...input,selections:[]}).success).toBe(false);});
 it('returns only safe room identities and no guest or device credentials',()=>{expect(DepartureDevicePreviewResponseSchema.parse({rooms:[]})).toEqual({rooms:[]});expect(DepartureDevicePreviewResponseSchema.safeParse({rooms:[{roomId:stayId,roomNumber:'合成房',buildingId:stayId,guestName:'不应返回'}]}).success).toBe(false);});
 it('only team CHECKOUT can carry explicit device desk selections',()=>{const value={expectedVersion:1,expectedStayVersion:1,reason:'合成团队退房',occurrence:{kind:'NOW'},deviceCheckouts:[{roomId:stayId,deskId:stayId}]};expect(TeamRoomRemoveSchema.safeParse({...value,kind:'CHECKOUT'}).success).toBe(true);expect(TeamRoomRemoveSchema.safeParse({...value,kind:'UNUSED'}).success).toBe(false);});

});
