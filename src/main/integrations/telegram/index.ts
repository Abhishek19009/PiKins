import type { Engine } from '../../agents/engine.js';
import type { Store } from '../../storage/store.js';
import { engineGateway } from './engine-gateway.js';
import { TelegramStorage, type Encryption } from './storage.js';
import { TelegramService } from './service.js';
import { TelegramSyncStorage } from './sync-queue.js';

export function createTelegram(root:string,engine:Engine,store:Store,encryption:Encryption):TelegramService {
  return new TelegramService(new TelegramStorage(root,encryption),engineGateway(engine,store),undefined,Date.now,1050,1000,new TelegramSyncStorage(root,encryption));
}
export async function telegramAction(service:TelegramService,name:string,payload:Record<string,unknown>,hooks:{confirmDisconnect:()=>Promise<boolean>;open:(url:string)=>Promise<void>}):Promise<unknown> {
  switch(name){
    case 'telegram:state':return service.state();
    case 'telegram:configure':return service.configure(payload.token);
    case 'telegram:pair':return service.newPairing();
    case 'telegram:confirm':return service.confirmPairing();
    case 'telegram:enabled':if(typeof payload.enabled!=='boolean')throw new Error('Invalid Telegram connection setting.');return service.setEnabled(payload.enabled);
    case 'telegram:disconnect':return await hooks.confirmDisconnect()?service.disconnect():service.state();
    case 'telegram:open-pairing':{const url=service.state().pairing?.url;if(!url)throw new Error('Generate a pairing QR first.');const parsed=new URL(url);if(parsed.protocol!=='https:'||parsed.hostname!=='t.me'||parsed.username||parsed.password)throw new Error('Invalid Telegram pairing link.');await hooks.open(url);return service.state();}
    default:throw new Error('Unknown Telegram action.');
  }
}
