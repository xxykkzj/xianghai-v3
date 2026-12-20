/** This module belongs only to the explicitly selected local UAT build. */
export interface UatSettings { baseUrl: string; uatKey: string }
export function isUatOrigin(value: string): boolean {
  const match = /^(?:https?):\/\/(localhost|(?:\d{1,3}\.){3}\d{1,3})(?::([1-9]\d{0,4}))?$/.exec(value);
  if (!match || (match[2] !== undefined && Number(match[2]) > 65535)) return false;
  const host = match[1];
  if (host === 'localhost' || host === '127.0.0.1') return true;
  if (!host) return false;
  const parts = host.split('.');
  if (parts.some(part => (part.length > 1 && part.startsWith('0')) || Number(part) > 255)) return false;
  const [first, second] = parts.map(Number);
  return first === 10 || (first === 172 && second !== undefined && second >= 16 && second <= 31) || (first === 192 && second === 168);
}
export function parseUatSettings(input: unknown): UatSettings {
  const invalid = () => new Error('UAT 配置无效：请在本机私有配置 hmsUat 中填写私有网络 origin 与 64 位十六进制验收访问凭据。');
  if (typeof input !== 'object' || input === null || !('hmsUat' in input)) throw invalid();
  const value: unknown = input.hmsUat;
  if (typeof value !== 'object' || value === null || !('baseUrl' in value) || !('uatKey' in value)) throw invalid();
  if (Object.keys(value).some(key => key !== 'baseUrl' && key !== 'uatKey') || typeof value.baseUrl !== 'string' || !isUatOrigin(value.baseUrl) || typeof value.uatKey !== 'string' || !/^[a-f\d]{64}$/i.test(value.uatKey)) throw invalid();
  return { baseUrl: value.baseUrl, uatKey: value.uatKey };
}
