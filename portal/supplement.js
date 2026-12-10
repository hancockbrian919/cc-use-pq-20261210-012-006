import { action, choose, entry, field, formAction, grid, node, notice, panel, quantity } from './widgets.js';

function attemptLabel(work, attempt) {
  const verdict = attempt.inspect
    ? (attempt.inspect.pass ? '复验通过' : '复验退回') + '（第 ' + attempt.inspect.day + ' 日）'
    : '待镇岗复验';
  return '第 ' + attempt.index + ' 次实修 · 第 ' + attempt.day + ' 日 · ' + verdict;
}

function supplementForm(work, attempt, send) {
  const go = action('提交补证', 'submit');
  const form = node('form', {},
    field('关联实修', choose('attempt',
      work.attempts.map(row => [String(row.index), attemptLabel(work, row)]), String(attempt.index))),
    field('补证现场日', quantity('day', attempt.day, 0, 730)),
    field('补证读数（厘米）', quantity('reading', attempt.reading ?? 20, 0, 300)),
    field('原始观察依据', entry('evidence', '', { maxlength: 120, placeholder: '补记田埂上未及登记的原始点位或读数' })),
    field('补证说明', entry('note', '', { maxlength: 120 })), go);
  formAction(form, go, values => send({
    ...values, action: 'supplement', actor: undefined, id: work.id,
    attempt: Number(values.attempt), day: Number(values.day), reading: Number(values.reading),
  }));
  // actor/revision 由调用方按当前工作台补齐，避免表单闭包持有旧岗位。
  return form;
}

function supplementList(work) {
  const rows = work.attempts.flatMap(attempt => attempt.supplements.map(row => [
    row.id, '第 ' + row.attempt + ' 次', '第 ' + row.day + ' 日', row.evidence,
    row.status === 'pending' ? '待核' : row.status === 'accepted' ? '镇岗已采纳' : '镇岗未采纳',
    row.credential ?? '—',
  ]));
  return rows.length ? grid('同次实修已补原始观察', ['补证号', '关联实修', '现场日', '原始依据', '核态', '凭据'], rows)
    : notice('该次实修尚无补登的原始观察。');
}

export function supplementPanels(model, send) {
  const mine = model.mine ?? [];
  if (!mine.length) return null;
  return panel(node('h2', {}, '补登同一次实修的原始观察'),
    node('p', { class: 'quiet' }, '补证按案卷与实修序号归到同一次实修；镇岗已做出的复验与通水结论不会被覆盖，补证先呈待核。'),
    ...mine.map(work => {
      const target = work.attempts.at(-1);
      const block = [
        node('h3', {}, work.id + ' · ' + work.name + ' · ' + work.label),
        node('p', {}, work.verified !== null && work.verified !== undefined
          ? '原案保留 · 第 ' + work.opened + ' 日首报 · 已按第 ' + work.verified + ' 日复验生效'
          : '原案保留 · 第 ' + work.opened + ' 日首报 · 当前 ' + work.label),
      ];
      if (target) block.push(supplementForm(work, target, values =>
        send({ ...values, actor: model.actor, revision: model.revision })));
      block.push(supplementList(work));
      return node('div', { class: 'supplement-case' }, ...block);
    }));
}

function resultLine(item) {
  if (!item.result) return node('p', {}, item.id + ' · ' + item.name + ' · ' + item.status + '（尚无生效复验）');
  const r = item.result;
  return node('p', {}, item.id + ' · ' + item.name + ' · ' + item.status
    + ' · 第 ' + r.attempt + ' 次实修复验' + (r.pass === undefined ? '' : r.pass ? '通过' : '退回')
    + '（第 ' + r.day + ' 日 · 水位 ' + r.reading + ' 厘米 · ' + r.evidence + '）');
}

export function recoveryBanner(sync) {
  const pending = sync.firstPending;
  const kids = [
    node('h2', {}, '联网识别 · 当前结果与首笔待核证据'),
    node('p', { class: 'quiet' }, '台账第 ' + sync.revision + ' 版 · 现场第 ' + sync.day + ' 日'),
    ...sync.cases.map(resultLine),
  ];
  if (pending) {
    kids.push(node('div', { class: 'pending-evidence', 'data-first-pending': pending.id },
      node('p', {}, node('strong', {}, '首笔待核证据：' + pending.id
        + ' · ' + pending.case + ' 第 ' + pending.attempt + ' 次实修的补充依据 · 第 ' + pending.day + ' 日')),
      node('p', {}, pending.evidence),
      node('p', { class: 'cred-line' }, '可查凭据 ',
        node('code', { class: 'cred', 'data-credential': pending.credential ?? '' }, pending.credential ?? '—')),
      node('p', { class: 'warning' }, '状态：待核 · 镇岗可凭该凭据查首次办理归属并核验补证。')));
  } else {
    kids.push(notice('当前没有待核补证；通水确认照已生效的复验继续，较旧说明不会另起维修。'));
  }
  return node('section', { class: 'panel recovery', 'data-recovery-ready': String(sync.revision) }, ...kids);
}
