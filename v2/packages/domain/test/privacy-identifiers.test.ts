import { describe, expect, it } from 'vitest';
import { redactSensitive, redactSensitiveText } from '../src/privacy.js';

const id = '20fdf2fd-1067-48fc-bf72-b19663169562';
const reference = `XH-${id}`;

describe('OPS-01 OPS-04: structured system identifiers are distinct from private free text', () => {
  it('preserves canonical UUID audit/log fields and full system reservation references', () => {
    const input = { id, actor_id: id, entity_id: id, request_id: id, reservationId: id, requestId: id,
      nested: { stayId: id, draftId: id, businessReference: id, reservationReference: reference, reference } };
    expect(redactSensitive(input)).toEqual(input);
  });
  it('preserves exact protected-reason event references without exempting reason text or malformed references', () => {
    const references = { reasonEventId: id, reason_event_id: id, nested: { reasonEventId: id } };
    expect(redactSensitive(references)).toEqual(references);
    for (const input of [{ reason: id }, { customReasonEventId: id }, { reasonEventId: `原因 ${id}` }, { reason_event_id: '19663169562' }]) {
      expect(JSON.stringify(redactSensitive(input))).not.toContain('19663169562');
    }
  });
  it('preserves only explicitly named identifier arrays, including nested audit before/after', () => {
    const input = { before: { affectedStayIds: [id], affectedOccupantIds: [id] }, after: { createdStayIds: [id], replacedStayIds: [id], recipientStaffIds: [id], rowIds: [id] } };
    expect(redactSensitive(input)).toEqual(input);
  });
  it('preserves approval payload and normalized revision UUIDs in both supported field spellings', () => {
    const input = { before: { payloadRevisionId: id, normalizedRevisionId: id },
      after: { payload_revision_id: id, normalized_revision_id: id } };
    expect(redactSensitive(input)).toEqual(input);
  });
  it('preserves real cancellation, restoration, blacklist and invalid-recipient audit identities', () => {
    const input = { cancellationEventId: id, cancellation_event_id: id,
      retainedStayIds: [id], retainedCapacityStayIds: [id], restoredStayIds: [id], restoredOccupantIds: [id], matchIds: [id], invalidRecipientStaffIds: [id],
      retained_stay_ids: [id], retained_capacity_stay_ids: [id], restored_stay_ids: [id], restored_occupant_ids: [id], match_ids: [id], invalid_recipient_staff_ids: [id] };
    expect(redactSensitive(input)).toEqual(input);
    // Composite warning identifiers do not widen the complete-UUID field boundary.
    expect(JSON.stringify(redactSensitive({ warningIds: [`duplicate:${id}:${id}`] }))).not.toContain('19663169562');
  });
  it('INV-01 INV-05 OPS-01: retains exact server-generated SHA-256 plan digests even when hexadecimal digits resemble a phone', () => {
    const digests = ['e633e4e7e178083613240077956a9bbec2dd839c07a12e27e5ae1187aa6fb1ed',
      'be7d001b34a91753880959f28c8b2b716876f32984c46a72bdb6bd3ff50c20fc'];
    for (const digest of digests) {
      const input = { before: { digest }, after: { digest, planAssetId: id } };
      expect(redactSensitive(input)).toEqual(input);
    }
  });
  it('OPS-01 OPS-04: digest exemption never extends to free text, arrays, extra field names or malformed hashes', () => {
    const digest = 'be7d001b34a91753880959f28c8b2b716876f32984c46a72bdb6bd3ff50c20fc';
    for (const input of [digest, { note: digest }, { customDigest: digest }, { digest: [digest] },
      { digest: { note: digest } }, { digest: digest.toUpperCase() }, { digest: `f${digest}` },
      { digest: `${digest}f` }, { digest: '19663169562' }, { digest: 19663169562 }]) {
      expect(redactSensitive(input)).not.toEqual(input);
    }
  });
  it('OPS-01 OPS-04: private and phone fields still take precedence over exact digest-shaped values', () => {
    const digest = 'be7d001b34a91753880959f28c8b2b716876f32984c46a72bdb6bd3ff50c20fc';
    for (const input of [{ phoneDigest: digest }, { secretDigest: digest }, { identityNumber: digest },
      { credential: { digest } }, { phone: { digest } }]) {
      expect(JSON.stringify(redactSensitive(input))).not.toContain(digest);
    }
  });
  it('does not turn suffixes, unstructured strings or malformed identifier fields into privacy exemptions', () => {
    for (const input of [id, reference, { text: reference }, { customId: id }, { customIds: [id] },
      { reservationId: `order ${id}` }, { reservationId: '19663169562' }, { reference: `XH-${id} phone 19663169562` },
      { affectedStayIds: [`phone ${id}`, { text: id }] }]) {
      expect(JSON.stringify(redactSensitive(input))).not.toContain('19663169562');
    }
    expect(redactSensitiveText(`订单 ${reference} /reservations/${id} 电话 19663169562`)).not.toContain('19663169562');
  });
  it('sensitive keys always win even when the value is shaped like a trusted system identifier', () => {
    const result = redactSensitive({ phone: id, phone_id: id, identityNumber: id, document_number: reference,
      authorization: { reservationId: id }, token: id, secrets: [id], privateKey: { affectedStayIds: [id] } });
    expect(JSON.stringify(result)).not.toContain(id);
    expect(JSON.stringify(result)).not.toContain(reference);
    expect(JSON.stringify(result)).not.toContain('19663169562');
  });
  it('identifier arrays do not exempt arbitrary objects, private fields, numbers or free-text members', () => {
    const result = redactSensitive({ stayIds: [id, 19663169562, '19663169562', { remarks: id, phone: id }] });
    expect(result).toEqual({ stayIds: [id, '[已隐藏]', '196****9562', { remarks: '20fdf2fd-1067-48fc-bf72-b196****9562', phone: '20f*****************************9562' }] });
  });
});
