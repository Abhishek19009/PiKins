export interface HistoryWindow {
  revision: string;
  generation: string;
  archiveId?: string;
  firstId: string | null;
  lastId: string | null;
  hasOlder: boolean;
  hasNewer: boolean;
}
export type HistoryDirection = 'latest' | 'older' | 'newer' | 'refresh';
export const HISTORY_PAGE_ENTRIES = 96;
export const HISTORY_PAGE_BYTES = 2 * 1024 * 1024;
export const PEER_REQUEST = 'pikins.peer-request';
export const PEER_OUTGOING = 'pikins.peer-outgoing';
export const PEER_RESULT = 'pikins.peer-result';

export function legacyPeerQuestion(text: string): string | null {
  const delegatedTail = '\nWork only with your existing permissions. Report a concise result to Chief.';
  if (text.startsWith('Delegated by Chief: ') && text.endsWith(delegatedTail)) return text.slice('Delegated by Chief: '.length, -delegatedTail.length);
  const tail = /\. Decide whether to answer from known status or delegate to ONE other suitable bot\. Do not delegate back to ([^\n]+)\. Reply with the answer for \1\.$/.exec(text);
  const prefix = tail ? `Help request from ${tail[1]}: ` : '';
  return tail && text.startsWith(prefix) ? text.slice(prefix.length, tail.index) : null;
}

export interface HistoryTurn {
  firstId: string;
  firstRole: string;
  firstCustomType?: string;
  firstTime?: number;
  peer: boolean;
  lastAssistantId?: string;
  lastAssistantTime?: number;
  stopReason?: string;
  hasPartial: boolean;
  partialTimes: number[];
}
