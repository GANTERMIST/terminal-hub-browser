// Демо: Сервер собирает данные по минутам или другим отрезкам. График рисует их точками на шкале времени.
// Демо: Задержка сети, число команд и время ожидания ответа показываются отдельно.
import { range, localInput, duration } from "./range.mjs";
const metrics = [
  ["Отклик"," мс","#ffb693"],
  ["Команды","","#83baff"],
  ["Среднее время"," мс","#77dfc5"],
];

export const periods = {
  hour:["1 ч","Последний час","1 минута"],
  day:["24 ч","Последние сутки","10 минут"],
  week:["7 д","Последние 7 дней","1 час"],
  month:["30 д","Последние 30 дней","6 часов"],
};

// Демо: Готовим ряды по устройству: сеть, число команд и среднее время от постановки до ответа.
export function chartData(row) {
  const now = row.sampledAt ?? Date.now();
  const interval = row.interval ?? 60000;
  const start = row.start ?? Math.floor(now/60000)*60000 - 59*60000;
  const size = row.network?.length ?? 60;
  const series = Array.from({length:3},()=>Array(size).fill(null));
  row.network?.forEach((point,i)=>{
    series[0][i] = point?.rtt ?? null;
  });
  row.commands?.forEach((entry,i)=>{
    const index = row.interval ? i : i*2+1;
    if (!entry.count && !row.network?.[index]) return;
    series[1][index] = entry.count ?? null;
    series[2][index] = entry.avg ?? null;
  });
  return {start,interval,end:row.end??now,series};
}

// Демо: На вход получает «rows», «history», «escape», «chosen». Для работы обращается к «duration», «escape», «Object.entries». Ответ передаётся туда, откуда вызвали функцию.
export function combined(rows, history, escape, chosen=range("hour")) {
  const data = rows.map(chartData);
  const {period,from,to,fixed}=chosen;
  const minutes = fixed ? chosen.minutes : duration(period);
  const title=fixed?"Выбранный отрезок":periods[period]?.[1]??"Последние "+minutes+" мин.";
  const step=(rows[0]?.interval??chosen.interval)/60000+" мин.";
  return `<section id="chart" data-values="${escape(JSON.stringify(data))}" data-range="${escape(JSON.stringify(chosen))}">
    <div class="row"><h2>${title}</h2><div id="devices" role="group" aria-label="Устройство на графике">${rows.map((r,i)=>`<button translate="no" data-index="${i}">${escape(r.device.toUpperCase())}</button>`).join("")}</div></div>
    <div class="controls">
      <nav aria-label="Период графика">${Object.entries(periods).map(([id,[label]])=>`<a href="?period=${id}" ${!fixed&&id===period?'aria-current="page"':""}>${label}</a>`).join("")}</nav>
      <div class="scale"><button data-zoom="1.5" aria-label="Уменьшить масштаб">−</button><button data-zoom="0.67" aria-label="Увеличить масштаб">+</button></div>
    </div>
    <details class="range-settings">
      <summary>Выбрать даты или длительность</summary>
      <div class="range-tools">
        <form id="duration-form">
          <label>Длительность <input name="period" type="text" value="${minutes}m" autocomplete="off" spellcheck="false" placeholder="90м, 2ч, 3д…" required maxlength="24"></label>
          <button type="submit">Применить</button>
        </form>
        <form id="range-form">
          <label>С (UTC+5) <input name="fromLocal" type="datetime-local" autocomplete="off" value="${localInput(from)}" required></label>
          <label>По (UTC+5) <input name="toLocal" type="datetime-local" autocomplete="off" value="${localInput(to)}" required></label>
          <button type="submit">Применить</button>
        </form>
      </div>
    </details>
    ${fixed ? `<small class="dates">${localInput(from).replace("T"," ")} — ${localInput(to).replace("T"," ")} (UTC+5)</small>` : ""}
    <div class="plot"><canvas tabindex="0" aria-label="Динамика за выбранный период. Стрелками выберите интервал, Escape вернёт последние замеры."></canvas>
      <p id="empty-chart" hidden></p>
    </div>
    <div class="row"><b id="moment" aria-live="polite"></b>${fixed ? '<button data-live>К текущему времени</button>' : ''}</div>
    <div id="legend" role="group" aria-label="Показатели на графике">${metrics.map(([name,unit,color],i)=>`<button data-metric="${i}" data-unit="${unit}" style="--tone:${color}"><span>${name}</span><b></b></button>`).join("")}</div>
    <small class="chart-hint">Каждая линия в % от своего максимума. Шаг ${step}</small>
  </section>`;
}

