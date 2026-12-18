// Демо: Преобразует выбранный период или даты во временной диапазон и шаг графика.
export const minute=60000, day=86400000, retention=30*day, offset=5*60;
export const presets={hour:60,day:1440,week:10080,month:43200};
const steps=[1,2,5,10,15,30,60,120,180,360,720,1440];
// Демо: На вход получает «value». Для работы обращается к «Object.hasOwn», «toLowerCase», «Math.round». Ответ передаётся туда, откуда вызвали функцию.
export function duration(value){
  if(Object.hasOwn(presets,value)) return presets[value];
  const m=String(value??"").trim().toLowerCase().match(/^(\d+(?:[.,]\d+)?)\s*(m|min|h|d|w|м|мин|ч|д|н)?$/u);
  if(!m)return null;
  const factor={h:60,d:1440,w:10080,"ч":60,"д":1440,"н":10080}[m[2]]??1;
  const n=Math.round(Number(m[1].replace(",","."))*factor);
  return Number.isFinite(n)&&n>=1&&n<=43200?n:null;
}
// Демо: На вход получает «at». Для работы обращается к «toISOString», «Date». Ответ передаётся туда, откуда вызвали функцию.
export function localInput(at){return new Date(at+offset*minute).toISOString().slice(0,16)}
// Демо: На вход получает «value». Для работы обращается к «test», «Date.parse», «Number.isFinite». Ответ передаётся туда, откуда вызвали функцию.
export function localDate(value){
  if(!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(value??""))return NaN;
  const n=Date.parse(value+":00+05:00");
  return Number.isFinite(n)&&localInput(n)===value?n:NaN;
}
// Демо: Подбираем шаг между точками по длине выбранного диапазона.
export function range(params, now=Date.now()){
  const p=typeof params==="string"?{period:params}:params??{};
  // Демо: На вход получает «k». Ответ передаётся туда, откуда вызвали функцию.
  const get=k=>typeof p.get==="function"?p.get(k):p[k];
  const requested=get("period");
  const minutes=duration(requested)??60;
  let from=get("from")?Number(get("from")):localDate(get("fromLocal"));
  let to=get("to")?Number(get("to")):localDate(get("toLocal"));
  const fixed=Number.isSafeInteger(from)&&Number.isSafeInteger(to)&&from<to;
  const earliest=Math.ceil((now-retention)/minute)*minute;
  if(fixed){
    to=Math.min(now,Math.max(earliest+minute,to));
    from=Math.max(earliest,Math.min(to-minute,from));
  }else{
    to=now;
    from=Math.max(now-retention,Math.floor((now-minutes*minute)/minute)*minute);
  }
  const span=to-from;
  const step=!fixed&&Object.hasOwn(presets,requested)?{hour:1,day:10,week:60,month:360}[requested]:
    steps.find(v=>v*minute>=span/180)??1440;
  const interval=step*minute;
  const first=Math.floor((from+offset*minute)/interval);
  const start=first*interval-offset*minute;
  const size=Math.max(1,Math.ceil((to-start)/interval));
  const period=!fixed&&Object.hasOwn(presets,requested)?requested:minutes+"m";
  return {period,fixed,from,to,step,interval,first,start,size,minutes:Math.round(span/minute),query:fixed?"from="+from+"&to="+to:"period="+period};
}