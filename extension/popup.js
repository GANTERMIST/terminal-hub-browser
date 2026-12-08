const byId = (id) => document.getElementById(id);
const toggle = byId('toggle');
let current;

function render(state) {
  current = state;
  byId('status-title').textContent = !state.enabled ? 'Управление приостановлено' : state.connected ? 'Браузер подключён к Codex' : 'Идёт подключение';
  byId('status-dot').dataset.mode = state.enabled && state.connected ? 'granted' : 'paired';
  byId('status-detail').textContent = !state.enabled ? 'Нажмите «Возобновить», когда понадобится доступ.' : state.notice || 'Вкладки, клики и ввод доступны автоматически.';
  toggle.textContent = state.enabled ? 'Приостановить' : 'Возобновить';
  toggle.disabled = false;
}

async function update(operation) {
  try {
    const response = await chrome.runtime.sendMessage({ operation });
    if (!response?.ok) throw new Error(response?.error || 'Расширение не ответило.');
    render(response.data);
  } catch (error) {
    byId('status-detail').textContent = error.message;
    toggle.disabled = false;
  }
}

toggle.addEventListener('click', () => {
  toggle.disabled = true;
  void update(current?.enabled ? 'pause' : 'resume');
});

chrome.runtime.onMessage.addListener((message) => {
  if (message?.type === 'browser-bridge-update') void update('view');
});
void update('view');

const updateButton = byId('update-extension');
const updateStatus = byId('update-status');
let awaitingApply = false;
updateStatus.textContent = 'Версия ' + chrome.runtime.getManifest().version;
updateButton.addEventListener('click', async () => {
  updateButton.disabled = true;
  updateStatus.textContent = awaitingApply ? 'Установка обновления…' : 'Проверка GitHub…';
  try {
    const response = await chrome.runtime.sendMessage({ operation: awaitingApply ? 'update-apply' : 'update-check' });
    if (!response?.ok) throw Error(response?.error || 'Нет ответа от локального сервера.');
    const data = response.data;
    if (awaitingApply) {
      updateStatus.textContent = 'Установлена версия ' + data.version + '. Перезапуск расширения…';
      setTimeout(() => chrome.runtime.reload(), 700);
      return;
    }
    if (data.changed) {
      awaitingApply = true;
      updateButton.textContent = 'Установить ' + data.latestVersion;
      updateStatus.textContent = data.currentVersion + ' → ' + data.latestVersion + ' · ' + data.commit.slice(0, 8);
    } else {
      updateStatus.textContent = 'Новых версий нет. Установлена ' + data.currentVersion;
    }
  } catch (error) {
    awaitingApply = false;
    updateButton.textContent = 'Обновить';
    updateStatus.textContent = error.message;
  } finally { updateButton.disabled = false; }
});

byId('file-settings').addEventListener('click',()=>chrome.runtime.openOptionsPage());