// Демо: Этот скрипт рисует график, показывает значения под курсором и меняет масштаб.
export const plot = `
let selected=0, cursor=null, last=60, drag=null, visibleRange=null;
try { selected=Number(sessionStorage.getItem("hub-device")) || 0; } catch {}
const dayLabel=new Intl.DateTimeFormat("ru-RU",{timeZone:"Asia/Yekaterinburg",day:"2-digit",month:"2-digit"});
const disabled=new Set();
const parsedCharts=new WeakMap();
function chartRows(chart){
  if(!parsedCharts.has(chart))parsedCharts.set(chart,JSON.parse(chart.dataset.values));
  return parsedCharts.get(chart);
}
let nextFrame=null;
function scheduleDraw(){
  if(nextFrame===null)nextFrame=requestAnimationFrame(()=>{nextFrame=null;draw()});
}
const clock=new Intl.DateTimeFormat("ru-RU",{timeZone:"Asia/Yekaterinburg",hour:"2-digit",minute:"2-digit"});
function draw(){
  const chart=view.querySelector("#chart");
  if (!chart || view.hidden) return;
  const rows=chartRows(chart);
  if (!rows[selected]) selected=0;
  if(!rows[selected])return;
  const {series,start,interval,end}=rows[selected];
  last=series[0].length-1;
  if(cursor!==null)cursor=Math.min(last,cursor);
  const canvas=chart.querySelector("canvas");
  const width=canvas.clientWidth, height=canvas.clientHeight;
  const dpr=window.devicePixelRatio||1;
  if(canvas.width!==Math.floor(width*dpr))canvas.width=Math.floor(width*dpr);
  if(canvas.height!==Math.floor(height*dpr))canvas.height=Math.floor(height*dpr);
  const ctx=canvas.getContext("2d");
  ctx.setTransform(dpr,0,0,dpr,0,0);
  ctx.clearRect(0,0,width,height);
  ctx.setLineDash([]);
  ctx.lineWidth=1;
  const range=currentRange();
  const from=range?.from??start,to=range?.to??end;
  const span=Math.max(interval,to-from);
  const x=i=>38+(width-52)*(start+i*interval-from)/span;
  const y=v=>12+(height-42)*(1-v);
  ctx.font="12px system-ui";
  ctx.fillStyle="#acafbf";
  ctx.strokeStyle="#343643";
  for(const v of [0,.25,.5,.75,1]){
    ctx.fillText(v*100+"%",0,y(v)+4);
    ctx.beginPath();ctx.moveTo(38,y(v));ctx.lineTo(width-14,y(v));ctx.stroke();
  }
  const stamp=i=>(interval>60000?dayLabel.format(start+i*interval)+" ":"")+clock.format(start+i*interval);
  const maxTicks=Math.max(span>86400000?2:3,Math.floor((width-52)/(span>86400000?95:60)));
  const tickMinutes=[1,2,5,10,15,30,60,120,180,360,720,1440,2880,10080].find(m=>m*60000>=span/maxTicks&&m*60000>=interval)||10080;
  const tick=tickMinutes*60000, shift=18000000;
  for(let date=Math.ceil((from+shift)/tick)*tick-shift;date<=to;date+=tick){
    const label=span>86400000?dayLabel.format(date)+" "+clock.format(date):clock.format(date);
    const left=Math.max(0,Math.min(width-ctx.measureText(label).width,x((date-start)/interval)-ctx.measureText(label).width/2));
    ctx.fillText(label,left,height-6);
  }
  chart.querySelectorAll("[data-index]").forEach((b,i)=>b.setAttribute("aria-pressed",String(selected===i)));
  const moment=chart.querySelector("#moment");
  const caption=cursor===null?"Последние замеры":stamp(cursor);
  if(moment.textContent!==caption) moment.textContent=caption;
  let hasData=false;
  chart.querySelectorAll("[data-metric]").forEach((b,j)=>{
    const values=series[j];
    const visible=values.filter((v,i)=>Number.isFinite(v)&&start+i*interval>=from-interval/2&&start+i*interval<=to+interval/2);
    const max=Math.max(1,...visible);

    const index=cursor===null?values.findLastIndex((v,i)=>Number.isFinite(v)&&start+i*interval>=from-interval/2&&start+i*interval<=to+interval/2):cursor;
    const value=values[index];
    b.querySelector("b").textContent=value==null?"нет данных":(value.toLocaleString("ru-RU")+b.dataset.unit);
    b.title=index>=0?stamp(index):"Нет замеров";
    b.setAttribute("aria-pressed",String(!disabled.has(j)));
    if(disabled.has(j))return;
    if(visible.length)hasData=true;
    const color=b.style.getPropertyValue("--tone");
    ctx.strokeStyle=color;ctx.fillStyle=color;ctx.lineWidth=2;
    ctx.setLineDash([]);
    let previous=-100;
    values.forEach((v,i)=>{
      const at=start+i*interval;
      if(at<from-interval/2||at>to+interval/2||v==null){previous=-100;return;}
      if(i-previous===1){
        ctx.beginPath();ctx.moveTo(x(previous),y(values[previous]/max));ctx.lineTo(x(i),y(v/max));ctx.stroke();
      }
      ctx.beginPath();ctx.arc(x(i),y(v/max),i===cursor?5:1.8,0,Math.PI*2);ctx.fill();
      previous=i;
    });
  });
  const empty=chart.querySelector("#empty-chart");
  empty.hidden=hasData;
  if (!hasData) empty.textContent=disabled.size===series.length?"Выберите показатель под графиком":"За этот период нет замеров";
  if(drag){ctx.fillStyle="#ffb69333";ctx.fillRect(Math.min(drag.x,drag.current),12,Math.abs(drag.current-drag.x),height-42);}
  if(cursor!==null){
    ctx.setLineDash([]);ctx.strokeStyle="#ffffffaa";ctx.beginPath();ctx.moveTo(x(cursor),12);ctx.lineTo(x(cursor),height-30);ctx.stroke();
  }
}
view.addEventListener("click",e=>{
  const b=e.target.closest("#chart button");
  if(!b)return;
  if(b.hasAttribute("data-zoom")){zoom(Number(b.dataset.zoom),.5);return;}
  if(b.hasAttribute("data-live")){const r=activeRange();if(r)setQuery("period="+Math.max(1,Math.min(43200,Math.round((r.to-r.from)/60000)))+"m");return;}
  if(b.hasAttribute("data-index")){
    cursor=null;
    selected=Number(b.dataset.index);
    try { sessionStorage.setItem("hub-device",String(selected)); } catch {}
  }
  else if(b.hasAttribute("data-metric")) { const j=Number(b.dataset.metric); if(disabled.has(j))disabled.delete(j);else disabled.add(j); }
  draw();
});
function point(e){
  if(!e.target.matches("#chart canvas"))return;
  const row=chartRows(view.querySelector("#chart"))[selected];
  if(!row)return;
  const range=currentRange()??{from:row.start,to:row.end};
  const span=Math.max(row.interval,range.to-range.from);
  const at=range.from+(clampX(e)-38)*span/(e.target.clientWidth-52);
  const nextCursor=Math.min(last,Math.max(0,Math.round((at-row.start)/row.interval)));
  if(!drag&&cursor===nextCursor)return;
  cursor=nextCursor;
  if(drag)drag.current=clampX(e);
  scheduleDraw();
}
function activeRange(){
  const chart=view.querySelector("#chart");
  if(!chart)return null;
  return JSON.parse(chart.dataset.range);
}
function currentRange(){return visibleRange??activeRange();}
function selectRange(from,to){
  const now=Date.now(), earliest=Math.ceil((now-30*86400000)/60000)*60000;
  from=Math.floor(from/60000)*60000;to=Math.min(now,Math.ceil(to/60000)*60000);
  to=Math.max(earliest+60000,to);from=Math.max(earliest,Math.min(to-60000,from));
  const current=currentRange();
  if(current?.from===from&&current.to===to)return;
  visibleRange={from,to};
  setQuery("from="+from+"&to="+to,{range:visibleRange,delay:80});
  scheduleDraw();
}
function zoom(factor,anchor){
  const r=currentRange();if(!r)return;
  const span=Math.min(30*86400000,Math.max(60000,Math.round((r.to-r.from)*factor/60000)*60000));
  const at=r.from+(r.to-r.from)*anchor;
  let from=at-span*anchor,to=from+span;
  if(to>Date.now()){from-=to-Date.now();to=Date.now();}
  selectRange(from,to);
}
function clampX(e){return Math.max(38,Math.min(e.target.clientWidth-14,e.offsetX));}
view.addEventListener("wheel",e=>{
  if(!e.target.matches("#chart canvas")||e.ctrlKey||e.metaKey)return;
  e.preventDefault();
  const delta=e.deltaY*(e.deltaMode===1?16:e.deltaMode===2?e.target.clientHeight:1);
  const factor=Math.exp(Math.max(-0.35,Math.min(0.35,delta*0.0015)));
  zoom(factor,(clampX(e)-38)/(e.target.clientWidth-52));
},{passive:false});
view.addEventListener("pointerdown",e=>{
  if(e.target.matches("#chart canvas")&&e.pointerType==="mouse"&&e.button===0){
    drag={x:clampX(e),current:clampX(e)};e.target.setPointerCapture(e.pointerId);
  }
  point(e);
});
view.addEventListener("pointerup",e=>{
  if(!drag)return;
  const d=drag;drag=null;
  if(e.target.matches("#chart canvas")&&Math.abs(d.current-d.x)>8){
    const row=chartRows(view.querySelector("#chart"))[selected];
    if(row){const range=currentRange()??{from:row.start,to:row.end};
      const span=Math.max(row.interval,range.to-range.from), time=x=>range.from+(x-38)*span/(e.target.clientWidth-52);
      selectRange(time(Math.min(d.x,d.current)),time(Math.max(d.x,d.current)));
    }
  }
  draw();
});
view.addEventListener("pointercancel",()=>{drag=null;draw()});
view.addEventListener("submit",e=>{
  const f=e.target;
  if(!f.matches("#duration-form,#range-form"))return;
  e.preventDefault();
  const data=new FormData(f);
  if(f.id==="range-form"){
    const from=Date.parse(data.get("fromLocal")+":00+05:00"),to=Date.parse(data.get("toLocal")+":00+05:00");
    if(!(from<to)){f.elements.toLocal.setCustomValidity("Конец должен быть позже начала.");f.elements.toLocal.reportValidity();return;}
    selectRange(from,to);
  }else{
    const value=data.get("period").trim();
    if(!/^\\d+(?:[.,]\\d+)?\\s*(?:m|min|h|d|w|м|мин|ч|д|н)?$/iu.test(value)){f.elements.period.setCustomValidity("Пример: 90m, 2h, 3d.");f.elements.period.reportValidity();return;}
    const n=Number(value.match(/^[0-9]+(?:[.,][0-9]+)?/)[0].replace(",","."));
    const unit=value.toLowerCase().trim().replace(/^[0-9., ]+/,"");
    const minutes=Math.round(n*({h:60,d:1440,w:10080,"ч":60,"д":1440,"н":10080}[unit]??1));
    if(minutes<1||minutes>43200){f.elements.period.setCustomValidity("От 1 минуты до 30 дней.");f.elements.period.reportValidity();return;}
    setQuery("period="+minutes+"m");
  }
});
view.addEventListener("input",e=>{if(e.target.matches(".range-tools input"))e.target.setCustomValidity("")});
view.addEventListener("pointermove",point);
view.addEventListener("pointerout",e=>{if(e.pointerType==="mouse"&&e.target.matches("canvas")){cursor=null;draw()}});
view.addEventListener("keydown",e=>{
  if(!e.target.matches("canvas")||!["ArrowLeft","ArrowRight","Escape"].includes(e.key))return;
  e.preventDefault();
  cursor=e.key==="Escape"?null:Math.max(0,Math.min(last,(cursor??last)+(e.key==="ArrowRight"?1:-1)));
  draw();
});
window.addEventListener("resize",scheduleDraw);
draw();
`;
