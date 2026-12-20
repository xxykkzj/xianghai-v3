import { randomUUID } from 'node:crypto';
import { sql, type Kysely } from 'kysely';
import type { Database } from '@hms/db';
import { AccountCreateSchema, accountNameKey } from '@hms/contracts';
import { hashUatPassword, type UatPasswordConfiguration } from './uat-password-config.js';
/** Explicit offline bootstrap only, before an active password administrator exists. */
export async function bootstrapAccount(db: Kysely<Database>, value: unknown) {
  const input = AccountCreateSchema.parse(value);
  if (input.staffId || !input.roles.includes('ADMIN')) throw new Error('ACCOUNT_BOOTSTRAP_ADMIN_REQUIRED');
  const credential = await hashUatPassword(input.password), id = randomUUID();
  await db.transaction().execute(async trx=>{
    await sql`SELECT pg_advisory_xact_lock(hashtextextended('hms.account.admin',0))`.execute(trx);
    const existing=await trx.selectFrom('employee_account as a').innerJoin('staff as s','s.id','a.staff_id').innerJoin('staff_role as r','r.staff_id','s.id').select('a.staff_id').where('s.status','=','ACTIVE').where('r.role','=','ADMIN').executeTakeFirst();
    if (existing) throw new Error('ACCOUNT_BOOTSTRAP_ALREADY_COMPLETE');
    await trx.insertInto('staff').values({id,name:input.name}).execute();
    await trx.insertInto('staff_role').values(input.roles.map(role=>({staff_id:id,role}))).execute();
    await trx.insertInto('employee_account').values({staff_id:id,username:input.username,password_salt:credential.salt,password_hash:credential.hash}).execute();
    await trx.insertInto('audit_event').values({actor_id:null,action:'account.bootstrap',entity_type:'staff',entity_id:id,before_after:{initialAdministrator:true},request_id:randomUUID()}).execute();
  });
}
export async function importUatAccounts(db: Kysely<Database>, configuration: UatPasswordConfiguration) {
  await db.transaction().execute(async trx=>{
    await sql`SELECT pg_advisory_xact_lock(hashtextextended('hms.account.admin',0))`.execute(trx);
    const ids=configuration.accounts.map(a=>a.staffId).sort();
    const staff=await trx.selectFrom('staff').selectAll().where('id','in',ids).orderBy('id').forUpdate().execute();
    if (staff.length!==ids.length || staff.some(s=>s.status!=='ACTIVE')) throw new Error('ACCOUNT_IMPORT_STAFF_INVALID');
    const now=(await sql<{now:Date}>`SELECT clock_timestamp() AS now`.execute(trx)).rows[0]!.now;
    for(const entry of configuration.accounts){
      if(new Date(entry.expiresAt)<=now)throw new Error('ACCOUNT_IMPORT_EXPIRED');
      if(await trx.selectFrom('employee_account').select('staff_id').where(eb=>eb.or([eb('staff_id','=',entry.staffId),eb('username','=',entry.username)])).executeTakeFirst())throw new Error('ACCOUNT_IMPORT_CONFLICT');
      const source=staff.find(s=>s.id===entry.staffId)!;
      const key=accountNameKey(source.name);
      if(!key || key.length>40 || staff.some(s=>s.id!==source.id&&accountNameKey(s.name)===key))throw new Error('ACCOUNT_IMPORT_NAME_CONFLICT');
      await trx.insertInto('employee_account').values({staff_id:entry.staffId,username:entry.username,password_salt:entry.salt,password_hash:entry.hash,
        must_change_password:true,display_key:key,profile_completed:false}).execute();
      await trx.insertInto('audit_event').values({actor_id:null,action:'account.uat-imported',entity_type:'staff',entity_id:entry.staffId,before_after:{rolesPreserved:true,passwordChangeRequired:true},request_id:randomUUID()}).execute();
    }
    for(const id of ids)await sql`SELECT revoke_employee_sessions(${id}::uuid)`.execute(trx);
  });
}
