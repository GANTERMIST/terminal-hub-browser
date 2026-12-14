import { plot, combined } from "./charts.mjs";
import { range } from "./range.mjs";
import { hash, valid } from "./auth.mjs";
import { hub } from "./http.mjs";
import { localTime, quota } from "./usage.mjs";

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
let query=location.search.slice(1)||"period=hour",queryChanged=false;
const view = document.querySelector("#view");
const statusLine = document.querySelector("#status");
let timer, controller, refreshQueued = false;
let revision = 0, submitted = 0, denied = false;
view.addEventListener("input",()=>{revision++});
function setQuery(next,options={}){
  if (denied) return;
  submitted = revision;
  query=next;queryChanged=true;cursor=null;visibleRange=options.range??null;
  history.replaceState(null,"","?"+query);
  clearTimeout(timer);
  controller?.abort();
  timer=setTimeout(()=>{timer=null;update()},options.delay??250);
}
async function update(force = false) {
  clearTimeout(timer);
  timer = null;
  if (document.hidden || denied) return;
  if (controller) {
    if (force || controller.signal.aborted) {
      refreshQueued = true;
      controller.abort();
    }
    return;
  }
  const applying = queryChanged && submitted === revision;
  const editing = () => !view.hidden && (drag || (!applying && view.querySelector(".range-settings[open]")));
  if(editing()){timer=setTimeout(update,15000);return;}
  const requestedRevision = revision;
  const requested=query;queryChanged=false;
  const task = new AbortController();
  controller = task;
  let timedOut = false;
  const limit = setTimeout(() => {timedOut=true;task.abort()},10000);
  try {
    const response = await fetch("/dashboard?fragment=1&"+requested,{cache:"no-store",signal:task.signal,redirect:"error"});
    if (task.signal.aborted || requested!==query) return;
    if (response.status === 401 || response.status === 403) {
      denied = true;
      view.hidden = true;
      view.replaceChildren();
      location.replace("/");
      return;
    }
    if (!response.ok || response.headers.get("X-Hub-View") !== "1") throw Error();
    const html = await response.text();
    if (task.signal.aborted || requested!==query || editing() || revision!==requestedRevision) return;
    const scrollTop = window.scrollY;
    const restoreRefreshFocus = document.activeElement?.id === "refresh";
    view.innerHTML = html;
    view.hidden = false;
    draw();
    window.scrollTo(0, scrollTop);
    if (restoreRefreshFocus) view.querySelector("#refresh")?.focus({preventScroll:true});
    statusLine.textContent = "Автообновление каждые 15 с";
  } catch {
    if (!task.signal.aborted || timedOut) statusLine.textContent = view.hidden ? "Нет связи. Повторная проверка доступа…" : "Нет связи. Показан последний доступный замер.";
  } finally {
    clearTimeout(limit);
    controller = null;
    const forceRefresh = refreshQueued;
    refreshQueued = false;
    if (!denied && !document.hidden && timer===null) timer = setTimeout(() => update(forceRefresh),forceRefresh||queryChanged?0:15000);
  }
}
function hide() {
  clearTimeout(timer);
  timer = null;
  controller?.abort();
  view.hidden = true;
}
view.addEventListener("click", event => {
  const button = event.target.closest("#refresh");
  if (!button) return;
  event.preventDefault();
  update(true);
});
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
  section{background:#152326;border:1px solid #2c4043;border-radius:20px;padding:clamp(18px,3vw,30px)}
  .gate{max-width:430px;margin:10vh auto}.gate h1{margin-top:0;font-size:30px}
  input,button,a{font:inherit;border:1px solid #486264;border-radius:10px;padding:10px 16px;background:transparent;color:inherit}
  button,a{cursor:pointer;text-decoration:none}button:hover,a:hover{border-color:#85f0ca}
  input,.gate button{width:100%;margin:10px 0}.gate button,a{background:#8cebc9;color:#102624;font-weight:650}
  strong{display:block;color:#9cf4d5;font-size:clamp(42px,6vw,68px);letter-spacing:-.05em;line-height:1.15;font-variant-numeric:tabular-nums}
  small,p,footer{color:#afc4c6;font-size:14px}.warn{color:#ffcb83}article{padding:16px 0;border-top:1px solid #324548}
  article b{font-size:20px}article small{display:block;margin-top:6px}.on{color:#86eec5}.off{color:#c3ced0}
  footer{margin:20px 0}form{margin:0}
  section{min-width:0}
  #chart{margin:12px 0 20px}#chart h2{margin:0}
  canvas{display:block;width:100%;height:clamp(220px,34vh,340px);margin:18px 0;cursor:crosshair;touch-action:pan-y}
  #chart nav{display:flex;flex-wrap:wrap;gap:4px;margin-top:18px;background:#0c1719;padding:4px;border-radius:12px;width:fit-content;max-width:100%}
  #chart nav a{color:#b5cbcd;background:none;border:0;padding:8px clamp(5px,1.5vw,18px);font-size:14px;text-align:center}
  #chart nav a:hover{background:#264244}#chart nav [aria-current=page]{color:#122629;background:#97edcf}
  @media(max-width:430px){#chart nav{width:100%;display:grid;grid-template-columns:1fr 1fr}}
  .range-settings{margin-top:8px}
  .range-settings>summary{width:fit-content;cursor:pointer;color:#afc4c6;font-size:13px;padding:5px 0}
  .range-tools{display:flex;align-items:end;gap:12px;flex-wrap:wrap;margin-top:10px}
  .range-tools form{display:flex;align-items:end;gap:7px;flex-wrap:wrap}
  .range-tools label{display:flex;flex-direction:column;gap:4px;font-size:12px;color:#afc4c6}
  .range-tools input{width:190px;max-width:100%;margin:0;padding:7px 9px;color-scheme:dark;font-size:13px}
  .range-tools button{padding:7px 10px;font-size:13px}
  .chart-hint{display:block;margin-top:6px;font-size:12px}
  #devices{display:flex;gap:6px}#devices [aria-pressed=true]{background:#97edcf;color:#102624}
  .quota{margin-top:16px}.quota h2{margin:0}
  .quota-main{display:flex;align-items:baseline;gap:10px;flex-wrap:wrap;margin:12px 0 8px}
  .quota-main strong{font-size:clamp(30px,4vw,42px)}
  .quota-main span{color:#afc4c6;font-size:13px}
  .quota-track{height:8px;overflow:hidden;background:#293b3e;border-radius:20px;margin:12px 0}
  .quota-track span{display:block;height:100%;background:#8cebc9;border-radius:inherit}
  .quota .row{margin-top:8px}
  .overview{margin-top:16px}.overview h2{margin:0}
  .device-grid{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:12px;margin-top:12px}
  .device-card{margin:0;padding:16px;background:#101d20;border:1px solid #2c4043;border-radius:14px}
  .device-card .row b{font-size:18px}.device-card .row span{font-size:13px}
  .device-stats{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:12px;margin:16px 0 10px}
  .device-stats small{display:block;font-size:12px;line-height:1.3}
  .device-stats b{display:block;font-size:17px;margin-top:4px;white-space:nowrap}
  .device-card>small{display:block;margin-top:8px}
  @media(max-width:600px){.device-grid{grid-template-columns:1fr}.device-stats{gap:8px}.device-stats b{font-size:15px}}
  #legend{display:flex;flex-wrap:wrap;gap:5px 8px;margin:12px 0}
  #legend button{font-size:12px;text-align:left;padding:4px 7px;border:0;border-left:2px solid var(--tone);border-radius:0;font-variant-numeric:tabular-nums;color:#c4d4d4}
  #legend button b{display:inline;margin-left:5px;font-size:12px;color:var(--tone)}#legend [aria-pressed=false]{opacity:.45;text-decoration:line-through}
  @media(max-width:740px){main{margin:2vh auto}.row{gap:5px}}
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

function overview(rows) {
  const online = rows.filter(r => r.online).length;
  const ms = value => Number.isFinite(value) ? Math.round(value).toLocaleString("ru-RU") + " мс" : "—";
  const count = value => Number(value ?? 0).toLocaleString("ru-RU");
  return `<section class="overview">
    <div class="row"><h2>Устройства</h2><small>${online} из ${rows.length} на связи</small></div>
    <div class="device-grid">${rows.map(r => {
      const state = !r.online ? "Нет связи" : r.paused ? "Пауза" : r.busy ? "В работе" : "На связи";
      return `<article class="device-card">
        <div class="row"><b>${escape(r.device.toUpperCase())}</b><span class="${r.online ? "on" : "off"}">● ${state}</span></div>
        <div class="device-stats">
          <div><small>Команд</small><b>${r.count == null ? "—" : count(r.count)}</b></div>
          <div><small>Среднее время</small><b>${ms(r.average)}</b></div>
          <div><small>Отклик</small><b>${ms(r.online ? r.rtt : null)}</b></div>
        </div>
        ${r.online ? `<small>Активных заданий · ${r.pending_jobs?.length ?? 0}/${r.capacity ?? 1}</small>` : `<small>Последняя связь · ${localTime(r.last_seen)}</small>`}
      </article>`;
    }).join("")}</div>
  </section>`;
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
  const chosen=range(new URL(req.url).searchParams);
  const period=chosen.fixed?{from:chosen.from,to:chosen.to}:chosen.period;
  const [rows, quotaInfo] = await Promise.all([
    hub(env).list(true,period,false),
    quota(env),
  ]);
  const body = `${combined(rows,[],escape,chosen)}${quotaInfo}${overview(rows)}
    <footer><span>Обновлено · ${localTime(new Date().toISOString())}</span>
    <button type="button" id="refresh">Обновить</button></footer>`;
  if (fragment) return new Response(body,{headers:{...headers,"X-Hub-View":"1"}});
  return page(`<header>${brand}<form action="/logout" method="post"><button>Выйти</button></form></header>
    <div class="row"><h1>Обзор</h1><small id="status" role="status">Автообновление каждые 15 с</small></div>
    <div id="view">${body}</div>`,200,true);
}
