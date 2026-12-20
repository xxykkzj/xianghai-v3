import { apiErrorSchema } from '@hms/contracts/errors';
import { createOperationId, MiniFailure, failureOf, nativeParseOptions, type NativePlatform } from '../core/runtime.js';
import { parseUatSettings, type UatSettings } from './config.js';
const installationKey = 'hms:mini-uat:installation';
const uuid = /^[a-f\d]{8}-[a-f\d]{4}-4[a-f\d]{3}-[89ab][a-f\d]{3}-[a-f\d]{12}$/i;
export function createUatPlatform(platform: NativePlatform, input: UatSettings): NativePlatform {
  const settings = parseUatSettings({ hmsUat: input });
  return { ...platform, async login(): Promise<string> {
    let installationId: string | null;
    try {
      installationId = platform.storage.get(installationKey);
      if (installationId !== null && !uuid.test(installationId)) throw new Error('invalid UUID');
      if (installationId === null) {
        installationId = await createOperationId(platform);
        platform.storage.set(installationKey, installationId);
      }
    } catch { throw new MiniFailure('rejected', 'RECOVERY_UNAVAILABLE', '无法保存本机合成验收编号，尚未请求登录。请恢复存储后重试。'); }
    try {
      const response = await platform.http({ url: settings.baseUrl + '/api/mini-uat/code', method: 'POST', headers: { 'Accept': 'application/json', 'Content-Type': 'application/json', 'x-hms-mini-uat-key': settings.uatKey }, body: { installationId } }).promise;
      if (response.statusCode !== 200) {
        const parsed = apiErrorSchema.safeParse(response.data, nativeParseOptions);
        if (!parsed.success) throw new MiniFailure('unknown', 'RESPONSE_UNRECOGNIZED', '合成验收服务返回无法识别的结果，请确认电脑上的专用 UAT 服务。');
        throw new MiniFailure(response.statusCode >= 500 ? 'unknown' : 'rejected', parsed.data.code, parsed.data.message, response.statusCode);
      }
      const result: unknown = response.data;
      if (typeof result !== 'object' || result === null || Object.keys(result).length !== 1 || !('code' in result) || typeof result.code !== 'string' || !result.code.startsWith('synthetic-') || result.code.length > 200) throw new MiniFailure('unknown', 'RESPONSE_UNRECOGNIZED', '合成登录凭据未确认，请重新登录。');
      return result.code;
    } catch (error: unknown) { throw failureOf(error); }
  } };
}
