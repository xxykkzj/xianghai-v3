import { expect, test, type Page } from '@playwright/test';
import { createApiError } from '@hms/contracts';
import { reportLogin, reportWrite } from './helpers/reports.js';
import { accountMenu, expectSignedIn, logout } from './helpers/session.js';
async function myAccount(page:Page) { await accountMenu(page).click(); await page.getByRole('link',{name:'我的账号',exact:true}).click(); }
const initial='Synthetic-new-employee-021',changed='Synthetic-employee-changed-021';
const formalAccounts = process.env['V2_TEST_FORMAL_ACCOUNTS'] === 'true';
async function login(page:Page,username:string,password:string){
  await page.goto('/login');await page.getByLabel('账号',{exact:true}).fill(username);await page.getByLabel('密码',{exact:true}).fill(password);await page.getByRole('button',{name:'登录客房系统',exact:true}).click();
  await expect(page.locator('.account-menu-trigger')).toBeVisible();
}
test('formal accounts: create in browser, nickname, password, independent devices and disable',async({page,browser})=>{
  test.skip(!formalAccounts, 'Requires the formal-account fixture.');
  test.setTimeout(90_000);
  const errors:string[]=[];page.on('pageerror',error=>errors.push(error.name));
  await page.route('**/api/auth/dingtalk/**',route=>route.abort());
  await login(page,'synthetic-formal-admin','Synthetic-browser-formal-021');
  await page.getByRole('navigation',{name:'工作导航',exact:true}).getByRole('button',{name:'更多',exact:true}).click();
  await page.getByRole('navigation',{name:'更多导航',exact:true}).getByRole('link',{name:'账号管理',exact:true}).click();
  await expect(page.getByRole('heading',{name:'账号管理',exact:true})).toBeVisible();
  await page.getByLabel('账号名（3–40个字母、数字或 . _ -）').fill('synthetic-new-worker');
  await page.getByLabel('员工称呼',{exact:true}).fill('合成新同事');
  await page.getByLabel('初始密码（12–128个字符）').fill(initial);
  await page.getByText('前台',{exact:true}).first().click();
  await expect(page.getByRole('checkbox',{name:'前台',exact:true}).first()).toBeChecked();
  await page.getByRole('button',{name:'开通账号',exact:true}).click();
  await expect(page.getByRole('article').filter({hasText:'synthetic-new-worker'})).toBeVisible();
  const context=await browser.newContext(),second=await context.newPage();
  try{
    await login(second,'synthetic-new-worker',initial);
    const welcome = second.getByRole('dialog',{name:'欢迎师兄'});
    await expect(welcome).toBeVisible();
    await welcome.getByRole('button',{name:'退出登录',exact:true}).click();
    await expect(second.getByRole('heading',{name:'欢迎来到香海禅寺'})).toBeVisible();
    expect((await second.request.get('/api/session')).status()).toBe(401);
    await login(second,'synthetic-new-worker',initial);
    await expect(welcome).toBeVisible();
    await second.getByLabel('称呼',{exact:true}).fill('合成账号管理员');
    await second.getByRole('button',{name:'保存称呼',exact:true}).click();
    await expect(second.getByRole('alert').filter({hasText:'name already exist'})).toBeVisible();
    await second.getByLabel('称呼',{exact:true}).fill('合成扁担');
    await second.getByRole('button',{name:'保存称呼',exact:true}).click();
    await expect(second.getByRole('heading',{name:'修改密码',exact:true})).toBeVisible();
    await second.goto('/history?from=t37#main-content');
    await expect(second).toHaveURL(/\/my(?:\?|$)/u);
    await second.getByLabel('当前密码',{exact:true}).fill(initial);await second.getByLabel('新密码（12–128个字符）').fill(changed);
    await second.getByRole('button',{name:'修改密码',exact:true}).click();
    await expect(second).toHaveURL(/\/history\?from=t37#main-content$/u);
    await myAccount(second);
    const thirdContext=await browser.newContext(),third=await thirdContext.newPage();
    try{
      await login(third,'synthetic-new-worker',changed);await expectSignedIn(third); await myAccount(third);
      await logout(third);
      await expect(third.getByRole('heading',{name:'欢迎来到香海禅寺'})).toBeVisible();
      expect((await second.request.get('/api/session')).status()).toBe(200);
      await login(third,'synthetic-new-worker',changed);
      await second.getByRole('button',{name:'退出全部设备',exact:true}).click();
      await expect(second.getByRole('heading',{name:'欢迎来到香海禅寺'})).toBeVisible();
      expect((await third.request.get('/api/session')).status()).toBe(401);
    }finally{await thirdContext.close();}
    await login(second,'synthetic-new-worker',changed);
    await page.getByRole('button',{name:'刷新',exact:true}).click();
    const worker=page.getByRole('article').filter({hasText:'synthetic-new-worker'});
    await expect(worker.getByRole('heading',{name:'合成扁担师兄',exact:true})).toBeVisible();
    await worker.getByText('账号启用',{exact:true}).click();
    await expect(worker.getByRole('switch',{name:'账号启用'})).not.toBeChecked();
    const disabling=page.waitForResponse(response=>/\/api\/staff\/[^/]+\/access$/u.test(new URL(response.url()).pathname)&&response.request().method()==='PUT');
    await worker.getByRole('button',{name:'保存岗位与状态',exact:true}).click();
    expect((await disabling).status()).toBe(200);
    await expect(worker.getByText('synthetic-new-worker · 停用',{exact:true})).toBeVisible();
    await expect(worker.getByRole('switch',{name:'账号启用'})).not.toBeChecked();
    expect((await second.request.get('/api/session')).status()).toBe(403);
    const storage=await second.evaluate(()=>JSON.stringify({local:{...localStorage},session:{...sessionStorage}}));
    expect(storage).not.toContain(initial);expect(storage).not.toContain(changed);expect(errors).toEqual([]);
  }finally{await context.close();}
});

test('T37 初始密码登录的管理员保存称呼后改密并回到台账', async ({ page, browser }) => {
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
    await worker.screenshot({ path: test.info().outputPath('shots', 't37-initial-password.png') });

    await worker.goto('/');
    await expect(worker).toHaveURL(/\/my(?:\?|$)/u);
    expect(earlyReads).toEqual([]);
    await worker.getByLabel('当前密码', { exact: true }).fill(initial);
    await worker.getByLabel('新密码（12–128个字符）').fill(initial);
    const rejected = worker.waitForResponse(response => new URL(response.url()).pathname === '/api/account/password' && response.request().method() === 'PUT');
    await submit.click();
    expect((await rejected).status()).toBe(400);
    await expect(worker.getByRole('alert').filter({ hasText: '新密码不能和初始密码相同' })).toBeVisible();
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
    await worker.screenshot({ path: test.info().outputPath('shots', 't37-card-ledger.png') });
  } finally { await context.close(); }
});

test('T37 台账收到改密错误时从页面顶部提示并带到我的账号', async ({ page }) => {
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
