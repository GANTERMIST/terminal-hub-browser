import { test } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { once } from "node:events";
import { createDispatcher, createPost } from "../agent/transport.mjs";
import { nextDelay, pollForever } from "../agent/polling.mjs";
import { mcpHandler } from "../worker/mcp.mjs";
import project from "../agent/project.json" with { type: "json" };

const { timing } = project;
const timeout = "UND_ERR_CONNECT_TIMEOUT";

test("После тайм-аута опрос ускоряется один раз, затем пауза ограничена", () => {
  assert.equal(nextDelay(timing, 0), timing.pollMs);
  assert.equal(nextDelay(timing, 1, timeout), 500);
  assert.equal(nextDelay(timing, 1, "Error"), timing.pollMs);
  assert.equal(nextDelay(timing, 2, timeout), 10000);
  assert.equal(nextDelay(timing, 30, timeout), timing.backoffMaxMs);
});

test("При потере связи сохраняется занятость, пауза блокирует запуск", async () => {
  const states = [],
    waits = [],
    calls = [];
  const stop = Error("stop");
  let count = 0;
  const events = {
    connect() {},
    online: () => false,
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
      readPause: () => count === 0,
      publish: (info) => states.push(info),
      post: async () => {
        count++;
        if (count === 3) throw Object.assign(Error("timeout"), { code: timeout });
        return { job: { id: count } };
      },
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

test("Два опроса используют один сокет, ошибки не раскрывают ответ", async (t) => {
  const server = createServer((req, res) => {
    req.resume();
    if (req.url === "/bad") res.writeHead(403).end("private");
    else if (req.url === "/invalid") res.end("private");
    else res.end('{"job":null}');
  });
  let connections = 0;
  server.on("connection", () => connections++);
  server.keepAliveTimeout = 15000;
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const dispatcher = createDispatcher(timing, false);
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

test("Зависший ответ ограничен тайм-аутом, следующий опрос проходит", async context => {
  const server = createServer((request, response) => {
    request.resume();
    if (request.url === '/stall') response.write('{');
    else response.end('{"job":null}');
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const dispatcher = createDispatcher(timing, false);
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
