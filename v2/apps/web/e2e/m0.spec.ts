import { expectSignedIn, logout } from './helpers/session.js';
import { expect, test, type APIRequestContext, type Browser, type Page } from '@playwright/test';

function webOrigin() { return new URL(test.info().project.use.baseURL ?? 'http://127.0.0.1:5173').origin; }

const staffIds = {
  admin: '00000000-0000-4000-8000-000000000001',
  frontDesk: '00000000-0000-4000-8000-000000000002',
  housekeeping: '00000000-0000-4000-8000-000000000003',
  pending: '00000000-0000-4000-8000-000000000004',
};

async function login(page: Page, name: string) {
  await page.goto('/login');
  await page.getByLabel('合成身份').selectOption({ label: name });
  await page.getByRole('button', { name: '使用合成身份进入' }).click();
  await expectSignedIn(page);
}

async function controller(browser: Browser) {
  const context = await browser.newContext({ baseURL: webOrigin() });
  const response = await context.request.post('/api/dev/login', { headers: { Origin: webOrigin(), 'idempotency-key': crypto.randomUUID() }, data: { staffId: staffIds.admin } });
  expect(response.ok()).toBeTruthy();
  return context;
}

async function setAccess(request: APIRequestContext, staffId: string, roles: string[]) {
  const session: unknown = await (await request.get('/api/session')).json();
  if (typeof session !== 'object' || session === null || !('csrfToken' in session) || typeof session.csrfToken !== 'string') {
    throw new Error('测试控制会话缺少 CSRF token');
  }
  const response = await request.put(`/api/staff/${staffId}/access`, {
    headers: { Origin: webOrigin(), 'x-csrf-token': session.csrfToken, 'idempotency-key': crypto.randomUUID() },
    data: { enabled: true, roles },
  });
  expect(response.ok()).toBeTruthy();
}

test.describe.configure({ mode: 'serial' });

test('IAM-02 IAM-05：360px 合成登录、服务器会话和寺院框架', async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 780 });
  await login(page, '合成管理员');
  await expect(page.getByRole('heading', { name: '合成管理员，您好' })).toBeVisible();
  const roleLine = page.getByTestId('home-greeting').locator('.greeting-line > .muted');
  await expect(roleLine).toBeVisible();
  await expect(roleLine).toHaveText(/^· .+ · 住宿管理员$/);
  await page.getByRole('button', { name: '更多', exact: true }).click();
  await expect(page.getByRole('navigation', { name: '更多导航', exact: true }).getByRole('link', { name: '员工与岗位', exact: true })).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.getByText('合成数据 · 本机开发')).toBeVisible();
  const hasOverflow = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth);
  expect(hasOverflow).toBe(false);
  await test.info().attach('M0-合成数据-360px工作台', { body: await page.screenshot({ fullPage: true }), contentType: 'image/png' });
  await page.reload();
  await expect(page.getByRole('heading', { name: '合成管理员，您好' })).toBeVisible();
});

test('IAM-02：未分配岗位只显示待确认和自己的编号', async ({ page }) => {
  await login(page, '合成待授权');
  await expect(page.getByRole('heading', { name: '岗位待确认' })).toBeVisible();
  await expect(page.getByText(staffIds.pending, { exact: true })).toBeVisible();
  await expect(page.getByRole('link', { name: '员工与岗位', exact: true })).toHaveCount(0);
  await page.goto('/staff');
  await expect(page.getByRole('heading', { name: '当前岗位无权查看此页面' })).toBeVisible();
});

test('IAM-02：保洁不展示员工资料；手工访问管理地址明确拒绝', async ({ page }) => {
  await login(page, '合成保洁');
  await expect(page.getByRole('heading', { name: '合成保洁，您好' })).toBeVisible();
  await expect(page.getByRole('link', { name: '员工与岗位', exact: true })).toHaveCount(0);
  await page.goto('/staff');
  await expect(page.getByRole('heading', { name: '当前岗位无权查看此页面' })).toBeVisible();
  await expect(page.getByText('合成前台', { exact: true })).toHaveCount(0);
});

