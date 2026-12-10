import { clocks, holders, indexed, issues, journalLabels } from '../inspection/network.js';
import { keyFor, restrictions } from '../inspection/status.js';
import { closeBook, decision } from '../inspection/quarter.js';
import { draw } from '../inspection/audit.js';
import { count, member, memo, need, requireVersion } from './rules.js';

export function blank() {
  return { revision: 0, day: 0, nextCase: 1, nextSample: 1, nextSupplement: 1,
    observations: {}, cases: {}, samples: {}, inspections: {}, supplements: {}, events: [] };
}
function authorization(actor, expected) {
  need(actor === expected, 'scope', '该岗位不能办理此动作', 403);
}
function phase(work, expected) {
  need(work.phase === expected, 'phase', '案卷状态已改变，请回读', 409, { phase: work.phase });
}
function evidence(raw) {
  return memo(raw.evidence, '现场依据');
}

function observe(state, raw) {
  const reach = member(indexed, raw.reach, '设施');
  const who = holders[raw.actor];
  member(clocks, raw.level, '巡查周期');
  if (raw.level === 'daily') {
    need(who.village === reach.village, 'scope', '仅可巡查本村设施', 403);
  } else authorization(raw.actor, 'T1');
  const pressure = count(raw.reading, '水位（厘米）', 0, 300);
  const found = raw.finding;
  const entry = { reach: reach.id, level: raw.level, actor: raw.actor, day: raw.day,
    seq: state.revision + 1, evidence: evidence(raw), reading: pressure, finding: found, case: null };
  const scope = keyFor(reach.id, raw.level);
  const prior = state.observations[scope];
  const block = restrictions(state, reach.id);
  need(!prior || prior.day <= raw.day, 'date', '不能覆盖较新的现场观察', 409);
  if (found === 'clear') {
    need(block.length === 0 && pressure >= 10, 'water', '设施供水受限，不能登记正常', 409, { blockers: block });
  } else if (found === 'restricted') {
    need(block.length > 0, 'cause', '没有影响当前设施的在办故障', 409);
  } else {
    member(issues, found, '现象');
    const open = Object.values(state.cases).find(work => work.reach === reach.id && work.phase !== 'closed');
    if (open) {
      need(open.issue === found, 'case', '同处已有在办的另一现象，请先核实', 409, { id: open.id });
      entry.case = open.id;
    } else {
      const id = 'C' + String(state.nextCase++).padStart(4,'0');
      state.cases[id] = {
        id, reach: reach.id, issue: found, phase: 'new', opened: raw.day,
        openedBy: raw.actor, firstEvidence: entry.evidence, caretaker: null, deadline: null,
        attempts: [], verified: null,
      };
      entry.case = id;
    }
  }
  state.observations[scope] = entry;
  return { reach: reach.id, level:raw.level, case: entry.case, measure: pressure, evidence: entry.evidence, outcome: found };
}

function assign(state, raw) {
  authorization(raw.actor, 'T1');
  const work = member(state.cases, raw.id, '案卷');
  phase(work, 'new');
  const keeper = member(holders, raw.person, '维修岗');
  need(keeper.village === indexed[work.reach].village, 'scope', '请选择本村维修岗', 403);
  work.caretaker = raw.person;
  work.deadline = count(raw.deadline, '计划完修日', raw.day, raw.day + 30);
  work.phase = 'assigned';
  return { case: work.id, reach: work.reach, deadline: work.deadline, owner: work.caretaker };
}

function repair(state, raw, ref) {
  const work = member(state.cases, raw.id, '案卷');
  phase(work, 'assigned');
  authorization(raw.actor, work.caretaker);
  const attempt = { day: raw.day, actor: raw.actor, evidence: evidence(raw),
    reading: count(raw.reading, '实修读数', 0, 300), inspect: null, ref: ref ?? null, addenda: [] };
  work.attempts.push(attempt);
  work.phase = 'test';
  return { case: work.id, reach: work.reach, attempt: work.attempts.length, evidence: attempt.evidence,
    credential: ref ?? null };
}

