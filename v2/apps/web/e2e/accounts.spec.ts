import { shot, testWithShots } from './helpers/shots.js';
import { expect, test, type Page } from '@playwright/test';
import { createApiError } from '@hms/contracts';
import { reportLogin, reportWrite } from './helpers/reports.js';
import { accountMenu, expectSignedIn, logout } from './helpers/session.js';
async function myAccount(page: Page) {
  await accountMenu(page).click();
  await page.getByRole('link', { name: '我的账号', exact: true }).click();
  await expect(page).toHaveURL(/\/my$/u);
}
const initial='Synthetic-new-employee-021',changed='Synthetic-employee-changed-021';
const formalAccounts = process.env['V2_TEST_FORMAL_ACCOUNTS'] === 'true';
async function login(page:Page,username:string,password:string){
  await page.goto('/login');await page.getByLabel('账号',{exact:true}).fill(username);await page.getByLabel('密码',{exact:true}).fill(password);await page.getByRole('button',{name:'登录客房系统',exact:true}).click();
  await expect(page.locator('.account-menu-trigger')).toBeVisible();
}
async function loginViaApi(page: Page, username: string, password: string) {
  const response = await page.request.post('/api/auth/password/login', {
    data: { username, password },
    headers: { origin: 'http://127.0.0.1:5173', 'idempotency-key': crypto.randomUUID() },
  });
  expect(response.status(), 'Formal password login').toBe(201);
}

function loginAdminViaApi(page: Page) {
  return loginViaApi(page, 'synthetic-formal-admin', 'Synthetic-browser-formal-021');
}

function newWorker() {
  const suffix = crypto.randomUUID().slice(0, 8);
  return { username: 'synthetic-worker-' + suffix, name: '合成新同事' + suffix, nickname: '合成扁担' + suffix };
}

async function createWorker(page: Page) {
  const worker = newWorker();
  await loginAdminViaApi(page);
  await reportWrite(page, '/accounts', {
    username: worker.username, password: initial, name: worker.name, roles: ['FRONT_DESK'],
  }, 'POST');
  return worker;
}

async function completeNickname(page: Page, worker: ReturnType<typeof newWorker>) {
  await loginViaApi(page, worker.username, initial);
  await reportWrite(page, '/account/name', { name: worker.nickname }, 'PUT');
}

async function signInWithChangedPassword(page: Page, worker: ReturnType<typeof newWorker>) {
  await completeNickname(page, worker);
  await reportWrite(page, '/account/password', { currentPassword: initial, newPassword: changed }, 'PUT');
  await loginViaApi(page, worker.username, changed);
}

async function expectPasswordsAbsentFromStorage(page: Page) {
  const storage = await page.evaluate(() => JSON.stringify({ local: { ...localStorage }, session: { ...sessionStorage } }));
  expect(storage).not.toContain(initial);
  expect(storage).not.toContain(changed);
}

