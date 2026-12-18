// Демо: Эти тесты разыгрывают сбои сети и смотрят, что будет с уже готовым ответом.
// Демо: Их задача — проверить сохранение и отправку ответа, не запускать настоящие команды пользователя.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes, randomUUID, createCipheriv, createDecipheriv } from 'node:crypto';
import { mkdtemp, readFile, readdir, rm, utimes, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createResultOutbox } from '../agent/result-outbox.mjs';
import { createJobRunner, reportResult } from '../agent/jobs.mjs';
import { pollForever } from '../agent/polling.mjs';
import project from '../agent/project.json' with { type: 'json' };

const testKey = Buffer.alloc(32, 17);

// Демо: На вход получает «action», «bytes». Для работы обращается к «randomBytes», «createCipheriv», «Buffer.concat». Ответ передаётся туда, откуда вызвали функцию.
async function protect(action, bytes) {
  if (action === 'protect') {
    const iv = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', testKey, iv);
    const encrypted = Buffer.concat([cipher.update(bytes), cipher.final()]);
    return Buffer.concat([iv, cipher.getAuthTag(), encrypted]);
  }
  const iv = bytes.subarray(0, 12);
  const tag = bytes.subarray(12, 28);
  const decipher = createDecipheriv('aes-256-gcm', testKey, iv);
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(bytes.subarray(28)), decipher.final()]);
}

// Демо: На вход получает «context». Для работы обращается к «mkdtemp», «tmpdir», «context.after». Ответ передаётся туда, откуда вызвали функцию.
async function temporaryDirectory(context) {
  const directory = await mkdtemp(join(tmpdir(), 'terminal-hub-outbox-'));
  // Демо: Этот обработчик вызывается при событии, которое регистрируем здесь. Для работы обращается к «rm». Ответ передаётся туда, откуда вызвали функцию.
  context.after(() => rm(directory, { recursive: true, force: true }));
  return directory;
}

// Демо: На вход получает «id», «resultText». Ответ передаётся туда, откуда вызвали функцию.
function payload(id = randomUUID(), resultText = 'retained result') {
  return { id, result: { content: [{ type: 'text', text: resultText }] }, executionMs: 12 };
}

// Демо: На вход получает «directory», «options». Для работы обращается к «createResultOutbox». Ответ передаётся туда, откуда вызвали функцию.
function createOutbox(directory, options = {}) {
  return createResultOutbox({ directory, protect, ...options });
}

// Демо: Этот блок работы вызывается отдельно, без входных параметров. Ответ передаётся туда, откуда вызвали функцию.
function inertSchedule() {
  return { unref() {} };
}

// Демо: Проверка поведения «outbox keeps results encrypted, preserves overdue finishes, and removes only stale temporary files». В блоке ниже подготавливаем пример, запускаем проверяемый код и сравниваем с ожидаемым результатом.
test('outbox keeps results encrypted, preserves overdue finishes, and removes only stale temporary files', async context => {
  const directory = await temporaryDirectory(context);
  let now = Date.now();
  const outbox = createOutbox(directory, { now: () => now,
    limits: { maxRecordBytes: 1024, maxEntries: 1, maxBytes: 8192, ttlMs: 1000, tempTtlMs: 1000 } });
  const item = payload();
  await outbox.put(item);

  const recordName = (await readdir(directory)).find(name => name.endsWith('.dpapi'));
  const encrypted = await readFile(join(directory, recordName));
  assert(!encrypted.includes(Buffer.from('retained result')));

  const stale = `${randomUUID()}.${randomUUID()}.tmp`;
  const recent = `${randomUUID()}.${randomUUID()}.tmp`;
  await writeFile(join(directory, stale), 'partial');
  await writeFile(join(directory, recent), 'partial');
  now += 1001;
  const old = new Date(now - 1001);
  await utimes(join(directory, recordName), old, old);
  await utimes(join(directory, stale), old, old);
  const current = new Date(now);
  await utimes(join(directory, recent), current, current);

  const entries = await outbox.list();
  assert.equal(entries.length, 1);
  assert.equal(entries[0].overdue, true);
  assert.deepEqual(entries[0].payload, item);
  assert(!(await readdir(directory)).includes(stale));
  assert((await readdir(directory)).includes(recent));
  await assert.rejects(outbox.put(payload()), { code: 'OUTBOX_FULL' });
  assert((await readdir(directory)).includes(recordName));
});

