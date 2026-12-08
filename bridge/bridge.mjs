import { UPLOAD_DEADLINE_MS } from '../extension/extra-rules.mjs';
import { randomUUID, timingSafeEqual } from 'node:crypto';
import { prepareUpdate } from './update.mjs';
import { mkdir, readFile, rename, unlink, writeFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import { pathToFileURL } from 'node:url';
import { join } from 'node:path';
import { clientTokenPath, extensionId, frame, isId, isObject, isToken, newToken, pipeFor, projectDirectory, readFrames,
  stateDirectory, validCommand, wireVersion } from './protocol.mjs';

const deadlineMs = 12_000;
export async function startHost(caller, input = process.stdin, output = process.stdout, allowedIds = [extensionId]) {
  if (!allowedIds.some((id) => /^[a-p]{32}$/.test(id) && caller === 'chrome-extension://' + id + '/')) {
    throw new Error('Источник расширения не совпал с зарегистрированным.');
  }
  const token = newToken();
  const pipe = pipeFor(token);
  const clients = new Set();
  let stopped = false;
  let job = null;
  let enabled = null;
  let updatePlan = null;
  let updateBusy = false;
  let updateTimer;
  async function clearUpdate() {
    clearTimeout(updateTimer);
    const plan = updatePlan;
    updatePlan = null;
    await plan?.cleanup?.();
  }
  async function handleUpdate(message) {
    const reply = (result) => {
      if (!stopped) output.write(frame({ type: 'update-result', version: wireVersion, id: message.id, ...result }));
    };
    if (updateBusy || job) return reply({ ok: false, error: 'Browser is busy. Finish the current operation first.' });
    updateBusy = true;
    try {
      if (message.type === 'update-check') {
        await clearUpdate();
        const plan = await prepareUpdate();
        if (stopped) { await plan.cleanup?.(); return; }
        if (plan.changed) {
          updatePlan = plan;
          updateTimer = setTimeout(() => { void clearUpdate().catch(() => {}); }, 300000);
          updateTimer.unref();
        }
        reply({ ok: true, data: { changed: plan.changed, currentVersion: plan.currentVersion, latestVersion: plan.latestVersion, commit: plan.commit } });
      } else if (message.type === 'update-apply') {
        const plan = updatePlan;
        if (!plan) throw Error('Check for updates first.');
        clearTimeout(updateTimer);
        updatePlan = null;
        try { reply({ ok: true, data: await plan.apply() }); }
        finally { await plan.cleanup?.(); }
      } else {
        await clearUpdate();
        reply({ ok: true, data: { cancelled: true } });
      }
    } catch (error) {
      reply({ ok: false, error: String(error.message || 'Update failed').slice(0, 300) });
    } finally { updateBusy = false; }
  }

  function complete(result) {
    if (!job) return;
    const { socket, timer } = job;
    job = null;
    clearTimeout(timer);
    if (!socket.destroyed) socket.end(frame(result));
  }

  function cancelJob(reason) {
    if(!job)return;
    const id=job.command.id;
    if(!stopped)output.write(frame({type:'cancel',version:wireVersion,id}));
    complete({ok:false,error:reason});
  }

  function status() {
    return { ok: true, data: {
      bridgeRunning: true, connected: true, automationEnabled: enabled === true,
      message: enabled ? 'Браузер готов.' : 'Управление приостановлено. Его можно возобновить в расширении.',
    } };
  }

  function acceptClient(socket, request) {
    const deny = (error) => socket.end(frame({ ok: false, error }));
    if (!isToken(request.token) || !timingSafeEqual(Buffer.from(request.token), Buffer.from(token))) return deny('Доступ к мосту закрыт.');
    if (request.version !== wireVersion || !validCommand(request.op, request.args)) return deny('Недопустимая версия или команда.');
    if (request.op === 'status') return socket.end(frame(status()));
    if (updateBusy) return deny('An extension update is in progress.');
    if (!enabled) return deny('Управление приостановлено в расширении.');
    if (job) return deny('Другая команда ещё выполняется. Повторите после её завершения.');
    const timeout=request.op==='upload'?UPLOAD_DEADLINE_MS:deadlineMs;
    socket.setTimeout(timeout+1500);
    const command = { id: randomUUID(), op: request.op, args: request.args, until: Date.now() + timeout };
    job = {
      socket, command, claimed: false,
      timer: setTimeout(() => cancelJob('Результат команды неизвестен. Проверьте вкладку перед повтором.'), timeout),
    };
    output.write(frame({ type: 'command', version: wireVersion, command }));
  }

  const server = createServer((socket) => {
    clients.add(socket);
    socket.setTimeout(deadlineMs + 1500, () => socket.destroy());
    socket.on('error', () => {});
    socket.on('close', () => {
      clients.delete(socket);
      if (job?.socket === socket) cancelJob('Клиент отключился.');
    });
    let received = false;
    readFrames(socket, (request) => {
      if (received) return socket.destroy();
      received = true;
      acceptClient(socket, request);
    }, () => socket.destroy());
  });

  async function stop() {
    if (stopped) return;
    stopped = true;
    void clearUpdate().catch(() => {});
    complete({ ok: false, error: 'Связь с браузером прервалась. Проверьте вкладку перед повтором.' });
    for (const client of clients) client.destroy();
    server.close();
  }

  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(pipe, resolve);
  });
  const temporary = clientTokenPath + '.' + process.pid + '.tmp';
  let publishing = null;
  async function publish() {
    await mkdir(stateDirectory, { recursive: true, mode: 0o700 });
    await writeFile(temporary, JSON.stringify({ version: wireVersion, token }), { mode: 0o600 });
    if (stopped) return unlink(temporary).catch(() => {});
    await rename(temporary, clientTokenPath);
  }

  readFrames(input, (message) => {
    if (message.version !== wireVersion || stopped) return;
    if (message.type === 'state' && typeof message.enabled === 'boolean') {
      enabled = message.enabled;
      if (!enabled) cancelJob('Управление приостановлено.');
      publishing ??= publish();
      void publishing.then(() => {
        if (!stopped) output.write(frame({ type: 'ready', version: wireVersion }));
      }, () => { void stop(); input.destroy(); });
      return;
    }
    if (!isId(message.id)) return;
    if (['update-check', 'update-apply', 'update-cancel'].includes(message.type)) {
      void handleUpdate(message);
      return;
    }
    if (message.type === 'claim') {
      const accepted = Boolean(enabled && job && !job.claimed && !job.socket.destroyed
        && job.command.id === message.id && job.command.until > Date.now());
      if (accepted) job.claimed = true;
      output.write(frame({ type: 'claim', id: message.id, accepted, version: wireVersion }));
      return;
    }
    if (message.type !== 'result' || !job || message.id !== job.command.id) return;
    if (message.result?.ok === true && isObject(message.result.data) && job.claimed) complete({ ok: true, data: message.result.data });
    else if (message.result?.ok === false && typeof message.result.error === 'string') complete({ ok: false, error: message.result.error.slice(0, 600) });
  }, () => { void stop(); input.destroy(); });
  input.once('end', stop);
  input.once('error', stop);
  output.once('error', () => { void stop(); input.destroy(); });
  return stop;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const settings = await readFile(join(projectDirectory, 'browser.json'), 'utf8').then(JSON.parse, () => ({}));
  await startHost(process.argv[2], process.stdin, process.stdout, settings.allowedIds || [extensionId])
    .catch((error) => { console.error(error.message); process.exitCode = 1; });
}
