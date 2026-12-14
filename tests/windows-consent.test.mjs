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

test("Сводка ресурсов использует отдельный таймер только с допустимой задержкой", async () => {
  for (const delay of [3000, 5000, 10000]) {
    assert.deepEqual(await windows(delay)("resource_monitor"),
      ["approve_resources", {}, "Загрузка CPU, GPU и памяти"]);
  }
  for (const delay of [undefined, null, false, true, "3000", 0, 2999, 3000.1, 10001, NaN, Infinity]) {
    assert.equal((await windows(delay)("resource_monitor"))[0], "approve_manual");
  }
});

test("Посторонние аргументы исключают таймер для сводки ресурсов", async () => {
  const ask = windows(3000);
  for (const args of [{ pid: 1 }, { text: "" }, { manual: false }, { extra: undefined }, [], Object.create({ pid: 1 })]) {
    assert.equal((await ask("resource_monitor", args))[0], "approve_manual");
  }
});

test("Буфер обмена, окна и процессы всегда требуют ручного согласия", async () => {
  const ask = windows(5000);
  for (const name of ["clipboard_read", "window_list", "list_processes"]) {
    assert.equal((await ask(name))[0], "approve_manual");
  }
  assert.deepEqual(await ask("window_focus", { pid: 12 }), ["approve_manual", {}, "Переключить окно PID 12"]);
  assert.deepEqual(await ask("clipboard_write", { text: "Пример" }),
    ["approve_manual", {}, "Заменить текст буфера обмена\nПример"]);
});
