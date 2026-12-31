import type { Approval, QnaBatch, QnaAnswer, Handoff, Message } from '../../../shared/contracts/ipc.js';
import type { TaskEvent } from '../../../shared/contracts/task-events.js';
import type { TelegramRecipient } from './request.js';
import type { TelegramFigure } from './format.js';

export interface IncomingFile { name:string; bytes:Buffer; }
export type TelegramReply = string | {text:string;docfoo:{queryId:string;figures:TelegramFigure[]}};
export interface TelegramGateway {
  bots?():import('../../../shared/integrations/telegram/types.js').TelegramBotChoice[];
  select?(botId:string):Promise<void>;
  history?(botId:string):Promise<Message[]>;
  reply?(message:Message):TelegramReply;
  begin(text:string,files:IncomingFile[],signal:AbortSignal,recipient?:TelegramRecipient):{rootId:string;taskId?:string;result:Promise<TelegramReply>;activity?:string};
  pending(rootId:string):{approvals:Approval[];questions:QnaBatch[]};
  approve(rootId:string,id:string,allow:boolean):boolean|Promise<boolean>;
  answer(rootId:string,botId:string,id:string,answers:QnaAnswer[]):boolean;
  cancelQuestion(rootId:string,botId:string,id:string):boolean;
  observe(listener:(event:TaskEvent)=>void):()=>void;
  background?(rootId:string):boolean;
  tasks?(rootId:string):Handoff[];
  cancelTask?(rootId:string,taskId:string):boolean;
  readFile(botId:string,id:string):{name:string;bytes:Buffer};
  readImage(botId:string,id:string):{name:string;bytes:Buffer};
  readDocfooFigure?(queryId:string,path:string):{name:string;bytes:Buffer};
  botName(botId:string):string;
}
