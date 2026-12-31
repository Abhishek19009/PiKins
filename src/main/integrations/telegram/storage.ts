import { mkdirSync, existsSync, lstatSync, readFileSync, writeFileSync, renameSync, rmSync } from 'node:fs';
import path from 'node:path';
import type { TelegramIdentity } from '../../../shared/integrations/telegram/types.js';

export interface TelegramConnection {
  token: string; botUsername: string; botId: number; enabled: boolean;
  owner?: TelegramIdentity; offset: number; interrupted?: boolean; recipient?:string;
}
export interface ConnectionStore {
  available(): boolean;
  read(): TelegramConnection | undefined;
  save(value: TelegramConnection | undefined): void;
}
export interface Encryption { available(): boolean; encrypt(value: string): Buffer; decrypt(value: Buffer): string; }

export class TelegramStorage implements ConnectionStore {
  private readonly file: string;
  private readonly directory: string;
  constructor(root: string, private encryption: Encryption) {
    this.directory=path.join(root,'telegram');this.file=path.join(this.directory,'connection.dpapi');
  }
  private checkDirectory():void {
    if(existsSync(this.directory)&&lstatSync(this.directory).isSymbolicLink())throw new Error('Telegram credential directory cannot be a link.');
  }
  available(): boolean { return this.encryption.available(); }
  read(): TelegramConnection | undefined {
    this.checkDirectory();
    if(!existsSync(this.file))return;
    if(lstatSync(this.file).isSymbolicLink()||lstatSync(this.file).size>16000)throw new Error('Unsafe Telegram credential file.');
    if(!this.available())throw new Error('OS secure storage is unavailable. Telegram remains disconnected.');
    const value=JSON.parse(this.encryption.decrypt(readFileSync(this.file))) as TelegramConnection;
    if(!validToken(value.token)||!Number.isSafeInteger(value.offset)||value.offset<0||!Number.isSafeInteger(value.botId)||!/^[\w]+$/.test(value.botUsername)||typeof value.enabled!=='boolean'||value.recipient!==undefined&&(typeof value.recipient!=='string'||value.recipient.length>100)||value.owner&&(!Number.isSafeInteger(value.owner.userId)||value.owner.userId<=0||value.owner.chatId!==value.owner.userId))throw new Error('Telegram connection data is invalid. Disconnect and configure it again.');
    return value;
  }
  save(value: TelegramConnection | undefined): void {
    this.checkDirectory();
    if(!value){rmSync(this.file,{force:true});return;}
    if(!this.available())throw new Error('OS secure storage is unavailable. Telegram tokens cannot be saved in plaintext.');
    mkdirSync(this.directory,{recursive:true,mode:0o700});
    if(existsSync(this.file)&&lstatSync(this.file).isSymbolicLink())throw new Error('Telegram credential file cannot be a link.');
    const temp=this.file+'.'+Date.now()+'.tmp';
    try{writeFileSync(temp,this.encryption.encrypt(JSON.stringify(value)),{mode:0o600,flag:'wx'});renameSync(temp,this.file);}
    finally{rmSync(temp,{force:true});}
  }
}
export function validToken(value: unknown): value is string { return typeof value==='string'&&/^\d{5,20}:[A-Za-z0-9_-]{30,100}$/.test(value); }
