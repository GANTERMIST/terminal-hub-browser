// Демо: Подменяет сетевые ответы и проверяет, как агент различает ошибки и выбирает время следующей попытки.
import { test } from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import https from "node:https";
import { createServer } from "node:http";
import { once } from "node:events";
import { connectionFailure, createDispatcher, createPost, transportConfiguration } from "../agent/transport.mjs";
import { dnsStatus, directHttpsStatus } from "../agent/network-diagnostics.mjs";
import { connectionDiagnostic } from "../agent/diagnostics.mjs";
import { nextDelay, pollForever } from "../agent/polling.mjs";
import { mcpHandler } from "../worker/mcp.mjs";
import project from "../agent/project.json" with { type: "json" };

const { timing } = project;
const timeout = "UND_ERR_CONNECT_TIMEOUT";

// Демо: После первого сетевого сбоя проверяем быстрый повтор, а дальше ограниченную паузу, чтобы не перегружать сервер.
test("После тайм-аута опрос ускоряется один раз, затем пауза ограничена", () => {
  assert.equal(nextDelay(timing, 0), timing.pollMs);
  assert.equal(nextDelay(timing, 1, timeout), 500);
  assert.equal(nextDelay(timing, 1, "Error"), timing.pollMs);
  assert.equal(nextDelay(timing, 2, timeout), 10000);
  assert.equal(nextDelay(timing, 30, timeout), timing.backoffMaxMs);
});

// Демо: Проверка поведения «Сетевые ошибки получают безопасную классификацию без текста исключения». В блоке ниже подготавливаем пример, запускаем проверяемый код и сравниваем с ожидаемым результатом.
test("Сетевые ошибки получают безопасную классификацию без текста исключения", async () => {
  const errors = [
    [Object.assign(Error("private DNS detail"), { code:"EAI_AGAIN" }), "dns"],
    [Object.assign(Error("private TLS detail"), { code:"ERR_TLS_CERT_ALTNAME_INVALID" }), "tls"],
    [Object.assign(Error("private timeout detail"), { code:"UND_ERR_CONNECT_TIMEOUT" }), "connect_timeout"],
    [Object.assign(Error("private auth detail"), { status:403 }), "http_auth"],
  ];
  for (const [error, phase] of errors) {
    const details = connectionFailure(error);
    assert.equal(details.phase, phase);
    assert.equal(JSON.stringify(details).includes("private"), false);
  }

  const resolved = await dnsStatus("worker.example", async (host, options) => {
    assert.equal(host, "worker.example");
    assert.deepEqual(options, { all:true, verbatim:true });
    return [{ address:"192.0.2.1", family:4 }, { address:"2001:db8::1", family:6 }];
  });
  assert.deepEqual(resolved, { hostname:"worker.example", ok:true, addressCount:2, families:[4,6] });
  assert.equal(JSON.stringify(resolved).includes("192.0.2.1"), false);
  const failed = await dnsStatus("worker.example", async () => {
    throw Object.assign(Error("private resolver detail"), { code:"ENOTFOUND" });
  });
  assert.deepEqual(failed, { hostname:"worker.example", ok:false,
    failure:{ phase:"dns", code:"ENOTFOUND" } });
  const stalled = await dnsStatus("worker.example", () => new Promise(() => {}), 10);
  assert.deepEqual(stalled, { hostname:"worker.example", ok:false,
    failure:{ phase:"dns", code:"ERR_DNS_TIMEOUT" } });
});

// Демо: Проверка поведения «Прямая HTTPS-диагностика обходит прокси, не отправляет токен и отменяет тело ответа». В блоке ниже подготавливаем пример, запускаем проверяемый код и сравниваем с ожидаемым результатом.
test("Прямая HTTPS-диагностика обходит прокси, не отправляет токен и отменяет тело ответа", async () => {
  let options, cancelled = 0, requests = 0;
  const result = await directHttpsStatus("https://worker.example.test", {
    timeoutMs: 1200,
    // Демо: На вход получает «url», «init». Для работы обращается к «assert.equal», «assert», «assert.notEqual». Ответ передаётся туда, откуда вызвали функцию.
    requestImpl(url, init) {
      options = init;
      assert.equal(url.href, "https://worker.example.test/");
      assert(init.agent instanceof https.Agent);
      assert.notEqual(init.agent, https.globalAgent);
      return Object.assign(new EventEmitter(), {
        // Демо: Этот блок работы вызывается отдельно, без входных параметров. Для работы обращается к «Object.assign», «EventEmitter», «queueMicrotask».
        end() {
          const socket = Object.assign(new EventEmitter(), { connecting: true });
          queueMicrotask(() => {
            this.emit("socket", socket);
            socket.emit("connect");
            socket.emit("secureConnect");
            requests++;
            const response = { statusCode: 302, destroy() { cancelled++; } };
            this.emit("response", response);
          });
        },
        // Демо: На вход получает «error». Для работы обращается к «this.emit».
        destroy(error) { this.emit("error", error); },
      });
    },
  });
  assert.equal(options.method, "GET");
  assert.equal(options.rejectUnauthorized, true);
  assert.equal(Object.hasOwn(options, "headers"), false);
  assert.equal(result.mode, "direct");
  assert.equal(result.tls, true);
  assert.equal(result.tcpConnected, true);
  assert.equal(result.serverReachable, true);
  assert.equal(result.httpStatus, 302);
  assert.equal(requests, 1);
  assert.equal(cancelled, 1);
});

