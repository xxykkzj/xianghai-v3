import { closeSync, existsSync, fsyncSync, openSync, renameSync, statSync, writeSync } from 'node:fs';
import { join } from 'node:path';
import type { SafeEvent } from './runtime.js';
import { BridgeError, privateDirectory, privateFile } from './safety.js';
const events = new Set<SafeEvent>(['LOCAL_READY', 'RECOVERED_UNKNOWN', 'NETWORK_UNAVAILABLE', 'COMMAND_STARTED', 'COMMAND_RECORDED', 'RESULT_ACCEPTED', 'DEVICE_REVOKED', 'STORAGE_FAILURE', 'ADAPTER_PENDING', 'STOPPED', 'PAIRING_PENDING', 'PAIRING_COMPLETE']);
export function safeLogger(directory: string): (event: SafeEvent) => void {
  const logDirectory = privateDirectory(join(directory, 'logs'));
  return event => {
    if (!events.has(event)) throw new BridgeError('PROTOCOL_INVALID');
    try {
      const path = privateFile(logDirectory, 'bridge-events.jsonl');
      if (existsSync(path) && statSync(path).size > 1024 * 1024) renameSync(path, privateFile(logDirectory, 'bridge-events.previous.jsonl'));
      const fd = openSync(path, 'a', 0o600);
      try { writeSync(fd, JSON.stringify({ time: new Date().toISOString(), event }) + '\n'); fsyncSync(fd); }
      finally { closeSync(fd); }
    } catch { throw new BridgeError('STORAGE_UNAVAILABLE'); }
  };
}
