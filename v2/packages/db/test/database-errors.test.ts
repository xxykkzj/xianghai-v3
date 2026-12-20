import { expect, it, vi } from 'vitest';
import { createDatabase } from '../src/database.js';

it('OPS-04 background pool errors produce only a safe structured diagnostic', async () => {
  const handle = createDatabase('postgres://127.0.0.1:1/hms_test_unconnected');
  const stderr = vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
  try {
    expect(() => handle.pool.emit('error', new Error('synthetic-private-connection-detail'))).not.toThrow();
    const output = stderr.mock.calls.map((call) => String(call[0])).join('');
    expect(output).toContain('DATABASE_POOL_ERROR');
    expect(output).not.toContain('synthetic-private');
    expect(output).not.toContain('postgres://');
  } finally { stderr.mockRestore(); await handle.destroy(); }
});
