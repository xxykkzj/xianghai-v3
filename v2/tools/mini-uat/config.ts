import { isIP } from 'node:net';
import { networkInterfaces } from 'node:os';
export interface MiniUatConfiguration { mode: string; host: string; uatKey: string; markerToken: string; developmentKey: string }
export function localAddresses(): string[] { return [...new Set(['127.0.0.1', '::1', ...Object.values(networkInterfaces()).flatMap(list => (list ?? []).map(item => item.address))])]; }
export function isPrivateIpv4(value: string): boolean {
  if (isIP(value) !== 4) return false;
  const parts = value.split('.').map(Number), first = parts[0]!, second = parts[1]!;
  return first === 10 || (first === 172 && second >= 16 && second <= 31) || (first === 192 && second === 168);
}
export function assertMiniUatConfiguration(value: MiniUatConfiguration, local: readonly string[] = localAddresses(), environment = process.env['NODE_ENV']): void {
  if (value.mode !== 'synthetic-mini-uat' || environment === 'production') throw new Error('MINI_UAT_MODE_REQUIRED');
  if (!local.includes(value.host) || !(['127.0.0.1', '::1'].includes(value.host) || isPrivateIpv4(value.host))) throw new Error('MINI_UAT_LISTENER_REJECTED');
  if (!/^[a-f0-9]{64}$/.test(value.uatKey) || value.uatKey === value.markerToken || value.uatKey === value.developmentKey) throw new Error('MINI_UAT_KEY_REQUIRED');
}
export function canonicalPath(value: string): string {
  const path = value.split('?')[0]!;
  if (value.length > 4096 || !/^\/[A-Za-z0-9_/-]*$/.test(path) || path.includes('//') || path.includes('\\')) throw new Error('MINI_UAT_PATH_REJECTED');
  return path;
}
export function isLocalPeer(peer: string, local: readonly string[] = localAddresses()): boolean { return local.includes(peer.replace(/^::ffff:/, '')); }
export function allowRequest(path: string, peer: string, local: readonly string[] = localAddresses()): boolean {
  const normalized = peer.replace(/^::ffff:/, '');
  return isLocalPeer(normalized, local) || (isPrivateIpv4(normalized) && (path.startsWith('/api/mini/') || path === '/api/mini-uat/code'));
}
