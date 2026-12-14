import { plot, combined, periods } from "./charts.mjs";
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

const refresh = `
const period=new URL(location.href).searchParams.get("period")||"hour";
const view = document.querySelector("#view");
const statusLine = document.querySelector("#status");
let timer, controller;
async function update() {
  clearTimeout(timer);
  if (document.hidden || controller) return;
  const task = new AbortController();
  controller = task;
  const limit = setTimeout(() => task.abort(),10000);
  try {
    const response = await fetch("/dashboard?fragment=1&period="+encodeURIComponent(period),{cache:"no-store",signal:task.signal,redirect:"error"});
    if (response.status === 401) {
      view.replaceChildren();
      location.replace("/");
      return;
    }
    if (!response.ok || response.headers.get("X-Hub-View") !== "1") throw Error();
    const html = await response.text();
    if (task.signal.aborted) return;
    view.innerHTML = html;
    view.hidden = false;
    draw();
    statusLine.textContent = "Автообновление каждые 15 с";
  } catch {
    statusLine.textContent = "Нет связи. Показан последний доступный замер.";
  } finally {
    clearTimeout(limit);
    controller = null;
    if (!document.hidden) timer = setTimeout(update,15000);
  }
}
function hide() {
  clearTimeout(timer);
  controller?.abort();
  view.hidden = true;
}
document.addEventListener("visibilitychange",()=>document.hidden ? hide() : update());
window.addEventListener("pagehide",hide);
window.addEventListener("pageshow",e=>{if(e.persisted) update()});
${plot}
timer = setTimeout(update,15000);
`;

function page(content, status = 200, live = false) {
  const nonce = crypto.randomUUID().replaceAll("-","");
  const responseHeaders = {...headers};
  if (live) responseHeaders["Content-Security-Policy"] += "; script-src 'nonce-" + nonce + "'; connect-src 'self'";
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
  small,p,footer{color:#afc4c6;font-size:14px}.warn{color:#ffcb83}article{padding:16px 0;border-top:1px solid #324548}
  article b{font-size:20px}article small{display:block;margin-top:6px}.on{color:#86eec5}.off{color:#c3ced0}
  footer{margin:20px 0}form{margin:0}@media(max-width:740px){.grid{grid-template-columns:1fr}}
  section{min-width:0}.grid{grid-template-columns:repeat(2,minmax(0,1fr));align-items:start}
  #chart{margin:12px 0 20px}#chart h2{margin:0}
  canvas{display:block;width:100%;height:clamp(220px,34vh,340px);margin:18px 0;cursor:crosshair;touch-action:pan-y}
  #chart nav{display:flex;flex-wrap:wrap;gap:4px;margin-top:18px;background:#0c1719;padding:4px;border-radius:12px;width:fit-content;max-width:100%}
  #chart nav a{color:#b5cbcd;background:none;border:0;padding:8px clamp(5px,1.5vw,18px);font-size:14px;text-align:center}
  #chart nav a:hover{background:#264244}#chart nav [aria-current=page]{color:#122629;background:#97edcf}
  @media(max-width:430px){#chart nav{width:100%;display:grid;grid-template-columns:1fr 1fr}}
  #devices{display:flex;gap:6px}#devices [aria-pressed=true]{background:#97edcf;color:#102624}
  #legend{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(175px,100%),1fr));gap:7px;margin:14px 0}
  #legend button{font-size:13px;text-align:left;padding:9px 12px;border-left:4px solid var(--tone);font-variant-numeric:tabular-nums}
  #legend button b{display:block;font-size:16px;color:var(--tone)}#legend [aria-pressed=false]{opacity:.55;text-decoration:line-through}
  @media(max-width:480px){#legend{grid-template-columns:1fr 1fr}#legend button{padding:8px;font-size:12px}#legend button b{font-size:14px}}
  @media(max-width:740px){.grid{grid-template-columns:1fr}main{margin:2vh auto}.row{gap:5px}}
  </style><main>${content}</main>${live ? `<script nonce="${nonce}">${refresh}</script>` : ""}</html>`, {status, headers:responseHeaders});
}

const brand = "<b><i>&gt;_</i> Terminal Hub</b>";
function login(error = false) {
  return page(`<header>${brand}</header><section class="gate"><h1>Вход владельца</h1>
    <form method="post" action="/login">
    <label>Ключ владельца<input type="password" name="key" autocomplete="off" required maxlength="64"></label>
    ${error ? '<p class="warn" role="alert">Ключ не подошёл.</p>' : ""}
    <button>Войти</button></form><small>Сеанс действует 30 минут.</small></section>`, error ? 401 : 200);
}

function speed(rows,period) {
  if (rows.some(row => row.count == null)) return "<p>Замеры скорости станут доступны после обновления очереди.</p>";
  const ms = value => Number.isFinite(value) ? value.toLocaleString("ru-RU") + " мс" : "нет данных";
  const metric = (name, value) => `<div class="row"><small>${name}</small><b>${value}</b></div>`;
  return `<h2 style="margin-top:24px">Скорость · ${periods[period][1].toLowerCase()}</h2><div class="grid">${rows.map(r => {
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
      ${r.online ? `<small>Активные задания · ${r.pending_jobs?.length ?? 0} из ${r.capacity ?? 1}</small>` : ""}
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
  const fragment = pathname === "/dashboard" && new URL(req.url).searchParams.get("fragment") === "1";
  if (!token || !await store.hasPanel(await digest(token)))
    return fragment ? new Response(null,{status:401,headers}) : login();
  const requested = new URL(req.url).searchParams.get("period");
  const period = Object.hasOwn(periods,requested) ? requested : "hour";
  const history = [];
  const [usage, rows] = await Promise.all([quota(env,new Date(),history), hub(env).list(true,period)]);
  const body = `${combined(rows,history,escape,period)}<div class="grid">${usage}${devices(rows)}</div>${speed(rows,period)}
    <footer><span>Обновлено · ${localTime(new Date().toISOString())} · Екатеринбург<br>Квота измеряется каждые 10 минут, пока AR в сети.</span>
    <a href="?period=${period}">Обновить</a></footer>`;
  if (fragment) return new Response(body,{headers:{...headers,"X-Hub-View":"1"}});
  return page(`<header>${brand}<form action="/logout" method="post"><button>Выйти</button></form></header>
    <div class="row"><h1>Обзор</h1><small id="status" role="status">Автообновление каждые 15 с</small></div>
    <div id="view">${body}</div>`,200,true);
}
