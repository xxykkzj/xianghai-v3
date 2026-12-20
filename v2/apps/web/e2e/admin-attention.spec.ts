import { expect, test, type Page } from '@playwright/test';
import { ApprovalsResponseSchema, NotificationsResponseSchema, operationsHealthSchema } from '@hms/contracts';
import { reportLogin } from './helpers/reports.js';
import { logout } from './helpers/session.js';

const approvalUrl = '/api/approvals?needsAttention=true&limit=1';
const notificationUrl = '/api/notifications?state=FAILED&limit=1';
const healthUrl = '/api/operations/health';
const paths = [approvalUrl, notificationUrl, healthUrl] as const;

async function actualAttention(page: Page) {
    const [approval, notification, health] = await Promise.all([
        page.request.get(approvalUrl), page.request.get(notificationUrl), page.request.get(healthUrl),
    ]);
    expect(approval.ok()).toBe(true); expect(notification.ok()).toBe(true); expect(health.ok()).toBe(true);
    const approvals = ApprovalsResponseSchema.parse(await approval.json());
    const notifications = NotificationsResponseSchema.parse(await notification.json());
    const state = operationsHealthSchema.parse(await health.json());
    expect(approvals.approvals).toHaveLength(1);
    expect(approvals.approvals.every(row => row.needsAttention)).toBe(true);
    expect(notifications.notifications).toHaveLength(1);
    expect(notifications.notifications.every(row => row.state === 'FAILED')).toBe(true);
    expect(state.operations.alerts).toContain('BACKUP_MISSING');
    return state;
}

test('管理员真实审批/失败通知/缺失运行记录对应三条提醒，无伪总数', async ({ page }) => {
    const reads: string[] = [];
    page.on('request', request => {
        const url = new URL(request.url());
        if (request.method() === 'GET' && paths.includes((url.pathname + url.search) as typeof paths[number])) reads.push(url.pathname + url.search);
    });
    await page.setViewportSize({ width: 390, height: 844 });
    await reportLogin(page);
    const attention = page.getByTestId('admin-needs-attention');
    await expect(attention.getByRole('link')).toHaveCount(3);
    for (const path of paths) expect(reads).toContain(path);
    await actualAttention(page);
    await expect(attention.getByRole('link', { name: '有需要人工处理的住宿审批', exact: true })).toHaveAttribute('href', '/approvals');
    await expect(attention.getByRole('link', { name: '有发送失败的通知', exact: true })).toHaveAttribute('href', '/notifications');
    await expect(attention.getByRole('link', { name: '运行状态有异常，查看运行与恢复', exact: true })).toHaveAttribute('href', '/operations');
    await expect(attention).not.toContainText(/共\s*\d|最新|今日.*\d/);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
});

for (const [index, field] of ['approvals', 'notifications', 'health'].entries()) {
    test(`${field}重读丢响应清除旧提醒，其余真实异常继续显示`, async ({ page }) => {
        await reportLogin(page);
        const attention = page.getByTestId('admin-needs-attention');
        await expect(attention.getByRole('link')).toHaveCount(3);
        await page.route(`**${paths[index]}`, async route => {
            const response = await route.fetch();
            expect(response.ok()).toBe(true);
            await route.abort('connectionfailed');
        }, { times: 1 });
        await attention.getByRole('button', { name: '刷新提醒', exact: true }).click();
        const failed = page.getByTestId(`attention-${field}`);
        await expect(failed.getByRole('alert')).toBeVisible();
        await expect(failed.getByRole('link')).toHaveCount(0);
        await expect(attention.getByRole('link')).toHaveCount(2);
        await expect(failed).not.toContainText('正常');
        await attention.getByRole('button', { name: '刷新提醒', exact: true }).click();
        await expect(attention.getByRole('link')).toHaveCount(3);
        await expect(failed.getByRole('alert')).toHaveCount(0);
    });
}

