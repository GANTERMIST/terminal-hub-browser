// Демо: Раздельно проверяет DNS и HTTPS. Так можно отличить проблему разрешения имени от недоступности адреса.
import { lookup } from "node:dns/promises";
import https from "node:https";
import project from "./project.json" with { type: "json" };
import { connectionFailure } from "./transport.mjs";

// Демо: Проверяет, получается ли найти сетевой адрес сервера по имени.
export async function dnsStatus(hostname, resolve = lookup, timeoutMs = 5000) {
  let timer;
  try {
    const records = await Promise.race([
      resolve(hostname, { all: true, verbatim: true }),
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(Object.assign(Error("DNS diagnostic timed out"), { code: "ERR_DNS_TIMEOUT" })), timeoutMs);
      }),
    ]);
    const families = [...new Set(records.map(record => record.family))].sort();
    return { hostname, ok: records.length > 0, addressCount: records.length, families };
  } catch (error) {
    return { hostname, ok: false, failure: connectionFailure(error) };
  } finally {
    clearTimeout(timer);
  }
}

// Демо: На вход получает «origin». Для работы обращается к «URL», «agentFactory», «connectionFailure». Ответ передаётся туда, откуда вызвали функцию.
export async function directHttpsStatus(origin = project.workerOrigin, {
  requestImpl = (url, options) => https.request(url, options),
  agentFactory = () => new https.Agent({ keepAlive: false, maxSockets: 1 }),
  timeoutMs = 5000,
} = {}) {
  const target = new URL(origin);
  if (target.protocol !== "https:" || target.username || target.password)
    return { hostname: target.hostname, mode: "direct", tls: null, serverReachable: false,
      failure: { phase: "configuration", code: "INVALID_ORIGIN" } };

  let agent;
  try { agent = agentFactory(); }
  catch (error) {
    return { hostname: target.hostname, mode: "direct", tcpConnected: false, tls: null,
      serverReachable: false, failure: connectionFailure(error) };
  }

  return new Promise(resolve => {
    let request;
    let tcpConnected = false;
    let tlsConnected = false;
    let settled = false;
    // Демо: На вход получает «result». Для работы обращается к «clearTimeout», «agent.destroy».
    const finish = result => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      try { agent.destroy(); } catch {}
      resolve(result);
    };
    // Демо: На вход получает «error». Для работы обращается к «connectionFailure», «finish».
    const failed = error => {
      let failure = connectionFailure(error);
      if (tcpConnected && !tlsConnected && failure.phase !== "dns")
        failure = { ...failure, phase: "tls" };
      finish({ hostname: target.hostname, mode: "direct", tcpConnected,
        tls: tlsConnected ? true : tcpConnected ? false : null, serverReachable: false, failure });
    };
    const timer = setTimeout(() => {
      const code = !tcpConnected ? "UND_ERR_CONNECT_TIMEOUT"
        : !tlsConnected ? "ERR_TLS_HANDSHAKE_TIMEOUT" : "UND_ERR_HEADERS_TIMEOUT";
      const error = Object.assign(new Error("Direct HTTPS diagnostic timed out"), { code });
      if (request) request.destroy(error);
      else failed(error);
    }, timeoutMs);
    timer.unref?.();

    try {
      request = requestImpl(new URL("/", target), {
        method: "GET",
        agent,
        rejectUnauthorized: true,
        maxHeaderSize: 8192,
      });
      // Демо: Этот обработчик запускается, когда приходит событие «socket». Для работы обращается к «socket.once».
      request.once("socket", socket => {
        tcpConnected = !socket.connecting;
        // Демо: Этот обработчик запускается, когда приходит событие «connect».
        socket.once("connect", () => { tcpConnected = true; });
        // Демо: Этот обработчик запускается, когда приходит событие «secureConnect».
        socket.once("secureConnect", () => { tlsConnected = true; });
      });
      // Демо: Этот обработчик запускается, когда приходит событие «response». Для работы обращается к «finish», «response.destroy».
      request.once("response", response => {
        const httpStatus = response.statusCode;
        finish({ hostname: target.hostname, mode: "direct", tcpConnected: true,
          tls: true, serverReachable: true, httpStatus });
        response.destroy();
      });
      // Демо: Этот обработчик запускается, когда приходит событие «ошибка».
      request.once("error", failed);
      request.end();
    } catch (error) {
      failed(error);
    }
  });
}
