import { CHAT_FONT_MIN, CHAT_FONT_MAX } from '../../shared/app/appearance.js';

type Modifiers = { ctrlKey: boolean; altKey: boolean; metaKey: boolean; shiftKey: boolean; defaultPrevented: boolean };

export function fontWheelDelta(event: Modifiers & { deltaY: number }): number {
  if (event.defaultPrevented || !event.ctrlKey || event.altKey || event.metaKey || event.shiftKey || !Number.isFinite(event.deltaY)) return 0;
  return event.deltaY === 0 ? 0 : event.deltaY < 0 ? 1 : -1;
}

export function panelShortcut(event: Modifiers & { key: string; repeat: boolean; isComposing: boolean }): 'teammates' | 'space' | 'outline' | 'expand' | undefined {
  if (event.defaultPrevented || event.ctrlKey || event.altKey || event.metaKey || event.shiftKey || event.repeat || event.isComposing) return;
  const key = event.key.toLowerCase();
  return key === 'c' ? 'teammates' : key === 's' ? 'space' : key === 'o' ? 'outline' : key === 'f' ? 'expand' : undefined;
}

export function stepFontSlider(input: HTMLInputElement, delta: number): void {
  const next = Math.max(CHAT_FONT_MIN, Math.min(CHAT_FONT_MAX, Number(input.value) + delta));
  if (!Number.isFinite(next) || !delta || next === Number(input.value)) return;
  input.value = String(next); input.dispatchEvent(new Event('input', { bubbles: true }));
}

function protectedFocus(target: EventTarget | null): boolean {
  return target instanceof HTMLElement && (target.isContentEditable || !!target.closest(
    'input,textarea,select,[contenteditable]:not([contenteditable="false"]),[role="textbox"],[role="combobox"],[role="listbox"],[role="slider"],[role="spinbutton"],[role="tree"],[role="tablist"],[role="radiogroup"]',
  ));
}

export function installReadingControls(options: { blocked: () => boolean; teammates: () => void; space: () => void }): () => void {
  const wheel = (event: WheelEvent) => {
    const delta = fontWheelDelta(event); if (!delta || document.hidden) return;
    const input = document.querySelector<HTMLInputElement>('#modal:not(.hidden) #docfoo-source-font') ?? document.querySelector<HTMLInputElement>('#font-slider');
    if (!input || input.disabled || input.closest('[inert]')) return;
    event.preventDefault(); event.stopPropagation(); stepFontSlider(input, delta);
  };
  const key = (event: KeyboardEvent) => {
    const action = panelShortcut(event);
    if (!action || document.hidden || document.designMode === 'on' || protectedFocus(document.activeElement) || event.composedPath().some(protectedFocus)) return;
    if (action === 'outline' || action === 'expand') {
      const id = action === 'outline' ? 'docfoo-outline-toggle' : 'docfoo-source-expand';
      const toggle = document.querySelector<HTMLButtonElement>(`#modal:not(.hidden) .docfoo-source-dialog #${id}`);
      if (!toggle || toggle.disabled || toggle.closest('[inert]') || document.querySelector('#app-confirmation,.model-popup,.context-menu,.docfoo-study-popover:not([hidden]),.docfoo-note-image-viewer,.docfoo-study-info[open]')) return;
      event.preventDefault(); toggle.click();
    } else if (!options.blocked()) { event.preventDefault(); options[action](); }
  };
  window.addEventListener('wheel', wheel, { capture: true, passive: false });
  window.addEventListener('keydown', key);
  return () => { window.removeEventListener('wheel', wheel, true); window.removeEventListener('keydown', key); };
}
