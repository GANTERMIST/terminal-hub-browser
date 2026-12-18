// Демо: В этом файле описано, что именно агент делает в Windows: запускает PowerShell, открывает процессы или работает с файлами.
// Демо: Кнопки и названия инструментов подключаются в других файлах; здесь находится исполнение.
import { createHash, randomUUID } from "node:crypto";
import { execFile, spawn } from "node:child_process";
import { lstat, link, open, opendir, realpath, stat, unlink } from "node:fs/promises";
import { once } from "node:events";
import { basename, dirname, extname, join, normalize } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { z } from "zod";
import { adminTools, CHUNK_BYTES, DEFAULT_TIMEOUT, FILE_LIMIT } from "../admin-tools.mjs";
import { textResult } from "./runtime.mjs";
import { terminalCommandAllowed } from "../policy.mjs";

const run = promisify(execFile);
const supervisor = fileURLToPath(new URL("./powershell-job.py", import.meta.url));
const idleMs = 30 * 60_000;
const maxTransfers = 8;
const maxCompletedTransfers = 128;

// Демо: На вход получает «name». Для работы обращается к «Object.fromEntries», «Object.entries». Ответ передаётся туда, откуда вызвали функцию.
export function adminSchema(name) {
  const { properties, required } = adminTools[name];
  // Демо: На вход получает «spec». Для работы обращается к «max», «min», «int». Ответ передаётся туда, откуда вызвали функцию.
  function schemaFor(spec) {
    if (spec.type === "integer") return z.number().int().min(spec.minimum).max(spec.maximum);
    if (spec.type === "array") return z.array(schemaFor(spec.items)).min(spec.minItems).max(spec.maxItems);
    if (spec.enum) return z.enum(spec.enum);
    const text = z.string().min(spec.minLength).max(spec.maxLength);
    return spec.pattern ? text.regex(new RegExp(spec.pattern)) : text;
  }
  return Object.fromEntries(Object.entries(properties).map(([field, spec]) => {
    const schema = schemaFor(spec);
    return [field, required.includes(field) ? schema : schema.optional()];
  }));
}

