import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { apply, blank } from '../repair/work.js';
import { openBook } from '../repair/storage.js';
import { caseDetails, credentialView, fieldSync, patrol } from '../repair/views.js';
import { start } from '../repair/http.js';

const observe = { action:'observe', actor:'A1', level:'daily', reach:'D01', finding:'gate',
  reading:0, day:0, revision:0, evidence:'井边主闸闸杆卡住', note:'田埂首报' };

function chainToVerified() {
  let state = apply(blank(), observe, 'cred-observe').state;
  state = apply(state, { ...observe, revision:1, action:'assign', actor:'T1', id:'C0001',
    person:'A1', deadline:1, day:0, note:'派工' }, 'cred-assign').state;
  state = apply(state, { action:'repair', actor:'A1', id:'C0001', revision:2, day:0,
    reading:19, evidence:'更换闸杆后启闭两次', note:'实修已完成' }, 'cred-repair').state;
  state = apply(state, { action:'verify', actor:'T1', id:'C0001', revision:3, day:0, pass:true,
    reading:20, evidence:'下游连续出水', note:'镇岗复验' }).state;
  return state;
}

test('迟到补证归到已复验的同一次实修，保留现场日期且不覆盖复验结果', () => {
  const state = chainToVerified();
  const staleSupplement = { action:'supplement', actor:'A1', id:'C0001', attempt:1,
    revision:3, day:2, reading:18, evidence:'限位卡扣间隙约两指', note:'失联前缺漏的原始观察' };
  // 复验发生在第 5 日的另一链：补证保留第 2 日现场日期，演练时钟不倒退。
  let dated = apply(blank(), { ...observe, day:0 }).state;
  dated = apply(dated, { action:'assign', actor:'T1', id:'C0001', person:'A1', deadline:9,
    revision:1, day:1, note:'派工' }).state;
  dated = apply(dated, { action:'repair', actor:'A1', id:'C0001', revision:2, day:2,
    reading:19, evidence:'换闸杆', note:'实修' }, 'cred-repair-dated').state;
  dated = apply(dated, { action:'verify', actor:'T1', id:'C0001', revision:3, day:5, pass:true,
    reading:20, evidence:'复验出水', note:'复验' }).state;
  assert.equal(dated.day, 5);
  const out = apply(dated, { ...staleSupplement, revision:3, day:2 }, 'cred-supp-dated');
  const next = out.state;
  assert.equal(next.revision, 5);
  assert.equal(next.day, 5, '补证旧现场日不得回拨当前演练时钟');
  const work = next.cases.C0001;
  assert.equal(work.phase, 'closed');
  assert.equal(work.verified, 5);
  assert.deepEqual(work.attempts[0].inspect, { actor:'T1', day:5, reading:20,
    evidence:'复验出水', pass:true });
  assert.deepEqual(work.attempts[0].addenda, ['P0001']);
  const rec = next.supplements.P0001;
  assert.equal(rec.classification, 'addendum');
  assert.equal(rec.status, 'pending');
  assert.equal(rec.day, 2, '保留维修现场日期');
  assert.equal(rec.credential, 'cred-supp-dated');
  assert.equal(rec.targetCredential, 'cred-repair-dated');
  assert.equal(next.events.at(-1).action, 'supplement');
  assert.equal(next.events.at(-1).day, 2);
  assert.equal(next.events.at(-1).supplement, 'P0001');
  const detail = caseDetails(next, 'C0001');
  assert.equal(detail.supplements[0].credential, 'cred-supp-dated');
  assert.equal(patrol(next, 'A1').firstPending.id, 'P0001');
  const sync = fieldSync(next, 'A1');
  assert.equal(sync.cases[0].result.pass, true);
  assert.equal(sync.cases[0].result.day, 5);
  assert.equal(sync.firstPending.credential, 'cred-supp-dated');

  // 同日场景（第 0 日）同样成立，且旧版次被容忍。
  const sameDay = apply(state, staleSupplement, 'cred-supp-0');
  assert.equal(sameDay.state.supplements.P0001.status, 'pending');
  assert.equal(sameDay.receipt.classification, 'addendum');
  assert.equal(sameDay.receipt.status, 'pending');
});