test('IAM-04 INV-L：管理员撤岗后旧页面下一次请求被拒绝', async ({ page, browser }) => {
  const admin = await controller(browser);
  try {
    await setAccess(admin.request, staffIds.frontDesk, ['ADMIN']);
    await login(page, '合成前台');
    await page.getByRole('navigation', { name: '工作导航', exact: true }).getByRole('button', { name: '更多', exact: true }).click();
    await page.getByRole('navigation', { name: '更多导航', exact: true }).getByRole('link', { name: '员工与岗位', exact: true }).click();
    await expect(page.getByRole('heading', { name: '员工与岗位', exact: true })).toBeVisible();
    await setAccess(admin.request, staffIds.frontDesk, ['FRONT_DESK']);
    const denied = page.waitForResponse((response) => response.url().endsWith('/api/staff') && response.status() === 403);
    await page.getByRole('button', { name: '刷新员工列表' }).click();
    await denied;
    await expect(page.getByRole('alert')).toContainText('FORBIDDEN');
    await expect(page.getByText('合成管理员', { exact: true })).toHaveCount(0);
  } finally {
    await setAccess(admin.request, staffIds.frontDesk, ['FRONT_DESK']);
    await admin.close();
  }
});

test('INV-G INV-H：提交成功但响应丢失显示未知，同键核对后才显示成功', async ({ page, browser }) => {
  const admin = await controller(browser);
  try {
    await login(page, '合成管理员');
    await page.getByRole('navigation', { name: '工作导航', exact: true }).getByRole('button', { name: '更多', exact: true }).click();
    await page.getByRole('navigation', { name: '更多导航', exact: true }).getByRole('link', { name: '员工与岗位', exact: true }).click();
    await page.getByTestId(`staff-${staffIds.pending}`).getByRole('button', { name: '编辑岗位', exact: true }).click();
    const row = page.getByRole('group', { name: '合成待授权的岗位' });
    await row.getByLabel('保洁', { exact: true }).check();
    const keys: (string | undefined)[] = [];
    page.on('request', (request) => {
      if (request.method() === 'PUT' && request.url().endsWith(`/api/staff/${staffIds.pending}/access`)) {
        keys.push(request.headers()['idempotency-key']);
      }
    });
    await page.route(`**/api/staff/${staffIds.pending}/access`, async (route) => {
      await route.fetch();
      await route.abort('connectionfailed');
    }, { times: 1 });
    await row.getByRole('button', { name: '保存岗位' }).click();
    await expect(page.getByRole('alert')).toContainText('结果待核对');
    await test.info().attach('M0-合成数据-未知结果', { body: await page.screenshot({ fullPage: true }), contentType: 'image/png' });
    await expect(page.getByText('岗位已保存。', { exact: true })).toHaveCount(0);
    await page.reload();
    await expect(page.getByRole('alert')).toContainText('结果待核对');
    await page.getByRole('button', { name: '用原请求核对' }).click();
    await expect(page.getByRole('status').filter({ hasText: /^岗位已保存。$/ })).toHaveText('岗位已保存。');
    expect(keys).toHaveLength(2);
    expect(keys[0]).toBeTruthy();
    expect(keys[1]).toBe(keys[0]);
    await page.reload();
    await page.getByTestId(`staff-${staffIds.pending}`).getByRole('button', { name: '编辑岗位', exact: true }).click();
    await expect(page.getByRole('group', { name: '合成待授权的岗位' }).getByLabel('保洁', { exact: true })).toBeChecked();
  } finally {
    await setAccess(admin.request, staffIds.pending, []);
    await admin.close();
  }
});

test('IAM-04：退出销毁服务器会话，浏览器返回受保护页面要求登录', async ({ page }) => {
  await login(page, '合成前台');
  await logout(page);
  await expect(page.getByRole('heading', { name: '欢迎来到香海禅寺' })).toBeVisible();
  const response = await page.request.get('/api/session');
  expect(response.status()).toBe(401);
  await page.goto('/staff');
  await expect(page.getByRole('heading', { name: '欢迎来到香海禅寺' })).toBeVisible();
});
