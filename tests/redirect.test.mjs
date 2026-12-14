import {test} from "node:test";
import assert from "node:assert/strict";
import {allowedRedirect} from "../worker/redirect.mjs";
const redirectUri = "http://127.0.0.1:48571/callback";
const request = {redirectUri, responseType:"code", clientId:"test", state:"state",
  codeChallengeMethod:"S256", codeChallenge:"a".repeat(43)};
const allow = (overrides = {}, registered = redirectUri) =>
  allowedRedirect({...request, ...overrides}, ["chatgpt.com"], {
    lookupClient: async () => ({redirectUris:[registered]})
  });
test("Точный зарегистрированный адрес возврата с PKCE и state", async () => {
  assert.equal(await allow(), true);
  for (const suffix of ["/", "?next=x", "#x", "/../callback"])
    assert.equal(await allow({redirectUri:redirectUri+suffix}), false);
  for (const patch of [{state:""}, {codeChallengeMethod:"plain"}, {codeChallenge:""},
    {responseType:"token"}, {redirectUri:"http://localhost:48571/callback"},
    {redirectUri:"http://127.0.0.1:48572/callback"}]) assert.equal(await allow(patch), false);
  assert.equal(await allow({}, "http://127.0.0.1:48572/callback"), false);
});
test("Список HTTPS-адресов ChatGPT сохраняется", async () => {
  assert.equal(await allow({redirectUri:"https://chatgpt.com/callback"}), true);
  assert.equal(await allow({redirectUri:"https://chatgpt.com.example.org/"}), false);
});
