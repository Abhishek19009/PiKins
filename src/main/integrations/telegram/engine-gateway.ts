import path from 'node:path';
import type { Engine } from '../../agents/engine.js';
import type { Store } from '../../storage/store.js';
import { Attachments } from '../../media/attachments.js';
import { qnaForView } from '../../agents/qna.js';
import { redactSecrets } from '../../security/redact.js';
import type { TelegramGateway, IncomingFile } from './gateway.js';
import type { ChatImage } from '../../../shared/media/media.js';
import { DOCFOO_ID } from '../../../shared/docfoo/docfoo.js';
import type { TelegramRecipient } from './request.js';

export function engineGateway(engine:Engine,store:Store):TelegramGateway {
  const bots=()=>store.data.bots.map(bot=>({id:bot.id,name:bot.name,handle:bot.handle,kind:bot.id===DOCFOO_ID?'docfoo' as const:bot.role}));
  return {
    bots,
    select:botId=>engine.activate(botId),
    history:botId=>engine.conversationWindow(botId),
    reply(message){
      if(!message.docfooQueryId)return message.text;
      const evidence=engine.docfoo.evidence(message.docfooQueryId);
      return {text:message.text,docfoo:{queryId:message.docfooQueryId,figures:evidence.figures.map(({path,url,markdown})=>({path,url,markdown}))}};
    },
    begin(text:string,files:IncomingFile[],signal:AbortSignal,recipient:TelegramRecipient='chief'){
      if(recipient==='docfoo'||recipient===DOCFOO_ID){
        const queued=engine.isBusy(DOCFOO_ID),task=engine.collaboration.task(DOCFOO_ID,signal);
        const result=(async()=>{
          try{
            signal.throwIfAborted();const answer=await engine.run(DOCFOO_ID,text,undefined,task);
            if(!task.docfooQueryId)throw new Error('DocFoo query result is unavailable.');
            const evidence=engine.docfoo.evidence(task.docfooQueryId);
            return {text:answer,docfoo:{queryId:task.docfooQueryId,figures:evidence.figures.map(({path,url,markdown})=>({path,url,markdown}))}};
          }finally{engine.collaboration.finish(task);}
        })();
        return {rootId:task.root.id,taskId:task.id,result,activity:queued?'Queued behind DocFoo’s existing work. /stop cancels only this Telegram query.':'DocFoo is working…'};
      }
      const chief=recipient==='chief'?store.data.bots.find(bot=>bot.role==='chief'):store.data.bots.find(bot=>bot.id===recipient);
      if(!chief)throw new Error('The selected bot is unavailable. Use /bot to choose another bot.');
      const queued=engine.isBusy(chief.id);
      const task=engine.collaboration.task(chief.id,signal,undefined,undefined,false,'telegram');
      const result=(async()=>{
        let attachment:Awaited<ReturnType<Attachments['data']>>|undefined;
        try{
          signal.throwIfAborted();
          if(files.length)attachment=await new Attachments(engine.files,engine.media).data(chief.id,files.map(file=>({name:file.name,data:file.bytes.toString('base64')})));
          signal.throwIfAborted();
          const message=[text.trim()||`Please analyze attached file(s): ${attachment?.names.join(', ')}`,attachment?.text].filter(Boolean).join('\n\n');
          if(attachment){engine.files.retain(chief.id,attachment.files??[]);for(const image of attachment.images)engine.media.fromContent(image);}
          return await engine.run(chief.id,message,attachment?.images,task,undefined,text);
        }finally{
          if(attachment){engine.files.release(chief.id,attachment.files??[]);engine.media.releaseDraft(attachment.images.map(part=>engine.media.fromContent(part,false)).filter((ref):ref is ChatImage=>!!ref));}
          engine.collaboration.finish(task);
        }
      })();
      return {rootId:task.root.id,taskId:task.id,result,activity:queued?`Queued behind ${chief.name}’s existing desktop work. Resolve any earlier desktop questions/approvals there, or /stop this Telegram request.`:`${chief.name} is working…`};
    },
    pending(rootId){return {
      approvals:store.data.approvals.filter(item=>item.status==='pending'&&item.rootId===rootId).map(item=>({...item,description:redactSecrets(item.description),args:redactSecrets(item.args)})),
      questions:store.data.bots.flatMap(bot=>engine.qna.pendingFor(bot.id)).filter(batch=>batch.rootId===rootId).map(qnaForView),
    };},
    async approve(rootId,id,allow){
      const item=store.data.approvals.find(item=>item.id===id&&item.rootId===rootId&&item.status==='pending');if(!item)return false;
      if(item.expiresAt<=Date.now()){await engine.approvals.respond(id,false,'expired');return false;}
      return engine.approvals.respond(id,allow);
    },
    answer(rootId,botId,id,answers){
      if(!engine.qna.pendingFor(botId).some(item=>item.id===id&&item.rootId===rootId))return false;
      return engine.qna.respond(botId,id,answers);
    },
    cancelQuestion(rootId,botId,id){if(!engine.qna.pendingFor(botId).some(item=>item.id===id&&item.rootId===rootId))return false;return engine.qna.cancel(botId,id);},
    observe:listener=>engine.observeTasks(listener),
    background:rootId=>engine.hasBackgroundWork(rootId),
    tasks:rootId=>store.data.handoffs.filter(item=>item.rootId===rootId&&item.detached),
    cancelTask(rootId,taskId){
      const exchange=store.data.handoffs.find(item=>item.id===taskId&&item.rootId===rootId&&item.detached);
      const chief=store.data.bots.find(bot=>bot.role==='chief');
      return !!exchange&&!!chief&&engine.cancelTask(chief.id,exchange.id);
    },
    readFile(botId,id){const ref=engine.files.get(botId,id,engine.filesForBot(botId));return {name:ref.name,bytes:engine.files.read(botId,ref)};},
    readImage(botId,id){const ref=engine.imagesForBot(botId).find(image=>image.id===id);
      if(!ref)throw new Error('Image is no longer in this conversation.');return {name:ref.name,bytes:engine.media.read(ref)};
    },
    readDocfooFigure(queryId,rel){
      const image=engine.docfoo.image(queryId,rel);return {name:path.posix.basename(rel),bytes:Buffer.from(image.data,'base64')};
    },
    botName:botId=>store.data.bots.find(bot=>bot.id===botId)?.name??'Teammate',
  };
}