test('补证资格、实修序号与目标凭据都受校验', () => {
  const state = chainToVerified();
  const base = { action:'supplement', id:'C0001', attempt:1, revision:4, day:0,
    evidence:'补记', note:'说明' };
  assert.throws(() => apply(state, { ...base, actor:'B1' }), error => error.code === 'scope');
  assert.throws(() => apply(state, { ...base, actor:'T1' }), error => error.code === 'scope');
  assert.throws(() => apply(state, { ...base, attempt:2, actor:'A1' }), error => error.code === 'number');
  assert.throws(() => apply(state, { ...base, attempt:0, actor:'A1' }), error => error.code === 'number');
  assert.throws(() => apply(state, { ...base, actor:'A1', targetRef:'bad' }), error => error.code === 'credential');
  assert.throws(() => apply(state, { ...base, actor:'A1', targetRef:'other-cred-0001' }),
    error => error.code === 'link' && error.facts.attempt === 1);
  const ok = apply(state, { ...base, actor:'A1', targetRef:'cred-repair' }, 'cred-supp-ok');
  assert.equal(ok.state.supplements.P0001.targetCredential, 'cred-repair');
  const assigned = apply(blank(), observe).state;
  const assignedState = apply(assigned, { action:'assign', actor:'T1', id:'C0001', person:'A1',
    deadline:1, day:0, revision:1, note:'派工' }).state;
  assert.throws(() => apply(assignedState, { ...base, revision:2, actor:'A1' }),
    error => error.code === 'number');
});

test('镇岗核验补证形成待核到采纳/不采纳闭环且不触动原结论', () => {
  let state = chainToVerified();
  state = apply(state, { action:'supplement', actor:'A1', id:'C0001', attempt:1, revision:4,
    day:0, evidence:'补记甲', note:'说明甲' }, 'cred-supp-a').state;
  state = apply(state, { action:'supplement', actor:'A1', id:'C0001', attempt:1, revision:5,
    day:0, evidence:'补记乙', note:'说明乙' }, 'cred-supp-b').state;
  assert.throws(() => apply(state, { action:'supplement-review', actor:'A1', id:'P0001',
    decision:'accept', revision:6, day:0, evidence:'核', note:'核' }), error => error.code === 'scope');
  assert.throws(() => apply(state, { action:'supplement-review', actor:'T1', id:'P0001',
    decision:'maybe', revision:6, day:0, evidence:'核', note:'核' }), error => error.code === 'result');
  const accepted = apply(state, { action:'supplement-review', actor:'T1', id:'P0001',
    decision:'accept', revision:6, day:0, evidence:'点位一致', note:'采纳' });
  assert.equal(accepted.state.supplements.P0001.status, 'accepted');
  assert.equal(accepted.state.supplements.P0001.review.decision, 'accept');
  assert.throws(() => apply(accepted.state, { action:'supplement-review', actor:'T1', id:'P0001',
    decision:'reject', revision:7, day:0, evidence:'再核', note:'重复' }), error => error.code === 'review');
  const rejected = apply(accepted.state, { action:'supplement-review', actor:'T1', id:'P0002',
    decision:'reject', revision:7, day:0, evidence:'无法核对', note:'留档' });
  assert.equal(rejected.state.supplements.P0002.status, 'rejected');
  const finalState = rejected.state;
  assert.equal(finalState.supplements.P0001.status, 'accepted');
  assert.equal(finalState.cases.C0001.phase, 'closed');
  assert.equal(finalState.cases.C0001.attempts[0].inspect.pass, true);
  assert.equal(fieldSync(finalState, 'A1').firstPending, null);
  assert.equal(fieldSync(finalState, 'A1').pendingCount, 0);
});

test('较旧的迟到说明只能走补证或另案，不能触发另一次维修或覆盖结果', () => {
  const closed = chainToVerified();
  // 同一设施新现象是另一次动作：另立案卷 C0002。
  const fresh = apply(closed, { ...observe, revision:4, finding:'silt', evidence:'新淤堵', note:'另一次' });
  assert.equal(fresh.state.cases.C0001.phase, 'closed');
  assert.equal(fresh.state.cases.C0002.phase, 'new');
  assert.equal(fresh.state.cases.C0001.attempts[0].inspect.pass, true);
  // 对已闭案卷直接提交实修被阶段拦截。
  assert.throws(() => apply(closed, { action:'repair', actor:'A1', id:'C0001', revision:4,
    day:0, reading:12, evidence:'旧说明引发再修', note:'不行' }),
  error => error.code === 'phase' && error.facts.phase === 'closed');
});

test('相同凭据重放返回首次回执，凭据视图给出首次办理归属', async () => {
  const folder = await mkdtemp(join(tmpdir(), 'canal-supp-'));
  const path = join(folder, 'book.sqlite');
  const book = openBook(path);
  try {
    const body = { ...observe, revision:0 };
    const first = book.write('same-cred-0001', body);
    assert.equal(first.repeated, false);
    assert.equal(first.body.revision, 1);
    const replay = book.write('same-cred-0001', body);
    assert.equal(replay.repeated, true);
    assert.deepEqual(replay.body, first.body);
    const row = book.receipt('same-cred-0001');
    assert.equal(row.request.actor, 'A1');
    assert.equal(row.result.action, 'observe');
    assert.equal(book.receipt('missing-cred-9'), null);
    const view = credentialView(row, book.current());
    assert.equal(view.first.actor, 'A1');
    assert.equal(view.first.revision, 1);
    assert.equal(view.link.case, 'C0001');
  } finally {
    book.close();
    await rm(folder, { recursive:true, force:true });
  }
});