// Демо: Проверка поведения «Прямая HTTPS-диагностика различает отказ TLS, DNS и тайм-аут соединения». В блоке ниже подготавливаем пример, запускаем проверяемый код и сравниваем с ожидаемым результатом.
test("Прямая HTTPS-диагностика различает отказ TLS, DNS и тайм-аут соединения", async () => {
  const cases = [
    [Object.assign(Error("private certificate details"), { code: "ERR_TLS_CERT_ALTNAME_INVALID" }), "tls", false],
    [Object.assign(Error("private resolver details"), { code: "EAI_AGAIN" }), "dns", null],
    [Object.assign(Error("private connect details"), { code: "UND_ERR_CONNECT_TIMEOUT" }), "connect_timeout", null],
  ];
  for (const [error, phase, tls] of cases) {
    let destroyed = 0;
    const request = Object.assign(new EventEmitter(), {
      // Демо: Этот блок работы вызывается отдельно, без входных параметров. Для работы обращается к «queueMicrotask».
      end() {
        queueMicrotask(() => {
          if (phase === "tls") {
            const socket = Object.assign(new EventEmitter(), { connecting:true });
            this.emit("socket", socket);
            socket.emit("connect");
          }
          this.emit("error", error);
        });
      },
      // Демо: На вход получает «value». Для работы обращается к «this.emit».
      destroy(value) { this.emit("error", value); },
    });
    const result = await directHttpsStatus("https://worker.example.test", {
      // Демо: Этот блок работы вызывается отдельно, без входных параметров. Ответ передаётся туда, откуда вызвали функцию.
      requestImpl: () => request,
      // Демо: Этот блок работы вызывается отдельно, без входных параметров. Ответ передаётся туда, откуда вызвали функцию.
      agentFactory: () => ({ destroy() { destroyed++; } }),
    });
    assert.equal(result.serverReachable, false);
    assert.equal(result.tls, tls);
    assert.equal(result.failure.phase, phase);
    assert.equal(JSON.stringify(result).includes("private"), false);
    assert.equal(destroyed, 1);
  }
});

// Демо: Проверка поведения «Прямая HTTPS-диагностика не принимает HTTP origin». В блоке ниже подготавливаем пример, запускаем проверяемый код и сравниваем с ожидаемым результатом.
test("Прямая HTTPS-диагностика не принимает HTTP origin", async () => {
  let requests = 0;
  const result = await directHttpsStatus("http://worker.example.test", {
    requestImpl: async () => { requests++; },
    // Демо: Этот блок работы вызывается отдельно, без входных параметров. Ответ передаётся туда, откуда вызвали функцию.
    agentFactory: () => ({ destroy() {} }),
  });
  assert.equal(result.failure.code, "INVALID_ORIGIN");
  assert.equal(requests, 0);
});

// Демо: Проверка поведения «Диагностика сообщает только режим прокси и не раскрывает его адрес». В блоке ниже подготавливаем пример, запускаем проверяемый код и сравниваем с ожидаемым результатом.
test("Диагностика сообщает только режим прокси и не раскрывает его адрес", () => {
  const secret = "http://user:private@127.0.0.1:8899";
  const config = transportConfiguration({ NODE_USE_ENV_PROXY:"1", HTTPS_PROXY:secret }, []);
  assert.deepEqual(config, {
    https:{ mode:"environment", proxyConfigured:true },
    websocket:{ mode:"environment", proxyConfigured:true },
  });
  assert.doesNotMatch(JSON.stringify(config), /private|127\.0\.0\.1|8899/);
  assert.deepEqual(transportConfiguration({ HUB_HTTP_ONLY:"1", HTTP_PROXY:secret }, []), {
    https:{ mode:"direct", proxyConfigured:true },
    websocket:{ mode:"disabled", proxyConfigured:false },
  });
});

