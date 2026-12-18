// Демо: Задание — это номер, имя инструмента и данные для него.
// Демо: Этот файл получает задание, вызывает нужный инструмент на ноутбуке и отправляет ответ в облако.
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { policy, toolAllowed } from "../policy.mjs";
import { restrictedEnvironment, textResult } from "./runtime.mjs";
import { DEFAULT_TIMEOUT } from "../admin-tools.mjs";
import { build, category, eventName } from "./monitor.mjs";
import { failureSummary } from "./transport.mjs";
import { createResultOutbox } from "./result-outbox.mjs";

// Демо: На вход получает «post», «id». Ответ передаётся туда, откуда вызвали функцию.
export function progressChannel(post, id) {
  let sending = false, closed = false, latest, acknowledged;
  // Демо: Этот блок работы вызывается отдельно, без входных параметров. Для работы обращается к «post».
  async function drain() {
    sending = true;
    while (!closed && latest !== undefined) {
      const preview = latest;
      latest = undefined;
      if (preview === acknowledged) continue;
      try {
        if ((await post('/agent/progress', { id, preview }))?.ok === true) acknowledged = preview;
      } catch {}
    }
    sending = false;
  }
  return {
    // Демо: На вход получает поля объекта. Для работы обращается к «drain».
    update({ message }) {
      if (closed || typeof message !== 'string') return;
      latest = message.slice(-2048);
      if (!sending) void drain();
    },
    close() { closed = true; latest = undefined; },
  };
}

// Демо: На вход получает «post», «payload», «sleep». Для работы обращается к «post», «sleep», «Object.assign».
export async function reportResult(post, payload, sleep = delay) {
  const delays = [1200, 2400, 4800, 9600];
  for (let attempt = 0; ; attempt++) {
    let response;
    try {
      response = await post('/agent/finish', payload);
    } catch (error) {
      const status = error?.status;
      if (attempt >= delays.length || (status >= 400 && status < 500 && ![408, 425, 429].includes(status))) throw error;
      await sleep(delays[attempt]);
      continue;
    }
    if (response?.ok !== true) throw Object.assign(Error('Result rejected'), { code: 'RESULT_REJECTED' });
    return;
  }
}

// Демо: На вход получает «error». Для работы обращается к «test». Ответ передаётся туда, откуда вызвали функцию.
function outboxFailure(error) {
  const code = /^(?:OUTBOX|DPAPI)_[A-Z0-9_]{1,64}$/.test(error?.code ?? "") ? error.code : "unknown";
  return "code=" + code;
}

