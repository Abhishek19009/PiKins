import type { DialogOptions } from '../../shared/contracts/ipc.js';

const node = <K extends keyof HTMLElementTagNameMap>(tag: K, cls = '', text = '') => {
  const item = document.createElement(tag); item.className = cls; item.textContent = text; return item;
};

export function dismissOnBackdrop(backdrop: HTMLElement, dismiss: () => void): () => void {
  let pointer: number | undefined, released = false;
  const reset = () => { pointer = undefined; released = false; };
  const down = (event: PointerEvent) => {
    pointer = event.isPrimary && event.button === 0 && event.target === backdrop ? event.pointerId : undefined;
    released = false;
  };
  const up = (event: PointerEvent) => {
    released = pointer !== undefined && pointer === event.pointerId && event.button === 0 && event.target === backdrop;
    pointer = undefined;
  };
  const click = (event: MouseEvent) => {
    const outside = event.target === backdrop && (event.detail === 0 || released);
    reset(); if (outside) dismiss();
  };
  backdrop.addEventListener('pointerdown', down, true);
  backdrop.addEventListener('pointerup', up, true);
  backdrop.addEventListener('pointercancel', reset, true);
  backdrop.addEventListener('click', click);
  return () => {
    reset();
    backdrop.removeEventListener('pointerdown', down, true);
    backdrop.removeEventListener('pointerup', up, true);
    backdrop.removeEventListener('pointercancel', reset, true);
    backdrop.removeEventListener('click', click);
  };
}

export class AppDialogs {
  private tail: Promise<unknown> = Promise.resolve();
  private open = false;
  get isOpen(): boolean { return this.open; }
  constructor(private changed: () => void = () => {}) {}
  confirm(options: DialogOptions): Promise<boolean> {
    const pending = this.tail.then(() => this.show(options));
    this.tail = pending.catch(() => {}); return pending;
  }
  alert(title: string, message: string): Promise<boolean> {
    return this.confirm({ title, message, confirmLabel: 'Close', alert: true });
  }
  private show(options: DialogOptions): Promise<boolean> {
    return new Promise(resolve => {
      const previous = document.activeElement instanceof HTMLElement ? document.activeElement : undefined;
      const backdrop = node('div', 'modal-backdrop confirmation-backdrop'); backdrop.id = 'app-confirmation';
      const box = node('div', 'dialog confirmation-dialog'); box.setAttribute('role', options.alert ? 'alertdialog' : 'dialog');
      box.setAttribute('aria-modal', 'true'); box.setAttribute('aria-labelledby', 'confirmation-title'); box.setAttribute('aria-describedby', 'confirmation-message');
      const header = node('div', 'dialog-header'), title = node('h2', '', options.title), close = node('button', 'icon', '×');
      title.id = 'confirmation-title'; close.type = 'button'; close.setAttribute('aria-label', 'Close confirmation'); header.append(title, close);
      const body = node('div', 'dialog-body'), message = node('p', 'confirmation-message', options.message); message.id = 'confirmation-message'; body.append(message);
      const footer = node('footer', 'dialog-actions'), actions = node('div', 'dialog-actions-primary');
      const cancel = node('button', 'secondary', options.cancelLabel ?? 'Cancel'), accept = node('button', options.danger ? 'danger' : 'primary', options.confirmLabel ?? 'Continue');
      cancel.type = accept.type = 'button'; cancel.dataset.confirmation = 'cancel'; accept.dataset.confirmation = 'accept';
      if (!options.alert) actions.append(cancel); actions.append(accept); footer.append(actions); box.append(header, body, footer); backdrop.append(box);
      const suspended = [...document.body.children].filter((item): item is HTMLElement => item instanceof HTMLElement).map(item => ({ item, inert: item.inert }));
      for (const { item } of suspended) item.inert = true;
      let settled = false;
      const finish = (value: boolean) => {
        if (settled) return; settled = true; disposeBackdrop(); document.removeEventListener('keydown', key, true); backdrop.remove();
        for (const { item, inert } of suspended) item.inert = inert;
        this.open = false; this.changed();
        if (previous?.isConnected) previous.focus({ preventScroll: true }); resolve(value);
      };
      const key = (event: KeyboardEvent) => {
        if (event.key === 'Escape') { event.preventDefault(); event.stopImmediatePropagation(); finish(false); }
        else if (event.key === 'Tab') {
          const buttons = [...box.querySelectorAll<HTMLButtonElement>('button:not(:disabled)')], index = buttons.indexOf(document.activeElement as HTMLButtonElement);
          event.preventDefault(); event.stopImmediatePropagation(); buttons[(index + (event.shiftKey ? -1 : 1) + buttons.length) % buttons.length]?.focus();
        }
      };
      close.onclick = cancel.onclick = () => finish(false); accept.onclick = () => finish(true);
      const disposeBackdrop = dismissOnBackdrop(backdrop, () => finish(false));
      this.open = true; document.body.append(backdrop); this.changed(); document.addEventListener('keydown', key, true);
      (options.alert ? accept : cancel).focus({ preventScroll: true });
    });
  }
}
