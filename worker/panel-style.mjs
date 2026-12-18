// Демо: Хранит CSS панели для встраивания в страницу, которую возвращает Worker.
export const base = `
  :root{color-scheme:dark;--bg:#101117;--panel:#191b24;--line:#303340;--text:#f6f6fa;--muted:#acafbf;--peach:#ffb693;--mint:#75dfc1}
  *{box-sizing:border-box}
  body{margin:0;background:var(--bg);color:var(--text);font:16px/1.5 'Segoe UI Variable Text','Segoe UI',system-ui,sans-serif;font-variant-numeric:tabular-nums}
  h1,h2,p,form{margin:0}h1,h2{line-height:1.2;text-wrap:balance;letter-spacing:-.03em}
  h1{font-size:clamp(29px,3vw,36px);font-weight:650}h2{font-size:19px;font-weight:600}
  input,button,a,summary{font:inherit;color:inherit;-webkit-tap-highlight-color:transparent}
  button,a,summary{display:inline-flex;align-items:center;justify-content:center;gap:8px;cursor:pointer;touch-action:manipulation;text-decoration:none}
  input,button{background:transparent;border:1px solid #464957;border-radius:9px;padding:9px 13px;min-width:0}
  input{width:100%;background:#12131b;border-color:#606371}
  input::placeholder{color:#969aab;opacity:1}
  input:hover,button:hover{border-color:var(--muted)}
  :focus-visible{outline:2px solid var(--peach);outline-offset:4px}
  .brand{display:inline-flex;align-items:center;gap:12px;font-size:22px;font-weight:650;letter-spacing:-.04em;line-height:1.2}
  .mark{width:34px;height:34px;color:var(--peach)}
  .icon{width:19px;height:19px;flex:none;vertical-align:middle}
  small{font-size:13px;color:var(--muted)}.warn{color:#ffb7a7;font-size:14px}
`;

export const entrance = `
  main{display:grid;grid-template-columns:1fr 1fr;min-height:100vh;min-height:100svh}
  .scene{position:relative;min-height:480px;background:#10152c;margin:18px 0 18px 18px;border-radius:22px;overflow:hidden}
  .sky{position:absolute;inset:0;width:100%;height:100%}
  .scene .brand{position:absolute;top:clamp(24px,3.4vw,60px);left:clamp(24px,3.4vw,60px);font-size:26px;color:white;text-shadow:0 1px 8px #10152c33}
  .scene .mark{width:40px;height:40px}
  .gate{margin:auto;width:min(400px,80%);padding:52px 0}
  .gate h1{font-size:clamp(32px,3.2vw,42px);letter-spacing:-.045em}
  .gate p{color:var(--muted);margin-top:12px;text-wrap:pretty}
  .gate form{margin-top:36px}
  .gate label{font-weight:550;font-size:15px;display:block}
  .field{position:relative;margin-top:9px}
  .field .icon{position:absolute;top:50%;left:17px;transform:translateY(-50%);color:var(--muted);pointer-events:none}
  .field input{height:54px;padding-left:49px;background:#1b1d26;border-radius:11px}
  .field input:focus{border-color:var(--peach)}.field:focus-within .icon{color:var(--peach)}
  .field input[aria-invalid]{border-color:#ff968e}.gate .warn{display:block;margin-top:10px}
  .gate button{background:var(--peach);color:#291911;border:0;width:100%;font-weight:650;margin-top:20px;min-height:53px;border-radius:11px;gap:10px}
  .gate button:hover{background:#ffc7ab}.gate button:active{background:#ffa97e}
  .gate small{display:flex;justify-content:center;align-items:center;gap:7px;margin-top:23px;font-size:14px}
  .gate small .icon{width:16px;height:16px}
  @media(max-width:800px){
    main{grid-template-columns:1fr;grid-template-rows:clamp(164px,34svh,350px) auto}
    .scene{margin:10px 10px 0;min-height:0;border-radius:16px}
    .scene .brand{top:20px;left:20px;font-size:21px;gap:9px}.scene .mark{width:32px;height:32px}
    .gate{width:min(410px,100% - 48px);padding:36px 0;margin:0 auto}
    .gate form{margin-top:27px}
  }
  @media(max-aspect-ratio:3/4) and (max-width:800px){.gate{margin-block:auto;padding-bottom:clamp(32px,10svh,100px)}}
  @media(min-aspect-ratio:5/2), (max-width:800px) and (min-aspect-ratio:1/1){.scene .brand{background:#10152ccc;border-radius:12px;padding:8px 12px;left:14px;top:14px}}
`;

