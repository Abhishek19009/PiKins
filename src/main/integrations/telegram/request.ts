export type TelegramRecipient = string;
export interface TelegramRequest { recipient:TelegramRecipient; text:string; }

export function telegramRequest(text:string,recipient:TelegramRecipient='chief'):TelegramRequest {
  return {recipient,text};
}
