import type { Approval, BotView } from '../contracts/ipc.js';
export type BotUiState = 'idle' | 'working' | 'approval' | 'qna';
export function botUiState(botId: string, view: BotView | undefined, approvals: readonly Approval[]): BotUiState {
  if (approvals.some(item => (view?.bot?.role === 'chief' || item.botId === botId) && item.status === 'pending')) return 'approval';
  if (view?.subagentSetups?.some(request => request.status === 'pending')) return 'qna';
  if (view?.qna?.some(batch => batch.status === 'pending')) return 'qna';
  return view?.busy ? 'working' : 'idle';
}
