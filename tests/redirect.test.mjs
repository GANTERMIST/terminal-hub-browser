// Демо: Проверяет допустимые адреса возврата браузера и сохранение ожидаемых вариантов.
import {test} from "node:test";
import assert from "node:assert/strict";
import {allowedRedirect} from "../worker/redirect.mjs";
const redirectUri = "http://127.0.0.1:48571/callback";
const request = {redirectUri, responseType:"code", clientId:"test", state:"state",
  codeChallengeMethod:"S256", codeChallenge:"a".repeat(43)};
// Демо: На вход получает «overrides», «registered». Для работы обращается к «allowedRedirect». Ответ передаётся туда, откуда вызвали функцию.
const allow = (overrides = {}, registered = redirectUri) =>
  allowedRedirect({...request, ...overrides}, ["chatgpt.com"], {
    // Демо: Этот блок работы вызывается отдельно, без входных параметров. Ответ передаётся туда, откуда вызвали функцию.
    lookupClient: async () => ({redirectUris:[registered]})
  });
// Демо: Проверка поведения «Точный зарегистрированный адрес возврата с PKCE и state». В блоке ниже подготавливаем пример, запускаем проверяемый код и сравниваем с ожидаемым результатом.
test("Точный зарегистрированный адрес возврата с PKCE и state", async () => {
  assert.equal(await allow(), true);
  for (const suffix of ["/", "?next=x", "#x", "/../callback"])
    assert.equal(await allow({redirectUri:redirectUri+suffix}), false);
  for (const patch of [{state:""}, {codeChallengeMethod:"plain"}, {codeChallenge:""},
    {responseType:"token"}, {redirectUri:"http://localhost:48571/callback"},
    {redirectUri:"http://127.0.0.1:48572/callback"}]) assert.equal(await allow(patch), false);
  assert.equal(await allow({}, "http://127.0.0.1:48572/callback"), false);
});
// Демо: Сверяем ожидаемые адреса и не принимаем посторонний адрес для возврата после входа.
test("Список HTTPS-адресов ChatGPT сохраняется", async () => {
  assert.equal(await allow({redirectUri:"https://chatgpt.com/callback"}), true);
  assert.equal(await allow({redirectUri:"https://chatgpt.com.example.org/"}), false);
});
