const node = <K extends keyof HTMLElementTagNameMap>(tag: K, cls = '', text = '') => {
  const element = document.createElement(tag); element.className = cls; element.textContent = text; return element;
};

export function matchesPanelSearch(text: string, query: string): boolean {
  const normalized = text.toLowerCase().replace(/\s+/g, ' ');
  return query.trim().toLowerCase().split(/\s+/).every(term => normalized.includes(term));
}

export function panelSearchText(item: HTMLElement): string {
  const copy = item.cloneNode(true) as HTMLElement;
  for (const control of copy.querySelectorAll('input,textarea,[role="status"],[role="alert"]')) control.remove();
  return `${item.getAttribute('aria-label') ?? ''} ${copy.textContent ?? ''}`;
}

export class PanelSearch {
  readonly element = node('div', 'panel-search');
  readonly input = node('input', 'input panel-search-input');
  private readonly clear = node('button', 'secondary panel-search-clear', 'Clear');
  private readonly status = node('p', 'panel-search-status');
  private items?: readonly HTMLElement[];

  constructor(private readonly options: { id: string; label: string; placeholder: string; controls: string; unit: string; emptyMessage: string; text?: (item: HTMLElement) => string; filtered?: (item: HTMLElement, match: boolean, query: string) => void }) {
    const controls = node('div', 'panel-search-controls');
    this.input.id = options.id; this.input.type = 'search'; this.input.placeholder = options.placeholder;
    this.input.setAttribute('aria-label', options.label); this.input.setAttribute('aria-controls', options.controls);
    this.status.id = `${options.id}-results`; this.status.setAttribute('role', 'status');
    this.status.setAttribute('aria-live', 'polite'); this.status.setAttribute('aria-atomic', 'true');
    this.input.setAttribute('aria-describedby', this.status.id);
    this.clear.type = 'button'; this.clear.hidden = true; this.clear.setAttribute('aria-label', `Clear ${options.label.toLowerCase()}`);
    controls.append(this.input, this.clear); this.element.append(controls, this.status);
    this.input.oninput = () => this.apply();
    this.input.addEventListener('search', () => this.apply());
    this.clear.onclick = () => { this.input.value = ''; this.apply(); this.input.focus(); };
  }

  refresh(items: readonly HTMLElement[]): void { this.items = items; this.apply(); }

  private apply(): void {
    const query = this.input.value.trim(); this.clear.hidden = !query;
    if (!this.items) return;
    let matches = 0;
    for (const item of this.items) {
      const match = matchesPanelSearch((this.options.text ?? panelSearchText)(item), query);
      item.classList.toggle('panel-search-hidden', !match); if (match) matches++;
      this.options.filtered?.(item, match, query);
    }
    this.status.textContent = !query ? '' : matches ? `${matches} of ${this.items.length} ${this.options.unit}` : this.options.emptyMessage;
  }
}
