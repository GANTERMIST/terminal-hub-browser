import { extraTools } from './extra-rules.mjs';
import { executeExtra, rememberSnapshot, recordCommand } from './features.mjs';
import { hostName, isId, isTabId, pageUrl, validCommand, wireVersion } from './rules.mjs';

const retryAlarm = 'native-reconnect';
const pageChannel = 'my-codex-browser-page-1.4';
let connection = null;
let enabled = true;
let connected = false;
let notice = 'Подключение к локальному мосту…';
let queue = Promise.resolve();
let retryDelay = 1000;
let retryTimer;
const ready = chrome.storage.local.get('paused').then((settings) => { enabled = settings.paused !== true; });

function serial(action) {
  const task = queue.then(() => ready).then(action);
  queue = task.catch(() => {});
  return task;
}

function publish() {
  void chrome.action.setBadgeText({ text: !enabled ? 'Ⅱ' : connected ? 'ON' : '…' }).catch(() => {});
  void chrome.action.setBadgeBackgroundColor({ color: enabled && connected ? '#176965' : '#785f37' }).catch(() => {});
  void chrome.runtime.sendMessage({ type: 'browser-bridge-update' }).catch(() => {});
}

function retry() {
  clearTimeout(retryTimer);
  retryTimer = setTimeout(connect, retryDelay);
  retryDelay = Math.min(retryDelay * 2, 30_000);
  void chrome.alarms.create(retryAlarm, { delayInMinutes: 0.5 });
}

function connect() {
  if (connection || chrome.extension.inIncognitoContext) return;
  let port;
  try {
    port = chrome.runtime.connectNative(hostName);
  } catch {
    notice = 'Ожидание локального моста. Повторю подключение автоматически.';
    retry();
    publish();
    return;
  }
  const current = { port, id: crypto.randomUUID(), target: null, tabId: null };
  connection = current;
  port.onDisconnect.addListener(() => {
    const reason = chrome.runtime.lastError?.message;
    if (connection !== current) return;
    current.claim?.resolve(false);
    current.update?.finish({ ok: false, error: 'Native host disconnected' });
    connection = null;
    connected = false;
    notice = reason ? 'Ожидание локального моста. Проверьте установку, если статус сохраняется.' : 'Восстанавливаю соединение…';
    publish();
    retry();
  });
  port.onMessage.addListener((message) => {
    if (connection !== current || message?.version !== wireVersion) return;
    if (message.type === 'update-result' && current.update?.id === message.id) {
      current.update.finish({ ok: message.ok, data: message.data, error: message.error });
      return;
    }
    if(message.type==='cancel'&&isId(message.id)){
      if(current.activeCommandId===message.id)current.cancelledCommandId=message.id;
      if(current.claim?.id===message.id)current.claim.resolve(false);
      return;
    }
    if (message.type === 'ready') {
      connected = true;
      retryDelay = 1000;
      clearTimeout(retryTimer);
      void chrome.alarms.clear(retryAlarm);
      notice = '';
      publish();
    } else if (message.type === 'claim' && current.claim?.id === message.id) {
      current.claim.resolve(message.accepted === true);
    } else if (message.type === 'command') {
      void serial(() => processCommand(current, message.command)).catch(() => {});
    }
  });
  void serial(async () => {
    if (connection !== current) return;
    const tab = (await chrome.tabs.query({ active: true, lastFocusedWindow: true }))[0];
    if (tab && !tab.incognito && pageUrl(tab.url) && isTabId(tab.id)) current.tabId = tab.id;
    if (connection === current) port.postMessage({ type: 'state', version: wireVersion, enabled });
  }).catch(() => { if (connection === current) port.disconnect(); });
}

function checkTime(current, command) {
  if (!enabled || connection !== current || !connected) throw new Error('Управление приостановлено.');
  if(current.cancelledCommandId===command.id)throw Error('Command cancelled.');
  if (Date.now() >= command.until) throw new Error('Срок выполнения команды истёк.');
  return command.until;
}

function getTab(id) {
  return chrome.tabs.get(id).catch(() => { throw new Error('Вкладка больше не открыта. Вызовите browser_tabs.'); });
}

function isLoading(tab) {
  return tab.status === 'loading' || Boolean(tab.pendingUrl && tab.pendingUrl !== tab.url);
}

