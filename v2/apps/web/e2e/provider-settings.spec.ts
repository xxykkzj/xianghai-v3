import {test,expect} from '@playwright/test';
import {ApprovalMappingResponseSchema,ApprovalMappingsResponseSchema} from '@hms/contracts';
import {reportLogin,reportWrite} from './helpers/reports.js';
test('APR-08 审批设置显示连接失败原因，刷新后显示最近事件的北京时间', async ({ page }) => {
 await reportLogin(page);
 let connected = false;
 await page.route('**/api/approval-stream-status', route => route.fulfill({ json: {
  state: connected ? 'CONNECTED' : 'FAILED', reason: connected ? null : '钉钉响应超时，请检查网络',
  lastEventAt: '2026-12-20T01:15:30.000Z',
 } }));
 await page.goto('/approval-settings');
 const panel = page.getByRole('region', { name: '钉钉审批连接' });
 await expect(panel).toContainText('连接失败，钉钉响应超时，请检查网络');
 await expect(panel.getByRole('status')).toHaveCount(0);
 connected = true;
 await panel.getByRole('button', { name: '刷新连接状态' }).click();
 await expect(panel).toContainText('已连接');
 await expect(panel).toContainText('09:15:30');
 await expect(panel).not.toContainText('连接失败');
});
test('APR-06 管理员显式选择被代提人姓名字段，编号与名称切换保存后仍准确；手机不横向溢出',async({page})=>{
 await page.setViewportSize({width:360,height:780});await reportLogin(page);
 const id=crypto.randomUUID(),templateId='synthetic-selector-'+id;
 const legacy=ApprovalMappingResponseSchema.parse(await reportWrite(page,'/approval-mappings/'+id,{expectedVersion:0,mapping:{templateId,enabled:false,fields:{dateRange:{key:'period'},table:{key:'people'}},columns:{name:{key:'name'},gender:{key:'gender'},phone:null,document:null},genderAliases:{male:['男'],female:['女']},dateFormat:'YYYY-MM-DD',referrerSource:'ACTUAL_SUBMITTER',documentType:'CN_ID'}},'PUT')).mapping;
 expect(legacy.onBehalfSubjectName).toBeUndefined();await page.goto('/approval-settings');
 await page.getByRole('button',{name:templateId+' · v1',exact:true}).click();await expect(page.getByLabel('被代提人姓名映射',{exact:true})).toHaveCount(0);
 await page.getByLabel('领卡人来源',{exact:true}).selectOption('ON_BEHALF_SUBJECT');await page.getByLabel('被代提人姓名定位方式',{exact:true}).selectOption('key');await page.getByLabel('被代提人姓名映射',{exact:true}).fill('represented-name');
 await expect(page.locator('main')).toContainText('系统不会从部门或住宿名单猜选');
 await page.getByRole('button',{name:'保存字段映射',exact:true}).click();await expect(page.getByRole('button',{name:templateId+' · v2',exact:true})).toBeVisible();await page.reload();await page.getByRole('button',{name:templateId+' · v2',exact:true}).click();await expect(page.getByLabel('被代提人姓名映射',{exact:true})).toHaveValue('represented-name');await expect(page.getByLabel('被代提人姓名定位方式',{exact:true})).toHaveValue('key');
 await page.getByLabel('被代提人姓名定位方式',{exact:true}).selectOption('label');await page.getByLabel('被代提人姓名映射',{exact:true}).fill('被代提人姓名');await page.getByRole('button',{name:'保存字段映射',exact:true}).click();await expect(page.getByRole('button',{name:templateId+' · v3',exact:true})).toBeVisible();await page.reload();await page.getByRole('button',{name:templateId+' · v3',exact:true}).click();
 await expect(page.getByLabel('被代提人姓名定位方式',{exact:true})).toHaveValue('label');await expect(page.getByLabel('被代提人姓名映射',{exact:true})).toHaveValue('被代提人姓名');
 const response=await page.request.get('/api/approval-mappings');expect(response.ok()).toBe(true);expect(ApprovalMappingsResponseSchema.parse(await response.json()).mappings.find(mapping=>mapping.id===id)).toMatchObject({referrerSource:'ON_BEHALF_SUBJECT',onBehalfSubjectName:{label:'被代提人姓名'},enabled:false});
 expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
 await page.getByLabel('被代提人姓名映射',{exact:true}).fill('');await page.getByRole('button',{name:'保存字段映射',exact:true}).click();await expect(page.getByRole('button',{name:templateId+' · v4',exact:true})).toBeVisible();const cleared=ApprovalMappingsResponseSchema.parse(await(await page.request.get('/api/approval-mappings')).json()).mappings.find(mapping=>mapping.id===id);expect(cleared?.onBehalfSubjectName).toBeNull();expect(cleared?.referrerSource).toBe('ON_BEHALF_SUBJECT');
});
