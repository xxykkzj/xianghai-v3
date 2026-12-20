import { randomUUID } from 'node:crypto';
import { copyFile, mkdtemp, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, inject, it } from 'vitest';
import { createDatabase, initializeEnvironment, migrate, migrationsDirectory, verifyMigrations } from '@hms/db';
import { migrateEnvironmentDatabase, validateEnvironment } from '../../../../packages/db/src/environment.js';
it('OPS-02 existing M9 UAT marker and exact ledger upgrade before runtime validates the new recovery column',async()=>{
 const admin=createDatabase(inject('databaseUrl'));const name=`hms_uat_upgrade_${randomUUID().replaceAll('-','')}`;const url=new URL(inject('databaseUrl'));url.pathname=`/${name}`;
 const old=await mkdtemp(join(tmpdir(),'hms-m10-old-schema-'));let target:ReturnType<typeof createDatabase>|undefined;
 try{
  for(const file of await readdir(migrationsDirectory))if(/^00(?:0\d|1\d|2[0-7])_/u.test(file))await copyFile(join(migrationsDirectory,file),join(old,file));
  await admin.pool.query(`CREATE DATABASE "${name}"`);target=createDatabase(url.href);
  await migrate(target.pool,old);const token=randomUUID();await initializeEnvironment(target.pool,url.href,'UAT',token);
  await expect(validateEnvironment(target.pool,url.href,'uat',token)).rejects.toMatchObject({code:'42703'});
  await expect(migrateEnvironmentDatabase(target.pool,url.href,'uat',token)).resolves.toContain('0029');
  await verifyMigrations(target.pool);await expect(validateEnvironment(target.pool,url.href,'uat',token)).resolves.toEqual({purpose:'UAT',recoveryRequired:false});
  await expect(migrateEnvironmentDatabase(target.pool,url.href,'uat','wrong-marker-token-at-least-24')).rejects.toThrow('ENVIRONMENT_MARKER_REQUIRED');
 }finally{await target?.destroy();await admin.pool.query(`DROP DATABASE IF EXISTS "${name}"`);await admin.destroy();await rm(old,{recursive:true,force:true});}
});