// Демо: Проверка поведения «failed atomic publication leaves no partial result file». В блоке ниже подготавливаем пример, запускаем проверяемый код и сравниваем с ожидаемым результатом.
test('failed atomic publication leaves no partial result file', async context => {
  const directory = await temporaryDirectory(context);
  const { link, lstat, mkdir, open, readdir, stat, unlink } = await import('node:fs/promises');
  const fs = { link: async () => { throw Error('disk detail'); }, lstat, mkdir, open, readdir, stat, unlink };
  const outbox = createOutbox(directory, { fs });
  await assert.rejects(outbox.put(payload()), { code: 'OUTBOX_WRITE_FAILED' });
  assert.deepEqual(await readdir(directory), []);
});

// Демо: Проверка поведения «failed encryption and unreadable records fail closed while preserving files». В блоке ниже подготавливаем пример, запускаем проверяемый код и сравниваем с ожидаемым результатом.
test('failed encryption and unreadable records fail closed while preserving files', async context => {
  const directory = await temporaryDirectory(context);
  const cannotProtect = createResultOutbox({ directory, protect: async () => { throw Error('private'); } });
  await assert.rejects(cannotProtect.put(payload()), { code: 'OUTBOX_PROTECT_FAILED' });
  assert.deepEqual(await readdir(directory), []);

  const usable = createOutbox(directory);
  const saved = payload();
  await usable.put(saved);
  const cannotUnprotect = createResultOutbox({ directory, protect: async () => { throw Error('private'); } });
  await assert.rejects(cannotUnprotect.list(), { code: 'OUTBOX_DECRYPT_FAILED' });
  assert.equal((await readdir(directory)).filter(name => name.endsWith('.dpapi')).length, 1);
});

// Демо: Проверка поведения «restart delivers protected backlog before accepting a new command and never re-executes a saved result». В блоке ниже подготавливаем пример, запускаем проверяемый код и сравниваем с ожидаемым результатом.
test('restart delivers protected backlog before accepting a new command and never re-executes a saved result', async context => {
  context.mock.method(console, 'log', () => {});
  const directory = await temporaryDirectory(context);
  const outbox = createOutbox(directory);
  const saved = payload(randomUUID(), 'already executed');
  await outbox.put(saved);
  let executions = 0;
  const offline = createJobRunner(async () => {}, {
    outbox,
    // Демо: Этот блок работы вызывается отдельно, без входных параметров. Ответ передаётся туда, откуда вызвали функцию.
    executeJob: async () => { executions++; return { content: [] }; },
    // Демо: Этот блок работы вызывается отдельно, без входных параметров. Для работы обращается к «Error».
    report: async () => { throw Error('temporary network detail'); },
    schedule: inertSchedule,
    log() {},
  });
  await offline.ready;
  assert.equal(await offline.canAccept(), false);
  assert.equal(executions, 0);

  const sent = [];
  let firstAttempt = true;
  const restarted = createJobRunner(async (path, body) => {
    assert.equal(path, '/agent/finish');
    sent.push(body);
    if (firstAttempt) {
      firstAttempt = false;
      throw Error('acknowledgement was lost');
    }
    return { ok: true };
  }, {
    outbox,
    // Демо: Этот блок работы вызывается отдельно, без входных параметров. Ответ передаётся туда, откуда вызвали функцию.
    executeJob: async () => { executions++; return { content: [{ type: 'text', text: 'new command' }] }; },
    // Демо: На вход получает «post», «item». Для работы обращается к «reportResult». Ответ передаётся туда, откуда вызвали функцию.
    report: (post, item) => reportResult(post, item, async () => {}),
    schedule: inertSchedule,
    log() {},
  });
  await restarted.ready;
  assert.equal(await restarted.canAccept(), true);
  assert.deepEqual(sent.slice(0, 2), [saved, saved]);
  const next = { id: randomUUID(), tool: 'test', args: {} };
  await restarted(next);
  assert.equal(executions, 1);
  assert.deepEqual(sent.at(-1), {
    id: next.id,
    result: { content: [{ type: 'text', text: 'new command' }] },
    executionMs: sent.at(-1).executionMs,
  });
  assert.equal((await outbox.list()).length, 0);
});

