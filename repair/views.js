import { chain, clocks, holders, indexed, issues, journalLabels, verdicts } from '../inspection/network.js';
import { agenda } from '../inspection/agenda.js';
import { quarter } from '../inspection/quarter.js';
import { breakdown, overview, restrictions } from '../inspection/status.js';
import { count, member, need } from './rules.js';

export function supplementBrief(row) {
  return { id: row.id, case: row.case, attempt: row.attempt, credential: row.credential ?? null,
    targetCredential: row.targetCredential ?? null, actor: row.actor, day: row.day, reading: row.reading,
    evidence: row.evidence, classification: row.classification, status: row.status, seq: row.seq,
    review: row.review ? { actor: row.review.actor, day: row.review.day, decision: row.review.decision } : null };
}
function supplementsOf(state, id) {
  return Object.values(state.supplements).filter(row => row.case === id)
    .sort((a, b) => a.seq - b.seq).map(supplementBrief);
}
function caseCard(work, day, state = null) {
  const supplements = state ? supplementsOf(state, work.id) : [];
  return { ...work, name: indexed[work.reach].name, village: indexed[work.reach].village,
    issueLabel: issues[work.issue].label, checklist: issues[work.issue].needs, status: verdicts[work.phase],
    late: work.phase !== 'closed' && work.deadline !== null && day > work.deadline,
    supplements, pendingCount: supplements.filter(row => row.status === 'pending').length };
}

export function patrol(state, actor, day = state.day) {
  const { village, name } = member(holders, actor, '巡查人');
  need(village, 'scope', '请选择村级巡查人', 403);
  count(day, '查看日期', state.day, 730);
  const rows = overview(state, village, 'daily', day);
  const needsWork = Object.values(state.cases).filter(work =>
    indexed[work.reach].village === village && work.phase !== 'closed');
  const mine = Object.values(state.cases)
    .filter(work => indexed[work.reach].village === village && work.caretaker === actor)
    .sort((a, b) => String(b.opened).localeCompare(String(a.opened)) || a.id.localeCompare(b.id))
    .map(work => ({
      id: work.id, reach: work.reach, name: indexed[work.reach].name, issue: work.issue,
      phase: work.phase, label: verdicts[work.phase], opened: work.opened, verified: work.verified,
      attempts: work.attempts.map((attempt, i) => ({
        index: i + 1, day: attempt.day, reading: attempt.reading, evidence: attempt.evidence,
        credential: attempt.ref ?? null,
        inspect: attempt.inspect ? { actor: attempt.inspect.actor, day: attempt.inspect.day,
          reading: attempt.inspect.reading, evidence: attempt.inspect.evidence, pass: attempt.inspect.pass } : null,
        supplements: (attempt.addenda ?? []).map(id => supplementBrief(state.supplements[id])).filter(Boolean),
      })),
    }));
  const pending = Object.values(state.supplements)
    .filter(row => row.status === 'pending' && mine.some(work => work.id === row.case))
    .sort((a, b) => a.seq - b.seq);
  return {
    revision: state.revision, day, village, name, actor, level: clocks.daily.name,
    rows: rows.map(row => ({ reach: row.id, name: row.name, kind: row.kind, state: row.state,
      current: row.current && { day: row.current.day, finding: row.current.finding, reading: row.current.reading },
      blockers: row.blockers.map(b => indexed[b.reach].name) })),
    totals: breakdown(rows), agenda:agenda(state,actor,day),
    work: needsWork.map(work => ({ id: work.id, phase: work.phase, label: verdicts[work.phase],
      name: indexed[work.reach].name, scope: work.caretaker === actor, checklist: issues[work.issue].needs })),
    mine, firstPending: pending[0] ? supplementBrief(pending[0]) : null, pendingCount: pending.length,
  };
}

export function fieldSync(state, actor) {
  const { village } = member(holders, actor, '岗位');
  need(village, 'scope', '请选择村级岗位', 403);
  const mine = Object.values(state.cases)
    .filter(work => indexed[work.reach].village === village && work.caretaker === actor);
  const cases = mine.map(work => {
    const verifiedAttempt = work.attempts.map((attempt, index) => ({ attempt, index }))
      .filter(row => row.attempt.inspect && row.attempt.inspect.pass).at(-1);
    return { id: work.id, reach: work.reach, name: indexed[work.reach].name, phase: work.phase,
      status: verdicts[work.phase], verified: work.verified,
      result: verifiedAttempt ? { attempt: verifiedAttempt.index + 1, pass: verifiedAttempt.attempt.inspect.pass,
        day: verifiedAttempt.attempt.inspect.day,
        reading: verifiedAttempt.attempt.inspect.reading, evidence: verifiedAttempt.attempt.inspect.evidence,
        actor: verifiedAttempt.attempt.inspect.actor } : null };
  });
  const pending = Object.values(state.supplements)
    .filter(row => row.status === 'pending' && mine.some(work => work.id === row.case))
    .sort((a, b) => a.seq - b.seq);
  return { revision: state.revision, day: state.day, actor, cases,
    firstPending: pending[0] ? supplementBrief(pending[0]) : null, pendingCount: pending.length };
}

