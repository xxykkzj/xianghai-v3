import { createCipheriv, createDecipheriv, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';

export interface IdentityContext { readonly personId: string; readonly documentType: string }
export interface IdentityVaultConfig {
  readonly activeKeyVersion: string;
  readonly encryptionKeys: Readonly<Record<string, Uint8Array>>;
  readonly hmacKey: Uint8Array;
}
export interface EncryptedIdentity {
  readonly algorithm: 'AES-256-GCM';
  readonly keyVersion: string;
  readonly nonce: string;
  readonly ciphertext: string;
  readonly tag: string;
}
const versionPattern = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
function validValue(value: string): boolean { return value.trim().length > 0 && value.length <= 256; }
function authenticatedContext(keyVersion: string, context: IdentityContext): Buffer {
  if (!validValue(context.personId) || !validValue(context.documentType)) throw new Error('证件加密上下文无效。');
  return Buffer.from(JSON.stringify(['hms.identity.v1', keyVersion, context.personId, context.documentType]), 'utf8');
}
function decode(value: string, length?: number): Buffer {
  if (value.length > 2048 || !/^[A-Za-z0-9_-]+$/.test(value)) throw new Error('证件信息校验失败。');
  const bytes = Buffer.from(value, 'base64url');
  if (bytes.toString('base64url') !== value || (length !== undefined && bytes.length !== length)) {
    throw new Error('证件信息校验失败。');
  }
  return bytes;
}

/** Server-only: never re-export from the browser-safe domain entry point. */
export function createIdentityVault(config: IdentityVaultConfig) {
  if (config.hmacKey.byteLength !== 32 || !versionPattern.test(config.activeKeyVersion)) {
    throw new Error('证件保护密钥配置无效。');
  }
  const hmacKey = Buffer.from(config.hmacKey);
  const keys = new Map<string, Buffer>();
  for (const [version, source] of Object.entries(config.encryptionKeys)) {
    if (!versionPattern.test(version) || source.byteLength !== 32 || timingSafeEqual(source, hmacKey)) {
      throw new Error('证件加密与查重必须使用独立的 32 字节密钥。');
    }
    keys.set(version, Buffer.from(source));
  }
  const activeKey = keys.get(config.activeKeyVersion);
  if (!activeKey) throw new Error('找不到当前版本的证件加密密钥。');
  const activeKeyVersion = config.activeKeyVersion;
  return {
    encrypt(number: string, context: IdentityContext): EncryptedIdentity {
      if (!validValue(number)) throw new Error('证件号码长度不符合要求。');
      const nonce = randomBytes(12);
      const cipher = createCipheriv('aes-256-gcm', activeKey, nonce, { authTagLength: 16 });
      cipher.setAAD(authenticatedContext(activeKeyVersion, context));
      const ciphertext = Buffer.concat([cipher.update(number, 'utf8'), cipher.final()]);
      return { algorithm: 'AES-256-GCM', keyVersion: activeKeyVersion, nonce: nonce.toString('base64url'),
        ciphertext: ciphertext.toString('base64url'), tag: cipher.getAuthTag().toString('base64url') };
    },
    decrypt(envelope: EncryptedIdentity, context: IdentityContext): string {
      try {
        if (envelope.algorithm !== 'AES-256-GCM' || envelope.ciphertext.length > 2048) throw new Error();
        const key = keys.get(envelope.keyVersion);
        if (!key) throw new Error();
        const decipher = createDecipheriv('aes-256-gcm', key, decode(envelope.nonce, 12), { authTagLength: 16 });
        decipher.setAAD(authenticatedContext(envelope.keyVersion, context));
        decipher.setAuthTag(decode(envelope.tag, 16));
        const plaintext = Buffer.concat([decipher.update(decode(envelope.ciphertext)), decipher.final()]).toString('utf8');
        if (!validValue(plaintext)) throw new Error();
        return plaintext;
      } catch {
        throw new Error('证件信息校验失败，请核对密钥版本和所属客档。');
      }
    },
    fingerprint(documentType: string, number: string): string {
      if (!validValue(documentType) || !validValue(number) || !number.trim()) throw new Error('证件查重信息无效。');
      // JSON tuple encoding separates document types without ambiguous concatenation.
      const normalized = JSON.stringify(['hms.identity.hmac.v1', documentType.trim().toUpperCase(), number.trim().toUpperCase()]);
      return createHmac('sha256', hmacKey).update(normalized, 'utf8').digest('base64url');
    },
  };
}
