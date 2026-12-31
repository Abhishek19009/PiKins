import type { ChatFile } from '../media/chat-files.js';
import type { ChatImage } from '../media/media.js';

export interface TaskEvent {
  rootId: string;
  taskId: string;
  botId: string;
  type: 'activity' | 'artifacts' | 'reply' | 'response' | 'message';
  message?: import('./ipc.js').Message;
  response?: import('../chat/responses.js').ResponseText;
  chatVisible?:boolean;
  text?: string;
  exchangeId?: string;
  activity?: string;
  files?: ChatFile[];
  images?: ChatImage[];
}
