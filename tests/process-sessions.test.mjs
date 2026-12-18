// Демо: Эти тесты проверяют, что терминал можно держать открытым и дочитывать его вывод порциями.
// Демо: Каждая проверка создаёт своё состояние, поэтому результаты соседних проверок ей не мешают.
import { EventEmitter } from "node:events";
import { test } from "node:test";
import assert from "node:assert/strict";
import { createProcessSessions } from "../agent/process-sessions.mjs";
import { adminTools } from "../admin-tools.mjs";

// Демо: Этот блок работы вызывается отдельно, без входных параметров. Для работы обращается к «EventEmitter». Ответ передаётся туда, откуда вызвали функцию.
function fakeChild() {
  const child = new EventEmitter();
  child.pid = 4242;
  child.stdout = new EventEmitter();
  child.stderr = new EventEmitter();
  // Демо: Этот блок работы вызывается отдельно, без входных параметров. Ответ передаётся туда, откуда вызвали функцию.
  child.stdout.setEncoding = () => child.stdout;
  // Демо: Этот блок работы вызывается отдельно, без входных параметров. Ответ передаётся туда, откуда вызвали функцию.
  child.stderr.setEncoding = () => child.stderr;
  child.stdin = new EventEmitter();
  child.stdin.writable = true;
  child.stdin.values = [];
  // Демо: На вход получает «value». Ответ передаётся туда, откуда вызвали функцию.
  child.stdin.write = value => { child.stdin.values.push(value); return true; };
  // Демо: Этот блок работы вызывается отдельно, без входных параметров. Для работы обращается к «child.emit». Ответ передаётся туда, откуда вызвали функцию.
  child.kill = () => { child.emit("close", 0, "SIGTERM"); return true; };
  return child;
}

// Демо: Проверка поведения «interactive session keeps a bounded cursor and confirms each operation». В блоке ниже подготавливаем пример, запускаем проверяемый код и сравниваем с ожидаемым результатом.
test("interactive session keeps a bounded cursor and confirms each operation", async () => {
  const child = fakeChild();
  let approvals = 0;
  const sessions = createProcessSessions({
    approve: async () => { approvals++; },
    env: { USERPROFILE: process.env.USERPROFILE, SystemRoot: process.env.SystemRoot },
    // Демо: Этот блок работы вызывается отдельно, без входных параметров. Для работы обращается к «queueMicrotask». Ответ передаётся туда, откуда вызвали функцию.
    spawnProcess: () => {
      queueMicrotask(() => child.emit("spawn"));
      return child;
    },
  });
  const started = await sessions.start_process({ shell: "node" });
  assert.match(started.session_id, /^[0-9a-f-]{36}$/i);
  child.stdout.emit("data", "one\n");
  const first = await sessions.read_process_output({ session_id: started.session_id, offset: 0 });
  assert.equal(first.events.map(event => event.text).join(""), "one\n");
  assert.equal(first.next_offset, 1);
  await sessions.interact_with_process({ session_id: started.session_id, input: "2+2\n" });
  assert.deepEqual(child.stdin.values, ["2+2\n"]);
  const listed = await sessions.list_sessions();
  assert.equal(listed[0].session_id, started.session_id);
  await sessions.terminate_process({ session_id: started.session_id });
  assert.equal(approvals, 5);
});

// Демо: Проверка поведения «interactive session rejects stale and unsafe input». В блоке ниже подготавливаем пример, запускаем проверяемый код и сравниваем с ожидаемым результатом.
test("interactive session rejects stale and unsafe input", async () => {
  const child = fakeChild();
  const sessions = createProcessSessions({
    approve: async () => {},
    env: { USERPROFILE: process.env.USERPROFILE, SystemRoot: process.env.SystemRoot },
    // Демо: Этот блок работы вызывается отдельно, без входных параметров. Для работы обращается к «queueMicrotask». Ответ передаётся туда, откуда вызвали функцию.
    spawnProcess: () => { queueMicrotask(() => child.emit("spawn")); return child; },
  });
  const { session_id } = await sessions.start_process({ shell: "node" });
  await assert.rejects(sessions.interact_with_process({ session_id, input: "\0" }), /NUL/);
  await assert.rejects(sessions.read_process_output({ session_id, offset: 99 }), /за концом/);
  await assert.rejects(sessions.terminate_process({ session_id: "not-an-id" }), /session_id/);
});

