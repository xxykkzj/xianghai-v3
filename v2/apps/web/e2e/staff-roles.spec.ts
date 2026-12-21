import { ApiErrorSchema, IdSchema, SessionResponseSchema, StaffAccessResponseSchema, StaffListResponseSchema, staffRoleMutationSchema, type StaffRoleMutation } from '@hms/contracts';
import { expectSignedIn } from './helpers/session.js';
import { expect, test, type APIRequestContext, type Browser, type Page } from '@playwright/test';

function webOrigin() { return new URL(test.info().project.use.baseURL ?? 'http://127.0.0.1:5173').origin; }

const staffIds = {
  admin: '00000000-0000-4000-8000-000000000001',
  frontDesk: '00000000-0000-4000-8000-000000000002',
  housekeeping: '00000000-0000-4000-8000-000000000003',
  pending: '00000000-0000-4000-8000-000000000004',
};

async function login(page: Page, name = '合成管理员') {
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
  await page.reload();
  await expect(page.getByRole('heading', { name: '合成管理员，您好' })).toBeVisible();
});

test('IAM-02：未分配岗位只显示待确认和自己的编号', async ({ page }) => {
  const reads: string[] = [];
  page.on('request', request => { if (new URL(request.url()).pathname === '/api/card-batches') reads.push(request.url()); });
  await login(page, '合成待授权');
  await expect(page.getByTestId('card-ledger')).toHaveCount(0);
  expect(reads).toEqual([]);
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

const pending = staffIds.pending;
const accessPath = `/api/staff/${pending}/access`;

async function serverStaff(page: Page) {
  const response = await page.request.get('/api/staff');
  expect(response.ok()).toBe(true);
  const item = StaffListResponseSchema.parse(await response.json()).staff.find(item => item.id === pending);
  if (!item) throw new Error('合成员工未找到');
  return item;
}
async function setPendingAccess(page: Page, body: StaffRoleMutation, key: string = crypto.randomUUID()) {
  const response = await page.request.get('/api/session');
  expect(response.ok()).toBe(true);
  const session = SessionResponseSchema.parse(await response.json());
  const result = await page.request.put(accessPath, {
    headers: { Origin: webOrigin(), 'x-csrf-token': session.csrfToken, 'idempotency-key': key },
    data: body,
  });
  expect(result.status()).toBe(200);
  return StaffAccessResponseSchema.parse(await result.json()).staff;
}
const staffRow = (page: Page) => page.getByTestId(`staff-${pending}`);
const roleGroup = (page: Page) => page.getByRole('group', { name: '合成待授权的岗位' });
async function editDraft(page: Page) {
  await staffRow(page).getByRole('button', { name: '编辑岗位', exact: true }).click();
  await roleGroup(page).getByLabel('保洁', { exact: true }).check();
  await roleGroup(page).getByLabel('账号启用', { exact: true }).uncheck();
}
async function expectSavedBaseline(page: Page) {
  await expect(staffRow(page)).toContainText('岗位待确认');
  await expect(staffRow(page)).toContainText('启用');
  await expect(staffRow(page)).not.toContainText('保洁');
  await expect(staffRow(page)).not.toContainText('停用');
}

test('IAM-02 unsaved drawer edits must not appear in the staff table as saved values', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await login(page);
  const before = await serverStaff(page);
  expect(before).toMatchObject({ roles: [], enabled: true });
  const writes: string[] = [];
  page.on('request', request => { if (request.method() === 'PUT' && new URL(request.url()).pathname === accessPath) writes.push(request.url()); });
  await page.goto('/staff');
  const row = page.getByTestId(`staff-${pending}`);
  await expect(row).toContainText('岗位待确认');
  await expect(row).toContainText('启用');
  await row.getByRole('button', { name: '编辑岗位', exact: true }).click();
  const group = page.getByRole('group', { name: '合成待授权的岗位' });
  await group.getByLabel('保洁', { exact: true }).check();
  await group.getByLabel('账号启用', { exact: true }).uncheck();
  await expectSavedBaseline(page);
  await page.keyboard.press('Escape');
  await expect(group).toBeHidden();
  await expect(row).toContainText('岗位待确认');
  await expect(row).not.toContainText('保洁');
  await expect(row).not.toContainText('停用');
  expect(writes).toEqual([]);
  expect(await serverStaff(page)).toEqual(before);
  await row.getByRole('button', { name: '编辑岗位', exact: true }).click();
  await expect(group.getByLabel('保洁', { exact: true })).not.toBeChecked();
  await expect(group.getByLabel('账号启用', { exact: true })).toBeChecked();
  expect(writes).toEqual([]);
});

test('IAM-02 a real rejected save leaves the table and server unchanged; closing discards the draft', async ({ page }) => {
  await login(page);
  const before = await serverStaff(page);
  expect(before).toMatchObject({ roles: [], enabled: true });
  await page.goto('/staff');
  await editDraft(page);
  const writes: { key: string; body: StaffRoleMutation }[] = [];
  await page.route(`**${accessPath}`, async route => {
    const request = route.request();
    const key = IdSchema.parse(request.headers()['idempotency-key']);
    writes.push({ key, body: staffRoleMutationSchema.parse(request.postDataJSON()) });
    expect(await setPendingAccess(page, { roles: [...before.roles], enabled: before.enabled }, key)).toEqual(before);
    await route.continue();
  }, { times: 1 });
  try {
    const refused = page.waitForResponse(response => new URL(response.url()).pathname === accessPath && response.request().method() === 'PUT');
    await roleGroup(page).getByRole('button', { name: '保存岗位', exact: true }).click();
    const response = await refused;
    expect(response.status()).toBe(409);
    expect(ApiErrorSchema.parse(await response.json()).code).toBe('IDEMPOTENCY_CONFLICT');
    expect(writes).toHaveLength(1);
    expect(writes[0]?.body).toEqual({ roles: ['HOUSEKEEPING'], enabled: false });
    await expect(page.getByRole('alert')).toContainText('IDEMPOTENCY_CONFLICT');
    await expectSavedBaseline(page);
    expect(await serverStaff(page)).toEqual(before);
    await expect(page.getByText('岗位已保存。', { exact: true })).toHaveCount(0);
    await expect(page.getByRole('button', { name: '用原请求核对', exact: true })).toHaveCount(0);
    await page.keyboard.press('Escape');
    await expect(roleGroup(page)).toBeHidden();
    await staffRow(page).getByRole('button', { name: '编辑岗位', exact: true }).click();
    await expect(roleGroup(page).getByLabel('保洁', { exact: true })).not.toBeChecked();
    await expect(roleGroup(page).getByLabel('账号启用', { exact: true })).toBeChecked();
    expect(writes).toHaveLength(1);
  } finally { await setPendingAccess(page, { roles: [...before.roles], enabled: before.enabled }); }
});

test('IAM-02 only the accepted server response updates the row after a draft is closed', async ({ page }) => {
  await login(page);
  const before = await serverStaff(page);
  expect(before).toMatchObject({ roles: [], enabled: true });
  await page.goto('/staff');
  await editDraft(page);
  let release = () => {}, entered = () => {}, finished = () => {};
  const gate = new Promise<void>(resolve => { release = resolve; });
  const accepted = new Promise<void>(resolve => { entered = resolve; });
  const settled = new Promise<void>(resolve => { finished = resolve; });
  const writes: { key: string; body: StaffRoleMutation }[] = [];
  await page.route(`**${accessPath}`, async route => {
    try {
      const request = route.request();
      writes.push({ key: IdSchema.parse(request.headers()['idempotency-key']), body: staffRoleMutationSchema.parse(request.postDataJSON()) });
      const response = await route.fetch();
      expect(response.status()).toBe(200);
      expect(StaffAccessResponseSchema.parse(await response.json()).staff).toMatchObject({ id: pending, roles: ['HOUSEKEEPING'], enabled: false });
      entered();
      await gate;
      await route.fulfill({ response });
    } finally { finished(); }
  }, { times: 1 });
  try {
    await roleGroup(page).getByRole('button', { name: '保存岗位', exact: true }).click();
    await Promise.race([accepted, settled.then(() => { throw new Error('Response gate ended before the accepted response'); })]);
    await expectSavedBaseline(page);
    await page.keyboard.press('Escape');
    await expect(roleGroup(page)).toBeHidden();
    const refreshed = page.waitForResponse(response => new URL(response.url()).pathname === '/api/session' && response.request().method() === 'GET');
    release(); await settled;
    const refreshResponse = await refreshed;
    expect(refreshResponse.status()).toBe(200);
    const refreshedSession = SessionResponseSchema.parse(await refreshResponse.json());
    expect(refreshedSession.staff.id).toBe('00000000-0000-4000-8000-000000000001');
    expect(refreshedSession.capabilities).toContain('staff.manage');
    expect(refreshedSession.capabilities).toContain('staff.read');
    await expect(page.getByText('岗位已保存。', { exact: true })).toBeVisible();
    await expect(staffRow(page)).toContainText('保洁');
    await expect(staffRow(page)).toContainText('停用');
    expect(await serverStaff(page)).toMatchObject({ roles: ['HOUSEKEEPING'], enabled: false });
    expect(writes).toHaveLength(1);
    expect(writes[0]?.body).toEqual({ roles: ['HOUSEKEEPING'], enabled: false });
    await expect(page.locator('.detail-drawer')).toBeHidden();
    await expect(page).toHaveURL(/\/staff$/u);
    const reopen = staffRow(page).getByRole('button', { name: '编辑岗位', exact: true });
    await expect(reopen).toBeEnabled();
    await reopen.focus();
    await expect(reopen).toBeFocused();
    await reopen.press('Enter');
    await expect(roleGroup(page).getByLabel('保洁', { exact: true })).toBeChecked();
    await expect(roleGroup(page).getByLabel('账号启用', { exact: true })).not.toBeChecked();
  } finally {
    release(); await settled;
    const restored = await setPendingAccess(page, { roles: [...before.roles], enabled: before.enabled });
    expect(restored.roles).toEqual(before.roles);
    expect(restored.enabled).toBe(before.enabled);
  }
});

test('IAM-02 INV-G 岗位保存丢响应，关抽屉并刷新后按原请求核对', async ({ page }) => {
  await login(page);
  const before = await serverStaff(page);
  expect(before).toMatchObject({ roles: [], enabled: true });
  const response = await page.request.get('/api/session');
  expect(response.ok()).toBe(true);
  const session = SessionResponseSchema.parse(await response.json());
  const storageKey = `hms:staff-access:${session.staff.id}`;
  await page.getByRole('navigation', { name: '工作导航', exact: true }).getByRole('button', { name: '更多', exact: true }).click();
  await page.getByRole('navigation', { name: '更多导航', exact: true }).getByRole('link', { name: '员工与岗位', exact: true }).click();
  await editDraft(page);
  const writes: { key: string; body: StaffRoleMutation }[] = [];
  page.on('request', request => {
    if (request.method() === 'PUT' && new URL(request.url()).pathname === accessPath) {
      writes.push({ key: IdSchema.parse(request.headers()['idempotency-key']), body: staffRoleMutationSchema.parse(request.postDataJSON()) });
    }
  });
  await page.route(`**${accessPath}`, async route => {
    const response = await route.fetch();
    expect(response.status()).toBe(200);
    expect(StaffAccessResponseSchema.parse(await response.json()).staff).toMatchObject({ roles: ['HOUSEKEEPING'], enabled: false });
    await route.abort('connectionfailed');
  }, { times: 1 });
  try {
    await roleGroup(page).getByRole('button', { name: '保存岗位', exact: true }).click();
    await expect(page.getByRole('alert')).toContainText('结果待核对');
    await expectSavedBaseline(page);
    await expect(page.getByText('岗位已保存。', { exact: true })).toHaveCount(0);
    expect(writes).toHaveLength(1);
    expect(await serverStaff(page)).toMatchObject({ roles: ['HOUSEKEEPING'], enabled: false });
    await page.keyboard.press('Escape');
    await expect(roleGroup(page)).toBeHidden();
    await expect(page.getByRole('button', { name: '用原请求核对', exact: true })).toBeEnabled();
    const remembered = await page.evaluate(storageKey => sessionStorage.getItem(storageKey), storageKey);
    expect(JSON.parse(remembered ?? 'null')).toEqual({ staffId: pending, roles: ['HOUSEKEEPING'], enabled: false, key: writes[0]?.key });
    await page.reload();
    await expect(page.getByRole('alert')).toContainText('结果待核对');
    await page.getByRole('button', { name: '用原请求核对', exact: true }).click();
    await expect(page.getByRole('status').filter({ hasText: /^岗位已保存。$/ })).toHaveText('岗位已保存。');
    expect(writes).toHaveLength(2);
    expect(writes[1]).toEqual(writes[0]);
    await expect(staffRow(page)).toContainText('保洁');
    await expect(staffRow(page)).toContainText('停用');
    expect(await page.evaluate(storageKey => sessionStorage.getItem(storageKey), storageKey)).toBeNull();
    await expect(roleGroup(page)).toBeHidden();
    await page.reload();
    await staffRow(page).getByRole('button', { name: '编辑岗位', exact: true }).click();
    await expect(roleGroup(page).getByLabel('保洁', { exact: true })).toBeChecked();
    await expect(roleGroup(page).getByLabel('账号启用', { exact: true })).not.toBeChecked();
  } finally { await setPendingAccess(page, { roles: [...before.roles], enabled: before.enabled }); }
});