// Демо: Проверка поведения «permanent finish rejection blocks intake and logs only a safe code». В блоке ниже подготавливаем пример, запускаем проверяемый код и сравниваем с ожидаемым результатом.
test('permanent finish rejection blocks intake and logs only a safe code', async context => {
  context.mock.method(console, 'log', () => {});
  const directory = await temporaryDirectory(context);
  const outbox = createOutbox(directory);
  const saved = payload();
  await outbox.put(saved);
  const logs = [];
  let executions = 0;
  const runner = createJobRunner(async () => {
    throw Object.assign(Error('private response body'), { status: 403 });
  }, {
    outbox,
    // Демо: Этот блок работы вызывается отдельно, без входных параметров. Ответ передаётся туда, откуда вызвали функцию.
    executeJob: async () => { executions++; return { content: [] }; },
    schedule: inertSchedule,
    // Демо: На вход получает «items». Ответ передаётся туда, откуда вызвали функцию.
    log: (...items) => logs.push(items),
  });
  await runner.ready;
  assert.equal(await runner.canAccept(), false);
  assert.equal(executions, 0);
  const serializedLogs = JSON.stringify(logs);
  assert(serializedLogs.includes('OUTBOX_FINISH_HTTP_403'));
  assert(!serializedLogs.includes('private response body'));
  assert(!serializedLogs.includes(saved.id));
  assert.equal((await outbox.list()).length, 1);
});

// Демо: Проверка поведения «outbox capacity reserves a result slot before command execution». В блоке ниже подготавливаем пример, запускаем проверяемый код и сравниваем с ожидаемым результатом.
test('outbox capacity reserves a result slot before command execution', async context => {
  context.mock.method(console, 'log', () => {});
  const directory = await temporaryDirectory(context);
  const outbox = createOutbox(directory, {
    limits: { maxRecordBytes: 1024, maxEntries: 1, maxBytes: 8192 },
  });
  let executions = 0;
  const runner = createJobRunner(async () => { throw Error('offline'); }, {
    outbox,
    // Демо: Этот блок работы вызывается отдельно, без входных параметров. Ответ передаётся туда, откуда вызвали функцию.
    executeJob: async () => { executions++; return { content: [] }; },
    // Демо: Этот блок работы вызывается отдельно, без входных параметров. Для работы обращается к «Error».
    report: async () => { throw Error('offline'); },
    schedule: inertSchedule,
    log() {},
  });
  await runner.ready;
  await runner({ id: randomUUID(), tool: 'test', args: {} });
  assert.equal(executions, 1);
  assert.equal(await runner.canAccept(), false);
  assert.equal(executions, 1);
  assert.equal((await outbox.list()).length, 1);
});

