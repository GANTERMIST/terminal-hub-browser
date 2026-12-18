// Демо: Проверяет, как сервер отдаёт веб-панель, включая обновление отображаемых данных.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { hash } from '../worker/auth.mjs';
import { panel } from '../worker/panel.mjs';

const origin = 'https://panel.invalid';
const key = 'a'.repeat(64);
const fragment = '/dashboard?fragment=1&period=week';

// Демо: На вход получает «rows». Для работы обращается к «Map», «hash». Ответ передаётся туда, откуда вызвали функцию.
async function fixture(rows = []) {
  const sessions = new Map();
  const reads = [];
  const objects = new Map([
    ['terminal-hub-panel-v1', {
      // Демо: На вход получает «id», «expires».
      async openPanel(id, expires) { sessions.set(id, expires); },
      // Демо: На вход получает «id». Для работы обращается к «Date.now». Ответ передаётся туда, откуда вызвали функцию.
      async hasPanel(id) { return sessions.get(id) > Date.now(); },
      // Демо: На вход получает «id». Для работы обращается к «sessions.delete».
      async closePanel(id) { sessions.delete(id); },
    }],
    ['private-terminal-hub-v1', {
      // Демо: На вход получает «args». Ответ передаётся туда, откуда вызвали функцию.
      async list(...args) { reads.push(args); return rows; },
    }],
  ]);
  const env = {
    OWNER_HASH: await hash(key),
    HUB: { idFromName: name => name, get: id => objects.get(id) },
    OAUTH_KV: { async get() {
      reads.push('quota');
      return { at: new Date().toISOString(), used: 73291 };
    } },
  };
  // Демо: На вход получает «path», «init». Для работы обращается к «panel», «Request». Ответ передаётся туда, откуда вызвали функцию.
  const request = (path, init) => panel(new Request(origin + path, init), env);
  // Демо: На вход получает «path», «body», «headers». Для работы обращается к «request». Ответ передаётся туда, откуда вызвали функцию.
  const post = (path, body, headers = {}) => request(path, {
    method: 'POST', headers: { Origin: origin, ...headers }, body,
  });
  // Демо: Этот блок работы вызывается отдельно, без входных параметров. Для работы обращается к «Date.now», «post», «URLSearchParams». Ответ передаётся туда, откуда вызвали функцию.
  const login = async () => {
    const start = Date.now();
    const response = await post('/login', new URLSearchParams({ key }));
    assert.equal(response.status, 303);
    assert.equal(response.headers.get('Location'), '/');
    const cookie = response.headers.get('Set-Cookie');
    const [pair, ...flags] = cookie.split(/;\s*/);
    assert.match(pair, /^__Host-hub=[a-f0-9-]{36}$/);
    for (const flag of ['Secure', 'HttpOnly', 'SameSite=Strict', 'Path=/', 'Max-Age=1800'])
      assert.ok(flags.includes(flag), flag);
    assert.doesNotMatch(cookie, /;\s*domain=/i);
    const [id, expires] = [...sessions][0];
    assert.match(id, /^[a-f0-9]{64}$/);
    assert.ok(expires >= start + 1800000 && expires <= Date.now() + 1800000);
    return { Cookie: pair };
  };
  return { request, post, login, sessions, reads };
}

// Демо: На вход получает «response». Для работы обращается к «assert.equal», «assert.ok».
function checkHeaders(response) {
  const h = response.headers;
  assert.match(h.get('Cache-Control'), /\bprivate\b/i);
  assert.match(h.get('Cache-Control'), /\bno-store\b/i);
  assert.match(h.get('Content-Type'), /^text\/html;\s*charset=utf-8/i);
  assert.equal(h.get('X-Content-Type-Options'), 'nosniff');
  assert.match(h.get('Referrer-Policy'), /^(same-origin|no-referrer)$/);
  assert.match(h.get('X-Robots-Tag'), /\bnoindex\b/);
  const csp = h.get('Content-Security-Policy').split(';').map(item => item.trim());
  for (const rule of ["default-src 'none'", "frame-ancestors 'none'", "form-action 'self'", "base-uri 'none'"])
    assert.ok(csp.includes(rule), rule);
}

// Демо: Проверка поведения «Гость видит форму входа, приватный фрагмент не выдаётся». В блоке ниже подготавливаем пример, запускаем проверяемый код и сравниваем с ожидаемым результатом.
test('Гость видит форму входа, приватный фрагмент не выдаётся', async () => {
  const { request, reads } = await fixture();
  for (const path of ['/', '/dashboard']) {
    const response = await request(path);
    assert.equal(response.status, 200);
    checkHeaders(response);
    const html = await response.text();
    assert.match(html, /<form\b(?=[^>]*method="post")[^>]*action="\/login"/i);
    assert.match(html, /<input\b(?=[^>]*name="key")[^>]*type="password"/i);
    assert.doesNotMatch(html, /role="alert"/);
  }
  const denied = await request(fragment);
  assert.equal(denied.status, 401);
  checkHeaders(denied);
  assert.equal(denied.headers.has('X-Hub-View'), false);
  assert.equal(await denied.text(), '');
  assert.deepEqual(reads, []);
});

