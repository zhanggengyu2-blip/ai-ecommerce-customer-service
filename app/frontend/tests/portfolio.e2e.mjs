/** Exercise the production bundle with a server that can only return static files. */
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const dist = fileURLToPath(new URL('../dist/', import.meta.url));
const sitePrefix = '/service/';
const contentTypes = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.webp': 'image/webp', '.woff2': 'font/woff2' };
const server = createServer(async (req, res) => {
  const url = new URL(req.url, 'http://127.0.0.1');
  const file = url.pathname === sitePrefix ? 'index.html' : url.pathname.slice(sitePrefix.length);
  try {
    assert.ok(url.pathname.startsWith(sitePrefix));
    const target = path.resolve(dist, decodeURIComponent(file));
    assert.ok(target.startsWith(dist));
    const data = await readFile(target);
    res.writeHead(200, { 'Content-Type': contentTypes[path.extname(target)] || 'application/octet-stream' }).end(data);
  } catch {
    res.writeHead(404).end();
  }
});

let browser;
let base;
before(async () => {
  await readFile(path.join(dist, 'index.html'));
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  base = 'http://127.0.0.1:' + server.address().port + sitePrefix;
  browser = await chromium.launch();
});
after(async () => {
  await browser?.close();
  if (server.listening) await new Promise(resolve => server.close(resolve));
});

async function withPortfolio(run) {
  const context = await browser.newContext({ viewport: { width: 1440, height: 1020 } });
  const network = [];
  const errors = [];
  await context.route('**/*', route => {
    const address = route.request().url();
    if (address.startsWith(base) && !new URL(address).pathname.includes('/api/')) return route.continue();
    network.push(address);
    return route.abort();
  });
  context.on('page', page => page.on('pageerror', error => errors.push(error.message)));
  try {
    const page = await context.newPage();
    await page.goto(base);
    await page.getByRole('navigation', { name: '客服与知识导航' }).waitFor();
    assert.equal(await page.getByRole('heading', { name: '登录客服工作台' }).count(), 0);
    await run(page, context);
    assert.deepEqual(network, [], '所有业务交互应当只在本地运行');
    assert.deepEqual(errors, [], '浏览器不应产生脚本异常');
  } finally {
    await context.close();
  }
}

const nav = (page, label) => page.getByRole('navigation', { name: '客服与知识导航' }).getByRole('button', { name: label, exact: true });
const conversation = (page, name) => page.getByRole('button', { name: new RegExp(name + '.*会话') });
async function switchActor(page, option) {
  await Promise.all([page.waitForEvent('load'), page.getByLabel('体验身份').selectOption(option)]);
}
const orderTicketNote = '仓库已核对库存并安排优先发货';
const timeout = 45_000;

test('direct access, order lookup, ticket and exception lifecycle persist and reset', { timeout }, () => withPortfolio(async page => {
  await conversation(page, '程女士').waitFor();
  await page.getByLabel('平台筛选').selectOption('JD');
  await conversation(page, '罗先生').waitFor();
  assert.equal(await conversation(page, '程女士').count(), 0);
  await page.getByLabel('平台筛选').selectOption('TAOBAO');
  await conversation(page, '程女士').click();
  await page.getByRole('button', { name: '订单详情', exact: true }).click();
  const order = page.getByRole('dialog', { name: '订单详情' });
  await order.getByText('TB-120400082').waitFor();
  await order.getByText('承诺发货').waitFor();
  await order.getByRole('button', { name: '关闭', exact: true }).click();

  await page.getByRole('button', { name: '查订单', exact: true }).click();
  const lookup = page.getByRole('dialog', { name: '订单查询' });
  await lookup.getByLabel('订单号或物流单号').fill('TB-120400082');
  await lookup.getByRole('button', { name: '查询', exact: true }).click();
  await lookup.getByText('TB-120400082', { exact: true }).waitFor();
  await page.keyboard.press('Escape');

  await page.getByRole('button', { name: '检查订单与售后' }).click();
  await page.getByRole('button', { name: '确认并编辑工单草稿' }).click();
  assert.equal(await page.getByLabel('售后类型').inputValue(), 'SHIPMENT_DELAYED');
  await page.getByRole('button', { name: '确认创建工单', exact: true }).click();
  await page.getByRole('link', { name: /查看工单详情/ }).click();
  const ticketHash = new URL(page.url()).hash;
  const ticketId = ticketHash.split('/').at(-1);
  await page.getByLabel('工单处理人').selectOption('2');
  await page.getByLabel('更新工单状态').selectOption('PROCESSING');
  await page.getByLabel('工单处理结果').fill(orderTicketNote);
  await page.getByRole('button', { name: '保存处理进展' }).click();
  await page.getByText(orderTicketNote, { exact: false }).last().waitFor();
  await page.getByLabel('更新工单状态').selectOption('RESOLVED');
  await page.getByRole('button', { name: '保存处理进展' }).click();
  await page.getByText('发货延迟 · 已解决').waitFor();
  await page.keyboard.press('Escape');
  await nav(page, '异常事件').click();
  const event = page.getByRole('row').filter({ has: page.getByRole('link', { name: `工单 #${ticketId} →`, exact: true }) });
  await event.getByRole('button', { name: '确认事件' }).click();
  await event.getByRole('button', { name: '恢复待跟进' }).waitFor();
  await page.reload();
  await event.getByRole('button', { name: '恢复待跟进' }).waitFor();
  await page.goto(base + ticketHash);
  await page.getByText('发货延迟 · 已解决').waitFor();
  await page.keyboard.press('Escape');

  await page.getByRole('button', { name: '体验说明', exact: true }).click();
  await page.getByRole('button', { name: '恢复初始数据', exact: true }).click();
  await page.getByRole('button', { name: '确认恢复', exact: true }).click();
  await conversation(page, '程女士').waitFor();
  await nav(page, '异常事件').click();
  await page.getByRole('table').waitFor();
  assert.equal(await event.count(), 0);
}));

