// Демо: Здесь собрана отправка запросов в облако.
// Демо: Если сервер не отвечает, этот файл отличает некоторые причины сбоя и ограничивает ожидание.
import { Agent, EnvHttpProxyAgent, fetch } from "undici";
import project from "./project.json" with { type: "json" };

const safeCode = /^(?:UND_ERR_[A-Z_]{1,32}|E[A-Z0-9_]{1,40}|ERR_[A-Z0-9_]{1,64}|CERT_[A-Z0-9_]{1,48}|UNABLE_TO_[A-Z0-9_]{1,48}|SELF_SIGNED_CERT_IN_CHAIN|DEPTH_ZERO_SELF_SIGNED_CERT|TimeoutError|AbortError|SyntaxError|Error|TypeError)$/;

// Демо: На вход получает «error». Для работы обращается к «safeCode.test», «Number.isInteger», «test». Ответ передаётся туда, откуда вызвали функцию.
export function connectionFailure(error) {
  const cause = error?.cause?.errors?.[0] ?? error?.cause ?? error;
  const value = [error?.code, cause?.code, error?.name, cause?.name]
    .find(candidate => typeof candidate === "string");
  const code = safeCode.test(value ?? "") ? value : "unknown";
  const status = Number.isInteger(error?.status) ? error.status : undefined;
  const dns = /^(?:ENOTFOUND|EAI_AGAIN|ENODATA|EAI_FAIL|ERR_DNS_TIMEOUT)$/.test(code);
  const tls = /^(?:CERT_|ERR_TLS_|ERR_SSL_|UNABLE_TO_|SELF_SIGNED_CERT_IN_CHAIN|DEPTH_ZERO_SELF_SIGNED_CERT|EPROTO$)/.test(code);
  const phase = status === 401 || status === 403 ? "http_auth"
    : status === 429 ? "http_rate_limit"
    : status >= 500 ? "http_server"
    : status ? "http_response"
    : dns ? "dns"
    : tls ? "tls"
    : code === "UND_ERR_CONNECT_TIMEOUT" || code === "ETIMEDOUT" ? "connect_timeout"
    : code === "UND_ERR_HEADERS_TIMEOUT" || code === "UND_ERR_BODY_TIMEOUT" || code === "TimeoutError" ? "request_timeout"
    : code === "ECONNRESET" || code === "ECONNREFUSED" || code === "EHOSTUNREACH" || code === "ENETUNREACH" ? "network"
    : code === "SyntaxError" ? "response_parse"
    : "unknown";
  return { phase, code, ...(status === undefined ? {} : { status }) };
}

// Демо: На вход получает «origin», «env». Для работы обращается к «URL», «toLowerCase», «Number.parseInt». Ответ передаётся туда, откуда вызвали функцию.
function noProxyMatches(origin, env) {
  const value = env.no_proxy ?? env.NO_PROXY ?? "";
  if (value === "*") return true;
  const url = new URL(origin);
  const hostname = url.host.replace(/:\d*$/, "").toLowerCase();
  const port = Number.parseInt(url.port, 10) || (url.protocol === "https:" ? 443 : url.protocol === "http:" ? 80 : 0);
  for (const entry of value.split(/[,\s]/)) {
    if (!entry) continue;
    const parsed = entry.match(/^(.+):(\d+)$/);
    const entryPort = parsed ? Number.parseInt(parsed[2], 10) : 0;
    const entryHost = (parsed ? parsed[1] : entry).replace(/^\*?\./, "").toLowerCase();
    if (entryPort && entryPort !== port) continue;
    if (hostname === entryHost || hostname.endsWith(`.${entryHost}`)) return true;
  }
  return false;
}