// Демо: Проверка поведения «Неверный ключ и неподдерживаемый формат не открывают сеанс». В блоке ниже подготавливаем пример, запускаем проверяемый код и сравниваем с ожидаемым результатом.
test('Неверный ключ и неподдерживаемый формат не открывают сеанс', async () => {
  const { post, sessions, reads } = await fixture();
  const wrong = 'b'.repeat(64);
  for (const body of [new URLSearchParams({ key: wrong }), JSON.stringify({ key })]) {
    const response = await post('/login', body);
    assert.equal(response.status, 401);
    checkHeaders(response);
    assert.equal(response.headers.has('Set-Cookie'), false);
    const html = await response.text();
    assert.match(html, /role="alert"/);
    assert.ok(!html.includes(key) && !html.includes(wrong));
  }
  assert.equal(sessions.size, 0);
  assert.deepEqual(reads, []);
});

// Демо: Проверка поведения «Вход и выход требуют POST с того же источника». В блоке ниже подготавливаем пример, запускаем проверяемый код и сравниваем с ожидаемым результатом.
test('Вход и выход требуют POST с того же источника', async () => {
  const { request, post, sessions } = await fixture();
  for (const path of ['/login', '/logout']) {
    assert.equal((await request(path)).status, 405);
    const body = new URLSearchParams({ key });
    assert.equal((await request(path, { method: 'POST', body })).status, 403);
    assert.equal((await post(path, body, { Origin: 'https://other.invalid' })).status, 403);
  }
  assert.equal(sessions.size, 0);
});

// Демо: Проверка поведения «После входа панель показывает данные, фрагмент учитывает выбранный период». В блоке ниже подготавливаем пример, запускаем проверяемый код и сравниваем с ожидаемым результатом.
test('После входа панель показывает данные, фрагмент учитывает выбранный период', async context => {
  context.mock.timers.enable({ apis: ['Date'], now: Date.UTC(2026, 11, 15, 12) });
  const { request, login, reads } = await fixture([
    { device: 'alpha42', online: true, count: 831, average: 827, p95: 912, rtt: 419,
      errors: 2, retries: 3, tools: [{ tool: 'powershell_run', count: 8, average: 827, p95: 912, errors: 2, retries: 3 }] },
    { device: 'beta58', online: false },
  ]);
  const headers = await login();
  for (const path of ['/', fragment]) {
    const response = await request(path, { headers });
    assert.equal(response.status, 200);
    checkHeaders(response);
    const html = await response.text();
    const visible = html.replace(/<(script|style)\b[^>]*>[\s\S]*?<\/\1>/gi, '').replace(/<[^>]*>/g, ' ');
    assert.match(visible, /alpha42/i);
    assert.match(visible, /beta58/i);
    for (const metric of ['831', '827', '912', '419', '73291', 'Ошибки 2', 'Повторные доставки 3', 'powershell_run'])
      assert.ok(visible.replace(/\s/g, '').includes(metric.replace(/\s/g, '')), metric);
    if (path === fragment) {
      assert.equal(response.headers.get('X-Hub-View'), '1');
      assert.doesNotMatch(html, /<(?:html|script)\b/i);
    } else {
      assert.match(html, /<form\b(?=[^>]*method="post")[^>]*action="\/logout"/i);
      const csp = response.headers.get('Content-Security-Policy');
      const nonce = csp.match(/script-src 'nonce-([^']+)'/)[1];
      assert.ok(html.includes('nonce="' + nonce + '"'));
      assert.match(csp, /connect-src 'self'/);
    }
  }
  assert.deepEqual(reads.filter(Array.isArray).at(-1), [true, 'week', false]);
});

// Демо: Проверка поведения «Имя устройства со специальными символами выводится текстом». В блоке ниже подготавливаем пример, запускаем проверяемый код и сравниваем с ожидаемым результатом.
test('Имя устройства со специальными символами выводится текстом', async () => {
  const { request, login } = await fixture([{ device: 'desk<sample>&lab', online: true }]);
  const response = await request(fragment, { headers: await login() });
  assert.equal(response.status, 200);
  const html = await response.text();
  assert.doesNotMatch(html, /<sample>/i);
  assert.match(html, /desk&(?:lt|#60);sample&(?:gt|#62);&(?:amp|#38);lab/i);
});

// Демо: Проверка поведения «При пустом списке устройств фрагмент остаётся доступным». В блоке ниже подготавливаем пример, запускаем проверяемый код и сравниваем с ожидаемым результатом.
test('При пустом списке устройств фрагмент остаётся доступным', async () => {
  const { request, login, reads } = await fixture();
  const response = await request(fragment, { headers: await login() });
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('X-Hub-View'), '1');
  assert.deepEqual(reads.filter(Array.isArray), [[true, 'week', false]]);
  const html = await response.text();
  assert.match(html, /\S/);
  assert.doesNotMatch(html, /\b(?:NaN|undefined)\b/);
});

// Демо: Проверка поведения «Выход закрывает сеанс и прекращает доступ к данным». В блоке ниже подготавливаем пример, запускаем проверяемый код и сравниваем с ожидаемым результатом.
test('Выход закрывает сеанс и прекращает доступ к данным', async () => {
  const { login, post, request, sessions, reads } = await fixture();
  const headers = await login();
  const response = await post('/logout', null, headers);
  assert.equal(response.status, 303);
  assert.equal(response.headers.get('Location'), '/');
  assert.match(response.headers.get('Set-Cookie'), /^__Host-hub=;.*\bMax-Age=0\b/i);
  assert.equal(sessions.size, 0);
  assert.equal((await request(fragment, { headers })).status, 401);
  assert.deepEqual(reads, []);
});
