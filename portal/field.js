import { action, counts, entry, field, formAction, jump, node, notice, panel, quantity } from './widgets.js';
import { facilityLog } from './field-check.js';
import { agendaView } from './agenda-view.js';
import { api, encode, load } from './client.js';
import { coverageTable, reportForm } from './observation.js';
import { enqueue, flushQueue, loadItems, queuePanel } from './outbox.js';

let supplementModulePromise;
function supplementModule() {
  supplementModulePromise ??= import('./supplement.js');
  return supplementModulePromise;
}

function repairs(model, send) {
  if (!model.work.length) return notice('本村没有在办案卷。');
  return model.work.map(row => {
    const detail = node('p', {}, row.id + ' · ' + row.label + ' · ' + row.checklist);
    if (row.phase !== 'assigned' || !row.scope) return panel(node('h3', {},row.name),detail);
    const go = action('提交实修','submit');
    const form = node('form', {}, field('实修日',quantity('day',model.day,model.day,730)),
      field('实修读数',quantity('reading',20,0,300)),
      field('实修依据',entry('evidence','',{ maxlength:120 })),
      field('实修说明',entry('note','',{ maxlength:120 })),go);
    formAction(form,go,data => send({ ...data, action:'repair', actor:model.actor, id:row.id,
      revision:model.revision, day:Number(data.day), reading:Number(data.reading) }));
    return panel(node('h3',{},row.name),detail,form);
  });
}

export async function showField(main, actor, signal) {
  const title = node('h1', {},'村级日巡');
  const version = node('p', { class:'quiet' });
  const content = node('div');
  const supplementSlot = node('div');
  const feedback = node('div',{ 'aria-live':'polite' });
  const recoverySlot = node('div');
  const queueSlot = node('div');
  const refresh = action('读取当前日巡');
  const shell = node('div',{ class:'patrol' }, title,version,feedback,recoverySlot,content,queueSlot,
    node('div',{ class:'actions' },refresh,jump('本岗巡查日历','/calendar?actor='+actor),jump('换巡查岗','/')));
  main.replaceChildren(shell);
  let tag;

  function renderQueue() {
    queueSlot.replaceChildren(queuePanel(loadItems(), { onRetry: () => void syncOutbox(), onChange: renderQueue }));
  }

  async function renderSupplement(result) {
    if (!result.mine || !result.mine.length) { supplementSlot.replaceChildren(); return; }
    try {
      const mod = await supplementModule();
      if (signal.aborted) return;
      const panel = mod.supplementPanels(result, commit);
      supplementSlot.replaceChildren(...(panel ? [panel] : []));
    } catch (error) {
      if (!signal.aborted) supplementSlot.replaceChildren(notice('补证面板未能加载，请读取当前日巡。', true));
    }
  }

  async function refreshRecovery() {
    try {
      const [sync, mod] = await Promise.all([load('field-sync?' + encode({ actor }), signal), supplementModule()]);
      if (signal.aborted) return;
      recoverySlot.replaceChildren(mod.recoveryBanner(sync));
    } catch (error) {
      if (!signal.aborted) recoverySlot.replaceChildren(notice(error.message,true));
    }
  }

  async function read(force = false) {
    const { result, etag } = await api('field/' + actor,
      { signal, headers: !force && tag ? { 'If-None-Match':tag } : {} });
    if (signal.aborted || !result) return;
    tag = etag;
    title.textContent = result.village + ' · 村级日巡';
    version.textContent = result.name + ' · 现场第 ' + result.day + ' 日';
    shell.dataset.revision = String(result.revision);
    content.replaceChildren(counts(result.totals), agendaView(result.agenda), panel(coverageTable(result.rows)),
      panel(node('h2',{}, '巡查登记'), reportForm(result,result.rows,result.actor,'daily',commit)),
      panel(node('h2',{}, '田间维修'),repairs(result,commit)),
      supplementSlot,
      facilityLog(result,signal));
    void renderSupplement(result);
  }

  async function syncOutbox() {
    const outcome = await flushQueue(renderQueue);
    renderQueue();
    if (signal.aborted || !outcome.sent.length) return outcome;
    const receipt = outcome.sent.at(-1).receipt;
    feedback.replaceChildren(notice('现场记录已交服务器 · 第 ' + receipt.revision + ' 版'
      + (receipt.case ? ' · ' + receipt.case : '')
      + (receipt.supplement ? ' · 补证 ' + receipt.supplement + ' 待核' : '')));
    await read(true);
    await refreshRecovery();
    return outcome;
  }

  function commit(body) {
    enqueue(body);
    renderQueue();
    return syncOutbox();
  }

  let onlineTimer;
  window.addEventListener('online', () => {
    clearTimeout(onlineTimer);
    onlineTimer = setTimeout(() => { void syncOutbox(); }, 600);
  });

  refresh.addEventListener('click', async () => {
    refresh.disabled = true;
    try {
      await read();
      void refreshRecovery();
    } catch (error) {
      if (!signal.aborted) feedback.prepend(notice('无法读取当前日巡，请检查连接。',true));
    } finally { refresh.disabled = false; }
  });

  renderQueue();
  await read();
  await syncOutbox();
}
