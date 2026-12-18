// Демо: Это временная папка ответов, которые уже готовы, но ещё не подтверждены сервером.
// Демо: Например: команда вернула 42, Wi-Fi пропал, а после подключения ноутбук отправил сохранённое 42.
import { randomUUID } from "node:crypto";
import { link, lstat, mkdir, open, readdir, stat, unlink } from "node:fs/promises";
import { spawn } from "node:child_process";
import { join } from "node:path";
import { restrictedEnvironment } from "./runtime.mjs";

const ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MIB = 1024 * 1024;
const DEFAULT_LIMITS = Object.freeze({
  maxRecordBytes: 6 * MIB,
  maxEntries: 128,
  maxBytes: 128 * MIB,
  ttlMs: 24 * 60 * 60_000,
  tempTtlMs: 60_000,
});
const MAX_HELPER_OUTPUT = 9 * MIB;
const HELPER_TIMEOUT_MS = 30_000;

const helperScript = String.raw`
$ErrorActionPreference = 'Stop'
try {
    Add-Type -AssemblyName System.Security -ErrorAction Stop | Out-Null
    $scope = [System.Security.Cryptography.DataProtectionScope]::CurrentUser
    while ($null -ne ($line = [Console]::In.ReadLine())) {
        if ($line.Length -lt 5 -or $line.Length -gt 9437184) { exit 1 }
        $bytes = [Convert]::FromBase64String($line.Substring(1))
        try {
            switch ($line[0]) {
                'P' { $output = [System.Security.Cryptography.ProtectedData]::Protect($bytes, $null, $scope) }
                'U' { $output = [System.Security.Cryptography.ProtectedData]::Unprotect($bytes, $null, $scope) }
                default { exit 1 }
            }
            [Console]::Out.WriteLine([Convert]::ToBase64String($output))
            [Console]::Out.Flush()
        } finally {
            [Array]::Clear($bytes, 0, $bytes.Length)
            if ($null -ne $output) { [Array]::Clear($output, 0, $output.Length) }
            $output = $bytes = $line = $null
        }
    }
} catch {
    exit 1
}
`;
const encodedHelper = Buffer.from(helperScript, "utf16le").toString("base64");

// Демо: На вход получает «code». Для работы обращается к «Object.assign», «Error». Ответ передаётся туда, откуда вызвали функцию.
function codedError(code) {
  return Object.assign(new Error(code), { code });
}

