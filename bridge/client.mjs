import { UPLOAD_DEADLINE_MS } from '../extension/extra-rules.mjs';
import { spawn } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { createConnection } from 'node:net';
import { basename, isAbsolute, join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { clientTokenPath, frame, isToken, pipeFor, projectDirectory, readFrames, wireVersion } from './protocol.mjs';

async function contact(operation, args, signal) {
  const local = JSON.parse(await readFile(clientTokenPath, 'utf8'));
  if (!isToken(local.token) || local.version !== wireVersion) throw new Error('Мост запускается.');
  return new Promise((resolve, reject) => {
    const socket = createConnection(pipeFor(local.token));
    const abort = () => socket.destroy(new Error('Запрос отменён.'));
    if (signal.aborted) socket.destroy();
    else signal.addEventListener('abort', abort, { once: true });
    let sent = false;
    let finished = false;
    socket.on('connect', () => {
      sent = true;
      socket.write(frame({ token: local.token, version: wireVersion, op: operation, args }));
    });
    socket.on('error', (error) => {
      error.sent = sent;
      reject(error);
    });
    socket.on('close', () => {
      signal.removeEventListener('abort', abort);
      if (!finished) reject(Object.assign(new Error('Мост закрыл соединение.'), { sent }));
    });
    socket.setTimeout(operation==='upload'?UPLOAD_DEADLINE_MS+2500:14_000, () => socket.destroy(new Error('Мост не ответил вовремя.')));
    readFrames(socket, (message) => {
      finished = true;
      resolve(message);
      socket.destroy();
    }, (error) => socket.destroy(error));
  });
}

let starting = null;
async function openBrowser() {
  const settings = JSON.parse(await readFile(join(projectDirectory, 'browser.json'), 'utf8'));
  if (!isAbsolute(settings.executable) || !['chrome.exe', 'msedge.exe', 'browseros.exe'].includes(basename(settings.executable).toLowerCase())) {
    throw new Error('Не задан путь к браузеру. Запустите установщик.');
  }
  const args = settings.profile && /^(Default|Profile \d+)$/.test(settings.profile) ? ['--profile-directory=' + settings.profile] : [];
  const child = spawn(settings.executable, args, { detached: true, stdio: 'ignore', windowsHide: false });
  await new Promise((resolve, reject) => { child.once('spawn', resolve); child.once('error', reject); });
  child.unref();
}

export async function invoke(operation, args, signal) {
  const offline = 'Браузер пока не подключился. Проверьте установку расширения «Мой браузер для Codex».';
  try {
    return await contact(operation, args, signal);
  } catch (error) {
    if (error.sent || signal.aborted) throw new Error('Связь прервалась. Проверьте результат команды перед повтором.');
    if (error.code === 'EACCES' || error.code === 'EPERM') throw new Error('Windows ограничила доступ этого процесса к локальному каналу браузера.');
  }
  if (operation === 'status') return { ok: true, data: { bridgeRunning: false, connected: false, automationEnabled: false, message: offline } };
  if (!starting) {
    starting = openBrowser();
    const attempt = starting;
    void attempt.finally(() => {
      const retry = setTimeout(() => { if (starting === attempt) starting = null; }, 15_000);
      retry.unref();
    }).catch(() => {});
  }
  try { await starting; } catch { throw new Error(offline); }
  const until = Date.now() + 12_000;
  while (Date.now() < until && !signal.aborted) {
    await delay(200, undefined, { signal });
    try { return await contact(operation, args, signal); }
    catch (error) {
      if (error.sent) throw new Error('Связь прервалась. Проверьте результат команды перед повтором.');
    }
  }
  throw new Error(offline);
}
