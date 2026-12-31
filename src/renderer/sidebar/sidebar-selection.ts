export class SidebarSelection {
  private selected = new Set<string>();
  private anchor?: string;
  get size(): number { return this.selected.size; }
  has(id: string): boolean { return this.selected.has(id); }
  ids(): string[] { return [...this.selected]; }
  clear(): void { this.selected.clear(); this.anchor = undefined; }
  remove(ids: readonly string[]): void {
    for (const id of ids) this.selected.delete(id);
    if (this.anchor && ids.includes(this.anchor)) this.anchor = undefined;
  }
  retain(available: ReadonlySet<string>): void {
    for (const id of this.selected) if (!available.has(id)) this.selected.delete(id);
    if (this.anchor && !available.has(this.anchor)) this.anchor = undefined;
  }
  click(id: string, input: { ctrlKey: boolean; shiftKey: boolean }, visible: readonly string[], activeId: string): boolean {
    if (input.shiftKey) {
      const anchor = this.anchor ?? activeId, from = visible.indexOf(anchor), to = visible.indexOf(id);
      if (!input.ctrlKey) this.selected.clear();
      if (from >= 0 && to >= 0) for (const item of visible.slice(Math.min(from, to), Math.max(from, to) + 1)) this.selected.add(item);
      else this.selected.add(id);
      this.anchor = from >= 0 ? anchor : id;
      return true;
    }
    if (input.ctrlKey) {
      if (!this.selected.size && activeId !== id && visible.includes(activeId)) this.selected.add(activeId);
      if (this.selected.has(id)) this.selected.delete(id); else this.selected.add(id);
      this.anchor = id;
      return true;
    }
    this.clear(); this.anchor = id;
    return false;
  }
  forAction(id: string, visible: readonly string[]): string[] {
    return this.selected.has(id) ? visible.filter(item => this.selected.has(item)) : [id];
  }
}