// Демо: Проверка поведения «result persistence retries the same payload without rerunning the command». В блоке ниже подготавливаем пример, запускаем проверяемый код и сравниваем с ожидаемым результатом.
test('result persistence retries the same payload without rerunning the command', async context => {
  context.mock.method(console, 'log', () => {});
  const directory = await temporaryDirectory(context);
  const storage = createOutbox(directory);
  const writes = [], waits = [];
  const outbox = {
    ...storage,
    // Демо: На вход получает «item». Для работы обращается к «Object.assign», «Error», «storage.put». Ответ передаётся туда, откуда вызвали функцию.
    async put(item) {
      writes.push(item);
      if (writes.length === 1) throw Object.assign(Error('private disk detail'), { code: 'OUTBOX_WRITE_FAILED' });
      return storage.put(item);
    },
  };
  let executions = 0;
  const runner = createJobRunner(async () => {}, {
    outbox,
    // Демо: Этот блок работы вызывается отдельно, без входных параметров. Ответ передаётся туда, откуда вызвали функцию.
    executeJob: async () => { executions++; return { content: [{ type: 'text', text: 'one execution' }] }; },
    // Демо: Этот блок работы вызывается отдельно, без входных параметров. Для работы обращается к «Error».
    report: async () => { throw Error('offline'); },
    // Демо: На вход получает «ms».
    sleep: async ms => { waits.push(ms); },
    schedule: inertSchedule,
    log() {},
  });
  await runner.ready;
  await runner({ id: randomUUID(), tool: 'test', args: {} });
  assert.equal(executions, 1);
  assert.equal(writes.length, 2);
  assert.deepEqual(writes[1], writes[0]);
  assert.deepEqual(waits, [500]);
  assert.deepEqual((await storage.list())[0].payload, writes[0]);
});

// Демо: Проверка поведения «a claimed job waits for a reservation if outbox capacity changes after poll preflight». В блоке ниже подготавливаем пример, запускаем проверяемый код и сравниваем с ожидаемым результатом.
test('a claimed job waits for a reservation if outbox capacity changes after poll preflight', async context => {
  context.mock.method(console, 'log', () => {});
  const directory = await temporaryDirectory(context);
  const storage = createOutbox(directory);
  let capacityChecks = 0;
  let capacityReleased = false;
  const outbox = {
    ...storage,
    // Демо: На вход получает «count». Для работы обращается к «storage.capacityFor». Ответ передаётся туда, откуда вызвали функцию.
    async capacityFor(count) {
      capacityChecks++;
      if (capacityChecks === 1) return storage.capacityFor(count);
      if (capacityChecks === 2) return false;
      return capacityReleased && storage.capacityFor(count);
    },
  };
  const waits = [];
  let executions = 0, posts = 0, connectCalls = 0, waitCalls = 0, releaseWait;
  const stop = Error('test stop');
  const job = { id: randomUUID(), tool: 'test', args: {} };
  const runner = createJobRunner(async () => {}, {
    outbox,
    // Демо: Этот блок работы вызывается отдельно, без входных параметров. Ответ передаётся туда, откуда вызвали функцию.
    executeJob: async () => { executions++; return { content: [] }; },
    report: async () => {},
    // Демо: На вход получает «ms».
    sleep: async ms => { waits.push(ms); capacityReleased = true; },
    schedule: inertSchedule,
    log() {},
  });
  await runner.ready;
  const events = {
    connect() { if (++connectCalls > 1) throw stop; },
    // Демо: Этот блок работы вызывается отдельно, без входных параметров. Ответ передаётся туда, откуда вызвали функцию.
    online: () => true,
    // Демо: Этот блок работы вызывается отдельно, без входных параметров. Для работы обращается к «releaseWait».
    wake() { releaseWait?.(); },
    // Демо: Этот блок работы вызывается отдельно, без входных параметров. Для работы обращается к «Promise». Ответ передаётся туда, откуда вызвали функцию.
    wait() {
      if (++waitCalls === 1) return new Promise(resolve => { releaseWait = resolve; });
      throw stop;
    },
  };
  await assert.rejects(pollForever({
    device: 'ar', events, timing: project.timing, readPause: () => false,
    publish() {}, run: runner,
    // Демо: На вход получает «path». Для работы обращается к «assert.equal». Ответ передаётся туда, откуда вызвали функцию.
    async post(path) {
      posts++;
      assert.equal(path, '/agent/poll');
      return { job };
    },
  }), stop);
  assert.equal(posts, 1);
  assert.deepEqual(waits, [500]);
  assert.equal(executions, 1);
  assert.equal(capacityChecks, 3);
});