// Демо: Проверка поведения «concurrent pending approvals reserve slots under the twenty-session limit». В блоке ниже подготавливаем пример, запускаем проверяемый код и сравниваем с ожидаемым результатом.
test("concurrent pending approvals reserve slots under the twenty-session limit", async () => {
  let releaseApproval;
  const approvalGate = new Promise(resolve => { releaseApproval = resolve; });
  let resolveTwentyApprovals;
  const twentyApprovals = new Promise(resolve => { resolveTwentyApprovals = resolve; });
  let approvals = 0, spawns = 0;
  const sessions = createProcessSessions({
    // Демо: Этот блок работы вызывается отдельно, без входных параметров. Для работы обращается к «resolveTwentyApprovals».
    approve: async () => {
      if (++approvals === 20) resolveTwentyApprovals();
      await approvalGate;
    },
    env: { USERPROFILE: process.env.USERPROFILE, SystemRoot: process.env.SystemRoot },
    // Демо: Этот блок работы вызывается отдельно, без входных параметров. Для работы обращается к «fakeChild», «queueMicrotask». Ответ передаётся туда, откуда вызвали функцию.
    spawnProcess: () => {
      spawns++;
      const child = fakeChild();
      queueMicrotask(() => child.emit("spawn"));
      return child;
    },
  });
  const starts = Array.from({ length: 21 }, () => sessions.start_process({ shell: "node" }));
  const outcomesPromise = Promise.allSettled(starts);
  let timeoutId;
  const reachedLimit = await Promise.race([
    twentyApprovals.then(() => true),
    new Promise(resolve => { timeoutId = setTimeout(() => resolve(false), 5000); }),
  ]);
  clearTimeout(timeoutId);
  releaseApproval();
  assert.equal(reachedLimit, true, "20 pending launches should reach approval before timeout");
  assert.equal(approvals, 20);
  const outcomes = await outcomesPromise;
  assert.equal(outcomes.filter(item => item.status === "fulfilled").length, 20);
  assert.equal(outcomes.filter(item => item.status === "rejected").length, 1);
  assert.equal(spawns, 20);
  const listed = await sessions.list_sessions();
  assert.equal(listed.length, 20);
  for (const session of listed)
    await sessions.terminate_process({ session_id: session.session_id });
});

// Демо: Проверка поведения «catalog includes the Preview 15 session contract». В блоке ниже подготавливаем пример, запускаем проверяемый код и сравниваем с ожидаемым результатом.
test("catalog includes the Preview 15 session contract", () => {
  for (const name of ["start_process", "read_process_output", "interact_with_process", "list_sessions", "terminate_process"])
    assert.ok(adminTools[name]);
  assert.deepEqual(adminTools.start_process.properties.shell.enum, ["powershell", "cmd", "python", "node", "wsl"]);
});

// Демо: Проверка поведения «Частые фрагменты вывода читаются постранично, закрытый ввод не ломает чтение». В блоке ниже подготавливаем пример, запускаем проверяемый код и сравниваем с ожидаемым результатом.
test("Частые фрагменты вывода читаются постранично, закрытый ввод не ломает чтение",async () => {
  const child = fakeChild();
  const sessions = createProcessSessions({
    approve:async()=>{},
    env:{USERPROFILE:process.env.USERPROFILE,SystemRoot:process.env.SystemRoot},
    // Демо: Этот блок работы вызывается отдельно, без входных параметров. Для работы обращается к «queueMicrotask». Ответ передаётся туда, откуда вызвали функцию.
    spawnProcess:()=>{ queueMicrotask(()=>child.emit("spawn")); return child; },
  });
  const {session_id}=await sessions.start_process({shell:"node"});
  for (let i=0;i<5000;i++) child.stdout.emit("data",String(i));
  const page=await sessions.read_process_output({session_id,offset:0,wait_ms:25000});
  assert.equal(page.truncated,true);
  assert.equal(page.events.length,512);
  assert.equal(page.events[0].text,"904");
  // Демо: Этот блок работы вызывается отдельно, без входных параметров. Для работы обращается к «queueMicrotask». Ответ передаётся туда, откуда вызвали функцию.
  child.stdin.write=()=>{queueMicrotask(()=>child.stdin.emit("error",Error("EPIPE")));return false;};
  await assert.rejects(sessions.interact_with_process({session_id,input:"1"}),/закрыт/);
  assert.equal(child.stdin.listenerCount("drain"),0);
  assert.equal(child.stdin.listenerCount("close"),0);
  await assert.rejects(sessions.interact_with_process({session_id,input:"2"}),/закрыт/);
  const next=await sessions.read_process_output({session_id,offset:page.next_offset});
  assert.equal(next.events[0].sequence,page.next_offset);
  assert.equal(next.truncated,false);
  await sessions.terminate_process({session_id});
});
