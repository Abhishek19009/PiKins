import { notebookIdFromLink } from '../../../shared/integrations/marimo/marimo.js';
let open: (id: string) => void = () => {};
const names = new Map<string, string>();
export function configureNotebookLinks(handler: (id: string) => void): void { open = handler; }
export function setNotebookNames(items: readonly { id: string; name: string }[]): void {
  names.clear(); for (const item of items) names.set(item.id, item.name);
  for (const chip of document.querySelectorAll<HTMLButtonElement>('.marimo-link[data-notebook-id]')) if (chip.dataset.autoLabel === 'true') chip.querySelector('.marimo-link-name')!.textContent = names.get(chip.dataset.notebookId!) ?? 'Marimo notebook';
}
export function marimoIcon(): HTMLImageElement { const image = document.createElement('img'); image.src = './assets/marimo/icon.svg'; image.alt = ''; image.className = 'marimo-icon'; image.setAttribute('aria-hidden', 'true'); return image; }
function chip(id: string, label?: string): HTMLButtonElement {
  const button = document.createElement('button'); button.type = 'button'; button.className = 'marimo-link'; button.dataset.notebookId = id;
  const auto = !label || !!notebookIdFromLink(label); button.dataset.autoLabel = String(auto);
  const name = document.createElement('span'); name.className = 'marimo-link-name'; name.textContent = auto ? names.get(id) ?? 'Marimo notebook' : label!.slice(0,120);
  button.append(marimoIcon(), name); button.title = 'Open interactive Marimo notebook'; button.onclick = () => open(id); return button;
}
export function decorateNotebookLinks(box: HTMLElement): void {
  for (const link of box.querySelectorAll<HTMLAnchorElement>('a')) { const id = notebookIdFromLink(link.getAttribute('href') ?? ''); if (id) link.replaceWith(chip(id, link.textContent ?? undefined)); }
  const walker = document.createTreeWalker(box, NodeFilter.SHOW_TEXT), texts: Text[] = [];
  while (walker.nextNode()) if (!walker.currentNode.parentElement?.closest('pre,code,a,button,textarea')) texts.push(walker.currentNode as Text);
  const pattern = /pikins-marimo:\/\/notebook\/[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}(?![a-zA-Z0-9\/?#])/g;
  for (const text of texts) {
    let cursor = 0; const fragment = document.createDocumentFragment();
    for (const match of text.data.matchAll(pattern)) { const id = notebookIdFromLink(match[0]); if (!id) continue; fragment.append(document.createTextNode(text.data.slice(cursor, match.index)), chip(id)); cursor = match.index! + match[0].length; }
    if (cursor) { fragment.append(document.createTextNode(text.data.slice(cursor))); text.replaceWith(fragment); }
  }
}