export const consoleStyle = `
  .wrap{width:min(1220px,92%);margin:auto}
  .row,footer,.actions,.controls,nav,#devices,.scale{display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap}
  .skip{position:absolute;left:12px;top:-100px;background:var(--bg);padding:12px}.skip:focus{top:12px}
  header{padding:19px 0;border-bottom:1px solid var(--line)}
  .intro{padding:30px 0 24px}.actions{gap:18px}
  button,nav a,summary{font-size:14px;font-weight:500;min-height:38px;line-height:1.3}
  button:hover,nav a:hover{background:#2d303c}button:active{background:#3a3e4f}
  header button{color:#d0d2df;border-color:transparent}
  #refresh .icon{color:var(--peach)}
  .board{display:grid;grid-template-columns:minmax(0,1fr) clamp(336px,32%,400px);gap:20px}
  .side{display:grid;align-content:start;min-width:0;gap:20px}
  .side:only-child{grid-column:1/-1;grid-template-columns:repeat(auto-fit,minmax(min(100%,330px),1fr))}
  section{min-width:0;background:var(--panel);border:1px solid var(--line);border-radius:18px;padding:22px}
  .overview{padding-bottom:0}.overview p{margin:20px 0;color:var(--muted)}
  .device-card{padding:17px 0}.device-card+.device-card{border-top:1px solid var(--line)}
  .device-card .row b{display:flex;align-items:center;gap:9px;font-size:17px;overflow-wrap:anywhere;min-width:0}
  .device-card .icon{color:var(--muted)}
  .state{display:inline-flex;align-items:center;gap:7px;font-size:13px;font-weight:500}
  .state::before,#legend span::before{content:"";width:7px;height:7px;background:currentColor;border-radius:50%;flex:none}
  .off{color:var(--muted)}.on{color:var(--mint)}
  .device-stats{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:8px;margin:12px 0 6px}
  .device-stats b{display:block;font-size:17px;font-weight:600;overflow-wrap:anywhere}
  .device-card>small{display:block}
  .tool-metrics{margin-top:10px;padding-top:8px;border-top:1px solid var(--line)}
  .tool-metrics summary{justify-content:flex-start;min-height:30px}
  .tool-row{display:grid;grid-template-columns:minmax(80px,.8fr) minmax(0,2fr);gap:8px;padding:7px 0;border-top:1px solid var(--line);font-size:12px}
  .tool-row code{color:var(--peach);overflow-wrap:anywhere}.tool-row span{color:var(--muted)}
  .quota-main{display:flex;align-items:baseline;gap:10px;flex-wrap:wrap;margin:12px 0 8px}
  .quota-main strong{font-size:32px;line-height:1.15;font-weight:600;letter-spacing:-.04em}
  .quota-main span{color:var(--muted);font-size:14px}
  .quota-forecast{font-size:13px;color:var(--muted)}
  .quota-track{height:7px;overflow:hidden;background:#383c4a;border-radius:10px;margin:14px 0}
  .quota-track span{display:block;height:100%;background:var(--peach);border-radius:inherit}
  .quota .row{gap:5px 10px}.quota .warn{margin-top:10px}
  #chart{display:flex;flex-direction:column;padding:24px 26px}
  #chart h2{font-size:22px}
  #devices,nav{border:1px solid var(--line);border-radius:10px;padding:3px;background:var(--bg);gap:3px;max-width:100%}
  #devices button,nav a{min-width:48px;padding:6px 13px;min-height:32px;color:#c5c8d5;border:0;border-radius:7px;overflow-wrap:anywhere}
  #devices [aria-pressed=true]{background:var(--peach);color:#281911;font-weight:650}
  nav [aria-current=page]{background:#343746;color:white}
  .controls{margin-top:24px}.scale{gap:6px}.scale button{font-size:20px;width:38px;height:38px;padding:0}
  .range-settings{margin-top:4px}summary{list-style:none;color:var(--muted);font-weight:400;font-size:13px}
  summary::-webkit-details-marker{display:none}summary:hover,[open] summary{color:var(--peach)}
  summary::after{content:"";border:solid currentColor;border-width:0 1.5px 1.5px 0;width:6px;height:6px;transform:rotate(45deg);margin-top:-3px}
  [open] summary::after{transform:rotate(225deg);margin-top:4px}
  .range-tools{display:grid;gap:10px;padding:12px 0 16px;border-bottom:1px solid var(--line)}
  .range-tools form{display:flex;align-items:end;gap:10px;flex-wrap:wrap;min-width:0}
  .range-tools label{flex:1 1 180px;min-width:0;max-width:240px;color:var(--muted);font-size:13px}
  .range-tools input{display:block;margin-top:5px;height:40px;font-size:14px;color:var(--text);padding:6px 8px}
  .range-tools button{color:var(--peach);height:40px}
  .plot{position:relative;flex:1 0 clamp(200px,30vh,340px);margin:16px 0 24px}
  canvas{display:block;position:absolute;inset:0;width:100%;height:100%;touch-action:pan-y;cursor:crosshair;user-select:none}
  #empty-chart{position:absolute;inset:0;margin:auto;pointer-events:none;text-align:center;width:fit-content;height:fit-content;max-width:78%;background:var(--panel);padding:8px;color:var(--muted)}
  #moment{font-size:15px;font-weight:550}
  [data-live]{min-height:34px;color:var(--peach);padding:5px 10px}
  #legend{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:10px;margin:14px 0}
  #legend button{display:grid;align-content:start;justify-content:stretch;gap:6px;padding:14px;text-align:left;background:#21242f;border-color:var(--line)}
  #legend button:hover{border-color:var(--tone)}
  #legend span{display:flex;align-items:center;gap:7px;color:#cdd0dd;font-size:13px;font-weight:400}
  #legend span::before{background:var(--tone);width:9px;height:9px}
  #legend b{color:var(--tone);font-size:clamp(18px,1.7vw,23px);letter-spacing:-.02em;font-weight:600;overflow-wrap:anywhere}
  #legend [aria-pressed=false]{background:transparent;text-decoration:line-through}
  #legend [aria-pressed=false] :is(span,b){color:var(--muted)}
  #legend [aria-pressed=false] span::before{background:transparent;box-shadow:inset 0 0 0 1px var(--tone)}
  footer{padding:20px 0 32px;gap:4px 16px}
  @media(min-width:1061px){
    .side:not(:only-child){grid-template-rows:1fr auto}
    .overview{display:flex;flex-direction:column}.device-grid{flex:1;display:grid;align-items:center}
    .device-card{display:grid;align-content:center;height:100%}
  }
  @media(min-width:1061px) and (max-height:850px){
    header{padding:12px 0}.intro{padding:20px 0}
    #chart{padding:20px 24px}.controls{margin-top:16px}.plot{margin:8px 0 16px;flex-basis:clamp(176px,26vh,220px)}
    #legend{margin:10px 0}#legend button{padding:10px 12px}
    footer{padding:14px 0}
  }
  @media(max-width:1060px){
    .board{grid-template-columns:minmax(0,1fr)}
    .side{grid-template-columns:1.1fr 1fr;align-items:start}
    .plot{flex-basis:260px}
  }
  @media(max-width:740px){
    .side{grid-template-columns:1fr}.board,.side{gap:14px}
    header{padding:14px 0}.brand{font-size:19px;gap:9px}.mark{width:30px;height:30px}
    header button{padding:6px}.intro{display:grid;grid-template-columns:1fr auto;padding:20px 0 16px;gap:6px}
    .actions{display:contents}#status{grid-area:2/1/3/3}
    #chart,section{padding:18px}.overview{padding-bottom:0}#chart h2{font-size:19px}
    #chart .row{gap:8px}.controls{margin-top:16px;gap:6px}
    .plot{flex-basis:215px;margin:10px 0 20px}
    .range-tools input{font-size:16px}.range-tools label{max-width:100%}
    #devices button,nav a{min-width:38px;padding:7px 9px;min-height:36px}
    #legend{gap:6px}#legend button{padding:10px 8px}
    #legend span{font-size:12px;gap:4px}#legend b{font-size:16px}
  }
  @media(max-width:540px){
    #legend{display:flex;flex-direction:column;gap:0;margin:8px 0 12px}
    #legend button{display:flex;justify-content:space-between;gap:10px;background:none;border:0;border-bottom:1px solid var(--line);border-radius:0;padding:10px 0}
    #legend button:hover{background:#21242f}#legend span{font-size:14px;gap:8px}
    #legend button b{text-align:right}
  }
  @media(max-width:420px){
    .wrap{width:calc(100% - 24px)}#chart,section{padding:14px}.overview{padding-bottom:0}
    nav{flex:1}nav a{padding:6px 3px;min-width:0;flex:1;font-size:13px}
    .scale{gap:4px}.scale button{width:34px}
    .device-stats b{font-size:15px}.device-stats small{font-size:12px}
  }
`;
