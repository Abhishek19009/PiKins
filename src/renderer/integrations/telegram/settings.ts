import QRCode from 'qrcode';
import type { TelegramState } from '../../../shared/integrations/telegram/types.js';

const node=<K extends keyof HTMLElementTagNameMap>(tag:K,cls='',text='')=>{const el=document.createElement(tag);el.className=cls;el.textContent=text;return el;};
export function telegramSettings(host:HTMLElement,send:(name:string,payload?:unknown)=>Promise<unknown>):void {
  const section=node('section','telegram-settings'),heading=node('h3','','Telegram');
  const intro=node('p','form-hint','Your team, on your phone. Pair once to start with Chief, then switch bots using /bot in Telegram. Messages synchronize automatically. Keep PiKins running; Telegram bot chats are not end-to-end encrypted.');
  const status=node('p','form-hint','Loading Telegram settings…');status.id='telegram-status';status.setAttribute('role','status');status.setAttribute('aria-live','polite');
  const syncStatus=node('p','form-hint');syncStatus.id='telegram-sync-status';syncStatus.setAttribute('role','status');
  const account=node('p','form-hint');
  const setup=node('details','telegram-setup');setup.open=true;const setupTitle=node('summary','','Connect your Telegram bot');
  const steps=node('ol','form-hint');
  for(const text of ['In Telegram, open the verified @BotFather and send /newbot. Choose a name and a username ending in “bot”.','Paste its bot token below. You never need to give PiKins your Telegram password or login code.','Scan the QR, tap Start in Telegram, then confirm your account here.'])steps.append(node('li','',text));
  const token=node('input','input');token.type='password';token.autocomplete='new-password';token.maxLength=140;token.id='telegram-token';token.placeholder='BotFather bot token';token.setAttribute('aria-label','Telegram bot token');
  const tokenField=node('label','field telegram-token-field');tokenField.append(node('span','','Bot token from BotFather'),token);
  const connect=node('button','primary','Connect & pair');connect.id='telegram-connect';
  const setupContent=node('div','telegram-setup-content');setupContent.append(steps,tokenField,connect);setup.append(setupTitle,setupContent);
  const actions=node('div','button-row'),pair=node('button','secondary','New pairing QR'),pause=node('button','secondary','Pause'),disconnect=node('button','danger','Disconnect');
  pair.id='telegram-pair';pause.id='telegram-pause';disconnect.id='telegram-disconnect';actions.append(pair,pause,disconnect);
  const pairing=node('div','telegram-pairing'),qr=node('img'),expiry=node('p','form-hint'),open=node('button','secondary','Open Telegram on this computer'),candidate=node('p','form-hint'),confirm=node('button','primary','Confirm this account'),reject=node('button','secondary','Not me: regenerate QR');
  qr.width=qr.height=220;qr.alt='Scan with your phone to pair your private Telegram chat';qr.id='telegram-qr';confirm.id='telegram-confirm';pairing.append(qr,expiry,open,candidate,confirm,reject);
  const details=node('details','telegram-help');details.append(node('summary','','Telegram tips & attachment limits'),node('p','form-hint','New messages from both sides and supported shared attachments synchronize with the selected bot’s existing desktop conversation. Messages waiting while paused or offline are queued securely. Pairing, /start and /sync populate the recent desktop chat without repeating previously synchronized messages. Telegram cannot notify bots when you merely open a chat. Switching bots does not erase earlier Telegram messages. Desktop-started questions and approvals stay in the app.'),node('p','form-hint','Choose DocFoo with /bot docfoo to query its selected collection directly; incoming attachments are ignored. Other bots accept photos or PDF/DOCX/PPTX/XLSX/text files with a caption. Limits: 20 MB/document, 10 MB/image, 1 MB/text file; 64 MB total. No voice or video.'));
  section.append(heading,intro,status,syncStatus,account,setup,pairing,actions,details);host.append(section);
  let saved:TelegramState|undefined,working=false,timer:ReturnType<typeof setTimeout>|undefined,qrUrl='',generation=0;
  const controls=()=>{
    token.disabled=working;connect.disabled=working||!token.value.trim()||!saved?.secureStorage;
    pair.disabled=working||!saved?.configured||!!saved.owner;pair.hidden=!!saved?.owner;
    pause.disabled=disconnect.disabled=working||!saved?.configured;
    confirm.disabled=working||!saved?.enabled;reject.disabled=working;pause.textContent=saved?.enabled?'Pause':'Resume';
    actions.hidden=!saved?.configured;section.setAttribute('aria-busy',String(working));
  };
  const update=async(value:TelegramState)=>{
    const previousUrl=saved?.pairing?.url,previousOwner=saved?.owner;
    saved=value;status.textContent=value.status;token.placeholder=value.configured?'Token saved securely; paste a new one to replace':'BotFather bot token';
    const activeBot=value.bots?.find(bot=>bot.id===value.recipient||bot.kind===value.recipient)?.name??'Unavailable bot';
    syncStatus.textContent=value.syncIssue??(value.pendingMessages?`${value.pendingMessages} message(s) queued securely${value.enabled?' · delivered when Telegram is reachable.':' · delivered when you resume.'}`:'');
    syncStatus.classList.toggle('telegram-sync-warning',!!value.syncIssue);
    account.textContent=value.owner?`Paired: ${value.owner.name}${value.owner.username?' (@'+value.owner.username+')':''} · @${value.botUsername} · Active bot: ${activeBot}`:value.botUsername?`Bot: @${value.botUsername} · no owner paired yet`:'';
    setupTitle.textContent=value.owner?'Connection & token':'Connect your Telegram bot';if(value.owner&&!previousOwner)setup.open=false;
    steps.hidden=!!value.owner;pairing.hidden=!value.pairing;
    qr.hidden=open.hidden=!value.pairing?.url;candidate.hidden=confirm.hidden=reject.hidden=!value.pairing?.candidate;
    if(value.pairing){
      expiry.textContent=`Pairing expires in ${Math.max(0,Math.ceil((value.pairing.expiresAt-Date.now())/1000))} seconds. Only confirm your own account.`;
      const user=value.pairing.candidate;candidate.textContent=user?`Is this you? ${user.name}${user.username?' (@'+user.username+')':''} · member ${user.userId}`:'';
      if(value.pairing.url&&value.pairing.url!==qrUrl){qrUrl=value.pairing.url;const url=qrUrl;const image=await QRCode.toDataURL(url,{width:220,margin:2,errorCorrectionLevel:'M'});if(section.isConnected&&qrUrl===url)qr.src=image;}
    }else{qr.removeAttribute('src');qrUrl='';}
    if(value.pairing?.url&&value.pairing.url!==previousUrl&&section.isConnected)pairing.scrollIntoView({block:'nearest'});
    controls();
  };
  const load=async()=>{
    if(!section.isConnected)return;const sequence=generation;
    try{const value=await send('telegram:state') as TelegramState;if(section.isConnected&&!working&&sequence===generation)await update(value);}catch(error){status.textContent=error instanceof Error?error.message:'Could not load Telegram settings.';}
    if(section.isConnected&&sequence===generation)timer=setTimeout(()=>{void load();},1000);
  };
  const perform=async(action:string,payload?:unknown)=>{
    if(working)return;working=true;generation++;controls();clearTimeout(timer);
    try{const value=await send(action,payload) as TelegramState;if(action==='telegram:configure')token.value='';if(section.isConnected)await update(value);}
    catch(error){status.textContent=error instanceof Error?error.message:'Telegram setup failed.';}
    finally{working=false;controls();if(section.isConnected)timer=setTimeout(()=>{void load();},1000);}
  };
  token.oninput=controls;connect.onclick=()=>{void perform('telegram:configure',{token:token.value.trim()});};
  pair.onclick=reject.onclick=()=>{void perform('telegram:pair');};confirm.onclick=()=>{void perform('telegram:confirm');};
  pause.onclick=()=>{void perform('telegram:enabled',{enabled:!saved?.enabled});};disconnect.onclick=()=>{void perform('telegram:disconnect');};
  open.onclick=()=>{void send('telegram:open-pairing').catch(error=>{status.textContent=error instanceof Error?error.message:'Could not open Telegram.';});};
  controls();queueMicrotask(()=>{void load();});
}