test('前台与保洁首页不读取管理员提醒；服务端拒绝受限读取', async ({ page }) => {
    for (const role of ['合成前台', '合成保洁']) {
        const reads: string[] = [];
        const observe = (request: import('@playwright/test').Request) => {
            const url = new URL(request.url());
            if (request.method() === 'GET' && paths.includes((url.pathname + url.search) as typeof paths[number])) reads.push(url.pathname + url.search);
        };
        page.on('request', observe);
        await reportLogin(page, role);
        await expect(page.getByTestId(role === '合成前台' ? 'today-summary' : 'housekeeping-home')).toBeVisible();
        await expect(page.getByTestId('admin-needs-attention')).toHaveCount(0);
        expect(reads).toEqual([]);
        page.off('request', observe);
        expect((await page.request.get(notificationUrl)).status()).toBe(403);
        expect((await page.request.get(healthUrl)).status()).toBe(403);
        if (role === '合成保洁') expect((await page.request.get(approvalUrl)).status()).toBe(403);
        await logout(page);
    }
});

test('严格运维schema与恢复/规则失败判断（明确的读取渲染夹具）', async ({ page }) => {
    await reportLogin(page);
    const original = await actualAttention(page);
    const observedAt = new Date().toISOString();
    const checkpoint = { lastSucceededAt: observedAt, lastAttemptAt: observedAt, lastState: 'SUCCEEDED', due: false };
    const healthy = operationsHealthSchema.parse({
        ...original,
        operations: { ...original.operations, backup: checkpoint, restore: checkpoint, alerts: [], recoveryRequired: false },
        outbox: [{ state: 'PENDING', count: 1 }],
        stayRules: { ...original.stayRules, unresolvedFailures: 0, latestFailureAt: null },
    });
    await page.route(`**${approvalUrl}`, route => route.fulfill({ json: { approvals: [], nextCursor: null } }));
    await page.route(`**${notificationUrl}`, route => route.fulfill({ json: { notifications: [], nextCursor: null } }));
    let current: unknown = healthy;
    await page.route(`**${healthUrl}`, route => route.fulfill({ json: current }));
    await page.reload();
    await expect(page.getByTestId('today-summary')).toBeVisible();
    await expect(page.getByTestId('admin-needs-attention')).toHaveCount(0);
    for (const variant of [
        { ...healthy, operations: { ...healthy.operations, recoveryRequired: true } },
        { ...healthy, stayRules: { ...healthy.stayRules, unresolvedFailures: 1, latestFailureAt: new Date().toISOString() } },
        { ...healthy, outbox: [{ state: 'FAILED', count: 1 }] },
        { ...healthy, outbox: [{ state: 'UNKNOWN', count: 1 }] },
    ]) {
        current = operationsHealthSchema.parse(variant);
        await page.reload();
        await expect(page.getByTestId('attention-health').getByRole('link')).toBeVisible();
        await expect(page.getByTestId('admin-needs-attention').getByRole('link')).toHaveCount(1);
    }
    current = { ...healthy, stayRules: undefined };
    await page.reload();
    await expect(page.getByTestId('attention-health').getByRole('alert')).toBeVisible();
    await expect(page.getByTestId('attention-health').getByRole('link')).toHaveCount(0);
});

test('旧管理员提醒迟到响应不能恢复到新前台身份', async ({ page }) => {
    await reportLogin(page);
    const attention = page.getByTestId('admin-needs-attention');
    await expect(attention.getByRole('link')).toHaveCount(3);
    let received = false, finished = false;
    let release!: () => void;
    const held = new Promise<void>(resolve => { release = resolve; });
    await page.route(`**${notificationUrl}`, async route => {
        const response = await route.fetch();
        expect(response.ok()).toBe(true);
        received = true;
        await held;
        try { await route.fulfill({ response }); } catch { /* The old document may have aborted its read. */ }
        finished = true;
    }, { times: 1 });
    try {
        await attention.getByRole('button', { name: '刷新提醒', exact: true }).click();
        await expect.poll(() => received).toBe(true);
        await logout(page);
        await expect(page).toHaveURL(/\/login$/);
        await reportLogin(page, '合成前台');
        release();
        await expect.poll(() => finished).toBe(true);
        await expect(page.getByRole('heading', { name: '合成前台，您好', exact: true })).toBeVisible();
        await expect(page.getByTestId('admin-needs-attention')).toHaveCount(0);
        expect((await page.request.get(notificationUrl)).status()).toBe(403);
    } finally {
        release();
        await page.unroute(`**${notificationUrl}`);
    }
});
