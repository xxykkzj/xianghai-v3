import { describe, expect, it } from 'vitest';
import { assertDatabaseName, inspectDatabaseUrl, type DatabasePurpose } from '../src/safety.js';

describe('OPS-02 M0-N3 explicit production database purpose',()=>{
 const production='production' as DatabasePurpose;
 it('accepts a dedicated production name only under explicit production purpose',()=>{
  expect(inspectDatabaseUrl('postgres://operator:synthetic@localhost/hms_prod_main',production)).toEqual({database:'hms_prod_main'});
 });
 it.each(['hms_uat_main','hms_test_main','postgres','hms_prod_test','hms_prod_uat_main'])('rejects development, ambiguous or system targets: %s',name=>{
  expect(()=>assertDatabaseName(name,production)).toThrow('DATABASE_TARGET_REJECTED');
 });
 it('never lets the new purpose relax existing TEST or UAT boundaries',()=>{
  expect(()=>assertDatabaseName('hms_prod_main','uat')).toThrow();
  expect(()=>assertDatabaseName('hms_prod_main','test')).toThrow();
 });
 it('rejects decoded alternate targets and libpq overrides without exposing credentials',()=>{
  for(const url of ['postgres://operator:synthetic-secret@localhost/%68ms_uat_main','postgres://operator:synthetic-secret@localhost/hms_prod_main?dbname=hms_uat_main']){
   try{inspectDatabaseUrl(url,production);throw new Error('unexpected success');}catch(error){expect(String(error)).toContain('DATABASE_TARGET_REJECTED');expect(String(error)).not.toContain('synthetic-secret');}
  }
 });
});