export function credentialView(row, state) {
  const { ref, request, result } = row;
  let link = null;
  if (result.action === 'supplement') {
    const record = state.supplements[result.supplement];
    link = { kind: 'supplement', id: result.supplement, case: result.case, attempt: result.attempt,
      status: record?.status ?? null };
  } else if (result.action === 'repair') {
    link = { kind: 'repair', case: result.case, attempt: result.attempt,
      phase: state.cases[result.case]?.phase ?? null };
  } else if (result.action === 'observe') {
    link = { kind: 'observe', case: result.case ?? null };
  } else {
    link = { kind: result.action, case: result.case ?? null };
  }
  return {
    ref,
    first: { actor: request.actor, action: request.action, label: journalLabels[request.action] ?? request.action,
      day: request.day ?? null, revision: result.revision },
    receipt: result,
    link,
    current: { revision: state.revision, day: state.day },
  };
}

export function town(state, day = state.day) {
  count(day, '查看日期', state.day, 730);
  const coverage = overview(state, null, 'monthly', day);
  const cases = Object.values(state.cases).map(work => caseCard(work, day, state));
  return {
    revision: state.revision, day, coverage, totals: breakdown(coverage), cases,
    roster: Object.entries(holders).filter(([,user]) => user.village)
      .map(([id, user]) => ({ id, ...user })),
  };
}

export function caseDetails(state, id) {
  const item = caseCard(member(state.cases, id, '案卷'), state.day, state);
  const live = restrictions(state, item.reach).filter(b => b.id !== id);
  const affected = overview(state, null, 'daily', state.day).filter(row =>
    row.id === item.reach || (issues[item.issue].interrupts && chain(row.id).includes(item.reach)));
  return { revision: state.revision, day: state.day, item, live, affected,
    supplements: supplementsOf(state, id),
    events: state.events.filter(e => e.case === id) };
}

export function manifest(state, id, detailed = false) {
  const book = member(state.samples, id, '抽查册');
  if (!detailed) return { ...book, review:quarter(state,book) };
  const details = book.sample.map(spot => {
    const observation = spot.observed && state.events.find(event => event.seq === spot.observed);
    const blocked = spot.basis.map(id => state.events.find(event => event.case === id && event.action === 'observe'));
    return { ...spot, observation, blocked };
  });
  return { ...book, details, review:quarter(state,book) };
}

export function catalogs(state) {
  return Object.values(state.samples).reverse().map(({ id, day, depth, revision, checksum, sample, population }) =>
    ({ id, day, depth, revision, checksum, count: sample.length, population: population.length }));
}

export function events(state, options) {
  const version = count(options.version ?? state.revision, '证据版本', 0, state.revision);
  const cursor = count(options.after ?? 0, '起始记录', 0, version);
  const take = count(options.take ?? 16, '每页条数', 1, 60);
  const id = options.reach ? member(indexed, options.reach, '设施').id : null;
  const records = state.events.filter(row => row.seq > cursor && row.seq <= version && (!id || row.reach === id));
  const page = records.slice(0, take);
  return { version, reach: id, page, next: records.length > take ? page.at(-1).seq : null };
}

function cell(value) {
  const text = String(value ?? '');
  const safe = typeof value === 'string' && /^\s*[=+@-]/.test(text) ? "'" + text : text;
  return '"' + safe.replaceAll('"','""') + '"';
}

export function download(state, id) {
  const book = manifest(state, id, true);
  const rows = [
    ['册号',book.id,'冻结版本',book.revision,'母体',book.population.join(' '),'摘要',book.checksum],
    ['设施','村','抽查原因','月排状态','原观察版本','受限案卷','现场依据'],
    ...book.details.map(spot => [spot.name,spot.village,spot.reason,spot.coverage,spot.observed,
      spot.basis.join(' '),spot.observation?.evidence ?? '']),
  ];
  return '\ufeff' + rows.map(row => row.map(cell).join(',')).join('\r\n') + '\r\n';
}

export function fieldHistory(state,options) {
  const actor = options.actor;
  const { village } = member(holders,actor,'巡查岗');
  const reach = member(indexed,options.reach,'设施');
  need(village === reach.village,'scope','仅能读取本岗设施原据',403);
  const version = count(options.version ?? state.revision,'证据版本',0,state.revision);
  const page = state.events.filter(row => row.seq <= version && row.actor === actor
    && row.reach === reach.id && row.action === 'observe').slice(-8).reverse();
  return { version,reach:reach.id,page };
}
