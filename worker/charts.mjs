const metrics = [
  ["Задержка"," мс","#76e8c4"],
  ["Команды","","#7cbfff"],
  ["Среднее"," мс","#ffbf68"],
  ["95-й процентиль"," мс","#cf9cff"],
  ["Очередь"," мс","#f782a5"],
  ["На устройстве"," мс","#dee87c"],
  ["Передача"," мс","#74dee9"],
  ["Открытия WebSocket","","#b6adff"],
  ["Связь","", "#67da86"],
  ["Расход квоты","","#fa9170"],
  ["Остаток квоты","","#f6db96"],
];

export const periods = {
  hour:["Час","Последний час","1 минута"],
  day:["Сутки","Последние сутки","10 минут"],
  week:["Неделя","Последние 7 дней","1 час"],
  month:["Месяц","Последние 30 дней","6 часов"],
};

export function chartData(row, history) {
  const now = row.sampledAt ?? Date.now();
  const interval = row.interval ?? 60000;
  const start = row.start ?? Math.floor(now/60000)*60000 - 59*60000;
  const size = row.network?.length ?? 60;
  const series = metrics.map(()=>Array(size).fill(null));
  row.network?.forEach((point,i)=>{
    series[0][i] = point?.rtt ?? null;
    series[7][i] = row.reconnects?.[i] || (point ? 0 : null);
    series[8][i] = point ? 1 : null;
  });
  row.commands?.forEach((entry,i)=>{
    const index = row.interval ? i : i*2+1;
    if (!entry.count && !row.network?.[index]) return;
    ["count","avg","p95","queue","execution","transfer"].forEach((key,j)=>{
      series[j+1][index] = entry[key] ?? null;
    });
  });
  for (const [at,used] of history) {
    const i = Math.floor((at-start)/interval);
    if (i>=0 && i<size && at >= (row.since ?? start) && at<=now) {
      series[9][i]=used;
      series[10][i]=Math.max(0,100000-used);
    }
  }
  return {start,interval,series};
}

export function combined(rows, history, escape, period="hour") {
  const data = rows.map(row=>chartData(row,history));
  const [,title,step] = periods[period];
  return `<section id="chart" data-values="${escape(JSON.stringify(data))}">
    <div class="row"><h2>${title}</h2><div id="devices">${rows.map((r,i)=>`<button data-index="${i}">${escape(r.device.toUpperCase())}</button>`).join("")}</div></div>
    <nav aria-label="Период графика">${Object.entries(periods).map(([id,[label]])=>`<a href="?period=${id}" ${id===period?'aria-current="page"':""}>${label}</a>`).join("")}</nav>
    <canvas tabindex="0" aria-label="Динамика за выбранный период. Стрелками выберите интервал."></canvas>
    <div class="row"><b id="moment"></b><small>Екатеринбург</small></div>
    <div id="legend">${metrics.map(([name,unit,color],i)=>`<button data-metric="${i}" data-unit="${unit}" style="--tone:${color}"><span>${name}</span><b></b></button>`).join("")}</div>
    <small>100% соответствует максимуму каждого ряда за выбранный период. Нажмите на показатель, чтобы скрыть или вернуть его. Для точных значений выберите время на графике. Пропуск означает отсутствие замера.</small>
    <p>Шаг графика · ${step}. Задержка и этапы выполнения усредняются. Квота общая для аккаунта, показан последний замер интервала. Связь отмечена, если устройство выходило на связь хотя бы раз за интервал.</p>
  </section>`;
}