// Демо: На вход получает «value». Для работы обращается к «test», «Error», «normalize». Ответ передаётся туда, откуда вызвали функцию.
function absolutePath(value) {
  if (!/^[a-z]:[\\/]/i.test(value) || /[\x00-\x1f<>:"|?*]/.test(value.slice(2)))
    throw Error("Укажите абсолютный путь на диске Windows, например C:\\Data.");
  return normalize(value);
}

// Демо: На вход получает «value». Для работы обращается к «realpath», «absolutePath», «isDirectory». Ответ передаётся туда, откуда вызвали функцию.
async function directory(value) {
  const path = await realpath(absolutePath(value));
  absolutePath(path);
  if (!(await stat(path)).isDirectory()) throw Error("Ожидается каталог.");
  return path;
}

// Демо: На вход получает «path». Для работы обращается к «lstat», «Error».
async function requireAbsent(path) {
  try { await lstat(path); }
  catch (error) {
    if (error.code === "ENOENT") return;
    throw error;
  }
  throw Error("Файл уже существует.");
}

// Демо: На вход получает «left», «right». Ответ передаётся туда, откуда вызвали функцию.
function sameFile(left, right) {
  return left.dev === right.dev && left.ino === right.ino;
}

// Демо: На вход получает «left», «right». Для работы обращается к «sameFile». Ответ передаётся туда, откуда вызвали функцию.
function stableRead(left, right) {
  return sameFile(left, right) && left.size === right.size && left.mtimeNs === right.mtimeNs
    && left.ctimeNs === right.ctimeNs;
}

// Демо: На вход получает «value». Для работы обращается к «Buffer.from», «Error». Ответ передаётся туда, откуда вызвали функцию.
function canonicalBlock(value) {
  const bytes = Buffer.from(value, "base64");
  if (!bytes.length || bytes.length > CHUNK_BYTES || bytes.toString("base64") !== value)
    throw Error("Недопустимый блок base64.");
  return bytes;
}

// Демо: На вход получает поля объекта. Для работы обращается к «Map», «Set», «setInterval». Ответ передаётся туда, откуда вызвали функцию.
export function adminHandlers({ approve, env }) {
  const transfers = new Map();
  const completedTransfers = new Map();
  const processes = new Map();
  const pendingOpens = new Set();

  // Демо: На вход получает «id», «transfer». Для работы обращается к «transfers.delete», «transfer.handle.close», «unlink».
  async function discard(id, transfer) {
    transfers.delete(id);
    await transfer.handle?.close();
    if (transfer.temp) await unlink(transfer.temp);
  }

  const cleanup = setInterval(() => {
    for (const [id, transfer] of transfers) {
      if (!transfer.busy && Date.now() - transfer.lastAccess >= idleMs)
        discard(id, transfer).catch((error) => console.error("Transfer cleanup:", error.code));
    }
    for (const [id, transfer] of completedTransfers)
      if (Date.now() - transfer.lastAccess >= idleMs) completedTransfers.delete(id);
  }, 60_000);
  cleanup.unref();

  // Демо: На вход получает «id», «transfer». Для работы обращается к «completedTransfers.delete», «next», «completedTransfers.keys».
  function rememberCompleted(id, transfer) {
    completedTransfers.delete(id);
    completedTransfers.set(id, transfer);
    while (completedTransfers.size > maxCompletedTransfers)
      completedTransfers.delete(completedTransfers.keys().next().value);
  }

  // Демо: На вход получает «id», «mode», «callback». Для работы обращается к «Error», «Date.now», «discard». Ответ передаётся туда, откуда вызвали функцию.
  async function useTransfer(id, mode, callback) {
    const transfer = transfers.get(id);
    if (!transfer || (mode && transfer.mode !== mode)) throw Error("Передача не найдена.");
    if (transfer.busy) throw Error("Передача занята.");
    if (Date.now() - transfer.lastAccess >= idleMs) {
      await discard(id, transfer);
      throw Error("Срок передачи истёк.");
    }
    transfer.busy = true;
    try { return await callback(transfer); }
    finally {
      transfer.busy = false;
      transfer.lastAccess = Date.now();
    }
  }

  const handlers = {
    // Демо: Вход: текст команды, папка запуска и допустимое время работы.
    // Демо: Передаём эти данные вспомогательной программе. Она запускает PowerShell и возвращает вывод, ошибки и код завершения.
    async powershell_run({ script, cwd, timeout_ms = DEFAULT_TIMEOUT }, progress, confirm = approve) {
      if (!terminalCommandAllowed(script)) throw Error("Команда запрещена или недопустима.");
      const working = await directory(cwd ?? env.USERPROFILE);
      await confirm("Выполнить Windows PowerShell в " + working + "\nЛимит " + timeout_ms + " мс\n" + script);
      if (await directory(working) !== working) throw Error("Рабочий каталог изменился.");
      // Демо: Готовим текст команды в формате, который принимает PowerShell.
      // Демо: Передаём его Python вместе со временем ожидания: Python запустит PowerShell и соберёт вывод.
      const encoded = Buffer.from("$OutputEncoding = [Console]::OutputEncoding = [Text.UTF8Encoding]::new($false);\r\n" + script, "utf16le").toString("base64");
      const pending = run("python.exe", ["-I", supervisor, String(timeout_ms), encoded, progress ? "preview" : "final"], {
        env, cwd: working, windowsHide: true, timeout: timeout_ms + 8000, maxBuffer: 1_100_000,
      });
      if (progress) {
        let buffer="", index=0;
        // Демо: Этот обработчик запускается, когда приходит событие «новый кусок данных». Для работы обращается к «parts.pop», «progress».
        pending.child.stderr.setEncoding("utf8").on("data",chunk=>{
          const parts=(buffer+chunk).split("\n");
          buffer=parts.pop().slice(-30000);
          for(const line of parts) {
            try { const preview=JSON.parse(line);
              if(typeof preview==="string") progress(++index, preview.slice(-2048));
            } catch { /* ignore non-protocol diagnostic */ }
          }
        });
      }
      const {stdout}=await pending;
      // Демо: Вместо отдельного текста и ошибок Python прислал одну строку JSON — текст с полями.
      // Демо: Если код завершения ненулевой или время вышло, отмечаем ответ как ошибку инструмента.
      const result = JSON.parse(stdout);
      return { ...textResult(JSON.stringify(result)), isError: result.timed_out || result.exit_code !== 0 };
    },

    // Демо: На вход получает поля объекта. Для работы обращается к «realpath», «absolutePath», «toLowerCase». Ответ передаётся туда, откуда вызвали функцию.
    async process_start({ executable, arguments: args = [], cwd }) {
      const path = await realpath(absolutePath(executable));
      absolutePath(path);
      if (extname(path).toLowerCase() !== ".exe" || !(await stat(path)).isFile())
        throw Error("Для запуска укажите файл EXE.");
      const working = await directory(cwd ?? dirname(path));
      const preview = JSON.stringify({ executable: path, arguments: args, cwd: working });
      if (preview.length > 8000 || args.some((value) => value.includes("\0")))
        throw Error("Недопустимые аргументы процесса.");
      await approve("Запустить процесс\n" + preview);
      if (await realpath(path) !== path || await directory(working) !== working)
        throw Error("Путь запуска изменился.");
      if (processes.size >= 32) throw Error("Достигнут лимит запущенных процессов.");
      const child = spawn(path, args, { cwd: working, env, stdio: "ignore", windowsHide: true });
      await once(child, "spawn");
      const id = randomUUID();
      const exited = once(child, "exit");
      processes.set(id, { child, exited, path });
      // Демо: Этот блок работы вызывается отдельно, без входных параметров. Для работы обращается к «processes.delete». Ответ передаётся туда, откуда вызвали функцию.
      const forget = () => processes.delete(id);
      exited.then(forget, forget);
      child.unref();
      return { process_id: id, pid: child.pid };
    },

    // Демо: На вход получает поля объекта. Для работы обращается к «Error», «approve», «process.child.kill». Ответ передаётся туда, откуда вызвали функцию.
    async process_stop({ process_id: id }) {
      const process = processes.get(id);
      if (!process) throw Error("Процесс завершился или не запускался этим сеансом агента.");
      await approve("Остановить процесс " + process.path + " (PID " + process.child.pid + ")");
      if (processes.get(id) !== process || process.child.exitCode !== null || process.child.signalCode)
        return { process_id: id, stopped: true };
      if (!process.child.kill()) throw Error("Windows не завершила процесс.");
      await process.exited;
      return { process_id: id, stopped: true };
    },

    // Демо: На вход получает поля объекта. Для работы обращается к «directory», «approve», «Error». Ответ передаётся туда, откуда вызвали функцию.
    async directory_list({ path, offset = 0, limit = 100 }) {
      const target = await directory(path);
      await approve("Показать содержимое каталога " + target);
      if (await directory(target) !== target) throw Error("Каталог изменился.");
      const entries = [];
      let index = 0;
      for await (const entry of await opendir(target)) {
        if (index++ < offset) continue;
        if (entries.length === limit) return { path: target, entries, next_offset: offset + limit };
        entries.push({ name: entry.name, type: entry.isSymbolicLink() ? "link"
          : entry.isDirectory() ? "directory" : entry.isFile() ? "file" : "other" });
      }
      return { path: target, entries, next_offset: null };
    },

    // Демо: На вход получает поля объекта. Для работы обращается к «absolutePath», «test», «Error». Ответ передаётся туда, откуда вызвали функцию.
    async file_open({ path, mode, size, sha256, transfer_id }) {
      const requested = absolutePath(path);
      if (transfer_id !== undefined && !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(transfer_id))
        throw Error("Недопустимый идентификатор передачи.");
      const id = transfer_id ?? randomUUID();
      if (pendingOpens.has(id)) throw Error("Передача занята.");
      pendingOpens.add(id);
      try {
        if (mode === "read") {
          if (size !== undefined || sha256 !== undefined) throw Error("Для чтения достаточно пути и режима.");
          const target = await realpath(requested);
          absolutePath(target);
          const initial = await stat(target, { bigint: true });
          if (!initial.isFile() || initial.size > BigInt(FILE_LIMIT))
            throw Error("Нужен обычный файл размером до 512 МиБ.");
          if (completedTransfers.has(id)) throw Error("Идентификатор передачи уже используется.");
          const existing = transfers.get(id);
          if (existing) {
            if (existing.busy || existing.mode !== mode || existing.path !== target || existing.size !== Number(initial.size)
                || !stableRead(existing.initial, initial)) throw Error("Идентификатор передачи уже используется.");
            await approve("Продолжить чтение файла " + target + " (" + existing.size + " байт)");
            if (!stableRead(existing.initial, await existing.handle.stat({ bigint: true })))
              throw Error("Файл изменился при чтении.");
            existing.lastAccess = Date.now();
            return { transfer_id: id, size: existing.size, chunk_size: CHUNK_BYTES, offset: 0, sha256: existing.sha256 };
          }
          if (transfers.size + pendingOpens.size > maxTransfers) throw Error("Достигнут лимит открытых передач.");
          await approve("Разрешить чтение файла " + target + " (" + initial.size + " байт)");
          const handle = await open(target, "r");
          try {
            if (!stableRead(initial, await handle.stat({ bigint: true }))) throw Error("Файл изменился.");
            const digest = createHash("sha256");
            if (initial.size > 0n) {
              for await (const block of handle.createReadStream({ start: 0, end: Number(initial.size - 1n), autoClose: false }))
                digest.update(block);
            }
            if (!stableRead(initial, await handle.stat({ bigint: true }))) throw Error("Файл изменился при проверке SHA-256.");
            const checksum = digest.digest("hex");
            size = Number(initial.size);
            transfers.set(id, { mode, path: target, handle, initial, size, sha256: checksum, lastAccess: Date.now() });
            return { transfer_id: id, size, chunk_size: CHUNK_BYTES, offset: 0, sha256: checksum };
          } catch (error) {
            await handle.close();
            throw error;
          }
        } else {
          if (size === undefined || sha256 === undefined) throw Error("Для записи нужны size и sha256.");
          if (!Number.isSafeInteger(size) || size < 0 || size > FILE_LIMIT || !/^[a-f0-9]{64}$/.test(sha256))
            throw Error("Размер или SHA-256 передачи недопустимы.");
          const folder = await directory(dirname(requested));
          const name = basename(requested);
          if (!name || /[ .]$/.test(name) || /^(?:con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])(?:\.|$)/i.test(name))
            throw Error("Недопустимое имя файла Windows.");
          const final = join(folder, name);

          const completed = completedTransfers.get(id);
          if (completed) {
            if (completed.mode !== mode || completed.final !== final || completed.size !== size || completed.sha256 !== sha256)
              throw Error("Идентификатор передачи уже используется.");
            await approve("Проверить завершённую передачу файла " + final + " (" + size + " байт)");
            if (!stableRead(completed.finalStat, await stat(final, { bigint: true })))
              throw Error("Файл изменился после передачи.");
            completed.lastAccess = Date.now();
            return { transfer_id: id, size, chunk_size: CHUNK_BYTES, offset: size, sha256, complete: true };
          }

          const existing = transfers.get(id);
          if (existing) {
            if (existing.busy || existing.mode !== mode || existing.final !== final || existing.size !== size || existing.sha256 !== sha256)
              throw Error("Идентификатор передачи уже используется.");
            await approve("Продолжить запись нового файла " + final + " (" + size + " байт, SHA-256 " + sha256 + ")");
            if (await directory(folder) !== folder) throw Error("Каталог изменился.");
            existing.lastAccess = Date.now();
            return { transfer_id: id, size, chunk_size: CHUNK_BYTES, offset: existing.offset, sha256, complete: false };
          }

          if (transfers.size + pendingOpens.size > maxTransfers) throw Error("Достигнут лимит открытых передач.");
          await requireAbsent(final);
          await approve("Создать файл " + final + "\nРазмер: " + size + "\nSHA-256: " + sha256);
          if (await directory(folder) !== folder) throw Error("Каталог изменился.");
          await requireAbsent(final);
          const temp = join(folder, ".terminal-hub-" + id + ".part");
          const handle = await open(temp, "wx+");
          transfers.set(id, { mode, handle, temp, final, size, sha256, offset: 0, lastAccess: Date.now() });
        }
        return { transfer_id: id, size, chunk_size: CHUNK_BYTES, offset: 0, sha256, complete: false };
      } finally {
        pendingOpens.delete(id);
      }
    },

    // Демо: На вход получает поля объекта. Для работы обращается к «useTransfer». Ответ передаётся туда, откуда вызвали функцию.
    async file_read_chunk({ transfer_id: id, offset, length = CHUNK_BYTES }) {
      return useTransfer(id, "read", async ({ handle, initial, size }) => {
        if (offset > size) throw Error("Смещение за концом файла.");
        const bytes = Buffer.alloc(Math.min(length, size - offset));
        let read = 0;
        while (read < bytes.length) {
          const { bytesRead } = await handle.read(bytes, read, bytes.length - read, offset + read);
          if (!bytesRead) throw Error("Файл изменился при чтении.");
          read += bytesRead;
        }
        if (!stableRead(initial, await handle.stat({ bigint: true }))) throw Error("Файл изменился при чтении.");
        const next = offset + read;
        return { offset, next_offset: next, eof: next === size, data_base64: bytes.toString("base64") };
      });
    },

    // Демо: На вход получает поля объекта. Для работы обращается к «canonicalBlock», «digest», «update». Ответ передаётся туда, откуда вызвали функцию.
    async file_write_chunk({ transfer_id: id, offset, data_base64: data }) {
      const bytes = canonicalBlock(data);
      const hash = createHash("sha256").update(bytes).digest("hex");
      return useTransfer(id, "write", async (transfer) => {
        if (transfer.committed) throw Error("Файл уже опубликован.");
        if (transfer.lastBlock?.offset === offset && transfer.lastBlock.hash === hash)
          return { next_offset: transfer.offset };
        if (offset !== transfer.offset || offset + bytes.length > transfer.size)
          throw Error("Ожидаемое смещение: " + transfer.offset + ". Размер файла: " + transfer.size);
        let written = 0;
        while (written < bytes.length) {
          const { bytesWritten } = await transfer.handle.write(bytes, written, bytes.length - written, offset + written);
          if (!bytesWritten) throw Error("Не удалось записать блок.");
          written += bytesWritten;
        }
        transfer.lastBlock = { offset, hash };
        transfer.offset += written;
        return { next_offset: transfer.offset };
      });
    },

    // Демо: На вход получает поля объекта. Для работы обращается к «stableRead», «stat», «Error». Ответ передаётся туда, откуда вызвали функцию.
    async file_commit({ transfer_id: id }) {
      const completed = completedTransfers.get(id);
      if (completed) {
        if (!stableRead(completed.finalStat, await stat(completed.final, { bigint: true })))
          throw Error("Файл изменился после передачи.");
        completed.lastAccess = Date.now();
        return completed.committed;
      }
      return useTransfer(id, "write", async (transfer) => {
        if (transfer.committed) return transfer.committed;
        if (transfer.offset !== transfer.size) throw Error("Записаны не все блоки.");
        const { handle, final, temp } = transfer;
        await handle.sync();
        const initial = await handle.stat({ bigint: true });
        const hash = createHash("sha256");
        for await (const block of handle.createReadStream({ start: 0, autoClose: false })) hash.update(block);
        if (hash.digest("hex") !== transfer.sha256 || initial.size !== BigInt(transfer.size)
            || !stableRead(initial, await stat(temp, { bigint: true })))
          throw Error("Размер или SHA-256 не совпадают.");
        if (await directory(dirname(final)) !== dirname(final)) throw Error("Каталог изменился.");
        await link(temp, final);
        transfer.committed = { path: final, size: transfer.size, sha256: transfer.sha256 };
        await handle.close();
        transfer.handle = undefined;
        await unlink(temp);
        transfer.temp = undefined;
        transfer.finalStat = await stat(final, { bigint: true });
        transfer.lastAccess = Date.now();
        transfers.delete(id);
        rememberCompleted(id, transfer);
        return transfer.committed;
      });
    },

    // Демо: На вход получает поля объекта. Для работы обращается к «completedTransfers.delete», «useTransfer». Ответ передаётся туда, откуда вызвали функцию.
    async file_close({ transfer_id: id }) {
      const completed = completedTransfers.get(id);
      if (completed) {
        completedTransfers.delete(id);
        return { closed: true };
      }
      if (!transfers.has(id)) return { closed: true };
      return useTransfer(id, undefined, async (transfer) => {
        await discard(id, transfer);
        return { closed: true };
      });
    },
  };
  return handlers;
}