// Демо: Проверка поведения «Диагностика учитывает NO_PROXY для Worker и не меняет маршрут WebSocket». В блоке ниже подготавливаем пример, запускаем проверяемый код и сравниваем с ожидаемым результатом.
test("Диагностика учитывает NO_PROXY для Worker и не меняет маршрут WebSocket", () => {
  const origin = "https://worker.example.test";
  const proxy = "http://user:private@proxy.example.test:8899";
  const bypass = transportConfiguration({
    NODE_USE_ENV_PROXY:"1", HTTPS_PROXY:proxy, HTTP_PROXY:"http://fallback.invalid",
    NO_PROXY:".example.test:443",
  }, [], origin);
  assert.deepEqual(bypass, {
    https:{ mode:"no_proxy", proxyConfigured:true },
    websocket:{ mode:"environment", proxyConfigured:true },
  });
  assert.doesNotMatch(JSON.stringify(bypass), /private|proxy\.example|fallback\.invalid|8899|example\.test/);

  const wrongPort = transportConfiguration({
    NODE_USE_ENV_PROXY:"1", HTTP_PROXY:proxy, NO_PROXY:"worker.example.test:8443",
  }, [], origin);
  assert.deepEqual(wrongPort.https, { mode:"environment", proxyConfigured:true });

  const wildcard = transportConfiguration({
    NODE_USE_ENV_PROXY:"1", HTTPS_PROXY:proxy, no_proxy:"*", NO_PROXY:"worker.example.test",
  }, [], origin);
  assert.deepEqual(wildcard.https, { mode:"no_proxy", proxyConfigured:true });
});

// Демо: Проверка поведения «connection_diagnostics combines heartbeat, DNS and direct HTTPS results». В блоке ниже подготавливаем пример, запускаем проверяемый код и сравниваем с ожидаемым результатом.
test("connection_diagnostics combines heartbeat, DNS and direct HTTPS results", async () => {
  const timestamp = Date.now();
  let checkedHost;
  const status = await connectionDiagnostic(async () => ({
    at:timestamp,online:false,notifications:false,paused:false,build:"2.0.0-preview.16",
    failedPolls:3,lastFailure:{phase:"tls",code:"ERR_TLS_CERT_ALTNAME_INVALID",at:new Date(timestamp).toISOString()},
    pollWaitMs:30000,transport:{https:{mode:"environment",proxyConfigured:true}},
  }), async host => {
    checkedHost = host;
    return { hostname:host,ok:true,addressCount:1,families:[4] };
  }, async origin => ({ hostname:new URL(origin).hostname,mode:"direct",tls:true,serverReachable:true,httpStatus:403 }));
  assert.equal(checkedHost, new URL(project.workerOrigin).hostname);
  assert.equal(status.online, false);
  assert.equal(status.lastFailure.phase, "tls");
  assert.equal(status.pollWaitMs, 30000);
  assert.deepEqual(status.dns, { hostname:checkedHost,ok:true,addressCount:1,families:[4] });
  assert.equal(status.directHttps.serverReachable, true);
  assert.equal(status.directHttps.mode, "direct");
  assert(!JSON.stringify(status).includes("token"));
});

// Демо: Проверка поведения «connection diagnostics exposes an outbox intake block even when transport is connected». В блоке ниже подготавливаем пример, запускаем проверяемый код и сравниваем с ожидаемым результатом.
test("connection diagnostics exposes an outbox intake block even when transport is connected", async () => {
  const timestamp = Date.now();
  const status = await connectionDiagnostic(async () => ({
    at:timestamp,online:true,acceptingJobs:false,outboxBlocked:true,notifications:true,paused:false,
    build:"2.0.0-preview.19",failedPolls:0,
  }), async host => ({ hostname:host,ok:true,addressCount:1,families:[4] }),
    async origin => ({ hostname:new URL(origin).hostname,mode:"direct",tls:null,serverReachable:false }));
  assert.equal(status.transportOnline, true);
  assert.equal(status.online, false);
  assert.equal(status.acceptingJobs, false);
  assert.equal(status.outboxBlocked, true);
});

