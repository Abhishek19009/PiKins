export const DEFAULT_SPEECH_MODEL = 'qwen/qwen3-asr-0.6b';
export const SPEECH_MAX_BYTES = 10 * 1024 * 1024;
export const SPEECH_MAX_MS = 5 * 60_000;
export interface SpeechHotkey { code: string; alt: boolean; control: boolean; shift: boolean; meta: boolean; }
export interface SpeechSettings { enabled: boolean; model: string; hotkey: SpeechHotkey; }
export interface SpeechModel { id: string; name: string; }
export interface SpeechStatus { configured: boolean; source: 'environment' | 'saved' | 'none'; models: SpeechModel[]; updatedAt?: number; }
export type SpeechShortcut = 'start' | 'stop' | 'cancel' | 'cancel-recording';
export const DEFAULT_SPEECH: Readonly<SpeechSettings> = { enabled: true, model: DEFAULT_SPEECH_MODEL, hotkey: { code: 'Backquote', alt: true, control: false, shift: false, meta: false } };
export function parseSpeechHotkey(raw: unknown): SpeechHotkey | null {
  const value = raw as SpeechHotkey | null;
  if (!value || !/^(?:Backquote|Key[A-Z]|Digit[0-9]|F(?:[1-9]|1[0-2])|Space|BracketLeft|BracketRight|Backslash|Semicolon|Quote|Comma|Period|Slash|Minus|Equal)$/.test(value.code)
    || ['alt', 'control', 'shift', 'meta'].some(key => typeof value[key as keyof SpeechHotkey] !== 'boolean') || !value.alt && !value.control && !value.meta) return null;
  if (value.alt && value.code === 'F4' || value.control && ['KeyW', 'KeyQ', 'KeyR'].includes(value.code) || value.meta && value.code === 'KeyL'
    || value.control && !value.alt && !value.meta && value.code === 'KeyN') return null;
  return { code: value.code, alt: value.alt, control: value.control, shift: value.shift, meta: value.meta };
}
export function parseSpeechSettings(raw: unknown): SpeechSettings | null {
  const value = raw as SpeechSettings | null, hotkey = parseSpeechHotkey(value?.hotkey);
  return value && typeof value.enabled === 'boolean' && typeof value.model === 'string' && /^[a-zA-Z0-9._:-]+\/[a-zA-Z0-9._:/-]+$/.test(value.model) && value.model.length <= 200 && hotkey
    ? { enabled: value.enabled, model: value.model, hotkey } : null;
}
export function speechSettings(raw: unknown): SpeechSettings {
  const value = raw as SpeechSettings | null;
  return parseSpeechSettings(raw) ?? parseSpeechSettings({ ...value, hotkey: { ...DEFAULT_SPEECH.hotkey } }) ?? { ...DEFAULT_SPEECH, hotkey: { ...DEFAULT_SPEECH.hotkey } };
}
export function speechHotkeyLabel(value: SpeechHotkey): string {
  const key = value.code === 'Backquote' ? '`' : value.code.replace(/^Key|^Digit/, '').replace('BracketLeft', '[').replace('BracketRight', ']').replace('Backslash', '\\').replace('Semicolon', ';').replace('Quote', "'").replace('Comma', ',').replace('Period', '.').replace('Slash', '/').replace('Minus', '-').replace('Equal', '=');
  return [value.control && 'Ctrl', value.alt && 'Alt', value.shift && 'Shift', value.meta && 'Win', key].filter(Boolean).join(' + ');
}
export interface SpeechKeyInput { type: string; code: string; key?: string; alt: boolean; control: boolean; shift: boolean; meta: boolean; isAutoRepeat?: boolean; }
export function releasesSpeechHotkey(code: string, hotkey: SpeechHotkey, key = ''): boolean {
  const primary = code === hotkey.code || (!code || code === 'Unidentified') && key.toLowerCase() === speechHotkeyLabel({ ...hotkey, alt: false, control: false, shift: false, meta: false }).toLowerCase();
  return primary || hotkey.alt && (/^Alt/.test(code) || key === 'Alt') || hotkey.control && (/^Control/.test(code) || key === 'Control') || hotkey.shift && (/^Shift/.test(code) || key === 'Shift') || hotkey.meta && (/^Meta/.test(code) || key === 'Meta');
}
const WINDOWS_SPEECH_SCANS: Readonly<Record<string, number>> = {
  Backquote: 0x29, Digit1: 0x02, Digit2: 0x03, Digit3: 0x04, Digit4: 0x05, Digit5: 0x06, Digit6: 0x07, Digit7: 0x08, Digit8: 0x09, Digit9: 0x0a, Digit0: 0x0b,
  KeyQ: 0x10, KeyW: 0x11, KeyE: 0x12, KeyR: 0x13, KeyT: 0x14, KeyY: 0x15, KeyU: 0x16, KeyI: 0x17, KeyO: 0x18, KeyP: 0x19,
  KeyA: 0x1e, KeyS: 0x1f, KeyD: 0x20, KeyF: 0x21, KeyG: 0x22, KeyH: 0x23, KeyJ: 0x24, KeyK: 0x25, KeyL: 0x26,
  KeyZ: 0x2c, KeyX: 0x2d, KeyC: 0x2e, KeyV: 0x2f, KeyB: 0x30, KeyN: 0x31, KeyM: 0x32,
  F1: 0x3b, F2: 0x3c, F3: 0x3d, F4: 0x3e, F5: 0x3f, F6: 0x40, F7: 0x41, F8: 0x42, F9: 0x43, F10: 0x44, F11: 0x57, F12: 0x58,
  Space: 0x39, Minus: 0x0c, Equal: 0x0d, BracketLeft: 0x1a, BracketRight: 0x1b, Backslash: 0x2b, Semicolon: 0x27, Quote: 0x28, Comma: 0x33, Period: 0x34, Slash: 0x35,
};
export function releasesWindowsSpeechHotkey(virtualKey: number, scanCode: number, extended: boolean, hotkey: SpeechHotkey): boolean {
  return !extended && WINDOWS_SPEECH_SCANS[hotkey.code] === scanCode
    || hotkey.alt && [0x12, 0xa4, 0xa5].includes(virtualKey)
    || hotkey.control && [0x11, 0xa2, 0xa3].includes(virtualKey)
    || hotkey.shift && [0x10, 0xa0, 0xa1].includes(virtualKey)
    || hotkey.meta && [0x5b, 0x5c].includes(virtualKey);
}
export class SpeechHotkeyLatch {
  active = false;
  reset(): void { this.active = false; }
  input(input: SpeechKeyInput, hotkey: SpeechHotkey): SpeechShortcut | null {
    if (input.type === 'keyUp' && this.active && releasesSpeechHotkey(input.code, hotkey, input.key)) { this.active = false; return 'stop'; }
    if (input.type === 'keyDown' && input.code === hotkey.code && ['alt', 'control', 'shift', 'meta'].every(key => input[key as 'alt'] === hotkey[key as 'alt'])) {
      if (this.active || input.isAutoRepeat) return null;
      this.active = true; return 'start';
    }
    return null;
  }
}
