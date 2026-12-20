import { ApiErrorSchema, type ReportExportResponseSchema } from '@hms/contracts';
import { RequestFailure } from '../api';
import { exportPath } from './presentation';
type ExportResult = ReturnType<typeof ReportExportResponseSchema.parse>;
const mime = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
export async function downloadReport(
    result: ExportResult,
    active: () => boolean,
    save: (file: Blob, name: string) => void,
    signal?: AbortSignal,
): Promise<boolean> {
    if (!active()) return false;
    const response = await fetch(exportPath(result), {
        credentials: 'same-origin',
        cache: 'no-store',
        signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(30_000)]) : AbortSignal.timeout(30_000),
        headers: { Accept: mime },
    });
    if (!active()) return false;
    if (!response.ok) {
        const error = ApiErrorSchema.safeParse(await response.json().catch(() => null));
        throw new RequestFailure(
            response.status >= 500 ? 'unknown' : 'rejected',
            error.success ? error.data.code : 'REPORT_DOWNLOAD_DENIED',
            error.success ? error.data.message : '无法下载报表，请重新核对权限或快照有效期。',
            error.success ? error.data.requestId : undefined,
            response.status,
        );
    }
    if (!response.headers.get('content-type')?.toLowerCase().startsWith(mime))
        throw new RequestFailure(
            'rejected',
            'REPORT_FILE_INVALID',
            '报表文件格式未通过核对，尚未下载。请重新生成或联系管理员。',
        );
    const blob = await response.blob();
    const signature = new Uint8Array(await blob.slice(0, 4).arrayBuffer());
    if (signature[0] !== 80 || signature[1] !== 75 || signature[2] !== 3 || signature[3] !== 4)
        throw new RequestFailure(
            'rejected',
            'REPORT_FILE_INVALID',
            '报表文件内容未通过核对，尚未下载。请重新生成或联系管理员。',
        );
    if (!active()) return false;
    save(blob, `hms-report-${result.kind.toLowerCase()}-${result.key}.xlsx`);
    return true;
}
export function saveReportBlob(file: Blob, name: string) {
    const url = URL.createObjectURL(file),
        anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = name;
    anchor.rel = 'noreferrer';
    anchor.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 0);
}