// Демо: На вход получает «post», «options». Для работы обращается к «Set», «createResultOutbox», «schedule». Ответ передаётся туда, откуда вызвали функцию.
export function createJobRunner(post, options = {}) {
  const diagnostics = new Set(policy.diagnostics);
  const log = options.log ?? console.log;
  const outbox = options.outbox ?? createResultOutbox({
    // Демо: На вход получает «id», «error». Для работы обращается к «log», «toISOString», «Date». Ответ передаётся туда, откуда вызвали функцию.
    onError: (id, error) => log(new Date().toISOString(), "Result outbox record unavailable", id, outboxFailure(error)),
  });
  const report = options.report ?? reportResult;
  const executeJob = options.executeJob ?? (job => withCapture(job, execute));
  const schedule = options.schedule ?? ((callback, ms) => setInterval(callback, ms));
  const retryMs = options.retryMs ?? 30_000;
  const sleep = options.sleep ?? delay;
  const retryDelays = [500, 1000, 2000, 5000, 10000, 30000];
  const reservations = new Set();
  // Повторно полученное задание с тем же UUID не должно запускать команду.
  // Через перезапуск сохраняются неподтверждённые ответы. Принятые хранит Worker.
  const completed = new Set();
  // Демо: На вход получает «id». Для работы обращается к «completed.add», «completed.delete», «next».
  function remember(id) {
    completed.add(id);
    if (completed.size > 4096) completed.delete(completed.values().next().value);
  }

  let permanentlyBlocked = false;
  let blockedCode;
  let startupReady = false;
  let admissionTail = Promise.resolve();
  let connecting;
  let flushing;
  // Демо: Открываем связь с программой, которая умеет запускать инструменты на этом ноутбуке.
  // Демо: Соединение можно использовать снова: не нужно запускать новую программу для каждой команды.
  async function connect() {
    const client = new Client({ name: "terminal-hub-agent", version: build });
    client.onclose = () => { connecting = undefined; };
    // Демо: Запускаем местный сервер инструментов отдельным процессом.
    // Демо: Агент пишет запросы в его стандартный ввод, а ответы читает из стандартного вывода.
    // Демо: На этом участке интернет не нужен: обе программы работают на одном ноутбуке.
    await client.connect(new StdioClientTransport({
      command: process.execPath,
      args: [fileURLToPath(new URL("./server.mjs", import.meta.url))],
      env: restrictedEnvironment(),
      stderr: "ignore",
    }));
    return client;
  }

  // Демо: Вход: номер задания, имя инструмента и данные для запуска.
  // Демо: Выход: ответ инструмента. Например, для PowerShell это может быть строка «42».
  async function execute({ id, tool, args }) {
    if (!toolAllowed(tool, args) || !args || typeof args !== "object" || Array.isArray(args))
      throw new Error("Unknown tool");

    const client = await (connecting ??= connect().catch(error => {
      connecting = undefined;
      throw error;
    }));
    let timeout = 45_000;
    if (tool === "call_local_mcp") timeout = (args.timeout_ms ?? 3_600_000) + 150_000;
    if (tool === "powershell_run") timeout = (args.timeout_ms ?? DEFAULT_TIMEOUT) + 150_000;
    const progress = ['powershell_run', 'read_process_output'].includes(tool) ? progressChannel(post, id) : null;
    if (tool === 'read_process_output') timeout = (args.wait_ms ?? 0) + 45_000;
    try {
      // Демо: Отправляем местному серверу имя инструмента и данные для него.
      // Демо: Например, для powershell_run передаём команду Write-Output (6 * 7).
      // Демо: Назад приходит результат инструмента, а не ещё одно задание.
      return await client.callTool(
        { name: tool, arguments: diagnostics.has(tool) ? args : { ...args, device: "local" } },
        undefined,
        { timeout, ...(progress ? { onprogress: progress.update } : {}) },
      );
    } finally {
      progress?.close();
    }
  }

  // Демо: Ищем на диске ответы, которые ещё не дошли до сервера.
  // Демо: Отправляем ответы, а не повторяем работу, которая их создала.
  async function flushOutbox() {
    if (flushing) return flushing;
    if (permanentlyBlocked) return { delivered: new Set(), empty: false };
    flushing = (async () => {
      const delivered = new Set();
      let entries;
      try { entries = await outbox.list(); }
      catch (error) {
        startupReady = false;
        log(new Date().toISOString(), "Result outbox unavailable", outboxFailure(error));
        return { delivered, empty: false };
      }
      let complete = true;
      let next = 0;
      // Демо: Этот блок работы вызывается отдельно, без входных параметров. Для работы обращается к «report», «delivered.add», «remember».
      async function sendNext() {
        while (complete && next < entries.length) {
          const entry = entries[next++];
          try {
            await report(post, entry.payload);
            delivered.add(entry.id);
            remember(entry.id);
            // Демо: Удаляем ответ с диска только после подтверждения от сервера.
            // Демо: До этого запись нужна, чтобы отправить готовый ответ ещё раз.
            try { await outbox.remove(entry.id); }
            catch (error) {
              complete = false;
              log(new Date().toISOString(), "Result outbox cleanup failed", outboxFailure(error));
            }
          } catch (error) {
            complete = false;
            if ((error?.status >= 400 && error.status < 500 && ![408, 425, 429].includes(error.status)) ||
                error?.code === "RESULT_REJECTED") {
              permanentlyBlocked = true;
              blockedCode = Number.isInteger(error?.status)
                ? `OUTBOX_FINISH_HTTP_${error.status}`
                : "OUTBOX_FINISH_REJECTED";
              log(new Date().toISOString(), "Result outbox blocked", blockedCode);
            } else {
              log(new Date().toISOString(), "Result delivery failed", failureSummary(error));
            }
          }
        }
      }
      // Ограничиваем число одновременных отправок. При сбое остальные записи остаются на диске.
      await Promise.all(Array.from({length: Math.min(4, entries.length)}, sendNext));
      const empty = complete && delivered.size === entries.length;
      if (!permanentlyBlocked && empty) startupReady = true;
      return { delivered, empty };
    })().finally(() => { flushing = undefined; });
    return flushing;
  }

  // Демо: На вход получает «operation». Для работы обращается к «Promise». Ответ передаётся туда, откуда вызвали функцию.
  function withAdmissionLock(operation) {
    const previous = admissionTail;
    let release;
    admissionTail = new Promise(resolve => { release = resolve; });
    return previous.then(operation).finally(release);
  }

  // Демо: Этот блок работы вызывается отдельно, без входных параметров. Для работы обращается к «withAdmissionLock». Ответ передаётся туда, откуда вызвали функцию.
  async function canAccept() {
    if (!startupReady || permanentlyBlocked) return false;
    return withAdmissionLock(async () => {
      try { return await outbox.capacityFor(reservations.size + 1); }
      catch (error) {
        log(new Date().toISOString(), "Result outbox capacity unavailable", outboxFailure(error));
        return false;
      }
    });
  }

  // Демо: На вход получает «id». Для работы обращается к «withAdmissionLock», «log», «toISOString». Ответ передаётся туда, откуда вызвали функцию.
  async function reserve(id) {
    let attempt = 0;
    while (true) {
      const result = await withAdmissionLock(async () => {
        if (reservations.has(id)) return "duplicate";
        if (!startupReady || permanentlyBlocked) return false;
        try {
          if (!await outbox.capacityFor(reservations.size + 1)) return false;
        } catch (error) {
          if (attempt === 0 || attempt % 12 === 0)
            log(new Date().toISOString(), "Result outbox capacity unavailable", outboxFailure(error));
          return false;
        }
        reservations.add(id);
        return true;
      });
      if (result === true) return true;
      if (result === "duplicate") return false;
      if (attempt === 0 || attempt % 12 === 0) {
        if (permanentlyBlocked) log(new Date().toISOString(), "Result outbox blocked", blockedCode);
        else log(new Date().toISOString(), "Waiting for result outbox capacity");
      }
      await sleep(retryDelays[Math.min(attempt, retryDelays.length - 1)]);
      attempt++;
    }
  }

  // Демо: На вход получает «payload», «job», «id». Для работы обращается к «outbox.put», «log», «toISOString».
  async function persist(payload, job, id) {
    let attempt = 0;
    while (true) {
      try {
        await outbox.put(payload);
        return;
      } catch (error) {
        if (attempt === 0 || attempt % 12 === 0)
          log(new Date().toISOString(), eventName(job), "result persistence retry", id, outboxFailure(error));
        await sleep(retryDelays[Math.min(attempt, retryDelays.length - 1)]);
        attempt++;
      }
    }
  }

  const timer = schedule(() => { if (!permanentlyBlocked) void flushOutbox(); }, retryMs);
  timer?.unref?.();
  const ready = flushOutbox();
  void ready;

  // Демо: На вход получает «job». Для работы обращается к «test», «id.toLowerCase», «reserve». Ответ передаётся туда, откуда вызвали функцию.
  async function run(job) {
    if (!job || typeof job.id !== "string" || !/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(job.id)) return false;
    const id = job.id;
    const key = id.toLowerCase();
    if (completed.has(key) || !await reserve(key)) {
      log(new Date().toISOString(), "Duplicate job runner invocation ignored");
      return false;
    }
    try {
      if (completed.has(key)) return false;
      let saved;
      for (let attempt = 0; ; attempt++) {
        try { saved = await outbox.read(key); break; }
        catch (error) {
          // При сбое чтения повторяем только проверку UUID. Не запускаем задание с неизвестным исходом.
          if (attempt === 3) {
            startupReady = false;
            log(new Date().toISOString(), "Result lookup unavailable; outcome uncertain", outboxFailure(error));
            return false;
          }
          await sleep(retryDelays[attempt]);
          if (completed.has(key) || permanentlyBlocked) return false;
        }
      }
      // Демо: Если ответ на этот номер уже лежит на диске, читаем готовый ответ.
      // Демо: Повторяем отправку ответа, а PowerShell второй раз не запускаем.
      if (saved) {
        await flushOutbox();
        return false;
      }
      if (completed.has(key)) return false;
      const started = Date.now();
      console.log(new Date().toISOString(), eventName(job), "started", id);
      let result;
      try {
        result = await executeJob(job);
        if (JSON.stringify(result).length > 1_450_000) throw new Error("Result too large");
      } catch (error) {
        result = { ...textResult(String(error.message ?? error).slice(0, 350)), isError: true };
      }

      const payload = { id: job.id, result, executionMs: Date.now() - started };
      // Демо: К номеру задания прикладываем результат и затраченное время.
      // Демо: Сначала записываем ответ на диск, затем пробуем отправить его.
      // Демо: Если связь пропадёт после записи, можно будет дослать этот же ответ.
      await persist(payload, job, id);

      // Пока Worker отвечал на предыдущую отправку, могли появиться новые записи.
      // Объединяем их в следующую отправку, без повтора после сетевой ошибки.
      let flushResult = await flushOutbox();
      if (flushResult.empty && !flushResult.delivered.has(key) && !completed.has(key))
        flushResult = await flushOutbox();
      if (completed.has(key) || flushResult.delivered.has(key)) {
        console.log(
          new Date().toISOString(),
          eventName(job),
          "finished",
          id,
          category(result),
          "elapsed_ms=" + (Date.now() - started),
        );
      } else if (!permanentlyBlocked) {
        log(new Date().toISOString(), eventName(job), "result delivery pending in protected outbox", id);
      }
    } finally {
      reservations.delete(key);
    }
  }

  run.canAccept = canAccept;
  run.ready = ready;
  run.flushOutbox = flushOutbox;
  return run;
}

// Демо: На вход получает «job», «execute». Для работы обращается к «Object.hasOwn», «execute», «Number.isInteger». Ответ передаётся туда, откуда вызвали функцию.
export async function withCapture(job, execute) {
  if (!Object.hasOwn(job.args, "capture_after_ms")) return execute(job);
  const { capture_after_ms: wait, ...args } = job.args;
  if (!["mouse_click", "mouse_scroll", "keyboard_keys", "keyboard_text", "open_url"].includes(job.tool)
      || !Number.isInteger(wait) || wait < 0 || wait > 3000 || !toolAllowed("take_screenshot", {}))
    throw Error("Снимок после действия недоступен");
  const action = await execute({...job, args});
  if (action.isError) return action;
  await delay(wait);
  try {
    const shot = await execute({id:job.id, tool:"take_screenshot", args:{}});
    if (!shot.isError) return {...action, content: [...action.content, ...shot.content]};
  } catch {}
  return {...action, content: [...action.content, {type:"text", text:"Действие выполнено. Снимок недоступен. Не повторяйте действие."}]};
}
