export const BACKUP_MAX_BYTES = 500 * 1024 * 1024;
export const BACKUP_MAX_DOWNLOAD = BACKUP_MAX_BYTES + 8 * 1024 * 1024;
export const BACKUP_MAX_FILES = 20_000;
export type CloudSnapshot = 'latest' | 'previous';
export interface KoofrState {
  enabled: boolean;
  email: string;
  passwordSet: boolean;
  secureStorage: boolean;
  busy: boolean;
  status: string;
  lastBackupAt?: number;
}
export interface BackupSummary { createdAt: number; bots: number; images: number; bytes: number; }
export function restoreWarning(summary: BackupSummary): string {
  return `Your current configuration and chats will get erased and replaced by this snapshot.\n\nSnapshot: ${new Date(summary.createdAt).toLocaleString()} · ${summary.bots} bots · ${summary.images} images.\n\nCurrent chat images will be replaced, and bot browser logins will be cleared. Provider credentials and the Koofr connection stay on this machine. A local pre-restore recovery copy will be kept, but it does not contain browser logins.\n\nWorkspace files and DocFoo libraries are not restored. Reconnect their paths and integrations, and re-enable routines when ready. PiKins will restart automatically.`;
}
