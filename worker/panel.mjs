// Демо: Панель показывает, какие ноутбуки на связи и что происходило с задачами.
// Демо: Она только показывает данные: реальные команды агент выполняет отдельно.
import { scenery } from "./landscape.mjs";
import { base, entrance, consoleStyle } from "./panel-style.mjs";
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
// Демо: На вход получает «value». Ответ передаётся туда, откуда вызвали функцию.
const escape = value => String(value).replace(/[&<>"']/g, c => "&#" + c.charCodeAt(0) + ";");

// Демо: Записывает cookie панели. При пустом идентификаторе просит браузер удалить cookie.
function redirect(token = "") {
  return new Response(null, { status: 303, headers: {
    ...headers, Location: "/",
    "Set-Cookie": `${cookie}=${token}; Max-Age=${token ? ttl : 0}; Path=/; Secure; HttpOnly; SameSite=Strict`,
  } });
}

// Демо: Браузер обновляет данные страницы сам. Когда приходит новое число, он меняет график без перезагрузки всей страницы.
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
  if(editing()){
    if (force) statusLine.textContent = "Сначала примените или закройте выбор периода";
    timer=setTimeout(update,15000);return;
  }
  const requestedRevision = revision;
  const requested=query;queryChanged=false;
  const task = new AbortController();
  controller = task;
  if (force || applying) statusLine.textContent = "Обновляем данные…";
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
    const focused = document.activeElement;
    const selectors = ["[data-index]", "[data-metric]", "[data-zoom]", "nav a", "summary", "canvas"];
    const selector = selectors.find(s => focused?.matches(s));
    const focusIndex = selector ? Array.from(view.querySelectorAll(selector)).indexOf(focused) : -1;
    view.innerHTML = html;
    view.hidden = false;
    draw();
    window.scrollTo(0, scrollTop);
    if (focusIndex >= 0) view.querySelectorAll(selector)[focusIndex]?.focus({preventScroll:true});
    else if (focused?.matches(".range-tools button,.range-tools input,[data-live]")) view.querySelector("summary")?.focus({preventScroll:true});
    statusLine.className = "";
    statusLine.textContent = "Автообновление каждые 15 с";
  } catch {
    if (!task.signal.aborted || timedOut) {
      statusLine.className = "warn";
      statusLine.textContent = view.hidden ? "Нет связи. Проверяем доступ…" : "Нет связи. Показан последний замер.";
    }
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
document.querySelector("#refresh").onclick = () => update(true);
document.addEventListener("visibilitychange",()=>document.hidden ? hide() : update());
window.addEventListener("pagehide",hide);
window.addEventListener("pageshow",e=>{if(e.persisted) update()});
${plot}
timer = setTimeout(update,15000);
`;

// Демо: На вход получает «content», «status», «live». Для работы обращается к «replaceAll», «crypto.randomUUID», «Response». Ответ передаётся туда, откуда вызвали функцию.
function page(content, status = 200, live = false) {
  const nonce = crypto.randomUUID().replaceAll("-","");
  const responseHeaders = {...headers};
  if (live) responseHeaders["Content-Security-Policy"] += "; script-src 'nonce-" + nonce + "'; connect-src 'self'";
  return new Response(`<!doctype html><html lang="ru"><meta charset="utf-8">
  <meta name="viewport" content="width=device-width,initial-scale=1">
  <meta name="theme-color" content="#101117">
  <title>${live ? "Обзор" : "Вход"} — Terminal Hub</title>
  <style>${base}${live ? consoleStyle : entrance}</style>
  <body>${content}${live ? `<script nonce="${nonce}">${refresh}</script>` : ""}</body></html>`, {status, headers:responseHeaders});
}

const brand = `<span class="brand" translate="no"><svg class="mark" aria-hidden="true" viewBox="0 0 40 40">
  <rect width="40" height="40" rx="11" fill="currentColor"/>
  <path d="M10.5 13L18 20l-7.5 7M21 27h9" fill="none" stroke="#241b21" stroke-width="3.4" stroke-linejoin="round" stroke-linecap="round"/>
</svg>Terminal Hub</span>`;
// Демо: На вход получает «path». Ответ передаётся туда, откуда вызвали функцию.
const icon = path => `<svg class="icon" aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" stroke-width="1.8"><path d="${path}"/></svg>`;
// Демо: На вход получает «error». Для работы обращается к «page», «icon». Ответ передаётся туда, откуда вызвали функцию.
function login(error = false) {
  return page(`<main><div class="scene">${scenery}${brand}</div>
    <section class="gate"><h1>Вход в панель</h1>
    <p>Мониторинг устройств и статистика выполнения команд.</p>
    <form method="post" action="/login">
      <label for="key">Ключ владельца</label>
      <div class="field">${icon("M14 13a6 6 0 1 0-3-3L2 19v3h5v-3h3v-2zM17 7h.01")}
        <input id="key" type="password" name="key" autocomplete="off" spellcheck="false" autocapitalize="none" placeholder="Введите ключ…" required maxlength="64"${error ? ' aria-invalid="true" aria-describedby="error"' : ''}>
      </div>
      ${error ? '<span id="error" class="warn" role="alert">Ключ не подошёл. Проверьте его и попробуйте ещё раз.</span>' : ""}
      <button type="submit">Войти</button>
    </form>
    <small>${icon("M12 2l8 3v6c0 5-4 9-8 11-4-2-8-6-8-11V5zM8.5 12l2.5 2.5 5-5")}Сеанс действует 30 минут</small></section></main>`, error ? 401 : 200);
}

// Демо: На вход получает «rows». Ответ передаётся туда, откуда вызвали функцию.
function overview(rows) {
  const online = rows.filter(r => r.online).length;
  // Демо: На вход получает «value». Для работы обращается к «Number.isFinite», «toLocaleString», «Math.round». Ответ передаётся туда, откуда вызвали функцию.
  const ms = value => Number.isFinite(value) ? Math.round(value).toLocaleString("ru-RU") + " мс" : "—";
  // Демо: На вход получает «value». Для работы обращается к «toLocaleString». Ответ передаётся туда, откуда вызвали функцию.
  const count = value => Number(value ?? 0).toLocaleString("ru-RU");
  return `<section class="overview">
    <div class="row"><h2>Устройства</h2><small>${online} из ${rows.length} на связи</small></div>
    ${rows.length ? "" : "<p>Нет зарегистрированных устройств.</p>"}<div class="device-grid">${rows.map(r => {
      const state = !r.online ? "Нет связи" : r.paused ? "Пауза" : r.busy ? "В работе" : "На связи";
      return `<article class="device-card">
        <div class="row"><b translate="no">${icon("M3 4h18v13H3zM12 17v4m-5 0h10")}${escape(r.device.toUpperCase())}</b><span class="state ${!r.online ? "off" : r.paused ? "warn" : "on"}">${state}</span></div>
        <div class="device-stats">
          <div><small>Команд</small><b>${r.count == null ? "—" : count(r.count)}</b></div>
          <div><small>В среднем</small><b>${ms(r.average)}</b></div>
          <div><small>P95</small><b>${ms(r.p95)}</b></div>
          <div><small>Отклик</small><b>${ms(r.online ? r.rtt : null)}</b></div>
        </div>
        <small>Ошибки ${count(r.errors)} · Повторные доставки ${count(r.retries)}</small>
        ${r.tools?.length ? `<details class="tool-metrics"><summary>Статистика по инструментам</summary><div>${r.tools.map(tool => `<div class="tool-row"><code>${escape(tool.tool)}</code><span>${count(tool.count)} · ср. ${ms(tool.average)} · P95 ${ms(tool.p95)} · ошибок ${count(tool.errors)} · повторов ${count(tool.retries)}</span></div>`).join("")}</div></details>` : ""}
        ${r.online ? `<small>Активных заданий ${r.pending_jobs?.length ?? 0}/${r.capacity ?? 1}</small>` : `<small>${r.last_seen ? "Последняя связь " + localTime(r.last_seen) : "Нет данных о последней связи"}</small>`}
      </article>`;
    }).join("")}</div>
  </section>`;
}

// Демо: На вход получает «req», «env». Для работы обращается к «URL», «Response», «env.HUB.idFromName». Ответ передаётся туда, откуда вызвали функцию.
export async function panel(req, env) {
  const { pathname, origin } = new URL(req.url);
  const action = pathname === "/login" || pathname === "/logout";
  if (action ? req.method !== "POST" : !["GET","HEAD"].includes(req.method))
    return new Response(null, {status:405, headers});
  if (action && req.headers.get("Origin") !== origin)
    return new Response(null, {status:403, headers});
  if (req.method === "HEAD") return new Response(null, {headers});
  const store = env.HUB.get(env.HUB.idFromName("terminal-hub-panel-v1"));
  // Демо: Используем отпечаток идентификатора сессии для поиска на сервере.
  const digest = token => hash("panel:" + env.OWNER_HASH + ":" + token);
  if (pathname === "/login") {
    if (!req.headers.get("content-type")?.startsWith("application/x-www-form-urlencoded") ||
        Number(req.headers.get("content-length")) > 256) return login(true);
    const key = new URLSearchParams(await req.text()).get("key");
    if (!await valid(key, env.OWNER_HASH)) return login(true);
    // Демо: После входа панель выдаёт браузеру отдельный пропуск.
    // Демо: Браузер приносит его при открытии панели, а сервер сверяет с сохранённым отпечатком.
    // Демо: Этот пропуск не заменяет ключ компьютера или токен MCP.
    const token = crypto.randomUUID();
    await store.openPanel(await digest(token), Date.now() + ttl * 1000);
    return redirect(token);
  }
  const token = req.headers.get("Cookie")?.match(/(?:^|;\s*)__Host-hub=([a-f0-9-]{36})(?:;|$)/)?.[1];
  // Демо: Выход удаляет сессию панели и cookie, не затрагивая остальные токены.
  if (pathname === "/logout") {
    if (token) await store.closePanel(await digest(token));
    return redirect();
  }
  const fragment = pathname === "/dashboard" && new URL(req.url).searchParams.get("fragment") === "1";
  if (!token || !await store.hasPanel(await digest(token)))
    return fragment ? new Response(null,{status:401,headers}) : login();
  const params = new URL(req.url).searchParams;
  if (!params.has("period")) params.set("period", "hour");
  const chosen = range(params);
  const period=chosen.fixed?{from:chosen.from,to:chosen.to}:chosen.period;
  // Демо: Статистику устройств и квоту аккаунта запрашиваем одновременно.
  const [rows, quotaInfo] = await Promise.all([
    hub(env).list(true,period,false),
    quota(env),
  ]);
  const body = `<div class="board">${rows.length ? combined(rows,[],escape,chosen) : ""}
    <div class="side">${overview(rows)}${quotaInfo}</div></div>
    <footer><small>Обновлено ${localTime(new Date().toISOString())}</small><small>Время Екатеринбурга (UTC+5)</small></footer>`;
  if (fragment) return new Response(body,{headers:{...headers,"X-Hub-View":"1"}});
  return page(`<a class="skip" href="#main">К обзору</a>
    <header><div class="wrap row">${brand}<form action="/logout" method="post"><button>${icon("M10 4H4v16h6M9 12h12m-5-5 5 5-5 5")}Выйти</button></form></div></header>
    <main class="wrap" id="main">
      <div class="row intro"><h1>Обзор</h1>
        <div class="actions"><small id="status" role="status">Автообновление каждые 15 с</small>
        <button type="button" id="refresh">${icon("M20 4v6h-6M4 20v-6h6M20 10a8.2 8.2 0 0 0-15-2M4 14a8.2 8.2 0 0 0 15 2")}Обновить</button></div>
      </div>
      <div id="view">${body}</div>
    </main>`,200,true);
}