// Демо: Проверка поведения «poller does not claim a task while the result outbox has no admission capacity». В блоке ниже подготавливаем пример, запускаем проверяемый код и сравниваем с ожидаемым результатом.
test('poller does not claim a task while the result outbox has no admission capacity', async context => {
  context.mock.method(console, 'log', () => {});
  const stop = Error('test stop');
  let posts = 0, runs = 0;
  const states = [];
  const events = { connect() {}, online: () => true, wait() { throw stop; } };
  await assert.rejects(pollForever({
    device: 'ar', events, timing: project.timing, readPause: () => false,
    // Демо: Этот блок работы вызывается отдельно, без входных параметров. Ответ передаётся туда, откуда вызвали функцию.
    canAccept: async () => false,
    // Демо: На вход получает «state».
    publish(state) { states.push(state); },
    run() { runs++; },
    // Демо: Этот блок работы вызывается отдельно, без входных параметров. Для работы обращается к «randomUUID». Ответ передаётся туда, откуда вызвали функцию.
    async post() { posts++; return { job: { id: randomUUID() } }; },
  }), stop);
  assert.equal(posts, 0);
  assert.equal(runs, 0);
  assert.equal(states[0].online, true);
});

// Демо: Проверка поведения «Два завершения во время одной отправки не ждут периодического повтора и не дублируются». В блоке ниже подготавливаем пример, запускаем проверяемый код и сравниваем с ожидаемым результатом.
test("Два завершения во время одной отправки не ждут периодического повтора и не дублируются", async t => {
  t.mock.method(console, "log", () => {});
  const storage = createOutbox(await temporaryDirectory(t));
  const first = randomUUID(), second = randomUUID();
  const started = Promise.withResolvers(), arrived = Promise.withResolvers(), resume = Promise.withResolvers();
  const calls = [], executed = [];
  const runner = createJobRunner(async () => {}, {
    outbox: {...storage, async put(entry) {
      const saved = await storage.put(entry);
      if (entry.id === second) arrived.resolve();
      return saved;
    }},
    // Демо: На вход получает «job». Ответ передаётся туда, откуда вызвали функцию.
    executeJob: async job => { executed.push(job.id); return {content:[]}; },
    // Демо: На вход получает «_», «result».
    report: async (_, result) => {
      calls.push(result.id);
      if (result.id === first) { started.resolve(); await resume.promise; }
    },
    schedule: inertSchedule, log() {},
  });
  await runner.ready;
  const one = runner({id:first, tool:"test", args:{}});
  await started.promise;
  const two = runner({id:second, tool:"test", args:{}});
  await arrived.promise;
  await new Promise(resolve => setImmediate(resolve));
  resume.resolve();
  await Promise.all([one,two]);
  assert.deepEqual(executed, [first,second]);
  assert.deepEqual(calls, [first,second]);
  assert.deepEqual(await storage.list(), []);
});

// Демо: Проверка поведения «После потери подтверждения повторная выдача того же задания восстанавливает сохранённый ответ». В блоке ниже подготавливаем пример, запускаем проверяемый код и сравниваем с ожидаемым результатом.
test("После потери подтверждения повторная выдача того же задания восстанавливает сохранённый ответ", async t => {
  t.mock.method(console, "log", () => {});
  const outbox = createOutbox(await temporaryDirectory(t));
  const job = { id: randomUUID(), tool:"test", args:{} };
  let executions = 0, available = false;
  const receipts = [];
  const run = createJobRunner(async () => {}, {
    outbox, log() {}, schedule: inertSchedule,
    // Демо: Этот блок работы вызывается отдельно, без входных параметров. Ответ передаётся туда, откуда вызвали функцию.
    async executeJob() { executions++; return { content: [{type:"text",text:"готово"}] }; },
    // Демо: На вход получает «_», «entry». Для работы обращается к «Error».
    async report(_, entry) {
      receipts.push(entry);
      if (!available) throw Error("Нет сети");
    },
  });
  await run.ready;
  await run(job);
  assert.equal((await outbox.list()).length, 1);
  available = true;
  await run(job);
  assert.equal(executions, 1);
  assert.equal(receipts.length, 2);
  assert.deepEqual(receipts[1], receipts[0]);
  assert.deepEqual(await outbox.list(), []);
  await run(job);
  assert.equal(executions, 1);
  assert.equal(receipts.length, 2);
});

