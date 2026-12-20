import { afterEach, expect, it, vi } from 'vitest';
import { downloadReport } from './download';
const metadata = {
    key: '00000000-0000-4000-8000-000000000001',
    kind: 'USAGE' as const,
    generatedAt: '2026-10-03T00:00:00Z',
    expiresAt: '2026-10-04T00:00:00Z',
    downloadUrl: '/api/reports/exports/00000000-0000-4000-8000-000000000001/file',
};
afterEach(() => vi.unstubAllGlobals());
it('RPT-03 IAM-04 导出文件迟到时权限已撤销，不交给浏览器下载', async () => {
    let finish!: (response: Response) => void;
    vi.stubGlobal(
        'fetch',
        vi.fn(
            () =>
                new Promise<Response>((resolve) => {
                    finish = resolve;
                }),
        ),
    );
    let active = true;
    const save = vi.fn();
    const pending = downloadReport(metadata, () => active, save);
    active = false;
    finish(
        new Response(new Uint8Array([80, 75, 3, 4]), {
            headers: { 'content-type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' },
        }),
    );
    expect(await pending).toBe(false);
    expect(save).not.toHaveBeenCalled();
});
it('RPT-03 IAM-04 下载拒绝仍是中文结构化401，不能把错误JSON存成xlsx', async () => {
    vi.stubGlobal(
        'fetch',
        vi.fn(
            async () =>
                new Response(
                    JSON.stringify({
                        code: 'SESSION_EXPIRED',
                        message: '登录已失效，请重新登录。',
                        requestId: 'synthetic',
                    }),
                    { status: 401, headers: { 'content-type': 'application/json' } },
                ),
        ),
    );
    const save = vi.fn();
    await expect(downloadReport(metadata, () => true, save)).rejects.toMatchObject({
        httpStatus: 401,
        code: 'SESSION_EXPIRED',
        message: '登录已失效，请重新登录。',
    });
    expect(save).not.toHaveBeenCalled();
});
it('RPT-03 文件格式不符不伪称下载成功，通过ZIP签名与类型检查才交给浏览器', async () => {
    const save = vi.fn();
    vi.stubGlobal(
        'fetch',
        vi.fn(async () => new Response('<html>错误</html>', { headers: { 'content-type': 'text/html' } })),
    );
    await expect(downloadReport(metadata, () => true, save)).rejects.toMatchObject({ code: 'REPORT_FILE_INVALID' });
    expect(save).not.toHaveBeenCalled();
    vi.stubGlobal(
        'fetch',
        vi.fn(
            async () =>
                new Response(new Uint8Array([80, 75, 3, 4]), {
                    headers: { 'content-type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' },
                }),
        ),
    );
    expect(await downloadReport(metadata, () => true, save)).toBe(true);
    expect(save).toHaveBeenCalledOnce();
});