// Демо: Проверка поведения «При потере связи сохраняется занятость, пауза блокирует запуск». В блоке ниже подготавливаем пример, запускаем проверяемый код и сравниваем с ожидаемым результатом.
test("При потере связи сохраняется занятость, пауза блокирует запуск", async () => {
  const states = [],
    waits = [],
    calls = [];
  const stop = Error("stop");
  let count = 0;
  const events = {
    connect() {},
    // Демо: Этот блок работы вызывается отдельно, без входных параметров. Ответ передаётся туда, откуда вызвали функцию.
    online: () => false,
    // Демо: На вход получает «ms».
    wait(ms) {
      waits.push(ms);
      if (waits.length === 4) throw stop;
    },
  };
  await assert.rejects(
    pollForever({
      timing,
      device: "test",
      events,
      // Демо: Этот блок работы вызывается отдельно, без входных параметров. Ответ передаётся туда, откуда вызвали функцию.
      readPause: () => count === 0,
      // Демо: На вход получает «info». Ответ передаётся туда, откуда вызвали функцию.
      publish: (info) => states.push(info),
      // Демо: Этот блок работы вызывается отдельно, без входных параметров. Для работы обращается к «Object.assign», «Error». Ответ передаётся туда, откуда вызвали функцию.
      post: async () => {
        count++;
        if (count === 3) throw Object.assign(Error("timeout"), { code: timeout });
        return { job: { id: count } };
      },
      // Демо: На вход получает «job». Для работы обращается к «Promise». Ответ передаётся туда, откуда вызвали функцию.
      run(job) {
        calls.push(job.id);
        return new Promise(() => {});
      },
    }),
    stop,
  );
  assert.deepEqual(calls, [2]);
  assert.deepEqual(waits, [5000, 5000, 500, 5000]);
  assert.deepEqual(
    states.map((s) => [s.online, s.busy, s.failedPolls]),
    [
      [true, false, 0],
      [true, true, 0],
      [false, true, 1],
      [true, true, 0],
    ],
  );
});

// Демо: Проверка поведения «Два опроса используют один сокет, ошибки не раскрывают ответ». В блоке ниже подготавливаем пример, запускаем проверяемый код и сравниваем с ожидаемым результатом.
test("Два опроса используют один сокет, ошибки не раскрывают ответ", async (t) => {
  const server = createServer((req, res) => {
    req.resume();
    if (req.url === "/bad") res.writeHead(403).end("private");
    else if (req.url === "/invalid") res.end("private");
    else res.end('{"job":null}');
  });
  let connections = 0;
  // Демо: Этот обработчик запускается, когда приходит событие «connection». Ответ передаётся туда, откуда вызвали функцию.
  server.on("connection", () => connections++);
  server.keepAliveTimeout = 15000;
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const dispatcher = createDispatcher(timing, false);
  // Демо: Этот обработчик вызывается при событии, которое регистрируем здесь. Для работы обращается к «dispatcher.destroy», «server.close».
  t.after(async () => {
    await dispatcher.destroy();
    server.close();
  });
  const post = createPost("http://127.0.0.1:" + server.address().port, {}, timing, dispatcher);
  await post("/agent/poll", {});
  await new Promise((resolve) => setTimeout(resolve, timing.pollMs));
  assert.deepEqual(await post("/agent/poll", {}), { job: null });
  assert.equal(connections, 1);
  await assert.rejects(post("/bad", {}), /status=HTTP 403$/);
  await assert.rejects(post("/invalid", {}), /code=SyntaxError status=response$/);
});

// Демо: Проверка поведения «MCP проверяет владельца до обращения к очереди». В блоке ниже подготавливаем пример, запускаем проверяемый код и сравниваем с ожидаемым результатом.
test("MCP проверяет владельца до обращения к очереди", async () => {
  const req = new Request("https://example.org/mcp", {
    method: "POST",
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method: "tools/call",
      params: { name: "list_devices", arguments: {} },
    }),
  });
  const env = { HUB: { idFromName: (n) => n, get: () => ({ list: () => [] }) } };
  assert.equal((await mcpHandler.fetch(req, env, {})).status, 403);
  const result = await mcpHandler.fetch(req, env, { props: { userId: "owner" } });
  assert.equal((await result.json()).result.content[0].text, "[]");
});

// Демо: Проверка поведения «Зависший ответ ограничен тайм-аутом, следующий опрос проходит». В блоке ниже подготавливаем пример, запускаем проверяемый код и сравниваем с ожидаемым результатом.
test("Зависший ответ ограничен тайм-аутом, следующий опрос проходит", async context => {
  const server = createServer((request, response) => {
    request.resume();
    if (request.url === '/stall') response.write('{');
    else response.end('{"job":null}');
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const dispatcher = createDispatcher(timing, false);
  // Демо: Этот обработчик вызывается при событии, которое регистрируем здесь. Для работы обращается к «dispatcher.destroy», «server.closeAllConnections», «server.close».
  context.after(async () => {
    await dispatcher.destroy();
    server.closeAllConnections();
    server.close();
  });
  const post = createPost('http://127.0.0.1:' + server.address().port, {}, { ...timing, requestMs:250 }, dispatcher);
  await assert.rejects(post('/stall', {}), error => {
    assert.match(error.message, /status=response$/);
    assert(error.elapsedMs >= 200 && error.elapsedMs < 2500);
    return true;
  });
  assert.deepEqual(await post('/agent/poll', {}), { job:null });
});
