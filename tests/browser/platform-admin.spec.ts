import {test,expect} from '@playwright/test';
test('管理员页面拒绝家庭凭据，支持登录刷新退出且不影响家庭登录',async({page})=>{
  const setup=await page.request.post('/api/setup',{headers:{'x-growth-client':'1'},data:{token:'browser-test-only',username:'family-parent',password:'family-password-123',nickname:'家庭'}});
  expect(setup.ok()).toBeTruthy();
  await page.goto('/admin');
  await page.getByLabel('管理员账号',{exact:true}).fill('family-parent');
  await page.getByLabel('管理员密码',{exact:true}).fill('family-password-123');
  await page.getByRole('button',{name:'登录管理后台',exact:true}).click();
  await expect(page.getByRole('alert')).toContainText('管理员账号或密码不正确');
  await page.getByLabel('管理员账号',{exact:true}).fill('browser-admin');
  await page.getByLabel('管理员密码',{exact:true}).fill('browser-admin-password');
  await page.getByRole('button',{name:'登录管理后台',exact:true}).click();
  await expect(page.getByRole('heading',{name:'管理员：browser-admin'})).toBeVisible();
  await page.reload();
  await expect(page.getByRole('heading',{name:'管理员：browser-admin'})).toBeVisible();
  await expect(page.getByText('暂无邀请码',{exact:true})).toBeVisible();
  await page.getByLabel('邀请码备注',{exact:true}).fill('朋友试用');
  await page.getByRole('button',{name:'创建邀请码',exact:true}).click();
  const code=await page.getByRole('textbox',{name:'新邀请码',exact:true}).inputValue();
  expect(code.length).toBeGreaterThan(10);
  await page.context().grantPermissions(['clipboard-read','clipboard-write']);
  await page.getByRole('button',{name:'复制邀请码',exact:true}).click();
  await expect(page.getByRole('status')).toHaveText('邀请码已复制');
  expect(await page.evaluate(()=>navigator.clipboard.readText())).toBe(code);
  await page.evaluate(()=>Object.defineProperty(navigator.clipboard,'writeText',{configurable:true,value:()=>Promise.reject(new Error('denied'))}));
  await page.getByRole('button',{name:'复制邀请码',exact:true}).click();
  await expect(page.getByRole('status')).toContainText('手动复制');
  expect(JSON.stringify(await page.evaluate(()=>[Object.values(localStorage),Object.values(sessionStorage)]))).not.toContain(code);
  await page.reload();
  await expect(page.getByText('朋友试用',{exact:true})).toBeVisible();
  await expect(page.getByRole('textbox',{name:'新邀请码',exact:true})).toHaveCount(0);
  expect(await page.locator('body').innerText()).not.toContain(code);
  page.once('dialog',dialog=>dialog.dismiss());
  await page.getByRole('button',{name:'撤销',exact:true}).click();
  await expect(page.getByText('有效',{exact:true})).toBeVisible();
  page.once('dialog',dialog=>dialog.accept());
  await page.getByRole('button',{name:'撤销',exact:true}).click();
  await expect(page.getByText('已撤销',{exact:true})).toBeVisible();
  await expect(page.getByRole('button',{name:'撤销',exact:true})).toBeDisabled();
  // Isolated response fixtures cover pagination and non-active states without issuing real codes.
  await page.route('**/api/admin/invites?*',route=>{
    const next=new URL(route.request().url()).searchParams.get('offset')==='20';
    return route.fulfill({json:{items:[{id:'fixture',note:next?'过期样例':'已用样例',status:next?'expired':'used',created_at:'2026-11-26T00:00:00Z',expires_at:'2026-12-01T00:00:00Z',used_family_id:next?null:2}],total:21,nextOffset:next?null:20,families:2,maxFamilies:5,remainingFamilies:3}});
  });
  await page.getByRole('button',{name:'刷新邀请码列表'}).click();
  await expect(page.getByText('使用家庭编号：2',{exact:true})).toBeVisible();
  await expect(page.getByRole('button',{name:'撤销',exact:true})).toBeDisabled();
  await page.getByRole('region',{name:'邀请码管理',exact:true}).getByRole('button',{name:'下一页',exact:true}).click();
  await expect(page.getByText('已过期',{exact:true})).toBeVisible();
  await expect(page.getByRole('region',{name:'邀请码管理',exact:true}).getByRole('button',{name:'下一页',exact:true})).toBeDisabled();
  await page.getByRole('region',{name:'邀请码管理',exact:true}).getByRole('button',{name:'上一页',exact:true}).click();
  await expect(page.getByText('已用样例',{exact:true})).toBeVisible();
  await page.unroute('**/api/admin/invites?*');
  await page.route('**/api/admin/invites?*',route=>route.fulfill({status:500,json:{error:'列表暂不可用'}}));
  await page.getByRole('button',{name:'刷新邀请码列表'}).click();
  await expect(page.getByRole('alert')).toHaveText('列表暂不可用');
  await page.unroute('**/api/admin/invites?*');
  expect((await page.request.get('/api/state')).ok()).toBeTruthy();
  const storage=await page.evaluate(()=>({local:Object.values(localStorage),session:Object.values(sessionStorage)}));
  expect(JSON.stringify(storage)).not.toContain('browser-admin-password');
  expect(JSON.stringify(storage)).not.toContain('growth_platform_session');
  const audit=page.getByRole('region',{name:'操作日志',exact:true});
  await audit.getByRole('button',{name:'刷新操作日志'}).click();
  await expect(audit.getByText('创建试用邀请',{exact:true})).toBeVisible();
  await expect(audit.getByText('撤销试用邀请',{exact:true})).toBeVisible();
  expect(await audit.innerText()).not.toContain(code);
  expect(await audit.innerText()).not.toContain('朋友试用');
  // Fixtures exercise page boundaries, null actor/target and error recovery.
  await page.route('**/api/admin/audit?*',route=>{
    const next=new URL(route.request().url()).searchParams.get('offset')==='20';
    return route.fulfill({json:{items:[{id:next?'page-2':'page-1',admin_id:next?null:'admin-fixture',action:next?'使用试用邀请':'暂停家庭',entity_id:next?'invite-fixture':'1',created_at:'2026-11-27T00:00:00Z',details:{password:'SECRET-HIDDEN'}}],total:21,nextOffset:next?null:20}});
  });
  await audit.getByRole('button',{name:'刷新操作日志'}).click();
  await expect(audit.getByText('家庭编号：1',{exact:true})).toBeVisible();
  await expect(audit.getByRole('button',{name:'上一页',exact:true})).toBeDisabled();
  await audit.getByRole('button',{name:'下一页',exact:true}).click();
  await expect(audit.getByText('操作人：非管理员操作',{exact:true})).toBeVisible();
  await expect(audit.getByText('邀请编号：invite-fixture',{exact:true})).toBeVisible();
  await expect(audit.getByRole('button',{name:'下一页',exact:true})).toBeDisabled();
  expect(await audit.innerText()).not.toContain('SECRET-HIDDEN');
  await audit.getByRole('button',{name:'上一页',exact:true}).click();
  await expect(audit.getByText('家庭编号：1',{exact:true})).toBeVisible();
  await audit.getByRole('button',{name:'下一页',exact:true}).click();
  await expect(audit.getByText('邀请编号：invite-fixture',{exact:true})).toBeVisible();
  await audit.getByRole('button',{name:'刷新操作日志'}).click();
  await expect(audit.getByText('家庭编号：1',{exact:true})).toBeVisible();
  await page.unroute('**/api/admin/audit?*');
  await page.route('**/api/admin/audit?*',route=>route.fulfill({status:500,json:{error:'日志暂不可用'}}));
  await audit.getByRole('button',{name:'刷新操作日志'}).click();
  await expect(audit.getByRole('alert')).toHaveText('日志暂不可用');
  await expect(audit.getByRole('listitem')).toHaveCount(0);
  await page.unroute('**/api/admin/audit?*');
  await page.route('**/api/admin/audit?*',route=>route.fulfill({json:{items:[],total:0,nextOffset:null}}));
  await audit.getByRole('button',{name:'刷新操作日志'}).click();
  await expect(audit.getByText('暂无操作日志')).toBeVisible();
  await expect(audit.getByRole('alert')).toHaveCount(0);
  await page.unroute('**/api/admin/audit?*');
  await page.getByRole('button',{name:'退出管理后台',exact:true}).click();
  await expect(page.getByRole('button',{name:'登录管理后台',exact:true})).toBeVisible();
  expect((await page.request.get('/api/admin/session')).status()).toBe(401);
  expect((await page.request.get('/api/state')).ok()).toBeTruthy();
});

