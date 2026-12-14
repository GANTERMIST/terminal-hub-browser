const time = new Intl.DateTimeFormat("ru-RU", {timeZone:"Asia/Yekaterinburg",hour:"2-digit",minute:"2-digit"});
const number = new Intl.NumberFormat("ru-RU");

export function bars(name, values, start, step, unit="", color="mint", fixed=null) {
  if (!values?.length) return "";
  const points = values.map(v => Number.isSafeInteger(v) && v >= 0 ? v : null);
  const max = fixed ?? Math.max(1,...points);
  const label = i => time.format(start + i * step);
  const columns = points.map((v,i) => {
    const hint = label(i) + " · " + (v === null ? "нет замера" : color === "presence" ? "на связи" : number.format(v) + unit);
    const height = v === null ? 0 : Math.min(100, 100*v/max);
    return `<span title="${hint}" class="${v === null ? "gap" : ""}"><i style="height:${height.toFixed(2)}%"></i></span>`;
  }).join("");
  return `<figure class="${color}"><figcaption class="row"><small>${name}</small><small class="hint">${color === "presence" ? "За час" : points.some(v=>v!==null) ? "Шкала до " + number.format(max) + unit : "Нет замеров"}</small></figcaption>
    <div class="bars" role="img" aria-label="${name}, с ${label(0)} до ${label(points.length-1)}">${columns}</div>
    <div class="row axis"><small>${label(0)}</small><small>${label(points.length-1)}</small></div></figure>`;
}

export function timeline(row, now) {
  if (!row.network) return "";
  return bars("Связь по минутам", row.network.map(v=>v ? 1 : null),
    Math.floor(now/60000)*60000-59*60000,60000,"","presence",1);
}

export function trends(r, now) {
  if (!r.commands) return "";
  const series = (label,key,unit,color) => bars(label,r.commands.map(v=>v[key]),now-3600000,120000,unit,color);
  return bars("Задержка опроса",r.network.map(v=>v?.rtt),Math.floor(now/60000)*60000-59*60000,60000," мс","blue")
    + series("Команд за 2 минуты","count","","mint")
    + series("Среднее за 2 минуты","avg"," мс","blue")
    + series("95-й процентиль","p95"," мс","purple")
    + bars("Открытия WebSocket за час",r.links,now-86400000,3600000,"","gold");
}

export function parts(last) {
  if (!last?.total || last.execution == null || last.execution + last.queued > last.total) return "";
  const values = [last.queued,last.execution,last.total-last.queued-last.execution];
  return `<div class="parts" role="img" aria-label="Очередь, устройство, передача">${values.map(v=>`<i style="width:${100*v/last.total}%"></i>`).join("")}</div>`;
}
