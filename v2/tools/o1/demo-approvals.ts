import { randomUUID } from 'node:crypto';
import { ApprovalMappingInputSchema, CreateCardBatchSchema } from '@hms/contracts';
import { ProviderApprovalFormSchema } from '@hms/contracts/server';
import { sql } from '@hms/db';
import { parseApprovalPayload, type EncryptedApprovalPayload } from '@hms/domain/server';
import { approvalAttempt, approvalJson, requireApprovals, saveApprovalRevision, type ApprovalTransaction } from '../../apps/api/src/approval-common.js';
import { demoScope, demoTemplate } from '../../apps/api/src/configured-services.js';
import { asJson } from '../../apps/api/src/inventory-common.js';
import { createBatch } from '../../apps/api/src/ledger-write.js';
import type { Runtime } from '../../apps/api/src/runtime.js';

const labels = ['讲堂', '茶会', '花艺', '读书会'];

async function moveLegacyDemos(db: ApprovalTransaction, runtime: Runtime) {
  const { vault } = requireApprovals(runtime);
  const mappings = await db.selectFrom('approval_mapping as m')
    .innerJoin('audit_event as a', join => join.on(sql<boolean>`a.entity_id = m.id::text`))
    .select(['m.scope_id', 'm.id']).where('a.action', '=', 'o1.demo.approvals')
    .where('a.entity_type', '=', 'approval_mapping').where('m.template_id', '=', demoTemplate)
    .where(eb => eb.or([eb('m.scope_id', '=', 'o1:offline'), eb('m.scope_id', 'like', 'dingtalk:%')]))
    .orderBy('m.created_at').execute();
  if (!mappings.length) return;

  // 只在 O1 导入事务持有表锁期间放开这三项保护，保留原审批、修订和领卡批次的 ID。
  await sql`alter table approval_mapping disable trigger approval_mapping_identity`.execute(db);
  await sql`alter table approval_inbox disable trigger approval_inbox_identity`.execute(db);
  await sql`alter table approval_payload_revision disable trigger approval_revision_history`.execute(db);
  for (const mapping of mappings) {
    // 旧应用可能各有同名实例，额外的副本单独归档，保留各自的领卡历史。
    const exists = await db.selectFrom('approval_mapping').select('id')
      .where('scope_id', '=', demoScope).where('template_id', '=', demoTemplate).executeTakeFirst();
    const target = exists ? demoScope + ':archive:' + mapping.id : demoScope;
    const inboxes = await db.selectFrom('approval_inbox').select('id')
      .where('scope_id', '=', mapping.scope_id).where('template_id', '=', demoTemplate)
      .where('instance_id', 'in', labels.map(label => '合成审批-' + label)).execute();
    for (const inbox of inboxes) {
      const revisions = await db.selectFrom('approval_payload_revision').selectAll().where('inbox_id', '=', inbox.id).execute();
      for (const revision of revisions) {
        // 范围参与密文认证，直接换 scope_id 会使旧审批无法读取。
        const context = { inboxId: inbox.id, revisionId: revision.id, kind: revision.kind };
        const value = vault.decrypt(revision.payload_encrypted as unknown as EncryptedApprovalPayload,
          { ...context, scopeId: mapping.scope_id });
        await db.updateTable('approval_payload_revision').set({
          payload_encrypted: asJson(vault.encrypt(value, { ...context, scopeId: target })),
          content_hmac: revision.content_hmac === null ? null : vault.fingerprint(value),
        }).where('id', '=', revision.id).execute();
      }
      await db.updateTable('approval_inbox').set({ scope_id: target }).where('id', '=', inbox.id).execute();
    }
    await db.updateTable('approval_mapping').set({ scope_id: target }).where('id', '=', mapping.id).execute();
    await db.insertInto('audit_event').values({
      actor_id: null, action: 'o1.demo.approvals.moved', entity_type: 'approval_mapping', entity_id: mapping.id,
      before_after: { count: inboxes.length, archived: !!exists }, request_id: randomUUID(),
    }).execute();
  }
  await sql`alter table approval_payload_revision enable trigger approval_revision_history`.execute(db);
  await sql`alter table approval_inbox enable trigger approval_inbox_identity`.execute(db);
  await sql`alter table approval_mapping enable trigger approval_mapping_identity`.execute(db);
}

