// Демо: Проверяет параметры инструментов и результаты работы с терминалом, файлами и процессами.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { mkdtemp, readFile, readdir, rmdir, unlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { adminHandlers } from "../agent/admin.mjs";
import { restrictedEnvironment } from "../agent/runtime.mjs";
import { CHUNK_BYTES, FILE_LIMIT } from "../admin-tools.mjs";
import { tools, validate } from "../worker/tool-catalog.mjs";

// Демо: На вход получает «data». Для работы обращается к «digest», «update», «createHash». Ответ передаётся туда, откуда вызвали функцию.
const sha256 = (data) => createHash("sha256").update(data).digest("hex");
const env = restrictedEnvironment();
const approve = async () => {};

// Демо: Проверка поведения «MCP advertises and validates timeouts, file chunks and key aliases». В блоке ниже подготавливаем пример, запускаем проверяемый код и сравниваем с ожидаемым результатом.
test("MCP advertises and validates timeouts, file chunks and key aliases", () => {
  const block = randomBytes(CHUNK_BYTES).toString("base64");
  const args = { transfer_id: randomUUID(), offset: 0, data_base64: block };
  assert.doesNotThrow(() => validate("file_write_chunk", args));
  assert.throws(() => validate("file_write_chunk", { ...args, data_base64: block + "AAAA" }));
  assert.throws(() => validate("file_write_chunk", { ...args, offset: -1 }));
  assert.doesNotThrow(() => validate("file_open", { path: "C:\\data.bin", mode: "read", transfer_id: randomUUID() }));
  assert.throws(() => validate("file_open", { path: "C:\\data.bin", mode: "read", transfer_id: "../bad" }));
  assert.throws(() => validate("file_open", { path: "C:\\data.bin", mode: "write", size: FILE_LIMIT + 1,
    sha256: "a".repeat(64) }));
  assert.doesNotThrow(() => validate("keyboard_keys", { keys: ["Ctrl", "A"] }));
  assert.doesNotThrow(() => validate("powershell_run", { script: "Get-Date", timeout_ms: 600_000 }));
  assert.throws(() => validate("powershell_run", { script: "Get-Date", timeout_ms: 600_001 }));
  assert(tools.find(({ name }) => name === "job_submit").inputSchema.properties.tool.enum.includes("file_write_chunk"));
});

// Демо: Проверка поведения «Windows file transfer publishes only verified new files and handles a repeated chunk». В блоке ниже подготавливаем пример, запускаем проверяемый код и сравниваем с ожидаемым результатом.
test("Windows file transfer publishes only verified new files and handles a repeated chunk", async () => {
  const folder = await mkdtemp(join(tmpdir(), "terminal-hub-test-"));
  const path = join(folder, "файл.bin");
  const data = randomBytes(CHUNK_BYTES * 2 + 17);
  let approvals = 0;
  const hub = adminHandlers({ env, approve: async () => { approvals++; } });
  try {
    const { transfer_id: upload } = await hub.file_open({ path, mode: "write", size: data.length, sha256: sha256(data) });
    await assert.rejects(hub.file_commit({ transfer_id: upload }), /не все/);
    await assert.rejects(readFile(path), { code: "ENOENT" });
    for (let offset = 0; offset < data.length;) {
      const block = data.subarray(offset, offset + CHUNK_BYTES);
      const args = { transfer_id: upload, offset, data_base64: block.toString("base64") };
      const result = await hub.file_write_chunk(args);
      assert.deepEqual(await hub.file_write_chunk(args), result);
      offset = result.next_offset;
    }
    const committed = await hub.file_commit({ transfer_id: upload });
    assert.equal(committed.sha256, sha256(data));
    assert.deepEqual(await hub.file_commit({ transfer_id: upload }), committed);
    await hub.file_close({ transfer_id: upload });
    assert.deepEqual(await readFile(path), data);
    await assert.rejects(hub.file_open({ path, mode: "write", size: 0, sha256: sha256("") }), /уже существует/);

    const { entries } = await hub.directory_list({ path: folder });
    assert.deepEqual(entries, [{ name: "файл.bin", type: "file" }]);
    const { transfer_id: download } = await hub.file_open({ path, mode: "read" });
    let offset = 0;
    const blocks = [];
    for (;;) {
      const result = await hub.file_read_chunk({ transfer_id: download, offset });
      blocks.push(Buffer.from(result.data_base64, "base64"));
      if (result.eof) break;
      offset = result.next_offset;
    }
    await hub.file_close({ transfer_id: download });
    assert.deepEqual(Buffer.concat(blocks), data);
    assert.equal(approvals, 3);

    const wrong = join(folder, "wrong.bin");
    const { transfer_id: empty } = await hub.file_open({ path: wrong, mode: "write", size: 0, sha256: sha256("wrong") });
    await assert.rejects(hub.file_commit({ transfer_id: empty }), /SHA-256/);
    await hub.file_close({ transfer_id: empty });
    await assert.rejects(readFile(wrong), { code: "ENOENT" });

    const race = join(folder, "race.bin");
    const { transfer_id: pending } = await hub.file_open({ path: race, mode: "write", size: 0, sha256: sha256("") });
    await writeFile(race, "existing");
    await assert.rejects(hub.file_commit({ transfer_id: pending }), { code: "EEXIST" });
    assert.equal(await readFile(race, "utf8"), "existing");
    await hub.file_close({ transfer_id: pending });
    assert(!(await readdir(folder)).some((name) => name.endsWith(".part")));
  } finally {
    for (const file of await readdir(folder)) await unlink(join(folder, file));
    await rmdir(folder);
  }
});

