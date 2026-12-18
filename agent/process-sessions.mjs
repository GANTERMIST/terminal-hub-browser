import { randomUUID } from "node:crypto";
import { spawn, execFile } from "node:child_process";
import { access, realpath, stat } from "node:fs/promises";
import { join, normalize } from "node:path";
import { promisify } from "node:util";

const exec = promisify(execFile);
const MAX_SESSIONS = 20;
const MAX_BUFFER_BYTES = 256 * 1024;
const MAX_READ_BYTES = 64 * 1024;
const MAX_BUFFER_EVENTS = 4096;
const MAX_READ_EVENTS = 512;
const OUTPUT_PART_BYTES = 8192;
const MAX_WAIT_MS = 25000;
const EXITED_SESSION_TTL = 30 * 60_000;
const ID = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i;

function absolutePath(value) {
  if (typeof value !== "string" || !/^[a-z]:[\\/]/i.test(value) || /[\x00-\x1f<>:"|?*]/.test(value.slice(2)))
    throw Error("Укажите абсолютный путь Windows без специальных символов.");
  return normalize(value);
}

async function directory(value) {
  const result = await realpath(absolutePath(value));
  absolutePath(result);
  if (!(await stat(result)).isDirectory()) throw Error("Ожидается каталог.");
  return result;
}

function splitText(text) {
  const parts = [];
  let part = "", bytes = 0;
  for (const character of text) {
    const size = Buffer.byteLength(character);
    if (bytes && bytes + size > OUTPUT_PART_BYTES) {
      parts.push({ text: part, bytes });
      part = "";
      bytes = 0;
    }
    part += character;
    bytes += size;
  }
  if (part) parts.push({ text: part, bytes });
  return parts;
}

async function resolveShell(shell, env) {
  const system = env.SystemRoot ?? env.WINDIR;
  if (shell === "node") return { executable: process.execPath, args: ["-i"] };
  const executable = shell === "powershell"
    ? join(system, "System32", "WindowsPowerShell", "v1.0", "powershell.exe")
    : shell === "cmd"
      ? join(system, "System32", "cmd.exe")
      : await findOnPath(shell === "python" ? "python.exe" : "wsl.exe", env);
  try {
    await access(executable);
  } catch {
    throw Error("Выбранная оболочка недоступна на этом устройстве.");
  }
  const args = shell === "powershell" ? ["-NoLogo", "-NoProfile", "-NoExit"]
    : shell === "cmd" ? ["/Q"]
      : shell === "python" ? ["-i", "-q"] : [];
  return { executable, args };
}

async function findOnPath(name, env) {
  const where = join(env.SystemRoot ?? env.WINDIR, "System32", "where.exe");
  try {
    const { stdout } = await exec(where, [name], {
      env: { ...env, PATH: process.env.PATH ?? "" }, windowsHide: true, timeout: 3000, maxBuffer: 8192,
    });
    const path = stdout.split(/\r?\n/).map(value => value.trim()).find(Boolean);
    if (!path) throw Error();
    return await realpath(path);
  } catch {
    throw Error(name.startsWith("wsl") ? "WSL не найден на этом устройстве." : "Python не найден на этом устройстве.");
  }
}

export function createProcessSessions({ approve, env = process.env, spawnProcess = spawn, now = Date.now }) {
  const sessions = new Map();
  const pendingStarts = new Set();

  function sweep() {
    const threshold = now() - EXITED_SESSION_TTL;
    for (const [id, session] of sessions) {
      if (session.exit && session.lastAccess < threshold) sessions.delete(id);
    }
  }

  function getSession(id) {
    if (typeof id !== "string" || !ID.test(id)) throw Error("Недопустимый session_id.");
    const session = sessions.get(id);
    if (!session) throw Error("Сессия не найдена или срок хранения её вывода истёк.");
    session.lastAccess = now();
    return session;
  }

  function append(session, stream, data) {
    for (const part of splitText(data)) {
      session.output.push({ sequence: session.nextSequence++, stream, text: part.text });
      session.bufferBytes += part.bytes;
      while (session.bufferBytes > MAX_BUFFER_BYTES || session.output.length > MAX_BUFFER_EVENTS) {
        const old = session.output.shift();
        session.bufferBytes -= Buffer.byteLength(old.text);
      }
      for (const wake of session.waiters) wake();
    }
  }

  function available(session, offset) {
    const first = session.output[0]?.sequence ?? session.nextSequence;
    const truncated = offset < first;
    let next = Math.max(offset, first), bytes = 0;
    const events = [];
    for (const event of session.output) {
      if (event.sequence < next) continue;
      const size = Buffer.byteLength(event.text);
      if (events.length >= MAX_READ_EVENTS || bytes + size > MAX_READ_BYTES) break;
      events.push(event);
      bytes += size;
      next = event.sequence + 1;
    }
    return { events, next, truncated };
  }

  function waitForChange(session, timeout) {
    return new Promise(resolve => {
      let done = false;
      const finish = () => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        session.waiters.delete(finish);
        resolve();
      };
      const timer = setTimeout(finish, timeout);
      session.waiters.add(finish);
    });
  }

  return {
    async start_process({ shell, cwd }) {
      if (!new Set(["powershell", "cmd", "python", "node", "wsl"]).has(shell))
        throw Error("Поддерживаются только PowerShell, CMD, Python, Node.js и WSL.");
      sweep();
      const active = [...sessions.values()].filter(session => !session.exit).length;
      if (active + pendingStarts.size >= MAX_SESSIONS) throw Error("Достигнут лимит в 20 активных сессий.");
      const reservation = randomUUID();
      pendingStarts.add(reservation);
      try {
        const working = await directory(cwd ?? env.USERPROFILE);
        const command = await resolveShell(shell, env);
        await approve("Запустить интерактивную сессию " + shell + "\nРабочий каталог: " + working);
        if (await directory(working) !== working || await realpath(command.executable) !== command.executable)
          throw Error("Путь оболочки или каталога изменился.");
        const child = spawnProcess(command.executable, command.args, {
          cwd: working, env, windowsHide: true, stdio: ["pipe", "pipe", "pipe"],
        });
        await new Promise((resolve, reject) => {
          child.once("spawn", resolve);
          child.once("error", reject);
        });
        child.stdout.setEncoding("utf8");
        child.stderr.setEncoding("utf8");
        const session = {
          id: randomUUID(), shell, pid: child.pid, child, cwd: working,
          startedAt: now(), lastAccess: now(), output: [], bufferBytes: 0, nextSequence: 0,
          waiters: new Set(), exit: null,
        };
        // Завершение оболочки во время записи не должно прерывать другие сеансы MCP.
        child.stdin.on("error", () => { session.inputClosed = true; });
        child.stdout.on("data", value => append(session, "stdout", value));
        child.stderr.on("data", value => append(session, "stderr", value));
        child.once("close", (code, signal) => {
          session.exit = { code, signal };
          for (const wake of session.waiters) wake();
        });
        sessions.set(session.id, session);
        return { session_id: session.id, pid: child.pid, shell, cwd: working, next_offset: 0 };
      } finally {
        pendingStarts.delete(reservation);
      }
    },

    async read_process_output({ session_id: id, offset, wait_ms = 0 }, progress) {
      if (!Number.isSafeInteger(offset) || offset < 0 || offset > Number.MAX_SAFE_INTEGER
          || !Number.isSafeInteger(wait_ms) || wait_ms < 0 || wait_ms > MAX_WAIT_MS)
        throw Error("Недопустимые offset или wait_ms.");
      const session = getSession(id);
      if (offset > session.nextSequence) throw Error("offset находится за концом вывода.");
      await approve("Прочитать вывод сессии " + id + " с позиции " + offset);
      const deadline = now() + wait_ms;
      let cursor = offset, streamed = 0;
      while (wait_ms && !session.exit && now() < deadline) {
        const current = available(session, cursor);
        if (current.events.length) {
          for (const event of current.events) {
            if (typeof progress === "function") progress(++streamed, event.text.slice(-2048));
          }
          cursor = current.next;
          if (cursor < session.nextSequence || current.events.length >= MAX_READ_EVENTS ||
              current.events.reduce((sum, event) => sum + Buffer.byteLength(event.text), 0) >= MAX_READ_BYTES)
            break;
        }
        const left = deadline - now();
        if (left > 0 && !session.exit) await waitForChange(session, left);
      }
      const result = available(session, offset);
      session.lastAccess = now();
      return {
        session_id: id,
        events: result.events,
        next_offset: result.next,
        truncated: result.truncated,
        exited: session.exit !== null,
        ...(session.exit ? { exit_code: session.exit.code, signal: session.exit.signal } : {}),
      };
    },

    async interact_with_process({ session_id: id, input }) {
      if (typeof input !== "string" || !input.length || input.length > 4096 || input.includes("\0"))
        throw Error("Ввод должен содержать от 1 до 4096 символов без NUL.");
      const session = getSession(id);
      const stdin = session.child.stdin;
      if (session.exit || session.inputClosed || !stdin.writable) throw Error("Ввод в сессию закрыт.");
      await approve("Передать ввод сессии " + id + "\n" + JSON.stringify(input));
      if (session.exit || session.inputClosed || !stdin.writable) throw Error("Ввод в сессию закрыт.");
      if (!stdin.write(input)) await new Promise((resolve, reject) => {
        function finish() {
          stdin.off("drain", drained);
          stdin.off("error", closed);
          stdin.off("close", closed);
        }
        function drained() { finish(); resolve(); }
        function closed() { finish(); reject(Error("Ввод в сессию закрыт.")); }
        stdin.once("drain", drained);
        stdin.once("error", closed);
        stdin.once("close", closed);
      });
      return { session_id: id, written: input.length };
    },

    async list_sessions() {
      sweep();
      await approve("Показать интерактивные сессии Terminal Hub");
      return [...sessions.values()].map(session => ({
        session_id: session.id, shell: session.shell, pid: session.pid, cwd: session.cwd,
        started_at: session.startedAt, next_offset: session.nextSequence, exited: session.exit !== null,
        ...(session.exit ? { exit_code: session.exit.code, signal: session.exit.signal } : {}),
      }));
    },

    async terminate_process({ session_id: id }) {
      const session = getSession(id);
      await approve("Завершить интерактивную сессию " + id + " (PID " + session.pid + ")");
      if (sessions.get(id) !== session) throw Error("Состояние сессии изменилось.");
      if (!session.exit && !session.child.kill()) throw Error("Windows не завершила процесс.");
      if (!session.exit) await new Promise(resolve => session.child.once("close", resolve));
      session.lastAccess = now();
      return { session_id: id, stopped: true, exit_code: session.exit?.code ?? null };
    },
  };
}
