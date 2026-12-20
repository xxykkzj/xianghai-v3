import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, expect, it } from 'vitest';
import {
  BuildingResponseSchema, FloorResponseSchema, RoomTypeResponseSchema, RoomResponseSchema,
  PersonWriteResponseSchema, PersonResponseSchema, PersonIdentityResponseSchema,
  PersonVisitsResponseSchema, PeopleResponseSchema, PeopleOperationReceiptSchema,
  PersonalExportResponseSchema, ReservationResponseSchema, StayOperationResponseSchema,
  type CreatePerson, type UpdatePerson,
} from '@hms/contracts';
import { businessDateAt } from '@hms/domain';
import { teamFixture, type Identity } from './team-test-fixtures.js';

let fixture: Awaited<ReturnType<typeof teamFixture>>;
beforeAll(async () => { fixture = await teamFixture(); });
afterAll(async () => { await fixture?.app.close(); });

// Letter separators prevent synthetic random hex from accidentally forming a mainland phone number.
const passport = () => {
  const suffix = randomUUID().replaceAll('-', '').toUpperCase();
  return `SYNTH${suffix.slice(0, 8)}X${suffix.slice(8, 16)}Y${suffix.slice(16, 20)}`;
};
const fields = (number: string | null): CreatePerson => ({
  name: `合成客档${randomUUID().slice(0, 8)}`, gender: 'MALE', phone: '13000000981',
  preferences: ['清静'], remarks: '合成客档生命周期',
  document: number === null ? null : { type: 'PASSPORT', number },
});
async function create(input: CreatePerson, who = fixture.front, key = randomUUID()) {
  const response = await fixture.write('/people', input, who, 'POST', key);
  expect(response.statusCode, response.body).toBe(201);
  return PersonWriteResponseSchema.parse(response.json());
}
async function person(id: string, who = fixture.front) {
  const response = await fixture.read(`/people/${id}`, who);
  expect(response.statusCode, response.body).toBe(200);
  return PersonResponseSchema.parse(response.json());
}
async function update(id: string, input: UpdatePerson, who = fixture.front, key = randomUUID()) {
  const response = await fixture.write(`/people/${id}`, input, who, 'PUT', key);
  expect(response.statusCode, response.body).toBe(200);
  return PersonWriteResponseSchema.parse(response.json());
}
async function visits(id: string) {
  const response = await fixture.read(`/people/${id}/visits`);
  expect(response.statusCode, response.body).toBe(200);
  return PersonVisitsResponseSchema.parse(response.json());
}

it('IDC-02 concurrent independent actors normalize one reliable document into one guest without overwriting the winner', async () => {
  const document = passport(), input = fields(document);
  const candidates = [
    { ...input, name: '合成并发甲' },
    { ...input, name: '合成并发乙', document: { type: 'PASSPORT' as const, number: ` ${document.toLowerCase()} ` } },
  ];
  const responses = await Promise.all(candidates.map((body, index) => fixture.write('/people', body, index === 0 ? fixture.front : fixture.admin)));
  responses.forEach(response => expect(response.statusCode, response.body).toBe(201));
  const results = responses.map(response => PersonWriteResponseSchema.parse(response.json()));
  expect(new Set(results.map(result => result.personId)).size).toBe(1);
  expect(results.map(result => result.matchedExisting).sort()).toEqual([false, true]);
  const winner = results.findIndex(result => !result.matchedExisting), saved = await person(results[0]!.personId);
  expect(saved.person.name).toBe(candidates[winner]!.name);
  expect(saved.person.version).toBe(results[winner]!.version);
  const matches = await fixture.app.runtime.db.selectFrom('person_identity').selectAll()
    .where('number_hmac', '=', fixture.app.runtime.personalData!.identity.fingerprint('PASSPORT', document)).execute();
  expect(matches).toHaveLength(1); expect(matches[0]?.person_id).toBe(saved.person.id);
  expect(JSON.stringify(matches)).not.toContain(document);
});