// Демо: Проверка поведения «file transfer sessions resume by ID and re-approve each reopened endpoint». В блоке ниже подготавливаем пример, запускаем проверяемый код и сравниваем с ожидаемым результатом.
test("file transfer sessions resume by ID and re-approve each reopened endpoint", async () => {
  const folder = await mkdtemp(join(tmpdir(), "terminal-hub-resume-"));
  const sourcePath = join(folder, "source.bin");
  const destinationPath = join(folder, "destination.bin");
  const data = Buffer.from("resumable file contents");
  await writeFile(sourcePath, data);
  let sourceApprovals = 0, destinationApprovals = 0;
  const source = adminHandlers({ env, approve: async () => { sourceApprovals++; } });
  const destination = adminHandlers({ env, approve: async () => { destinationApprovals++; } });
  const transferId = randomUUID();
  try {
    const input = await source.file_open({ path: sourcePath, mode: "read", transfer_id: transferId });
    assert.equal(input.size, data.length);
    assert.equal(input.sha256, sha256(data));
    const output = await destination.file_open({ path: destinationPath, mode: "write", size: data.length,
      sha256: input.sha256, transfer_id: transferId });
    assert.equal(output.offset, 0);
    assert.equal(output.complete, false);

    const first = data.subarray(0, 7);
    await destination.file_write_chunk({ transfer_id: transferId, offset: 0, data_base64: first.toString("base64") });
    const resumedOutput = await destination.file_open({ path: destinationPath, mode: "write", size: data.length,
      sha256: input.sha256, transfer_id: transferId });
    assert.equal(resumedOutput.offset, first.length);
    assert.equal(resumedOutput.complete, false);
    const resumedInput = await source.file_open({ path: sourcePath, mode: "read", transfer_id: transferId });
    assert.equal(resumedInput.sha256, input.sha256);
    assert.equal(sourceApprovals, 2);
    assert.equal(destinationApprovals, 2);

    const rest = await source.file_read_chunk({ transfer_id: transferId, offset: first.length,
      length: data.length - first.length });
    await destination.file_write_chunk({ transfer_id: transferId, offset: first.length,
      data_base64: rest.data_base64 });
    const committed = await destination.file_commit({ transfer_id: transferId });
    assert.equal(committed.sha256, sha256(data));
    assert.deepEqual(await readFile(destinationPath), data);
    assert.deepEqual(await destination.file_commit({ transfer_id: transferId }), committed);
    const replay = await destination.file_open({ path: destinationPath, mode: "write", size: data.length,
      sha256: input.sha256, transfer_id: transferId });
    assert.equal(replay.offset, data.length);
    assert.equal(replay.complete, true);
    assert.equal(destinationApprovals, 3);

    await assert.rejects(destination.file_open({ path: join(folder, "other.bin"), mode: "write",
      size: data.length, sha256: input.sha256, transfer_id: transferId }), /Идентификатор передачи/);
    await assert.rejects(destination.file_open({ path: join(folder, "too-large.bin"), mode: "write",
      size: FILE_LIMIT + 1, sha256: input.sha256, transfer_id: randomUUID() }), /недопустимы/);
    await source.file_close({ transfer_id: transferId });
    await destination.file_close({ transfer_id: transferId });
    assert.equal(sourceApprovals, 2);
    assert.equal(destinationApprovals, 3);
  } finally {
    for (const file of await readdir(folder)) await unlink(join(folder, file));
    await rmdir(folder);
  }
});

// Демо: Проверяем, что русский текст не портится, код ошибки сохраняется, а слишком долгая команда заканчивается по тайм-ауту.
test("PowerShell returns Unicode, exit codes and a bounded execution timeout", async () => {
  const hub = adminHandlers({ env, approve });
  // Демо: На вход получает «response». Ответ передаётся туда, откуда вызвали функцию.
  const result = (response) => JSON.parse(response.content[0].text);
  const success = await hub.powershell_run({ script: "Write-Output 'Привет'; exit 3" });
  assert.equal(success.isError, true);
  assert.equal(result(success).exit_code, 3);
  assert.equal(result(success).stdout.trim(), "Привет");
  const timeout = await hub.powershell_run({ script: "Start-Sleep -Seconds 30", timeout_ms: 500 });
  assert.equal(timeout.isError, true);
  assert.equal(result(timeout).timed_out, true);
});

// Демо: Проверка поведения «process_stop only terminates a process started by this session». В блоке ниже подготавливаем пример, запускаем проверяемый код и сравниваем с ожидаемым результатом.
test("process_stop only terminates a process started by this session", async () => {
  const hub = adminHandlers({ env, approve });
  await assert.rejects(hub.process_stop({ process_id: randomUUID() }), /не запускался/);
  const child = await hub.process_start({ executable: process.execPath, arguments: ["-e", "setInterval(() => {}, 1000)"] });
  try {
    process.kill(child.pid, 0);
    assert.equal((await hub.process_stop(child)).stopped, true);
    assert.throws(() => process.kill(child.pid, 0), { code: "ESRCH" });
  } finally {
    try { process.kill(child.pid); } catch (error) { if (error.code !== "ESRCH") throw error; }
  }
});

