import { expect, test, type Page } from '@playwright/test';
import { accountMenu, expectSignedIn, logout } from './helpers/session.js';
async function myAccount(page:Page) { await accountMenu(page).click(); await page.getByRole('link',{name:'我的账号',exact:true}).click(); }
const initial='Synthetic-new-employee-021',changed='Synthetic-employee-changed-021';
test.skip(process.env['V2_TEST_FORMAL_ACCOUNTS']!=='true','Dedicated formal-account fixture; legacy fixture stays unchanged.');
async function login(page:Page,username:string,password:string){
  await page.goto('/login');await page.getByLabel('账号',{exact:true}).fill(username);await page.getByLabel('密码',{exact:true}).fill(password);await page.getByRole('button',{name:'登录客房系统',exact:true}).click();
  await expect(page.locator('.account-menu-trigger')).toBeVisible();
}
test('formal accounts: create in browser, nickname, password, independent devices and disable',async({page,browser})=>{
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
    await expect(second.getByRole('dialog',{name:'欢迎师兄'})).toBeVisible();
    await second.getByLabel('称呼',{exact:true}).fill('合成账号管理员');
    await second.getByRole('button',{name:'保存称呼',exact:true}).click();
    await expect(second.getByRole('alert').filter({hasText:'name already exist'})).toBeVisible();
    await second.getByLabel('称呼',{exact:true}).fill('合成扁担');
    await second.getByRole('button',{name:'保存称呼',exact:true}).click();
    await expect(second.getByRole('heading',{name:'我的',exact:true})).toBeVisible();
    await second.getByLabel('当前密码',{exact:true}).fill(initial);await second.getByLabel('新密码（12–128个字符）').fill(changed);
    await second.getByRole('button',{name:'修改密码并退出',exact:true}).click();
    await expect(second.getByRole('heading',{name:'欢迎来到香海禅寺'})).toBeVisible();
    await login(second,'synthetic-new-worker',changed);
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