it('IDC-02 identical name and phone without a document stay separate and appear as possible duplicates', async () => {
  const input = fields(null), first = await create(input), second = await create(input);
  expect(first.personId).not.toBe(second.personId);
  expect(first.matchedExisting).toBe(false); expect(second.matchedExisting).toBe(false);
  const firstView = await person(first.personId), secondView = await person(second.personId);
  expect(firstView.possibleDuplicates).toContainEqual(expect.objectContaining({ id: second.personId, name: input.name, phone: input.phone }));
  expect(secondView.possibleDuplicates).toContainEqual(expect.objectContaining({ id: first.personId, name: input.name, phone: input.phone }));
  expect(await fixture.app.runtime.db.selectFrom('person_identity').select('person_id').where('person_id', 'in', [first.personId, second.personId]).execute()).toEqual([]);
});

it('PPL-01 IDC-04 document KEEP, SET and CLEAR preserve identity ownership and release only the replaced lookup', async () => {
  const oldNumber = passport(), newNumber = passport(), input = fields(oldNumber), made = await create(input);
  const originalIdentity = await fixture.app.runtime.db.selectFrom('person_identity').selectAll().where('person_id', '=', made.personId).executeTakeFirstOrThrow();
  const kept = await update(made.personId, { ...input, name: '合成改名保留证件', document: { action: 'KEEP' }, expectedVersion: made.version });
  expect(await fixture.app.runtime.db.selectFrom('person_identity').selectAll().where('person_id', '=', made.personId).executeTakeFirstOrThrow()).toEqual(originalIdentity);
  const changed = await update(made.personId, { ...input, document: { action: 'SET', type: 'PASSPORT', number: newNumber }, expectedVersion: kept.version });
  const shown = await fixture.write(`/people/${made.personId}/identity`, { reason: '合成核对换证结果' }, fixture.admin);
  expect(shown.statusCode, shown.body).toBe(200);
  expect(PersonIdentityResponseSchema.parse(shown.json()).document).toEqual({ type: 'PASSPORT', number: newNumber });
  expect(await fixture.app.runtime.db.selectFrom('person_identity').select('person_id').where('number_hmac', '=', originalIdentity.number_hmac).execute()).toEqual([]);
  expect((await create(fields(newNumber))).personId).toBe(made.personId);
  const cleared = await update(made.personId, { ...input, document: { action: 'CLEAR' }, expectedVersion: changed.version });
  expect(cleared.version).toBe(changed.version + 1);
  expect((await person(made.personId)).person.document).toEqual({ protected: false, type: null, masked: null });
  expect(await fixture.app.runtime.db.selectFrom('person_identity').select('person_id').where('person_id', '=', made.personId).execute()).toEqual([]);
  expect((await fixture.write(`/people/${made.personId}/identity`, { reason: '合成核对已清空证件' }, fixture.admin)).statusCode).toBe(404);
  const reusedNumber = await create(fields(newNumber));
  expect(reusedNumber.personId).not.toBe(made.personId); expect(reusedNumber.matchedExisting).toBe(false);
});

it('IDC-02 another guest document cannot replace this identity or partially edit the current record', async () => {
  const input = fields(passport()), made = await create(input), otherNumber = passport(), other = await create(fields(otherNumber));
  const before = await person(made.personId), key = randomUUID();
  const body: UpdatePerson = { ...input, name: '合成不得写入姓名', phone: '13000000982', document: { action: 'SET', type: 'PASSPORT', number: otherNumber }, expectedVersion: made.version };
  const response = await fixture.write(`/people/${made.personId}`, body, fixture.front, 'PUT', key);
  expect(response.statusCode, response.body).toBe(409); expect(response.json()).toMatchObject({ code: 'IDENTITY_CONFLICT' });
  expect((await person(made.personId)).person).toEqual(before.person);
  expect((await create(fields(otherNumber))).personId).toBe(other.personId);
  const receipt = await fixture.read(`/people/operations/${key}`);
  expect(PeopleOperationReceiptSchema.parse(receipt.json())).toMatchObject({ state: 'COMPLETED', status: 409, body: { code: 'IDENTITY_CONFLICT' } });
  expect(receipt.body).not.toContain(otherNumber); expect(receipt.body).not.toContain('合成不得写入姓名');
});

