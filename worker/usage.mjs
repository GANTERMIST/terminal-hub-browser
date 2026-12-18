// Демо: Квота — ограничение на объём использования облака.
// Демо: Этот файл берёт замеры и оценивает, каких значений можно ожидать к концу дня, если нагрузка не изменится.
const format = new Intl.NumberFormat("ru-RU");
const date = new Intl.DateTimeFormat("ru-RU", {
  timeZone: "Asia/Yekaterinburg", dateStyle: "short", timeStyle: "short",
});
// Демо: На вход получает «value». Для работы обращается к «Number.isFinite», «Date.parse», «date.format». Ответ передаётся туда, откуда вызвали функцию.
export function localTime(value) {
  return value && Number.isFinite(Date.parse(value)) ? date.format(new Date(value)) : "нет данных";
}

// Демо: Прогноз не знает будущую нагрузку. Он продолжает текущий средний темп до полуночи UTC.
// Демо: Если замеров недостаточно или они слишком старые, лучше не показывать число.
export function quotaForecast(sample, now = new Date()) {
  const stamp = Date.parse(sample?.at ?? "");
  if (!Number.isSafeInteger(sample?.used) || sample.used < 0 || !Number.isFinite(stamp) || stamp > now.getTime()
      || new Date(stamp).toISOString().slice(0, 10) !== now.toISOString().slice(0, 10)
      || now.getTime() - stamp > 20 * 60000) return null;
  const day = Math.floor(stamp / 86400000) * 86400000;
  const points = (Array.isArray(sample.history) ? sample.history : []).map(point => {
    const at = Number.isInteger(point?.slot) ? day + point.slot * 600000 : point?.at * 1000;
    return [at, point?.used];
  }).filter(([at, used]) => Number.isSafeInteger(at) && at >= now.getTime() - 3 * 3600000
    && at <= stamp && Number.isSafeInteger(used) && used >= 0
    && new Date(at).toISOString().slice(0, 10) === now.toISOString().slice(0, 10));
  points.push([stamp, sample.used]);
  const unique = [...new Map(points.map(point => [point[0], point])).values()].sort((a, b) => a[0] - b[0]);
  if (unique.length < 2 || stamp - unique[0][0] < 20 * 60000) return null;
  const start = unique[0], end = unique.at(-1);
  if (end[1] < start[1]) return null;
  const reset = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 1);
  const rate = (end[1] - start[1]) / (end[0] - start[0]);
  return Math.max(sample.used, Math.ceil(sample.used + rate * (reset - stamp)));
}

// Демо: На вход получает «env», «now», «history». Для работы обращается к «Date», «Number.isSafeInteger», «stamp.toISOString». Ответ передаётся туда, откуда вызвали функцию.
export async function quota(env, now = new Date(), history = []) {
  const sample = await env.OAUTH_KV.get("terminal-hub:workers-usage:v1", "json").catch(() => null);
  const stamp = new Date(sample?.at ?? NaN);
  const valid = Number.isSafeInteger(sample?.used) && sample.used >= 0 && stamp <= now;
  const today = valid && stamp.toISOString().slice(0, 10) === now.toISOString().slice(0, 10);
  const left = today ? Math.max(0, 100000 - sample.used) : null;
  const percent = today ? Math.min(100, sample.used / 1000) : 0;
  const forecast = today ? quotaForecast(sample, now) : null;
  if (valid) {
    const day = Math.floor(stamp.getTime()/86400000)*86400000;
    for (const point of Array.isArray(sample.history) ? sample.history : []) {
      const at = Number.isInteger(point?.slot) ? day+point.slot*600000 : point?.at*1000;
      if (Number.isSafeInteger(at) && at<=now && at>=now-2592000000 && Number.isSafeInteger(point?.used) && point.used>=0)
        history.push([at,point.used]);
    }
    history.push([stamp.getTime(),sample.used]);
  }
  return `<section class="quota">
    <div class="row"><h2>Квота Workers</h2><small>Сброс в 05:00</small></div>
    <div class="quota-main"><strong>${today ? format.format(sample.used) : "—"}</strong><span>из 100 000 запросов</span></div>
    <div class="quota-track" role="progressbar" aria-label="Использованная квота Workers" aria-valuemin="0" aria-valuemax="100000" ${today ? `aria-valuenow="${Math.min(100000,sample.used)}"` : 'aria-valuetext="Нет замера"'}><span style="width:${percent}%"></span></div>
    ${forecast == null ? "" : `<p class="quota-forecast ${forecast > 100000 ? "warn" : ""}">Прогноз к сбросу ${format.format(forecast)} запросов</p>`}
    ${valid ? `<div class="row">${today ? `<small>Осталось ${format.format(left)}</small>` : ""}<small>Замер ${date.format(stamp)}</small></div>` : ""}
    ${!today ? '<p class="warn">За сегодня пока нет замера.</p>' : ""}
    ${today && now - stamp > 1200000 ? '<p class="warn">Данные устарели. Проверьте сбор статистики на AR.</p>' : ""}
  </section>`;
}
