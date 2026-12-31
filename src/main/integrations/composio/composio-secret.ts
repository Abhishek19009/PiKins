import { existsSync, readFileSync, renameSync, rmSync, openSync, writeFileSync, fsyncSync, closeSync, lstatSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import path from 'node:path';

export interface StagedComposioKey { revision:string; commit():void; discard():void; }
export interface ComposioKeyStore { read():string|undefined; recover(revision?:string):void; stage(key:string):StagedComposioKey; }
interface Encryption { available():boolean; encrypt(value:string):Buffer; decrypt(value:Buffer):string; }
interface KeyRecord { version:1; revision:string; key:string; }

export class ComposioSecret implements ComposioKeyStore {
  private readonly file:string;
  private readonly pending:string;
  constructor(root:string,private encryption:Encryption){this.file=path.join(root,'composio-key.dpapi');this.pending=this.file+'.pending';}
  private unlocked(file:string):string {
    if(!this.encryption.available())throw new Error('OS secure storage is unavailable.');
    const stat=lstatSync(file);
    if(!stat.isFile()||stat.isSymbolicLink()||stat.size>64*1024)throw new Error('Invalid encrypted Composio key file.');
    return this.encryption.decrypt(readFileSync(file)).trim();
  }
  private record(value:string):KeyRecord|undefined {
    if(!value.startsWith('{'))return;
    const data=JSON.parse(value);
    if(data?.version!==1||typeof data.revision!=='string'||!/^[a-f0-9-]{36}$/.test(data.revision)||typeof data.key!=='string'||!data.key||data.key.length>10000||/\s/.test(data.key))throw new Error('Invalid encrypted Composio key record.');
    return data;
  }
  recover(revision?:string):void {
    if(existsSync(this.pending)){
      const candidate=this.record(this.unlocked(this.pending));
      if(!candidate)throw new Error('Invalid staged Composio key.');
      if(candidate.revision===revision)renameSync(this.pending,this.file);
      else rmSync(this.pending);
    }
    if(!existsSync(this.file)){
      if(revision)throw new Error('The committed Composio key is missing. Reconnect Composio.');
      return;
    }
    if(revision&&this.record(this.unlocked(this.file))?.revision!==revision)throw new Error('Composio key recovery is incomplete. Reconnect Composio.');
  }
  read():string|undefined {
    if(!existsSync(this.file))return;
    const value=this.unlocked(this.file);return this.record(value)?.key??(value||undefined);
  }
  private write(file:string,value:string):void {
    if(!this.encryption.available())throw new Error('OS secure storage is unavailable. Set COMPOSIO_API_KEY in your environment instead.');
    const bytes=this.encryption.encrypt(value),temp=file+'.'+randomUUID()+'.tmp';let fd:number|undefined;
    try{fd=openSync(temp,'wx',0o600);writeFileSync(fd,bytes);fsyncSync(fd);closeSync(fd);fd=undefined;renameSync(temp,file);}
    finally{if(fd!==undefined)closeSync(fd);rmSync(temp,{force:true});}
  }
  stage(key:string):StagedComposioKey {
    if(existsSync(this.pending))throw new Error('A Composio key change is awaiting recovery. Restart PiKins before changing it again.');
    const revision=randomUUID();this.write(this.pending,JSON.stringify({version:1,revision,key} satisfies KeyRecord));
    return {revision,commit:()=>renameSync(this.pending,this.file),discard:()=>rmSync(this.pending,{force:true})};
  }
  save(key:string):void { this.write(this.file,key); }
}
