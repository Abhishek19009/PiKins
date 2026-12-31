import type { SessionEntry } from '@earendil-works/pi-coding-agent';
import type { Message } from '../../../shared/contracts/ipc.js';
import type { TranscriptArchive } from '../../../shared/chat/transcript.js';
import type { HistoryDirection, HistoryTurn, HistoryWindow } from '../../../shared/chat/history.js';

export interface HistoryRequest {
  file: string;
  revision: string;
  archive?: TranscriptArchive;
  leafId?: string | null;
  hiddenTurnTimes?: readonly number[];
  direction: HistoryDirection;
  firstId?: string | null;
  lastId?: string | null;
}
export interface HistorySlice { entries: SessionEntry[]; turn: HistoryTurn; legacy?: boolean; messages?: Message[]; readOnly?: boolean; }
export interface HistoryPage {
  slices: HistorySlice[];
  window: HistoryWindow;
  leafId: string | null;
  hasHistory: boolean;
}
