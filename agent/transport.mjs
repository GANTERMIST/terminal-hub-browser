import { Agent, EnvHttpProxyAgent, fetch } from "undici";

export function failureSummary(error) {
  const code = /^(?:UND_ERR_[A-Z_]{1,32}|E(?:CONNRESET|CONNREFUSED|TIMEDOUT|NOTFOUND|AI_AGAIN|PIPE|HOSTUNREACH|NETUNREACH)|RESULT_REJECTED|SyntaxError|TimeoutError|AbortError|Error|TypeError)$/.test(error?.code) ? error.code : 'unknown';
  const status = Number.isInteger(error?.status) ? ` status=HTTP ${error.status}` : '';
  const elapsed = Number.isSafeInteger(error?.elapsedMs) ? ` elapsed_ms=${error.elapsedMs}` : '';
  return `code=${code}${status}${elapsed}`;
}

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