export const plot = `
let selected=0, cursor=null, last=60;
try { selected=Number(sessionStorage.getItem("hub-device")) || 0; } catch {}
const dayLabel=new Intl.DateTimeFormat("ru-RU",{timeZone:"Asia/Yekaterinburg",day:"2-digit",month:"2-digit"});
const disabled=new Set();
const clock=new Intl.DateTimeFormat("ru-RU",{timeZone:"Asia/Yekaterinburg",hour:"2-digit",minute:"2-digit"});
function draw(){
  const chart=view.querySelector("#chart");
  if (!chart || view.hidden) return;
  const rows=JSON.parse(chart.dataset.values);
  if (!rows[selected]) selected=0;
  const {series,start,interval}=rows[selected];
  last=series[0].length-1;
  const canvas=chart.querySelector("canvas");
  const width=canvas.clientWidth, height=canvas.clientHeight;
  const dpr=window.devicePixelRatio||1;
  canvas.width=width*dpr;canvas.height=height*dpr;
  const ctx=canvas.getContext("2d");
  ctx.scale(dpr,dpr);
  const x=i=>38+(width-52)*i/last;
  const y=v=>12+(height-42)*(1-v);
  ctx.font="12px system-ui";
  ctx.fillStyle="#afc4c6";
  ctx.strokeStyle="#324548";
  for(const v of [0,.25,.5,.75,1]){
    ctx.fillText(v*100+"%",0,y(v)+4);
    ctx.beginPath();ctx.moveTo(38,y(v));ctx.lineTo(width-14,y(v));ctx.stroke();
  }
  const stamp=i=>(interval>60000?dayLabel.format(start+i*interval)+" ":"")+clock.format(start+i*interval);
  const ticks=width<500 ? 2 : 5;
  for(let t=0;t<=ticks;t++){
    const i=Math.round(t*last/ticks);
    const date=start+i*interval;
    const label=interval>=3600000 ? dayLabel.format(date) : clock.format(date);
    ctx.fillText(label,Math.min(width-36,x(i)-15),height-6);
  }
  chart.querySelectorAll("[data-index]").forEach((b,i)=>b.setAttribute("aria-pressed",String(selected===i)));
  chart.querySelector("#moment").textContent=cursor===null?"Последние замеры":stamp(cursor);
  chart.querySelectorAll("[data-metric]").forEach((b,j)=>{
    const values=series[j], max=Math.max(1,...values);
    const step=j>=9&&interval===60000?10:1;
    const index=cursor===null?values.findLastIndex(Number.isFinite):cursor;
    const value=values[index];
    b.querySelector("b").textContent=value==null?"нет данных":(j===8?"есть":value.toLocaleString("ru-RU")+b.dataset.unit);
    b.title=index>=0?stamp(index):"Нет замеров";
    b.setAttribute("aria-pressed",String(!disabled.has(j)));
    if(disabled.has(j))return;
    const color=b.style.getPropertyValue("--tone");
    ctx.strokeStyle=color;ctx.fillStyle=color;ctx.lineWidth=1.9;
    ctx.setLineDash(j===8||j===10?[4,4]:[]);
    let previous=-100;
    values.forEach((v,i)=>{
      if(v==null)return;
      if(i-previous===step){
        ctx.beginPath();ctx.moveTo(x(previous),y(values[previous]/max));ctx.lineTo(x(i),y(v/max));ctx.stroke();
      }
      ctx.beginPath();ctx.arc(x(i),y(v/max),i===cursor?5:step===1?1.7:3,0,Math.PI*2);ctx.fill();
      previous=i;
    });
  });
  if(cursor!==null){
    ctx.setLineDash([]);ctx.strokeStyle="#ffffffaa";ctx.beginPath();ctx.moveTo(x(cursor),12);ctx.lineTo(x(cursor),height-30);ctx.stroke();
  }
}
view.addEventListener("click",e=>{
  const b=e.target.closest("#chart button");
  if(!b)return;
  if(b.hasAttribute("data-index")){
    selected=Number(b.dataset.index);
    try { sessionStorage.setItem("hub-device",String(selected)); } catch {}
  }
  else { const j=Number(b.dataset.metric); if(disabled.has(j))disabled.delete(j);else disabled.add(j); }
  draw();
});
function point(e){
  if(!e.target.matches("#chart canvas"))return;
  cursor=Math.min(last,Math.max(0,Math.round((e.offsetX-38)*last/(e.target.clientWidth-52))));
  draw();
}
view.addEventListener("pointerdown",point);
view.addEventListener("pointermove",point);
view.addEventListener("pointerout",e=>{if(e.pointerType==="mouse"&&e.target.matches("canvas")){cursor=null;draw()}});
view.addEventListener("keydown",e=>{
  if(!e.target.matches("canvas")||!["ArrowLeft","ArrowRight","Escape"].includes(e.key))return;
  e.preventDefault();
  cursor=e.key==="Escape"?null:Math.max(0,Math.min(last,(cursor??last)+(e.key==="ArrowRight"?1:-1)));
  draw();
});
window.addEventListener("resize",draw);
draw();
`;
