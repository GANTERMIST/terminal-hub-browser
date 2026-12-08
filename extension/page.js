(() => {
  if (globalThis.myCodexBrowser13Installed) return;
  globalThis.myCodexBrowser13Installed = true;

  const pageChannel = 'my-codex-browser-page-1.3';
  const editable = '[contenteditable]:not([contenteditable="false"]), [role="textbox"]';
  const hidden = '[hidden], [aria-hidden="true"], [inert]';
  const sensitive = /password|passwd|passcode|secret|one-time-code|\botp\b|\bpin\b|api[\s_-]*key|token|cc-|credit[\s_-]*card|\bcard[\s_-]*(number|expiry)\b|\bcvv\b|\bcvc\b|парол|одноразов|код.{0,20}(смс|подтвержд)|номер.{0,10}карт/i;
  const fieldTypes = new Set(['text', 'search', 'email', 'tel', 'url']);
  const candidateSelector = 'a[href],button,input,textarea,summary,[role="button"],[role="link"]';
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

  function showing(element) {
    return !element.closest(hidden) && element.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true });
  }

  function viewportPoint(element) {
    if (!element.isConnected || !showing(element)) return null;
    for (const rect of element.getClientRects()) {
      const left = Math.max(0, rect.left);
      const top = Math.max(0, rect.top);
      const right = Math.min(innerWidth, rect.right);
      const bottom = Math.min(innerHeight, rect.bottom);
      if (right <= left || bottom <= top) continue;
      const target = document.elementFromPoint((left + right) / 2, (top + bottom) / 2);
      if (target && element.contains(target)) return target;
    }
    return null;
  }

  function labelOf(element) {
    const linked = element.getAttribute('aria-labelledby')?.split(/\s+/).slice(0, 5)
      .map((part) => document.getElementById(part)?.innerText ?? '').join(' ');
    const labels = Array.from(element.labels ?? [], (label) => label.innerText).join(' ');
    const isField = element instanceof HTMLInputElement || element instanceof HTMLTextAreaElement;
    return [element.getAttribute('aria-label'), linked, labels, isField ? '' : element.innerText,
      element.getAttribute('placeholder'), element.getAttribute('title'), element.getAttribute('name')]
      .map((value) => compact(value)).find(Boolean) || (isField ? 'Текстовое поле' : 'Элемент без подписи');
  }

  function describe(element) {
    if (!viewportPoint(element) || element.matches(':disabled,[aria-disabled="true"]') || element.closest(editable)) return null;
    const label = labelOf(element);
    let kind = 'click';
    let destination = null;
    if (element instanceof HTMLInputElement || element instanceof HTMLTextAreaElement) {
      const fieldHint = [element.name, element.id, element.autocomplete, element.getAttribute('placeholder'), label].join(' ');
      if (element.readOnly || sensitive.test(fieldHint) || (element instanceof HTMLInputElement && !fieldTypes.has(element.type))) return null;
      kind = 'fill';
    } else if (element instanceof HTMLAnchorElement) {
      if (element.hasAttribute('download')) return null;
      destination = element.href;
    } else if (element instanceof HTMLButtonElement && element.form && element.type === 'submit') {
      destination = element.hasAttribute('formaction') ? element.formAction : element.form.action;
    }
    const visibleDestination = destination ? publicUrl(destination) : null;
    if (destination && !visibleDestination) return null;
    const signature = JSON.stringify([kind, label, destination, element.getAttribute('type'), element.getAttribute('target'),
      element.getAttribute('formtarget'), element.getAttribute('formmethod'), element.form?.target, element.form?.method]);
    return { kind, label, destination: visibleDestination, signature };
  }

  function collectText({ viewportOnly, nodeLimit, charLimit }) {
    if (!document.body) return { text: '', truncated: false };
    const excluded = 'script,style,noscript,template,input,textarea,select,option,' + editable;
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    const range = document.createRange();
    const pieces = [];
    let remaining = charLimit;
    let truncated = false;
    for (let visited = 0; ; visited += 1) {
      const node = walker.nextNode();
      if (!node) break;
      if (visited === nodeLimit) {
        truncated = true;
        break;
      }
      const parent = node.parentElement;
      const text = compact(node.nodeValue, charLimit + 1);
      if (!text || !parent || parent.closest(excluded) || !showing(parent)) continue;
      range.selectNodeContents(node);
      const rect = range.getBoundingClientRect();
      if (!rect.width || !rect.height) continue;
      if (viewportOnly && (rect.bottom <= 0 || rect.right <= 0 || rect.top >= innerHeight || rect.left >= innerWidth)) continue;
      const available = remaining - (pieces.length ? 1 : 0);
      if (available > 0) pieces.push(text.slice(0, available));
      if (text.length > available) {
        truncated = true;
        break;
      }
      remaining = available - text.length;
    }
    return { text: pieces.join('\n'), truncated };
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
    const nodes = document.querySelectorAll(candidateSelector);
    for (let index = 0; index < Math.min(nodes.length, 1800) && elements.length < 36; index += 1) {
      const element = nodes[index];
      const preview = describe(element);
      if (!preview) continue;
      const ref = 'e' + (elements.length + 1);
      refs.set(ref, { element, signature: preview.signature });
      elements.push({ ref, label: preview.label, action: preview.kind, destination: preview.destination });
    }
    snapshot = { id, refs };
    const { text, truncated } = collectText({ viewportOnly: true, nodeLimit: 4500, charLimit: 9000 });
    return { snapshot_id: snapshot.id, title: compact(document.title), url: publicUrl(location.href), text, text_truncated: truncated,
      elements, scroll_y: Math.round(scrollY), viewport_height: innerHeight };
  }

  function act(kind, params, until) {
    assert(snapshot?.id === params.snapshot_id, 'Снимок устарел. Получите свежий browser_snapshot.');
    const saved = snapshot.refs.get(params.ref);
    const preview = saved && describe(saved.element);
    assert(preview?.kind === kind && preview.signature === saved.signature, 'Элемент изменился или больше не виден. Получите новый снимок.');
    assert(Date.now() < until, 'Время команды истекло.');
    snapshot = null;
    if (kind === 'click') saved.element.click();
    else {
      const prototype = saved.element instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
      Object.getOwnPropertyDescriptor(prototype, 'value').set.call(saved.element, params.text);
      saved.element.dispatchEvent(new Event('input', { bubbles: true, composed: true }));
    }
    return { status: 'executed', label: preview.label };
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
    if (message.operation === 'click' || message.operation === 'fill') return act(message.operation, message.params, message.until);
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