it('PPL-01 two editors at one version get one update and one version conflict without a lost update', async () => {
  const input = fields(passport()), made = await create(input);
  const candidates: UpdatePerson[] = ['合成并发修改甲', '合成并发修改乙'].map(name => ({ ...input, name, document: { action: 'KEEP' }, expectedVersion: made.version }));
  const responses = await Promise.all(candidates.map((body, index) => fixture.write(`/people/${made.personId}`, body, index === 0 ? fixture.front : fixture.admin, 'PUT')));
  expect(responses.map(response => response.statusCode).sort()).toEqual([200, 409]);
  expect(responses.find(response => response.statusCode === 409)!.json()).toMatchObject({ code: 'STALE_VERSION' });
  const winner = responses.findIndex(response => response.statusCode === 200), current = (await person(made.personId)).person;
  expect(current).toMatchObject({ name: candidates[winner]!.name, version: made.version + 1 });
  expect(await fixture.app.runtime.db.selectFrom('audit_event').select('id').where('entity_id', '=', made.personId).where('action', '=', 'people.updated').execute()).toHaveLength(1);
});

async function zeroNightVisit(personId: string, document: string) {
  const suffix = randomUUID().slice(0, 8);
  async function post(path: string, body: object) {
    const response = await fixture.write(path, body, fixture.admin);
    expect(response.statusCode, response.body).toBe(201); return response.json<unknown>();
  }
  const building = BuildingResponseSchema.parse(await post('/buildings', { name: `合成客档零晚${suffix}`, keyMode: 'NONE' })).building;
  const floor = FloorResponseSchema.parse(await post('/floors', { buildingId: building.id, name: '合成一层', sortOrder: 1 })).floor;
  const type = RoomTypeResponseSchema.parse(await post('/room-types', { name: `合成客档房型${suffix}`, defaultBedCount: 1, genderPolicy: 'ANY', referencePriceCents: null })).roomType;
  const room = RoomResponseSchema.parse(await post('/rooms', { buildingId: building.id, floorId: floor.id, roomTypeId: type.id, kind: 'GUEST', number: '合成零晚房', bedCount: 1, genderPolicyOverride: null, lockCode: null, tags: [], position: null })).room;
  const day = businessDateAt(new Date()), next = new Date(`${day}T00:00:00Z`); next.setUTCDate(next.getUTCDate() + 1);
  const during = { from: day, to: next.toISOString().slice(0, 10) }, memberId = randomUUID();
  const reservation = await fixture.create({ source: 'FRONT_DESK', mode: 'PERSON', during, contact: null, referrer: null, remarks: '合成当天离店历史', members: [{ id: memberId, personId, name: '合成历史原名', gender: 'MALE', phone: '13000000983', document: { action: 'SET', type: 'PASSPORT', number: document } }] });
  const allocated = await fixture.write(`/reservations/${reservation.id}/allocation/commit`, { expectedVersion: reservation.version, placements: [{ clientId: randomUUID(), mode: 'PERSON', roomId: room.id, roomVersion: room.version, during, allocationMode: 'EXCLUSIVE', memberIds: [memberId] }] });
  expect(allocated.statusCode, allocated.body).toBe(200);
  const assigned = ReservationResponseSchema.parse(allocated.json()).reservation, stay = assigned.stays[0]!;
  const arrival = await fixture.write(`/reservations/${reservation.id}/stays/check-in`, { expectedVersion: assigned.version, selections: [{ scope: 'ROOM', stayId: stay.id, expectedStayVersion: stay.version }], occurrence: { kind: 'NOW' } });
  expect(arrival.statusCode, arrival.body).toBe(200);
  const entered = StayOperationResponseSchema.parse(arrival.json()).reservation;
  const departure = await fixture.write(`/reservations/${reservation.id}/stays/check-out`, { expectedVersion: entered.version, selections: [{ scope: 'ROOM', stayId: stay.id, expectedStayVersion: entered.stays.find(item => item.id === stay.id)!.version, capacityDisposition: 'RELEASE', returnCardIds: [] }], occurrence: { kind: 'NOW' } });
  expect(departure.statusCode, departure.body).toBe(200);
  return { reservationId: reservation.id, stayId: stay.id, memberId, day };
}