export async function demoApprovals(db: ApprovalTransaction, runtime: Runtime, actor: string, day: (offset: number) => string) {
  const { scopeId } = requireApprovals(runtime);
  if (scopeId !== demoScope) throw new Error('O1_DEMO_SCOPE_REQUIRED');
  await moveLegacyDemos(db, runtime);
  if (await db.selectFrom('approval_mapping').select('id').where('scope_id', '=', scopeId)
    .where('template_id', '=', demoTemplate).executeTakeFirst()) return;

  const mapping = ApprovalMappingInputSchema.parse({
    templateId: demoTemplate, enabled: true, dateFormat: 'YYYY-MM-DD', documentType: 'CN_ID',
    fields: { dateRange: { key: 'dates' }, table: { key: 'guests' } },
    columns: { name: { key: 'name' }, gender: { key: 'gender' }, phone: null, document: null },
    genderAliases: { male: ['男'], female: ['女'] }, referrerSource: 'ACTUAL_SUBMITTER',
  });
  const mappingId = randomUUID();
  await db.insertInto('approval_mapping').values({
    id: mappingId, template_id: demoTemplate, scope_id: scopeId, enabled: true, mapping: asJson(mapping),
    created_by: actor, updated_by: actor,
  }).execute();
  for (const label of labels) {
    const id = randomUUID(), instanceId = '合成审批-' + label;
    const revoked = label === '花艺', partial = label === '茶会';
    const recipientName = '合成' + label + '领队', teamName = '合成' + label;
    const arrivalOn = day(partial ? 0 : 1), expiresOn = day(3);
    const rows = [1, 2, 3].map(originalRowNumber => ({
      originalRowNumber, sourceRowKey: null, cells: [
        { key: 'name', label: '姓名', componentType: 'TextField', value: teamName + '访客' + originalRowNumber },
        { key: 'gender', label: '性别', componentType: 'TextField', value: label === '读书会' && originalRowNumber === 2 ? '' : '女' },
      ],
    }));
    const form = ProviderApprovalFormSchema.parse({
      instanceId, templateId: demoTemplate, finalAction: revoked ? 'REVOKE' : 'AGREE',
      submittedAt: new Date().toISOString(), submitter: { userId: null, name: recipientName }, onBehalfSubject: null,
      fields: [
        { key: 'dates', label: '住宿日期', componentType: 'DDDateRangeField', value: [arrivalOn, expiresOn] },
        { key: 'guests', label: '访客明细', componentType: 'TableField', value: rows },
        { key: 'team', label: '团队', componentType: 'TextField', value: teamName },
      ], raw: {},
    });
    const identities = rows.map(({ originalRowNumber, sourceRowKey }) => ({ rowId: randomUUID(), originalRowNumber, sourceRowKey }));
    const normalized = parseApprovalPayload(form, mapping, identities);
    const inbox = await db.insertInto('approval_inbox').values({
      id, scope_id: scopeId, instance_id: instanceId, template_id: demoTemplate, mapping_id: mappingId, mapping_version: 1,
      processing_state: revoked ? 'REVOKED' : 'NEEDS_ACTION', source_state: revoked ? 'REVOKED' : 'AGREED',
      revoked_at: revoked ? new Date() : null, issues: approvalJson(normalized.issues), effective_total: normalized.rows.length,
    }).returningAll().executeTakeFirstOrThrow();
    const options = { normalized, mappingVersion: 1 };
    const rawId = await saveApprovalRevision(db, runtime, inbox, 'RAW', form, options);
    const revision = revoked ? null : await saveApprovalRevision(db, runtime, inbox, 'NORMALIZED', normalized, options);
    await db.insertInto('approval_row_map').values(identities.map(row => ({
      inbox_id: id, source_revision_id: rawId, row_id: row.rowId, original_row_number: row.originalRowNumber,
    }))).execute();
    const progress = await db.updateTable('approval_inbox').set({ source_revision_id: rawId, normalized_revision_id: revision, version: 2 })
      .where('id', '=', id).returning(['version', 'effective_total', 'registered_count']).executeTakeFirstOrThrow();
    await approvalAttempt(db, id, 'PARSE', revoked ? 'SKIPPED' : 'SUCCEEDED', null, null, revision ?? rawId);
    if (partial) await createBatch(db, runtime, actor, CreateCardBatchSchema.parse({
      approvalInboxId: id, recipientName, teamName, headcount: 1, cardCount: 1, purpose: 'GUEST',
      expectedApprovalProgress: {
        version: progress.version, total: progress.effective_total, registered: progress.registered_count, batchCount: 0,
      },
      arrivalOn, expiresOn, departureOn: day(4),
    }));
  }
  await db.insertInto('audit_event').values({
    actor_id: null, action: 'o1.demo.approvals', entity_type: 'approval_mapping', entity_id: mappingId,
    before_after: { count: 4 }, request_id: randomUUID(),
  }).execute();
}