// Демо: Этот блок работы вызывается отдельно, без входных параметров. Для работы обращается к «codedError». Ответ передаётся туда, откуда вызвали функцию.
function powershellPath() {
  const root = process.env.SystemRoot ?? process.env.WINDIR;
  if (!root) throw codedError("DPAPI_HELPER_UNAVAILABLE");
  return join(root, "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
}

// Один запрос в работе. По каналу передаются только код операции и base64.
// После ошибки закрываем процесс, чтобы его запоздавший ответ не попал к следующему запросу.
// Демо: Этот блок работы вызывается отдельно, без входных параметров. Ответ передаётся туда, откуда вызвали функцию.
export function createDpapiProtector({
  spawnImpl = spawn, executable = powershellPath(), idleMs = 60_000, timeoutMs = HELPER_TIMEOUT_MS,
} = {}) {
  let helper, idle, pending, tail = Promise.resolve();
  // Демо: На вход получает «child», «reason». Для работы обращается к «clearTimeout», «codedError», «child.kill».
  function retire(child, reason = "DPAPI_HELPER_UNAVAILABLE") {
    if (!child || child !== helper) return;
    helper = undefined;
    clearTimeout(idle);
    const current = pending;
    pending = undefined;
    if (current) {
      clearTimeout(current.timer);
      current.reject(codedError(reason));
    }
    try { child.kill(); } catch {}
  }

  // Демо: На вход получает «child», «active». Для работы обращается к «handle.ref», «handle.unref».
  function keepAlive(child, active) {
    for (const handle of [child, child.stdin, child.stdout]) {
      if (active) handle.ref?.();
      else handle.unref?.();
    }
  }

  // Демо: Этот блок работы вызывается отдельно, без входных параметров. Для работы обращается к «spawnImpl», «restrictedEnvironment», «codedError». Ответ передаётся туда, откуда вызвали функцию.
  function start() {
    let child;
    try {
      child = spawnImpl(executable,
        ["-NoLogo", "-NoProfile", "-NonInteractive", "-EncodedCommand", encodedHelper],
        { env: restrictedEnvironment(), windowsHide: true, stdio: ["pipe", "pipe", "ignore"] });
    } catch {
      throw codedError("DPAPI_HELPER_UNAVAILABLE");
    }
    helper = child;
    // Демо: Этот блок работы вызывается отдельно, без входных параметров. Для работы обращается к «retire». Ответ передаётся туда, откуда вызвали функцию.
    const unavailable = () => retire(child);
    // Демо: Этот обработчик запускается, когда приходит событие «ошибка».
    child.on("error", unavailable);
    // Демо: Этот обработчик запускается, когда приходит событие «закрытие соединения или потока». Для работы обращается к «retire». Ответ передаётся туда, откуда вызвали функцию.
    child.once("close", () => retire(child, "DPAPI_OPERATION_FAILED"));
    // Демо: Этот обработчик запускается, когда приходит событие «ошибка».
    child.stdin.on("error", unavailable);
    // Демо: Этот обработчик запускается, когда приходит событие «ошибка».
    child.stdout.on("error", unavailable);
    // Демо: Этот обработчик запускается, когда приходит событие «новый кусок данных». Для работы обращается к «retire», «chunk.indexOf», «Buffer.concat». Ответ передаётся туда, откуда вызвали функцию.
    child.stdout.on("data", chunk => {
      if (child !== helper) return;
      const request = pending;
      if (!request) return retire(child, "DPAPI_INVALID_RESPONSE");
      request.length += chunk.length;
      if (request.length > MAX_HELPER_OUTPUT) return retire(child, "DPAPI_OUTPUT_TOO_LARGE");
      const end = chunk.indexOf(10);
      request.chunks.push(chunk);
      if (end < 0) return;
      if (end !== chunk.length - 1) return retire(child, "DPAPI_INVALID_RESPONSE");
      const encoded = Buffer.concat(request.chunks).toString("latin1").replace(/\r?\n$/, "");
      const decoded = Buffer.from(encoded, "base64");
      if (!decoded.length || decoded.toString("base64") !== encoded)
        return retire(child, "DPAPI_INVALID_RESPONSE");
      pending = undefined;
      clearTimeout(request.timer);
      keepAlive(child, false);
      idle = setTimeout(() => retire(child), idleMs);
      idle.unref?.();
      request.resolve(decoded);
    });
    return child;
  }

  // Демо: На вход получает «action», «bytes». Для работы обращается к «clearTimeout», «start», «keepAlive». Ответ передаётся туда, откуда вызвали функцию.
  async function exchange(action, bytes) {
    clearTimeout(idle);
    const child = helper ?? start();
    keepAlive(child, true);
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => retire(child, "DPAPI_HELPER_TIMEOUT"), timeoutMs);
      pending = { resolve, reject, chunks: [], length: 0, timer };
      try {
        child.stdin.write((action === "protect" ? "P" : "U") + bytes.toString("base64") + "\n", "ascii");
      } catch { retire(child); }
    });
  }

  // Демо: На вход получает «action», «bytes». Для работы обращается к «Buffer.isBuffer», «codedError». Ответ передаётся туда, откуда вызвали функцию.
  function protect(action, bytes) {
    if (!["protect", "unprotect"].includes(action) || !Buffer.isBuffer(bytes) || !bytes.length ||
        bytes.length > DEFAULT_LIMITS.maxRecordBytes + 4096)
      return Promise.reject(codedError("DPAPI_INVALID_REQUEST"));
    const operation = tail.then(() => exchange(action, bytes));
    tail = operation.catch(() => {});
    return operation;
  }
  // Демо: Этот блок работы вызывается отдельно, без входных параметров. Для работы обращается к «retire». Ответ передаётся туда, откуда вызвали функцию.
  protect.close = () => retire(helper);
  return protect;
}

