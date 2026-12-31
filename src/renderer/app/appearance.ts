import { DEFAULT_APPEARANCE, normalizeAppearance, parseAppearance, type Appearance } from '../../shared/app/appearance.js';
const same = (a: Appearance, b: Appearance) => a.theme === b.theme && a.chatFontSize === b.chatFontSize && a.animations === b.animations && a.chatWidth === b.chatWidth;

export class AppearancePreferences {
  private desired = { ...DEFAULT_APPEARANCE };
  private confirmed = { ...DEFAULT_APPEARANCE };
  private dirty = false;
  private running: Promise<void> | null = null;
  private timer?: ReturnType<typeof setTimeout>;
  constructor(private action: (name: string, payload: unknown) => Promise<unknown>, private apply: (value: Appearance) => void, private error: (message: string) => void) {}
  get value(): Appearance { return { ...this.desired }; }
  receive(input: unknown): void {
    if (this.dirty || this.running) return;
    const value = normalizeAppearance(input); this.confirmed = value;
    if (!same(value, this.desired)) { this.desired = value; this.apply(this.value); }
  }
  update(patch: Partial<Appearance>): void {
    const next = parseAppearance({ ...this.desired, ...patch });
    if (!next || same(next, this.desired)) return;
    this.desired = next; this.dirty = true; this.apply(this.value);
    clearTimeout(this.timer); this.timer = setTimeout(() => { void this.save(); }, 180);
  }
  save(): Promise<void> {
    clearTimeout(this.timer);
    if (this.running) return this.running;
    if (!this.dirty) return Promise.resolve();
    this.running = this.flush().finally(() => { this.running = null; });
    return this.running;
  }
  private async flush(): Promise<void> {
    while (this.dirty) {
      this.dirty = false; const sent = this.value;
      try {
        if (await this.action('settings:appearance', sent) !== true) throw new Error('Could not save appearance settings.');
        this.confirmed = sent;
      } catch (error) {
        this.error(error instanceof Error ? error.message : 'Could not save appearance settings.');
        if (!this.dirty) { this.desired = { ...this.confirmed }; this.apply(this.value); }
      }
    }
  }
}
