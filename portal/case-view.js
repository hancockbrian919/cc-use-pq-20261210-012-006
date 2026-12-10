import { grid, jump, node, notice, panel } from './widgets.js';
import { load, encode } from './client.js';

const supplementStatus = { pending:'待核', accepted:'已采纳', rejected:'未采纳' };

function attempts(work) {
  if (!work.attempts.length) return notice('尚未有实修记录。');
  return grid('实际修复和复验', ['实修日','维修岗','实修依据','实修读数','复验结果','复验依据','实修凭据'],
    work.attempts.map(row => [row.day,row.actor,row.evidence,row.reading,
      row.inspect ? (row.inspect.pass ? '通过' : '退回') + ' · ' + row.inspect.reading + ' 厘米' : '待核',
      row.inspect?.evidence, row.ref ?? '—']));
}

function supplements(rows) {
  if (!rows.length) return panel(node('h2',{},'同次实修补证'), notice('没有迟到的补登原始观察。'));
  return panel(node('h2',{},'同次实修补证 · 待核留档'),
    grid('补登原始观察', ['补证号','关联实修','现场日','维修岗','原始依据','凭据','核态','镇岗核验'],
      rows.map(row => [row.id, '第 ' + row.attempt + ' 次', row.day, row.actor, row.evidence,
        node('code',{ class:'cred', 'data-credential': row.credential ?? '' }, row.credential ?? '—'),
        supplementStatus[row.status] ?? row.status,
        row.review ? supplementStatus[row.status] + ' · 第 ' + row.review.day + ' 日' : '—'])),
    node('p',{ class:'quiet' }, '补证只追加到对应实修；当时复验结论与通水状态不被覆盖。凭据可在镇级台查询首次办理归属。'));
}

export async function show(main, signal) {
  const id = new URLSearchParams(location.search).get('id') ?? '';
  const data = await load('case?' + encode({ id }), signal);
  if (signal.aborted) return;
  const { item } = data;
  const affected = grid('关联设施与当前受限', ['设施','村','当前受限案卷'],
    data.affected.map(row => [row.name,row.village,row.blockers.map(block => block.id).join('、') || '无']));
  const log = grid('案卷原据', ['版本','日期','岗位','动作','说明'],
    data.events.map(event => [event.seq,event.day,event.actor,event.label,event.note]));
  main.replaceChildren(node('h1',{},item.id + ' · ' + item.name),
    panel(node('p',{},item.village + ' · ' + item.issueLabel + ' · ' + item.status),
      node('p',{},'首报第 ' + item.opened + ' 日 · ' + item.firstEvidence),
      item.deadline !== null ? node('p',{},'计划完修第 ' + item.deadline + ' 日') : null,
      item.verified !== null && item.verified !== undefined ? node('p',{},'生效复验 · 第 ' + item.verified + ' 日 · 通水确认照此继续') : null,
      data.live.length ? notice('另有上游故障仍在办：' + data.live.map(row => row.id).join('、'),true) : null),
    panel(affected),panel(attempts(item)),supplements(data.supplements),panel(log),
    jump('返回镇级工作台','/town'));
}