// Демо: На вход получает «payload». Для работы обращается к «Array.isArray», «ID.test», «Number.isSafeInteger». Ответ передаётся туда, откуда вызвали функцию.
function validatePayload(payload) {
  if (!payload || Array.isArray(payload) || typeof payload !== "object" ||
      Object.keys(payload).length !== 3 || !ID.test(payload.id ?? "") ||
      !Number.isSafeInteger(payload.executionMs) || payload.executionMs < 0 ||
      !payload.result || Array.isArray(payload.result) || typeof payload.result !== "object")
    throw codedError("OUTBOX_INVALID_RECORD");
  return payload.id.toLowerCase();
}

// Демо: Этот блок работы вызывается отдельно, без входных параметров. Для работы обращается к «codedError». Ответ передаётся туда, откуда вызвали функцию.
function defaultDirectory() {
  const local = process.env.LOCALAPPDATA;
  if (!local) throw codedError("OUTBOX_UNAVAILABLE");
  return join(local, "TerminalHub", "result-outbox");
}

// Демо: Этот блок работы вызывается отдельно, без входных параметров. Для работы обращается к «Number.isSafeInteger», «codedError», «Object.freeze». Ответ передаётся туда, откуда вызвали функцию.
export function createResultOutbox({
  directory = defaultDirectory(),
  protect = createDpapiProtector(),
  now = Date.now,
  limits: overrides = {},
  fs = { link, lstat, mkdir, open, readdir, stat, unlink },
  onError = () => {},
} = {}) {
  const limits = { ...DEFAULT_LIMITS, ...overrides };
  if (!Number.isSafeInteger(limits.maxRecordBytes) || limits.maxRecordBytes < 1024 ||
      !Number.isSafeInteger(limits.maxEntries) || limits.maxEntries < 1 ||
      !Number.isSafeInteger(limits.maxBytes) || limits.maxBytes < limits.maxRecordBytes ||
      !Number.isSafeInteger(limits.ttlMs) || limits.ttlMs < 1000 ||
      !Number.isSafeInteger(limits.tempTtlMs) || limits.tempTtlMs < 1000)
    throw codedError("OUTBOX_INVALID_LIMITS");
  let mutation = Promise.resolve();

  // Демо: На вход получает «id». Для работы обращается к «id.toLowerCase». Ответ передаётся туда, откуда вызвали функцию.
  const finalPath = id => join(directory, id.toLowerCase() + ".dpapi");
  // Демо: На вход получает «operation». Ответ передаётся туда, откуда вызвали функцию.
  const serialize = operation => {
    const result = mutation.then(operation, operation);
    mutation = result.catch(() => {});
    return result;
  };

  // Демо: Этот блок работы вызывается отдельно, без входных параметров. Для работы обращается к «fs.mkdir», «fs.lstat», «info.isDirectory».
  async function ensureDirectory() {
    await fs.mkdir(directory, { recursive: true, mode: 0o700 });
    const info = await fs.lstat(directory);
    if (!info.isDirectory() || info.isSymbolicLink()) throw codedError("OUTBOX_UNSAFE_DIRECTORY");
  }

  // Демо: На вход получает «id». Для работы обращается к «finalPath», «fs.lstat», «codedError». Ответ передаётся туда, откуда вызвали функцию.
  async function readInternal(id) {
    const path = finalPath(id);
    let info;
    try { info = await fs.lstat(path); }
    catch (error) {
      if (error.code === "ENOENT") return null;
      throw codedError("OUTBOX_READ_FAILED");
    }
    if (!info.isFile() || info.isSymbolicLink() || info.size < 1 || info.size > limits.maxRecordBytes + 4096)
      throw codedError("OUTBOX_INVALID_FILE");
    let encrypted;
    try { encrypted = await fs.open(path, "r"); }
    catch { throw codedError("OUTBOX_READ_FAILED"); }
    let ciphertext;
    try { ciphertext = await encrypted.readFile(); }
    finally { await encrypted.close(); }
    let plaintext;
    try { plaintext = await protect("unprotect", ciphertext); }
    catch { throw codedError("OUTBOX_DECRYPT_FAILED"); }
    if (!Buffer.isBuffer(plaintext) || plaintext.length > limits.maxRecordBytes)
      throw codedError("OUTBOX_INVALID_RECORD");
    let payload;
    try { payload = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(plaintext)); }
    catch { throw codedError("OUTBOX_INVALID_RECORD"); }
    if (validatePayload(payload) !== id.toLowerCase()) throw codedError("OUTBOX_ID_MISMATCH");
    return payload;
  }

  // Демо: Этот блок работы вызывается отдельно, без входных параметров. Для работы обращается к «now», «fs.readdir», «test».
  async function removeExpiredAndTemporary() {
    const nowMs = now();
    for (const name of await fs.readdir(directory)) {
      if (!/^[0-9a-f-]{36}\.[0-9a-f-]{36}\.tmp$/i.test(name)) continue;
      const path = join(directory, name);
      let info;
      try { info = await fs.lstat(path); } catch { continue; }
      if (info.isFile() && !info.isSymbolicLink() && nowMs - info.mtimeMs >= limits.tempTtlMs)
        await fs.unlink(path).catch(() => {});
    }
  }

  // Демо: Этот блок работы вызывается отдельно, без входных параметров. Для работы обращается к «fs.readdir», «test», «fs.lstat». Ответ передаётся туда, откуда вызвали функцию.
  async function recordsUsage() {
    let entries = 0, bytes = 0;
    for (const name of await fs.readdir(directory)) {
      if (!/^[0-9a-f-]{36}\.dpapi$/i.test(name)) continue;
      let info;
      try { info = await fs.lstat(join(directory, name)); }
      catch (error) {
        if (error.code === "ENOENT") continue;
        throw codedError("OUTBOX_READ_FAILED");
      }
      if (!info.isFile() || info.isSymbolicLink()) throw codedError("OUTBOX_INVALID_FILE");
      entries++;
      bytes += info.size;
    }
    return { entries, bytes };
  }

  // Демо: На вход получает «reservedEntries». Для работы обращается к «Number.isSafeInteger», «codedError», «ensureDirectory». Ответ передаётся туда, откуда вызвали функцию.
  async function capacityFor(reservedEntries = 0) {
    if (!Number.isSafeInteger(reservedEntries) || reservedEntries < 0)
      throw codedError("OUTBOX_INVALID_RESERVATION");
    if (reservedEntries > limits.maxEntries) return false;
    await ensureDirectory();
    const usage = await recordsUsage();
    const reservationBytes = reservedEntries * (limits.maxRecordBytes + 4096);
    return usage.entries + reservedEntries <= limits.maxEntries &&
      usage.bytes + reservationBytes <= limits.maxBytes;
  }

  // Демо: Записывает файл целиком до того, как он появится под постоянным именем. Читающий процесс не столкнётся с недописанным ответом.
  async function writeAtomic(id, ciphertext) {
    const destination = finalPath(id);
    const temporary = join(directory, `${id}.${randomUUID()}.tmp`);
    let handle;
    try {
      handle = await fs.open(temporary, "wx", 0o600);
      await handle.writeFile(ciphertext);
      await handle.sync();
      await handle.close();
      handle = undefined;
      await fs.link(temporary, destination);
    } catch (error) {
      if (error.code === "EEXIST") throw codedError("OUTBOX_CONFLICT");
      throw codedError("OUTBOX_WRITE_FAILED");
    } finally {
      await handle?.close().catch(() => {});
      await fs.unlink(temporary).catch(() => {});
    }
  }

  // Демо: Кладём готовый ответ на диск перед обращением к серверу.
  // Демо: Если ноутбук потеряет связь, не придётся снова выполнять команду лишь ради её результата.
  async function save(payload) {
    const id = validatePayload(payload);
    let serialized;
    try { serialized = Buffer.from(JSON.stringify(payload), "utf8"); }
    catch { throw codedError("OUTBOX_INVALID_RECORD"); }
    if (serialized.length > limits.maxRecordBytes) throw codedError("OUTBOX_RECORD_TOO_LARGE");
    return serialize(async () => {
      await ensureDirectory();
      await removeExpiredAndTemporary();
      const existing = await readInternal(id);
      if (existing) {
        if (JSON.stringify(existing) === JSON.stringify(payload)) return false;
        throw codedError("OUTBOX_CONFLICT");
      }
      const usage = await recordsUsage();
      if (usage.entries >= limits.maxEntries) throw codedError("OUTBOX_FULL");
      let encrypted;
      try { encrypted = await protect("protect", serialized); }
      catch { throw codedError("OUTBOX_PROTECT_FAILED"); }
      if (!Buffer.isBuffer(encrypted) || encrypted.length < 1 || encrypted.length > limits.maxRecordBytes + 4096)
        throw codedError("OUTBOX_PROTECT_FAILED");
      if (usage.bytes + encrypted.length > limits.maxBytes) throw codedError("OUTBOX_FULL");
      await writeAtomic(id, encrypted);
      return true;
    });
  }

  // Демо: На вход получает «id». Для работы обращается к «ID.test», «codedError», «ensureDirectory». Ответ передаётся туда, откуда вызвали функцию.
  async function read(id) {
    if (typeof id !== "string" || !ID.test(id)) throw codedError("OUTBOX_INVALID_ID");
    await ensureDirectory();
    return readInternal(id.toLowerCase());
  }

  // Демо: Собираем ранее сохранённые ответы для восстановления отправки.
  async function list() {
    return serialize(async () => {
      await ensureDirectory();
      await removeExpiredAndTemporary();
      const names = (await fs.readdir(directory))
        .filter(name => /^[0-9a-f-]{36}\.dpapi$/i.test(name));
      const entries = [];
      for (const name of names) {
        const id = name.slice(0, -6).toLowerCase();
        try {
          const info = await fs.lstat(join(directory, name));
          if (!info.isFile() || info.isSymbolicLink() || info.size > limits.maxRecordBytes + 4096) {
            const error = codedError("OUTBOX_INVALID_FILE");
            try { onError(id, error); } catch {}
            throw error;
          }
          const payload = await readInternal(id);
          if (payload) entries.push({ id, payload, savedAt: info.mtimeMs, size: info.size,
            overdue: now() - info.mtimeMs >= limits.ttlMs });
        } catch (error) {
          try { onError(id, error); } catch {}
          throw error;
        }
      }
      entries.sort((left, right) => left.savedAt - right.savedAt || left.id.localeCompare(right.id));
      return entries;
    });
  }

  // Демо: На вход получает «id». Для работы обращается к «ID.test», «codedError», «serialize». Ответ передаётся туда, откуда вызвали функцию.
  async function remove(id) {
    if (typeof id !== "string" || !ID.test(id)) throw codedError("OUTBOX_INVALID_ID");
    return serialize(async () => {
      await ensureDirectory();
      try { await fs.unlink(finalPath(id)); return true; }
      catch (error) {
        if (error.code === "ENOENT") return false;
        throw codedError("OUTBOX_REMOVE_FAILED");
      }
    });
  }

  return Object.freeze({ put: save, read, list, remove, capacityFor, directory,
    // Демо: Этот блок работы вызывается отдельно, без входных параметров. Для работы обращается к «protect.close». Ответ передаётся туда, откуда вызвали функцию.
    close: () => protect.close?.(), limits: Object.freeze(limits) });
}
