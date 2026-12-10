import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { chromium } from 'playwright-core';
import { start } from '../repair/http.js';
import { windowOf, chromiumPath } from './capture.js';

export const WIRE_LIMIT = 24 * 1024;

async function call(origin, name, body, key) {
  const response = await fetch(origin + '/api/' + name, body ? {
    method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Visit-Request': key },
    body: JSON.stringify(body),
  } : undefined);
  return { status: response.status, data: await response.json() };
}
async function getJson(origin, name) {
  const response = await fetch(origin + '/api/' + name);
  const text = await response.text();
  return { status: response.status, data: JSON.parse(text), bytes: Buffer.byteLength(text) };
}

export async function recoveryScenario(browser, mode = 'split') {
  const server = start(resolve('dist', mode));
  await new Promise(done => server.listen(0, '127.0.0.1', done));
  const origin = 'http://127.0.0.1:' + server.address().port;
  const field = await windowOf(browser, true);
  const desk = await windowOf(browser, false);
  const phone = field.page;
  const town = desk.page;
  const result = { mode, budget: null, checks: {} };
  try {
    await field.phase('手机冷开', async () => {
      await phone.goto(origin + '/field/A1');
      await phone.locator('.patrol[data-revision="0"]').waitFor();
      await phone.getByRole('table', { name: '设施巡查情况' }).waitFor();
    }, true);

    await field.phase('维修人首报主闸故障', async () => {
      await phone.getByLabel('设施', { exact: true }).selectOption('D01');
      await phone.getByLabel('巡查结论').selectOption('gate');
      await phone.getByLabel('现场依据').fill('井边主闸闸杆卡住');
      await phone.getByLabel('办理说明').fill('田埂首报');
      await phone.getByRole('button', { name: '登记巡查' }).click();
      await phone.locator('.patrol[data-revision="1"]').waitFor();
    });

    await desk.phase('镇岗派工', async () => {
      await town.goto(origin + '/town');
      await town.locator('summary').filter({ hasText: 'C0001' }).click();
      await town.getByLabel('派工说明').fill('派东埂维修岗上田埂');
      await town.getByRole('button', { name: '安排维修' }).click();
      await town.locator('[data-town-revision="2"]').waitFor();
    }, true);

    await field.phase('维修人提交实修过程', async () => {
      await phone.getByRole('button', { name: '读取当前日巡' }).click();
      await phone.locator('.patrol[data-revision="2"]').waitFor();
      await phone.getByLabel('实修依据').fill('更换闸杆后启闭两次，限位正常');
      await phone.getByLabel('实修说明').fill('实修过程已记录');
      await phone.getByRole('button', { name: '提交实修' }).click();
      await phone.locator('.patrol[data-revision="3"]').waitFor();
      await phone.waitForFunction(() => {
        const items = JSON.parse(localStorage.getItem('canal.outbox.v1') || '[]');
        return items.some(item => item.body.action === 'repair' && item.state === 'sent');
      });
    });

    const repairItem = (await phone.evaluate(() =>
      JSON.parse(localStorage.getItem('canal.outbox.v1') || '[]'))).find(item => item.body.action === 'repair');
    const repairRef = repairItem.id;
    assert.match(repairRef, /^[A-Za-z0-9-]{7,80}$/);

    await field.phase('断网补记原始观察', async () => {
      await field.offline(true);
      await phone.getByRole('button', { name: '提交补证' }).waitFor({ timeout: 9000 });
      await phone.getByLabel('原始观察依据').fill('闸杆磨损处补记：限位卡扣间隙约两指');
      await phone.getByLabel('补证说明').fill('失联前未及登记的缺漏原始观察');
      await phone.getByLabel('补证读数（厘米）').fill('18');
      await phone.getByRole('button', { name: '提交补证' }).click();
      await phone.locator('[data-queue-id] code.cred').first().waitFor();
      await phone.getByText('连接中断 · 可重试').first().waitFor();
      await phone.waitForFunction(() => {
        const items = JSON.parse(localStorage.getItem('canal.outbox.v1') || '[]');
        return items.some(item => item.body.action === 'supplement' && item.state === 'queued');
      });
    });

    const suppItem = (await phone.evaluate(() =>
      JSON.parse(localStorage.getItem('canal.outbox.v1') || '[]'))).find(item => item.body.action === 'supplement');
    const suppRef = suppItem.id;
    assert.match(suppRef, /^[A-Za-z0-9-]{7,80}$/);
    assert.equal(suppItem.body.revision, 3, '断网补证应携带派工后、复验前的旧版次');

    // 闭页：记录只留在本机，手机上下文保持断网。
    await phone.close();

    await desk.phase('镇岗另一设备完成独立复验', async () => {
      await town.goto(origin + '/town');
      await town.locator('summary').filter({ hasText: 'C0001' }).click();
      await town.getByLabel('复验依据').fill('下游连续出水，闸位到位');
      await town.getByLabel('复验说明').fill('镇岗到场独立复验');
      await town.getByRole('button', { name: '确认复验' }).click();
      await town.locator('[data-town-revision="4"]').waitFor();
    }, true);

    const verified = (await call(origin, 'case?id=C0001')).data;
    assert.equal(verified.item.phase, 'closed');
    assert.equal(verified.item.attempts.length, 1);
    assert.equal(verified.item.attempts[0].inspect.pass, true);
    assert.equal(verified.item.attempts[0].inspect.evidence, '下游连续出水，闸位到位');
    assert.equal(verified.supplements.length, 0, '补证仍在手机本机，服务器尚无记录');
    result.checks.verifyStands = true;

    const repairCred = (await getJson(origin, 'credential?ref=' + repairRef)).data;
    assert.equal(repairCred.first.actor, 'A1');
    assert.equal(repairCred.first.action, 'repair');
    assert.equal(repairCred.first.revision, 3);
    assert.equal(repairCred.link.case, 'C0001');
    assert.equal(repairCred.link.attempt, 1);
    result.checks.repairCredentialQueryable = true;

    // 恢复网络并以重开首屏完成闭页后续交；此窗口计量新增脚本与业务响应线路传输。
    await field.phase('恢复联网识别结果与首笔待核', async () => {
      await field.offline(false);
      const reopened = await field.reopen(origin + '/field/A1');
      await reopened.locator('[data-recovery-ready]').waitFor({ timeout: 12000 });
      await reopened.locator('[data-first-pending="P0001"]').waitFor();
      await reopened.locator('[data-first-pending] code.cred[data-credential="' + suppRef + '"]').waitFor();
      await reopened.getByText('状态：待核').waitFor();
      await reopened.getByText(/第 1 次实修复验通过/).first().waitFor();
      await reopened.locator('.patrol[data-revision="5"]').waitFor();
    }, true);
    const budget = field.phases.find(row => row.name === '恢复联网识别结果与首笔待核');
    assert.ok(budget, '未采集到恢复窗口计量');

    const totalWire = budget.script.wire + budget.api.wire;
    const totalBody = budget.script.body + budget.api.body;
    result.budget = {
      limit: WIRE_LIMIT, totalWire, totalBody,
      scriptWire: budget.script.wire, apiWire: budget.api.wire,
      scriptBody: budget.script.body, apiBody: budget.api.body,
      scripts: budget.script.values.map(row => ({ path: row.path, body: row.body, wire: row.transfer })),
      apis: budget.api.values.map(row => ({ path: row.path.split('?')[0], body: row.body, wire: row.transfer })),
    };
    assert.ok(totalWire <= WIRE_LIMIT,
      '恢复窗口线路传输 ' + totalWire + ' 字节超过 24KiB：' + JSON.stringify(result.budget));
    result.checks.budgetWithin24KiB = true;

    const phoneNow = field.page;
    const delivered = (await phoneNow.evaluate(() =>
      JSON.parse(localStorage.getItem('canal.outbox.v1') || '[]'))).find(item => item.id === suppRef);
    assert.equal(delivered.state, 'sent');
    assert.equal(delivered.receipt.supplement, 'P0001');
    assert.equal(delivered.receipt.classification, 'addendum');
    assert.equal(delivered.receipt.status, 'pending');

    // 手机本机队列里的凭据也可就地查首次办理归属。
    await phoneNow.locator('[data-queue-id="' + suppRef + '"]').getByRole('button', { name: '查首次归属' }).click();
    await phoneNow.locator('[data-queue-id="' + suppRef + '"] .cred-card').waitFor();
    await phoneNow.getByText('首次办理归属已查到').waitFor();

    const caseAfter = (await call(origin, 'case?id=C0001')).data;
    assert.equal(caseAfter.item.phase, 'closed', '补证不得重开案卷');
    assert.equal(caseAfter.item.attempts[0].inspect.pass, true, '当时复验结果不得被覆盖');
    assert.equal(caseAfter.item.attempts[0].inspect.evidence, '下游连续出水，闸位到位');
    assert.equal(caseAfter.supplements.length, 1);
    assert.equal(caseAfter.supplements[0].id, 'P0001');
    assert.equal(caseAfter.supplements[0].status, 'pending');
    assert.equal(caseAfter.supplements[0].credential, suppRef);
    assert.equal(caseAfter.supplements[0].day, 0, '保留现场日期');
    result.checks.addendumClassified = true;

    // 手机首屏业务响应在少量数据内给出可查凭据。
    const firstScreen = await getJson(origin, 'field/A1');
    assert.equal(firstScreen.data.firstPending?.credential, suppRef);
    assert.ok(firstScreen.bytes <= 8192, '手机首屏业务响应过大：' + firstScreen.bytes);
    result.checks.firstScreenCredential = { bytes: firstScreen.bytes, ref: suppRef };

    // 相同凭据再次到达：回放首次回执，不产生第二笔补证。
    const replay = await call(origin, 'work', suppItem.body, suppRef);
    assert.equal(replay.status, 200);
    assert.deepEqual(replay.data, delivered.receipt);
    const replayRepair = await call(origin, 'work', repairItem.body, repairRef);
    assert.equal(replayRepair.status, 200);
    assert.deepEqual(replayRepair.data, repairItem.receipt);
    const credSupp = (await getJson(origin, 'credential?ref=' + suppRef)).data;
    assert.equal(credSupp.first.actor, 'A1');
    assert.equal(credSupp.first.action, 'supplement');
    assert.equal(credSupp.first.revision, 5);
    assert.equal(credSupp.link.id, 'P0001');
    assert.equal(credSupp.link.status, 'pending');
    const caseAfterReplay = (await call(origin, 'case?id=C0001')).data;
    assert.equal(caseAfterReplay.supplements.length, 1);
    assert.equal(caseAfterReplay.events.filter(e => e.action === 'supplement').length, 1);
    result.checks.duplicateCredentialReplaysFirst = true;

    // 镇岗刷新后看到待核补证、凭据，并完成核验采纳；生效复验与通水不变。
    await desk.phase('镇岗核验补证并查凭据', async () => {
      await town.getByRole('button', { name: '刷新镇级工作台' }).click();
      await town.locator('[data-town-revision="5"]').waitFor();
      await town.getByText('P0001 · C0001 · 东埂主闸 · 待核').waitFor();
      await town.locator('[data-credential="' + suppRef + '"]').first().waitFor();
      await town.getByLabel('核验依据').fill('补记点位与原实修一致');
      await town.getByLabel('核验说明').fill('镇岗核验采纳为补充依据');
      await town.getByRole('button', { name: '核验补证' }).click();
      await town.locator('[data-town-revision="6"]').waitFor();
    });

    const reviewed = (await call(origin, 'case?id=C0001')).data;
    assert.equal(reviewed.supplements[0].status, 'accepted');
    assert.equal(reviewed.supplements[0].review.decision, 'accept');
    assert.equal(reviewed.item.phase, 'closed');
    assert.equal(reviewed.item.attempts[0].inspect.pass, true);

    await desk.phase('镇岗案卷查原据与补证', async () => {
      await town.goto(origin + '/case?id=C0001');
      await town.getByRole('table', { name: '实际修复和复验' }).waitFor();
      await town.getByText('更换闸杆后启闭两次，限位正常').waitFor();
      await town.getByText('下游连续出水，闸位到位').waitFor();
      await town.getByRole('table', { name: '补登原始观察' }).waitFor();
      await town.getByText('闸杆磨损处补记：限位卡扣间隙约两指').waitFor();
      await town.locator('[data-credential="' + suppRef + '"]').first().waitFor();
      await town.getByText('已采纳').first().waitFor();
    }, true);

    // 镇岗凭据查询框可查首次归属。
    await desk.phase('镇岗凭据框查询首次归属', async () => {
      await town.goto(origin + '/town');
      await town.getByLabel('凭据编号').fill(suppRef);
      await town.getByRole('button', { name: '查首次办理归属' }).click();
      await town.locator('[data-credential-view="' + suppRef + '"]').waitFor();
      await town.getByText(/首次办理归属：/).waitFor();
      await town.getByText(/动作 补登原始观察/).waitFor();
    }, true);

    assert.deepEqual(field.errors, []);
    const deskReport = await desk.report();
    assert.deepEqual(deskReport.errors, []);
    result.checks.noPageErrors = true;
    result.metrics = {
      field: field.phases.map(row => ({ name: row.name, ms: row.ms, overflow: row.overflow, cls: row.cls, long: row.long.length })),
      desk: desk.phases.map(row => ({ name: row.name, ms: row.ms, overflow: row.overflow, cls: row.cls, long: row.long.length })),
    };
    assert.ok(result.metrics.field.every(row => !row.overflow), '手机窗口存在横向溢出');
    assert.ok(result.metrics.desk.every(row => !row.overflow), '镇岗窗口存在横向溢出');
    return result;
  } finally {
    await Promise.all([desk.close(), field.close()]);
    server.closeAllConnections();
    await new Promise(done => server.close(done));
  }
}

const isMain = process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url;
if (isMain) {
  const mode = process.argv[2] ?? 'split';
  const browser = await chromium.launch({ executablePath: chromiumPath(),
    args: ['--no-sandbox', '--disable-dev-shm-usage'] });
  try {
    const result = await recoveryScenario(browser, mode);
    console.log(JSON.stringify(result, null, 2));
    console.log('RECOVERY OK', mode, 'wire=' + result.budget.totalWire + '/' + WIRE_LIMIT);
  } finally {
    await browser.close();
  }
}
