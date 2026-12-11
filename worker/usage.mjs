const format = new Intl.NumberFormat("ru-RU");
const date = new Intl.DateTimeFormat("ru-RU", {timeZone:"Asia/Yekaterinburg", dateStyle:"short", timeStyle:"short"});
export async function usagePage(req, env, now = new Date()) {
  if (!["GET","HEAD"].includes(req.method)) return new Response(null,{status:405,headers:{Allow:"GET, HEAD"}});
  const sample = await env.OAUTH_KV.get("terminal-hub:workers-usage:v1","json").catch(() => null);
  const stamp = new Date(sample?.at ?? NaN);
  const valid = Number.isSafeInteger(sample?.used) && sample.used >= 0 && Number.isFinite(+stamp) && stamp <= now;
  const today = valid && stamp.toISOString().slice(0,10) === now.toISOString().slice(0,10);
  const remaining = today ? Math.max(0,100000-sample.used) : null;
  const html = `<!doctype html><html lang="ru"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="color-scheme" content="dark"><title>Квота Workers · Terminal Hub</title>
<style>*{box-sizing:border-box}body{margin:0;background:#101415;color:#eff3ef;font:17px/1.5 Inter,system-ui,sans-serif}header,main{max-width:850px;margin:auto;padding:24px}header{border-bottom:1px solid #414944;color:#acb9b2}h1{font-size:clamp(30px,6vw,58px);line-height:1.08;margin:40px 0 16px}strong{display:block;font-size:clamp(48px,11vw,96px);color:#aceac9;letter-spacing:-.05em;line-height:1.15}section{background:#1c2421;padding:clamp(20px,5vw,44px);border-radius:20px;margin-top:28px}meter{width:100%;height:16px;accent-color:#8cddb1}p{margin:10px 0}small{color:#becac2}a{color:#aceac9}</style>
<header>Terminal Hub / Cloudflare</header><main><h1>Суточная квота Workers</h1><p>Входящие запросы всех Workers аккаунта по данным Cloudflare Analytics.</p><section><strong>${remaining===null?"—":format.format(remaining)}</strong><p>запросов осталось по квоте Workers Free</p>${today?`<meter aria-label="Оставшаяся доля квоты" min="0" max="100000" value="${remaining}"></meter><p>Использовано ${format.format(sample.used)} из 100 000.</p>`:"<p>Замер за текущие сутки пока недоступен.</p>"}<small>${valid?"Последний замер "+date.format(stamp)+" (Екатеринбург).":"Ожидаются данные."} ${today && now-stamp>20*60000?"Данные устарели.":""}</small></section><p>Новые сутки начинаются в 05:00 по Екатеринбургу. Пока компьютер AR включён и подключён к сети, замер обновляется каждые 10 минут.</p><a href="https://developers.cloudflare.com/workers/platform/limits/">Лимиты Cloudflare Workers</a></main></html>`;
  return new Response(req.method==="HEAD"?null:html,{headers:{"Content-Type":"text/html; charset=utf-8","Cache-Control":"no-store","Content-Security-Policy":"default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'","X-Content-Type-Options":"nosniff"}});
}
