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

export function chartData(row, history) {
  const now = row.sampledAt ?? Date.now();
  const start = Math.floor(now/60000)*60000 - 59*60000;
  const series = metrics.map(()=>Array(60).fill(null));
  row.network?.forEach((point,i)=>{
    series[0][i] = point?.rtt ?? null;
    series[7][i] = row.reconnects?.[i] ?? null;
    series[8][i] = point ? 1 : null;
  });
  row.commands?.forEach((entry,i)=>{
    ["count","avg","p95","queue","execution","transfer"].forEach((key,j)=>{
      series[j+1][i*2+1] = entry[key] ?? null;
    });
  });
  for (const [at,used] of history) {
    const i = Math.floor((at-start)/60000);
    if (i>=0 && i<60) {
      series[9][i]=used;
      series[10][i]=Math.max(0,100000-used);
    }
  }
  return {start,series};
}

export function combined(rows, history, escape) {
  const data = rows.map(row=>chartData(row,history));
  return `<section id="chart" data-values="${escape(JSON.stringify(data))}">
    <div class="row"><h2>Последний час</h2><div id="devices">${rows.map((r,i)=>`<button data-index="${i}">${escape(r.device.toUpperCase())}</button>`).join("")}</div></div>
    <canvas tabindex="0" aria-label="Динамика за час. Стрелками выберите минуту."></canvas>
    <div class="row"><b id="moment"></b><small>Екатеринбург</small></div>
    <div id="legend">${metrics.map(([name,unit,color],i)=>`<button data-metric="${i}" data-unit="${unit}" style="--tone:${color}"><span>${name}</span><b></b></button>`).join("")}</div>
    <small>100% соответствует максимуму каждого ряда за час. Нажмите на показатель, чтобы скрыть или вернуть его. Для точных значений выберите время на графике. Пропуск означает отсутствие замера.</small>
    <p>Команды и этапы выполнения сгруппированы по 2 минуты, квота измеряется каждые 10 минут для всего аккаунта.</p>
  </section>`;
}

export const plot = `
let selected=0, cursor=null;
const disabled=new Set();
const clock=new Intl.DateTimeFormat("ru-RU",{timeZone:"Asia/Yekaterinburg",hour:"2-digit",minute:"2-digit"});
function draw(){
  const chart=view.querySelector("#chart");
  if (!chart || view.hidden) return;
  const {series,start}=JSON.parse(chart.dataset.values)[selected];
  const canvas=chart.querySelector("canvas");
  const width=canvas.clientWidth, height=canvas.clientHeight;
  const dpr=window.devicePixelRatio||1;
  canvas.width=width*dpr;canvas.height=height*dpr;
  const ctx=canvas.getContext("2d");
  ctx.scale(dpr,dpr);
  const x=i=>38+(width-52)*i/59;
  const y=v=>12+(height-42)*(1-v);
  ctx.font="12px system-ui";
  ctx.fillStyle="#afc4c6";
  ctx.strokeStyle="#324548";
  for(const v of [0,.25,.5,.75,1]){
    ctx.fillText(v*100+"%",0,y(v)+4);
    ctx.beginPath();ctx.moveTo(38,y(v));ctx.lineTo(width-14,y(v));ctx.stroke();
  }
  const stamp=i=>clock.format(start+i*60000);
  for(const i of width<500?[0,30,59]:[0,12,24,36,48,59])
    ctx.fillText(stamp(i),Math.min(width-36,x(i)-15),height-6);
  chart.querySelectorAll("[data-index]").forEach((b,i)=>b.setAttribute("aria-pressed",String(selected===i)));
  chart.querySelector("#moment").textContent=cursor===null?"Последние замеры":stamp(cursor);
  chart.querySelectorAll("[data-metric]").forEach((b,j)=>{
    const values=series[j], max=Math.max(1,...values);
    const step=j>=9?10:j>=1&&j<=6?2:1;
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
  if(b.hasAttribute("data-index"))selected=Number(b.dataset.index);
  else { const j=Number(b.dataset.metric); if(disabled.has(j))disabled.delete(j);else disabled.add(j); }
  draw();
});
function point(e){
  if(!e.target.matches("#chart canvas"))return;
  cursor=Math.min(59,Math.max(0,Math.round((e.offsetX-38)*59/(e.target.clientWidth-52))));
  draw();
}
view.addEventListener("pointerdown",point);
view.addEventListener("pointermove",point);
view.addEventListener("pointerout",e=>{if(e.pointerType==="mouse"&&e.target.matches("canvas")){cursor=null;draw()}});
view.addEventListener("keydown",e=>{
  if(!e.target.matches("canvas")||!["ArrowLeft","ArrowRight","Escape"].includes(e.key))return;
  e.preventDefault();
  cursor=e.key==="Escape"?null:Math.max(0,Math.min(59,(cursor??59)+(e.key==="ArrowRight"?1:-1)));
  draw();
});
window.addEventListener("resize",draw);
draw();
`;
