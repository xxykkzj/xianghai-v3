import {describe,it,expect,vi} from 'vitest';
import {prepareRestoreTarget} from './restore-target.js';
import type {Pool} from 'pg';
vi.mock('@hms/db/testing',()=>({prepareTestDatabase:()=>{throw new Error('UNEXPECTED_DATABASE_ACCESS');}}));
// Rejected targets must fail before touching the setup pool or opening a connection.
const unusedPool=new Proxy({} as Pool,{get(){throw new Error('UNEXPECTED_DATABASE_ACCESS');}});
const primary='postgres://synthetic:synthetic@127.0.0.1/hms_test_primary';
describe('[OPS-02] explicit restore target preconnection safety',()=>{
 it('rejects nonlocal restore targets before any connection',async()=>{await expect(prepareRestoreTarget(unusedPool,primary,'postgres://synthetic:synthetic@example.invalid/hms_test_restore','synthetic-marker-only')).rejects.toThrow('LEGACY_RESTORE_TARGET_NOT_LOCAL');});
 it('rejects the same explicit database and unsafe names before any connection',async()=>{await expect(prepareRestoreTarget(unusedPool,primary,primary,'synthetic-marker-only')).rejects.toThrow('LEGACY_RESTORE_TARGET_MUST_BE_DISTINCT');await expect(prepareRestoreTarget(unusedPool,primary,'postgres://synthetic:synthetic@127.0.0.1/hms_live','synthetic-marker-only')).rejects.toThrow('DATABASE_TARGET_REJECTED');});
});