it('PPL-01 editing, clearing identity, archiving and restoring preserve original zero-night visit facts', async () => {
  const number = passport(), input = fields(number), made = await create(input), history = await zeroNightVisit(made.personId, number);
  const original = await visits(made.personId), visit = original.items.find(item => item.reservationId === history.reservationId)!;
  expect(visit).toMatchObject({ memberId: history.memberId, name: '合成历史原名', phone: '13000000983', document: { protected: true, type: 'PASSPORT' } });
  expect(visit.stays).toHaveLength(1);
  expect(visit.stays[0]).toMatchObject({ id: history.stayId, status: 'CHECKED_OUT', during: { from: history.day, to: history.day }, actualCheckInAt: expect.any(String), actualCheckOutAt: expect.any(String) });
  const edited = await update(made.personId, { ...input, name: '合成当前改名', phone: '13000000984', preferences: ['近电梯'], document: { action: 'CLEAR' }, expectedVersion: made.version });
  const archive = await fixture.write(`/people/${made.personId}/archive`, { expectedVersion: edited.version, reason: '合成归档历史保护' });
  expect(archive.statusCode, archive.body).toBe(200);
  const archived = PersonWriteResponseSchema.parse(archive.json());
  expect((await person(made.personId)).person.archivedAt).not.toBeNull();
  expect(await visits(made.personId)).toEqual(original);
  const reservation = await fixture.read(`/reservations/${history.reservationId}`);
  expect(reservation.statusCode, reservation.body).toBe(200);
  expect(ReservationResponseSchema.parse(reservation.json()).reservation.members.find(member => member.id === history.memberId)).toMatchObject({ name: '合成历史原名', phone: '13000000983', document: visit.document });
  const restored = await fixture.write(`/people/${made.personId}/restore`, { expectedVersion: archived.version, reason: '合成恢复客档' });
  expect(restored.statusCode, restored.body).toBe(200);
  expect((await person(made.personId)).person).toMatchObject({ archivedAt: null, name: '合成当前改名', phone: '13000000984', document: { protected: false } });
  expect(await visits(made.personId)).toEqual(original);
});

it('PPL-01 archive is versioned, excludes active searches and cannot be bypassed by duplicate identity creation', async () => {
  const number = passport(), input = fields(number), made = await create(input), key = randomUUID();
  const body = { expectedVersion: made.version, reason: '合成归档核对' };
  const archived = await fixture.write(`/people/${made.personId}/archive`, body, fixture.front, 'POST', key);
  expect(archived.statusCode, archived.body).toBe(200);
  const replay = await fixture.write(`/people/${made.personId}/archive`, body, fixture.front, 'POST', key);
  expect(replay.statusCode).toBe(200); expect(replay.json()).toEqual(archived.json());
  expect(await fixture.app.runtime.db.selectFrom('audit_event').select('id').where('entity_id', '=', made.personId).where('action', '=', 'people.archived').execute()).toHaveLength(1);
  const search = async (archived: boolean) => {
    const response = await fixture.write('/people/search', { document: input.document, archived });
    expect(response.statusCode, response.body).toBe(200); return PeopleResponseSchema.parse(response.json()).items;
  };
  expect(await search(false)).toEqual([]); expect((await search(true)).map(item => item.id)).toEqual([made.personId]);
  const duplicate = await fixture.write('/people', input);
  expect(duplicate.statusCode).toBe(409); expect(duplicate.json()).toMatchObject({ code: 'PERSON_ARCHIVED' });
  const stale = await fixture.write(`/people/${made.personId}/restore`, { expectedVersion: made.version, reason: '合成旧版本恢复' });
  expect(stale.statusCode).toBe(409); expect(stale.json()).toMatchObject({ code: 'STALE_VERSION' });
  expect((await person(made.personId)).person.archivedAt).not.toBeNull();
});

