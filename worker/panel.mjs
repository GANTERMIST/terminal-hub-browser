import { timeline, trends, parts } from "./charts.mjs";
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
    const response = await fetch("/dashboard?fragment=1",{cache:"no-store",signal:task.signal,redirect:"error"});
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
view.addEventListener("pointerover",e=>{
  const bar=e.target.closest(".bars span");
  if (bar) bar.closest("figure").querySelector(".hint").textContent=bar.title;
});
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
  progress{width:100%;accent-color:#83ebc7;display:block;margin:20px 0 9px;height:12px}
  small,p,footer{color:#afc4c6;font-size:14px}.warn{color:#ffcb83}article{padding:16px 0;border-top:1px solid #324548}
  article b{font-size:20px}article small{display:block;margin-top:6px}.on{color:#86eec5}.off{color:#c3ced0}
  footer{margin:20px 0}form{margin:0}@media(max-width:740px){.grid{grid-template-columns:1fr}}
  section{min-width:0}.grid{grid-template-columns:repeat(2,minmax(0,1fr));align-items:start}
  figure{margin:18px 0 0;--tone:#82e6be}.blue{--tone:#78bffa}.purple{--tone:#c1a8ff}.gold{--tone:#ffca81}
  .hint,.axis small{font-size:12px;font-variant-numeric:tabular-nums}.hint{color:var(--tone)}
  .bars{display:flex;height:70px;margin:6px 0 2px;background:repeating-linear-gradient(to top,#314549 0 1px,transparent 1px 50%);align-items:stretch}
  .bars span{flex:1;display:flex;align-items:end;justify-content:center;min-width:0;cursor:crosshair}
  .bars span:hover{background:#ffffff24}.bars i{background:var(--tone);width:84%;border-radius:3px 3px 0 0;pointer-events:none;min-height:1px}
  .bars .gap i{background:#496064;min-height:4px}.presence .bars{height:14px;background:none}.presence .bars i{border-radius:2px}
  .parts{display:flex;height:10px;border-radius:6px;overflow:hidden;margin:12px 0}
  .parts i:first-child,.parts~.row:nth-of-type(2) small:before{background:#ffca81}
  .parts i:nth-child(2),.parts~.row:nth-of-type(3) small:before{background:#82e6be}
  .parts i:last-child,.parts~.row:nth-of-type(4) small:before{background:#78bffa}
  .parts~.row small:before{content:"";display:inline-block;width:9px;height:9px;border-radius:50%;margin-right:7px}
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
      ${trends(r,r.sampledAt)}
      ${last ? `${metric("Среднее", ms(r.average))}${metric("95-й процентиль", ms(r.p95))}
      <article><small>Последняя команда · ${localTime(new Date(last.finished).toISOString())}</small>
      <strong style="font-size:34px">${ms(last.total)}</strong>${parts(last)}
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
      ${r.build ? `<small>Версия ${escape(r.build)}</small>` : ""}${timeline(r,r.sampledAt)}</article>`;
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
  const [usage, rows] = await Promise.all([quota(env), hub(env).list(true)]);
  const body = `<div class="grid">${usage}${devices(rows)}</div>${speed(rows)}
    <footer><span>Обновлено · ${localTime(new Date().toISOString())} · Екатеринбург<br>Квота измеряется каждые 10 минут, пока AR в сети.</span>
    <a href="/">Обновить</a></footer>`;
  if (fragment) return new Response(body,{headers:{...headers,"X-Hub-View":"1"}});
  return page(`<header>${brand}<form action="/logout" method="post"><button>Выйти</button></form></header>
    <div class="row"><h1>Обзор</h1><small id="status" role="status">Автообновление каждые 15 с</small></div>
    <p>Серые отметки означают, что замера нет. Наведите курсор или коснитесь столбца, чтобы увидеть значение.</p>
    <div id="view">${body}</div>`,200,true);
}