test('邀请码接口登录过期后清空管理内容',async({page})=>{
  await page.goto('/admin');
  await page.getByLabel('管理员账号',{exact:true}).fill('browser-admin');
  await page.getByLabel('管理员密码',{exact:true}).fill('browser-admin-password');
  await page.getByRole('button',{name:'登录管理后台',exact:true}).click();
  await expect(page.getByRole('heading',{name:'邀请码管理',exact:true})).toBeVisible();
  await page.getByRole('button',{name:'创建邀请码',exact:true}).click();
  await expect(page.getByRole('textbox',{name:'新邀请码',exact:true})).toBeVisible();
  await page.request.post('/api/admin/logout',{headers:{'x-growth-client':'1'},data:{}});
  await page.getByRole('button',{name:'刷新邀请码列表'}).click();
  await expect(page.getByRole('button',{name:'登录管理后台',exact:true})).toBeVisible();
  await expect(page.getByRole('textbox',{name:'新邀请码',exact:true})).toHaveCount(0);
});


test('家庭管理支持暂停恢复、分页、错误重试及写入时登录失效',async({page,browser})=>{
  await page.goto('/admin');
  await page.getByLabel('管理员账号',{exact:true}).fill('browser-admin');
  await page.getByLabel('管理员密码',{exact:true}).fill('browser-admin-password');
  await page.getByRole('button',{name:'登录管理后台',exact:true}).click();
  const panel=page.getByRole('region',{name:'家庭管理',exact:true});
  await expect(panel.getByText('家庭编号：1',{exact:false})).toBeVisible();
  let writes=0;page.on('request',r=>{if(r.method()==='POST' && r.url().includes('/families/1/status'))writes++;});
  page.once('dialog',dialog=>{expect(dialog.message()).toContain('编号 1');return dialog.dismiss();});
  await panel.getByRole('button',{name:'暂停家庭',exact:true}).click();
  await expect(panel.getByText('启用',{exact:true})).toBeVisible();expect(writes).toBe(0);
  page.once('dialog',dialog=>dialog.accept());
  await panel.getByRole('button',{name:'暂停家庭',exact:true}).click();
  await expect(panel.getByText('已暂停',{exact:true})).toBeVisible();
  await expect((await page.request.get('/api/admin/families')).json()).resolves.toMatchObject({items:[{id:1,status:'suspended'}]});
  await page.reload();await expect(panel.getByText('已暂停',{exact:true})).toBeVisible();
  page.once('dialog',dialog=>dialog.accept());
  await panel.getByRole('button',{name:'恢复家庭',exact:true}).click();
  await expect(panel.getByText('启用',{exact:true})).toBeVisible();
  await expect(panel.getByRole('status')).toContainText('已恢复');
  await page.route('**/api/admin/families/1/status',route=>route.fulfill({status:503,json:{error:'操作暂不可用'}}));
  page.once('dialog',dialog=>dialog.accept());await panel.getByRole('button',{name:'暂停家庭',exact:true}).click();
  await expect(panel.getByRole('alert')).toHaveText('操作暂不可用');
  await expect(panel.getByText('启用',{exact:true})).toBeVisible();
  await page.unroute('**/api/admin/families/1/status');
  await page.route('**/api/admin/families?*',route=>route.fulfill({status:500,json:{error:'家庭列表暂不可用'}}));
  await panel.getByRole('button',{name:'刷新家庭列表'}).click();
  await expect(panel.getByRole('alert')).toHaveText('家庭列表暂不可用');
  await expect(panel.getByRole('button',{name:'暂停家庭',exact:true})).toHaveCount(0);
  await page.unroute('**/api/admin/families?*');
  // Pagination and empty states use fixtures; pause/restore above uses the real API.
  await page.route('**/api/admin/families?*',route=>{
    const next=new URL(route.request().url()).searchParams.get('offset')==='20';
    return route.fulfill({json:{items:[{id:next?21:1,nickname:next?'分页家庭':'首页家庭',status:'active',created_at:'2026-11-26T00:00:00Z'}],total:21,nextOffset:next?null:20}});
  });
  await panel.getByRole('button',{name:'刷新家庭列表'}).click();
  await expect(panel.getByText('首页家庭',{exact:true})).toBeVisible();
  await panel.getByRole('button',{name:'下一页',exact:true}).click();
  await expect(panel.getByText('分页家庭',{exact:true})).toBeVisible();
  await expect(panel.getByRole('button',{name:'下一页',exact:true})).toBeDisabled();
  await panel.getByRole('button',{name:'上一页',exact:true}).click();
  await expect(panel.getByText('首页家庭',{exact:true})).toBeVisible();
  await page.unroute('**/api/admin/families?*');
  await page.route('**/api/admin/families?*',route=>route.fulfill({json:{items:[],total:0,nextOffset:null}}));
  await panel.getByRole('button',{name:'刷新家庭列表'}).click();await expect(panel.getByText('暂无家庭')).toBeVisible();
  await page.unroute('**/api/admin/families?*');
  await panel.getByRole('button',{name:'刷新家庭列表'}).click();await expect(panel.getByText('启用',{exact:true})).toBeVisible();
  // Real API password reset flow: verify target account -> issue one-time hash link -> copy -> audit refresh -> reload clears link.
  await panel.getByRole('button',{name:'重置密码',exact:true}).click();
  const verifyBox=panel.getByRole('region',{name:'核对密码重置目标',exact:true});
  await expect(verifyBox).toContainText('家长账号：family-parent');
  await verifyBox.getByRole('button',{name:'确认生成重置链接',exact:true}).click();
  const resetBox=panel.getByRole('region',{name:'一次性密码重置链接',exact:true});
  const resetLink=await resetBox.getByRole('textbox',{name:'一次性重置链接',exact:true}).inputValue();
  expect(resetLink).toMatch(/^http:\/\/127\.0\.0\.1:3123\/#reset-password=[0-9a-f]{64}$/);
  const token=resetLink.split('#reset-password=')[1];
  await expect(resetBox).toContainText('到期时间：');
  await page.context().grantPermissions(['clipboard-read','clipboard-write']);
  await resetBox.getByRole('button',{name:'复制重置链接',exact:true}).click();
  await expect(panel.getByRole('status')).toHaveText('重置链接已复制');
  expect(await page.evaluate(()=>navigator.clipboard.readText())).toBe(resetLink);
  expect(JSON.stringify(await page.evaluate(()=>[Object.values(localStorage),Object.values(sessionStorage)]))).not.toContain(token);
  const audit=page.getByRole('region',{name:'操作日志',exact:true});
  await expect(audit.getByText('生成密码重置凭据',{exact:true})).toBeVisible();
  await expect(audit.getByText('家长编号：1',{exact:true})).toBeVisible();
  expect(await audit.innerText()).not.toContain(token);
  await page.reload();
  await expect(panel.getByRole('region',{name:'一次性密码重置链接',exact:true})).toHaveCount(0);
  expect(await page.locator('body').innerText()).not.toContain(token);

  // Real end-to-end user password reset in an isolated parent browser context.
  const parentCtx=await browser.newContext();
  const parentPage=await parentCtx.newPage();
  const oldLogin=await parentPage.request.post('/api/login',{headers:{'x-growth-client':'1'},data:{username:'family-parent',password:'family-password-123'}});
  expect(oldLogin.ok()).toBeTruthy();
  expect((await parentPage.request.get('/api/session')).ok()).toBeTruthy();
  await parentPage.goto(resetLink);
  await expect(parentPage.getByRole('heading',{name:'重置家长密码',exact:true})).toBeVisible();
  // Hash token must be immediately stripped from the address bar.
  expect(await parentPage.evaluate(()=>window.location.hash)).toBe('');
  await parentPage.getByLabel('新密码',{exact:true}).fill('new-family-pass-456');
  await parentPage.getByLabel('确认新密码',{exact:true}).fill('mismatch-pass-456');
  await parentPage.getByRole('button',{name:'确认重置密码',exact:true}).click();
  await expect(parentPage.getByRole('alert')).toHaveText('两次输入的新密码不一致');
  await parentPage.getByLabel('确认新密码',{exact:true}).fill('new-family-pass-456');
  await parentPage.getByRole('button',{name:'确认重置密码',exact:true}).click();
  await expect(parentPage.getByRole('status')).toContainText('密码已重置成功');
  // Old session revoked, no auto-login, old password rejected, new password accepted.
  expect((await parentPage.request.get('/api/session')).status()).toBe(401);
  expect((await parentPage.request.post('/api/login',{headers:{'x-growth-client':'1'},data:{username:'family-parent',password:'family-password-123'}})).status()).toBe(401);
  expect((await parentPage.request.post('/api/login',{headers:{'x-growth-client':'1'},data:{username:'family-parent',password:'new-family-pass-456'}})).ok()).toBeTruthy();
  // Persistent storage must never contain the token or new password.
  const parentStorage=JSON.stringify(await parentPage.evaluate(()=>[Object.values(localStorage),Object.values(sessionStorage)]));
  expect(parentStorage).not.toContain(token);
  expect(parentStorage).not.toContain('new-family-pass-456');
  // Reusing the same reset link must fail with 409.
  await parentPage.goto(resetLink);
  expect(await parentPage.evaluate(()=>window.location.hash)).toBe('');
  await parentPage.getByLabel('新密码',{exact:true}).fill('third-family-pass-789');
  await parentPage.getByLabel('确认新密码',{exact:true}).fill('third-family-pass-789');
  await parentPage.getByRole('button',{name:'确认重置密码',exact:true}).click();
  await expect(parentPage.getByRole('alert')).toContainText('无效、已过期或已使用');
  await parentCtx.close();
  // Admin audit log shows completion without leaking secrets.
  await audit.getByRole('button',{name:'刷新操作日志'}).click();
  await expect(audit.getByText('完成密码重置',{exact:true})).toBeVisible();
  expect(await audit.innerText()).not.toContain(token);
  expect(await audit.innerText()).not.toContain('new-family-pass-456');

  await page.request.post('/api/admin/logout',{headers:{'x-growth-client':'1'},data:{}});
  page.once('dialog',dialog=>dialog.accept());await panel.getByRole('button',{name:'暂停家庭',exact:true}).click();
  await expect(page.getByRole('button',{name:'登录管理后台',exact:true})).toBeVisible();
  await expect(panel).toHaveCount(0);
  await expect(page.getByRole('region',{name:'邀请码管理',exact:true})).toHaveCount(0);
});

test('家庭列表首次加载时登录失效会返回登录页',async({page})=>{
  await page.route('**/api/admin/families?*',route=>route.fulfill({status:401,json:{error:'登录已失效'}}));
  await page.goto('/admin');
  await page.getByLabel('管理员账号',{exact:true}).fill('browser-admin');
  await page.getByLabel('管理员密码',{exact:true}).fill('browser-admin-password');
  await page.getByRole('button',{name:'登录管理后台',exact:true}).click();
  await expect(page.getByRole('alert')).toHaveText('管理员登录已过期，请重新登录');
  await expect(page.getByRole('region',{name:'家庭管理',exact:true})).toHaveCount(0);
});


test('操作日志接口失效清空整个后台',async({page})=>{
  // Isolated UI session avoids consuming the shared test server's login-rate budget.
  await page.route('**/api/admin/session',r=>r.fulfill({json:{username:'fixture-admin'}}));
  await page.route('**/api/admin/invites?*',r=>r.fulfill({json:{items:[],total:0,nextOffset:null,families:0,maxFamilies:5,remainingFamilies:5}}));
  await page.route('**/api/admin/families?*',r=>r.fulfill({json:{items:[],total:0,nextOffset:null}}));
  await page.route('**/api/admin/audit?*',r=>r.fulfill({json:{items:[{id:'log-fixture',admin_id:null,action:'其他操作',entity_id:null,created_at:'2026-11-27T00:00:00Z'}],total:1,nextOffset:null}}));
  await page.goto('/admin');
  const panel=page.getByRole('region',{name:'操作日志',exact:true});
  await expect(panel.getByText('其他操作',{exact:true})).toBeVisible();
  expect(await panel.innerText()).not.toContain('null');
  await page.unroute('**/api/admin/audit?*');
  await page.route('**/api/admin/audit?*',r=>r.fulfill({status:401,json:{error:'管理员登录已失效'}}));
  await panel.getByRole('button',{name:'刷新操作日志'}).click();
  await expect(page.getByRole('button',{name:'登录管理后台',exact:true})).toBeVisible();
  for(const name of ['操作日志','家庭管理','邀请码管理'])await expect(page.getByRole('region',{name,exact:true})).toHaveCount(0);
  await expect(page.getByRole('alert')).toHaveText('管理员登录已过期，请重新登录');
});

test('密码重置入口支持取消、错误处理与登录失效清空后台',async({page})=>{
  let issueCalls=0;
  await page.route('**/api/admin/session',r=>r.fulfill({json:{username:'fixture-admin'}}));
  await page.route('**/api/admin/invites?*',r=>r.fulfill({json:{items:[],total:0,nextOffset:null,families:1,maxFamilies:5,remainingFamilies:4}}));
  await page.route('**/api/admin/families?*',r=>r.fulfill({json:{items:[{id:1,nickname:'测试家庭',status:'active',created_at:'2026-11-27T00:00:00Z'}],total:1,nextOffset:null}}));
  await page.route('**/api/admin/audit?*',r=>r.fulfill({json:{items:[],total:0,nextOffset:null}}));
  await page.route('**/api/admin/families/1/password-reset-target',r=>r.fulfill({status:404,json:{error:'目标家长账号不存在或已停用'}}));
  await page.goto('/admin');
  const panel=page.getByRole('region',{name:'家庭管理',exact:true});
  await panel.getByRole('button',{name:'重置密码',exact:true}).click();
  await expect(panel.getByRole('alert')).toHaveText('目标家长账号不存在或已停用');
  await page.unroute('**/api/admin/families/1/password-reset-target');
  await page.route('**/api/admin/families/1/password-reset-target',r=>r.fulfill({json:{familyId:1,familyNickname:'测试家庭',familyStatus:'active',parentId:7,username:'parent7'}}));
  await page.route('**/api/admin/families/1/password-resets',r=>{issueCalls++;return r.fulfill({status:409,json:{error:'目标账号核对不一致，请刷新后重试'}});});
  await panel.getByRole('button',{name:'重置密码',exact:true}).click();
  const verifyBox=panel.getByRole('region',{name:'核对密码重置目标',exact:true});
  await expect(verifyBox).toContainText('家长账号：parent7');
  await verifyBox.getByRole('button',{name:'取消',exact:true}).click();
  await expect(verifyBox).toHaveCount(0);
  expect(issueCalls).toBe(0);
  await panel.getByRole('button',{name:'重置密码',exact:true}).click();
  await verifyBox.getByRole('button',{name:'确认生成重置链接',exact:true}).click();
  await expect(panel.getByRole('alert')).toHaveText('目标账号核对不一致，请刷新后重试');
  expect(issueCalls).toBe(1);
  await page.unroute('**/api/admin/families/1/password-resets');
  await page.route('**/api/admin/families/1/password-resets',r=>r.fulfill({status:401,json:{error:'管理员登录已失效'}}));
  await verifyBox.getByRole('button',{name:'确认生成重置链接',exact:true}).click();
  await expect(page.getByRole('button',{name:'登录管理后台',exact:true})).toBeVisible();
  for(const name of ['操作日志','家庭管理','邀请码管理'])await expect(page.getByRole('region',{name,exact:true})).toHaveCount(0);
  await expect(page.getByRole('alert')).toHaveText('管理员登录已过期，请重新登录');
});

test('用户端密码重置页处理空令牌、长度校验与限流错误',async({page})=>{
  await page.goto('/#reset-password=');
  await expect(page.getByRole('heading',{name:'重置家长密码',exact:true})).toBeVisible();
  expect(await page.evaluate(()=>window.location.hash)).toBe('');
  await expect(page.getByRole('alert')).toContainText('重置链接无效或已失效');
  await page.route('**/api/password-reset',r=>r.fulfill({status:429,json:{error:'请求过于频繁，请稍后再试'}}));
  await page.goto('/#reset-password='+'a'.repeat(64));
  expect(await page.evaluate(()=>window.location.hash)).toBe('');
  await page.getByLabel('新密码',{exact:true}).fill('short');
  await page.getByLabel('确认新密码',{exact:true}).fill('short');
  await page.getByRole('button',{name:'确认重置密码',exact:true}).click();
  await expect(page.getByRole('alert')).toHaveText('新密码需为 10 至 128 位字符');
  await page.getByLabel('新密码',{exact:true}).fill('valid-password-123');
  await page.getByLabel('确认新密码',{exact:true}).fill('valid-password-123');
  await page.getByRole('button',{name:'确认重置密码',exact:true}).click();
  await expect(page.getByRole('alert')).toHaveText('请求过于频繁，请稍后再试');
});