function waitForLoadedTab(tabId, until) {
  return new Promise((resolve, reject) => {
    function finish(error, tab) {
      clearTimeout(timer);
      chrome.tabs.onUpdated.removeListener(onUpdated);
      chrome.tabs.onRemoved.removeListener(onRemoved);
      chrome.tabs.onReplaced.removeListener(onReplaced);
      if (error) reject(error);
      else resolve(tab);
    }
    function check(tab) {
      if (!isLoading(tab)) finish(null, tab);
    }
    function onUpdated(id, _change, tab) {
      if (id === tabId) check(tab);
    }
    function onRemoved(id) {
      if (id === tabId) finish(new Error('Вкладка больше не открыта. Вызовите browser_tabs.'));
    }
    function onReplaced(_addedId, removedId) {
      onRemoved(removedId);
    }
    const timer = setTimeout(() => finish(new Error('Вкладка ещё загружается. Повторите запрос после загрузки.')), Math.max(0, until - Date.now()));
    chrome.tabs.onUpdated.addListener(onUpdated);
    chrome.tabs.onRemoved.addListener(onRemoved);
    chrome.tabs.onReplaced.addListener(onReplaced);
    void getTab(tabId).then(check, (error) => finish(error));
  });
}

function publicAddress(url) {
  return (url.origin + url.pathname).slice(0, 600);
}

function tabData(tab, current) {
  const url = pageUrl(tab.url);
  if (!url || tab.incognito || !isTabId(tab.id)) return null;
  return {
    tab_id: tab.id, title: (tab.title || url.host).slice(0, 160), url: publicAddress(url),
    active: tab.active, selected: tab.id === current.tabId, loading: tab.status === 'loading',
  };
}

function select(current, tabId) {
  if (current.tabId !== tabId) current.target = null;
  current.tabId = tabId;
  publish();
}

async function callPage(current, target, operation, command, args = {}) {
  const until = Math.min(checkTime(current, command), Date.now() + 3500);
  let timer;
  try {
    const result = await Promise.race([
      chrome.tabs.sendMessage(target.tabId, {
        channel: pageChannel, operation, grantId: current.id, href: target.href, until, ...args,
      }, { documentId: target.documentId }),
      new Promise((resolve, reject) => {
        timer = setTimeout(() => reject(new Error('Страница не ответила. Проверьте её перед повтором команды.')), Math.max(0, until - Date.now()));
      }),
    ]);
    if (result?.ok !== true) throw new Error(result?.error || 'Нет ответа от выбранной страницы.');
    return result.data;
  } finally {
    clearTimeout(timer);
  }
}

async function getTarget(current, command) {
  if (!current.tabId) {
    const [active] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
    if (active && tabData(active, current)) select(current, active.id);
  }
  if (!current.tabId) throw new Error('Нет выбранной вкладки. Используйте browser_switch_tab или browser_open_tab.');
  const tab = await waitForLoadedTab(current.tabId, Math.min(checkTime(current, command), Date.now() + 4000));
  checkTime(current, command);
  if (current.tabId !== tab.id) throw new Error('Выбранная вкладка изменилась. Вызовите browser_tabs.');
  if (tab.incognito || !pageUrl(tab.url)) throw new Error('Для этой вкладки доступно только обычное веб-содержимое HTTP/HTTPS.');
  if (current.target?.tabId === tab.id && current.target.href === tab.url) return current.target;
  current.target = null;
  checkTime(current, command);
  let documentId;
  try {
    const [mainFrame] = await chrome.scripting.executeScript({ target: { tabId: tab.id, frameIds: [0] }, world: 'ISOLATED', files: ['page.js'] });
    documentId = mainFrame?.documentId;
  } catch {
    throw new Error('Браузер запретил доступ к содержимому этой страницы.');
  }
  if (!documentId) throw new Error('Браузер не вернул идентификатор страницы.');
  const target = { tabId: tab.id, href: tab.url, documentId };
  await callPage(current, target, 'bind', command);
  const latest = await getTab(tab.id);
  if (current.tabId !== tab.id || latest.url !== tab.url || isLoading(latest)) {
    throw new Error('Страница изменилась. Повторите запрос после загрузки.');
  }
  checkTime(current, command);
  current.target = target;
  return target;
}

