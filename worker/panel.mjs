import { hash, valid } from "./auth.mjs";
import { hub } from "./http.mjs";
import { quota, localTime } from "./usage.mjs";

const ttl = 1800;
const cookie = "__Host-hub";
const headers = {
  "Cache-Control": "private, no-store",
  "Content-Type": "text/html; charset=utf-8",
  "Referrer-Policy": "same-origin",
  "X-Content-Type-Options": "nosniff",
  "X-Robots-Tag": "noindex, nofollow",
  "Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'; form-action 'self'; base-uri 'none'",
};
const escape = value => String(value).replace(/[&<>"']/g, c => "&#" + c.charCodeAt(0) + ";");

function redirect(token = "") {
  return new Response(null, { status: 303, headers: {
    ...headers, Location: "/",
    "Set-Cookie": `${cookie}=${token}; Max-Age=${token ? ttl : 0}; Path=/; Secure; HttpOnly; SameSite=Strict`,
  } });
}

function page(content, status = 200) {
  return new Response(`<!doctype html><html lang="ru"><meta charset="utf-8">
  <meta name="viewport" content="width=device-width,initial-scale=1">
  <title>Terminal Hub</title><style>
  *{box-sizing:border-box}body{margin:0;background:#0c1416;color:#edf6f5;font:16px/1.5 system-ui,sans-serif}
  main{width:min(94%,940px);margin:6vh auto;padding:10px}header,.row,footer{display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap}
  header{padding-bottom:20px;border-bottom:1px solid #324243}header b{font-size:21px}b i{color:#74e4be;font-style:normal}
  h1{font-size:clamp(28px,5vw,42px);letter-spacing:-.04em;margin:28px 0 18px}h2{font-size:17px;margin:0 0 16px}
  .grid{display:grid;grid-template-columns:1fr 1.15fr;gap:16px}section{background:#152326;border:1px solid #2c4043;border-radius:20px;padding:clamp(18px,3vw,30px)}
  .gate{max-width:430px;margin:10vh auto}.gate h1{margin-top:0;font-size:30px}
  input,button,a{font:inherit;border:1px solid #486264;border-radius:10px;padding:10px 16px;background:transparent;color:inherit}
  button,a{cursor:pointer;text-decoration:none}button:hover,a:hover{border-color:#85f0ca}
  input,.gate button{width:100%;margin:10px 0}.gate button,a{background:#8cebc9;color:#102624;font-weight:650}
  strong{display:block;color:#9cf4d5;font-size:clamp(42px,6vw,68px);letter-spacing:-.05em;line-height:1.15;font-variant-numeric:tabular-nums}
  progress{width:100%;accent-color:#83ebc7;display:block;margin:20px 0 9px;height:12px}
  small,p,footer{color:#afc4c6;font-size:14px}.warn{color:#ffcb83}article{padding:16px 0;border-top:1px solid #324548}
  article b{font-size:20px}article small{display:block;margin-top:6px}.on{color:#86eec5}.off{color:#c3ced0}
  footer{margin:20px 0}form{margin:0}@media(max-width:740px){.grid{grid-template-columns:1fr}}
  </style><main>${content}</main></html>`, {status, headers});
}

const brand = "<b><i>&gt;_</i> Terminal Hub</b>";
function login(error = false) {
  return page(`<header>${brand}</header><section class="gate"><h1>Вход владельца</h1>
    <form method="post" action="/login">
    <label>Ключ владельца<input type="password" name="key" autocomplete="off" required maxlength="64"></label>
    ${error ? '<p class="warn" role="alert">Ключ не подошёл.</p>' : ""}
    <button>Войти</button></form><small>Сеанс действует 30 минут.</small></section>`, error ? 401 : 200);
}

function speed(rows) {
  if (rows.some(row => row.count == null)) return "<p>Замеры скорости станут доступны после обновления очереди.</p>";
  const ms = value => Number.isFinite(value) ? value.toLocaleString("ru-RU") + " мс" : "нет данных";
  const metric = (name, value) => `<div class="row"><small>${name}</small><b>${value}</b></div>`;
  return `<h2 style="margin-top:24px">Скорость за последний час</h2><div class="grid">${rows.map(r => {
    const last = r.last;
    const transfer = last && last.execution != null ? last.total - last.queued - last.execution : null;
    return `<section><h2 class="row">${escape(r.device.toUpperCase())}<i class="on">${!r.online ? "Нет связи" : r.ws ? "WebSocket" : "HTTPS"}</i></h2>
      ${metric("Опрос туда и обратно", ms(r.online ? r.rtt : null))}
      ${metric("Подключений WebSocket за сутки", r.opens)}
      <p>Завершено команд · ${r.count}</p>
      ${last ? `${metric("Среднее", ms(r.average))}${metric("95-й процентиль", ms(r.p95))}
      <article><small>Последняя команда · ${localTime(new Date(last.finished).toISOString())}</small>
      <strong style="font-size:34px">${ms(last.total)}</strong>
      ${metric("В очереди", ms(last.queued))}
      ${metric("На устройстве", ms(last.execution))}
      ${metric("Передача и обработка", ms(transfer >= 0 ? transfer : null))}</article>` : "<small>Замеры появятся после первой команды.</small>"}
    </section>`;
  }).join("")}</div><p>Время от постановки в очередь до получения результата сервером. Включает ожидание подтверждения на ноутбуке. Время ответа ChatGPT сюда не входит.</p>`;
}

function devices(rows) {
  const count = rows.filter(r => r.online).length;
  return `<section><h2>В сети · ${count} из ${rows.length}</h2>${rows.map(r => {
    const state = !r.online ? "Нет связи" : r.paused ? "На паузе" : r.busy ? "В работе" : "В сети";
    return `<article><div class="row"><b>${escape(r.device.toUpperCase())}</b>
      <span class="${r.online ? "on" : "off"}">● ${state}</span></div>
      <small>Последняя связь · ${localTime(r.last_seen)}</small>
      ${r.build ? `<small>Версия ${escape(r.build)}</small>` : ""}</article>`;
  }).join("")}</section>`;
}

export async function panel(req, env) {
  const { pathname, origin } = new URL(req.url);
  const action = pathname === "/login" || pathname === "/logout";
  if (action ? req.method !== "POST" : !["GET","HEAD"].includes(req.method))
    return new Response(null, {status:405, headers});
  if (action && req.headers.get("Origin") !== origin)
    return new Response(null, {status:403, headers});
  if (req.method === "HEAD") return new Response(null, {headers});
  const store = env.HUB.get(env.HUB.idFromName("terminal-hub-panel-v1"));
  const digest = token => hash("panel:" + env.OWNER_HASH + ":" + token);
  if (pathname === "/login") {
    if (!req.headers.get("content-type")?.startsWith("application/x-www-form-urlencoded") ||
        Number(req.headers.get("content-length")) > 256) return login(true);
    const key = new URLSearchParams(await req.text()).get("key");
    if (!await valid(key, env.OWNER_HASH)) return login(true);
    const token = crypto.randomUUID();
    await store.openPanel(await digest(token), Date.now() + ttl * 1000);
    return redirect(token);
  }
  const token = req.headers.get("Cookie")?.match(/(?:^|;\s*)__Host-hub=([a-f0-9-]{36})(?:;|$)/)?.[1];
  if (pathname === "/logout") {
    if (token) await store.closePanel(await digest(token));
    return redirect();
  }
  if (!token || !await store.hasPanel(await digest(token))) return login();
  const [usage, rows] = await Promise.all([quota(env), hub(env).list(true)]);
  return page(`<header>${brand}<form action="/logout" method="post"><button>Выйти</button></form></header>
    <h1>Обзор</h1><div class="grid">${usage}${devices(rows)}</div>${speed(rows)}
    <footer><span>Екатеринбург · ${localTime(new Date().toISOString())}<br>Замер квоты каждые 10 минут, пока AR в сети</span>
    <a href="/">Обновить</a></footer>`);
}
