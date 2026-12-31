import { ANNOTATION_MAX_HTML, ANNOTATION_MAX_SELECTOR, ANNOTATION_MAX_TARGETS,
  type AnnotationPickerSettings, type AnnotationTarget } from '../../shared/browser/browser-annotations.js';

export function annotationPicker(changed: (documentId: number, selection: AnnotationTarget[]) => void) {
  let settings: AnnotationPickerSettings = { documentId: 0, enabled: false, comments: [] };
  let selected: Element[] = [], hovered: Element | null = null, host: HTMLDivElement | undefined, shadow: ShadowRoot | undefined, frame = 0;
  let observer: MutationObserver | undefined;

  function selector(element: Element): string {
    const parts: string[] = [];
    for (let node: Element | null = element; node && parts.length < 64; node = node.parentElement) {
      if (node.id) {
        const id = `#${CSS.escape(node.id)}`;
        if (document.querySelectorAll(id).length === 1) { parts.unshift(id); break; }
      }
      const name = CSS.escape(node.localName), siblings = node.parentElement ? [...node.parentElement.children].filter(child => child.localName === node!.localName) : [node];
      parts.unshift(siblings.length > 1 ? `${name}:nth-of-type(${siblings.indexOf(node) + 1})` : name);
    }
    const value = parts.join(' > ');
    return value.length <= ANNOTATION_MAX_SELECTOR && document.querySelector(value) === element ? value : '';
  }

  function targets(): AnnotationTarget[] {
    selected = selected.filter(element => element.isConnected);
    return selected.map(element => ({ selector: selector(element), tag: element.localName,
      text: (element.textContent ?? '').replace(/\s+/g, ' ').trim().slice(0, 240), html: element.outerHTML.replace(host?.outerHTML ?? '', '').slice(0, ANNOTATION_MAX_HTML) })).filter(target => !!target.selector);
  }
  function publish() { changed(settings.documentId, targets()); schedule(); }
  function schedule() { if (!frame && settings.enabled) frame = requestAnimationFrame(draw); }

  function outline(rect: DOMRect, labels: string[], hover = false) {
    if (!rect.width || !rect.height || rect.bottom < 0 || rect.right < 0 || rect.top > innerHeight || rect.left > innerWidth) return;
    const box = document.createElement('div'); box.className = 'outline';
    box.style.cssText = `position:fixed;box-sizing:border-box;border:2px ${hover ? 'dashed #0ea5a0' : 'solid #7c6cf6'};background:${hover ? 'rgba(14,165,160,.05)' : 'rgba(124,108,246,.08)'};pointer-events:none;border-radius:3px;`;
    Object.assign(box.style, { left: `${rect.left}px`, top: `${rect.top}px`, width: `${rect.width}px`, height: `${rect.height}px` });
    const row = document.createElement('div');
    row.style.cssText = `position:absolute;left:0;top:${rect.top < 24 ? '2px' : '0'};transform:${rect.top < 24 ? 'none' : 'translateY(-100%)'};display:flex;flex-wrap:wrap;gap:4px;max-width:${Math.max(80, innerWidth - Math.max(0, rect.left) - 8)}px;`;
    for (const label of labels) {
      const badge = document.createElement('span'); badge.textContent = label;
      badge.style.cssText = `background:${hover ? '#067d79' : '#6554d4'};color:white;font:11px/1.4 system-ui,sans-serif;padding:2px 5px;border-radius:3px;white-space:nowrap;`;
      row.append(badge);
    }
    box.append(row); shadow!.append(box);
  }
  function draw() {
    frame = 0; if (!settings.enabled || !shadow) return;
    shadow.replaceChildren();
    for (const element of document.querySelectorAll('iframe, object, embed')) {
      const rect = element.getBoundingClientRect(); if (!rect.width || !rect.height) continue;
      const shield = document.createElement('div');
      shield.style.cssText = 'position:fixed;pointer-events:auto;background:transparent;';
      Object.assign(shield.style, { left: `${rect.left}px`, top: `${rect.top}px`, width: `${rect.width}px`, height: `${rect.height}px` });
      shadow.append(shield);
    }
    const boxes = new Map<string, { rect: DOMRect; labels: string[]; hover: boolean }>();
    const add = (element: Element, label: string, hover = false) => {
      if (!element.isConnected) return;
      const rect = element.getBoundingClientRect(), key = [rect.x, rect.y, rect.width, rect.height].map(value => Math.round(value * 2)).join(':');
      const box = boxes.get(key) ?? { rect, labels: [], hover };
      if (!box.labels.includes(label)) box.labels.push(label);
      box.hover = box.hover && hover; boxes.set(key, box);
    };
    for (const note of settings.comments) for (const value of note.selectors) {
      try { const element = document.querySelector(value); if (element && element !== host) add(element, `Comment ${note.number}`); } catch {  }
    }
    selected.forEach((element, index) => add(element, `Selected ${index + 1}`));
    if (hovered?.isConnected && !selected.includes(hovered)) add(hovered, 'Click to select', true);
    for (const box of boxes.values()) outline(box.rect, box.labels, box.hover);
  }
  function overlay() {
    if (host?.isConnected) return;
    host = document.createElement('div'); host.setAttribute('data-pikins-annotation-overlay', '');
    host.setAttribute('aria-hidden', 'true');
    host.style.cssText = 'all:initial!important;position:fixed!important;inset:0!important;pointer-events:none!important;z-index:2147483647!important;';
    shadow = host.attachShadow({ mode: 'closed' });
    document.documentElement.append(host);
    observer = new MutationObserver(records => {
      if (!records.some(record => record.target !== host)) return;
      if (selected.some(element => !element.isConnected)) publish(); else schedule();
    });
    observer.observe(document.documentElement, { childList: true, subtree: true, attributes: true, characterData: true });
  }
  function stop() {
    cancelAnimationFrame(frame); frame = 0; observer?.disconnect(); observer = undefined;
    host?.remove(); host = undefined; shadow = undefined; hovered = null;
  }
  function component(event: Event): Element | null {
    let element = event.target instanceof Element ? event.target : null;
    if (element === host && event instanceof MouseEvent) element = document.elementsFromPoint(event.clientX, event.clientY).find(item => item !== host) ?? null;
    if (!element || element === host || /^(script|style|head|meta|link|title)$/i.test(element.localName)) return null;
    return selected.find(item => item === element || item.contains(element)) ?? element;
  }

  window.addEventListener('pointermove', event => {
    if (!settings.enabled || !event.isTrusted) return;
    const element = component(event); if (element !== hovered) { hovered = element; schedule(); }
  }, true);
  for (const name of ['pointerdown', 'pointerup', 'mousedown', 'mouseup', 'dblclick', 'contextmenu']) window.addEventListener(name, event => {
    if (!settings.enabled || !event.isTrusted) return;
    event.preventDefault(); event.stopImmediatePropagation();
  }, true);
  window.addEventListener('click', event => {
    if (!settings.enabled || !event.isTrusted) return;
    event.preventDefault(); event.stopImmediatePropagation();
    const element = component(event); if (!element || !selector(element)) return;
    if (selected.includes(element)) selected = selected.filter(item => item !== element);
    else if (selected.length < ANNOTATION_MAX_TARGETS) selected = [...selected, element];
    publish();
  }, true);
  window.addEventListener('keydown', event => {
    if (!settings.enabled || !event.isTrusted) return;
    if (['Enter', ' ', 'Escape'].includes(event.key)) { event.preventDefault(); event.stopImmediatePropagation(); }
  }, true);
  window.addEventListener('scroll', schedule, true); window.addEventListener('resize', schedule);

  return {
    configure(next: AnnotationPickerSettings) {
      if (next.documentId !== settings.documentId) selected = [];
      const wasEnabled = settings.enabled; settings = next;
      if (next.enabled) { overlay(); schedule(); if (!wasEnabled) publish(); } else stop();
    },
    clear() { selected = []; publish(); },
    parent(index: number) {
      const element = selected[index]?.parentElement;
      if (element && selector(element)) { selected[index] = element; selected = [...new Set(selected)]; publish(); }
    },
  };
}
