export class TranscriptScroll {
  following = true;
  private position?: number;
  private maxPosition?: number;
  reset(): void { this.following = true; this.position = this.maxPosition = undefined; }
  stopFollowing(): void { this.following = false; }
  remember(position: number, maxPosition?: number): void {
    this.position = position;
    if (maxPosition !== undefined) this.maxPosition = maxPosition;
  }
  observe(position: number, scrollHeight: number, clientHeight: number, hasNewer = false): void {
    const delta = this.position === undefined ? 0 : position - this.position;
    const maxPosition = Math.max(0, scrollHeight - clientHeight);
    const clampedTail = this.following && this.maxPosition !== undefined && maxPosition < this.maxPosition && maxPosition - position <= 1;
    if (hasNewer || (delta < -0.01 && !clampedTail)) this.following = false;
    else if (delta > 0.01 && scrollHeight - clientHeight - position <= 1) this.following = true;
    this.position = position;
    this.maxPosition = maxPosition;
  }
}
