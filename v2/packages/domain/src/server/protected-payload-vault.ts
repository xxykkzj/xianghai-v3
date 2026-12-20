import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
export const PROTECTED_DRAFT_MAX_BYTES = 2 * 1024 * 1024;
export interface ProtectedPayloadContext { readonly identifiers:readonly string[] }
export interface ProtectedPayloadVaultConfig { readonly activeKeyVersion: string; readonly encryptionKeys: Readonly<Record<string, Uint8Array>> }
export interface EncryptedDraftPayload { readonly algorithm: 'AES-256-GCM'; readonly keyVersion: string; readonly nonce: string; readonly ciphertext: string; readonly tag: string }
const maxEncodedLength = Math.ceil(PROTECTED_DRAFT_MAX_BYTES * 4 / 3);
const versionPattern = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
function contextBytes(namespace: string, version: string, context: ProtectedPayloadContext): Buffer {
  if (!context.identifiers.every((id) => /^[A-Za-z0-9_-]{1,128}$/.test(id))) throw new Error('草稿保护上下文无效。');
  return Buffer.from(JSON.stringify([namespace, version, ...context.identifiers]), 'utf8');
}
function decode(value: string, limit: number, exact?: number): Buffer {
  if (typeof value !== 'string' || value.length > limit || !/^[A-Za-z0-9_-]+$/.test(value)) throw new Error();
  const bytes = Buffer.from(value, 'base64url');
  if (bytes.toString('base64url') !== value || (exact !== undefined && bytes.length !== exact)) throw new Error();
  return bytes;
}
/** Separate bounded AEAD payload vault. Keys must be independent from identity/HMAC keys. */
export function createProtectedPayloadVault(config: ProtectedPayloadVaultConfig, namespace: string) {
  if (!/^[a-z0-9.-]{1,100}$/.test(namespace)) throw new Error('保护上下文无效。');
  if (!versionPattern.test(config.activeKeyVersion)) throw new Error('草稿保护密钥配置无效。');
  const keys = new Map<string, Buffer>();
  for (const [version, value] of Object.entries(config.encryptionKeys)) {
    if (!versionPattern.test(version) || value.byteLength !== 32) throw new Error('草稿保护密钥必须为独立的 32 字节密钥。');
    keys.set(version, Buffer.from(value));
  }
  const activeKey = keys.get(config.activeKeyVersion); if (!activeKey) throw new Error('找不到当前版本的草稿保护密钥。');
  const activeKeyVersion = config.activeKeyVersion;
  return {
    encrypt(payload: unknown, context: ProtectedPayloadContext): EncryptedDraftPayload {
      let serialized: string | undefined;
      try { serialized = JSON.stringify(payload); } catch { throw new Error('草稿内容不符合安全保存格式。'); }
      if (serialized === undefined) throw new Error('草稿内容不符合安全保存格式。');
      if (Buffer.byteLength(serialized, 'utf8') > PROTECTED_DRAFT_MAX_BYTES) throw new Error('草稿超过安全保存上限。');
      const nonce = randomBytes(12); const cipher = createCipheriv('aes-256-gcm', activeKey, nonce, { authTagLength: 16 });
      cipher.setAAD(contextBytes(namespace, activeKeyVersion, context));
      const ciphertext = Buffer.concat([cipher.update(serialized, 'utf8'), cipher.final()]);
      return { algorithm: 'AES-256-GCM', keyVersion: activeKeyVersion, nonce: nonce.toString('base64url'), ciphertext: ciphertext.toString('base64url'), tag: cipher.getAuthTag().toString('base64url') };
    },
    decrypt(envelope: EncryptedDraftPayload, context: ProtectedPayloadContext): unknown {
      try {
        if (envelope.algorithm !== 'AES-256-GCM' || !versionPattern.test(envelope.keyVersion)) throw new Error();
        const key = keys.get(envelope.keyVersion); if (!key) throw new Error();
        const ciphertext = decode(envelope.ciphertext, maxEncodedLength);
        if (ciphertext.length > PROTECTED_DRAFT_MAX_BYTES) throw new Error();
        const decipher = createDecipheriv('aes-256-gcm', key, decode(envelope.nonce, 16, 12), { authTagLength: 16 });
        decipher.setAAD(contextBytes(namespace, envelope.keyVersion, context)); decipher.setAuthTag(decode(envelope.tag, 22, 16));
        const plaintext = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
        return JSON.parse(plaintext.toString('utf8')) as unknown;
      } catch { throw new Error('草稿信息校验失败，请核对所属员工、草稿和密钥版本。'); }
    },
  };
}