async function withIndependentAdministrator(work: (identity: Identity, staffId: string) => Promise<void>) {
  const staffId = '00000000-0000-4000-8000-000000000004';
  const previous = await fixture.app.runtime.db.selectFrom('staff').select('status').where('id', '=', staffId).executeTakeFirstOrThrow();
  const roles = await fixture.app.runtime.db.selectFrom('staff_role').select('role').where('staff_id', '=', staffId).execute();
  try {
    const granted = await fixture.write(`/staff/${staffId}/access`, { enabled: true, roles: ['ADMIN'] }, fixture.admin, 'PUT');
    expect(granted.statusCode, granted.body).toBe(200);
    await work(await fixture.login(staffId), staffId);
  } finally {
    const restored = await fixture.write(`/staff/${staffId}/access`, { enabled: previous.status === 'ACTIVE', roles: roles.map(row => row.role) }, fixture.admin, 'PUT');
    expect(restored.statusCode, restored.body).toBe(200);
  }
}

it('IDC-04 PPL-04 current roles revoke identity disclosure, personal exports and receipts in an existing session', async () => withIndependentAdministrator(async (owner, staffId) => {
  const number = passport(), input = fields(number), createKey = randomUUID(), made = await create(input, owner, createKey);
  const disclosed = await fixture.write(`/people/${made.personId}/identity`, { reason: '合成授权查看' }, owner);
  expect(disclosed.statusCode, disclosed.body).toBe(200); expect(PersonIdentityResponseSchema.parse(disclosed.json()).document.number).toBe(number);
  const exportKey = randomUUID(), exportBody = { personIds: [made.personId], includeFullDocument: true, reason: '合成权限撤回演练' };
  const exported = await fixture.write('/people/exports', exportBody, owner, 'POST', exportKey);
  expect(exported.statusCode, exported.body).toBe(201); PersonalExportResponseSchema.parse(exported.json());
  expect((await fixture.read(`/people/exports/${exportKey}/file`, owner)).statusCode).toBe(200);
  expect((await fixture.read(`/people/exports/${exportKey}/file`, fixture.admin)).statusCode).toBe(404);
  expect(PeopleOperationReceiptSchema.parse((await fixture.read(`/people/operations/${exportKey}`, fixture.admin)).json())).toEqual({ state: 'NOT_FOUND' });
  const front = await fixture.write(`/staff/${staffId}/access`, { enabled: true, roles: ['FRONT_DESK'] }, fixture.admin, 'PUT');
  expect(front.statusCode, front.body).toBe(200);
  expect((await fixture.read(`/people/${made.personId}`, owner)).statusCode).toBe(200);
  expect((await fixture.write(`/people/${made.personId}/identity`, { reason: '合成已撤权重试' }, owner)).statusCode).toBe(403);
  expect((await fixture.write('/people/exports', exportBody, owner, 'POST', exportKey)).statusCode).toBe(403);
  expect((await fixture.read(`/people/exports/${exportKey}/file`, owner)).statusCode).toBe(403);
  expect((await fixture.read(`/people/operations/${exportKey}`, owner)).statusCode).toBe(403);
  const cleaner = await fixture.write(`/staff/${staffId}/access`, { enabled: true, roles: ['HOUSEKEEPING'] }, fixture.admin, 'PUT');
  expect(cleaner.statusCode, cleaner.body).toBe(200);
  for (const path of [`/people/${made.personId}`, `/people/${made.personId}/visits`, `/people/operations/${createKey}`]) expect((await fixture.read(path, owner)).statusCode).toBe(403);
  expect((await fixture.write('/people', input, owner, 'POST', createKey)).statusCode).toBe(403);
  expect((await fixture.write(`/people/${made.personId}`, { ...input, expectedVersion: made.version, document: { action: 'KEEP' } }, owner, 'PUT')).statusCode).toBe(403);
  const audits = await fixture.app.runtime.db.selectFrom('audit_event').selectAll().where('entity_id', '=', made.personId).where('action', '=', 'people.identity.viewed').execute();
  expect(audits).toHaveLength(1); expect(JSON.stringify(audits)).not.toContain(number);
}));