async function readHistory(current, command) {
  const { args } = command;
  const endTime = args.end_ms ?? Date.now();
  const startTime = args.start_ms ?? Math.max(0, endTime - 7 * 24 * 60 * 60 * 1000);
  if (startTime >= endTime) throw new Error('Начало периода должно быть раньше конца.');
  const visits = await chrome.history.search({
    text: args.query?.trim() ?? '', startTime, endTime, maxResults: args.limit ?? 20,
  });
  checkTime(current, command);
  const id = crypto.randomUUID();
  const urls = new Map();
  const items = visits.flatMap((visit) => {
    const url = pageUrl(visit.url);
    if (!url) return [];
    const ref = 'h' + (urls.size + 1);
    urls.set(ref, visit.url);
    return [{
      ref,
      title: (visit.title || url.host).slice(0, 160),
      url: publicAddress(url),
      last_visit_at: Number.isFinite(visit.lastVisitTime) ? new Date(visit.lastVisitTime).toISOString() : null,
    }];
  });
  current.history = { id, urls };
  return { history_id: id, start_ms: startTime, end_ms: endTime, items };
}

async function deleteHistory(current, command) {
  const { op, args } = command;
  checkTime(current, command);
  if (op === 'clear_history') {
    current.history = null;
    await chrome.history.deleteRange({ startTime: args.start_ms, endTime: args.end_ms });
    return { status: 'deleted', start_ms: args.start_ms, end_ms: args.end_ms };
  }
  const history = current.history;
  const url = history?.id === args.history_id && history.urls.get(args.ref);
  if (!url) throw new Error('Запись устарела. Снова вызовите browser_history.');
  history.urls.delete(args.ref);
  await chrome.history.deleteUrl({ url });
  return { status: 'deleted', url: publicAddress(new URL(url)) };
}

async function run(current, command) {
  const { op, args } = command;
  if (Object.hasOwn(extraTools,op)) return executeExtra({checkTime,getTab,tabData,isLoading,getTarget,callPage,run},current,command);
  if (op === 'history') return readHistory(current, command);
  if (op === 'delete_history' || op === 'clear_history') return deleteHistory(current, command);
  if (op === 'tabs') {
    const query = args.query?.trim().toLowerCase();
    const tabs = (await chrome.tabs.query({ windowType: 'normal' })).map((tab) => tabData(tab, current))
      .filter((tab) => tab && (!query || tab.title.toLowerCase().includes(query) || tab.url.toLowerCase().includes(query)));
    tabs.sort((first, second) => Number(second.selected) - Number(first.selected) || Number(second.active) - Number(first.active));
    const offset = args.offset ?? 0;
    const next = offset + 60;
    return { tabs: tabs.slice(offset, next), total: tabs.length, next_offset: next < tabs.length ? next : null };
  }
  if (op === 'open_tab') {
    const window = await chrome.windows.getLastFocused({ windowTypes: ['normal'] });
    if (window.incognito) throw new Error('Сначала откройте обычное окно браузера.');
    checkTime(current, command);
    const tab = await chrome.tabs.create({ windowId: window.id, url: pageUrl(args.url).href, active: true });
    select(current, tab.id);
    return { tab_id: tab.id, selected: true, status: 'opened', message: 'browser_snapshot и browser_read недолго ждут загрузки страницы.' };
  }
  if (op === 'switch_tab') {
    const tab = await getTab(args.tab_id);
    if (!tabData(tab, current)) throw new Error('Выберите обычную вкладку HTTP/HTTPS из browser_tabs.');
    checkTime(current, command);
    await chrome.tabs.update(tab.id, { active: true });
    select(current, tab.id);
    if (enabled && connection === current && Date.now() < command.until) {
      await chrome.windows.update(tab.windowId, { focused: true }).catch(() => {});
    }
    return { tab_id: tab.id, selected: true, status: 'selected' };
  }
  if (op === 'click' || op === 'fill') {
    const target = current.target;
    if (!target) throw new Error('Нет свежего снимка выбранной вкладки. Вызовите browser_snapshot.');
    const tab = await getTab(target.tabId);
    if (current.target !== target || tab.url !== target.href || isLoading(tab)) {
      throw new Error('Страница изменилась. Получите новый browser_snapshot.');
    }
    return { ...await callPage(current, target, op, command, { params: args }), tab_id: target.tabId };
  }
  const target = await getTarget(current, command);
  const pageArgs = op === 'snapshot' ? { snapshotId: crypto.randomUUID() } : { params: args };
  const result = await callPage(current, target, op, command, pageArgs);
  if(op==='snapshot') rememberSnapshot(current,target,result);
  return { ...result, tab_id: target.tabId };
}

