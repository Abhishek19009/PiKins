import type { SidebarOrganization } from '../../shared/agents/bot-collections.js';
const TYPE = 'application/x-pikins-bot';
interface Actions {
  sidebar(): SidebarOrganization;
  filtered(): boolean;
  changed(): void;
  selected(botId: string): string[];
  move(botIds: string[], sectionId: string, beforeBotId: string | null): Promise<unknown>;
  error(error: unknown): void;
}
interface Gesture { row: HTMLButtonElement; id: string; ids: string[]; }
interface Point { clientX: number; clientY: number; }

export class SidebarDrag {
  private pressed?: Gesture;
  private drag?: Gesture;
  private bound = new WeakSet<HTMLButtonElement>();
  private clickUntil = 0;
  private revealFrame = 0;
  private renderFrame = 0;
  private scrollFrame = 0;
  private point?: Point;
  get active(): boolean { return !!this.drag; }
  get holding(): boolean { return !!this.pressed || this.active; }
  constructor(private list: HTMLElement, private actions: Actions) {
    list.addEventListener('dragover', this.over);
    list.addEventListener('drop', this.drop);
    list.addEventListener('dragleave', this.leave);
    window.addEventListener('pointerup', this.release, true);
    window.addEventListener('pointercancel', this.release, true);
    window.addEventListener('dragend', this.end, true);
    window.addEventListener('dragover', this.outside, true);
    window.addEventListener('keydown', this.escape, true);
    window.addEventListener('blur', this.cancel);
    document.addEventListener('visibilitychange', this.visibility);
  }
  bindRow(row: HTMLButtonElement, id: string): void {
    row.draggable = !this.actions.filtered();
    if (this.bound.has(row)) return;
    this.bound.add(row);
    row.onpointerdown = event => {
      if (event.button === 0 && !this.active && !this.actions.filtered()) this.pressed = this.gesture(row, id);
    };
    row.ondragstart = event => {
      if (this.actions.filtered() || !event.dataTransfer || !row.isConnected || !row.getClientRects().length || document.hidden) { event.preventDefault(); this.finish(); return; }
      this.drag = this.pressed?.row === row ? this.pressed : this.gesture(row, id);
      this.pressed = undefined;
      try {
        event.dataTransfer.setData(TYPE, this.drag.id); event.dataTransfer.effectAllowed = 'move';
        const rect = row.getBoundingClientRect();
        event.dataTransfer.setDragImage(row, Math.max(0, event.clientX - rect.left), Math.max(0, event.clientY - rect.top));
      } catch (error) { event.preventDefault(); this.finish(); this.actions.error(error); return; }
      this.revealFrame = requestAnimationFrame(() => {
        this.revealFrame = 0; if (!this.drag) return;
        this.list.classList.add('sidebar-dragging');
        for (const item of this.rows()) item.classList.toggle('bot-dragging', this.drag.ids.includes(item.dataset.botId!));
      });
    };
  }
  suppressClick(): boolean { return this.active || Date.now() < this.clickUntil; }
  reorder(event: KeyboardEvent, id: string): void {
    if (this.holding || !event.altKey || !['ArrowUp', 'ArrowDown'].includes(event.key) || this.actions.filtered()) return;
    const sidebar = this.actions.sidebar(), pinned = sidebar.pinned.includes(id), collection = sidebar.collections.find(item => item.botIds.includes(id));
    if (!pinned && !collection) return;
    event.preventDefault();
    const ids = pinned ? sidebar.pinned : collection!.botIds.filter(botId => !sidebar.pinned.includes(botId)), index = ids.indexOf(id), next = index + (event.key === 'ArrowUp' ? -1 : 1);
    if (next < 0 || next >= ids.length) return;
    const others = ids.filter(botId => botId !== id);
    this.move([id], pinned ? 'pinned' : collection!.id, others[next] ?? null);
  }
  private gesture(row: HTMLButtonElement, id: string): Gesture {
    const ids = [...new Set(this.actions.selected(id))];
    return { row, id, ids: ids.includes(id) ? ids : [id] };
  }
  private valid(event: DragEvent): boolean { return this.active && !this.actions.filtered() && !!event.dataTransfer?.types.includes(TYPE); }
  private rows(): HTMLElement[] { return [...this.list.querySelectorAll<HTMLElement>('.bot-row')]; }
  private section(point: Point, target?: EventTarget | null): HTMLElement | undefined {
    const direct = target instanceof Element ? target.closest<HTMLElement>('.bot-collection') : null;
    if (direct && this.list.contains(direct)) return direct;
    const box = this.list.getBoundingClientRect();
    if (point.clientX < box.left || point.clientX > box.right || point.clientY < box.top || point.clientY > box.bottom) return;
    let nearest: HTMLElement | undefined, distance = Infinity;
    for (const section of this.list.querySelectorAll<HTMLElement>('.bot-collection')) {
      if (!section.getClientRects().length) continue;
      const rect = section.getBoundingClientRect(), gap = Math.max(rect.top - point.clientY, point.clientY - rect.bottom, 0);
      if (gap < distance) { nearest = section; distance = gap; }
    }
    return nearest;
  }
  private before(section: HTMLElement, point: Point): HTMLElement | undefined {
    const rows = [...section.querySelectorAll<HTMLElement>('.bot-row')].filter(row => !this.drag!.ids.includes(row.dataset.botId!) && row.getClientRects().length);
    const pinned = !!section.querySelector('.pinned-bots');
    return rows.find(row => {
      const rect = row.getBoundingClientRect();
      return pinned ? point.clientY < rect.top || point.clientY < rect.bottom && point.clientX < rect.left + rect.width / 2 : point.clientY < rect.top + rect.height / 2;
    });
  }
  private mark(section: HTMLElement, point: Point): void {
    this.clearMarks(); section.classList.add('bot-drop-target');
    if (section.dataset.collectionId !== 'unassigned') this.before(section, point)?.classList.add('bot-drop-before');
  }
  private readonly over = (event: DragEvent) => {
    if (!this.valid(event)) return;
    const section = this.section(event, event.target); if (!section?.dataset.collectionId) return;
    event.preventDefault(); event.dataTransfer!.dropEffect = 'move';
    this.point = { clientX: event.clientX, clientY: event.clientY }; this.mark(section, this.point);
    if (!this.scrollFrame) this.scrollFrame = requestAnimationFrame(this.scroll);
  };
  private readonly drop = (event: DragEvent) => {
    if (!this.valid(event)) return;
    const section = this.section(event, event.target), id = section?.dataset.collectionId; if (!section || !id) return;
    event.preventDefault(); event.stopPropagation();
    const ids = [...this.drag!.ids], before = id === 'unassigned' ? null : this.before(section, event)?.dataset.botId ?? null;
    this.finish(); this.move(ids, id, before);
  };
  private move(ids: string[], section: string, before: string | null): void {
    try { void this.actions.move(ids, section, before).catch(error => this.actions.error(error)); }
    catch (error) { this.actions.error(error); }
  }
  private readonly scroll = () => {
    this.scrollFrame = 0; if (!this.drag || !this.point) return;
    const rect = this.list.getBoundingClientRect(), y = this.point.clientY, speed = y < rect.top + 36 ? -9 : y > rect.bottom - 36 ? 9 : 0, previous = this.list.scrollTop;
    if (!speed) return;
    this.list.scrollTop += speed;
    if (this.list.scrollTop === previous) return;
    const section = this.section(this.point); if (section) this.mark(section, this.point);
    this.scrollFrame = requestAnimationFrame(this.scroll);
  };
  private clearMarks(): void { for (const node of this.list.querySelectorAll('.bot-drop-target,.bot-drop-before')) node.classList.remove('bot-drop-target', 'bot-drop-before'); }
  private stopScroll(): void { cancelAnimationFrame(this.scrollFrame); this.scrollFrame = 0; this.point = undefined; this.clearMarks(); }
  private readonly outside = (event: DragEvent) => { if (this.active && event.target instanceof Node && !this.list.contains(event.target)) this.stopScroll(); };
  private readonly leave = (event: DragEvent) => {
    const rect = this.list.getBoundingClientRect();
    if (event.clientX < rect.left || event.clientX > rect.right || event.clientY < rect.top || event.clientY > rect.bottom) this.stopScroll();
  };
  private readonly release = (event: PointerEvent) => { if (!this.active && (event.type === 'pointercancel' || event.button === 0)) this.finish(); };
  private readonly end = () => this.finish();
  private readonly cancel = () => this.finish();
  private readonly escape = (event: KeyboardEvent) => { if (event.key === 'Escape') this.finish(); };
  private readonly visibility = () => { if (document.hidden) this.finish(); };
  private finish(): void {
    if (!this.holding) return;
    if (this.drag) this.clickUntil = Date.now() + 250;
    this.pressed = this.drag = undefined;
    cancelAnimationFrame(this.revealFrame); this.revealFrame = 0; this.stopScroll();
    this.list.classList.remove('sidebar-dragging'); for (const row of this.rows()) row.classList.remove('bot-dragging');
    if (!this.renderFrame) this.renderFrame = requestAnimationFrame(() => { this.renderFrame = 0; if (!this.holding) this.actions.changed(); });
  }
  dispose(): void {
    this.finish(); cancelAnimationFrame(this.renderFrame); this.renderFrame = 0;
    for (const row of this.rows()) { row.draggable = false; row.onpointerdown = row.ondragstart = null; }
    this.list.removeEventListener('dragover', this.over); this.list.removeEventListener('drop', this.drop); this.list.removeEventListener('dragleave', this.leave);
    window.removeEventListener('pointerup', this.release, true); window.removeEventListener('pointercancel', this.release, true); window.removeEventListener('dragend', this.end, true);
    window.removeEventListener('dragover', this.outside, true); window.removeEventListener('keydown', this.escape, true); window.removeEventListener('blur', this.cancel);
    document.removeEventListener('visibilitychange', this.visibility);
  }
}
