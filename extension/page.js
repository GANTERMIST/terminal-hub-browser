(() => {
  if (globalThis.myCodexBrowser14Installed) return;
  globalThis.myCodexBrowser14Installed = true;

  const pageChannel = 'my-codex-browser-page-1.4';
  const editable = '[contenteditable]:not([contenteditable="false"]), [role="textbox"]';
  const hidden = '[hidden], [aria-hidden="true"], [inert]';
  const sensitive = /password|passwd|passcode|secret|one-time-code|\botp\b|\bpin\b|api[\s_-]*key|token|cc-|credit[\s_-]*card|\bcard[\s_-]*(number|expiry)\b|\bcvv\b|\bcvc\b|парол|одноразов|код.{0,20}(смс|подтвержд)|номер.{0,10}карт/i;
  const fieldTypes = new Set(['text', 'search', 'email', 'tel', 'url']);
  const candidateSelector = 'a[href],button,input,textarea,select,summary,[role="button"],[role="link"]';
  let binding = null;
  let snapshot = null;

  function assert(condition, message) {
    if (!condition) throw new Error(message);
  }

  function compact(value, limit = 160) {
    return (value ?? '').replace(/[\u202A-\u202E\u2066-\u2069]/g, '').replace(/\s+/g, ' ').trim().slice(0, limit);
  }

  function publicUrl(value) {
    const url = new URL(value, location.href);
    if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) return null;
    return (url.origin + url.pathname).slice(0, 600);
  }

  function webRoots() {
    const roots=[document], seen=new Set(roots);
    for(let i=0;i<roots.length&&i<32;i++){
      const root=roots[i];
      for(const el of Array.from(root.querySelectorAll('*')).slice(0,12000)){
        if(roots.length>=32)break;
        let child=el.shadowRoot;
        if(!child&&['IFRAME','FRAME'].includes(el.tagName)){
          try { if(el.contentDocument?.location.origin===location.origin&&showing(el))child=el.contentDocument; }catch{}
        }
        if(child&&!seen.has(child)){seen.add(child);roots.push(child)}
      }
    }
    return roots;
  }

  function showing(element) {
    if(!element.isConnected)return false;
    try{
      let node=element;
      while(node){
        if(node.closest(hidden)||!node.checkVisibility({checkOpacity:true,checkVisibilityCSS:true}))return false;
        const root=node.getRootNode();
        node=root.host??node.ownerDocument.defaultView?.frameElement??null;
      }
      return true;
    }catch{return false}
  }

  function viewportPoint(element) {
    if(!showing(element))return null;
    const doc=element.ownerDocument,w=doc.defaultView,root=element.getRootNode();
    if(w!==window){
      const frame=w.frameElement;
      if(!frame||!viewportPoint(frame))return null;
    }
    for(const rect of element.getClientRects()){
      const left=Math.max(0,rect.left),top=Math.max(0,rect.top),right=Math.min(w.innerWidth,rect.right),bottom=Math.min(w.innerHeight,rect.bottom);
      if(right<=left||bottom<=top)continue;
      const x=(left+right)/2,y=(top+bottom)/2;
      const target=typeof root.elementFromPoint==='function'?root.elementFromPoint(x,y):doc.elementFromPoint(x,y);
      if(target&&(target===element||element.contains(target)))return target;
    }
    return null;
  }

  function labelOf(element) {
    const linked = element.getAttribute('aria-labelledby')?.split(/\s+/).slice(0, 5)
      .map((part) => element.ownerDocument.getElementById(part)?.innerText ?? '').join(' ');
    const labels = Array.from(element.labels ?? [], (label) => label.innerText).join(' ');
    const isField = element.tagName === 'INPUT' || element.tagName === 'TEXTAREA';
    return [element.getAttribute('aria-label'), linked, labels, isField ? '' : element.innerText,
      element.getAttribute('placeholder'), element.getAttribute('title'), element.getAttribute('name')]
      .map((value) => compact(value)).find(Boolean) || (isField ? 'Текстовое поле' : 'Элемент без подписи');
  }

  function describe(element, viewportOnly=true) {
    if(!(viewportOnly?viewportPoint(element):showing(element))||element.matches(':disabled,[aria-disabled="true"]')||element.closest(editable))return null;
    const label=labelOf(element);
    let kind='click',destination=null;
    const fieldHint=[element.name,element.id,element.autocomplete,element.getAttribute('placeholder'),label].join(' ');
    if(['INPUT','TEXTAREA','SELECT'].includes(element.tagName)){
      if(element.readOnly||sensitive.test(fieldHint))return null;
      if(element.tagName==='SELECT'){if(element.multiple)return null;kind='select'}
      else if(element.tagName==='INPUT'&&['checkbox','radio'].includes(element.type))kind='check';
      else if(element.tagName==='INPUT'&&element.type==='file'){
        if(location.protocol!=='https:')return null;
        if(element.form&&new URL(element.form.action,element.ownerDocument.location.href).origin!==location.origin)return null;
        kind='upload';
      }
      else if(element.tagName==='TEXTAREA'||fieldTypes.has(element.type))kind='fill';
      else return null;
    }else if(element.tagName==='A'){
      destination=element.href;
      if(element.hasAttribute('download'))kind='download';
    }else if(element.tagName==='BUTTON'&&element.form&&element.type==='submit'){
      destination=element.hasAttribute('formaction')?element.formAction:element.form.action;
    }
    const visibleDestination=destination?publicUrl(destination):null;
    if(destination&&!visibleDestination)return null;
    const signature=JSON.stringify([kind,label,destination,element.getAttribute('type'),element.getAttribute('target'),element.getAttribute('formtarget'),element.getAttribute('formmethod'),element.form?.target,element.form?.method,element.form?.action,element.ownerDocument.location.href]);
    return {kind,label,destination:visibleDestination,signature};
  }

  function collectText({viewportOnly,nodeLimit,charLimit}) {
    const excluded='script,style,noscript,template,input,textarea,select,option,'+editable;
    const pieces=[];
    let remaining=charLimit,visited=0,truncated=false;
    outer: for(const root of webRoots()){
      const doc=root.nodeType===9?root:root.ownerDocument;
      const w=doc.defaultView;
      const start=root.nodeType===9?root.body:root;
      if(!start)continue;
      if(w!==window&&viewportOnly&&!viewportPoint(w.frameElement))continue;
      const walker=doc.createTreeWalker(start,NodeFilter.SHOW_TEXT),range=doc.createRange();
      for(let node;(node=walker.nextNode());){
        if(++visited>nodeLimit){truncated=true;break outer}
        const parent=node.parentElement,text=compact(node.nodeValue,charLimit+1);
        if(!text||!parent||parent.closest(excluded)||!showing(parent))continue;
        range.selectNodeContents(node);
        const rect=range.getBoundingClientRect();
        if(!rect.width||!rect.height)continue;
        if(viewportOnly&&(rect.bottom<=0||rect.right<=0||rect.top>=w.innerHeight||rect.left>=w.innerWidth))continue;
        const available=remaining-(pieces.length?1:0);
        if(available>0)pieces.push(text.slice(0,available));
        if(text.length>available){truncated=true;break outer}
        remaining=available-text.length;
      }
    }
    return {text:pieces.join('\n'),truncated};
  }

  function findText(text, query, offset) {
    const expression = query.trim().split(/\s+/).map((word) => word.replace(/[.*+?^$(){}|[\]\\]/g, '\\$&')).join('\\s+');
    const pattern = new RegExp(expression, 'giu');
    pattern.lastIndex = offset;
    const matches = [];
    while (matches.length < 12) {
      const match = pattern.exec(text);
      if (!match) return { matches, next_offset: null };
      matches.push({
        offset: match.index,
        text: text.slice(Math.max(0, match.index - 160), pattern.lastIndex + 160),
      });
    }
    const next = pattern.lastIndex;
    return { matches, next_offset: pattern.test(text) ? next : null };
  }

  function readPage({ query, offset = 0 }) {
    const { text, truncated } = collectText({ viewportOnly: false, nodeLimit: 18_000, charLimit: 240_000 });
    const info = { title: compact(document.title), url: publicUrl(location.href), truncated };
    if (query) return { ...info, ...findText(text, query, offset) };
    let end = Math.min(text.length, offset + 8000);
    if (end < text.length) {
      const lineBreak = text.lastIndexOf('\n', end - 1);
      if (lineBreak >= offset + 4000) end = lineBreak + 1;
      else if (/[\uD800-\uDBFF]/.test(text[end - 1])) end -= 1;
    }
    return { ...info, text: text.slice(offset, end), next_offset: end < text.length ? end : null };
  }

  function takeSnapshot(id) {
    const elements = [];
    const refs = new Map();
    const nodes = webRoots().flatMap(root=>Array.from(root.querySelectorAll(candidateSelector)).slice(0,1800));
    for (let index = 0; index < Math.min(nodes.length, 1800) && elements.length < 36; index += 1) {
      const element = nodes[index];
      const preview = describe(element);
      if (!preview) continue;
      const ref = 'e' + (elements.length + 1);
      refs.set(ref, { element, signature: preview.signature });
      const data={ref,label:preview.label,action:preview.kind,destination:preview.destination};
      if(preview.kind==='select')data.options=Array.from(element.options).filter(o=>!o.disabled).slice(0,30).map(o=>compact(o.label,100));
      if(preview.kind==='check')data.checked=element.checked;
      if(preview.kind==='upload')data.accept=compact(element.accept,200);
      elements.push(data);
    }
    snapshot = { id, refs };
    const { text, truncated } = collectText({ viewportOnly: true, nodeLimit: 4500, charLimit: 9000 });
    return { snapshot_id: snapshot.id, title: compact(document.title), url: publicUrl(location.href), text, text_truncated: truncated,
      elements, scroll_y: Math.round(scrollY), viewport_height: innerHeight };
  }

  function emit(element,type) {
    element.dispatchEvent(new element.ownerDocument.defaultView.Event(type,{bubbles:true,composed:true}));
  }

  function act(kind,params,until) {
    assert(snapshot?.id===params.snapshot_id,'Snapshot expired. Obtain a fresh browser_snapshot.');
    const saved=snapshot.refs.get(params.ref);
    const el=saved?.element, preview=el&&describe(el);
    const compatible=kind==='press'?preview&&['click','fill','select','check'].includes(preview.kind):
      kind==='download_link'?preview&&['click','download'].includes(preview.kind)&&el.tagName==='A':preview?.kind===kind;
    assert(compatible&&preview.signature===saved.signature,'Control changed or is not visible. Obtain a fresh snapshot.');
    assert(Date.now()<until,'Command expired.');
    snapshot=null;
    const w=el.ownerDocument.defaultView;
    if(kind==='click')el.click();
    else if(kind==='fill'){
      const proto=el.tagName==='TEXTAREA'?w.HTMLTextAreaElement.prototype:w.HTMLInputElement.prototype;
      Object.getOwnPropertyDescriptor(proto,'value').set.call(el,params.text);
      emit(el,'input');
    }else if(kind==='select'){
      const matches=Array.from(el.options).filter(o=>!o.disabled&&!o.closest('optgroup[disabled]')&&(o.label===params.option||o.value===params.option));
      assert(matches.length===1,'Option must match exactly one enabled option.');
      el.selectedIndex=matches[0].index;emit(el,'input');emit(el,'change');
    }else if(kind==='check'){
      assert(el.type!=='radio'||params.checked===true,'A radio option can only be selected.');
      if(el.checked!==params.checked)el.click();
      assert(el.checked===params.checked,'Control did not change as requested.');
    }else if(kind==='press'){
      assert(['ArrowDown','ArrowUp','ArrowLeft','ArrowRight','Escape','Home','End','PageDown','PageUp'].includes(params.key),'Unsupported key.');
      el.focus({preventScroll:true});
      el.dispatchEvent(new w.KeyboardEvent('keydown',{key:params.key,bubbles:true,composed:true,cancelable:true}));
      el.dispatchEvent(new w.KeyboardEvent('keyup',{key:params.key,bubbles:true,composed:true}));
      return {status:'event_dispatched',label:preview.label};
    }else if(kind==='download_link'){
      const url=new URL(el.href,el.ownerDocument.location.href);
      assert(url.protocol==='https:'&&url.origin===location.origin&&!url.username&&!url.password,'Only same-origin HTTPS downloads are supported.');
      return {url:url.href};
    }else if(kind==='upload'){
      const f=params.file;
      assert(f&&location.protocol==='https:'&&f.origin===location.origin&&el.ownerDocument.location.origin===location.origin,'File permission does not match this page.');
      assert(!el.form||new URL(el.form.action,el.ownerDocument.location.href).origin===location.origin,'Cross-origin upload form is not permitted.');
      assert(typeof f.name==='string'&&Number.isSafeInteger(f.size)&&f.size>=0&&f.size<=5*1024*1024,'Invalid file.');
      const raw=atob(f.base64);
      assert(raw.length===f.size,'File length mismatch.');
      const bytes=Uint8Array.from(raw,c=>c.charCodeAt(0));
      const transfer=new w.DataTransfer();
      transfer.items.add(new w.File([bytes],f.name,{type:f.type}));
      assert(Date.now()<until,'Command expired.');
      el.files=transfer.files;
      emit(el,'input');emit(el,'change');
      return {status:'attached',filename:f.name,size:f.size,label:preview.label};
    }
    return {status:'executed',label:preview.label};
  }

  function findControls(params){
    const query=params.query.trim().toLocaleLowerCase();
    const matches=[];
    for(const root of webRoots()){
      for(const element of Array.from(root.querySelectorAll(candidateSelector)).slice(0,1800)){
        const d=describe(element,false);
        if(d&&d.label.toLocaleLowerCase().includes(query)){
          matches.push({element,label:d.label,action:d.kind,visible:Boolean(viewportPoint(element))});
          if(matches.length>=40)break;
        }
      }
      if(matches.length>=40)break;
    }
    if(params.reveal&&matches.length===1){
      matches[0].element.scrollIntoView({block:'center',inline:'nearest',behavior:'instant'});
      snapshot=null;
    }
    return {matches:matches.map(({element,...item})=>item),revealed:params.reveal===true&&matches.length===1};
  }

  function extractTables(params){
    const tables=webRoots().flatMap(root=>Array.from(root.querySelectorAll('table')).filter(showing)).slice(0,100);
    if(!params.table)return {tables:tables.map((table,i)=>({table:i+1,rows:table.rows.length,caption:compact(table.caption?.innerText??'',120)}))};
    const table=tables[params.table-1];
    assert(table,'Table not found.');
    const offset=params.offset??0,limit=params.limit??30;
    return {table:params.table,rows:Array.from(table.rows).slice(offset,offset+limit).filter(showing).map(row=>Array.from(row.cells).filter(showing).slice(0,30).map(c=>compact(c.innerText,300))),next_offset:offset+limit<table.rows.length?offset+limit:null};
  }

  function run(message) {
    assert(Date.now() < message.until, 'Время команды истекло.');
    assert(location.href === message.href, 'Адрес вкладки изменился. Получите новый снимок.');
    if (message.operation === 'bind') {
      binding = { id: message.grantId, href: message.href };
      snapshot = null;
      return { bound: true };
    }
    assert(binding?.id === message.grantId && binding.href === location.href, 'Доступ к этому документу завершён.');
    if (message.operation === 'snapshot') return takeSnapshot(message.snapshotId);
    if (message.operation === 'read') return readPage(message.params);
    if (['click','fill','select','check','press','upload','download_link'].includes(message.operation)) return act(message.operation,message.params,message.until);
    if (message.operation === 'find') return findControls(message.params);
    if (message.operation === 'extract') return extractTables(message.params);
    if (message.operation === 'scroll') {
      window.scrollBy({ top: Math.round(innerHeight * 0.8) * (message.params.direction === 'up' ? -1 : 1), behavior: 'instant' });
      snapshot = null;
      return { scroll_y: Math.round(scrollY) };
    }
    throw new Error('Действие на странице не поддерживается.');
  }

  chrome.runtime.onMessage.addListener((message, sender, respond) => {
    if (sender.id !== chrome.runtime.id || sender.url !== chrome.runtime.getURL('worker.js') || message?.channel !== pageChannel) return false;
    try {
      respond({ ok: true, data: run(message) });
    } catch (error) {
      respond({ ok: false, error: error.message });
    }
    return false;
  });
})();
