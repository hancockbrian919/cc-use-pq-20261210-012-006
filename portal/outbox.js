import { action, node, notice, panel } from './widgets.js';
import { load, write } from './client.js';
import { holders, journalLabels } from '../inspection/network.js';

const KEY = 'canal.outbox.v1';

export function loadItems() {
  try {
    const list = JSON.parse(localStorage.getItem(KEY) || '[]');
    return Array.isArray(list) ? list : [];
  } catch {
    return [];
  }
}
function persist(items) {
  try { localStorage.setItem(KEY, JSON.stringify(items)); } catch { /* 隐私模式等场景退化为当页队列 */ }
}
export function enqueue(body) {
  const item = { id: crypto.randomUUID(), body, at: Date.now(), state: 'new', receipt: null, error: null };
  const items = loadItems();
  items.push(item);
  persist(items);
  return item;
}
export function dismissItem(id) {
  persist(loadItems().filter(item => item.id !== id));
}
function patch(id, changes) {
  const items = loadItems();
  const index = items.findIndex(item => item.id === id);
  if (index >= 0) {
    items[index] = { ...items[index], ...changes };
    persist(items);
  }
  return items;
}

let chain = Promise.resolve();
export function flushQueue(onChange) {
  const job = chain.then(() => runPass(onChange));
  chain = job.catch(() => {});
  return job;
}
async function runPass(onChange) {
  const sent = [];
  for (const item of loadItems()) {
    if (item.state === 'sent' || item.state === 'failed') continue;
    patch(item.id, { state: 'sending', error: null });
    onChange?.();
    try {
      const receipt = await write(item.body, item.id);
      patch(item.id, { state: 'sent', receipt, error: null });
      sent.push({ id: item.id, receipt });
    } catch (error) {
      const retryable = error instanceof TypeError;
      patch(item.id, {
        state: retryable ? 'queued' : 'failed',
        error: { message: error.message, code: error.code ?? null, status: error.status ?? null },
      });
    }
    onChange?.();
  }
  return { sent };
}

const stateText = { new: '本机已记录 · 待交', sending: '正在交回…', queued: '连接中断 · 可重试',
  sent: '已交服务器 · 凭据生效', failed: '服务器未受理' };

function credentialCard(view) {
  const who = holders[view.first.actor];
  const rows = [
    ['首次办理岗位', view.first.actor + (who ? ' · ' + who.name : '')],
    ['首次动作', view.first.label],
    ['现场日', '第 ' + (view.first.day ?? 0) + ' 日'],
    ['首次受理版次', '第 ' + view.first.revision + ' 版'],
    ['当前归属', view.link ? (view.link.kind + (view.link.id ? ' ' + view.link.id : '')
      + (view.link.case ? ' · 案卷 ' + view.link.case : '') + (view.link.status ? ' · ' + view.link.status : '')) : '—'],
  ];
  return node('div', { class: 'cred-card', role: 'status' },
    node('p', {}, node('strong', {}, '首次办理归属已查到')),
    ...rows.map(([label, value]) => node('p', { class: 'cred-row' },
      node('span', { class: 'quiet' }, label + '：'), String(value))));
}

async function lookup(item, button) {
  button.disabled = true;
  const out = button.closest('.queue-item')?.querySelector('[data-cred-out]');
  try {
    const view = await load('credential?ref=' + encodeURIComponent(item.id));
    if (out) out.replaceChildren(credentialCard(view));
  } catch (error) {
    if (out) out.replaceChildren(notice(error.message, true));
  } finally {
    button.disabled = false;
  }
}

function queueItem(item, hooks) {
  const label = journalLabels[item.body.action] ?? item.body.action;
  const kids = [
    node('p', {}, node('strong', {}, label + ' · ' + stateText[item.state])),
    node('p', { class: 'cred-line' }, '办理凭据 ',
      node('code', { class: 'cred', 'data-credential': item.id, title: '镇岗可凭此编号查询首次办理归属' }, item.id)),
  ];
  if (item.receipt) {
    const receipt = item.receipt;
    let summary = '首次受理 · 第 ' + receipt.revision + ' 版';
    if (receipt.action === 'supplement') {
      summary += ' · 补证 ' + receipt.supplement + ' · 已判定为同次实修补充 · '
        + (receipt.status === 'pending' ? '待核' : receipt.status);
    } else if (receipt.case) {
      summary += ' · 案卷 ' + receipt.case + (receipt.attempt ? ' · 第 ' + receipt.attempt + ' 次实修' : '');
    }
    kids.push(node('p', { class: 'notice' }, summary));
  }
  if (item.error) kids.push(node('p', { class: 'warning', role: 'alert' }, item.error.message));
  const actions = node('div', { class: 'actions' });
  if (item.state === 'queued') {
    const retry = action('重试原登记');
    retry.addEventListener('click', () => hooks.onRetry?.());
    actions.append(retry);
  }
  if (item.state === 'sent') {
    const look = action('查首次归属');
    look.addEventListener('click', () => lookup(item, look));
    actions.append(look);
  }
  if (item.state === 'failed') {
    const drop = action('移除该记录');
    drop.addEventListener('click', () => { dismissItem(item.id); hooks.onChange?.(); });
    actions.append(drop);
  }
  if (actions.children.length) kids.push(actions);
  kids.push(node('div', { 'data-cred-out': '' }));
  return node('div', { class: 'queue-item', 'data-queue-id': item.id }, ...kids);
}

export function queuePanel(items, hooks) {
  return panel(node('h2', {}, '失联记录 · 本机待交凭据'),
    node('p', { class: 'quiet' }, '断网时填写的记录先保存在本设备；关闭页面或重开后仍可交回。相同凭据重复到达只认首次办理。'),
    node('div', { class: 'queue-list', 'aria-live': 'polite' },
      items.length ? items.map(item => queueItem(item, hooks))
        : notice('本机没有待交记录；每次办理都会生成可交镇岗核查的凭据。')));
}
