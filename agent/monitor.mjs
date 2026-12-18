// Демо: У агента есть два способа узнать о работе. По HTTP он время от времени сам спрашивает сервер.
// Демо: WebSocket — открытая линия: сервер может сразу сообщить «есть задание», но агент всё равно забирает его сам.
import { unlink, writeFile, stat, rename } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { watch, existsSync } from "node:fs";
import { join } from "node:path";
import WebSocket from "ws";
import { policy } from "../policy.mjs";

const base = join(process.env.LOCALAPPDATA || ".", "TerminalHub");
import project from "./project.json" with { type: "json" };
export const build = project.version+"."+project.build;
// Демо: Этот блок работы вызывается отдельно, без входных параметров. Для работы обращается к «stat». Ответ передаётся туда, откуда вызвали функцию.
export async function paused() {
  try { await stat(join(base,"pause.flag")); return true; }
  catch(e) { return e.code !== "ENOENT"; }
}
// Демо: Обновляем локальную отметку о работе агента для интерфейса и сторожа.
export async function heartbeat(info, directory = base) {
  const temporary = join(directory, `status.${randomUUID()}.tmp`);
  try {
    await writeFile(temporary, JSON.stringify({...info,build,at:Date.now()}), {flag:'wx'});
    await rename(temporary, join(directory, 'status.json'));
  } catch (error) {
    if (error.code !== 'EEXIST') await unlink(temporary).catch(() => {});
  }
}
// Демо: На вход получает поля объекта. Для работы обращается к «Object.hasOwn». Ответ передаётся туда, откуда вызвали функцию.
export function eventName({tool,args}) {
  if (!policy.actions.includes(tool) && !policy.diagnostics.includes(tool)) return "unknown";
  if(tool !== "call_local_mcp") return tool;
  const {source,tool:name}=args??{};
  return Object.hasOwn(policy.localTools,source) && policy.localTools[source].includes(name)
    ? [tool,source,name].join("/") : tool;
}
// Демо: На вход получает «result». Для работы обращается к «test». Ответ передаётся туда, откуда вызвали функцию.
export function category(result) {
  if (!result?.isError) return "ok";
  const detail = result.content?.[0]?.text ?? "";
  if (/timed_out"\s*:\s*true|timeout|timed out|истек/i.test(detail)) return "timeout";
  if (/отказ|не разреш|denied|запрещ|подтвержд/i.test(detail)) return "permission";
  if (/ENOENT|not found|не найден/i.test(detail)) return "missing";
  if (/exit_code|exitCode/.test(detail)) return "process";
  if (/ECONN|fetch failed|network/i.test(detail)) return "network";
  return "tool_error";
}
import { HttpsProxyAgent } from "https-proxy-agent";

// Демо: При открытии WebSocket агент предъявляет тот же ключ устройства в заголовке подключения.
function openSocket(url, headers) {
  if (process.env.HUB_HTTP_ONLY === "1") return;
  const endpoint = new URL("/agent/events", url);
  endpoint.protocol = "wss:";
  const proxy = process.env.HTTPS_PROXY || process.env.ALL_PROXY;
  if (proxy && !/^https?:\/\//i.test(proxy)) return;
  const agent = proxy ? new HttpsProxyAgent(proxy) : undefined;
  try {
    const socket = new WebSocket(endpoint, {
      headers, agent, handshakeTimeout: 8000, maxPayload: 8_000_000, perMessageDeflate: false,
    });
    // Демо: Этот обработчик запускается, когда приходит событие «закрытие соединения или потока». Для работы обращается к «agent.destroy». Ответ передаётся туда, откуда вызвали функцию.
    socket.once("close", () => agent?.destroy());
    return socket;
  } catch (error) {
    agent?.destroy();
    throw error;
  }
}

// Наблюдатель сокращает задержку кнопки в трее. На диске остаётся обычный флаг,
// поэтому при отсутствии событий файловой системы его подберёт следующий опрос.
// Демо: На вход получает «wake», «directory», «observe». Для работы обращается к «observe», «listener.once». Ответ передаётся туда, откуда вызвали функцию.
export function observeReconnect(wake, directory = base, observe = watch) {
  try {
    const listener = observe(directory, {persistent:false}, (_, name) => {
      if (name?.toLowerCase() === "reconnect.flag" && existsSync(join(directory,"reconnect.flag"))) wake();
    });
    // Демо: Этот обработчик запускается, когда приходит событие «ошибка». Для работы обращается к «listener.close». Ответ передаётся туда, откуда вызвали функцию.
    listener.once("error", () => listener.close());
    return listener;
  } catch { return null; }
}

// Демо: На вход получает «ws», «timeoutMs». Для работы обращается к «Promise». Ответ передаётся туда, откуда вызвали функцию.
function waitForOpen(ws, timeoutMs) {
  if (!ws || ws.readyState !== WebSocket.CONNECTING) return;
  return new Promise(resolve => {
    // Демо: Этот блок работы вызывается отдельно, без входных параметров. Для работы обращается к «clearTimeout», «ws.off».
    function finish() {
      clearTimeout(timer);
      ws.off("open", finish);
      ws.off("error", finish);
      ws.off("close", finish);
      resolve();
    }
    const timer = setTimeout(finish, timeoutMs);
    // Демо: Этот обработчик запускается, когда приходит событие «открытие соединения».
    ws.once("open", finish);
    // Демо: Этот обработчик запускается, когда приходит событие «ошибка».
    ws.once("error", finish);
    // Демо: Этот обработчик запускается, когда приходит событие «закрытие соединения или потока».
    ws.once("close", finish);
  });
}

// Демо: Подключаем быстрые уведомления: они будят опрос, когда появляется работа.
export function wakeChannel(url, headers, {
  open = openSocket, reconnect = () => unlink(join(base,"reconnect.flag")), random = Math.random,
} = {}) {
  let socket, next = 0, retries = 0, resume, pending = false;
  let established = false, reconnectTimer, generation = 0;
  const requests = new Map();
  let sequence = 0;
  // Демо: Этот блок работы вызывается отдельно, без входных параметров. Для работы обращается к «resume».
  function wake() {
    if (resume) resume();
    else pending = true;
  }
  // Демо: На вход получает «ws», «manual». Для работы обращается к «clearTimeout», «Math.min», «Math.round».
  function disconnect(ws, manual = false) {
    if (socket !== ws) return;
    socket = null;
    clearTimeout(reconnectTimer);
    if (!manual) {
      // Быстрая первая попытка только после работавшего соединения.
      const delay = established ? 750 : Math.min(120000, 5000 * 2 ** Math.min(retries++, 5));
      const waitMs = Math.round(delay * (0.8 + 0.2 * random()));
      next = Date.now() + waitMs;
      if (established) {
        reconnectTimer = setTimeout(wake, waitMs);
        reconnectTimer.unref?.();
      }
    }
    established = false;
    for (const finish of requests.values()) finish(null);
  }
  // Демо: На вход получает «ws». Для работы обращается к «disconnect», «ws.terminate».
  function terminate(ws) {
    if (socket !== ws) return;
    disconnect(ws);
    ws.terminate();
  }
  // Демо: Этот блок работы вызывается отдельно, без входных параметров. Для работы обращается к «Date.now», «open», «clearTimeout».
  function connect() {
    if (socket || Date.now() < next) return;
    const ws = open(url, headers);
    if (!ws) return;
    clearTimeout(reconnectTimer);
    socket = ws;
    // Демо: Этот обработчик запускается, когда приходит событие «открытие соединения». Для работы обращается к «wake».
    ws.on("open", () => { if (socket === ws) { generation++; wake(); } });
    // Демо: Этот обработчик запускается, когда приходит событие «новое сообщение». Для работы обращается к «wake», «Array.isArray», «terminate». Ответ передаётся туда, откуда вызвали функцию.
    ws.on("message", data => {
      if (socket !== ws) return;
      const text = String(data);
      if (text === "ready") return wake();
      try {
        const { seq, response } = JSON.parse(text);
        if (!requests.has(seq)) return;
        if (!response || typeof response !== "object" || Array.isArray(response)) return terminate(ws);
        established = true;
        retries = 0;
        requests.get(seq)(response);
      } catch { terminate(ws); }
    });
    // Демо: Этот обработчик запускается, когда приходит событие «ошибка». Для работы обращается к «terminate». Ответ передаётся туда, откуда вызвали функцию.
    ws.on("error", () => terminate(ws));
    // Демо: Этот обработчик запускается, когда приходит событие «закрытие соединения или потока». Для работы обращается к «disconnect». Ответ передаётся туда, откуда вызвали функцию.
    ws.on("close", () => disconnect(ws));
  }
  // Демо: Этот блок работы вызывается отдельно, без входных параметров. Ответ передаётся туда, откуда вызвали функцию.
  function online() { return socket?.readyState === WebSocket.OPEN; }
  return {
    // Демо: Этот блок работы вызывается отдельно, без входных параметров. Для работы обращается к «reconnect», «disconnect», «previous.terminate».
    async connect() {
      let manual = false;
      try {
        await reconnect();
        manual = true;
        const previous = socket;
        if (previous) { disconnect(previous, true); previous.terminate(); }
        retries = next = 0;
      } catch {}
      const restoring = manual || (!socket && next > 0 && Date.now() >= next);
      try {
        connect();
        // Сначала даём новому WebSocket открыться. Затем остаётся обычный HTTPS.
        if (restoring) await waitForOpen(socket, 1200);
      } catch { next = Date.now() + 30000; }
    },
    online,
    // Демо: Этот блок работы вызывается отдельно, без входных параметров. Ответ передаётся туда, откуда вызвали функцию.
    generation: () => generation,
    wake,
    // Демо: На вход получает «path», «body». Для работы обращается к «online», «Buffer.byteLength», «Promise». Ответ передаётся туда, откуда вызвали функцию.
    async request(path, body) {
      if (!online() || !["/agent/poll", "/agent/finish"].includes(path)) return null;
      const ws = socket, seq = ++sequence;
      const frame = JSON.stringify({ seq, path, body });
      if (Buffer.byteLength(frame) > 950000) return null;
      return new Promise(resolve => {
        // Демо: Этот блок работы вызывается отдельно, без входных параметров. Для работы обращается к «terminate». Ответ передаётся туда, откуда вызвали функцию.
        const fail = () => terminate(ws);
        const timer = setTimeout(fail, 4000);
        requests.set(seq, response => {
          clearTimeout(timer);
          requests.delete(seq);
          if (response === null && path === '/agent/poll') wake();
          resolve(response);
        });
        try { ws.send(frame, error => { if (error && requests.has(seq)) fail(); }); }
        catch { fail(); }
      });
    },
    // Демо: На вход получает «ms». Для работы обращается к «Promise». Ответ передаётся туда, откуда вызвали функцию.
    wait(ms) {
      if (pending) { pending = false; return Promise.resolve(); }
      return new Promise(resolve => {
        const timer = setTimeout(() => resume(), ms);
        // Демо: Этот блок работы вызывается отдельно, без входных параметров. Для работы обращается к «clearTimeout».
        resume = () => { clearTimeout(timer); resume = null; resolve(); };
      });
    },
  };
}