function supplement(state, raw, ref) {
  const work = member(state.cases, raw.id, '案卷');
  authorization(raw.actor, work.caretaker);
  const index = count(raw.attempt, '关联实修序号', 1, work.attempts.length);
  const target = work.attempts[index - 1];
  need(target, 'attempt', '找不到要补充的那次实修', 404);
  if (typeof raw.targetRef === 'string' && raw.targetRef.trim()) {
    need(/^[A-Za-z0-9-]{7,80}$/.test(raw.targetRef), 'credential', '目标实修凭据无效', 422);
    need(!target.ref || target.ref === raw.targetRef, 'link',
      '补证凭据与所选实修的首次办理编号不一致', 409, { attempt: index });
  }
  const day = count(raw.day, '补证现场日', work.opened, 730);
  let reading = null;
  if (raw.reading !== undefined && raw.reading !== null && raw.reading !== '') {
    reading = count(raw.reading, '补证读数', 0, 300);
  }
  const id = 'P' + String(state.nextSupplement++).padStart(4, '0');
  const record = {
    id, case: work.id, reach: work.reach, attempt: index, credential: ref ?? null,
    targetCredential: target.ref ?? raw.targetRef ?? null,
    actor: raw.actor, day, reading, evidence: evidence(raw),
    classification: 'addendum', status: 'pending', seq: state.revision + 1, review: null,
  };
  state.supplements[id] = record;
  target.addenda ??= [];
  target.addenda.push(id);
  // 补证只追加到同一次实修：不改动当时复验结论、案卷状态与通水约束。
  return { case: work.id, reach: work.reach, attempt: index, supplement: id,
    classification: 'addendum', status: 'pending', evidence: record.evidence, credential: ref ?? null };
}

function supplementReview(state, raw) {
  authorization(raw.actor, 'T1');
  const record = member(state.supplements, raw.id, '补证');
  need(record.status === 'pending', 'review', '该补证已经核验，不能重复结论', 409, { status: record.status });
  const decision = raw.decision;
  need(decision === 'accept' || decision === 'reject', 'result', '应选择采纳或不采纳补证', 422);
  const day = count(raw.day, '核验日', state.day, 730);
  record.status = decision === 'accept' ? 'accepted' : 'rejected';
  record.review = { actor: raw.actor, day, decision, evidence: evidence(raw), note: memo(raw.note, '核验说明') };
  return { supplement: record.id, case: record.case, status: record.status };
}

function verify(state, raw) {
  authorization(raw.actor, 'T1');
  const work = member(state.cases, raw.id, '案卷');
  phase(work, 'test');
  const attempt = work.attempts.at(-1);
  const reading = count(raw.reading, '复验水位', 0, 300);
  const obstruction = restrictions(state, work.reach).filter(row => row.id !== work.id);
  if (raw.pass === true) {
    need(reading >= 10, 'water', '复验水位不足，不能恢复', 409);
    need(!obstruction.length, 'upstream', '上游仍有受限案卷', 409, { blockers: obstruction });
  } else need(raw.pass === false, 'result', '应选择是否通过复验');
  attempt.inspect = { actor: raw.actor, day: raw.day, reading, evidence: evidence(raw), pass: raw.pass };
  work.phase = raw.pass ? 'closed' : 'assigned';
  if (raw.pass) work.verified = raw.day;
  return { case: work.id, reach: work.reach, phase: work.phase, evidence: attempt.inspect.evidence, reading };
}

function sample(state, raw) {
  authorization(raw.actor, 'C1');
  const manifest = draw(state, raw);
  state.samples[manifest.id] = manifest;
  state.nextSample++;
  return { sample: manifest.id, checksum: manifest.checksum, spots: manifest.sample.length };
}

const commands = { observe, assign, repair, verify, sample, supplement, 'supplement-review': supplementReview,
  check:decision, end:closeBook };

export function apply(input, raw, ref = null) {
  // 补证是迟到的追加依据：它指向稳定的案卷与实修序号，不依赖当前版本，
  // 因而镇岗复验期间离线积压的补证在联网后仍可按原案送达。
  if (raw.action !== 'supplement') requireVersion(raw, input);
  member(holders, raw.actor, '办理岗位');
  const action = member(commands, raw.action, '工作动作');
  const note = memo(raw.note, '办理说明');
  const lateAddendum = raw.action === 'supplement';
  const day = lateAddendum ? count(raw.day, '补证现场日', 0, 730)
    : count(raw.day, '现场日', input.day, 730);
  const state = structuredClone(input);
  const result = action(state, raw, ref);
  state.day = lateAddendum ? Math.max(input.day, day) : day;
  state.revision++;
  state.events.push({ seq: state.revision, actor: raw.actor, day, action: raw.action,
    label: journalLabels[raw.action], note, ...result });
  return { state, receipt: { revision: state.revision, action: raw.action, ...result } };
}