// Демо: Проверка поведения «Двадцать одновременных завершений переживают разрыв сети и повторный запуск агента». В блоке ниже подготавливаем пример, запускаем проверяемый код и сравниваем с ожидаемым результатом.
test("Двадцать одновременных завершений переживают разрыв сети и повторный запуск агента", {timeout:20000}, async t => {
  t.mock.method(console, "log", () => {});
  const directory = await temporaryDirectory(t);
  const storage = createOutbox(directory);
  const jobs = Array.from({length:20}, () => ({id:randomUUID(),tool:"test",args:{}}));
  const executions = [], written = new Set(), received = new Set();
  const allRunning = Promise.withResolvers();
  const run = createJobRunner(async () => {}, {
    outbox:storage, log() {}, schedule:inertSchedule,
    // Демо: На вход получает «job». Ответ передаётся туда, откуда вызвали функцию.
    async executeJob(job) {
      executions.push(job.id);
      if (executions.length === jobs.length) allRunning.resolve();
      await allRunning.promise;
      return {content:[{type:"text",text:job.id}]};
    },
    // Демо: На вход получает «_», «item». Для работы обращается к «written.add», «Error».
    async report(_, item) { written.add(item.id); throw Error("нет связи"); },
  });
  await run.ready;
  await Promise.all(jobs.map(job => run(job)));
  assert.equal(executions.length,20);
  assert.equal(new Set(executions).size,20);
  assert.equal((await storage.list()).length,20);
  assert.ok(written.size > 0);
  let parallel = 0, peak = 0;
  const restored = createJobRunner(async () => {}, {
    outbox:createOutbox(directory), log() {}, schedule:inertSchedule,
    // Демо: На вход получает «job». Ответ передаётся туда, откуда вызвали функцию.
    async executeJob(job) { executions.push(job.id); return {content:[]}; },
    // Демо: На вход получает «_», «item». Для работы обращается к «assert.equal», «assert.ok», «received.add».
    async report(_, item) {
      assert.equal(item.result.content[0].text,item.id);
      assert.ok(!received.has(item.id));
      received.add(item.id);
      peak = Math.max(peak,++parallel);
      await new Promise(resolve => setImmediate(resolve));
      parallel--;
    },
  });
  await restored.ready;
  assert.equal(peak,4);
  assert.equal(await restored.canAccept(),true);
  assert.deepEqual(received,new Set(executions));
  await Promise.all(jobs.map(job => restored(job)));
  assert.equal(executions.length,20);
  assert.equal((await storage.list()).length,0);
});

// Демо: Проверка поведения «Сбой чтения после выдачи задания приводит к повтору проверки UUID, команда выполняется максимум один раз». В блоке ниже подготавливаем пример, запускаем проверяемый код и сравниваем с ожидаемым результатом.
test("Сбой чтения после выдачи задания приводит к повтору проверки UUID, команда выполняется максимум один раз", async t => {
  t.mock.method(console, "log", () => {});
  for (const failures of [1,4]) {
    const storage = createOutbox(await temporaryDirectory(t));
    let reads = 0, executions = 0;
    const log = [];
    const run = createJobRunner(async () => {}, {
      outbox:{...storage,async read(id) {
        if (++reads <= failures) throw Error("закрытые данные");
        return storage.read(id);
      }},
      // Демо: На вход получает «items». Ответ передаётся туда, откуда вызвали функцию.
      log:(...items) => log.push(items), schedule:inertSchedule, sleep:async () => {},
      // Демо: Этот блок работы вызывается отдельно, без входных параметров. Ответ передаётся туда, откуда вызвали функцию.
      async executeJob(){ executions++; return {content:[]}; }, async report() {},
    });
    await run.ready;
    await run({id:randomUUID(),tool:"test",args:{}});
    assert.equal(executions, failures === 1 ? 1 : 0);
    assert.equal(await run.canAccept(),failures === 1);
    assert.ok(!JSON.stringify(log).includes("закрытые данные"));
    await run.flushOutbox();
    assert.equal(await run.canAccept(),true);
  }
});