it('IDC-04 person mutations, search, disclosure and archive keep original document and phone out of audits, receipts and outbox', async () => {
  const number = passport(), replacement = passport(), input = fields(number), made = await create(input);
  const disclosureReason = `合成护照核对 ${replacement}`, archiveReason = `合成历史证件归档 ${number}`;
  const changed = await update(made.personId, { ...input, document: { action: 'SET', type: 'PASSPORT', number: replacement }, expectedVersion: made.version });
  const search = await fixture.write('/people/search', { document: { type: 'PASSPORT', number: replacement } });
  expect(search.statusCode, search.body).toBe(200);
  expect(PeopleResponseSchema.parse(search.json()).items.map(item => item.id)).toEqual([made.personId]);
  expect(search.body).not.toContain(replacement);
  const view = await fixture.write(`/people/${made.personId}/identity`, { reason: disclosureReason }, fixture.admin);
  expect(view.statusCode, view.body).toBe(200);
  const archived = await fixture.write(`/people/${made.personId}/archive`, { expectedVersion: changed.version, reason: archiveReason });
  expect(archived.statusCode, archived.body).toBe(200);
  const [audits, receipts, outbox] = await Promise.all([
    fixture.app.runtime.db.selectFrom('audit_event').selectAll().where('action', 'like', 'people.%').execute(),
    fixture.app.runtime.db.selectFrom('idempotency').selectAll().where('operation', 'like', 'people.%').execute(),
    fixture.app.runtime.db.selectFrom('outbox').selectAll().where('topic', 'like', 'people.%').execute(),
  ]);
  expect(audits.some(row => row.entity_id === made.personId && row.action === 'people.identity.viewed')).toBe(true);
  for (const action of ['people.identity.viewed', 'people.archived']) {
    const event = audits.find(row => row.entity_id === made.personId && row.action === action)!;
    expect(event.before_after).toMatchObject({ reasonProtected: { algorithm: 'AES-256-GCM' } });
    expect(event.before_after).not.toHaveProperty('reason');
  }
  const safeRecords = JSON.stringify({ audits, receipts, outbox });
  for (const raw of [number, replacement, input.phone!, disclosureReason, archiveReason]) expect(safeRecords).not.toContain(raw);
  const protectedIdentity = await fixture.app.runtime.db.selectFrom('person_identity').selectAll().where('person_id', '=', made.personId).executeTakeFirstOrThrow();
  expect(protectedIdentity.number_encrypted).toMatchObject({ algorithm: 'AES-256-GCM' });
  expect(JSON.stringify(protectedIdentity)).not.toContain(replacement);
});

const fullWidth = (value: string) => value.replace(/[A-Z0-9]/gu, character => String.fromCharCode(character.charCodeAt(0) + 0xfee0));
const separated = (value: string) => value.toLowerCase().match(/.{1,4}/gu)!.join(' - ');
const textFieldMessage = '请把完整证件号码填在专用证件栏，不要写入姓名、偏好或备注。';
function expectKnownNumberRejection(body: unknown, fieldNames: string[]) {
  expect(body).toMatchObject({
    code: 'VALIDATION_ERROR', message: '提交的信息不符合要求，请核对标出的字段后重新提交。',
    details: { fields: fieldNames.map(field => ({ field, message: textFieldMessage })) },
  });
}