async function httpApp(steps) {
  const folder = await mkdtemp(join(tmpdir(), 'canal-supp-http-'));
  const server = start(join(folder, 'split')).listen(0, '127.0.0.1');
  await once(server, 'listening');
  const origin = 'http://127.0.0.1:' + server.address().port;
  const raw = (name, options) => fetch(origin + '/api/' + name, options);
  const write = (id, body) => raw('work', { method:'POST',
    headers:{ 'Content-Type':'application/json', 'X-Visit-Request':id }, body:JSON.stringify(body) });
  const json = async response => ({ status:response.status, body:await response.json() });
  try { await steps({ origin, raw, write, json }); }
  finally {
    const closed = once(server, 'close');
    server.close();
    await closed;
    await rm(folder, { recursive:true, force:true });
  }
}

test('HTTP 补证闭环、紧凑同步与凭据查询、重放归属', async () => httpApp(async ({ raw, write, json }) => {
  assert.equal((await json(await write('k-observe-0001', observe))).status, 201);
  const assignBody = { action:'assign', actor:'T1', id:'C0001', person:'A1', deadline:1, day:0,
    revision:1, note:'派工' };
  assert.equal((await json(await write('k-assign-0001', assignBody))).status, 201);
  const repairBody = { action:'repair', actor:'A1', id:'C0001', revision:2, day:0, reading:19,
    evidence:'更换闸杆', note:'实修' };
  assert.equal((await json(await write('k-repair-0001', repairBody))).status, 201);
  const verifyBody = { action:'verify', actor:'T1', id:'C0001', revision:3, day:0, pass:true,
    reading:20, evidence:'下游连续出水', note:'复验' };
  assert.equal((await json(await write('k-verify-0001', verifyBody))).status, 201);
  const suppBody = { action:'supplement', actor:'A1', id:'C0001', attempt:1, revision:3, day:0,
    reading:18, evidence:'限位卡扣间隙约两指', note:'缺漏原始观察' };
  const supp = await json(await write('k-supp-0001', suppBody));
  assert.equal(supp.status, 201);
  assert.equal(supp.body.supplement, 'P0001');
  assert.equal(supp.body.classification, 'addendum');
  assert.equal(supp.body.status, 'pending');

  const cred = await json(await raw('credential?ref=k-supp-0001'));
  assert.equal(cred.status, 200);
  assert.equal(cred.body.first.action, 'supplement');
  assert.equal(cred.body.first.revision, 5);
  assert.equal(cred.body.link.id, 'P0001');
  assert.equal(cred.body.link.status, 'pending');
  const alias = await json(await raw('receipt?id=k-repair-0001'));
  assert.equal(alias.body.first.action, 'repair');
  assert.equal(alias.body.link.attempt, 1);
  assert.equal((await json(await raw('credential?ref=nope-nope-nope'))).status, 404);
  assert.equal((await json(await raw('credential?ref=x'))).status, 422);

  const syncResponse = await raw('field-sync?actor=A1');
  const syncText = await syncResponse.text();
  assert.ok(Buffer.byteLength(syncText) < 4096, '同步响应应保持紧凑');
  const sync = JSON.parse(syncText);
  assert.equal(sync.revision, 5);
  assert.equal(sync.cases[0].phase, 'closed');
  assert.equal(sync.cases[0].result.pass, true);
  assert.equal(sync.firstPending.credential, 'k-supp-0001');
  const patrolResponse = await raw('field/A1');
  const patrolText = await patrolResponse.text();
  assert.ok(Buffer.byteLength(patrolText) < 8192);
  const patrolBody = JSON.parse(patrolText);
  assert.equal(patrolBody.firstPending.credential, 'k-supp-0001');
  assert.equal(patrolBody.mine[0].attempts[0].supplements[0].id, 'P0001');

  const replay = await json(await write('k-supp-0001', suppBody));
  assert.equal(replay.status, 200);
  assert.deepEqual(replay.body, supp.body);
  const caseView = await json(await raw('case?id=C0001'));
  assert.equal(caseView.body.supplements.length, 1);
  assert.equal(caseView.body.events.filter(e => e.action === 'supplement').length, 1);

  const reviewBody = { action:'supplement-review', actor:'T1', id:'P0001', decision:'accept',
    revision:5, day:0, evidence:'点位一致', note:'采纳' };
  const reviewed = await json(await write('k-review-0001', reviewBody));
  assert.equal(reviewed.status, 201);
  assert.equal(reviewed.body.status, 'accepted');
  const syncAfter = JSON.parse(await (await raw('field-sync?actor=A1')).text());
  assert.equal(syncAfter.firstPending, null);
  assert.equal(syncAfter.pendingCount, 0);
}));
