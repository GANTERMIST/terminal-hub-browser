const format = new Intl.NumberFormat("ru-RU");
const date = new Intl.DateTimeFormat("ru-RU", {
  timeZone: "Asia/Yekaterinburg", dateStyle: "short", timeStyle: "short",
});
export function localTime(value) {
  return value && Number.isFinite(Date.parse(value)) ? date.format(new Date(value)) : "нет данных";
}

export async function quota(env, now = new Date(), history = []) {
  const sample = await env.OAUTH_KV.get("terminal-hub:workers-usage:v1", "json").catch(() => null);
  const stamp = new Date(sample?.at ?? NaN);
  const valid = Number.isSafeInteger(sample?.used) && sample.used >= 0 && stamp <= now;
  const today = valid && stamp.toISOString().slice(0, 10) === now.toISOString().slice(0, 10);
  const left = today ? Math.max(0, 100000 - sample.used) : null;
  const percent = today ? Math.min(100, sample.used / 1000) : 0;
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
    ${valid ? `<div class="row">${today ? `<small>Осталось ${format.format(left)}</small>` : ""}<small>Замер ${date.format(stamp)}</small></div>` : ""}
    ${!today ? '<p class="warn">За сегодня пока нет замера.</p>' : ""}
    ${today && now - stamp > 1200000 ? '<p class="warn">Данные устарели. Проверьте сбор статистики на AR.</p>' : ""}
  </section>`;
}
