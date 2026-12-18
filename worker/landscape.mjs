// Демо: Формирует декоративный SVG для панели. Не связан с очередью или выполнением команд.
// Пейзаж собирается один раз при загрузке модуля.
// Демо: Этот блок работы вызывается отдельно, без входных параметров. Для работы обращается к «repeat», «forest». Ответ передаётся туда, откуда вызвали функцию.
function landscape() {
  let seed = 43;
  // Демо: Этот блок работы вызывается отдельно, без входных параметров. Ответ передаётся туда, откуда вызвали функцию.
  const random = () => (seed = seed * 16807 % 2147483647) / 2147483647;
  // Демо: На вход получает «n», «fn». Для работы обращается к «Array.from». Ответ передаётся туда, откуда вызвали функцию.
  const repeat = (n, fn) => Array.from({length:n}, (_,i) => fn(i)).join("");
  // Демо: На вход получает «base», «step», «size», «tone». Для работы обращается к «repeat», «Math.floor». Ответ передаётся туда, откуда вызвали функцию.
  function forest(base, step, size, tone) {
    const points = base.map(([x,y]) => x+","+y).join(" ");
    let next = 1;
    return `<g fill="${tone}"><polygon points="${points} 1200,1000 0,1000"/>${repeat(Math.floor(1200/step), i => {
      const x = Math.round((i+random()*.75)*step);
      while (x>base[next][0]) next++;
      const [a,b] = base[next-1], [c,d] = base[next];
      const y = Math.round(b+(x-a)*(d-b)/(c-a))+2;
      const h = Math.round((.3+random()*.8)*size);
      return `<use href="#pine" transform="translate(${x} ${y}) scale(${h/100})"/>`;
    })}</g>`;
  }
  return `<svg class="sky" aria-hidden="true" viewBox="210 0 860 1000" preserveAspectRatio="xMidYMid slice" xmlns="http://www.w3.org/2000/svg">
    <defs>
      <linearGradient id="dusk" x2="0" y2="1">
        <stop stop-color="#10152c"/><stop offset=".31" stop-color="#303968"/>
        <stop offset=".48" stop-color="#886eb0"/><stop offset=".61" stop-color="#f29697"/><stop offset=".73" stop-color="#ffc68f"/>
      </linearGradient>
      <radialGradient id="glow"><stop stop-color="#ff9c67" stop-opacity=".92"/><stop offset=".56" stop-color="#ff8a7e" stop-opacity=".32"/><stop offset="1" stop-color="#ffa08e" stop-opacity="0"/></radialGradient>
      <linearGradient id="sun" x2="0" y2="1"><stop stop-color="#fff2cb"/><stop offset="1" stop-color="#ff996e"/></linearGradient>
      <linearGradient id="rock" x2=".16" y2="1"><stop stop-color="#54487f"/><stop offset="1" stop-color="#9b719c"/></linearGradient>
      <linearGradient id="shade" x2="0" y2="1"><stop stop-color="#363466"/><stop offset="1" stop-color="#705682"/></linearGradient>
      <path id="pine" d="M0 -100l-6 26 3 -2 -7 19 5 -3 -9 21 7 -4 -10 23 9 -3 -12 21 18 -3v10h4v-10l18 3 -12 -21 9 3 -10 -23 7 4 -9 -21 5 3 -7 -19 3 2Z"/>
      <path id="star" d="M0 -6 1 -1 5 0 1 1 0 6 -1 1 -5 0 -1 -1Z"/>
    </defs>
    <path fill="url(#dusk)" d="M0 0h1200v1000H0z"/>
    <circle fill="url(#glow)" cx="600" cy="565" r="410"/>
    <g fill="#fff4eb">${repeat(82,()=>`<circle cx="${Math.floor(random()*1200)}" cy="${Math.floor(random()*440)}" r="${(.5+random()*1.2).toFixed(1)}" opacity="${(.25+random()*.65).toFixed(2)}"/>`)}
      <use href="#star" x="431" y="216"/><use href="#star" x="1020" y="296"/><use href="#star" x="690" y="136"/>
    </g>
    <circle cx="571" cy="522" r="157" fill="url(#sun)"/>
    <g fill="#ffd3bf" opacity=".48"><path d="M130 507l276 -7 143 5 -150 4zM302 516l165 -3 49 2zM660 483l150 -8 176 2 -255 8zM675 495l155 -4 39 3zM885 433l211 -12 104 3v6z"/></g>
    <path fill="#b97d99" d="M0 635l220 -100 93 16 32 -8 111 47 60 -15 53 14 80 -38 34 5 70 -39 66 20 130 -62 66 5 185 -85v605H0Z"/>
    <path fill="url(#rock)" d="M0 596l85 -27 165 29 145 -66 39 16 22 -6 43 34 21 4 35 28 61 8 114 -42 52 7 79 -46 111 21 70 -65 34 -12 35 -44 89 -42v607H0Z"/>
    <path fill="#ec9e9d" opacity=".64" d="M395 532l39 16 22 -6 43 34 21 4 35 28 -59 -14 -66 -36 20 23zM1042 491l34 -12 35 -44 89 -42 -62 46 -35 45 -107 55z"/>
    <path fill="url(#shade)" d="M0 442l168 42 98 85 30 6 60 35 43 -8 126 62 46 -5 84 -32 59 3 105 -53 61 23 80 -46 41 1 84 -54 115 -20v519H0Z"/>
    <path fill="#292851" d="M0 590l155 -18 204 91 85 2 107 42 110 -17 78 -29 87 16 92 -36 94 -48 46 3 142 -71v475H0Z"/>
    <g fill="none" stroke="#ffe2cb" stroke-opacity=".32" stroke-width="1.4">
      ${[55,92,138,194].map(r=>`<circle cx="843" cy="321" r="${r}"/>`).join("")}
    </g>
    <g fill="none" stroke="#1d203e" stroke-linejoin="round">
      <path stroke-width="1.3" d="M843 422L675 680M843 429l182 209M843 404l-74 233M843 404l79 229"/>
      <path stroke-width="4.5" d="M811 639l23 -197v-61h18v61l24 197M843 382v-62M829 492h29m-34 41h39m-44 46h49"/>
      <path stroke-width="3" d="M834 383l18 29 -18 30 24 50 -34 41 44 46 -55 54M852 383l-18 29 18 30 -23 50 34 41 -44 46 55 54M843 383v253M826 400h34m-42 63h50M825 460v-27m36 27v-27"/>
      <path stroke-width="5" d="M819 453v-19m48 19v-19m-36 -70h24"/>
      <path stroke-width="2" d="M811 465v-10h64v10h-64M826 401v-9h34v9M835 364v-19m16 19v-15"/>
    </g>
    <circle cx="843" cy="321" r="31" fill="url(#glow)"/><circle cx="843" cy="321" r="6" fill="#ff9665"/><circle cx="843" cy="321" r="3.6" fill="#fff9d9"/>
    <path fill="#181d3b" d="M887 641v-37h8v-15h36v15h11v37zM878 608l18 -11h39l16 11z"/>
    <path stroke="#ffbd82" stroke-width="6" d="M899 615h10m5 0h6m5 0h6"/>
    ${forest([[0,560],[280,672],[490,755],[590,732],[736,656],[813,623],[866,628],[948,627],[1070,663],[1200,600]],10,21,'#181d3b')}
    <path fill="#10162d" d="M0 660l490 170 145 -67 86 -11 59 -26 167 -19 114 -49 139 -34v376H0Z"/>
    ${forest([[0,660],[390,795],[563,851],[712,790],[896,758],[1019,704],[1200,623]],15,89,'#10162d')}
    ${forest([[0,702],[220,779],[370,823],[650,939],[740,890],[870,855],[979,800],[1200,760]],27,181,'#0b1020')}
  </svg>`;
}
export const scenery = landscape();