test('customer chat uses store knowledge and transfers to the operator in a second tab', { timeout }, () => withPortfolio(async (page, context) => {
  await conversation(page, '程女士').waitFor();
  const customer = await context.newPage();
  await customer.goto(base + '?mode=customer&store=yunyu-taobao');
  const composer = customer.getByLabel('发送给客服的消息');
  const question = '请问米白色针织开衫尺码怎么选？';
  await composer.fill(question);
  await customer.getByRole('button', { name: '发送', exact: true }).click();
  await customer.locator('.customer-message:not(.mine)').first().waitFor();
  await customer.getByText('知识来源', { exact: true }).first().waitFor();
  await customer.getByRole('button', { name: '转人工', exact: true }).click();
  await customer.getByText('消息已接收，等待客服接入').waitFor();
  const waiting = page.getByRole('button', { name: /访客 \d+，等待接入，会话/ });
  await waiting.click();
  await page.getByRole('button', { name: '接入会话', exact: true }).click();
  await page.getByLabel('回复内容').fill('您好，我来帮您核对尺码。');
  await page.getByRole('button', { name: '发送', exact: true }).click();
  await customer.getByText('您好，我来帮您核对尺码。', { exact: true }).waitFor();
  await customer.reload();
  await customer.getByText('您好，我来帮您核对尺码。', { exact: true }).waitFor();
  await nav(page, '调用记录').click();
  const trace = page.getByRole('row').filter({ hasText: question });
  await trace.getByRole('button', { name: '查看详情', exact: true }).click();
  await page.getByRole('heading', { name: question, exact: true }).waitFor();
  assert.equal(await page.getByText(/本次调用已知 Token|次模型请求/).count(), 0);
}));

test('store scope, editable knowledge and persistent model preferences', { timeout }, () => withPortfolio(async page => {
  await conversation(page, '程女士').waitFor();
  await switchActor(page, '3');
  await conversation(page, '罗先生').waitFor();
  assert.equal(await conversation(page, '程女士').count(), 0);
  assert.equal(await nav(page, '店铺管理').count(), 0);
  await switchActor(page, '1');
  await nav(page, '店铺管理').click();

  await page.getByLabel('店铺名称', { exact: true }).fill('云屿生活小程序');
  await page.getByLabel('店铺平台').selectOption('SELF');
  await page.getByLabel('客户入口码').fill('yunyu-direct');
  await page.getByRole('button', { name: '保存店铺' }).click();
  const newStore = page.getByRole('row').filter({ hasText: '云屿生活小程序' });
  await newStore.waitFor();
  await newStore.getByRole('button', { name: '编辑', exact: true }).click();
  await page.getByLabel('店铺名称', { exact: true }).fill('云屿会员商城');
  await page.getByRole('button', { name: '保存店铺' }).click();
  await page.getByRole('row').filter({ hasText: '云屿会员商城' }).waitFor();

  await page.getByRole('button', { name: '客服账号', exact: true }).click();
  await page.getByLabel('客服名称', { exact: true }).fill('王晓言');
  await page.getByLabel('员工账号', { exact: true }).fill('wang.xiaoyan');
  await page.getByRole('button', { name: '创建账号', exact: true }).click();
  await page.getByText('wang.xiaoyan · 使用中', { exact: true }).waitFor();
  await page.keyboard.press('Escape');
  await page.getByLabel('授权客服').selectOption({ label: '王晓言（wang.xiaoyan）' });
  await page.getByRole('checkbox', { name: '淘宝 · 云屿生活旗舰店', exact: true }).check();
  await page.getByRole('button', { name: '保存访问范围', exact: true }).click();
  await page.getByText('访问范围已保存', { exact: true }).waitFor();
  await switchActor(page, { label: '王晓言' });
  await conversation(page, '程女士').waitFor();
  assert.equal(await conversation(page, '罗先生').count(), 0);
  await switchActor(page, '1');

  await nav(page, '知识管理').click();
  await page.getByRole('button', { name: '新增知识', exact: true }).click();
  await page.getByLabel('知识标题', { exact: true }).fill('礼品包装办理规则');
  await page.getByLabel('知识正文', { exact: true }).fill('礼品包装可通过客服备注申请，仓库确认后会使用云屿礼品袋。');
  await page.getByRole('button', { name: '预览分段', exact: true }).click();
  await page.getByText('切片 1', { exact: true }).waitFor();
  await page.getByRole('button', { name: '发布生效', exact: true }).click();
  await page.getByText('礼品包装办理规则', { exact: true }).first().waitFor();
  await nav(page, '召回测试').click();
  await page.getByLabel('测试问题').fill('礼品包装办理规则');
  await page.getByRole('button', { name: '开始测试', exact: true }).click();
  await page.getByText(/礼品包装办理规则.*v1/).first().waitFor();

  await nav(page, '模型配置').click();
  await page.getByRole('heading', { name: 'AI 模型配置' }).waitFor();
  await page.getByRole('button', { name: '检查配置', exact: true }).first().click();
  await page.getByLabel('Top K', { exact: true }).fill('7');
  await page.getByRole('button', { name: '保存检索设置' }).click();
  await page.getByText('检索设置已保存', { exact: true }).waitFor();
  await page.reload();
  await page.getByLabel('Top K', { exact: true }).waitFor();
  assert.equal(await page.getByLabel('Top K', { exact: true }).inputValue(), '7');
  assert.equal(await page.locator('input[type=password]').count(), 0);
}));
