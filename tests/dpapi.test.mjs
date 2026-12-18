// Демо: Проверяет, как Windows-защита обрабатывает сохранённые результаты и повреждённые записи.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { PassThrough } from 'node:stream';
import { EventEmitter } from 'node:events';
import { randomBytes } from 'node:crypto';
import { createDpapiProtector } from '../agent/result-outbox.mjs';

// Демо: Проверка поведения «DPAPI сериализует ответы, ограничивает повторное использование и не путает фрагменты». В блоке ниже подготавливаем пример, запускаем проверяемый код и сравниваем с ожидаемым результатом.
test('DPAPI сериализует ответы, ограничивает повторное использование и не путает фрагменты', async t => {
  const calls = [];
  const children = [];
  // Демо: На вход получает «executable», «argv», «options». Для работы обращается к «assert.equal», «Object.assign», «EventEmitter». Ответ передаётся туда, откуда вызвали функцию.
  function spawnImpl(executable, argv, options) {
    assert.equal(options.env.HUB_TOKEN, undefined);
    assert.equal(options.windowsHide, true);
    const child = Object.assign(new EventEmitter(), {
      stdin: new PassThrough(), stdout: new PassThrough(), kill() { this.killed = true; },
    });
    children.push(child);
    // Демо: Этот обработчик запускается, когда приходит событие «новый кусок данных». Для работы обращается к «child.stdout.write», «setImmediate».
    child.stdin.on('data', data => {
      calls.push(String(data)[0]);
      const response = String(data).slice(1).trim();
      child.stdout.write(response.slice(0, 1));
      setImmediate(() => child.stdout.write(response.slice(1) + '\r\n'));
    });
    return child;
  }
  const protect = createDpapiProtector({ spawnImpl, executable: 'test', idleMs: 60_000 });
  // Демо: Этот обработчик вызывается при событии, которое регистрируем здесь. Для работы обращается к «protect.close». Ответ передаётся туда, откуда вызвали функцию.
  t.after(() => protect.close());
  const inputs = Array.from({length:20}, (_,i) => Buffer.from("тест " + i));
  assert.deepEqual(await Promise.all(inputs.map(buf => protect('protect', buf))), inputs);
  assert.equal(children.length, 1);
  assert.equal(calls.join(''), 'P'.repeat(20));
  protect.close();
  assert.equal(children[0].killed, true);
  children[0].stdout.write("b2xk\n");
  assert.deepEqual(await protect('unprotect', inputs[0]), inputs[0]);
  assert.equal(children.length, 2);
  assert.equal(calls.at(-1), 'U');
  await assert.rejects(protect('other', inputs[0]), {code:'DPAPI_INVALID_REQUEST'});
});

// Демо: Проверка поведения «DPAPI не принимает лишние строки, ошибки и ответы после тайм-аута». В блоке ниже подготавливаем пример, запускаем проверяемый код и сравниваем с ожидаемым результатом.
test('DPAPI не принимает лишние строки, ошибки и ответы после тайм-аута', async t => {
  const children = [];
  // Демо: Этот блок работы вызывается отдельно, без входных параметров. Для работы обращается к «Object.assign», «EventEmitter», «PassThrough». Ответ передаётся туда, откуда вызвали функцию.
  const spawnImpl = () => {
    const child = Object.assign(new EventEmitter(), {
      stdin: new PassThrough(), stdout: new PassThrough(), kill() { this.killed = true; },
    });
    children.push(child);
    // Демо: Этот обработчик запускается, когда приходит событие «новый кусок данных». Для работы обращается к «child.stdout.write», «child.emit», «children.stdout.write».
    child.stdin.on('data', () => {
      if (children.length === 1) child.stdout.write("b2xk\nb2xk\n");
      if (children.length === 2) child.emit('close', 1);
      if (children.length === 4) {
        children[2].stdout.write("b2xk\n");
        child.stdout.write("b2s=\n");
      }
    });
    return child;
  };
  const protect = createDpapiProtector({ spawnImpl, executable:'test', timeoutMs:80 });
  // Демо: Этот обработчик вызывается при событии, которое регистрируем здесь. Для работы обращается к «protect.close». Ответ передаётся туда, откуда вызвали функцию.
  t.after(() => protect.close());
  for (const code of ['DPAPI_INVALID_RESPONSE','DPAPI_OPERATION_FAILED','DPAPI_HELPER_TIMEOUT'])
    await assert.rejects(protect('protect', Buffer.from('test')), {code});
  assert.deepEqual(await protect('protect', Buffer.from('test')), Buffer.from('ok'));
  assert.ok(children.slice(0,3).every(child => child.killed));
});

// Демо: Проверка поведения «Windows DPAPI восстанавливает двоичные данные после перезапуска и отклоняет повреждённые». В блоке ниже подготавливаем пример, запускаем проверяемый код и сравниваем с ожидаемым результатом.
test('Windows DPAPI восстанавливает двоичные данные после перезапуска и отклоняет повреждённые', {
  skip: process.platform !== "win32",
}, async t => {
  const protect = createDpapiProtector();
  // Демо: Этот обработчик вызывается при событии, которое регистрируем здесь. Для работы обращается к «protect.close». Ответ передаётся туда, откуда вызвали функцию.
  t.after(() => protect.close());
  const original = [Buffer.from("результат"), randomBytes(256 * 1024), randomBytes(1450000)];
  const sealed = await Promise.all(original.map(bytes => protect("protect", bytes)));
  protect.close();
  for (const [i, data] of sealed.entries()) {
    assert.ok(!data.includes(original[i]));
    assert.deepEqual(await protect("unprotect", data), original[i]);
  }
  const broken = Buffer.from(sealed[0]);
  broken[broken.length - 1] ^= 1;
  await assert.rejects(protect("unprotect", broken), {code:"DPAPI_OPERATION_FAILED"});
  assert.deepEqual(await protect("unprotect", sealed[0]), original[0]);
});
