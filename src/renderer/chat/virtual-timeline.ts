export interface TimelineItem { key: string; estimate: number; }
export interface TimelineRange { start: number; end: number; top: number; bottom: number; total: number; }

export class VirtualTimeline {
  private readonly heights = new Map<string, number>();
  private items: readonly TimelineItem[] = [];
  private offsets: number[] = [0];
  set(items: readonly TimelineItem[]): void {
    this.items = items;
    const wanted = new Set(items.map(item => item.key));
    for (const key of this.heights.keys()) if (!wanted.has(key)) this.heights.delete(key);
    this.rebuild();
  }
  reset(): void { this.heights.clear(); this.items = []; this.offsets = [0]; }
  private rebuild(): void {
    this.offsets = [0];
    for (const item of this.items) this.offsets.push(this.offsets.at(-1)! + (this.heights.get(item.key) ?? item.estimate));
  }
  measure(key: string, height: number): boolean {
    if (!Number.isFinite(height) || height <= 0 || !this.items.some(item => item.key === key)) return false;
    if (Math.abs((this.heights.get(key) ?? 0) - height) < 0.5) return false;
    this.heights.set(key, height); this.rebuild(); return true;
  }
  offset(key: string): number | undefined {
    const index = this.items.findIndex(item => item.key === key);
    return index < 0 ? undefined : this.offsets[index];
  }
  get total(): number { return this.offsets.at(-1)!; }
  get measured(): number { return this.heights.size; }
  range(scrollTop: number, viewport: number, all=false): TimelineRange {
    const total = this.total, count = this.items.length;
    if (all || count <= 24) return { start: 0, end: count, top: 0, bottom: 0, total };
    const position=Math.max(0,Math.min(scrollTop,Math.max(0,total-viewport)));
    const overscan = Math.max(600, viewport), top = Math.max(0, position - overscan), bottom = position + viewport + overscan;
    let start = 0;
    while (start < count && this.offsets[start + 1]! <= top) start++;
    let end = start;
    while (end < count && this.offsets[end]! < bottom) end++;
    if(end-start>80){let visible=start;while(visible<count&&this.offsets[visible+1]!<=position)visible++;start=Math.max(start,visible-8);}
    end = Math.min(count, Math.max(start + 1, Math.min(end, start + 80)));
    return { start, end, top: this.offsets[start]!, bottom: total - this.offsets[end]!, total };
  }
}
