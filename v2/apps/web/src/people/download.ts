import { ApiErrorSchema, PersonalExportResponseSchema, type PersonalExportResponse } from '@hms/contracts';
import { RequestFailure } from '../api';
const mime='application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
export async function downloadPeople(metadata: PersonalExportResponse, active: () => boolean, save: (blob: Blob, filename: string) => void, signal?: AbortSignal) {
  const result = PersonalExportResponseSchema.parse(metadata);
  if (!active()) return;
  const response = await fetch(result.downloadUrl, { credentials: 'same-origin', cache: 'no-store', headers: { Accept: mime }, signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(30_000)]) : AbortSignal.timeout(30_000) });
  if (!active()) return;
  if (!response.ok) { const error=ApiErrorSchema.safeParse(await response.json().catch(()=>null)); throw new RequestFailure(response.status>=500?'unknown':'rejected',error.success?error.data.code:'EXPORT_DOWNLOAD_DENIED',error.success?error.data.message:'客档导出已失效或权限已改变，请重新核对。',error.success?error.data.requestId:undefined,response.status); }
  if (!response.headers.get('content-type')?.startsWith(mime)) throw new RequestFailure('rejected','EXPORT_FILE_INVALID','文件格式未通过核对，尚未下载。');
  const blob=await response.blob(), signature=new Uint8Array(await blob.slice(0,4).arrayBuffer());
  if (signature[0]!==80||signature[1]!==75||signature[2]!==3||signature[3]!==4) throw new RequestFailure('rejected','EXPORT_FILE_INVALID','文件内容未通过核对，尚未下载。');
  if (active()) save(blob, `hms-people-${result.key}.xlsx`);
}
