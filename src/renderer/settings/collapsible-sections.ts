export function collapseSettingsSections(host: HTMLElement) {
  const items = [...host.children].filter((item): item is HTMLElement => item instanceof HTMLElement && item.tagName === 'SECTION');
  const disclosures = new Map<HTMLElement, HTMLDetailsElement>(), beforeSearch = new Map<HTMLElement, boolean>();
  for (const section of items) {
    const heading = section.querySelector<HTMLElement>(':scope > h3');
    if (!heading) throw new Error('Every General settings section needs a heading.');
    const disclosure = document.createElement('details'), summary = document.createElement('summary'), content = document.createElement('div');
    disclosure.className = 'settings-disclosure'; content.className = 'settings-section-content';
    section.classList.add('settings-collapsible'); section.setAttribute('aria-label', heading.textContent ?? '');
    summary.append(heading); content.append(...section.childNodes); disclosure.append(summary, content); section.append(disclosure);
    disclosures.set(section, disclosure);
    summary.onclick = () => requestAnimationFrame(() => {
      if (!disclosure.open || !section.isConnected) return;
      const body = host.closest<HTMLElement>('.dialog-body'); if (!body) return;
      const card = section.getBoundingClientRect(), viewport = body.getBoundingClientRect(), margin = 16;
      if (card.height > body.clientHeight - margin * 2 || card.top < viewport.top + margin) body.scrollTop += card.top - viewport.top - margin;
      else if (card.bottom > viewport.bottom - margin) body.scrollTop += card.bottom - viewport.bottom + margin;
    });
  }
  return {
    items,
    filter(section: HTMLElement, match: boolean, query: string): void {
      const disclosure = disclosures.get(section); if (!disclosure) return;
      if (query) {
        if (!beforeSearch.has(section)) beforeSearch.set(section, disclosure.open);
        disclosure.open = match;
      } else if (beforeSearch.has(section)) {
        disclosure.open = beforeSearch.get(section)!; beforeSearch.delete(section);
      }
    },
  };
}
