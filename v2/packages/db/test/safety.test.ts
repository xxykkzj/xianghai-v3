import { describe, expect, it } from 'vitest';
import { assertDatabaseName, inspectDatabaseUrl } from '../src/safety.js';

describe('OPS-02 OPS-05 test database boundary', () => {
  it('accepts an explicit local test database', () => {
    expect(inspectDatabaseUrl('postgres://localhost/xianghai_test_m0', 'test').database).toBe('xianghai_test_m0');
  });
  it.each(['postgres', 'xianghai', 'xianghai_uat_demo', 'test', 'prod_test/other'])('rejects unsafe actual database name %s', (name) => {
    expect(() => assertDatabaseName(name, 'test')).toThrow();
  });
  it('checks decoded names and never includes credentials in errors', () => {
    expect(() => inspectDatabaseUrl('postgres://operator:secret@example.com/%70roduction', 'test')).toThrow('DATABASE_TARGET_REJECTED');
    try { inspectDatabaseUrl('postgres://operator:secret@example.com/production', 'test'); }
    catch (error) { expect(String(error)).not.toContain('secret'); }
  });
  it('separates UAT names from integration names', () => {
    expect(() => assertDatabaseName('xianghai_test_m0', 'uat')).toThrow();
    expect(() => assertDatabaseName('xianghai_uat_demo', 'uat')).not.toThrow();
  });
  it('rejects libpq parameter overrides and non-PostgreSQL URLs', () => {
    expect(() => inspectDatabaseUrl('postgres://localhost/xianghai_test_m0?dbname=production', 'test')).toThrow();
    expect(() => inspectDatabaseUrl('https://localhost/xianghai_test_m0', 'test')).toThrow();
  });
});

it('OPS-02 rejects a pool-only unsafe preparation before attempting any connection', async () => {
  const { prepareTestDatabase } = await import('../src/testing.js');
  await expect(prepareTestDatabase({ connectionString: 'postgres://127.0.0.1:1/production' })).rejects.toThrow('DATABASE_TARGET_REJECTED');
});