test.describe('formal accounts', () => {
  test.skip(!formalAccounts, 'Requires the formal-account fixture.');
  test.describe.configure({ timeout: 60_000 });

  test('IAM-02 create in browser and complete first sign-in', async ({ page, browser }) => {
    const data = newWorker();
    const errors: string[] = [];
    page.on('pageerror', error => errors.push(error.name));
    await page.route('**/api/auth/dingtalk/**', route => route.abort());
    await loginAdminViaApi(page);
    await page.goto('/');
    await page.getByRole('navigation', { name: '工作导航', exact: true }).getByRole('button', { name: '更多', exact: true }).click();
    await page.getByRole('navigation', { name: '更多导航', exact: true }).getByRole('link', { name: '账号管理', exact: true }).click();
    await expect(page.getByRole('heading', { name: '账号管理', exact: true })).toBeVisible();
    const form = page.locator('form').filter({ has: page.getByRole('heading', { name: '开通账号', exact: true }) });
    await form.getByLabel('账号名（3–40个字母、数字或 . _ -）').fill(data.username);
    await form.getByLabel('员工称呼', { exact: true }).fill(data.name);
    await form.getByLabel('初始密码（12–128个字符）').fill(initial);
    await form.getByText('前台', { exact: true }).click();
    await expect(form.getByRole('checkbox', { name: '前台', exact: true })).toBeChecked();
    await form.getByRole('button', { name: '开通账号', exact: true }).click();
    await expect(page.getByRole('article').filter({ hasText: data.username })).toBeVisible();

    const context = await browser.newContext();
    try {
      const worker = await context.newPage();
      await login(worker, data.username, initial);
      const welcome = worker.getByRole('dialog', { name: '欢迎师兄' });
      await expect(welcome).toBeVisible();
      await welcome.getByRole('button', { name: '退出登录', exact: true }).click();
      await expect(worker.getByRole('heading', { name: '欢迎来到香海禅寺' })).toBeVisible();
      expect((await worker.request.get('/api/session')).status()).toBe(401);
      await login(worker, data.username, initial);
      await expect(welcome).toBeVisible();
      await welcome.getByLabel('称呼', { exact: true }).fill('合成账号管理员');
      await welcome.getByRole('button', { name: '保存称呼', exact: true }).click();
      await expect(welcome.getByRole('alert').filter({ hasText: 'name already exist' })).toBeVisible();
      await welcome.getByLabel('称呼', { exact: true }).fill(data.nickname);
      await welcome.getByRole('button', { name: '保存称呼', exact: true }).click();
      await expect(worker.getByRole('heading', { name: '修改密码', exact: true })).toBeVisible();
      await expectPasswordsAbsentFromStorage(worker);
      expect(errors).toEqual([]);
    } finally { await context.close(); }
  });

  test('IAM-02 change the initial password and return to the requested page', async ({ page }) => {
    const worker = await createWorker(page);
    await completeNickname(page, worker);
    await page.goto('/history?from=t37#main-content');
    await expect(page).toHaveURL(/\/my(?:\?|$)/u);
    await page.getByLabel('当前密码', { exact: true }).fill(initial);
    await page.getByLabel('新密码（12–128个字符）').fill(changed);
    await page.getByRole('button', { name: '修改密码', exact: true }).click();
    await expect(page).toHaveURL(/\/history\?from=t37#main-content$/u);
    await expectPasswordsAbsentFromStorage(page);
  });

  test('IAM-04 logout on one device leaves the other signed in until logout-all', async ({ page, browser }) => {
    const worker = await createWorker(page);
    await signInWithChangedPassword(page, worker);
    await page.goto('/');
    await myAccount(page);

    const context = await browser.newContext();
    try {
      const otherDevice = await context.newPage();
      await loginViaApi(otherDevice, worker.username, changed);
      await otherDevice.goto('/');
      await expectSignedIn(otherDevice);
      await myAccount(otherDevice);
      await logout(otherDevice);
      await expect(otherDevice.getByRole('heading', { name: '欢迎来到香海禅寺' })).toBeVisible();
      expect((await page.request.get('/api/session')).status()).toBe(200);
      await loginViaApi(otherDevice, worker.username, changed);
      expect((await otherDevice.request.get('/api/session')).status()).toBe(200);
      await page.getByRole('button', { name: '退出全部设备', exact: true }).click();
      await expect(page.getByRole('heading', { name: '欢迎来到香海禅寺' })).toBeVisible();
      expect((await otherDevice.request.get('/api/session')).status()).toBe(401);
    } finally { await context.close(); }
  });

  test('IAM-04 disable an employee and reject their active session', async ({ page, browser }) => {
    const data = await createWorker(page);
    const errors: string[] = [];
    page.on('pageerror', error => errors.push(error.name));
    await page.goto('/accounts');
    const worker = page.getByRole('article').filter({ hasText: data.username });
    await expect(worker.getByRole('heading', { name: data.name, exact: true })).toBeVisible();

    const context = await browser.newContext();
    try {
      const employee = await context.newPage();
      await signInWithChangedPassword(employee, data);
      await page.getByRole('button', { name: '刷新', exact: true }).click();
      await expect(worker.getByRole('heading', { name: data.nickname + '师兄', exact: true })).toBeVisible();
      await worker.getByText('账号启用', { exact: true }).click();
      const enabled = worker.getByRole('switch', { name: '账号启用' });
      await expect(enabled).not.toBeChecked();
      const disabling = page.waitForResponse(response =>
        /\/api\/staff\/[^/]+\/access$/u.test(new URL(response.url()).pathname) && response.request().method() === 'PUT',
      );
      await worker.getByRole('button', { name: '保存岗位与状态', exact: true }).click();
      expect((await disabling).status()).toBe(200);
      await expect(worker.getByText(data.username + ' · 停用', { exact: true })).toBeVisible();
      await expect(enabled).not.toBeChecked();
      expect((await employee.request.get('/api/session')).status()).toBe(403);
      expect(errors).toEqual([]);
    } finally { await context.close(); }
  });
});

testWithShots('IAM-02 LED-03 初始密码登录的管理员保存称呼后改密并回到台账', async ({ page, browser }) => {
  test.skip(!formalAccounts, 'Requires the formal-account fixture.');
  await login(page, 'synthetic-formal-admin', 'Synthetic-browser-formal-021');
  const suffix = crypto.randomUUID().slice(0, 8);
  const username = `synthetic-t37-${suffix}`;
  await reportWrite(page, '/accounts', { username, password: initial, name: `合成初始${suffix}`, roles: ['ADMIN'] }, 'POST');
  const context = await browser.newContext();
  try {
    const worker = await context.newPage();
    const batches = /\/api\/card-batches(?:\?|$)/u;
    const earlyReads: string[] = [];
    worker.on('request', request => { if (batches.test(request.url())) earlyReads.push(request.url()); });
    await login(worker, username, initial);
    await expect(worker.getByRole('dialog', { name: '欢迎师兄' })).toBeVisible();
    await worker.getByLabel('称呼', { exact: true }).fill(`合成称呼${suffix}`);
    await worker.getByRole('button', { name: '保存称呼', exact: true }).click();
    await expect(worker).toHaveURL(/\/my(?:\?|$)/u);
    await expect(worker.getByRole('alert').filter({ hasText: '请先修改初始密码' })).toBeVisible();
    const submit = worker.getByRole('button', { name: '修改密码', exact: true });
    await expect(worker.getByRole('heading', { name: '修改密码', exact: true })).toBeInViewport({ ratio: 1 });
    await expect(submit).toBeInViewport({ ratio: 1 });
    await shot(worker, 't37-initial-password.png');

    await worker.goto('/');
    await expect(worker).toHaveURL(/\/my(?:\?|$)/u);
    expect(earlyReads).toEqual([]);
    await worker.getByLabel('当前密码', { exact: true }).fill(initial);
    await worker.getByLabel('新密码（12–128个字符）').fill(initial);
    const rejected = worker.waitForResponse(response => new URL(response.url()).pathname === '/api/account/password' && response.request().method() === 'PUT');
    await submit.click();
    expect((await rejected).status()).toBe(400);
    await expect(worker.getByRole('alert').filter({ hasText: '新密码不能和当前密码相同' })).toBeVisible();
    await expect(worker.getByRole('alert').filter({ hasText: '请先修改初始密码' })).toBeVisible();
    await worker.getByLabel('当前密码', { exact: true }).fill(initial);
    await worker.getByLabel('新密码（12–128个字符）').fill(changed);
    const loaded = worker.waitForResponse(response => batches.test(response.url()) && response.ok());
    await submit.click();
    await expect(worker).toHaveURL(/\/$/u);
    await loaded;
    const ledger = worker.getByTestId('card-ledger');
    await expect(ledger.getByRole('heading', { name: '房卡汇总', exact: true })).toBeVisible();
    await expect(ledger.getByRole('button', { name: '登记房卡', exact: true })).toBeEnabled();
    await expect(ledger.getByRole('alert')).toHaveCount(0);
    await shot(worker, 't37-card-ledger.png');
  } finally { await context.close(); }
});

test('IAM-02 LED-03 台账收到改密错误时从页面顶部提示并带到我的账号', async ({ page }) => {
  test.skip(formalAccounts, 'Requires the default fixture.');
  await reportLogin(page);
  const ledger = page.getByTestId('card-ledger');
  await expect(ledger.getByRole('button', { name: '登记房卡', exact: true })).toBeEnabled();
  await page.route(/\/api\/card-batches(?:\?|$)/u, route => route.fulfill({
    status: 403, json: createApiError('ACCOUNT_PASSWORD_REQUIRED', 'synthetic-t37-password-required'),
  }), { times: 1 });
  await ledger.getByRole('button', { name: '刷新台账', exact: true }).click();
  await expect(page).toHaveURL(/\/my(?:\?|$)/u);
  await expect(page.locator('#account-outcome').getByRole('alert')).toHaveText('请先修改初始密码');
  await expect(page.getByText('ACCOUNT_PASSWORD_REQUIRED', { exact: false })).toHaveCount(0);
});
