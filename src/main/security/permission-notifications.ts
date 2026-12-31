import type { BrowserWindow } from 'electron';
import type { Approval } from '../../shared/contracts/ipc.js';
import { redactSecrets } from './redact.js';

interface Toast {
  on(event: 'click' | 'close' | 'failed', listener: () => void): unknown;
  show(): void;
  close(): void;
}
export interface NotificationHooks {
  background(): boolean;
  supported(): boolean;
  botName(id: string): string | undefined;
  create(title: string, body: string): Toast;
  open(botId: string): Promise<void>;
  error(error: unknown): void;
}

export function permissionNotificationBackground(win: Pick<BrowserWindow, 'isDestroyed' | 'isVisible' | 'isMinimized' | 'isFocused'>): boolean {
  return !win.isDestroyed() && (!win.isVisible() || win.isMinimized() || !win.isFocused());
}

export class PermissionNotifications {
  private active = new Map<string, { approval: Approval; toast: Toast }>();
  constructor(private hooks: NotificationHooks) {}
  pending(approval: Approval): void {
    const name = this.hooks.botName(approval.botId);
    if (!name || approval.status !== 'pending' || approval.expiresAt <= Date.now() || this.active.has(approval.id) || !this.hooks.background() || !this.hooks.supported()) return;
    try {
      const toast = this.hooks.create(`${redactSecrets(name)} needs permission`, 'Open PiKins to review the requested action.');
      this.active.set(approval.id, { approval, toast });
      toast.on('close', () => this.active.delete(approval.id));
      toast.on('failed', () => { this.active.delete(approval.id); this.hooks.error(new Error('Windows could not display the permission notification.')); });
      toast.on('click', () => {
        this.active.delete(approval.id);
        if (approval.status === 'pending' && approval.expiresAt > Date.now() && this.hooks.botName(approval.botId)) void this.hooks.open(approval.botId).catch(error => this.hooks.error(error));
      });
      toast.show();
    } catch (error) { this.active.delete(approval.id); this.hooks.error(error); }
  }
  sync(approvals: readonly Approval[]): void {
    const pending = new Set(approvals.filter(item => item.status === 'pending' && item.expiresAt > Date.now()).map(item => item.id));
    for (const [id, { toast }] of this.active) if (!pending.has(id)) { this.active.delete(id); this.close(toast); }
  }
  dispose(): void {
    const toasts = [...this.active.values()]; this.active.clear();
    for (const { toast } of toasts) this.close(toast);
  }
  private close(toast: Toast): void { try { toast.close(); } catch (error) { this.hooks.error(error); } }
}
