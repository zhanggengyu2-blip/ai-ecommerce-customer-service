/** Real browser + disposable SQLite. Requires `pnpm build` and `pnpm exec playwright install chromium`. */
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {chromium} from 'playwright';
import {spawn} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {mkdir} from 'node:fs/promises';
import path from 'node:path';
import net from 'node:net';
const root=fileURLToPath(new URL('../../../',import.meta.url));
const listener=net.createServer();
await new Promise(resolve=>listener.listen(0,'127.0.0.1',resolve));
const port=listener.address().port;await new Promise(resolve=>listener.close(resolve));
const base='http://127.0.0.1:'+port;
const output=path.join(root,'output/multichannel-v2');
const python=process.env.E2E_PYTHON||path.join(root,'app/.venv/bin/python');

test('multichannel service: real UI from login through confirmed ticket, event and scoped Coo pull', {timeout:120000},async()=>{
 const child=spawn(python,[path.join(root,'app/backend/tests/e2e_server.py')],{cwd:root,env:{...process.env,E2E_PORT:String(port)},stdio:['ignore','pipe','pipe']});
 let logs='';child.stdout.on('data',b=>logs+=b);child.stderr.on('data',b=>logs+=b);
 let browser;
 try{
  for(let i=0;;i++){
   if(child.exitCode!==null)throw Error('Test server exited: '+logs);
   try{const r=await fetch(base+'/health');if(r.ok)break;}catch{}
   if(i>80)throw Error('Test server did not start: '+logs);
   await new Promise(resolve=>setTimeout(resolve,200));
  }
  browser=await chromium.launch({headless:true});
  const page=await browser.newPage({viewport:{width:1560,height:1050}});const errors=[];
  page.on('pageerror',e=>errors.push(e.message));
  await page.goto(base+'/?mode=live');
  await page.getByLabel('客服账号',{exact:true}).fill('e2e-agent');
  await page.getByLabel('密码',{exact:true}).fill('e2e-test-password-2026');
  await page.getByRole('button',{name:'登录',exact:true}).click();
  await page.getByRole('button',{name:'店铺管理',exact:true}).click();
  await page.getByRole('button',{name:'初始化多平台演示',exact:true}).click();
  await page.getByRole('status').filter({hasText:'已创建四类模拟订单'}).waitFor();
  await page.getByRole('button',{name:'会话工作台',exact:true}).click();
  const delay=page.getByRole('button',{name:/模拟客户 demo-delay/});await delay.waitFor();
  await page.getByLabel('平台筛选',{exact:true}).selectOption('JD');
  await page.getByRole('button',{name:/模拟客户 demo-exception/}).waitFor();
  assert.match(await page.getByRole('tab',{name:/等待接入/}).innerText(),/2/);
  assert.equal(await delay.count(),0);
  await page.getByLabel('平台筛选',{exact:true}).selectOption('TAOBAO');
  await delay.click();
  await page.getByRole('button',{name:'检查订单与售后',exact:true}).click();
  await page.getByText('已超过约定发货时间，尚未发货。',{exact:false}).first().waitFor();
  await page.getByRole('button',{name:'确认并编辑工单草稿',exact:true}).click();
  await page.getByRole('button',{name:'确认创建工单',exact:true}).click();
  await page.getByRole('link',{name:'查看工单详情 →'}).click();
  await page.getByLabel('工单处理人',{exact:true}).selectOption({label:'客服小林'});
  await page.getByLabel('更新工单状态',{exact:true}).selectOption('PROCESSING');
  await page.getByLabel('工单处理结果',{exact:true}).fill('已核对模拟订单，正在跟进发货延迟原因。');
  await page.getByRole('button',{name:'保存处理进展',exact:true}).click();
  await page.getByText('已核对模拟订单，正在跟进发货延迟原因。',{exact:false}).last().waitFor();
  await mkdir(output,{recursive:true});
  await page.screenshot({path:path.join(output,'ticket.png'),fullPage:true});
  await page.keyboard.press('Escape');
  await page.getByRole('button',{name:'异常事件',exact:true}).click();
  await page.getByRole('cell',{name:'等待 Coo 接收',exact:true}).waitFor();
  await page.screenshot({path:path.join(output,'events.png'),fullPage:true});
  // Pull with a dedicated scoped credential; never log or save the credential itself.
  const result=await page.evaluate(async()=>{
   const token=sessionStorage.getItem('foundation-staff-token');const headers={Authorization:'Bearer '+token,'Content-Type':'application/json'};
   const events=await (await fetch('/api/agent/exception-events',{headers})).json();
   const storeId=events.items[0].store_id;
   const key=await (await fetch('/api/admin/integration-credentials',{method:'POST',headers,body:JSON.stringify({name:'Browser Coo fixture',store_ids:[storeId],can_ack:true})})).json();
   const external={Authorization:'Bearer '+key.access_token};
   const pulled=await (await fetch('/api/integrations/coo/events',{headers:external})).json();
   const ack=await (await fetch(`/api/integrations/coo/events/${pulled.items[0].event_id}/ack`,{method:'POST',headers:external})).json();
   await fetch('/api/admin/integration-credentials/'+key.id,{method:'DELETE',headers});
   return {events:events.total,pulled:pulled.items.length,status:ack.status};
  });
  assert.deepEqual(result,{events:1,pulled:1,status:'ACKNOWLEDGED'});
  await page.getByRole('button',{name:'会话工作台',exact:true}).click();
  await page.getByLabel('平台筛选',{exact:true}).selectOption('JD');
  await page.getByRole('button',{name:/模拟客户 demo-exception/}).click();
  await page.getByRole('button',{name:'检查订单与售后',exact:true}).click();
  await page.getByText('物流轨迹异常，需要人工核实。',{exact:false}).first().waitFor();
  await page.screenshot({path:path.join(output,'workspace.png'),fullPage:true});
  // Exercise store CRUD and employee grants through the real forms.
  await page.getByRole('button',{name:'客服账号',exact:true}).click();
  await page.getByLabel('客服名称',{exact:true}).fill('仅淘宝客服');
  await page.getByLabel('登录账号',{exact:true}).fill('e2e-limited');
  await page.getByLabel('初始密码',{exact:true}).fill('e2e-limited-password');
  await page.getByRole('button',{name:'创建账号',exact:true}).click();
  await page.getByText('e2e-limited · 使用中',{exact:true}).waitFor();
  await page.keyboard.press('Escape');
  await page.getByRole('button',{name:'店铺管理',exact:true}).click();
  await page.getByLabel('授权客服',{exact:true}).selectOption({label:'仅淘宝客服（e2e-limited）'});
  await page.getByRole('checkbox',{name:'淘宝 · 淘宝演示店 A',exact:true}).check();
  await Promise.all([
   page.waitForResponse(r=>r.url().includes('/api/admin/users/')&&r.url().endsWith('/stores')&&r.request().method()==='PUT'&&r.ok()),
   page.getByRole('button',{name:'保存访问范围',exact:true}).click(),
  ]);
  await page.getByLabel('店铺名称',{exact:true}).fill('浏览器自营 C');
  await page.getByLabel('店铺平台',{exact:true}).selectOption('SELF');
  await page.getByLabel('客户入口码',{exact:true}).fill('browser-store-c');
  await page.getByRole('button',{name:'保存店铺',exact:true}).click();
  let storeRow=page.getByRole('row').filter({hasText:'浏览器自营 C'});await storeRow.waitFor();
  await storeRow.getByRole('button',{name:'编辑',exact:true}).click();
  await page.getByLabel('店铺名称',{exact:true}).fill('浏览器自营 C 已编辑');
  await page.getByRole('button',{name:'保存店铺',exact:true}).click();
  storeRow=page.getByRole('row').filter({hasText:'浏览器自营 C 已编辑'});await storeRow.waitFor();
  await storeRow.getByRole('button',{name:'停用',exact:true}).click();
  await storeRow.getByRole('cell',{name:'已停用',exact:true}).waitFor();
  await storeRow.getByRole('button',{name:'启用',exact:true}).click();
  await storeRow.getByRole('cell',{name:'已启用',exact:true}).waitFor();
  const restrictedContext=await browser.newContext();const restricted=await restrictedContext.newPage();
  await restricted.goto(base+'/?mode=live');
  await restricted.getByLabel('客服账号',{exact:true}).fill('e2e-limited');
  await restricted.getByLabel('密码',{exact:true}).fill('e2e-limited-password');
  await restricted.getByRole('button',{name:'登录',exact:true}).click();
  await restricted.getByRole('button',{name:/模拟客户 demo-delay/}).waitFor();
  assert.equal(await restricted.getByRole('button',{name:/模拟客户 demo-exception/}).count(),0);
  assert.equal(await restricted.getByRole('button',{name:'店铺管理',exact:true}).count(),0);
  const counts=await restricted.evaluate(async()=>{
   const headers={Authorization:'Bearer '+sessionStorage.getItem('foundation-staff-token')};
   const tickets=await (await fetch('/api/agent/tickets',{headers})).json();
   const events=await (await fetch('/api/agent/exception-events',{headers})).json();
   return {tickets:tickets.total,events:events.total};
  });
  assert.deepEqual(counts,{tickets:1,events:1});
  await restrictedContext.close();
  assert.deepEqual(errors,[]);
 }finally{
  if(browser)await browser.close();child.kill('SIGTERM');
  await new Promise(resolve=>{child.once('exit',resolve);setTimeout(resolve,3000);});
 }
});