async function processCommand(current, command) {
  if (!isId(command?.id)) return;
  let result;
  const started=Date.now();
  current.activeCommandId=command.id;
  try {
    checkTime(current, command);
    if (!Number.isFinite(command.until) || command.op === 'status' || !validCommand(command.op, command.args)) {
      throw new Error('Недопустимая команда моста.');
    }
    const accepted = await new Promise((resolve) => {
      const timer = setTimeout(() => resolve(false), Math.max(0, Math.min(2500, command.until - Date.now())));
      current.claim = { id: command.id, resolve: (value) => { clearTimeout(timer); resolve(value); } };
      current.port.postMessage({ type: 'claim', id: command.id, version: wireVersion });
    });
    current.claim = null;
    if (!accepted) throw new Error('Клиент завершил или отменил команду.');
    checkTime(current, command);
    result = { ok: true, data: await run(current, command) };
  } catch (error) {
    result = { ok: false, error: error.message.slice(0, 600) };
  }
  current.activeCommandId=null;
  if(current.cancelledCommandId===command.id)current.cancelledCommandId=null;
  recordCommand(command.op,started,result.ok);
  if (connection === current) current.port.postMessage({ type: 'result', version: wireVersion, id: command.id, result });
}

function view() {
  return { enabled, connected, notice };
}

function requestUpdate(operation) {
  const current = connection;
  if (!connected || !current) return Promise.resolve({ ok: false, error: 'Native host is not connected' });
  if (current.update) return Promise.resolve({ ok: false, error: 'Update request already running' });
  return new Promise(resolve => {
    const id = crypto.randomUUID();
    let timer;
    const finish = result => {
      clearTimeout(timer);
      if (current.update?.id === id) current.update = null;
      resolve(result);
    };
    current.update = { id, finish };
    timer = setTimeout(() => finish({ ok: false, error: 'Update timed out. Check the installed version before retrying.' }), 60000);
    try { current.port.postMessage({ type: operation, id, version: wireVersion }); }
    catch (error) { finish({ ok: false, error: error.message }); }
  });
}

chrome.runtime.onMessage.addListener((message, sender, respond) => {
  if (sender.id !== chrome.runtime.id || sender.url !== chrome.runtime.getURL('popup.html')) return false;
  if (['update-check', 'update-apply', 'update-cancel'].includes(message?.operation)) {
    void requestUpdate(message.operation).then(respond);
    return true;
  }
  if (!['view', 'pause', 'resume'].includes(message?.operation)) return false;
  if (message.operation === 'pause') {
    enabled = false;
    connection?.claim?.resolve(false);
  }
  void serial(async () => {
    if (message.operation !== 'view') {
      enabled = message.operation === 'resume';
      await chrome.storage.local.set({ paused: !enabled });
      if (connection) {
        connection.target = null;
        connection.history = null;
        connection.id = crypto.randomUUID();
        connection.port.postMessage({ type: 'state', version: wireVersion, enabled });
      }
      publish();
    }
    connect();
    respond({ ok: true, data: view() });
  }).catch((error) => respond({ ok: false, error: error.message }));
  return true;
});

function onTabChanged(tabId, removed = false) {
  const current = connection;
  if (current?.tabId !== tabId) return;
  current.target = null;
  if (removed) select(current, null);
}

chrome.tabs.onUpdated.addListener((tabId, change) => {
  if (change.status === 'loading' || change.url !== undefined) onTabChanged(tabId);
});
chrome.tabs.onRemoved.addListener((tabId) => onTabChanged(tabId, true));
chrome.tabs.onReplaced.addListener((addedId, removedId) => onTabChanged(removedId, true));
chrome.alarms.onAlarm.addListener((alarm) => { if (alarm.name === retryAlarm) connect(); });
chrome.runtime.onInstalled.addListener(() => { void ready.then(connect); });
chrome.runtime.onStartup.addListener(() => { void ready.then(connect); });
void ready.then(connect).catch(() => {});
