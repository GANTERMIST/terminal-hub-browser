import assert from "node:assert/strict";
import { test } from "node:test";
import { tmpdir } from "node:os";

// Для импорта обработчиков вне Windows. Тесты не запускают помощников и не читают профиль устройства.
process.env.LOCALAPPDATA ??= tmpdir();
process.env.USERPROFILE ??= tmpdir();
const { metadataRequest } = await import("../agent/actions.mjs");
const profile = { rememberMetadata: true, rememberWorkspace: false };
const config = { builtin: "codex-workspace" };
const input = (tool, args) => ({ source: "codex", tool, args });
const request = (tool, args) => metadataRequest(profile, config, input(tool, args));

test("Метаданные Codex передают консоли только вид операции и её точные параметры", () => {
  for (const [tool, args] of [
    ["list_files", {}], ["list_files", { path: "." }], ["list_files", { path: "папка 1/данные" }],
    ["file_info", { path: "папка\\файл.txt" }], ["search_files", { query: "Отчёт 12" }],
  ]) assert.deepEqual(request(tool, args), ["approve_metadata", { tool, preview: JSON.stringify(args) }, "Метаданные рабочей папки Codex"]);
});

test("Запоминание метаданных требует явного выбора профиля и встроенного транспорта", () => {
  const job = input("list_files", {});
  for (const other of [{}, { rememberMetadata: true }, { ...profile, rememberMetadata: 1 },
    { ...profile, rememberMetadata: false }, { ...profile, rememberWorkspace: true }])
    assert.equal(metadataRequest(other, config, job), null);
  for (const source of ["browser", "terminal", "Codex", "other"])
    assert.equal(metadataRequest(profile, config, { ...job, source }), null);
  for (const other of [{ command: "tool", args: [] }, { url: "http://localhost" }, { ...config, manual: true }])
    assert.equal(metadataRequest(profile, other, job), null);
  for (const field of ["command", "args", "url"])
    assert.throws(() => metadataRequest(profile, { ...config, [field]: null }, job), /внешний MCP/);
});

test("Согласие на метаданные не распространяется на содержимое, запись или команды", () => {
  for (const tool of ["read_file", "view_image", "create_directory", "write_file", "apply_patch", "run_command", "file_info ", "constructor"])
    assert.equal(request(tool, { path: "file.txt" }), null);
});

test("Для запоминания нужны точные параметры и допустимые относительные пути", () => {
  for (const tool of ["list_files", "file_info", "search_files"]) {
    for (const args of [null, [], "", Object.create({ path: "." }), { path: ".", query: "1" },
      { path: ".", other: undefined }, { query: "a", extra: false }, { [Symbol()]: true }])
      assert.equal(request(tool, args), null);
  }
  assert.equal(request("file_info", {}), null);
  assert.equal(request("search_files", {}), null);
  for (const path of ["", 1, null, "..", "../x", "a/../b", "c:\\x", "\\\\host\\file", "a//b", "a\\", "foo.", "foo ",
    "aux.txt", "CON", "LPT².txt", "dir/com1", "a\nb", "a:b", "a".repeat(102), "abc/".repeat(60) + "x"])
    for (const tool of ["list_files", "file_info"]) assert.equal(request(tool, { path }), null);
  for (const query of [0, null, "", "  ", "a\nb", "\u001b", "\u202e", "\u0085", "\u2028", "\udfff", "x".repeat(129)])
    assert.equal(request("search_files", { query }), null);
});
