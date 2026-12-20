import { expect, it } from 'vitest';
import { DeviceCommandResultSchema, DeviceReadObservationSchema } from './devices.js';
const observation={chipSerial:'000abc-合成',lockCode:'A-101',validFrom:null,validUntil:'2099-01-02T00:00:00Z',guestCard:true};
it('DEV-03 KEY-05: incomplete READ preserves only safe explicit observations and can never claim complete success',()=>{
 const result={kind:'READ',outcome:'UNKNOWN',errorCode:'UNKNOWN',card:null,observations:[observation]};
 expect(DeviceCommandResultSchema.parse(result)).toEqual(result);
 expect(DeviceCommandResultSchema.safeParse({...result,outcome:'SUCCESS',errorCode:null}).success).toBe(false);
 expect(DeviceCommandResultSchema.safeParse({...result,card:{...observation,guestCard:undefined,validFrom:'2099-01-01T00:00:00Z'}}).success).toBe(false);
 expect(DeviceReadObservationSchema.safeParse({...observation,guest_name:'SYNTHETIC_PRIVATE'}).success).toBe(false);
 expect(DeviceReadObservationSchema.safeParse({...observation,chipSerial:123}).success).toBe(false);
 expect(DeviceCommandResultSchema.safeParse({...result,observations:[observation,observation,observation]}).success).toBe(false);
 expect(DeviceCommandResultSchema.safeParse({...result,observations:[]}).success).toBe(true);
 expect(DeviceReadObservationSchema.safeParse({chipSerial:null,lockCode:null,validFrom:null,validUntil:null,guestCard:null}).success).toBe(false);
});
it('DEV-03: existing durable READ records without observations remain compatible',()=>{expect(DeviceCommandResultSchema.parse({kind:'READ',outcome:'FAILED',errorCode:'NO_CARD',card:null})).toEqual({kind:'READ',outcome:'FAILED',errorCode:'NO_CARD',card:null});});
