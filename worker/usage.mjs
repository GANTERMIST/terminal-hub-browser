const format = new Intl.NumberFormat("ru-RU");
const date = new Intl.DateTimeFormat("ru-RU", {
  timeZone: "Asia/Yekaterinburg", dateStyle: "short", timeStyle: "short",
});
export function localTime(value) {
  return value && Number.isFinite(Date.parse(value)) ? date.format(new Date(value)) : "нет данных";
}

export async function quota(env, now = new Date()) {
  const sample = await env.OAUTH_KV.get("terminal-hub:workers-usage:v1", "json").catch(() => null);
  const stamp = new Date(sample?.at ?? NaN);
  const valid = Number.isSafeInteger(sample?.used) && sample.used >= 0 && stamp <= now;
  const today = valid && stamp.toISOString().slice(0, 10) === now.toISOString().slice(0, 10);
  const left = today ? Math.max(0, 100000 - sample.used) : null;
  return `<section><h2>Остаток квоты Workers</h2>
    ${today ? `<strong>${format.format(left)}</strong> запросов
    <progress aria-label="Остаток квоты" value="${left}" max="100000"></progress>
    <div>Использовано ${format.format(sample.used)} из 100 000</div>`
    : '<p class="warn">За текущие сутки замера пока нет.</p>'}
    <p>Все Workers аккаунта · Сброс в 05:00</p>
    <small>Последний замер · ${valid ? date.format(stamp) : "нет данных"}</small>
    ${today && now - stamp > 1200000 ? '<p class="warn">Данные устарели. Проверьте сбор статистики на AR.</p>' : ""}
  </section>`;
}
