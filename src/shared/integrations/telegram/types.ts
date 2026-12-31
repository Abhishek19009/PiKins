export interface TelegramIdentity { userId: number; chatId: number; name: string; username?: string; }
export interface TelegramBotChoice { id:string; name:string; handle?:string; kind:'chief'|'docfoo'|'bot'; }
export interface TelegramState {
  configured: boolean; enabled: boolean; secureStorage: boolean;
  status: string; connected: boolean; busy: boolean;
  botUsername?: string; owner?: TelegramIdentity;
  recipient?:string; bots?:TelegramBotChoice[]; pendingMessages?:number; syncIssue?:string;
  pairing?: { url?: string; expiresAt: number; candidate?: TelegramIdentity };
}
