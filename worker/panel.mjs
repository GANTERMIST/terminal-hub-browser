export function panel(){
  return new Response(`<!doctype html><html lang="ru"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>Terminal Hub · Устройства</title>
<style>body{background:#102e32;color:#e3fff6;font:16px/1.6 system-ui;margin:6vw auto;padding:0 6%;max-width:900px}h1{font-size:38px}small{color:#75ebbe}article{background:white;color:#183d39;border-radius:20px;padding:24px;margin-top:18px}button,input{font:inherit;padding:12px;border:0;border-radius:8px;max-width:100%;box-sizing:border-box}button{background:#82eac4;cursor:pointer}form{display:flex;flex-wrap:wrap;gap:12px}</style>
<small>TERMINAL HUB / ПРОСМОТР</small><h1>Устройства</h1>
<form id="gate" method="post"><input id="key" type="password" placeholder="Ключ владельца" autocomplete="off" required><button>Проверить состояние</button></form>
<p>Ключ нужен для одного запроса. Для обновления введите его заново.</p><main></main>
<script>
const main=document.querySelector("main");
document.querySelector("form").onsubmit=async e=>{
 e.preventDefault();
 const key=document.querySelector("input");
 const auth="Bearer "+key.value; key.value="";main.textContent="Проверяю…";
 try {
 const r=await fetch("/owner-check",{method:"POST",redirect:"error",headers:{Authorization:auth,"Content-Type":"application/json"},body:JSON.stringify({name:"list_devices",args:{}})});
 if(!r.ok)throw Error();
 const data=await r.json();
 const list=JSON.parse(data.content[0].text);
 main.replaceChildren();
 for(const row of list){
  const card=document.createElement("article");
  const title=document.createElement("h2");
  title.textContent=row.device.toUpperCase()+" · "+(!row.online?"Нет связи":row.paused?"Пауза":row.busy?"В работе":"На связи");
  card.append(title,document.createTextNode([row.build||"Версия неизвестна",row.notifications?"HTTPS + WebSocket":"HTTPS",row.last_seen?new Date(row.last_seen).toLocaleString():"Нет данных"].join(" / ")));
  main.append(card);
 }
 }catch{main.textContent="Не удалось получить данные. Проверьте сеть и права владельца."}
};
</script></html>`,{headers:{"Content-Type":"text/html;charset=utf-8","Cache-Control":"no-store","Referrer-Policy":"no-referrer","Content-Security-Policy":"default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; connect-src 'self'; frame-ancestors 'none'; form-action 'none'; base-uri 'none'"}});
}
