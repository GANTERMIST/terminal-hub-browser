// Демо: Подаёт разные интервалы времени и проверяет, как выбирается шаг графика.
import test from "node:test";
import assert from "node:assert/strict";
import {range,duration,localDate,localInput} from "../worker/range.mjs";
import {plot,combined} from "../worker/charts.mjs";
const now=Date.parse("2026-12-14T17:20:30+05:00");
// Демо: Проверка поведения «custom period and calendar alignment». В блоке ниже подготавливаем пример, запускаем проверяемый код и сравниваем с ожидаемым результатом.
test("custom period and calendar alignment",()=>{
  assert.equal(duration("2h"),120);assert.equal(duration("1,5h"),90);
  assert.equal(duration("0m"),null);
  const r=range("month",now);
  assert.equal((r.start+5*3600000)%(6*3600000),0);
  assert.equal(localInput(localDate("2026-12-14T13:00")),"2026-12-14T13:00");
  assert.equal(range("2h",now).step,1);
});
// Демо: Проверка поведения «fixed history and zoom resolution». В блоке ниже подготавливаем пример, запускаем проверяемый код и сравниваем с ожидаемым результатом.
test("fixed history and zoom resolution",()=>{
  const from=localDate("2026-12-14T12:00"),to=localDate("2026-12-14T14:00");
  const r=range({from,to},now);
  assert.equal(r.from,from);assert.equal(r.to,to);assert.equal(r.size,120);
  assert.equal(r.fixed,true);
  assert.equal(range({from:now-60000,to:now},now).step,1);
  assert.ok(range({from:now-40*86400000,to:now},now).size<=181);
  new Function(plot);
  assert.match(combined([],[],String,r),/datetime-local/);
});