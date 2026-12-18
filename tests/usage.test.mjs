// Демо: Проверяет расчёт квоты и поведение прогноза при недостаточных или устаревших данных.
import { test } from "node:test";
import assert from "node:assert/strict";
import { quota, quotaForecast } from "../worker/usage.mjs";

// Демо: Проверка поведения «quota forecast uses recent same-day samples and projects to the UTC reset». В блоке ниже подготавливаем пример, запускаем проверяемый код и сравниваем с ожидаемым результатом.
test("quota forecast uses recent same-day samples and projects to the UTC reset", async () => {
  const now = new Date("2026-12-16T12:00:00.000Z");
  const sample = {
    at: now.toISOString(), used: 48000,
    history: [
      { at: Date.parse("2026-12-16T11:00:00.000Z") / 1000, used: 45000 },
      { at: Date.parse("2026-12-16T11:30:00.000Z") / 1000, used: 46500 },
    ],
  };
  assert.equal(quotaForecast(sample, now), 84000);
  const html = await quota({OAUTH_KV:{get:async()=>sample}},now);
  assert.match(html,/Прогноз к сбросу 84\u00a0000 запросов/);
  assert.doesNotMatch(html,/warn\\">Прогноз/);
});

// Демо: Проверка поведения «quota forecast stays unknown for short, stale, reset or future samples». В блоке ниже подготавливаем пример, запускаем проверяемый код и сравниваем с ожидаемым результатом.
test("quota forecast stays unknown for short, stale, reset or future samples", () => {
  const now = new Date("2026-12-16T12:00:00.000Z");
  const sample = {at:now.toISOString(),used:50,history:[{at:(now.getTime()-10*60000)/1000,used:40}]};
  assert.equal(quotaForecast(sample,now),null);
  sample.history=[{at:(now.getTime()-30*60000)/1000,used:60}];
  assert.equal(quotaForecast(sample,now),null);
  sample.history=[{at:(now.getTime()-30*60000)/1000,used:40}];
  assert.equal(quotaForecast({...sample,at:new Date(now.getTime()-21*60000).toISOString()},now),null);
  assert.equal(quotaForecast({...sample,at:new Date(now.getTime()+60000).toISOString()},now),null);
  assert.equal(quotaForecast({...sample,at:"2026-12-15T23:59:00.000Z"},now),null);
});
