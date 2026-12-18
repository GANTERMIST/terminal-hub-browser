import assert from "node:assert/strict";
import test from "node:test";
import { attachWindows } from "../agent/windows-tools.mjs";

// Останавливаем обработчик на запросе согласия до обращения к Windows.
function windows(delay) {
  const tools = new Map();
  const calls = [];
  const denied = new Error("Отказано в тесте");
  attachWindows((name, description, schema, handler) => tools.set(name, handler), async (...args) => {
    calls.push(args);
    throw denied;
  }, {}, delay);
  return async (name, args = {}) => {
    await assert.rejects(tools.get(name)(args), error => error === denied);
    assert.equal(calls.length, 1);
    return calls.pop();
  };
}

test("Сводка ресурсов следует локальному режиму независимо от прежнего таймера", async () => {
  for (const delay of [3000, 5000, 10000, undefined, null, false, true, "3000", 0, 2999, 3000.1, 10001, NaN, Infinity]) {
    assert.deepEqual(await windows(delay)("resource_monitor"),
      ["approve", {}, "Загрузка CPU, GPU и памяти"]);
  }
});

test("Лишние параметры не передают консоли право отключить подтверждение", async () => {
  const ask = windows(3000);
  for (const args of [{ pid: 1 }, { text: "" }, { manual: false }, { extra: undefined }, [], Object.create({ pid: 1 })]) {
    const [mode, flags] = await ask("resource_monitor", args);
    assert.equal(mode, "approve");
    assert.deepEqual(flags, {});
  }
});

test("Буфер, окна и процессы запрашивают локальное подтверждение до обращения к Windows", async () => {
  const ask = windows(5000);
  assert.deepEqual(await ask("clipboard_read"), ["approve", {}, "Прочитать текст буфера обмена"]);
  assert.deepEqual(await ask("window_list"), ["approve", {}, "Список окон с заголовками"]);
  assert.deepEqual(await ask("list_processes"), ["approve", {}, "Список процессов"]);
  assert.deepEqual(await ask("window_focus", { pid: 12 }), ["approve", {}, "Переключить окно PID 12"]);
  assert.deepEqual(await ask("clipboard_write", { text: "Пример" }),
    ["approve", {}, "Заменить текст буфера обмена\nПример"]);
});
