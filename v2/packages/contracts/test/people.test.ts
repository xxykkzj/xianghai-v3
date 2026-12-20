import { expect, it } from 'vitest';
import { CreatePersonSchema, UpdatePersonSchema, PeopleSearchSchema, PersonSchema, PersonWriteResponseSchema, PersonalExportResponseSchema, PeopleSettingsInputSchema, PeopleOperationReceiptSchema } from '../src/people.js';
const id='00000000-0000-4000-8000-000000000123';
it('PPL-01 IDC-05 person records allow missing identity and reject unsafe receipt fields',()=>{
 const fields={name:'合成客人',gender:null,phone:null,preferences:[],remarks:''};
 expect(CreatePersonSchema.parse({...fields,document:null}).document).toBeNull();
 expect(UpdatePersonSchema.safeParse({...fields,expectedVersion:1,document:{action:'KEEP'}}).success).toBe(true);
 expect(PersonWriteResponseSchema.safeParse({personId:id,version:1,matchedExisting:false,name:'合成客人'}).success).toBe(false);
});
it('IDC-04 PPL-04 default DTO has only protected identity and receipt cannot carry raw fields',()=>{
 expect(Object.keys(PersonSchema.shape)).not.toContain('number');
 expect(PeopleOperationReceiptSchema.safeParse({state:'COMPLETED',status:200,body:{number:'110000200001010016'}}).success).toBe(false);
 expect(PersonalExportResponseSchema.safeParse({key:id,count:1,includeFullDocument:false,generatedAt:'2026-10-03T00:00:00Z',expiresAt:'2026-10-04T00:00:00Z',downloadUrl:'/api/people/exports/'+id+'/file'}).success).toBe(true);
 expect(PersonalExportResponseSchema.safeParse({key:id,count:1,includeFullDocument:false,generatedAt:'2026-10-03T00:00:00Z',expiresAt:'2026-10-04T00:00:00Z',downloadUrl:'https://other.test/file'}).success).toBe(false);
});
it('PPL-04 retention does not silently enable automatic deletion and search remains bounded',()=>{
 expect(PeopleSettingsInputSchema.safeParse({expectedVersion:1,identityRetentionDays:null,phoneRetentionDays:null,exportRetentionHours:24,autoDeleteEnabled:true}).success).toBe(false);
 expect(PeopleSettingsInputSchema.safeParse({expectedVersion:1,identityRetentionDays:365,phoneRetentionDays:365,exportRetentionHours:24,autoDeleteEnabled:false}).success).toBe(true);
 expect(PeopleSearchSchema.safeParse({query:'a'.repeat(101),archived:false}).success).toBe(false);
});