// Демо: На вход получает «env», «argv», «origin». Для работы обращается к «Boolean», «noProxyMatches». Ответ передаётся туда, откуда вызвали функцию.
export function transportConfiguration(env = process.env, argv = process.execArgv, origin = project.workerOrigin) {
  const httpProxy = env.http_proxy ?? env.HTTP_PROXY;
  const httpsProxy = env.https_proxy ?? env.HTTPS_PROXY;
  const pollProxyConfigured = Boolean(httpsProxy || httpProxy);
  const websocketProxyConfigured = Boolean(env.HTTPS_PROXY || env.ALL_PROXY);
  const httpProxyEnabled = env.NODE_USE_ENV_PROXY === "1" || argv.includes("--use-env-proxy");
  const websocketDisabled = env.HUB_HTTP_ONLY === "1";
  const noProxyMatched = noProxyMatches(origin, env);
  return {
    https: {
      mode: httpProxyEnabled && pollProxyConfigured
        ? noProxyMatched ? "no_proxy" : "environment"
        : "direct",
      proxyConfigured: pollProxyConfigured,
    },
    websocket: {
      mode: websocketDisabled ? "disabled" : websocketProxyConfigured ? "environment" : "direct",
      proxyConfigured: websocketProxyConfigured,
    },
  };
}

// Демо: На вход получает «error». Для работы обращается к «test», «Number.isInteger», «Number.isSafeInteger». Ответ передаётся туда, откуда вызвали функцию.
export function failureSummary(error) {
  const code = /^(?:UND_ERR_[A-Z_]{1,32}|E(?:CONNRESET|CONNREFUSED|TIMEDOUT|NOTFOUND|AI_AGAIN|PIPE|HOSTUNREACH|NETUNREACH)|RESULT_REJECTED|SyntaxError|TimeoutError|AbortError|Error|TypeError)$/.test(error?.code) ? error.code : 'unknown';
  const status = Number.isInteger(error?.status) ? ` status=HTTP ${error.status}` : '';
  const elapsed = Number.isSafeInteger(error?.elapsedMs) ? ` elapsed_ms=${error.elapsedMs}` : '';
  return `code=${code}${status}${elapsed}`;
}

// Демо: На вход получает поля объекта, «useProxy». Для работы обращается к «Math.min», «EnvHttpProxyAgent», «Agent». Ответ передаётся туда, откуда вызвали функцию.
export function createDispatcher(
  { pollMs, requestMs },
  useProxy = process.env.NODE_USE_ENV_PROXY === "1" || process.execArgv.includes("--use-env-proxy"),
) {
  // Сохраняем туннель между опросами. У прокси и TLS есть отдельные этапы подключения.
  const timeout = Math.min(3500, requestMs);
  const options = {
    keepAliveTimeout: pollMs + 5000,
    keepAliveMaxTimeout: pollMs + 5000,
    connect: { timeout },
  };
  return useProxy ? new EnvHttpProxyAgent({ ...options, proxyTls: { timeout } }) : new Agent(options);
}

// Демо: Готовим отправку JSON в Worker с ограничением времени запроса.
export function createPost(url, headers, timing, dispatcher = createDispatcher(timing)) {
  return async function post(path, payload) {
    const start = performance.now();
    let status = "network";
    let httpStatus;
    try {
      const response = await fetch(new URL(path, url), {
        dispatcher,
        method: "POST",
        headers,
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(timing.requestMs),
        redirect: "error",
      });
      if (!response.ok) {
        httpStatus = response.status;
        status = "HTTP " + response.status;
        await response.body?.cancel();
        throw Error("HTTP");
      }
      status = "response";
      return await response.json();
    } catch (error) {
      const cause = error.cause?.errors?.[0] ?? error.cause ?? error;
      const code = String(cause.code ?? error.name);
      const safe = /^[A-Za-z0-9_]{1,48}$/.test(code) ? code : "unknown";
      const elapsed = Math.round(performance.now() - start);
      const failure = Error(`route=${path} elapsed_ms=${elapsed} code=${safe} status=${status}`);
      failure.code = safe;
      failure.status = httpStatus;
      failure.elapsedMs = elapsed;
      throw failure;
    }
  };
}
