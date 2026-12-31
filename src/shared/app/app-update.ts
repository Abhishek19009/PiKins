export type AppInstallMode = 'installed' | 'portable' | 'unsupported';
export type AppUpdatePhase = 'idle' | 'checking' | 'current' | 'downloading' | 'verifying' | 'ready' | 'restarting' | 'error';
export interface AppUpdateState {
  version: string;
  mode: AppInstallMode;
  phase: AppUpdatePhase;
  message: string;
  latestVersion?: string;
  percent?: number;
  staged: boolean;
}
export function updateCardControls(state: AppUpdateState): { label: string; disabled: boolean; busy: boolean } {
  const busy = ['checking', 'downloading', 'verifying', 'restarting'].includes(state.phase);
  const label = state.phase === 'checking' ? 'Checking…' : state.phase === 'downloading' ? 'Downloading…' : state.phase === 'verifying' ? 'Verifying…' : state.phase === 'restarting' ? 'Restarting…' : state.staged ? 'Restart & Install' : 'Check for Updates';
  return { label, disabled: state.mode === 'unsupported' || busy, busy };
}
