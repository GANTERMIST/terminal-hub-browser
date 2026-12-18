// Демо: Проверяет, что инструменты подключённого MCP запрашиваются у выбранного компьютера.
import { test } from "node:test";
import assert from "node:assert/strict";
import { execute } from "../worker/commands.mjs";
import { policy } from "../policy.mjs";

// Демо: Проверка поведения «Дополнительные MCP доступны только выбранному устройству, включая псевдонимы и очередь». В блоке ниже подготавливаем пример, запускаем проверяемый код и сравниваем с ожидаемым результатом.
test("Дополнительные MCP доступны только выбранному устройству, включая псевдонимы и очередь", async t => {
  const original = structuredClone(policy);
  // Демо: Этот обработчик вызывается при событии, которое регистрируем здесь. Для работы обращается к «Object.assign».
  t.after(() => {
    delete policy.deviceLocalTools;
    Object.assign(policy, original);
  });
  policy.localTools = { shared: ["read"] };
  policy.deviceLocalTools = { ar: { notes: ["list", "write"], terminal: ["run_command"] } };
  policy.blockedCommands = ["forbidden"];
  policy.hubTools = ["job_submit"];
  const calls = [];
  let online = ["ar"];
  const hub = {
    // Демо: Этот блок работы вызывается отдельно, без входных параметров. Ответ передаётся туда, откуда вызвали функцию.
    list: async () => online.map(device => ({ device, online: true })),
    // Демо: На вход получает «params». Ответ передаётся туда, откуда вызвали функцию.
    queue: async (...params) => { calls.push(params); return "queued"; },
    // Демо: Этот блок работы вызывается отдельно, без входных параметров. Ответ передаётся туда, откуда вызвали функцию.
    waitResult: async () => ({ content: [] }),
  };
  const env = { HUB: { idFromName: x => x, get: () => hub } };
  const tool = "call_local_mcp";
  const request = { source: "notes", tool: "write", args: {} };
  // Демо: На вход получает «overrides». Для работы обращается к «execute». Ответ передаётся туда, откуда вызвали функцию.
  const run = overrides => execute(env, tool, { ...request, ...overrides });
  for (const device of ["ar", "local", undefined]) await run({ device });
  assert.deepEqual(calls, Array(3).fill(["ar", tool, request]));
  await run({ device: "al13", source: "shared", tool: "read" });
  assert.equal(calls[3][0], "al13");
  for (const device of ["al13", "ol13"]) {
    await assert.rejects(run({ device }), /denied/);
    await assert.rejects(execute(env, "job_submit", { tool, args: { ...request, device } }), /denied/);
  }
  await assert.rejects(run({ source: "__proto__" }), /denied/);
  await assert.rejects(run({ tool: "other" }), /denied/);
  await assert.rejects(run({ source: "terminal", tool: "run_command", args: { command: "forbidden" } }), /denied/);
  online = ["al13"];
  await assert.rejects(run({}), /denied/);
  online = ["ar", "al13"];
  await assert.rejects(run({}), /Select one/);
  policy.actions = [];
  await assert.rejects(execute(env, "job_submit", { tool, args: { ...request, device: "ar" } }), /denied/);
  assert.equal(calls.length, 4);
});
