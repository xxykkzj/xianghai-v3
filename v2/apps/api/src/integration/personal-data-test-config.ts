import type { PersonalDataConfig } from '../personal-data.js';

export function integrationPersonalDataConfig(activeKeyVersion: 'synthetic-v1' | 'synthetic-v2' = 'synthetic-v1'): PersonalDataConfig {
  return {
    activeKeyVersion,
    encryptionKeys: { 'synthetic-v1': Buffer.alloc(32, 71), 'synthetic-v2': Buffer.alloc(32, 74) },
    hmacKey: Buffer.alloc(32, 72),
    draftEncryptionKeys: { 'synthetic-v1': Buffer.alloc(32, 73), 'synthetic-v2': Buffer.alloc(32, 75) },
  };
}