it('IDC-04 new guest rejects the supplied passport in name, preferences or remarks with safe fixed Chinese errors', async () => {
  const number = passport(), input = fields(number), key = randomUUID();
  const unsafe: CreatePerson = { ...input, name: `合成${number.toLowerCase()}`, preferences: [fullWidth(number)], remarks: `合成说明 ${separated(number)}` };
  const response = await fixture.write('/people', unsafe, fixture.front, 'POST', key);
  expect(response.statusCode, response.body).toBe(400);
  expectKnownNumberRejection(response.json(), ['name', 'remarks', 'preferences.0']);
  for (const raw of [number, number.toLowerCase(), unsafe.name, unsafe.preferences[0]!, unsafe.remarks]) expect(response.body).not.toContain(raw);
  expect(await fixture.app.runtime.db.selectFrom('person').select('id').where('name', '=', unsafe.name).execute()).toEqual([]);
  expect(await fixture.app.runtime.db.selectFrom('person_identity').select('person_id').where('number_hmac', '=', fixture.app.runtime.personalData!.identity.fingerprint('PASSPORT', number)).execute()).toEqual([]);
  const receipt = await fixture.read(`/people/operations/${key}`), recovered = PeopleOperationReceiptSchema.parse(receipt.json());
  expect(recovered).toMatchObject({ state: 'COMPLETED', status: 400 });
  if (recovered.state !== 'COMPLETED') throw new Error('Missing rejected person operation receipt');
  expectKnownNumberRejection(recovered.body, ['name', 'remarks', 'preferences.0']);
  const made = await create(input), stored = await fixture.app.runtime.db.selectFrom('person').selectAll().where('id', '=', made.personId).executeTakeFirstOrThrow();
  expect(made.matchedExisting).toBe(false);
  const safe = JSON.stringify({ stored, view: await person(made.personId), receipt: receipt.json() });
  for (const raw of [number, number.toLowerCase(), fullWidth(number), separated(number)]) expect(safe).not.toContain(raw);
});

it('IDC-04 KEEP, SET and CLEAR all reject old or new known passport text without modifying the guest or protected identity', async () => {
  const oldNumber = passport(), newNumber = passport(), input = fields(oldNumber), made = await create(input);
  const before = (await person(made.personId)).person;
  const identity = await fixture.app.runtime.db.selectFrom('person_identity').selectAll().where('person_id', '=', made.personId).executeTakeFirstOrThrow();
  const attempts: { body: UpdatePerson; fields: string[] }[] = [
    { body: { ...input, document: { action: 'KEEP' }, expectedVersion: made.version, name: `合成 ${fullWidth(oldNumber)}` }, fields: ['name'] },
    { body: { ...input, document: { action: 'SET', type: 'PASSPORT', number: newNumber }, expectedVersion: made.version, remarks: `合成旧证件 ${separated(oldNumber)}` }, fields: ['remarks'] },
    { body: { ...input, document: { action: 'SET', type: 'PASSPORT', number: newNumber }, expectedVersion: made.version, remarks: `合成新证件 ${separated(newNumber)}` }, fields: ['remarks'] },
    { body: { ...input, document: { action: 'CLEAR' }, expectedVersion: made.version, preferences: [fullWidth(oldNumber)] }, fields: ['preferences.0'] },
  ];
  const keys: string[] = [];
  for (const attempt of attempts) {
    const key = randomUUID(); keys.push(key);
    const response = await fixture.write(`/people/${made.personId}`, attempt.body, fixture.front, 'PUT', key);
    expect(response.statusCode, response.body).toBe(400); expectKnownNumberRejection(response.json(), attempt.fields);
    for (const raw of [oldNumber, newNumber, fullWidth(oldNumber), separated(oldNumber), separated(newNumber)]) expect(response.body).not.toContain(raw);
    expect((await person(made.personId)).person).toEqual(before);
    expect(await fixture.app.runtime.db.selectFrom('person_identity').selectAll().where('person_id', '=', made.personId).executeTakeFirstOrThrow()).toEqual(identity);
  }
  const [stored, receipts, audits] = await Promise.all([
    fixture.app.runtime.db.selectFrom('person').selectAll().where('id', '=', made.personId).executeTakeFirstOrThrow(),
    fixture.app.runtime.db.selectFrom('idempotency').selectAll().where('key', 'in', keys).execute(),
    fixture.app.runtime.db.selectFrom('audit_event').selectAll().where('entity_id', '=', made.personId).where('action', '=', 'people.updated').execute(),
  ]);
  expect(receipts).toHaveLength(attempts.length); expect(audits).toEqual([]);
  const safe = JSON.stringify({ stored, receipts, view: await person(made.personId) });
  for (const raw of [oldNumber, newNumber, fullWidth(oldNumber), separated(oldNumber), separated(newNumber)]) expect(safe).not.toContain(raw);
});
