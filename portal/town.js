import { action, choose, counts, entry, field, formAction, grid, jump, node, notice, panel, quantity } from './widgets.js';
import { coverageTable, reportForm } from './observation.js';
import { repairFilter } from './repair-filter.js';
import { encode, load, write } from './client.js';
import { holders } from '../inspection/network.js';

function dispatchForm(model, record, commit) {
  const go = action('安排维修','submit');
  const choices = model.roster.filter(row => row.village === record.village);
  const form = node('form', {},
    field('维修岗',choose('person',choices.map(({ id,name }) => [id,name]))),
    field('计划完修日',quantity('deadline',model.day+1,model.day,model.day+30)),
    field('派工说明',entry('note','',{ maxlength:120 })),go);
  formAction(form,go,data => commit({ ...data, id:record.id, action:'assign', actor:'T1',
    day:model.day, revision:model.revision, deadline:Number(data.deadline) }));
  return form;
}

function verifyForm(model, record, commit) {
  const go = action('确认复验','submit');
  const form = node('form', {},
    field('复验结果',choose('pass',[['yes','通水恢复'],['no','退回继续修']],'yes')),
    field('复验水位',quantity('reading',20,0,300)),
    field('复验依据',entry('evidence','',{maxlength:120})),
    field('复验说明',entry('note','',{maxlength:120})),go);
  formAction(form,go,data => commit({ ...data, id:record.id, action:'verify', actor:'T1',
    day:model.day, revision:model.revision, pass:data.pass === 'yes', reading:Number(data.reading) }));
  return form;
}

function coordination(model, commit) {
  const next = model.cases.filter(item => item.phase === 'new' || item.phase === 'test');
  if (!next.length) return panel(node('h2',{},'待镇岗核对'),notice('当前没有待派工或复验案卷。'));
  return panel(node('h2',{},'待镇岗核对'),
    next.map(item => node('details', {},
      node('summary',{},item.id + ' · ' + item.name + ' · ' + item.status),
      node('p',{},item.checklist),
      item.phase === 'new' ? dispatchForm(model,item,commit) : verifyForm(model,item,commit))));
}

function supplementReviewForm(model, rec, commit) {
  const go = action('核验补证','submit');
  const form = node('form', {},
    field('核验结论', choose('decision', [['accept','采纳为同次实修补充依据'],['reject','不采纳并留档']],'accept')),
    field('核验依据', entry('evidence','',{ maxlength:120 })),
    field('核验说明', entry('note','',{ maxlength:120 })), go);
  formAction(form,go,data => commit({ ...data, action:'supplement-review', actor:'T1', id:rec.id,
    day:model.day, revision:model.revision, decision:data.decision }));
  return form;
}

function supplementDesk(model, commit) {
  const pending = model.cases.flatMap(item => (item.supplements ?? [])
    .filter(rec => rec.status === 'pending').map(rec => ({ item, rec })));
  const history = model.cases.flatMap(item => (item.supplements ?? [])
    .filter(rec => rec.status !== 'pending').map(rec => ({ item, rec })));
  return panel(node('h2',{},'迟到补证 · 待核'),
    node('p',{ class:'quiet' }, '补证归到已复验的同一次实修，只作待核依据；不重开案卷、不改当时复验与通水结论。'),
    pending.length ? pending.map(({ item, rec }) => node('details', { open: true },
      node('summary', {}, rec.id + ' · ' + item.id + ' · ' + item.name + ' · 待核'),
      node('p', {}, '第 ' + rec.attempt + ' 次实修补充 · 现场第 ' + rec.day + ' 日 · ' + rec.evidence),
      node('p', { class:'cred-line' }, '办理凭据 ',
        node('code', { class:'cred', 'data-credential': rec.credential ?? '' }, rec.credential ?? '—')),
      supplementReviewForm(model, rec, commit)))
      : notice('当前没有待核的迟到补证。'),
    history.length ? grid('已核验补证', ['补证号','案卷','结论','核验日','核验依据'],
      history.map(({ rec }) => [rec.id, rec.case,
        rec.status === 'accepted' ? '已采纳' : '未采纳', rec.review?.day ?? '—', rec.review?.evidence ?? '—'])) : null);
}

function credentialCard(view) {
  const who = holders[view.first.actor];
  return node('div', { class:'cred-card', 'data-credential-view': view.ref },
    node('p', {}, node('strong', {}, '首次办理归属：' + view.ref)),
    node('p', {}, '岗位 ' + view.first.actor + (who ? ' · ' + who.name : '')
      + ' · 动作 ' + view.first.label + ' · 现场第 ' + (view.first.day ?? 0) + ' 日 · 第 ' + view.first.revision + ' 版受理'),
    node('p', { class:'quiet' }, '关联：' + (view.link?.kind ?? '—')
      + (view.link?.id ? ' ' + view.link.id : '') + (view.link?.case ? ' · 案卷 ' + view.link.case : '')
      + (view.link?.status ? ' · 补证状态 ' + view.link.status : '')
      + ' · 当前台账第 ' + view.current.revision + ' 版'));
}

function credentialDesk() {
  const ref = entry('ref', '', { maxlength: 80, placeholder: '粘贴手机首屏的办理凭据编号' });
  const out = node('div', { 'aria-live':'polite' });
  const go = action('查首次办理归属','submit');
  const form = node('form', {}, field('凭据编号', ref), go);
  formAction(form, go, async fields => {
    const value = fields.ref.trim();
    out.replaceChildren();
    try {
      const view = await load('credential?' + encode({ ref: value }));
      out.replaceChildren(credentialCard(view));
    } catch (error) {
      out.replaceChildren(notice(error.message, true));
    }
  });
  return panel(node('h2',{},'凭据首次归属查询'),
    node('p',{ class:'quiet' }, '同一凭据再次到达只回放首次回执；在此可查它首次由哪个岗位、哪一版受理。'),
    form, out);
}

export async function show(main, signal) {
  const feedback = node('div',{ 'aria-live':'polite' });
  async function update(report) {
    const model = await load('town',signal);
    if (signal.aborted) return;
    const region = node('div',{ 'data-town-revision':model.revision }, node('h1',{},'镇级月排与维修'),
      node('p',{class:'quiet'},'现场第 ' + model.day + ' 日'), feedback, counts(model.totals),
      panel(coverageTable(model.coverage)), panel(node('h2',{},'月排登记'),
        reportForm(model,model.coverage,'T1','monthly',commit)), repairFilter(model), coordination(model,commit),
      supplementDesk(model,commit), credentialDesk());
    const refresh = action('刷新镇级工作台');
    refresh.addEventListener('click', () => update().catch(error => feedback.replaceChildren(notice(error.message,true))));
    region.append(node('div',{ class:'actions' },refresh,jump('渠系协作与工作量','/coordination')));
    main.replaceChildren(region);
    if (report) feedback.replaceChildren(notice('办理已确认 · 第 ' + report.revision + ' 版'));
  }
  async function commit(body) {
    try { await update(await write(body)); }
    catch (error) {
      if (!signal.aborted) feedback.replaceChildren(notice(error.message,true));
    }
  }
  await update();
}
