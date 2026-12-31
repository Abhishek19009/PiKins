import type { AppView, Bot, Message, Routine, ComposioAccount, ComposioToolkit, ComposioToolInfo, BotIdentity, ChatDraft, SessionAction, ModelRefreshResult } from "../shared/contracts/ipc.js";
import { mascot } from "./avatars/mascot.js";
import { ANIMAL_NAMES, ANIMAL_SPECIES, avatarKey, avatarVariant, avatarVariantForSpecies, nextAvatarVariant, type AnimalSpecies } from '../shared/avatars/avatar.js';
import { ACCESSORY_OPTIONS, normalizeAccessories, parseAccessories } from '../shared/avatars/avatar-accessories.js';
import { markdown } from "./chat/markdown.js";
import { SmoothReply } from './chat/smooth-reply.js';
import { ProviderAuth } from './providers/provider-auth.js';
import { PROVIDER_ID as PIKINS_PROVIDER_ID } from '../../pikins-model/identity.mjs';
import { VirtualTimeline } from './chat/virtual-timeline.js';
import { TranscriptScroll } from './chat/transcript-scroll.js';
import { takeTranscriptRecord } from './chat/transcript-records.js';
import { MarimoUI } from './integrations/marimo/marimo.js';
import { decorateNotebookLinks } from './integrations/marimo/marimo-links.js';
import { marimoMatches, MARIMO_CATEGORIES } from '../shared/integrations/marimo/marimo.js';
import { conversationEntries, type ConversationEntry } from "./chat/conversation.js";
import { SubagentCard } from './agents/subagent-card.js';
import { SubagentSetupCard } from './agents/subagent-setup-card.js';
import { initialBotSelection, thinkingLevels } from "../shared/agents/bot-selection.js";
import { DEFAULT_BOT_APPEND_PROMPT } from "../shared/agents/prompt-default.js";
import { QnaCard } from "./agents/qna.js";
import { QueryEditor } from "./chat/query-editor.js";
import { MentionAutocomplete, renderMentions } from "./chat/mentions.js";
import { CollaborationCard } from "./agents/collaboration.js";
import type { QueryEditDraft } from "../shared/contracts/ipc.js";
import { applyViewUpdate } from "../shared/contracts/view-update.js";
import { parseMinutes, resourceSettings } from "../shared/app/resources.js";
import { AppearancePreferences } from './app/appearance.js';
import { installReadingControls } from './app/reading-controls.js';
import { AppUpdateCard } from './app/app-update.js';
import { PanelSearch, panelSearchText } from './components/panel-search.js';
import { APPEARANCE_THEMES, CHAT_WIDTHS, validTheme, validChatWidth, type Appearance } from '../shared/app/appearance.js';
import { botUiState, type BotUiState } from '../shared/agents/bot-ui-state.js';
import { activityPhase, activityLabel, activityDetail, updateActivityCue, updateStateIndicator, createActivityPill } from './agents/activity-cue.js';
import { SkillAutocomplete } from './skills/skill-autocomplete.js';
import { SkillsCatalogue } from './skills/skills.js';
import { ChatImages } from './media/images.js';
import { ChatFileCards,filesFromTransfer,attachmentPayload } from './media/attachments.js';
import { providerLogo } from './providers/provider-logos.js';
import { isDocfoo, docfooCollectionName } from '../shared/docfoo/docfoo.js';
import { DocfooUI } from './docfoo/docfoo.js';
import { ModelSelect } from './providers/model-select.js';
import { ContextMenu, type MenuItem } from './components/context-menu.js';
import type { BotCollection } from '../shared/agents/bot-collections.js';
import { AppDialogs, dismissOnBackdrop } from './components/dialogs.js';
import { SidebarDrag } from './sidebar/sidebar-drag.js';
import { SidebarSelection } from './sidebar/sidebar-selection.js';
import { shortcutsSettings } from './settings/shortcuts-settings.js';
import { customOverrides } from './providers/model-overrides.js';
import { koofrSettings } from './integrations/koofr/koofr.js';
import { mountLaunchIntro } from './app/launch-intro.js';
import { telegramSettings } from './integrations/telegram/settings.js';
import { composioSettings } from './integrations/composio/composio-settings.js';
import { AccountsRefresh } from './integrations/composio/accounts-refresh.js';
import { compactionPreferences } from './settings/compaction-settings.js';
import { collapseSettingsSections } from './settings/collapsible-sections.js';
import { docfooDecisionSettings } from './docfoo/docfoo-decision-settings.js';
import { researchSpeechSettings } from './settings/research-speech-settings.js';
import { botPermissions } from './agents/permissions.js';
import { canRememberAction, type ApprovalDecision } from '../shared/security/permissions.js';
import { speechSettings } from '../shared/speech/speech.js';
import { insertSpeechText } from '../shared/speech/speech-audio.js';
import { SpeechComposer } from './speech/speech.js';
import { BrowserWorkspaceUI } from './browser/browser-workspace.js';
import { browserPageUrl } from '../shared/browser/browser-annotations.js';
const launchIntro=mountLaunchIntro();
let speechComposer: SpeechComposer | undefined;
const $=<T extends HTMLElement>(id:string)=>document.getElementById(id) as T;
const send=(name:string,payload?:unknown)=>window.pikins.action(name,payload);
let state:AppView|null=null, panelOpen=false, theater=false, previousPanelOpen=false, attachment:ChatDraft['attachment']=null, search="", toastTimer:ReturnType<typeof setTimeout>|undefined, lastBrowserBounds="";
let sidebarCollapsed=false,catalogueSignature='';
let browserTarget:'none'|'panel'|'theater'='none',shownBrowserBot:string|null=null;
let lastConversationBot='',lastHeaderAvatar='',lastApprovalSignature='',lastRoutineSignature='',lastHandoffSignature='';
const transcriptNodes=new Map<string,{node:HTMLElement;text?:string;time?:number;draft?:boolean;responseState?:Message['responseState'];flow?:SmoothReply;mentionSignature?:string;imageSignature?:string;fileSignature?:string;disposeGallery?:()=>void}>();
const collaborationCards=new Map<string,CollaborationCard>();
const teamQuestionCards=new Map<string,QnaCard>();
const qnaCards=new Map<string,QnaCard>(),seenArrivals=new Set<string>(),loadedConversations=new Set<string>();
const botRows=new Map<string,HTMLButtonElement>();
const botGroups=new Map<string,{section:HTMLElement;header:HTMLButtonElement;name:HTMLElement;count:HTMLElement;body:HTMLElement;empty:HTMLElement}>();
const collapsedBotGroups=new Set<string>();
const sidebarSelection=new SidebarSelection();
function visibleBotIds():string[]{return [...$('bots').querySelectorAll<HTMLElement>('.bot-row')].filter(row=>row.getClientRects().length>0).map(row=>row.dataset.botId!);}
function clearBotSelection():void{sidebarSelection.clear();if(current())renderBots(current()!);}
let browserVisibilityQueue:Promise<unknown>=Promise.resolve();
function showBrowser(botId:string|null){browserVisibilityQueue=browserVisibilityQueue.catch(()=>{}).then(()=>send("browser:show",botId?{botId,visible:true}:{visible:false})).catch(e=>showToast(e instanceof Error?e.message:"Browser unavailable"));}
function el<K extends keyof HTMLElementTagNameMap>(tag:K, cls="", value=""):HTMLElementTagNameMap[K]{const node=document.createElement(tag);if(cls)node.className=cls;if(value)node.textContent=value;return node;}
function showToast(text:string){const node=$("toast");node.textContent=text;node.classList.remove("hidden");clearTimeout(toastTimer);toastTimer=setTimeout(()=>node.classList.add("hidden"),6000);}
let workspaceNoticeBot='',workspaceNoticeFolder:string|null=null,workspaceNoticeTimer:ReturnType<typeof setTimeout>|undefined;
function showWorkspaceNotice(bot:Bot,text:string){
  if(current()?.id!==bot.id)return;
  const notice=$("workspace-notice");notice.textContent=text;notice.title=text;notice.classList.remove("hidden");workspaceNoticeBot=bot.id;workspaceNoticeFolder=current()!.workspace;
  clearTimeout(workspaceNoticeTimer);workspaceNoticeTimer=setTimeout(()=>notice.classList.add("hidden"),5000);
}
async function openWorkspace(){
  const bot=current();if(!bot)return;
  const missing="No workspace selected. Choose a folder in Customize.";
  if(!bot.workspace){showWorkspaceNotice(bot,missing);return;}
  try{if(await send("bot:workspace-open",{botId:bot.id})===false)showWorkspaceNotice(bot,missing);}
  catch(e){showWorkspaceNotice(bot,e instanceof Error?e.message:String(e));}
}
async function perform(action:string,payload?:unknown){try{return await send(action,payload);}catch(e){showToast(e instanceof Error?e.message:String(e));return null;}}
function current():Bot|undefined{return state?.data.bots.find(bot=>bot.id===state?.data.activeBotId);}
const timeline=new VirtualTimeline(),timelineScroll=new TranscriptScroll();
let timelineRoot:HTMLElement|undefined,timelineTop:HTMLElement|undefined,timelineBottom:HTMLElement|undefined,timelineOlder:HTMLButtonElement|undefined,timelineNewer:HTMLButtonElement|undefined;
let timelineEntries:ConversationEntry[]=[],timelineStart=0,timelineEnd=0,historyRevision='',historyArchiveId='',timelineFrame=0,timelinePaint=0,scrollRendering=false;
let historyRequest:{botId:string;revision:string;direction:'older'|'newer'|'latest';done:Promise<void>}|undefined;
let timelineSavedAnchor:ReturnType<typeof timelineAnchor>,timelineTouchY:number|undefined;
function timelineAnchor(){
  const transcript=$('transcript'),top=transcript.getBoundingClientRect().top,bottom=top+transcript.clientHeight;
  for(const node of timelineRoot?.children??[]){const element=node as HTMLElement,rect=element.getBoundingClientRect();if(element.dataset.timelineKey&&rect.bottom>top&&rect.top<bottom)return {key:element.dataset.timelineKey,offset:rect.top-top};}
  return undefined;
}
function restoreTimelineAnchor(anchor:ReturnType<typeof timelineAnchor>){
  if(!anchor)return;const node=transcriptNodes.get(anchor.key)?.node;if(node)$('transcript').scrollTop+=node.getBoundingClientRect().top-$('transcript').getBoundingClientRect().top-anchor.offset;
}
function measureTimeline(){
  let changed=false;
  for(const [key,record] of transcriptNodes){if(!record.node.isConnected)continue;const style=getComputedStyle(record.node),height=record.node.getBoundingClientRect().height+parseFloat(style.marginTop)+parseFloat(style.marginBottom)+8;changed=timeline.measure(key,height)||changed;}
  if(timelineTop&&timelineBottom){timelineTop.style.height=`${timelineEntries[timelineStart]?timeline.offset(timelineEntries[timelineStart]!.key)??0:0}px`;timelineBottom.style.height=`${Math.max(0,timeline.total-(timelineEntries[timelineEnd]?timeline.offset(timelineEntries[timelineEnd]!.key)??timeline.total:timeline.total))}px`;}
  return changed;
}
function queueTimelinePaint(){
  if(timelineFrame||isDocfoo(current()?.id??''))return;
  timelineFrame=requestAnimationFrame(()=>{timelineFrame=0;if(!state||!current()||isDocfoo(current()!.id))return;timelinePaint++;scrollRendering=true;try{renderChat(current()!);}finally{scrollRendering=false;}maybePageHistory();});
}
const timelineResize=new ResizeObserver(()=>{
  if(!timelineRoot||isDocfoo(current()?.id??''))return;
  const transcript=$('transcript');
  if(measureTimeline()){if(timelineScroll.following&&!state?.views.find(view=>view.bot.id===current()?.id)?.history?.hasNewer)transcript.scrollTop=transcript.scrollHeight;else restoreTimelineAnchor(timelineSavedAnchor);timelineScroll.remember(transcript.scrollTop,Math.max(0,transcript.scrollHeight-transcript.clientHeight));queueTimelinePaint();}
});
async function pageHistory(direction:'older'|'newer'|'latest'){
  const bot=current();if(!bot||isDocfoo(bot.id)||queryEditors.has(bot.id))return;
  while(historyRequest){
    if(direction!=='latest')return;
    await historyRequest.done;
    if(current()?.id!==bot.id||queryEditors.has(bot.id))return;
  }
  const payload={botId:bot.id,revision:state?.views.find(view=>view.bot.id===bot.id)?.history?.revision??'',direction};
  const request={...payload,done:Promise.resolve()};historyRequest=request;
  request.done=(async()=>{
    try{if(await send('chat:history',payload))await refreshView();}
    catch(error){if(current()?.id===bot.id)showToast(error instanceof Error?error.message:String(error));}
    finally{if(historyRequest===request){historyRequest=undefined;queueTimelinePaint();}}
  })();
  await request.done;
}
function maybePageHistory(){
  const bot=current(),view=state?.views.find(view=>view.bot.id===bot?.id),transcript=$('transcript');
  if(!bot||isDocfoo(bot.id)||historyRequest||view?.historyError||view?.historyReady===false||queryEditors.has(bot.id))return;
  if(transcript.scrollTop<320&&view?.history?.hasOlder)void pageHistory('older');
  else if(transcript.scrollHeight-transcript.scrollTop-transcript.clientHeight<320&&view?.history?.hasNewer)void pageHistory('newer');
}
function initializeTimeline(docfoo:boolean){
  timelineResize.disconnect();timeline.reset();timelineEntries=[];historyRevision='';historyArchiveId='';historyRequest=undefined;timelineSavedAnchor=undefined;timelineTouchY=undefined;timelineScroll.reset();
  const transcript=$('transcript');transcript.classList.toggle('paged-transcript',!docfoo);
  timelineRoot=docfoo?transcript:el('div','timeline-window');timelineTop=timelineBottom=undefined;
  if(!docfoo){timelineOlder=el('button','history-edge');timelineOlder.type='button';timelineOlder.onclick=()=>void pageHistory('older');timelineOlder.setAttribute('aria-label','Load earlier messages');timelineNewer=el('button','history-edge');timelineNewer.type='button';timelineNewer.onclick=()=>void pageHistory('newer');timelineNewer.setAttribute('aria-label','Load newer messages');timelineTop=el('div','timeline-spacer');timelineBottom=el('div','timeline-spacer');timelineTop.setAttribute('aria-hidden','true');timelineBottom.setAttribute('aria-hidden','true');transcript.append(timelineOlder,timelineTop,timelineRoot,timelineBottom,timelineNewer);timelineResize.observe(transcript);}
}
function timelineEstimate(entry:ConversationEntry){
  if(entry.kind==='day')return 42;
  if(entry.kind==='delivery')return 40;
  if(entry.kind==='subagent_setup')return entry.subagentSetup?.status==='pending'?340:90;
  if(entry.kind==='qna')return 320;if(entry.kind==='images')return 320;if(entry.kind==='files')return 130;if(entry.kind==='collaboration')return 140;
  return 54+Math.ceil((entry.message?.text.length??80)/85)*24+(entry.message?.images?.length?300:0)+(entry.message?.files?.length?100:0);
}
function resizeComposer(){const input=$<HTMLTextAreaElement>('message');input.style.height='auto';input.style.height=`${Math.min(input.scrollHeight,180)}px`;}
function applyAppearance(value:Appearance){
  const transcript=$('transcript'),docfoo=isDocfoo(current()?.id??''),bottom=docfoo?transcript.scrollHeight-transcript.scrollTop-transcript.clientHeight<105:timelineScroll.following&&!state?.views.find(view=>view.bot.id===current()?.id)?.history?.hasNewer;
  if(!docfoo&&!bottom)timelineSavedAnchor=timelineAnchor();
  document.documentElement.dataset.theme=value.theme;document.documentElement.dataset.animations=value.animations?'on':'off';document.documentElement.dataset.chatWidth=value.chatWidth;
  document.documentElement.style.setProperty('--chat-font-size',`${value.chatFontSize}px`);
  $<HTMLInputElement>('font-slider').value=String(value.chatFontSize);$('font-value').textContent=String(value.chatFontSize);
  $('font-slider').setAttribute('aria-valuetext',`${value.chatFontSize} pixels`);
  const theme=$<HTMLSelectElement>('appearance-theme'),animations=$<HTMLInputElement>('appearance-animations');
  if(theme)theme.value=value.theme;if(animations)animations.checked=!value.animations;
  const width=$<HTMLSelectElement>('appearance-chat-width');if(width)width.value=value.chatWidth;
  const size=$('appearance-font-size');if(size)size.textContent=`${value.chatFontSize} px · adjust in the chat header or with Ctrl + mouse wheel`;
  resizeComposer();
  if(bottom)transcript.scrollTop=transcript.scrollHeight;
  if(!docfoo)timelineScroll.remember(transcript.scrollTop,Math.max(0,transcript.scrollHeight-transcript.clientHeight));
  layoutBrowser();
}
const appearance=new AppearancePreferences(send,applyAppearance,showToast);
function teamCatalog():BotIdentity[]{return (state?.data.bots??[]).map(({id,name,handle,color,avatarVariant,accessories})=>({id,name,handle,color,avatarVariant,accessories}));}
function mentionCatalog():BotIdentity[]{const catalog=new Map(teamCatalog().map(bot=>[bot.id,bot]));for(const bot of Object.values(state?.data.botIdentities??{}))if(!catalog.has(bot.id))catalog.set(bot.id,bot);for(const exchange of state?.data.handoffs??[])for(const bot of [exchange.from,exchange.to])if(bot&&!catalog.has(bot.id))catalog.set(bot.id,bot);return [...catalog.values()];}
const activateMention=(botId:string)=>{void perform('activate',{botId});};
function resourceIcon(kind:'globe'|'sleep'|'live'){
  const node=el('span',`resource-icon ${kind}`);node.innerHTML=`<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${kind==='globe'?'<circle cx="12" cy="12" r="9"/><ellipse cx="12" cy="12" rx="4" ry="9"/><path d="M3 12h18"/>':kind==='sleep'?'<path d="M20.5 13A9 9 0 0 1 11 3.5 9 9 0 1 0 20.5 13Z"/>':'<circle cx="12" cy="12" r="7" fill="currentColor" stroke="none"/>'}</svg>`;return node;
}
function icon(bot:Bot){return mascot(bot);}
function syncAvatar(container:HTMLElement,bot:Bot,size:'normal'|'large'='normal'){
  const avatar=container.querySelector<HTMLElement>('.avatar');
  if(avatar&&avatar.dataset.avatarKey!==avatarKey(bot))avatar.replaceWith(mascot(bot,size));
}
function fmt(at:number){return new Date(at).toLocaleString([], {dateStyle:"medium",timeStyle:"short"});}
function clock(at:number){return new Date(at).toLocaleTimeString([], {hour:"numeric",minute:"2-digit"});}
function friendlyError(text:string){
  if(/(?:402|insufficient.balance|out.of.credits|billing)/i.test(text))return "Your model provider needs more credits. Add balance or choose another model in Settings.";
  if(/(?:401|403|unauthori[sz]ed|invalid.api.key)/i.test(text))return "Your model needs a new sign-in. Check Settings & providers.";
  if(/(?:429|rate.limit|too.many.requests)/i.test(text))return "Your model is busy right now. Please try again shortly.";
  return "I couldn't finish that response. Try again, or check your model connection.";
}
function updateWorking(node:HTMLElement,bot:Bot,view:AppView['views'][number]|undefined,motion:BotUiState,now=Date.now()){
  const phase=activityPhase(view,motion);node.dataset.state=motion;node.dataset.phase=phase;
  updateActivityCue(node.querySelector<HTMLElement>('.working-state')!,bot,phase,activityDetail(view,now));
  const label=node.querySelector<HTMLElement>('.working-label')!,text=activityLabel(view,phase,now);setText(label,text);label.hidden=!text;
}
function updateSidebarActivity(row:HTMLElement,bot:Bot,view:AppView['views'][number]|undefined,motion:BotUiState,now=Date.now()){
  const phase=activityPhase(view,motion),label=activityLabel(view,phase,now);
  const preview=label||(bot.summary?bot.summary.replace(/[`*#>]/g,'').slice(0,90):bot.role==='chief'?'Your team is ready':'Ready for a task');
  setText(row.querySelector<HTMLElement>('.bot-preview')!,/^(?:402|\{\s*"message")/.test(preview)?friendlyError(preview):preview);
  row.dataset.state=motion;row.dataset.phase=phase;row.title=phase==='idle'?bot.name:`${bot.name} · ${activityDetail(view,now)}`;
  row.title += search?' · Dragging is unavailable while searching; use Move to.':' · Ctrl+click to select; Shift+click for a range';
  row.setAttribute('aria-label',`${bot.name}${row.classList.contains('pinned-bot')?' · pinned':''}${sidebarSelection.has(bot.id)?' · selected for move':''}${phase==='idle'?'':` · ${label}`}`);
  updateStateIndicator(row.querySelector<HTMLElement>('.bot-signal')!,motion,!!view?.subagentSetups?.some(request=>request.status==='pending'),phase==='writing');
}
function domain(url:string){try{const parsed=new URL(url);return parsed.protocol==='file:'?decodeURIComponent(parsed.pathname.split('/').pop()||'Local file'):parsed.hostname.replace(/^www\./,"");}catch{return "the web";}}
function render(){if(!state)return;appearance.receive(state.data.appearance);if(state.data.docfoo)docfooUI.refreshStudy(state.data.docfoo,state.docfoo);const bot=current();if(!bot)return;
  const modelsKey=JSON.stringify(state.models);if(modelsKey!==catalogueSignature){catalogueSignature=modelsKey;ModelSelect.catalogueChanged();}
  const grants=state.data.composio?.grants.filter(g=>g.botId===bot.id).length??0,installedSkills=state.data.skills?.filter(s=>s.installed).length??0;
  $('plugin-count').textContent=String(grants+installedSkills+(state.marimo?.installed?1:0));$('plugin-count').title=`${grants} app grants for ${bot.name} · ${installedSkills} installed global skills${state.marimo?.installed?' · Marimo installed':''}`;
  marimoUI.update();appsChanged?.();
  const surviving=new Set(state.data.bots.map(item=>item.id));
  for(const id of queryEditors.keys())if(!surviving.has(id))discardQueryEditor(id);
  for(const id of composerDrafts.keys())if(!surviving.has(id))composerDrafts.delete(id);
  for(const id of loadedConversations)if(!surviving.has(id))loadedConversations.delete(id);
  const pendingQuestions=new Set(state.views.flatMap(view=>(view.qna??[]).map(batch=>`${view.bot.id}:qna:${batch.id}`)));
  for(const [key,card] of qnaCards)if(!card.element.isConnected&&!pendingQuestions.has(key))qnaCards.delete(key);
  renderBots(bot);renderChat(bot);renderTeamQuestions(bot);renderTeamSetups(bot);renderApprovals(bot);renderRoutines(bot);renderActivity(bot);renderBrowser(bot);
  const visible=state.views.find(view=>view.bot.id===bot.id);
  if(visible&&(visible.historyReady!==false||visible.historyError))launchIntro.finish(state.data.appearance.animations);
}
function setText(node:HTMLElement,text:string){if(node.textContent!==text)node.textContent=text;}
function renderBots(active:Bot){
  if(sidebarDrag.holding)return;
  const list=$('bots'),bots=state!.data.bots,sidebar=state!.data.sidebar??{pinned:[],collections:[]},byId=new Map(bots.map(bot=>[bot.id,bot]));
  const pinned=new Set(sidebar.pinned),assigned=new Set(sidebar.collections.flatMap(collection=>collection.botIds));
  const definitions:Array<{key:string;name:string;bots:Bot[];collection?:BotCollection;pinned?:boolean}>=[
    {key:'pinned',name:'Pinned',bots:sidebar.pinned.flatMap(id=>byId.has(id)?[byId.get(id)!]:[]),pinned:true},
    {key:'unassigned',name:'Unassigned',bots:bots.filter(bot=>!pinned.has(bot.id)&&!assigned.has(bot.id))},
    ...sidebar.collections.map(collection=>({key:collection.id,name:collection.name,collection,bots:collection.botIds.flatMap(id=>!pinned.has(id)&&byId.has(id)?[byId.get(id)!]:[])})),
  ];
  const targets=new Map<string,{body:HTMLElement;index:number;pinned:boolean}>(),groups=new Set<string>();let groupIndex=0;
  for(const definition of definitions){
    const visible=definition.bots.filter(bot=>bot.name.toLowerCase().includes(search)||!!search&&definition.name.toLowerCase().includes(search));
    if(search&&!visible.length)continue;
    groups.add(definition.key);let group=botGroups.get(definition.key);
    if(!group){
      const section=el('section','bot-collection'),header=el('button','bot-collection-header'),name=el('span','bot-collection-name'),count=el('span','bot-collection-count'),body=el('div','bot-collection-body'),empty=el('p','bot-collection-empty','Drag bots here or use their Move to menu.');
      const arrow=el('span','bot-collection-chevron','›');arrow.setAttribute('aria-hidden','true');header.type='button';header.append(arrow,name,count);body.id=`bot-collection-${definition.key}`;header.setAttribute('aria-controls',body.id);body.append(empty);section.append(header,body);section.dataset.collectionId=definition.key;
      group={section,header,name,count,body,empty};botGroups.set(definition.key,group);
    }
    setText(group.name,definition.name);setText(group.count,String(visible.length));group.section.setAttribute('aria-label',definition.name);group.header.setAttribute('aria-label',definition.name);group.header.title=definition.collection?`${definition.name} · Right-click to rename or reorder`:definition.name;
    group.header.classList.toggle('hidden',!sidebarDrag.active&&(!!definition.pinned||definition.key==='unassigned'&&!sidebar.collections.length&&!sidebar.pinned.length));
    group.section.classList.toggle('bot-empty-destination',!definition.collection&&!visible.length);
    group.body.classList.toggle('pinned-bots',!!definition.pinned);
    const collapsed=!definition.pinned&&!search&&(definition.collection?.collapsed??collapsedBotGroups.has(definition.key));group.header.setAttribute('aria-expanded',String(!collapsed));group.body.classList.toggle('hidden',collapsed);group.empty.classList.toggle('hidden',visible.length>0);
    group.header.onclick=()=>{if(definition.collection)void perform('sidebar:collection-collapse',{id:definition.key,collapsed:!definition.collection.collapsed});else{if(collapsedBotGroups.has(definition.key))collapsedBotGroups.delete(definition.key);else collapsedBotGroups.add(definition.key);renderBots(active);}};
    group.header.oncontextmenu=definition.collection?event=>collectionMenu(definition.key,group!.header,event):null;
    group.header.onkeydown=definition.collection?event=>{if(event.key==='ContextMenu'||event.shiftKey&&event.key==='F10')collectionMenu(definition.key,group!.header,event);}:null;
    for(const [index,bot] of visible.entries())targets.set(bot.id,{body:group.body,index,pinned:!!definition.pinned});
    if(list.children[groupIndex]!==group.section)list.insertBefore(group.section,list.children[groupIndex]??null);groupIndex++;
  }
  for(const [key,group] of botGroups)if(!groups.has(key)){group.section.remove();botGroups.delete(key);}
  $<HTMLButtonElement>('create-bot-collection').disabled=sidebar.collections.length>=100;
  for(const [id,target] of targets){
    const bot=byId.get(id)!;let row=botRows.get(bot.id);
    if(!row){row=el('button','bot-row');row.type='button';row.dataset.botId=bot.id;const texts=el('span','bot-text'),top=el('span','bot-row-top');top.append(el('span','bot-name'),el('span','bot-time'));texts.append(top,el('span','bot-preview'),el('span','pinned-bot-collection hidden'));const face=el('span','bot-avatar');face.append(icon(bot),el('span','pi-presence'),el('span','bot-signal'));row.append(face,texts);row.onclick=event=>{if(sidebarDrag.suppressClick())return;const selecting=sidebarSelection.click(bot.id,event,visibleBotIds(),current()?.id??bot.id);if(current())renderBots(current()!);if(!selecting)void perform('activate',{botId:bot.id});};row.oncontextmenu=event=>botMenu(bot.id,row!,event);row.onkeydown=event=>{if(event.key==='ContextMenu'||event.shiftKey&&event.key==='F10')botMenu(bot.id,row!,event);else sidebarDrag.reorder(event,bot.id);};botRows.set(bot.id,row);}
    sidebarDrag.bindRow(row,bot.id);
    row.classList.toggle('selected',bot.id===active.id);row.classList.toggle('pinned-bot',target.pinned);
    row.setAttribute('aria-current',bot.id===active.id?'page':'false');
    const collection=sidebar.collections.find(item=>item.botIds.includes(bot.id)),badge=row.querySelector<HTMLElement>('.pinned-bot-collection')!;
    setText(badge,collection?.name??'');badge.title=collection?.name??'';badge.classList.toggle('hidden',!target.pinned||!collection);
    syncAvatar(row,bot);
    const title=row.querySelector<HTMLElement>(".bot-name")!,time=row.querySelector<HTMLElement>(".bot-time")!;
    if(title.dataset.name!==bot.name||title.dataset.role!==bot.role){title.replaceChildren(document.createTextNode(bot.name));if(bot.role==="chief"&&bot.name.toLowerCase()!=='chief')title.append(el("small","chief-mark"," Chief"));title.dataset.name=bot.name;title.dataset.role=bot.role;}setText(time,clock(bot.updatedAt));
    const view=state!.views.find(v=>v.bot.id===bot.id),motion=botUiState(bot.id,view,state!.data.approvals);updateSidebarActivity(row,bot,view,motion);
    const presence=row.querySelector<HTMLElement>('.pi-presence')!;presence.classList.toggle('hidden',isDocfoo(bot.id));const piState=view?.piState??'snoozed',live=piState==='live';
    if(presence.dataset.state!==piState){presence.replaceChildren(resourceIcon(live?'live':'sleep'));presence.dataset.state=piState;presence.setAttribute('role','img');presence.title=piState==='waking'?'Waking Pi…':live?'Pi live · loaded in memory':'Pi snoozed · wakes for new work';presence.setAttribute('aria-label',presence.title);}
    let globe=title.querySelector<HTMLElement>('.globe');
    if((view?.browserTabs??0)>0){if(!globe){globe=resourceIcon('globe');globe.setAttribute('role','img');title.append(globe);}globe.title=`${view!.browserTabs} live browser tab${view!.browserTabs===1?'':'s'}`;globe.setAttribute('aria-label',globe.title);}else globe?.remove();
    const signal=row.querySelector<HTMLElement>('.bot-signal')!;signal.style.setProperty('--state-color',bot.color);
    const interrupted=state!.data.approvals.some(a=>a.botId===bot.id&&a.status==='interrupted');
    signal.classList.toggle('unread-indicator',motion==='idle'&&!!view?.unreadCollaboration);signal.classList.toggle('interrupted-indicator',motion==='idle'&&interrupted);
    row.dataset.state=motion;
    if(target.body.children[target.index]!==row)target.body.insertBefore(row,target.body.children[target.index]??null);
  }
  for(const [id,row] of botRows){if(!byId.has(id)){row.remove();botRows.delete(id);}else if(!targets.has(id))row.remove();}
  sidebarSelection.retain(new Set(visibleBotIds()));
  for(const [id,row] of botRows){row.classList.toggle('bulk-selected',sidebarSelection.has(id));row.setAttribute('aria-pressed',String(sidebarSelection.has(id)));}
  $('bot-selection-actions').classList.toggle('hidden',!sidebarSelection.size);
  setText($('bot-selection-count'),`${sidebarSelection.size} selected`);
}
const subagentCards=new Map<string,SubagentCard>(),subagentDisclosure=new Map<string,boolean>();
const subagentSetupCards=new Map<string,SubagentSetupCard>();
function browserActivityCard(){
  const card=el("section","browser-activity-card"),glyph=el("span","browser-activity-glyph","▣"),labels=el("div","browser-activity-copy");
  labels.append(el("strong","","Browser"),el("span","browser-activity-summary"));
  const open=el("button","browser-activity-open","View browser ↗");open.onclick=openSidePanel;
  card.append(glyph,labels,open);return card;
}
function updateBrowserActivity(card:HTMLElement,entry:ConversationEntry){
  const browser=state?.browser,where=browser?.private?"Private page":browser?.url?domain(browser.url):"A web page";
  const steps=entry.steps?.length??0;
  setText(card.querySelector<HTMLElement>(".browser-activity-summary")!,`${where} · ${steps} browser action${steps===1?"":"s"}`);
}
let lastModelOptions='',lastThinkingOptions='',lastAttachment='';
const pendingSends=new Set<string>(),pendingHistory=new Map<string,SessionAction>(),composerDrafts=new Map<string,ChatDraft>();
const attachmentQueues=new Map<string,Promise<void>>(),attachmentEpochs=new Map<string,number>();
const queryEditors=new Map<string,QueryEditor>();
const queryEditorGenerations=new Map<string,string>();
const composerMentions=new MentionAutocomplete($<HTMLTextAreaElement>('message'),teamCatalog,()=>current()?.id);
const skillCatalog=()=>state?.data.skills??[];
const composerSkills=new SkillAutocomplete($<HTMLTextAreaElement>('message'),skillCatalog);
const chatImages=new ChatImages(send,openDialog,showToast);
const docfooUI=new DocfooUI(send,openDialog,showToast,()=>void settingsDialog('providers'));
const chatModelSelect=new ModelSelect($<HTMLSelectElement>('model'),'Model',{picker:$<HTMLDetailsElement>('model-picker'),label:$('model-value'),list:$('model-choices')});
const sidebarContext=new ContextMenu(()=>{if(current())renderBrowser(current()!);});
const dialogs=new AppDialogs(()=>{ModelSelect.closeOpen();sidebarContext.close(false);if(current())renderBrowser(current()!);marimoUI.syncVisibility();});
const browserWorkspace=new BrowserWorkspaceUI(perform,(title,message)=>dialogs.confirm({title,message,confirmLabel:'Close tab',danger:true}));
const sidebarDrag=new SidebarDrag($('bots'),{sidebar:()=>state?.data.sidebar??{pinned:[],collections:[]},filtered:()=>!!search,changed:()=>{sidebarContext.close(false);if(current())renderBots(current()!);},selected:id=>sidebarSelection.forAction(id,visibleBotIds()),move:async(botIds,sectionId,beforeBotId)=>{const result=await perform('bots:place',{botIds,sectionId,beforeBotId});if(result){sidebarSelection.remove(botIds);if(current())renderBots(current()!);}return result;},error:error=>showToast(error instanceof Error?error.message:String(error))});
ModelSelect.onVisibilityChange=()=>{if(current())renderBrowser(current()!);};
ModelSelect.onRefresh=async()=>{try{const result=await send('models:refresh') as ModelRefreshResult;await refreshView();ModelSelect.catalogueChanged();showToast(result.aborted?'Catalogue refresh timed out. Cached models are still available.':result.errors.length?`Catalogue refreshed with some errors: ${result.errors.map(item=>`${item.provider}: ${item.message}`).join(' · ')}`:'Model catalogue refreshed.');}catch(error){showToast(error instanceof Error?error.message:String(error));}};
function showSidebarMenu(source:HTMLElement,event:MouseEvent|KeyboardEvent,items:MenuItem[]):void {ModelSelect.closeOpen();sidebarContext.open(source,event,items);}
function botMenu(id:string,source:HTMLElement,event:MouseEvent|KeyboardEvent):void {
  const ids=sidebarSelection.forAction(id,visibleBotIds());
  if(ids.length>1){showSidebarMenu(source,event,[{label:`Move ${ids.length} bots to`,icon:'folder',children:()=>bulkMoveItems(ids)}]);return;}
  if(!sidebarSelection.has(id))clearBotSelection();
  const sidebar=state?.data.sidebar??{pinned:[],collections:[]},pinned=sidebar.pinned.includes(id);
  showSidebarMenu(source,event,[
    {label:pinned?'Unpin':'Pin',icon:'pin',action:()=>void perform('bot:pin',{botId:id,pinned:!pinned})},
    {label:'Move to',icon:'folder',children:()=>{
      const collections=state?.data.sidebar?.collections??[],assigned=collections.find(collection=>collection.botIds.includes(id));
      return [{label:'Unassigned',checked:!assigned,action:()=>void perform('bot:move',{botId:id,collectionId:null})},...collections.map(collection=>({label:collection.name,checked:collection.id===assigned?.id,action:()=>void perform('bot:move',{botId:id,collectionId:collection.id})})),{separator:true},{label:'New collection',icon:'new',disabled:collections.length>=100,action:()=>void createBotCollection(id)}];
    }},
    {label:'Delete bot',icon:'trash',danger:true,disabled:!state?.data.bots.some(bot=>bot.id===id&&bot.role!=='chief'&&!isDocfoo(id))||!!state?.views.find(view=>view.bot.id===id)?.busy,action:()=>{const bot=state?.data.bots.find(item=>item.id===id);if(bot)void deleteBot(bot);}},
  ]);
}
async function deleteBot(bot:Bot,closeEditor=false):Promise<void> {
  if(isDocfoo(bot.id)||bot.role==='chief')return;
  if(await dialogs.confirm({title:`Delete ${bot.name}?`,message:`Delete ${bot.name} and its routines? Chat files remain in local app data for recovery.`,confirmLabel:'Delete bot',danger:true})&&await perform('bot:delete',{botId:bot.id})){
    if(closeEditor)closeDialog();await refreshView();
  }
}
function bulkMoveItems(botIds:string[]):MenuItem[]{
  const collections=state?.data.sidebar?.collections??[];
  const move=async(collectionId:string|null)=>{if(await perform('bots:move',{botIds,collectionId}))clearBotSelection();};
  return [{label:'Unassigned',action:()=>void move(null)},...collections.map(collection=>({label:collection.name,action:()=>void move(collection.id)})),{separator:true},{label:'New collection',icon:'new',disabled:collections.length>=100,action:()=>void createBotCollection(botIds)}];
}
async function createBotCollection(botId?:string|string[],rename=false):Promise<void> {
  const id=await perform('sidebar:collection-create',Array.isArray(botId)?{botIds:botId}:botId?{botId}:undefined);if(typeof id!=='string')return;
  sidebarSelection.clear();search='';$<HTMLInputElement>('search').value='';await refreshView();const group=botGroups.get(id);group?.header.focus({preventScroll:true});group?.section.scrollIntoView({block:'nearest'});
  if(rename)renameBotCollection(id);
}
function collectionMenu(id:string,source:HTMLElement,event:MouseEvent|KeyboardEvent):void {
  const collections=state?.data.sidebar?.collections??[],index=collections.findIndex(collection=>collection.id===id);if(index<0)return;
  showSidebarMenu(source,event,[
    {label:'Rename',icon:'rename',action:()=>renameBotCollection(id)},
    {label:'Move up',icon:'up',disabled:index===0,action:()=>void perform('sidebar:collection-reorder',{id,direction:'up'})},
    {label:'Move down',icon:'down',disabled:index===collections.length-1,action:()=>void perform('sidebar:collection-reorder',{id,direction:'down'})},
    {separator:true},
    {label:'Delete collection',icon:'trash',danger:true,action:()=>void deleteBotCollection(id)},
  ]);
}
async function deleteBotCollection(id:string):Promise<void> {
  const collection=state?.data.sidebar?.collections.find(item=>item.id===id);if(!collection)return;
  if(!await dialogs.confirm({title:'Delete collection?',message:`Delete "${collection.name}"? Bots will move to Unassigned. Pinned bots stay pinned. No bots or chats will be deleted.`,confirmLabel:'Delete collection',danger:true}))return;
  if(await perform('sidebar:collection-delete',{id})){
    collapsedBotGroups.delete('unassigned');await refreshView();$('create-bot-collection').focus({preventScroll:true});
  }
}
function renameBotCollection(id:string):void {
  const collection=state?.data.sidebar?.collections.find(item=>item.id===id);if(!collection)return;
  openDialog('Rename collection',body=>{
    const input=field('Collection name',collection.name) as HTMLInputElement&{wrapper:HTMLElement},actions=dialogActions(body),save=el('button','primary','Save');input.maxLength=70;body.append(input.wrapper);actions.main.append(save);
    input.oninput=()=>{save.disabled=!input.value.trim();};save.onclick=async()=>{if(!input.value.trim())return;save.disabled=true;try{if(await perform('sidebar:collection-rename',{id,name:input.value}))closeDialog();}finally{save.disabled=false;}};
    input.onkeydown=event=>{if(event.key==='Enter'){event.preventDefault();save.click();}};setTimeout(()=>{input.focus();input.select();},0);
  });
}
function docfooReply(botId:string,text:string):HTMLElement|undefined {
  const ids=new Set(state?.views.find(view=>view.bot.id===botId)?.collaborations?.filter(exchange=>(exchange.fromId===botId||exchange.reportedToId===botId)&&isDocfoo(exchange.toId)&&exchange.status==='done').map(exchange=>exchange.docfooQueryId));
  return docfooUI.reply(text,state?.data.docfoo?.queries.filter(query=>ids.has(query.id))??[]);
}
function docfooAnswer(id:string,allowReplay=false):HTMLElement|undefined { const query=state?.data.docfoo?.queries.find(item=>item.id===id); return query?.result?docfooUI.answer(id,query.result,docfooCollectionName(query.scope,query.library===state?.data.docfoo?.library?state.data.docfoo.collections:undefined),allowReplay?query:undefined):undefined; }
const chatFiles=new ChatFileCards(send,openDialog,showToast);
const skillsUI=new SkillsCatalogue({send,open:openDialog,reopen:()=>openPlugins('skills'),refresh:refreshView,notify:showToast,catalog:skillCatalog,confirm:options=>dialogs.confirm(options)});
const marimoUI=new MarimoUI({send,open:openDialog,close:closeDialog,view:()=>state,confirm:options=>dialogs.confirm(options),notify:showToast,blocked:()=>dialogs.isOpen||ModelSelect.isOpen||sidebarContext.isOpen});
let disposeDraftGallery:(()=>void)|undefined;
function discardQueryEditor(botId:string){queryEditors.get(botId)?.dispose();queryEditors.delete(botId);queryEditorGenerations.delete(botId);}
function historyBusy(botId:string){return !!state?.views.find(view=>view.bot.id===botId)?.busy||pendingSends.has(botId)||pendingHistory.has(botId);}
function applyDraft(draft:ChatDraft){($<HTMLTextAreaElement>("message")).value=draft.text;attachment=draft.attachment;resizeComposer();}
function updateComposer(bot:Bot,view:AppView['views'][number]|undefined){
  const busy=historyBusy(bot.id),editing=pendingHistory.get(bot.id)??view?.sessionAction;
  $<HTMLTextAreaElement>("message").disabled=!!editing;$<HTMLButtonElement>("attach").disabled=!!editing;
  const docfoo=isDocfoo(bot.id);$('attach').classList.toggle('hidden',docfoo);
  const queryReady=!!state?.docfoo?.installed&&state.docfoo.decisionRoutingSupported!==false&&!!state.docfoo.answerReady&&state.data.docfoo?.scope!==null&&!!state.docfoo.graphs.includes(state.data.docfoo?.scope??'\u0000')&&!state.data.docfoo?.collections?.[state.data.docfoo.scope??'']?.needsPreparation;
  if(docfoo)$<HTMLTextAreaElement>('message').disabled=!queryReady;
  $("stop").classList.toggle("hidden",!busy);$("send").classList.toggle("hidden",busy);
  $<HTMLButtonElement>('send').disabled=queryEditors.has(bot.id)||attachmentQueues.has(bot.id)||docfoo&&!queryReady;$('send').title=attachmentQueues.has(bot.id)?'Wait for files to finish attaching.':queryEditors.has(bot.id)?'Finish or cancel the inline edit before sending a new message.':'Send message';
  const model=$<HTMLSelectElement>('model'),modelSignature=JSON.stringify(state!.models);model.disabled=busy||docfoo;
  if(modelSignature!==lastModelOptions){chatModelSelect.setModels(state!.models,'Bot default',true);lastModelOptions=modelSignature;}
  const effectiveKey=view?.modelKey??bot.modelKey??bot.defaultModelKey,effectiveModel=state!.models.find(m=>m.key===effectiveKey);
  const modelName=effectiveModel?`${effectiveModel.name} · ${effectiveModel.provider}`:effectiveKey||'Automatic model selection';
  chatModelSelect.setValue(bot.modelKey||'',effectiveKey?modelName:'Bot default',effectiveKey??undefined);$('model-picker').title=modelName;
  const thinking=$("thinking") as HTMLSelectElement,thinkingSignature=`${bot.defaultThinking}|${view?.levels?.join('|')??''}`;
  if(thinkingSignature!==lastThinkingOptions){thinking.replaceChildren(new Option(`Bot default${bot.defaultThinking?` · ${bot.defaultThinking}`:""}`,""));for(const level of view?.levels??[])thinking.add(new Option(level.charAt(0).toUpperCase()+level.slice(1),level));lastThinkingOptions=thinkingSignature;}
  if(document.activeElement!==thinking&&thinking.value!==(bot.thinking??""))thinking.value=bot.thinking??"";
  $("session-stats").classList.toggle("hidden",!view?.usage);
  if(view?.usage){
    const usage=view.usage,context=$("context-tokens"),known=usage.contextTokens!==undefined;
    setText(context,known?`${usage.contextEstimated?'≈ ':''}${usage.contextTokens!.toLocaleString()} tokens`:'Not available');
    context.dataset.estimated=String(!!usage.contextEstimated);
    context.title=!known?'Current context is available once the chat loads.':usage.contextEstimated?'Estimated current chat context; refreshed when the provider reports usage.':'Current context in tokens, not cumulative usage.';
    setText($("session-cost"),`$${usage.cost.toFixed(3)}`);
  }
  const draftSignature=JSON.stringify(attachment);
  if(draftSignature!==lastAttachment){
    disposeDraftGallery?.();const chip=$('attachment-chip');chip.replaceChildren();
    if(attachment){
      const legacyNames=[...attachment.names];for(const file of attachment.files??[]){const index=legacyNames.indexOf(file.name);if(index>=0)legacyNames.splice(index,1);}
      if(legacyNames.length){
        const text=el('button','chip',`▤ ${legacyNames.join(', ')}  ×`);text.title='Remove all attachments';text.setAttribute('aria-label','Remove all attachments');text.onclick=()=>{const id=attachment?.id;attachment=null;attachmentEpochs.set(bot.id,(attachmentEpochs.get(bot.id)??0)+1);if(id)void perform('chat:discard-attachment',{botId:bot.id,id});updateComposer(bot,view);};chip.append(text);
      }
      if(attachment.files?.length)chip.append(chatFiles.cards(attachment.files,bot.id,async file=>{await queueAttachment(bot,async previousId=>previousId?await send('chat:remove-file',{botId:bot.id,attachmentId:previousId,fileId:file.id}) as ChatDraft['attachment']:null,true);if(current()?.id===bot.id)$<HTMLTextAreaElement>('message').focus();}));
      if(attachment.images?.length){const gallery=chatImages.gallery(attachment.images,bot.id);chip.append(gallery.element);disposeDraftGallery=gallery.dispose;}
    }
    lastAttachment=draftSignature;
  }
  for(const button of $('attachment-chip').querySelectorAll<HTMLButtonElement>('.chat-file-remove'))button.disabled=!!editing||attachmentQueues.has(bot.id);
  ($('message') as HTMLTextAreaElement).placeholder=docfoo?(queryReady?'Ask DocFoo about this collection':state?.docfoo?.decisionRoutingSupported===false?'Update DocFoo for decision-model settings':'Open DocFoo’s space to install or choose a graph'):`Message ${bot.name} · @ teammate · # skill`;
  if(docfoo){composerMentions.close();composerSkills.close();}else{composerMentions.update();composerSkills.update();}
  speechComposer?.sync();
}
let lastChatFrame:unknown[]=[];
function renderChat(bot:Bot){
  const view=state!.views.find(v=>v.bot.id===bot.id),headKey=avatarKey(bot);
  if(lastHeaderAvatar!==headKey){$("bot-icon").replaceWith(Object.assign(icon(bot),{id:"bot-icon"}));lastHeaderAvatar=headKey;}
  const docfoo=isDocfoo(bot.id);
  for(const id of ['edit-bot','open-workspace','more-options'])$(id).classList.toggle('hidden',docfoo);
  $('clear-chat').classList.toggle('hidden',!docfoo);
  $('docfoo-browse').classList.toggle('hidden',!docfoo);$<HTMLButtonElement>('docfoo-browse').disabled=!state?.docfoo?.installed;
  setText($("bot-title"),bot.name);$("chief-badge").classList.toggle("hidden",bot.role!=="chief");
  $('compaction-notice').classList.toggle('hidden',docfoo||!view?.trimming);
  setText($("workspace-label"),bot.workspace||"none");$("workspace-label").title=bot.workspace||"No coding workspace selected. Choose a folder in Customize.";
  $("open-workspace").title=bot.workspace?`Open workspace · ${bot.workspace}`:"Open bot workspace";
  if(!$("workspace-notice").classList.contains("hidden")&&(workspaceNoticeBot!==bot.id||workspaceNoticeFolder!==bot.workspace)){clearTimeout(workspaceNoticeTimer);$("workspace-notice").classList.add("hidden");}
  const strip=document.querySelector<HTMLElement>('.workspace-strip > span')!;strip.textContent=docfoo?'Knowledge graph:':'Workspace:';
  if(docfoo){setText($('workspace-label'),state!.data.docfoo?.scope===null?'No graph in use yet':docfooCollectionName(state!.data.docfoo?.scope??'',state!.data.docfoo?.collections));$('workspace-label').title='DocFoo answers only from the graph you choose in its space.';}
  const transcript=$("transcript"),switched=lastConversationBot!==bot.id;
  if(switched&&docfoo){theater=false;$('browser-dim').classList.add('hidden');if(!state!.data.docfoo?.library||state!.data.docfoo.scope===null)panelOpen=true;}
  const animate=!switched&&loadedConversations.has(bot.id);
  if(view?.historyReady!==false)loadedConversations.add(bot.id);
  if(switched){
    speechComposer?.cancelRecording();
    composerMentions.close();composerSkills.close();for(const editor of queryEditors.values())editor.closeSuggestions();
    if(lastConversationBot)composerDrafts.set(lastConversationBot,{text:$<HTMLTextAreaElement>("message").value,attachment});
    applyDraft(composerDrafts.get(bot.id)??{text:"",attachment:null});
    for(const card of subagentSetupCards.values())card.closePickers();
    setResponseOptions(false);seenArrivals.clear();for(const record of transcriptNodes.values()){record.disposeGallery?.();record.flow?.dispose();}for(const card of collaborationCards.values())card.dispose();collaborationCards.clear();subagentCards.clear();transcriptNodes.clear();transcript.replaceChildren();initializeTimeline(docfoo);lastConversationBot=bot.id;lastModelOptions='';lastThinkingOptions='';
  }
  const motion=botUiState(bot.id,view,state!.data.approvals);
  const frame=[bot.id,view?.messages,view?.draft,view?.pendingReplies,view?.collaborations,JSON.stringify(view?.subagents??[]),JSON.stringify(view?.subagentSetups??[]),state?.models,view?.history,view?.historyReady,view?.historyError,timelinePaint,JSON.stringify(view?.qna),state!.data,historyBusy(bot.id),pendingHistory.get(bot.id),view?.sessionAction,queryEditors.get(bot.id),state?.browser?.url,motion];
  if(!switched&&frame.every((value,index)=>value===lastChatFrame[index])){const working=transcriptNodes.get(`${bot.id}:working`);if(working)updateWorking(working.node,bot,view,motion);updateComposer(bot,view);return;}
  lastChatFrame=frame;
  const rollover=!switched&&!!view?.history?.archiveId&&historyArchiveId!==view.history.archiveId;
  const reset=switched||!docfoo&&!!view?.history&&historyRevision!==view.history.generation&&!rollover;
  const latestReady=historyRequest?.direction==='latest'&&!view?.history?.hasNewer;
  const navigating=!!historyRequest&&!latestReady;
  if(!docfoo&&(reset||latestReady))timelineScroll.reset();
  const nearBottom=reset||!navigating&&(docfoo?transcript.scrollHeight-transcript.scrollTop-transcript.clientHeight<105:timelineScroll.following&&!scrollRendering),position=transcript.scrollTop,anchor=!reset&&!latestReady&&(!nearBottom||navigating)?timelineAnchor():undefined;
  if(view?.history){historyRevision=view.history.generation;historyArchiveId=view.history.archiveId??'';}
  const messages=view?.draft||view?.pendingReplies?.length?[...view.messages,...view.pendingReplies??[],...(view.draft?[view.draft]:[])]:view?.messages??[],entries=conversationEntries(bot.id,messages,!view?.history?.hasNewer&&state?.browser?.botId===bot.id?state.browser.url:undefined,view?.history?.hasNewer?[]:view?.qna?.filter(batch=>batch.botId===bot.id),view?.collaborations,view?.history?.hasNewer?[]:view?.subagents,view?.history?.hasNewer?[]:view?.subagentSetups);
  const identities=mentionCatalog(),availableIds=new Set(state!.data.bots.map(item=>item.id)),mentionSignature=JSON.stringify([identities,[...availableIds]]);
  const queryEditor=queryEditors.get(bot.id);
  if(queryEditor&&view?.historyReady!==false&&(view?.history?.generation!==queryEditorGenerations.get(bot.id)||!view?.history?.hasOlder&&!view?.history?.hasNewer)&&!messages.some(message=>message.role==='user'&&message.id===queryEditor.entryId&&!message.readOnly))discardQueryEditor(bot.id);
  const busy=historyBusy(bot.id),clear=$<HTMLButtonElement>("clear-chat");
  clear.disabled=busy||view?.historyReady===false||!(view?.hasHistory??messages.length);
  clear.title=busy?'Wait until this bot finishes, or press Stop first.':'Clear DocFoo chat; keep the document library';
  if(!entries.length)entries.push({key:`${bot.id}:${view?.historyError?'error':view?.historyReady===false?'loading':'empty'}`,kind:'day',label:''});
  const wanted=new Set<string>();
  const delegated=entries.some(entry=>entry.kind==='subagent'&&entry.subagent?.state==='running');
  if(!view?.history?.hasNewer&&(view?.busy||motion!=='idle')&&(!delegated||motion==='approval'||motion==='qna'))entries.push({key:`${bot.id}:working`,kind:'day',label:''});
  const root=timelineRoot??transcript;
  let range={start:0,end:entries.length,top:0,bottom:0,total:0};
  if(!docfoo){
    timelineEntries=entries;timeline.set(entries.map(entry=>({key:entry.key,estimate:timelineEstimate(entry)})));
    if(timelineOlder&&timelineNewer){timelineOlder.classList.toggle('hidden',!view?.history?.hasOlder);timelineNewer.classList.toggle('hidden',!view?.history?.hasNewer);timelineOlder.disabled=timelineNewer.disabled=!!historyRequest;setText(timelineOlder,historyRequest?.direction==='older'?'Loading earlier messages…':'↑ Earlier messages');setText(timelineNewer,historyRequest?.direction==='newer'?'Loading newer messages…':'↓ Newer messages');}
    const origin=22+(view?.history?.hasOlder?40:0),anchorPosition=anchor?timeline.offset(anchor.key):undefined;
    const target=latestReady||nearBottom&&!view?.history?.hasNewer?Math.max(0,timeline.total-transcript.clientHeight):anchorPosition!==undefined?origin+anchorPosition-anchor!.offset:position;
    range=timeline.range(Math.max(0,target-origin),transcript.clientHeight,queryEditors.has(bot.id));timelineStart=range.start;timelineEnd=range.end;
    timelineTop!.style.height=`${range.top}px`;timelineBottom!.style.height=`${range.bottom}px`;
    $('chat-latest').classList.toggle('hidden',!view?.history?.hasNewer);$<HTMLButtonElement>('chat-latest').disabled=!!historyRequest;$('chat-latest').textContent=view?.busy?'↓ Latest messages · bot is working':'↓ Latest messages';
  }else $('chat-latest').classList.add('hidden');
  for(let index=range.start;index<range.end;index++){
    const entry=entries[index]!;
    wanted.add(entry.key);let record=takeTranscriptRecord(transcriptNodes,entry.key,entry.message,wanted);
    if(!record){
      let node:HTMLElement;
      if(entry.key.endsWith(':error')){node=el('button','history-error',`${view?.historyError} · Retry`);(node as HTMLButtonElement).type='button';node.onclick=()=>void pageHistory('latest');}
      else if(entry.key.endsWith(':loading'))node=el('div','history-loading','Loading conversation…');
      else if(entry.key.endsWith(':empty')){node=el('div','empty-chat');node.append(mascot(bot,'large'),el('h1','',bot.role==='chief'?'What can your team do today?':`Meet ${bot.name}`),el('p','',bot.role==='chief'?'Ask Chief to coordinate your bots, or give any teammate a task.':docfoo?'Discovers complex cross patterns from large books & documents within seconds. Keeps figures, layout and references intact. Ask me anything from your scans.':'Ready when you are. Send a message to get started.'));}
      else if(entry.key.endsWith(':working')){node=el('div','working');node.append(el('span','working-state activity-cue'),createActivityPill());}
      else if(entry.kind==='qna'){
        let card=qnaCards.get(entry.key);if(!card){card=new QnaCard(entry.qna!,send);qnaCards.set(entry.key,card);}node=card.element;
      }
      else if(entry.kind==='collaboration'){
        if(entry.exchanges?.length){let card=collaborationCards.get(entry.key);if(!card){card=new CollaborationCard(activateMention,id=>docfooAnswer(id,false));collaborationCards.set(entry.key,card);}node=card.element;}
        else node=el('div','collaboration-legacy',entry.label??'Earlier teammate exchange');
      }
      else if(entry.kind==='subagent_setup'){
        let card=subagentSetupCards.get(entry.key);if(!card){card=new SubagentSetupCard(entry.subagentSetup!,send,()=>void settingsDialog('providers'));subagentSetupCards.set(entry.key,card);}node=card.element;
      }
      else if(entry.kind==='subagent'){
        let card=subagentCards.get(entry.key);if(!card){card=new SubagentCard(subagentDisclosure.get(entry.key)??false,open=>{subagentDisclosure.set(entry.key,open);if(subagentDisclosure.size>500)subagentDisclosure.delete(subagentDisclosure.keys().next().value!);});subagentCards.set(entry.key,card);}node=card.element;
      }
      else if(entry.kind==='browser')node=browserActivityCard();
      else if(entry.kind==='images')node=el('div','message assistant shared-images');
      else if(entry.kind==='files')node=el('div','message assistant shared-files');
      else if(entry.kind==='routine'){node=el('div','routine-event');node.append(el('span','routine-event-icon','◷'),el('span','routine-event-label'));}
      else if(entry.kind==='delivery'){
        node=el('details','delivery-event');
        node.append(el('summary','',entry.message?.text.startsWith('[App event: Telegram')?'Delivery · Telegram':'Delivery · PiKins app'),el('p','',entry.message?.text??''));
      }
      else if(entry.kind==='day')node=el('div','day-stamp',entry.label??'');
      else{
        node=el('div',`message ${entry.kind}`);const bubble=el('div','bubble');node.append(bubble);
        if(entry.kind==='user'){
          const text=el('span','query-text'),edit=el('button','query-edit');edit.setAttribute('aria-label','Edit query');edit.dataset.entryId=entry.message?.id??'';
          edit.innerHTML='<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 20h9M16.5 3.5a2.12 2.12 0 0 1 3 3L9 17l-4 1 1-4ZM15 5l3 3"/></svg>';
          edit.onclick=()=>openQueryEditor(bot,entry.message?.id??'');bubble.append(text,edit);
        }
      }
      if(entry.kind==='assistant'||entry.kind==='qna'){
        const arrival=entry.qna?entry.key:`${bot.id}:assistant:${entry.message?.id??entry.message?.time??entry.key}`;
        node.classList.remove('reply-arrive');node.dataset.arrival='history';
        if(animate&&!reset&&!scrollRendering&&!navigating&&nearBottom&&!seenArrivals.has(arrival)){
          node.classList.add('reply-arrive');node.dataset.arrival='new';
          node.addEventListener('animationend',event=>{if(event.target===node)node.classList.remove('reply-arrive');});
        }
        seenArrivals.add(arrival);
      }
      record={node,time:entry.message?.time};transcriptNodes.set(entry.key,record);
    }
    if(entry.key.endsWith(':empty')){syncAvatar(record.node,bot,'large');setText(record.node.querySelector<HTMLElement>('h1')!,bot.role==='chief'?'What can your team do today?':`Meet ${bot.name}`);}
    if(entry.kind==='collaboration'){if(entry.exchanges?.length)collaborationCards.get(entry.key)!.update(entry.exchanges,bot.id,identities,availableIds);}
    else if(entry.kind==='qna')qnaCards.get(entry.key)!.update(entry.qna!);
    else if(entry.kind==='subagent_setup')subagentSetupCards.get(entry.key)!.update(entry.subagentSetup!,state!.models,bot.name);
    else if(entry.kind==='subagent')subagentCards.get(entry.key)!.update(entry.subagent!);
    else if(entry.kind==='browser')updateBrowserActivity(record.node,entry);
    else if(entry.kind==='routine')setText(record.node.querySelector<HTMLElement>('.routine-event-label')!,`Routine · ${entry.message?.text??''}`);
    else if(entry.key.endsWith(':working'))updateWorking(record.node,bot,view,motion);
    else if(entry.message&&entry.kind!=='images'&&entry.kind!=='files'&&entry.kind!=='delivery'&&(record.text!==entry.message.text||record.responseState!==entry.message.responseState||record.mentionSignature!==mentionSignature)){
      const bubble=record.node.querySelector<HTMLElement>('.bubble')!,item=entry.message;
      const text=item.role==='assistant'?bubble:bubble.querySelector<HTMLElement>('.query-text')??bubble;
      if(item.role==='assistant'){
        record.flow??=new SmoothReply(bubble);
        if(record.mentionSignature!==mentionSignature)record.flow.invalidate();
        record.flow.update(item.text,item.responseState,visible=>{
          const rendered=visible===item.text&&item.responseState!=='streaming'?(item.docfooQueryId?docfooAnswer(item.docfooQueryId,docfoo)??markdown(visible):docfooReply(bot.id,visible)??markdown(visible)):markdown(visible);
          decorateNotebookLinks(rendered);renderMentions(rendered,identities,activateMention,availableIds);return rendered;
        });
      }else{text.replaceChildren(document.createTextNode(item.text));decorateNotebookLinks(text);renderMentions(text,identities,activateMention,availableIds);}
      record.text=item.text;record.responseState=item.responseState;record.mentionSignature=mentionSignature;
    }
    if(entry.message){const signature=JSON.stringify(entry.message.images??[]);if(record.imageSignature!==signature){record.disposeGallery?.();record.node.querySelector('.chat-gallery')?.remove();if(entry.message.images?.length){const gallery=chatImages.gallery(entry.message.images,bot.id);record.node.append(gallery.element);record.disposeGallery=gallery.dispose;}record.imageSignature=signature;}}
    if(entry.message){const signature=JSON.stringify(entry.message.files??[]);if(record.fileSignature!==signature){record.node.querySelector('.chat-files')?.remove();if(entry.message.files?.length)record.node.append(chatFiles.cards(entry.message.files,bot.id));record.fileSignature=signature;}}
    if(entry.kind==='user'){
      const edit=record.node.querySelector<HTMLButtonElement>('.query-edit')!,editor=queryEditors.get(bot.id),active=!!editor&&editor.entryId===entry.message?.id;
      edit.disabled=busy||!!entry.message?.readOnly||!entry.message?.id||!!editor&&!active;edit.title=entry.message?.readOnly?'Archived query · read-only':busy?'Wait until this bot finishes, or press Stop first.':editor&&!active?'Finish or cancel the current edit first.':'Edit query';
      record.node.classList.toggle('editing-query',active);edit.classList.toggle('hidden',active||docfoo||!!entry.message?.readOnly);
      record.node.dataset.readOnly=String(!!entry.message?.readOnly);
      record.node.querySelector<HTMLElement>('.query-text')!.classList.toggle('hidden',active);
      if(active){editor.setBusy(busy);if(editor.element.parentElement!==record.node.querySelector('.bubble'))record.node.querySelector('.bubble')!.append(editor.element);}
      else record.node.querySelector('.query-editor')?.remove();
    }
    record.draft=entry.message===view?.draft||!!entry.message&&!!view?.pendingReplies?.includes(entry.message);record.node.dataset.timelineKey=entry.key;
    const childIndex=index-range.start;if(root.children[childIndex]!==record.node)root.insertBefore(record.node,root.children[childIndex]??null);
    if(!docfoo)timelineResize.observe(record.node);
  }
  for(const [key,record] of transcriptNodes)if(!wanted.has(key)){timelineResize.unobserve(record.node);record.disposeGallery?.();record.flow?.dispose();record.node.remove();transcriptNodes.delete(key);if(!view?.qna?.some(batch=>batch.status==='pending'&&key===`${bot.id}:qna:${batch.id}`))qnaCards.delete(key);collaborationCards.get(key)?.dispose();collaborationCards.delete(key);subagentCards.delete(key);}
  for(const [key,card] of collaborationCards)if(!card.element.isConnected){card.dispose();collaborationCards.delete(key);}
  if(!docfoo)measureTimeline();
  transcript.scrollTop=queryEditors.has(bot.id)?position:(nearBottom||latestReady)&&!view?.history?.hasNewer?transcript.scrollHeight:position;
  restoreTimelineAnchor(anchor);
  if(!docfoo){timelineSavedAnchor=timelineAnchor();timelineScroll.remember(transcript.scrollTop,Math.max(0,transcript.scrollHeight-transcript.clientHeight));}
  while(seenArrivals.size>384)seenArrivals.delete(seenArrivals.values().next().value!);
  if(!docfoo)queueMicrotask(maybePageHistory);
  if(switched)queryEditors.get(bot.id)?.reveal();
  updateComposer(bot,view);
}
function renderTeamQuestions(bot:Bot){
  const list=$('team-questions'),batches=bot.role==='chief'?(state!.views.find(view=>view.bot.id===bot.id)?.qna??[]).filter(batch=>batch.botId!==bot.id):[];
  list.classList.toggle('hidden',!batches.length);
  const wanted=new Set<string>();
  for(const [index,batch] of batches.entries()){
    const key=`${batch.botId}:${batch.id}`;wanted.add(key);let card=teamQuestionCards.get(key);
    if(!card){const owner=state!.data.bots.find(item=>item.id===batch.botId),task=state!.data.handoffs.find(item=>item.toTaskId===batch.taskId);card=new QnaCard(batch,send,`Questions from ${owner?.name??'a teammate'}${task?` · task ${task.id.slice(0,8)}`:''}`);teamQuestionCards.set(key,card);}
    card.update(batch);if(list.children[index]!==card.element)list.insertBefore(card.element,list.children[index]??null);
  }
  for(const [key,card] of teamQuestionCards)if(!wanted.has(key)){card.element.remove();teamQuestionCards.delete(key);}
}
function renderTeamSetups(bot:Bot){
  const list=$('team-subagent-setups'),requests=bot.role==='chief'?(state!.views.find(view=>view.bot.id===bot.id)?.subagentSetups??[]).filter(request=>request.botId!==bot.id):[];
  const wanted=new Set<HTMLElement>();
  for(const [index,request] of requests.entries()){
    const key=`${request.botId}:setup:${request.id}`;let card=subagentSetupCards.get(key);
    if(!card){card=new SubagentSetupCard(request,send,()=>void settingsDialog('providers'));subagentSetupCards.set(key,card);}
    card.update(request,state!.models,state!.data.bots.find(owner=>owner.id===request.botId)?.name??'Teammate');wanted.add(card.element);
    if(list.children[index]!==card.element)list.insertBefore(card.element,list.children[index]??null);
  }
  for(const child of [...list.children])if(!wanted.has(child as HTMLElement))child.remove();
  list.classList.toggle('hidden',!requests.length);
  const pending=new Set(state!.views.flatMap(view=>(view.subagentSetups??[]).map(request=>`${request.botId}:setup:${request.id}`)));
  for(const [key,card] of subagentSetupCards)if(!card.element.isConnected&&!pending.has(key)){card.closePickers();subagentSetupCards.delete(key);}
}
function renderApprovals(bot:Bot){const list=$("approvals"),browser=state!.browser?.botId===bot.id?state!.browser:null;
  const relevant=state!.data.approvals.filter(a=>(bot.role==='chief'||a.botId===bot.id)&&(a.status==="pending"||a.status==="interrupted"));
  const inline=relevant.filter(approval=>browserWorkspace.handlesApproval(approval,browser,theater));
  const items=relevant.filter(approval=>!inline.includes(approval));
  const signature=JSON.stringify([bot.id,bot.role,state!.data.bots.map(item=>[item.id,item.name]),items,inline.map(approval=>approval.id),state!.browser?.botId===bot.id&&state!.browser.private,state!.marimo?.activeRequestId]);if(signature===lastApprovalSignature)return;lastApprovalSignature=signature;
  const reveal=items.some(item=>![...list.children].some(card=>(card as HTMLElement).dataset.approvalId===item.id));
  list.replaceChildren();for(const approval of items){
    const card=el("div","approval-card");card.dataset.approvalId=approval.id;card.setAttribute("role","group");
    const owner=state!.data.bots.find(item=>item.id===approval.botId),task=state!.data.handoffs.find(item=>item.toTaskId===approval.taskId);
    const heading=el("div","approval-heading",`${approval.status==="interrupted"?"Restarted · recheck required":"Action needs approval"} · ${owner?.name??'Former teammate'}${task?` · task ${task.id.slice(0,8)}`:''}`);heading.id=`approval-${approval.id}`;card.setAttribute("aria-labelledby",heading.id);
    const desc=el("p","",approval.description),time=el("small","",`Expires ${fmt(approval.expiresAt)}`),buttons=el("div","button-row");
    const yes=el("button","primary",approval.status==="interrupted"?"Re-evaluate task":"Allow once"),no=el("button","secondary","Deny");
    no.title=approval.status==='pending'?'Deny and stop the owning task and its descendants. Completed external actions are not undone.':'Decline this interrupted request without starting new work.';
    const respond=async(decision:ApprovalDecision)=>{const controls=[...buttons.querySelectorAll('button')];for(const button of controls)button.disabled=true;try{await perform("approval:respond",{id:approval.id,decision});}finally{for(const button of controls)button.disabled=false;}};
    yes.onclick=()=>void respond('allow');no.onclick=()=>void respond('deny');buttons.append(yes);
    if(approval.status==='pending'&&canRememberAction(approval.tool)){
      const similar=el('button','secondary','Allow action type'),all=el('button','secondary','Allow all except high-risk');similar.dataset.approvalDecision='allow-similar';all.dataset.approvalDecision='allow-all';
      similar.title=`Allow future ${approval.tool} actions for ${owner?.name??'this bot'} and its subagents until app exit, workspace change or Revoke.`;all.title=`Skip eligible prompts for ${owner?.name??'this bot'} and its subagents until exit, workspace change or Revoke, including shell/project commands and outside-workspace file access. Commands are not sandboxed. High-risk actions and routine edits still ask. Other bots receive no grant.`;
      similar.onclick=()=>void respond('allow-similar');all.onclick=()=>void respond('allow-all');buttons.append(similar,all);
      time.textContent+=' · Grants are shared with this bot’s subagents until exit, workspace change or Revoke. Allow all includes file writes, external file access, shell/project commands, memory and routines. Commands are NOT sandboxed; high-risk actions still ask.';
    }else if(approval.status==='pending'&&approval.tool==='marimo_execute'&&approval.notebookRequestId&&approval.notebookRequestId===state!.marimo?.activeRequestId&&approval.notebookId===state!.marimo?.activeNotebookId){
      const trust=el('button','secondary','Allow this action');trust.dataset.approvalDecision='allow-notebook';trust.title='Allow this bot’s Python calls in this running notebook, including while minimized, until Terminate or Revoke.';trust.onclick=()=>void respond('allow-notebook');buttons.append(trust);
      time.textContent+=' · This grant applies only to this bot and this running notebook. Python has filesystem/network access; packages still ask separately.';
    }else if(approval.status==='pending'&&approval.tool==='document_execute'){
      const trust=el('button','secondary','Allow document Python for this session');trust.dataset.approvalDecision='allow-document-session';trust.title='Trust document Python for this bot until app exit or Revoke. Filesystem/network access is not sandboxed; package installs still ask.';trust.onclick=()=>void respond('allow-document-session');buttons.append(trust);
      time.textContent+=' · Only this bot, until app exit or Revoke. Not included in Allow all; packages still ask separately.';
    }else if(approval.status==='pending')time.textContent+=' · High-risk action: individual approval always required.';
    buttons.append(no);card.append(heading,desc);if(approval.args){const details=el('details','document-code-approval'),summary=el('summary','',approval.tool==='document_execute'?'Review Python code':'Review action details'),code=el('pre','',approval.args);details.append(summary,code);card.append(details);}card.append(time,buttons);list.append(card);
  }
  if(state!.browser?.botId===bot.id&&state!.browser.private){const card=el("div","approval-card");card.append(el("div","approval-heading","Browser handoff · private page"),el("p","","Sign in or finish the sensitive page yourself. Your bot cannot see this page until you unshield it."));const buttons=el("div","button-row");const takeover=el("button","primary","Take over");takeover.onclick=openBrowserTheater;const done=el("button","secondary","I'm done");done.onclick=async()=>{if(await dialogs.confirm({title:'Allow browser access?',message:'Allow this bot to read and interact with the current site?',confirmLabel:'Allow access'}))await perform('browser:private',{botId:bot.id,value:false});};buttons.append(takeover,done);card.append(buttons);list.append(card);}
  if(reveal){setResponseOptions(false);if(theater)closeBrowserTheater();if(panelOpen&&window.innerWidth<=930)hideSidePanel();list.scrollTop=0;}
}
function renderRoutines(bot:Bot){const list=$("routines-list"),routines=state!.data.routines.filter(r=>bot.role==='chief'||r.botId===bot.id);
  setText($('routines-title'),bot.role==='chief'?'Team routines':'Routines');
  const signature=JSON.stringify([bot.id,bot.role,routines,state!.data.bots.map(item=>[item.id,item.name,item.handle])]);if(signature===lastRoutineSignature)return;lastRoutineSignature=signature;list.replaceChildren();
  if(!routines.length)list.append(el("p","empty-note","No routines yet. Ask your bot to set one up, or tap +."));
  for(const r of routines){const card=el("div","routine-row"),info=el("div","routine-info");
    card.dataset.routineId=r.id;card.dataset.botId=r.botId;
    if(bot.role==='chief')info.append(el('small','routine-owner',state!.data.bots.find(item=>item.id===r.botId)?.name??'Former teammate'));
    info.append(el("strong","routine-name",r.name),el("small","routine-time",r.schedule.kind==="interval"?`Every ${r.schedule.minutes} minutes`:`Daily ${r.schedule.time} · ${r.schedule.timezone}`));
    const edit=el("button","routine-edit","⋯");edit.title="Edit routine";edit.onclick=()=>routineDialog(r);
    const toggle=el("button",`toggle ${r.enabled?"enabled":""}`,r.enabled?"On":"Off");toggle.title=r.enabled?"Pause routine":"Resume routine";toggle.onclick=()=>void perform("routine:update",{id:r.id,enabled:!r.enabled});
    card.append(el("span","routine-clock","◷"),info,toggle,edit);card.title=!r.enabled?"Paused":r.running?"Running now":`Next: ${fmt(r.nextRunAt)}`;list.append(card);
  }
}
let lastActivityBot='';
function renderActivity(bot:Bot){
  const view=state!.views.find(item=>item.bot.id===bot.id),handoffs=state!.data.handoffs.filter(item=>bot.role==='chief'||item.fromId===bot.id||item.toId===bot.id).map(item=>view?.collaborations?.find(exchange=>exchange.id===item.id)??item).reverse();
  if(lastActivityBot!==`${bot.id}:${bot.role}`){lastActivityBot=`${bot.id}:${bot.role}`;$('activity-body').classList.toggle('hidden',bot.role!=='chief');$('activity-toggle').setAttribute('aria-expanded',String(bot.role==='chief'));}
  const signature=JSON.stringify([bot.id,bot.role,handoffs,state!.data.bots.map(item=>[item.id,item.name])]);if(signature===lastHandoffSignature)return;lastHandoffSignature=signature;
  const list=$("handoff-list");list.replaceChildren();if(!handoffs.length)list.append(el("p","empty-note","No team tasks yet."));
  for(const h of handoffs){
    const from=state!.data.bots.find(b=>b.id===h.fromId)?.name??h.from?.name??'Former teammate',to=state!.data.bots.find(b=>b.id===h.toId)?.name??h.to?.name??'Former teammate',card=el('div','handoff-card');card.dataset.taskId=h.id;card.dataset.status=h.status;
    const status=h.waitingFor==='approval'?'Needs approval':h.waitingFor==='answers'?'Needs answers':h.status;
    card.append(el('strong','',`${from} → ${to}`),el('small','',`${status} · ${fmt(h.createdAt)}${h.reportStatus?` · Chief update: ${h.reportStatus}`:''}`),el('small','task-id',`Task ${h.id}`),el('p','',h.question));
    if(h.answer){const details=el('details','task-result'),summary=el('summary','','View result');details.append(summary,el('p','answer',h.answer));card.append(details);}
    if(h.reportError)card.append(el('p','task-report-error',h.reportError));
    if(h.status==='pending'||h.status==='running'){const cancel=el('button','secondary','Cancel task');cancel.dataset.cancelTask=h.id;cancel.onclick=async()=>{cancel.disabled=true;try{await perform('task:cancel',{botId:bot.id,id:h.id});}finally{cancel.disabled=false;}};card.append(cancel);}
    list.append(card);
  }
}
let lastScreenArtBot='';
function syncPanelToggle(){
  const button=$('toggle-panel'),label=panelOpen?"Hide your bot's space":"View your bot's space";
  button.classList.toggle('active',panelOpen);button.setAttribute('aria-pressed',String(panelOpen));button.setAttribute('aria-expanded',String(panelOpen));
  button.setAttribute('aria-label',label);button.title=`${label} (S)`;
}
function renderBrowser(bot:Bot){
  const docfoo=isDocfoo(bot.id);$('docfoo-space').classList.toggle('hidden',!docfoo);syncPanelToggle();
  if(docfoo){
    browserWorkspace.hide();
    theater=false;setText($('detail-name'),'DocFoo’s space');$('browser-dim').classList.add('hidden');
    $('sidepanel').classList.toggle('hidden',!panelOpen);$('sidepanel').classList.remove('browser-theater');
    $('side-overview').classList.add('hidden');$('browser-pane').classList.add('hidden');
    docfooUI.renderPanel($('docfoo-space'),state!.data.docfoo!,state!.docfoo);syncBrowserFrame(bot,false);return;
  }
  const screenKey=avatarKey(bot);
  if(lastScreenArtBot!==screenKey){
    const art=$("side-screen-art");art.replaceChildren();const scene=el("div","empty-browser-scene");
    scene.append(mascot(bot,"large"),el("strong","","Browser ready"),el("span","",`No tabs yet. Ask ${bot.name} to open a page.`));art.append(scene);lastScreenArtBot=screenKey;
  }
  const browser=state!.browser?.botId===bot.id?state!.browser:null,hasPage=!!browser?.url&&browserPageUrl(browser.url);
  browserWorkspace.render(browser,bot,historyBusy(bot.id),theater,{approvals:state!.data.approvals,questions:state!.views.find(view=>view.bot.id===bot.id)?.qna??[]});
  const address=$("address") as HTMLInputElement;if(document.activeElement!==address)address.value=browser?.url??"";
  setText($("browser-title"),browser?.title||`${bot.name}'s browser`);setText($("detail-name"),theater?`${bot.name}'s browser`:`${bot.name}'s space`);
  setText($("screen-chrome-url"),hasPage?domain(browser!.url):"A new tab");
  setText($("screen-label"),browser?.private?"Private page · visible only to you":browser?.paused?"Browser paused":hasPage?(browser?.title||domain(browser!.url)):`${bot.name}'s browser is ready`);
  const liveTabs=state!.views.find(view=>view.bot.id===bot.id)?.browserTabs??0,close=$<HTMLButtonElement>('close-browser');
  close.disabled=!liveTabs||historyBusy(bot.id);close.title=historyBusy(bot.id)?'Stop this bot and wait for it to finish before closing its browser.':liveTabs?`Close ${bot.name}'s browser and release its live tabs`:'No live browser tabs';close.setAttribute('aria-label',`Close ${bot.name}'s browser`);
  $("browser-shield").classList.toggle("active",!!browser?.private);$("browser-pause").classList.toggle("active",!!browser?.paused);
  $("sidepanel").classList.toggle("hidden",!panelOpen);$("sidepanel").classList.toggle("browser-theater",theater);
  $("side-overview").classList.toggle("hidden",theater);$("browser-pane").classList.toggle("hidden",!theater);
  $("side-screen").classList.toggle("screen-live",hasPage);
  syncBrowserFrame(bot,hasPage);
}
function syncBrowserFrame(bot:Bot,hasPage:boolean){
  const blocked=dialogs.isOpen||ModelSelect.isOpen||sidebarContext.isOpen||!$("modal").classList.contains("hidden")||!$("birth-overlay").classList.contains("hidden")||!$("response-options").classList.contains("hidden");
  const next:'none'|'panel'|'theater'=blocked||!panelOpen?'none':theater?'theater':hasPage?'panel':'none';
  if(next!==browserTarget||next!=='none'&&shownBrowserBot!==bot.id){
    browserTarget=next;shownBrowserBot=next==='none'?null:bot.id;lastBrowserBounds='';
    if(next!=='none')layoutBrowser();
    showBrowser(next==='none'?null:bot.id);
  }
  if(next!=='none')layoutBrowser();
}
function layoutBrowser(){
  if(browserTarget==='none')return;
  const surface=browserTarget==='theater'?$("browser-surface"):$("screen-surface");if(!surface.offsetWidth||!surface.offsetHeight)return;
  const rect=surface.getBoundingClientRect(),bounds={x:Math.round(rect.x),y:Math.round(rect.y),width:Math.round(rect.width),height:Math.round(rect.height)};
  const preview=browserTarget==='panel',key=JSON.stringify({...bounds,preview});if(key===lastBrowserBounds)return;lastBrowserBounds=key;void perform("browser:layout",{...bounds,preview});
}
function toggleSidebar():void {
  sidebarCollapsed=!sidebarCollapsed;
  const sidebar=$('sidebar'),button=$('toggle-sidebar'),chrome=$('chat-window-controls'),controls=$('window-controls');
  if(sidebarCollapsed)chrome.append(controls);else document.querySelector<HTMLElement>('.windowbar')!.prepend(controls);
  sidebar.classList.toggle('hidden',sidebarCollapsed);chrome.classList.toggle('hidden',!sidebarCollapsed);
  const label=sidebarCollapsed?'Show teammate sidebar':'Hide teammate sidebar';button.setAttribute('aria-expanded',String(!sidebarCollapsed));button.title=`${label} (C)`;button.setAttribute('aria-label',label);
  button.focus({preventScroll:true});layoutBrowser();
}
function openSidePanel(){panelOpen=true;theater=false;$("browser-dim").classList.add("hidden");render();}
function hideSidePanel(){if(theater){closeBrowserTheater();return;}const returnFocus=$('sidepanel').contains(document.activeElement);panelOpen=false;render();if(returnFocus)$('toggle-panel').focus({preventScroll:true});}
function toggleSidePanel(){if(panelOpen)hideSidePanel();else openSidePanel();}
function openBrowserTheater(){if(theater||isDocfoo(current()?.id??''))return;previousPanelOpen=panelOpen;theater=true;panelOpen=true;$("browser-dim").classList.remove("hidden");render();}
function closeBrowserTheater(){if(!theater)return;theater=false;panelOpen=previousPanelOpen;$("browser-dim").classList.add("hidden");render();}
const modal=$("modal");
function setResponseOptions(open:boolean){
  $("response-options").classList.toggle("hidden",!open);$("more-options").classList.toggle("active",open);$("more-options").setAttribute("aria-expanded",String(open));
  if(!open)chatModelSelect.close(false);
  if(current())renderBrowser(current()!);
}
let modalDispose:(()=>void)|undefined;
let modalDismiss:(()=>void)|undefined;
let appsChanged:(()=>void)|undefined;
let modalReturnFocus:HTMLElement|null=null;
function openDialog(title:string,create:(body:HTMLElement)=>void|(()=>void),dialogClass="",dismiss?:()=>void){
  if(!modal.classList.contains('hidden')&&!modal.dispatchEvent(new CustomEvent('app:dialog-before-close',{cancelable:true,detail:{resume:()=>openDialog(title,create,dialogClass,dismiss)}})))return;
  speechComposer?.cancelRecording();
  modalDispose?.();modalDispose=undefined;modalDismiss=dismiss;
  if(modal.classList.contains('hidden'))modalReturnFocus=document.activeElement instanceof HTMLElement?document.activeElement:null;
  ModelSelect.closeOpen();sidebarContext.close(false);setResponseOptions(false);modal.replaceChildren();const box=el("div",`dialog ${dialogClass}`.trim());box.setAttribute("role","dialog");box.setAttribute("aria-modal","true");box.setAttribute("aria-labelledby","dialog-title");
  const header=el("div","dialog-header"),heading=el("h2","",title);heading.id="dialog-title";header.append(heading);
  const close=el("button","icon","×");close.setAttribute("aria-label","Close dialog");close.onclick=closeDialog;header.append(close);
  const body=el("div","dialog-body");box.append(header,body);const dispose=create(body);if(typeof dispose==='function')modalDispose=dispose;modal.append(box);modal.classList.remove("hidden");if(current())syncBrowserFrame(current()!,!!state?.browser?.url&&browserPageUrl(state.browser.url));
}
function closeDialog(){if(!modal.dispatchEvent(new CustomEvent('app:dialog-before-close',{cancelable:true,detail:{resume:()=>closeDialog()}})))return;if(modalDismiss){modalDismiss();return;}modalDispose?.();modalDispose=undefined;modalDismiss=undefined;ModelSelect.closeOpen();modal.classList.add("hidden");modal.replaceChildren();if(current())renderBrowser(current()!);if(modalReturnFocus?.isConnected)modalReturnFocus.focus({preventScroll:true});modalReturnFocus=null;}
function field(label:string,value="",multiline=false):HTMLInputElement|HTMLTextAreaElement{const wrapper=el("label","field");wrapper.append(el("span","",label));const control=multiline?el("textarea") as HTMLTextAreaElement:el("input") as HTMLInputElement;control.value=value;wrapper.append(control);return Object.assign(control,{wrapper});}
function selectField(label:string,select:HTMLSelectElement){const wrapper=el("label","field");wrapper.append(el("span","",label),select);return wrapper;}
function dialogActions(body:HTMLElement){
  const footer=el("footer","dialog-actions"),extras=el("div","dialog-actions-secondary"),main=el("div","dialog-actions-primary"),cancel=el("button","secondary","Cancel");
  cancel.onclick=closeDialog;main.append(cancel);footer.append(extras,main);body.after(footer);return {extras,main};
}
function openQueryEditor(bot:Bot,entryId:string){
  if(!entryId||historyBusy(bot.id)||queryEditors.has(bot.id))return;
  const editor=new QueryEditor(entryId,{
    bots:teamCatalog,botId:bot.id,skills:skillCatalog,
    load:async()=>await send('chat:edit-draft',{botId:bot.id,entryId}) as QueryEditDraft,
    save:async text=>{
      if(historyBusy(bot.id))throw new Error('Wait until this bot finishes, or press Stop first.');
      pendingHistory.set(bot.id,'edit');render();
      try{
        if(await send('chat:edit',{botId:bot.id,entryId,text})!==true)return false;
        if(queryEditors.get(bot.id)===editor)discardQueryEditor(bot.id);
        await refreshView();return true;
      }finally{pendingHistory.delete(bot.id);render();}
    },
    cancel:()=>{
      if(queryEditors.get(bot.id)!==editor)return;
      discardQueryEditor(bot.id);render();
      if(current()?.id===bot.id)transcriptNodes.get(`${bot.id}:message:${entryId}`)?.node.querySelector<HTMLButtonElement>('.query-edit')?.focus();
    },
  });
  queryEditors.set(bot.id,editor);const generation=state?.views.find(view=>view.bot.id===bot.id)?.history?.generation;if(generation)queryEditorGenerations.set(bot.id,generation);renderChat(bot);editor.reveal();
}
function clearDialog(){
  const bot=current();if(!bot||!isDocfoo(bot.id)||historyBusy(bot.id))return;
  openDialog('Clear DocFoo conversation?',body=>{
    body.append(el('p','form-hint','Clear DocFoo’s visible questions and answers. The knowledge graph and document library stay unchanged. Results referenced in other bots are preserved.'));
    const actions=dialogActions(body),clear=el('button','danger','Clear conversation');clear.onclick=async()=>{clear.disabled=true;try{
      if(await perform('chat:clear',{botId:bot.id})){
        attachmentEpochs.set(bot.id,(attachmentEpochs.get(bot.id)??0)+1);composerDrafts.delete(bot.id);loadedConversations.delete(bot.id);
        if(current()?.id===bot.id)applyDraft({text:'',attachment:null});closeDialog();await refreshView();
      }
    }finally{clear.disabled=false;}};actions.main.append(clear);
  },'history-dialog');
}
const BOT_COLORS=['#f4a238','#59c3b0','#7f87f8','#ad73ed','#ed7557','#419af0','#d7b950','#eb81a9','#8ac76c'];
function botDialog(edit?:Bot){if(edit&&isDocfoo(edit.id))return;openDialog(edit?`Customize ${edit.name}`:"Create a bot",body=>{
  const available=BOT_COLORS.filter(value=>!state?.data.bots.some(bot=>bot.color.toLowerCase()===value.toLowerCase()));
  const suggested=(available.length?available:BOT_COLORS)[Math.floor(Math.random()*(available.length||BOT_COLORS.length))]!;
  const previewId=edit?.id??crypto.randomUUID();
  let previewVariant=edit?avatarVariant(edit):nextAvatarVariant(state?.data.bots.map(bot=>bot.avatarVariant)??[]),previewAccessories=normalizeAccessories(edit?.accessories);
  const name=field("Name",edit?.name||"") as HTMLInputElement&{wrapper:HTMLElement};name.id='bot-name-input';name.maxLength=70;name.placeholder="Give your bot a name";
  if(!edit)setTimeout(()=>{if(name.isConnected&&!modal.classList.contains('hidden'))name.focus();},0);
  const instructions=field("Role & personality",edit?.instructions||"",true) as HTMLTextAreaElement&{wrapper:HTMLElement};instructions.placeholder="What should this bot do? How should it speak?";instructions.rows=3;
  const color=el("input","custom-color");color.type="color";color.value=edit?.color||suggested;color.title="Choose a custom avatar color";color.setAttribute("aria-label",color.title);
  const hero=el("div","bot-identity"),avatar=el("div","bot-avatar-preview"),identity=el("div","bot-identity-fields"),nameRow=el("div",edit?"":"form-grid");
  const persona=el('select','input'),avatarStatus=el('span','avatar-status');persona.id='avatar-persona';
  for(const species of ANIMAL_SPECIES)persona.add(new Option(ANIMAL_NAMES[species],species));persona.value=ANIMAL_SPECIES[previewVariant%ANIMAL_SPECIES.length]!;
  avatarStatus.setAttribute('role','status');avatarStatus.setAttribute('aria-live','polite');avatarStatus.setAttribute('aria-atomic','true');
  let face=mascot({id:previewId,name:name.value||"New sidekick",color:color.value,avatarVariant:previewVariant,accessories:previewAccessories},"large");avatar.append(face,avatarStatus);nameRow.append(name.wrapper);
  identity.append(nameRow,el("p","form-hint",edit?.role==="chief"?"Your team's coordinator.":"A teammate with a clear role and its own tools."));hero.append(avatar,identity);body.append(hero);
  const swatches=el("div","color-swatches"),palette=el("div","palette-field"),choices:Array<{button:HTMLButtonElement;value:string}>=[];
  const updateFace=()=>{
    const next=mascot({id:previewId,name:name.value||"New sidekick",color:color.value,avatarVariant:previewVariant,accessories:previewAccessories},"large");face.replaceWith(next);face=next;
    for(const choice of choices){const selected=choice.value===color.value;choice.button.classList.toggle("selected",selected);choice.button.setAttribute("aria-pressed",String(selected));}
    color.classList.toggle("selected",!BOT_COLORS.includes(color.value));
  };
  persona.onchange=()=>{const species=persona.value as AnimalSpecies;if(!ANIMAL_SPECIES.includes(species))return;previewVariant=avatarVariantForSpecies(previewVariant,species);updateFace();avatarStatus.textContent=`${ANIMAL_NAMES[species]} persona selected. Color and accessories unchanged. Save to keep it.`;};
  const colorNames=["Amber","Mint","Periwinkle","Lilac","Coral","Sky","Gold","Rose","Lime"];
  for(const [index,value] of BOT_COLORS.entries()){
    const button=el("button","color-swatch");button.style.setProperty("--swatch",value);button.dataset.color=value;button.title=colorNames[index]!;button.setAttribute("aria-label",`${colorNames[index]} avatar`);button.onclick=()=>{color.value=value;updateFace();};choices.push({button,value});swatches.append(button);
  }
  swatches.append(color);palette.append(el("span","field-label","Avatar color"),swatches);
  const accessoryRow=el('section','accessories-field'),accessoryHeading=el('div','accessories-heading'),accessoryChoices=el('div','accessory-choices');
  accessoryRow.setAttribute('role','group');accessoryRow.setAttribute('aria-label','Avatar accessories');
  accessoryHeading.append(el('span','field-label','Accessories'),el('span','accessories-hint','Fixed palette · kept across personas'));
  for(const category of ACCESSORY_OPTIONS){
    const control=el('select','input');control.id=`avatar-${category.slot}`;
    for(const option of category.styles)control.add(new Option(option.label,option.value));control.value=previewAccessories[category.slot];
    control.onchange=()=>{const next=parseAccessories({...previewAccessories,[category.slot]:control.value});if(next){previewAccessories=next;updateFace();}};
    accessoryChoices.append(selectField(category.label,control));
  }
  const avatarControls=el('div','avatar-controls');avatarControls.append(selectField('Persona',persona),palette);
  accessoryRow.append(accessoryHeading,accessoryChoices);body.append(avatarControls,accessoryRow,instructions.wrapper);name.oninput=updateFace;color.oninput=updateFace;updateFace();
  if(!edit){
    const template=el("select","input");template.add(new Option("Start from scratch",""));for(const t of ["Researcher","Developer","News watcher","Writer"])template.add(new Option(t,t));
    template.onchange=()=>{if(template.value){name.value=template.value;instructions.value=({"Researcher":"Research questions with sources and clearly distinguish evidence from speculation.","Developer":"Help with coding in the approved project workspace. Explain changes and run tests only with permission.","News watcher":"Monitor named web sources and report only noteworthy changes.","Writer":"Write clear, concise drafts in the user's preferred voice."} as Record<string,string>)[template.value]!;name.dispatchEvent(new Event("input"));}};
    nameRow.append(selectField("Starting role",template));
  }
  const learningLabel=el('label','memory-learning'),learning=el('input');learning.type='checkbox';learning.id='bot-memory-learning';learning.checked=edit?.memoryLearning?.enabled!==false;
  learningLabel.append(learning,el('span','','Learn crucial memory during compaction'));
  const learningContent:HTMLElement[]=[learningLabel,el('p','form-hint','Enabled by default; turn off for this bot if desired. Uses its selected model in the background, with additional API usage. Saves crucial preferences, corrections and durable facts automatically, without approval prompts. Task details stay in chat; up to 100 entries, with preferences prioritized.')];
  if(edit?.memoryLearning){
    const status=edit.memoryLearning;
    if(status.pending.length)learningContent.push(el('p','form-hint',`${status.pending.length} memory batch(es) pending. Evidence is retained for retry.`));
    if(status.error)learningContent.push(el('p','form-hint',`Last memory update deferred: ${status.error}`));
    if(status.changes.length){const log=el('details'),heading=el('summary','','Recent automatic memory changes');log.append(heading);for(const change of [...status.changes].reverse()){log.append(el('p','form-hint',new Date(change.at).toLocaleString()));for(const text of change.added)log.append(el('p','',`+ ${text}`));for(const text of change.removed)log.append(el('p','',`− ${text}`));}learningContent.push(log);}
  }
  if(!edit)body.append(...learningContent);
  const actions=dialogActions(body);
  if(edit){
    const initialMemory=edit.memory.join('\n'),memory=field("Saved memory",initialMemory,true) as HTMLTextAreaElement&{wrapper:HTMLElement};memory.classList.add("memory-input");memory.placeholder="Facts and preferences, one per line";memory.rows=2;body.append(memory.wrapper);
    const workspace=el("div","workspace-card"),info=el("div","workspace-info"),ws=el("small","workspace-path",edit.workspace||"No folder selected"),buttons=el("div","workspace-actions");ws.title=edit.workspace||"";info.append(el("strong","","Workspace"),el("span","workspace-description","Relative file paths use this workspace; file access elsewhere asks permission. Approved shell commands are not sandboxed."),ws);
    const choose=el("button","secondary","Choose folder"),clear=el("button","text-button","Remove");clear.disabled=!edit.workspace;
    choose.onclick=async()=>{const result=await perform("bot:workspace",{botId:edit.id});if(typeof result==="string"){ws.textContent=result;ws.title=result;clear.disabled=false;}};
    clear.onclick=async()=>{if(await perform("bot:workspace-clear",{botId:edit.id})){ws.textContent="No folder selected";ws.title="";clear.disabled=true;}};
    buttons.append(choose,clear);workspace.append(info,buttons);body.append(workspace);
    botPermissions(body,edit.id,send);body.append(...learningContent);
    if(edit.role!=="chief"){
      const chief=el("button","text-button","Make Chief");chief.onclick=async()=>{if(await dialogs.confirm({title:`Make ${edit.name} Chief?`,message:`Make ${edit.name} the only Chief? The current Chief will become an ordinary bot.`,confirmLabel:'Make Chief'})&&await perform('bot:chief',{botId:edit.id}))closeDialog();};
      const remove=el("button","danger","Delete bot");remove.disabled=!!state?.views.find(view=>view.bot.id===edit.id)?.busy;remove.title=remove.disabled?'Stop this bot and wait for it to finish before deleting it.':'';remove.onclick=()=>void deleteBot(edit,true);actions.extras.append(chief,remove);
    }
    const save=el("button","primary","Save changes");save.onclick=async()=>{save.disabled=true;try{const ok=await perform("bot:update",{botId:edit.id,name:name.value,instructions:instructions.value,color:color.value,avatarVariant:previewVariant,accessories:previewAccessories,memoryLearningEnabled:learning.checked});if(ok&&(memory.value===initialMemory||await perform("bot:memory",{botId:edit.id,memory:memory.value.split("\n").map(s=>s.trim()).filter(Boolean)})))closeDialog();}finally{save.disabled=false;}};actions.main.append(save);
  }else{
    let models=state?.models??[];const initial=initialBotSelection(state?.data.lastBotSelection,models);
    const model=el("select","input"),thinking=el("select","input"),selection=el("div","form-grid bot-selection");
    model.id="create-model";thinking.id="create-thinking";model.required=thinking.required=true;name.required=true;
    model.disabled=!models.length;const picker=new ModelSelect(model,'Model');picker.setModels(models,'Select a model…');picker.setValue(initial.modelKey);
    const connection=el('details','create-model-connection');connection.id='create-model-connection';const connectionHeader=el('summary'),connectionStatus=el('span','connection-summary');connectionHeader.append(el('strong','','Model connection'),connectionStatus);connection.append(connectionHeader,selection);body.append(connection);
    const save=el("button","primary","Create bot");let saving=false;
    const updateCreate=()=>{const selected=models.find(item=>item.key===model.value);save.disabled=saving||!name.value.trim()||!selected||!thinkingLevels(selected).includes(thinking.value);connectionStatus.textContent=!models.length?'No model connected':selected?`${selected.name} · ${selected.provider} · ${thinking.value?thinking.value.charAt(0).toUpperCase()+thinking.value.slice(1):'Choose thinking'}`:'Choose a model and thinking';connectionStatus.title=connectionStatus.textContent;};
    const updateThinking=(value:string)=>{thinking.replaceChildren(new Option("Select thinking…",""));thinking.options[0]!.disabled=true;const levels=thinkingLevels(models.find(item=>item.key===model.value));for(const level of levels)thinking.add(new Option(level.charAt(0).toUpperCase()+level.slice(1),level));thinking.value=levels.includes(value)?value:"";thinking.disabled=!levels.length;updateCreate();};
    model.onchange=()=>updateThinking(thinking.value);thinking.onchange=updateCreate;name.oninput=()=>{updateFace();updateCreate();};updateThinking(initial.thinking);
    const modelField=el('div','field');modelField.append(el('span','','Model'),picker.element,model);selection.append(modelField,selectField('Thinking',thinking));
    const hint=el('p','form-hint','Connect a provider in Settings & providers to choose a model.'),connect=el('button','text-button','Connect a provider');connect.onclick=()=>void settingsDialog('providers');connection.append(hint,connect);
    const reloadModels=()=>{models=state?.models??[];model.disabled=!models.length;picker.setModels(models,'Select a model…');hint.classList.toggle('hidden',!!models.length);connect.classList.toggle('hidden',!!models.length);updateThinking(thinking.value);};picker.reload=reloadModels;reloadModels();
    save.onclick=async()=>{updateCreate();if(save.disabled)return;saving=true;updateCreate();try{const id=await perform("bot:create",{name:name.value,instructions:instructions.value,color:color.value,avatarVariant:previewVariant,accessories:previewAccessories,modelKey:model.value,thinking:thinking.value,memoryLearningEnabled:learning.checked});if(typeof id==="string"){await refreshView();closeDialog();const bot=state?.data.bots.find(b=>b.id===id);if(bot)celebrate(bot);}}finally{saving=false;updateCreate();}};actions.main.append(save);
  }
},"bot-dialog");}
let birthTimer:ReturnType<typeof setTimeout>|undefined;
function celebrate(bot:Bot){
  const overlay=$("birth-overlay");overlay.replaceChildren();
  const card=el("div","birth-card");
  const face=mascot(bot,"large");face.classList.add("born");card.append(face,el("h2","",`Meet ${bot.name}`),el("p","","Your teammate is ready for its first task."));
  const go=el("button","primary","Say hello →");go.onclick=()=>{overlay.classList.add("hidden");clearTimeout(birthTimer);($("message") as HTMLTextAreaElement).focus();};card.append(go);overlay.append(card);overlay.classList.remove("hidden");
  clearTimeout(birthTimer);birthTimer=setTimeout(()=>overlay.classList.add("hidden"),5000);
}
function routineDialog(r?:Routine){const bot=current();if(!bot)return;openDialog(r?"Edit routine":"Create routine",body=>{
  const owner=state!.data.bots.find(item=>item.id===(r?.botId??bot.id))??bot,ownerChoice=el('select','input');
  for(const item of state!.data.bots.filter(item=>!isDocfoo(item.id)&&(bot.role==='chief'||item.id===bot.id)))ownerChoice.add(new Option(`${item.name} (@${item.handle})`,item.id));
  ownerChoice.value=owner.id;ownerChoice.disabled=!!r;
  if(bot.role==='chief')body.append(selectField('Execution bot',ownerChoice));
  body.append(el("p","form-hint",r&&!r.enabled?`This routine belongs to ${owner.name} and is paused. Editing won't turn it back on.`:`The selected bot executes this routine with its own tools and permissions. You can pause it any time.`));
  const name=field("Routine name",r?.name||"") as HTMLInputElement&{wrapper:HTMLElement};name.placeholder="e.g. Morning roundup";
  const prompt=field("Task instructions",r?.prompt||"",true) as HTMLTextAreaElement&{wrapper:HTMLElement};prompt.placeholder="What should your bot do each time?";prompt.rows=3;body.append(name.wrapper,prompt.wrapper);
  const scheduleFields=el("div","form-grid schedule-fields"),kind=el("select","input");kind.add(new Option("At an interval","interval"));kind.add(new Option("Once a day","daily"));kind.value=r?.schedule.kind??"interval";
  const minutes=field("Every (minutes)",r?.schedule.kind==="interval"?String(r.schedule.minutes):"60") as HTMLInputElement&{wrapper:HTMLElement};minutes.type="number";minutes.min="1";minutes.max="10080";
  const time=field("Time of day",r?.schedule.kind==="daily"?r.schedule.time:"09:00") as HTMLInputElement&{wrapper:HTMLElement};time.type="time";
  const zone=field("Timezone",r?.schedule.kind==="daily"?r.schedule.timezone:Intl.DateTimeFormat().resolvedOptions().timeZone) as HTMLInputElement&{wrapper:HTMLElement};zone.wrapper.classList.add("wide-field");zone.placeholder="e.g. Asia/Kolkata";
  scheduleFields.append(selectField("Repeat",kind),minutes.wrapper,time.wrapper,zone.wrapper);body.append(scheduleFields);
  const refreshSchedule=()=>{minutes.wrapper.classList.toggle("hidden",kind.value!=="interval");time.wrapper.classList.toggle("hidden",kind.value!=="daily");zone.wrapper.classList.toggle("hidden",kind.value!=="daily");};kind.onchange=refreshSchedule;refreshSchedule();
  const actions=dialogActions(body),save=el("button","primary",r?"Save routine":"Create routine");save.onclick=async()=>{save.disabled=true;try{const schedule=kind.value==="interval"?{kind:"interval",minutes:Number(minutes.value)}:{kind:"daily",time:time.value,timezone:zone.value};const result=await perform(r?"routine:update":"routine:add",r?{id:r.id,name:name.value,prompt:prompt.value,schedule}:{botId:ownerChoice.value||bot.id,name:name.value,prompt:prompt.value,schedule});if(result)closeDialog();}finally{save.disabled=false;}};actions.main.append(save);
  if(r){const remove=el("button","danger","Delete routine");remove.onclick=async()=>{if(await dialogs.confirm({title:`Delete ${r.name}?`,message:`Delete routine ${r.name}? This cannot be undone.`,confirmLabel:'Delete routine',danger:true})&&await perform('routine:remove',{id:r.id}))closeDialog();};actions.extras.append(remove);}
},"routine-dialog");}
type SettingsTab='settings'|'providers'|'composio'|'shortcuts';
function settingsDialog(initialTab:SettingsTab='settings'){openDialog("Settings & providers",body=>{
  const tabs=el("div","settings-tabs"),settings=el("section","settings-pane"),providerPane=el("section","providers-pane"),composioPane=el('section','composio-pane'),shortcutsPane=el('section','shortcuts-pane');
  body.before(tabs);body.append(settings,providerPane,composioPane,shortcutsPane);
  const section=(title:string,...content:HTMLElement[])=>{const card=el('section','settings-section');card.setAttribute('aria-label',title);card.append(el('h3','',title),...content);return card;};
  tabs.setAttribute("role","tablist");tabs.setAttribute("aria-label","Settings sections");
  const settingsTab=el("button","settings-tab","General"),providersTab=el("button","settings-tab","Providers"),composioTab=el('button','settings-tab','Composio'),shortcutsTab=el('button','settings-tab','Shortcuts');
  const tabItems=[['settings',settingsTab,settings],['providers',providersTab,providerPane],['composio',composioTab,composioPane],['shortcuts',shortcutsTab,shortcutsPane]] as const;
  for(const [key,button,pane] of tabItems){
    button.id=`${key}-tab`;button.setAttribute('role','tab');button.setAttribute('aria-controls',`${key}-tab-panel`);tabs.append(button);
    pane.id=`${key}-tab-panel`;pane.setAttribute('role','tabpanel');pane.setAttribute('aria-labelledby',button.id);
  }
  const settingsSearch=new PanelSearch({id:'settings-search',label:'Search settings',placeholder:'Search settings, themes, speech, backups…',controls:settings.id,unit:'settings cards',emptyMessage:'No matching settings. Try another search or clear the filter.',filtered:(item,match,query)=>generalSections.filter(item,match,query)});
  settings.append(settingsSearch.element);
  let selected=initialTab,providersLoaded=false,savedAppend=state?.data.futureBotAppendPrompt??"";
  const prompt=el("textarea","input append-prompt-editor") as HTMLTextAreaElement;prompt.id="append-prompt";prompt.rows=9;prompt.maxLength=12000;
  prompt.value=savedAppend;prompt.setAttribute("aria-label","Append to system prompt for future bots");
  const save=el("button","primary","Save for future bots"),reset=el("button","secondary","Reset to default"),actions=el("div","append-prompt-actions"),status=el("p","form-hint append-prompt-status");
  status.setAttribute("role","status");save.disabled=true;
  prompt.oninput=()=>{save.disabled=prompt.value===savedAppend;status.textContent="";};
  reset.onclick=()=>{
    prompt.value=DEFAULT_BOT_APPEND_PROMPT;prompt.dispatchEvent(new Event("input"));
    status.textContent=prompt.value===savedAppend?"Already using the default.":"Default restored in the editor. Save to apply it to future bots.";
    prompt.focus();
  };
  save.onclick=async()=>{
    if(save.disabled)return;
    const value=prompt.value;prompt.disabled=save.disabled=reset.disabled=true;
    try{
      if(await perform("settings:append-prompt",{text:value})===true){
        savedAppend=value;status.textContent="Saved. This applies only to bots created from now on; existing bots are unchanged.";
      }else status.textContent="Could not save the append prompt. Please try again.";
    }finally{prompt.disabled=reset.disabled=false;save.disabled=prompt.value===savedAppend;}
  };
  actions.append(save,reset);
  const updateCard=new AppUpdateCard(send,listener=>window.pikins.onReleaseUpdate(listener));
  modalDispose=()=>updateCard.dispose();
  const appearanceFields=el('div','appearance-fields'),theme=el('select','input'),motionToggle=el('input'),motionLabel=el('label','animation-setting'),motionCopy=el('span','animation-setting-copy'),motionTrack=el('span','switch-track');
  theme.id='appearance-theme';for(const [value,label] of Object.entries(APPEARANCE_THEMES))theme.add(new Option(label,value));theme.value=appearance.value.theme;
  theme.onchange=()=>{if(validTheme(theme.value))appearance.update({theme:theme.value});};
  motionToggle.type='checkbox';motionToggle.id='appearance-animations';motionToggle.checked=!appearance.value.animations;
  motionToggle.onchange=()=>appearance.update({animations:!motionToggle.checked});motionTrack.setAttribute('aria-hidden','true');
  motionCopy.append(el('strong','','Reduce animations'),el('small','','Stop avatar motion and animated state cues. Off by default; respects your system’s reduced-motion preference.'));motionLabel.append(motionCopy,motionToggle,motionTrack);
  const width=el('select','input');width.id='appearance-chat-width';for(const [value,label] of Object.entries(CHAT_WIDTHS))width.add(new Option(label,value));width.value=appearance.value.chatWidth;
  width.onchange=()=>{if(validChatWidth(width.value))appearance.update({chatWidth:width.value});};
  const widthField=selectField('Chat width',width);widthField.classList.add('wide-field');
  const widthHint=el('small','form-hint','Adaptive keeps a readable column that grows with larger text. Full width uses the available space. Both reflow when sidebars close.');widthHint.id='appearance-chat-width-hint';widthField.append(widthHint);width.setAttribute('aria-describedby',widthHint.id);
  const fontNote=el('p','form-hint');fontNote.id='appearance-font-size';fontNote.textContent=`${appearance.value.chatFontSize} px · adjust in the chat header or with Ctrl + mouse wheel`;
  appearanceFields.append(selectField('Theme',theme),motionLabel,widthField);
  settings.append(section('Appearance',appearanceFields,fontNote,el('p','form-hint','Appearance changes apply immediately and are saved for all bots. DocFoo’s document viewer has its own text size; Ctrl + mouse wheel adjusts it without resizing figures.')));
  settings.append(section('Append to system prompt',el('p','form-hint','Set the guidance appended to bots you create after saving. Existing bots keep their append text; core identity, workspace, safety rules and bot memory are not editable here.'),prompt,actions,status));
  if(state)researchSpeechSettings(settings,state.data,send,refreshView,()=>void settingsDialog('providers'));
  telegramSettings(settings,send);
  koofrSettings(settings,send);
  customOverrides(settings,{send,models:()=>state?.models??[],changed:refreshView});
  const savedResources=resourceSettings(state?.data.resources),resourceFields=el('div','form-grid resource-fields');
  const piMinutes=field('Pi sleep (minutes)',String(savedResources.piSleepMinutes)) as HTMLInputElement&{wrapper:HTMLElement},browserMinutes=field('Browser inactivity (minutes)',String(savedResources.browserIdleMinutes)) as HTMLInputElement&{wrapper:HTMLElement};
  piMinutes.id='pi-sleep-minutes';browserMinutes.id='browser-idle-minutes';
  for(const input of [piMinutes,browserMinutes]){input.type='number';input.inputMode='numeric';input.min='1';input.max='1440';input.step='1';}
  const resourceSave=el('button','primary','Save resource settings'),resourceStatus=el('p','form-hint resource-status');resourceSave.id='save-resources';resourceStatus.setAttribute('role','status');let resourceBaseline=JSON.stringify(savedResources);
  const checkResources=()=>{const pi=parseMinutes(piMinutes.value),browser=parseMinutes(browserMinutes.value),valid=pi!==null&&browser!==null;resourceSave.disabled=!valid||JSON.stringify({piSleepMinutes:pi,browserIdleMinutes:browser})===resourceBaseline;piMinutes.setAttribute('aria-invalid',String(pi===null));browserMinutes.setAttribute('aria-invalid',String(browser===null));resourceStatus.textContent=valid?'':'Use whole-number minutes from 1 to 1440. No decimals or seconds.';};
  piMinutes.oninput=browserMinutes.oninput=checkResources;checkResources();
  resourceSave.onclick=async()=>{const piSleepMinutes=parseMinutes(piMinutes.value),browserIdleMinutes=parseMinutes(browserMinutes.value);if(piSleepMinutes===null||browserIdleMinutes===null){checkResources();return;}piMinutes.disabled=browserMinutes.disabled=resourceSave.disabled=true;try{if(await perform('settings:resources',{piSleepMinutes,browserIdleMinutes})===true){resourceBaseline=JSON.stringify({piSleepMinutes,browserIdleMinutes});resourceStatus.textContent='Saved for all bots. Changes apply at the next eligible cleanup check.';}}finally{piMinutes.disabled=browserMinutes.disabled=false;resourceSave.disabled=JSON.stringify({piSleepMinutes:parseMinutes(piMinutes.value),browserIdleMinutes:parseMinutes(browserMinutes.value)})===resourceBaseline;}};
  resourceFields.append(piMinutes.wrapper,browserMinutes.wrapper);settings.append(section('Resource use',el('p','form-hint','Global timeouts for existing and future bots. Pi sleeps only after all work and human decisions finish. Browser cleanup keeps its existing hidden-browser behavior. Whole-number minutes, 1–1440.'),resourceFields,resourceSave,resourceStatus));
  docfooDecisionSettings(settings,send,()=>void settingsDialog('providers'));
  compactionPreferences(settings,state?.data.compaction,send);
  shortcutsSettings(shortcutsPane,()=>state?.data.speech,send,refreshView);
  const location=el('button','secondary','Open local data folder'),localData=el('div','app-data-actions');location.onclick=()=>void perform('data:reveal');localData.append(location);updateCard.element.append(localData);settings.append(updateCard.element);
  const generalSections=collapseSettingsSections(settings);settingsSearch.refresh(generalSections.items);
  const plugins=section('Composio plugins');composioPane.append(plugins);
  composioSettings(plugins,state?.composio,send,refreshView);
  const manage=el('button','secondary','Manage connected apps & bot grants');manage.onclick=()=>openPlugins();plugins.append(manage);
  if(state?.error){
    const warning=el('p','form-hint',state.error),retry=el('button','secondary','Retry unlock'),reconnect=el('button','secondary','Archive and reconnect');
    warning.setAttribute('role','alert');
    for(const [button,action] of [[retry,'credentials:retry'],[reconnect,'credentials:reconnect']] as const)button.onclick=async()=>{button.disabled=true;try{if(await perform(action)){await refreshView();settingsDialog('providers');}}finally{button.disabled=false;}};
    providerPane.append(section('Credential recovery',warning,retry,reconnect));
  }
  const providers=el('div','providers');providers.id='model-providers-list';providers.append(el('p','hint','Loading model providers…'));
  const providerSearch=new PanelSearch({id:'providers-search',label:'Search model providers',placeholder:'Search providers by name or connection status…',controls:providers.id,unit:'model providers',emptyMessage:'No matching providers. Try another search or clear the filter.',text:row=>`${row.dataset.providerId??''} ${row.dataset.connectionStatus??''} ${panelSearchText(row)}`});
  providerPane.append(section('Model providers',el('p','hint','Connect a provider to enable its models. Credentials are stored locally using OS encryption when available.'),providerSearch.element,providers));
  const loadProviders=async()=>{
    await perform('models:local-refresh');await refreshView();
    const result=await perform("auth:providers");if(!providers.isConnected)return;
    if(!Array.isArray(result)){providers.replaceChildren(el("p","hint","Provider list unavailable. Reopen this window to retry."));return;}
    providers.replaceChildren();
    for(const p of result as Array<{id:string;name:string;configured:boolean;methods:Array<{type:"api_key"|"oauth";canLogin:boolean;loginLabel?:string}>}>){
      const row=el('div','provider-row'),copy=el('span','provider-name',p.name);row.dataset.providerId=p.id;row.dataset.connectionStatus=p.configured?'connected configured':'needs setup';
      if(p.id==='llamacpp'){
        const active=state?.models.filter(model=>model.provider==='llamacpp')??[];row.dataset.connectionStatus=active.length?'connected active local':'needs setup local';
        copy.append(el('small',active.length?'provider-connected':'form-hint',active.length?active.map(model=>model.name).join(', '):'No active model'),el('small','form-hint','Run llama-server on port 8080. No key or sign-in required.'));
        row.append(providerLogo(p.id,p.name),copy);
        const refresh=el('button','secondary','Refresh');refresh.onclick=async()=>{refresh.disabled=true;try{await loadProviders();}finally{refresh.disabled=false;}};row.append(refresh);providers.append(row);continue;
      }
      if(p.configured){const connected=el('small','provider-connected',p.id===PIKINS_PROVIDER_ID?'Included — no sign-in required':'Connected');copy.append(connected);}row.append(providerLogo(p.id,p.name),copy);
      for(const method of p.methods.filter(m=>m.canLogin)){
        const button=el("button","secondary",method.loginLabel??(method.type==="api_key"?"Add key":"Sign in"));button.disabled=!!state?.error;
        button.onclick=()=>void providerAuth.start(p.id,method.type);row.append(button);
      }
      if(p.configured&&p.id!==PIKINS_PROVIDER_ID){const logout=el("button","text-button","Disconnect");logout.disabled=!!state?.error;logout.onclick=async()=>{await perform("auth:logout",{providerId:p.id});closeDialog();settingsDialog("providers");};row.append(logout);}
      providers.append(row);
    }
    if(!providers.childElementCount)providers.append(el('p','hint','No model providers available.'));
    providerSearch.refresh([...providers.querySelectorAll<HTMLElement>('.provider-row')]);
  };
  const showTab=(next:SettingsTab)=>{
    selected=next;
    for(const [key,button,pane] of tabItems){
      const active=key===next;button.classList.toggle("active",active);button.setAttribute("aria-selected",String(active));button.tabIndex=active?0:-1;pane.classList.toggle("hidden",!active);
    }
    body.scrollTop=0;
    if(next==="providers"&&!providersLoaded){providersLoaded=true;void loadProviders();}
  };
  for(const [index,[key,button]] of tabItems.entries()){
    button.onclick=()=>showTab(key);
    button.onkeydown=e=>{
      if(!['ArrowLeft','ArrowRight','Home','End'].includes(e.key))return;
      e.preventDefault();const count=tabItems.length,target=tabItems[e.key==='Home'?0:e.key==='End'?count-1:(index+(e.key==='ArrowRight'?1:count-1))%count]![1];
      target.click();target.focus();
    };
  }
  showTab(selected);
},"settings-dialog");}
async function refreshView(){state=await send("view") as AppView;render();}
function appName(slug:string){const familiar:Record<string,string>={gmail:"Gmail",github:"GitHub",hackernews:"Hacker News",googledocs:"Google Docs",googlesheets:"Google Sheets",googlecalendar:"Google Calendar",youtube:"YouTube",linkedin:"LinkedIn"};return familiar[slug]??slug.replace(/_/g," ").replace(/\b\w/g,c=>c.toUpperCase());}
function appLogo(slug:string,name=appName(slug),logo?:string){
  const wrapper=el("span","app-logo");wrapper.append(el("span","app-logo-fallback",name.slice(0,1).toUpperCase()));
  if(!/^[a-z][a-z0-9_-]{1,90}$/.test(slug))return wrapper;
  try{
    const url=new URL(logo||`https://logos.composio.dev/api/${slug}`);
    if(url.origin!=="https://logos.composio.dev"||!/^\/api\/[a-z0-9_-]+$/.test(url.pathname))return wrapper;
    const image=el("img") as HTMLImageElement;image.loading="lazy";image.decoding="async";image.referrerPolicy="no-referrer";image.alt=`${name} logo`;
    image.onload=()=>wrapper.classList.add("logo-loaded");image.onerror=()=>image.remove();image.src=url.href;wrapper.append(image);
  }catch{}return wrapper;
}
function openPlugins(initial:'plugins'|'skills'='plugins'){openDialog('Apps & Skills',body=>{
  const navigation=el('div','catalogue-navigation'),sections=el('div','settings-tabs catalogue-tabs'),pluginSection=el('button','settings-tab','Apps'),skillSection=el('button','settings-tab','Skills'),tabs=el('div','plugin-tabs');
  sections.append(pluginSection,skillSection);navigation.append(sections,tabs);body.before(navigation);
  const pluginPane=el('div','plugins-pane'),skillPane=el('div','skills-pane');body.append(pluginPane,skillPane);body=pluginPane;
  let selected=initial,tab='installed',accounts:AccountsRefresh|undefined;
  const refreshAccounts=()=>{if(selected==='plugins'&&tab==='installed')void accounts?.refresh();};
  const showSection=(section:'plugins'|'skills')=>{const previous=selected;selected=section;pluginSection.classList.toggle('active',section==='plugins');skillSection.classList.toggle('active',section==='skills');pluginSection.setAttribute('aria-pressed',String(section==='plugins'));skillSection.setAttribute('aria-pressed',String(section==='skills'));pluginPane.classList.toggle('hidden',section!=='plugins');skillPane.classList.toggle('hidden',section!=='skills');tabs.hidden=section!=='plugins';if(section==='skills')skillsUI.draw(skillPane);else if(previous!==section)refreshAccounts();};pluginSection.onclick=()=>showSection('plugins');skillSection.onclick=()=>showSection('skills');
  const host=el("div","plugin-grid plugin-installed"),help=el('details','catalogue-help'),helpContent=el('div','catalogue-help-content');
  const intro=el("div","plugin-intro");intro.append(el("strong","","Your apps, your rules."),el("span","","Connect the tools your sidekicks need. You stay in control of every account and action."));
  const status=el('p','plugin-helper'),meta=el('div','catalogue-meta'),toolbar=el('div','installed-toolbar'),accountStatus=el('p','plugin-helper'),refresh=el('button','secondary','Refresh accounts');refresh.id='refresh-plugin-accounts';accountStatus.id='plugin-accounts-status';accountStatus.setAttribute('role','status');
  helpContent.append(intro,status);help.append(el('summary','','App access & setup'),helpContent);toolbar.append(accountStatus,refresh);meta.append(help,toolbar);body.append(meta,host);refresh.onclick=refreshAccounts;
  const context=()=>JSON.stringify([state?.composio?.configured,state?.data.composio?.userId,state?.data.composio?.grants.map(grant=>[grant.botId,grant.toolkit,grant.accountId,grant.accountLabel,grant.tools,grant.updatedAt]),state?.data.bots.map(bot=>[bot.id,bot.name]),!!state?.marimo?.installed,!!state?.marimo?.installing,!!state?.marimo?.error]);
  let changeSignature=JSON.stringify([context(),state?.composio?.accountsRevision]),auditSignature=JSON.stringify(state?.data.composio?.audit);
  const draw=()=>{
    accounts?.dispose();accounts=undefined;accountStatus.textContent='';toolbar.hidden=tab!=='installed'||!state?.composio?.configured;
    tabs.replaceChildren();for(const [key,label] of [["installed","Installed & access"],["browse","Explore apps"],["audit","Action history"]]){
      const button=el("button",key===tab?"active":"",label);button.onclick=()=>{tab=key;draw();};tabs.append(button);
    }
    status.textContent=!state?.composio?.configured?"For online integrations below, add your Composio project API key in Settings & providers → Composio. Local Marimo needs no Composio account.":state.composio.error||"Bot access is never automatic. Changes to connected apps still need your approval.";
    host.replaceChildren();host.className=tab==="audit"?"plugin-audit":`plugin-grid ${tab==="installed"?"plugin-installed":""}`;
    if(tab==='installed'){
      installedMarimo(host);const loading=el('p','plugin-helper','Loading connected accounts…');if(state?.composio?.configured)host.append(loading);
      accounts=new AccountsRefresh({
        load:async()=>{if(!state?.composio?.configured)return [];const value=await send('composio:accounts');if(!Array.isArray(value))throw new Error('Could not load connected accounts. Try Refresh accounts.');return (value as ComposioAccount[]).sort((a,b)=>a.id.localeCompare(b.id));},
        context,render:data=>installedPlugins(host,data),busy:value=>{refresh.disabled=value;refresh.setAttribute('aria-busy',String(value));},error:message=>{loading.remove();accountStatus.textContent=message;},
      });refreshAccounts();
    }else if(tab==='browse')browsePlugins(host);
    else auditPlugins(host);
  };
  const changed=()=>{const next=JSON.stringify([context(),state?.composio?.accountsRevision]);if(next!==changeSignature){changeSignature=next;toolbar.hidden=tab!=='installed'||!state?.composio?.configured;refreshAccounts();}const audit=JSON.stringify(state?.data.composio?.audit);if(tab==='audit'&&audit!==auditSignature){host.replaceChildren();auditPlugins(host);}auditSignature=audit;};
  appsChanged=changed;window.addEventListener('focus',refreshAccounts);draw();showSection(initial);
  return()=>{accounts?.dispose();window.removeEventListener('focus',refreshAccounts);if(appsChanged===changed)appsChanged=undefined;};
},"plugins-dialog catalogue-dialog");}
function installedMarimo(host:HTMLElement){if(state?.marimo?.installed||state?.marimo?.installing||state?.marimo?.error){const local=el('div','marimo-card-slot');host.append(local);marimoUI.mount(local,'installed');}}
function installedPlugins(host:HTMLElement,data:ComposioAccount[]){
  host.replaceChildren();installedMarimo(host);
  if(!state?.composio?.configured){if(!host.childElementCount){const explore=el('button','secondary','Explore apps');explore.onclick=()=>($('modal').querySelectorAll<HTMLButtonElement>('.plugin-tabs button')[1])?.click();host.append(el('p','plugin-helper','No installed plugins. Find Marimo in Explore apps; local plugins need no Composio account.'),explore);}return;}
  if(!host.childElementCount&&!data.length&&!state?.data.composio?.grants.some(g=>g.accountId==='noauth')){
    const empty=el('div','plugin-empty plugin-installed-empty'),copy=el('div');copy.append(el('strong','','No connected apps'),el('p','','Connect an app, then choose which bots can use it.'));empty.append(copy);
    const discover=el("button","primary","Explore apps →");discover.onclick=()=>($("modal").querySelectorAll<HTMLButtonElement>(".plugin-tabs button")[1])?.click();empty.append(discover);host.append(empty);
  }
  for(const account of data){const card=el("div","plugin-card");const heading=el("div","plugin-card-heading"),labels=el("div","plugin-card-labels");
    labels.append(el("strong","",appName(account.toolkit)),el("small","",account.alias||account.displayName||`Account · ${account.id.slice(-8)}`));
    heading.append(appLogo(account.toolkit),labels,el("span",`connection-state ${account.status==="ACTIVE"?"connected":""}`,account.status==="ACTIVE"?"Connected":account.status));card.append(heading);
    const grants=state?.data.composio?.grants.filter(g=>g.accountId===account.id)??[];
    card.append(el("p","",grants.length?`Shared with ${grants.map(g=>`${state?.data.bots.find(b=>b.id===g.botId)?.name??"Former bot"} · ${g.tools.length} tools`).join(", ")}`:"No bots have access yet. Choose who can use this account."));
    const actions=el("div","button-row");if(account.status==="ACTIVE"){
      const grant=el("button","primary","Grant to bot");grant.onclick=()=>grantEditor(account.toolkit,account);actions.append(grant);
    }
    const disconnect=el("button","danger","Disconnect");disconnect.onclick=async()=>{
      if(!await dialogs.confirm({title:'Disconnect account?',message:`Disconnect ${account.alias||account.displayName||account.toolkit} from Composio and revoke all bot grants? Active calls cannot be undone.`,confirmLabel:'Disconnect',danger:true}))return;
      if(await perform("composio:disconnect",{accountId:account.id})){await refreshView();openPlugins();}
    };actions.append(disconnect);card.append(actions);host.append(card);
  }
  for(const grant of state?.data.composio?.grants.filter(g=>g.accountId==="noauth")??[]){
    const card=el("div","plugin-card"),heading=el("div","plugin-card-heading"),labels=el("div","plugin-card-labels");
    labels.append(el("strong","",appName(grant.toolkit)),el("small","","Public app · no sign-in needed"));heading.append(appLogo(grant.toolkit),labels);card.append(heading,el("p","",`${state?.data.bots.find(b=>b.id===grant.botId)?.name??"Former bot"} can use ${grant.tools.length} selected tools.`));
    const actions=el("div","button-row"),manage=el("button","secondary","Manage tools"),remove=el("button","danger","Revoke");
    manage.onclick=()=>grantEditor(grant.toolkit,{id:"noauth",toolkit:grant.toolkit,alias:"Public",displayName:"",status:"ACTIVE"},grant.botId);
    remove.onclick=async()=>{if(await dialogs.confirm({title:'Revoke access?',message:`Revoke ${grant.toolkit} access for this bot?`,confirmLabel:'Revoke access',danger:true})&&await perform("composio:revoke",{grantId:grant.id})){await refreshView();openPlugins();}};
    actions.append(manage,remove);card.append(actions);host.append(card);
  }
  const publicNote=el("p","plugin-helper","Public/no-auth toolkits can be granted from Explore apps without connecting an account.");host.append(publicNote);
}
function browsePlugins(host:HTMLElement){
  const container=host;container.className="plugin-browser";
  const controls=el("div","plugin-search"),input=el("input","input") as HTMLInputElement;input.type='search';input.placeholder="Search 1,500+ apps (at least 3 characters)";input.setAttribute('aria-label','Search apps');
  const search=el("button","secondary","Search"),categories=el("select","input plugin-category"),results=el("div","plugin-grid"),more=el("button","secondary hidden","Load more");categories.id='plugin-category';categories.setAttribute('aria-label','App category');controls.append(input,categories,search);container.append(controls,results,more);
  let cursor:string|null=null,query="",category="",loading=false,round=0;const categoryNames=new Set<string>();
  const drawCategories=(names:string[])=>{categories.replaceChildren(new Option('All categories',''));for(const name of new Set([...names,...(category?[category]:[])]))categories.add(new Option(name,name));categories.value=category;};
  categories.onchange=()=>{category=categories.value;void load(true);};
  drawCategories([]);
  const load=async(reset:boolean)=>{
    if(!reset&&loading)return;
    query=input.value.trim();if(query&&query.length<3){round++;loading=false;search.disabled=false;results.replaceChildren(el("p","plugin-helper","Enter at least 3 characters for a full-catalog search."));more.classList.add("hidden");return;}
    if(reset){cursor=null;results.replaceChildren();if(!category)categoryNames.clear();}loading=true;const stamp=++round;search.disabled=true;
    if(reset&&marimoMatches(query,category)){const local=el('div','marimo-card-slot');results.append(local);marimoUI.mount(local);}
    for(const name of MARIMO_CATEGORIES)categoryNames.add(name);
    const progress=state?.composio?.configured?el('p','plugin-helper','Searching apps…'):undefined;if(reset&&progress)results.append(progress);
    let response:{items:ComposioToolkit[];nextCursor:string|null}|null=null,failure='';
    if(state?.composio?.configured){try{response=await send('composio:catalog',{query,cursor:cursor??undefined,category}) as {items:ComposioToolkit[];nextCursor:string|null};}catch(error){failure=error instanceof Error?error.message:String(error);}}
    else failure='The online app catalog needs a Composio project API key on this computer. Local plugins are listed separately.';
    await Promise.resolve();if(!results.isConnected||stamp!==round)return;
    loading=false;search.disabled=false;progress?.remove();
    cursor=response?.nextCursor??null;more.classList.toggle("hidden",!cursor);
    if(!response){
      const notice=el('div','plugin-empty');notice.id='composio-catalog-notice';notice.setAttribute('role','status');notice.append(el('p','plugin-helper',failure||'Could not load the Composio catalog.'));
      const retry=el('button','secondary',state?.composio?.configured?'Retry catalog':'Set up Composio');retry.onclick=()=>{if(state?.composio?.configured){notice.remove();void load(true);}else settingsDialog('composio');};notice.append(retry);results.append(notice);drawCategories([...categoryNames]);return;
    }
    for(const name of response.items.flatMap(t=>t.categories))categoryNames.add(name);
    drawCategories([...categoryNames].slice(0,14));
    if(!response.items.length&&!results.childElementCount)results.append(el("p","plugin-helper","No apps found."));
    for(const toolkit of response.items.filter(toolkit=>toolkit.slug!=='marimo')){
      const card=el("div","plugin-card"),heading=el("div","plugin-card-heading"),labels=el("div","plugin-card-labels");
      labels.append(el("strong","",toolkit.name),el("small","",toolkit.categories.slice(0,2).join(" · ")||"App"));heading.append(appLogo(toolkit.slug,toolkit.name,toolkit.logo),labels);
      card.append(heading,el("p","",toolkit.description||"Connect this app to give your bots more to work with."));
      const actions=el("div","button-row");if(toolkit.noAuth){const configure=el("button","primary","Choose tools");configure.onclick=()=>grantEditor(toolkit.slug,{id:"noauth",toolkit:toolkit.slug,alias:"Public",displayName:"",status:"ACTIVE"});actions.append(configure);}
      else {const connect=el("button","secondary","Connect account");connect.onclick=()=>connectDialog(toolkit);actions.append(connect);}card.append(actions);results.append(card);
    }
  };
  search.onclick=()=>void load(true);input.onkeydown=e=>{if(e.key==="Enter")void load(true);};more.onclick=()=>void load(false);
  void load(true);
}
function connectDialog(toolkit:ComposioToolkit){openDialog(`Connect ${toolkit.name}`,body=>{
  const heading=el("div","connect-hero");heading.append(appLogo(toolkit.slug,toolkit.name,toolkit.logo),el("span","",`Connect ${toolkit.name} to your team`));body.append(heading);
  body.append(el("p","plugin-helper","Sign-in opens in your system browser. No bot can use this account until you choose their tools here."));
  const alias=field("Optional account label (e.g. work)") as HTMLInputElement&{wrapper:HTMLElement};alias.maxLength=70;body.append(alias.wrapper);
  const actions=el("div","button-row"),connect=el("button","primary","Open secure sign-in"),back=el("button","secondary","Back");
  connect.onclick=async()=>{const outcome=await perform("composio:connect",{toolkit:toolkit.slug,alias:alias.value.trim()});if(outcome){showToast("Complete sign-in in your system browser, then grant bot access here.");openPlugins();}};
  back.onclick=()=>openPlugins();actions.append(connect,back);body.append(actions);
});}
function auditPlugins(host:HTMLElement){const entries=state?.data.composio?.audit.slice(-100).reverse()??[];
  if(!entries.length){host.append(el("p","plugin-helper","No Composio actions yet."));return;}
  for(const item of entries){const row=el("div","audit-entry");row.append(el("strong","",`${item.toolkit} · ${item.tool}`),el("span","",`  ${item.status} · ${item.summary}`),el("small","",`${state?.data.bots.find(b=>b.id===item.botId)?.name??"Former bot"} · ${item.accountLabel} · ${fmt(item.at)}`));host.append(row);}
}
function grantEditor(toolkit:string,account:ComposioAccount,initialBotId?:string){openDialog(`Choose access · ${appName(toolkit)}`,body=>{
  const heading=el("div","connect-hero");heading.append(appLogo(toolkit),el("span","",account.alias||account.displayName||"Public app"));body.append(heading);
  body.append(el("p","plugin-helper","Read-only tools are preselected. Turn on only the write tools this bot needs; every write still needs separate approval. Maximum 40 tools per grant."));
  const botSelect=el("select","input") as HTMLSelectElement;
  for(const bot of state?.data.bots??[])botSelect.add(new Option(`${bot.name}${bot.role==="chief"?" (Chief)":""}`,bot.id));botSelect.value=initialBotId??current()?.id??"";body.append(botSelect);
  const search=el("input","input") as HTMLInputElement;search.placeholder="Filter available tools";body.append(search);
  const list=el("div","plugin-tool-list");body.append(list);
  const actions=el("div","button-row"),save=el("button","primary","Save account & tool grant"),back=el("button","secondary","Back to Plugins"),revoke=el("button","danger","Remove this bot's grant");
  actions.append(save,back,revoke);body.append(actions);back.onclick=()=>openPlugins();
  let tools:ComposioToolInfo[]=[];const selected=new Set<string>();
  const existing=()=>state?.data.composio?.grants.find(g=>g.botId===botSelect.value&&g.toolkit===toolkit&&g.accountId===account.id);
  const draw=()=>{
    const previous=existing();selected.clear();
    for(const slug of previous?.tools??tools.filter(t=>t.access==="read").slice(0,40).map(t=>t.slug))selected.add(slug);
    list.replaceChildren();const rows:Array<{row:HTMLElement;text:string}>=[];
    for(const tool of tools){const row=el("label","plugin-tool-row"),checkbox=el("input") as HTMLInputElement;checkbox.type="checkbox";checkbox.checked=selected.has(tool.slug);checkbox.onchange=()=>checkbox.checked?selected.add(tool.slug):selected.delete(tool.slug);
      const details=el("span");details.append(el("strong","",tool.name||tool.slug),el("small",tool.access==="read"?"Read only":"Writes/unknown effect · approval required"),el("small","",tool.description.slice(0,180)));details.querySelectorAll("small")[0]?.classList.add(tool.access);row.append(checkbox,details);list.append(row);rows.push({row,text:`${tool.name} ${tool.slug} ${tool.description}`.toLowerCase()});
    }
    search.oninput=()=>{const query=search.value.trim().toLowerCase();for(const item of rows)item.row.classList.toggle("hidden",!!query&&!item.text.includes(query));};
    revoke.classList.toggle("hidden",!previous);
  };
  botSelect.onchange=draw;
  list.append(el("p","plugin-helper","Loading toolkit tools…"));
  void perform("composio:tools",{toolkit}).then(result=>{if(!body.isConnected||!Array.isArray(result))return;tools=result as ComposioToolInfo[];draw();if(!tools.length)list.append(el("p","plugin-helper","No tools available for this toolkit."));});
  save.onclick=async()=>{if(!selected.size){showToast("Select at least one tool.");return;}const result=await perform("composio:grant",{botId:botSelect.value,toolkit,accountId:account.id,tools:[...selected]});if(result){await refreshView();openPlugins();}};
  revoke.onclick=async()=>{const grant=existing();if(!grant||!await dialogs.confirm({title:'Remove bot grant?',message:`Remove ${account.alias||toolkit} access from ${state?.data.bots.find(b=>b.id===botSelect.value)?.name}?`,confirmLabel:'Remove grant',danger:true}))return;
    if(await perform("composio:revoke",{grantId:grant.id})){await refreshView();openPlugins();}
  };
},"plugins-dialog");}
const providerAuth=new ProviderAuth({send,open:openDialog,close:closeDialog,connected:()=>settingsDialog('providers'),notify:showToast});
window.addEventListener('beforeunload',()=>{providerAuth.dispose();sidebarDrag.dispose();});
$("create").onclick=()=>botDialog();$("edit-bot").onclick=()=>botDialog(current());$("open-workspace").onclick=()=>void openWorkspace();$("settings").onclick=()=>void settingsDialog();$("plugins").onclick=()=>openPlugins();$("add-routine").onclick=()=>routineDialog();
$("clear-chat").onclick=clearDialog;
$('docfoo-browse').onclick=()=>docfooUI.openCollections();
$('create-bot-collection').onclick=()=>void createBotCollection();
$('clear-bot-selection').onclick=clearBotSelection;
$('move-selected-bots').onclick=event=>{const ids=visibleBotIds().filter(id=>sidebarSelection.has(id));if(ids.length)showSidebarMenu($('move-selected-bots'),event,bulkMoveItems(ids));};
$("search").oninput=e=>{search=(e.target as HTMLInputElement).value.toLowerCase().trim();if(current())renderBots(current()!);};
$("send").onclick=()=>void submit();$("stop").onclick=()=>void perform("chat:stop",{botId:current()?.id});
async function submit(){
  if(speechComposer?.capturing){showToast('Finish or cancel recording before sending.');return;}
  const input=$("message") as HTMLTextAreaElement,bot=current();
  if(!bot||historyBusy(bot.id)||attachmentQueues.has(bot.id)||queryEditors.has(bot.id)||(!input.value.trim()&&!attachment))return;
  const text=input.value,selected=attachment;composerMentions.close();composerSkills.close();input.value="";input.style.height='auto';attachment=null;pendingSends.add(bot.id);
  if(isDocfoo(bot.id))$('transcript').scrollTop=$('transcript').scrollHeight;
  else {timelineScroll.reset();timelineSavedAnchor=undefined;}
  const latest=!isDocfoo(bot.id)&&(historyRequest||state?.views.find(view=>view.bot.id===bot.id)?.history?.hasNewer)?pageHistory('latest'):undefined;
  renderChat(bot);
  try{if(await perform('chat:send',{botId:bot.id,text,attachmentId:selected?.id})){await latest;await refreshView();}else if(current()?.id===bot.id&&!input.value&&!attachment){input.value=text;attachment=selected;resizeComposer();}else composerDrafts.set(bot.id,{text,attachment:selected});}
  finally{pendingSends.delete(bot.id);if(current())renderChat(current()!);input.focus();}
}
$('message').oninput=resizeComposer;
$("message").onkeydown=e=>{if(!e.isComposing&&e.key==="Enter"&&!e.shiftKey){e.preventDefault();void submit();}};
function queueAttachment(bot:Bot,load:(previousId?:string)=>Promise<ChatDraft['attachment']>,clearOnEmpty=false):Promise<void> {
  const epoch=attachmentEpochs.get(bot.id)??0,previous=attachmentQueues.get(bot.id)??Promise.resolve();
  const pending=previous.catch(()=>{}).then(async()=>{if((attachmentEpochs.get(bot.id)??0)!==epoch)return;const selected=current()?.id===bot.id?attachment:composerDrafts.get(bot.id)?.attachment,result=await load(selected?.id);if(!result&&!clearOnEmpty)return;
    if((attachmentEpochs.get(bot.id)??0)!==epoch||!state?.data.bots.some(b=>b.id===bot.id)){if(result)void send('chat:discard-attachment',{botId:bot.id,id:result.id}).catch(()=>{});return;}
    if(current()?.id===bot.id){attachment=result;renderChat(bot);}else composerDrafts.set(bot.id,{text:composerDrafts.get(bot.id)?.text??'',attachment:result});
  }).catch(e=>showToast(e instanceof Error?e.message:String(e))).finally(()=>{if(attachmentQueues.get(bot.id)===pending)attachmentQueues.delete(bot.id);const active=current();if(active)renderChat(active);});
  attachmentQueues.set(bot.id,pending);if(current()?.id===bot.id)renderChat(bot);return pending;
}
$('attach').onclick=()=>{const bot=current();if(bot)queueAttachment(bot,async previousId=>await send('chat:attach',{botId:bot.id,attachmentId:previousId}) as ChatDraft['attachment']);};
async function attachFiles(files:File[]){const bot=current(),input=$<HTMLTextAreaElement>('message');if(!bot||isDocfoo(bot.id)||input.disabled||!files.length)return;queueAttachment(bot,async previousId=>await send('chat:attach-data',{botId:bot.id,attachmentId:previousId,files:await attachmentPayload(files)}) as ChatDraft['attachment']);}
$('message').addEventListener('paste',event=>{const files=filesFromTransfer(event.clipboardData);if(files.length&&current()&&!isDocfoo(current()!.id)&&!$<HTMLTextAreaElement>('message').disabled){event.preventDefault();void attachFiles(files);}});
const composerDrop=document.querySelector<HTMLElement>('.composer')!;
composerDrop.addEventListener('dragover',event=>{if(event.dataTransfer?.types.includes('Files')&&current()&&!isDocfoo(current()!.id)&&!$<HTMLTextAreaElement>('message').disabled){event.preventDefault();composerDrop.classList.add('drag-over');}});
composerDrop.addEventListener('dragleave',()=>composerDrop.classList.remove('drag-over'));
composerDrop.addEventListener('drop',event=>{composerDrop.classList.remove('drag-over');if(!event.dataTransfer?.types.includes('Files'))return;event.preventDefault();if(!current()||isDocfoo(current()!.id))return;const files=filesFromTransfer(event.dataTransfer);if(files.length)void attachFiles(files);else showToast('Drop PDF, PPTX, DOCX, XLSX, text files, or PNG/JPEG/WebP images here.');});
$("model").onchange=async e=>{const value=(e.target as HTMLSelectElement).value,bot=current();if(bot){await perform("model:set",{botId:bot.id,key:value});await refreshView();}};
$("thinking").onchange=e=>{const value=(e.target as HTMLSelectElement).value;if(current())void perform("thinking:set",{botId:current()!.id,level:value});};
$('toggle-sidebar').onclick=toggleSidebar;
$("toggle-panel").onclick=toggleSidePanel;
$('close-browser').onclick=async()=>{const bot=current();if(!bot||historyBusy(bot.id)||!state?.views.find(view=>view.bot.id===bot.id)?.browserTabs)return;if(!await dialogs.confirm({title:'Close browser tabs?',message:`Close all of ${bot.name}'s browser tabs? Unsaved forms, page state and navigation history will be lost. Cookies and saved login storage are kept.`,confirmLabel:'Close tabs',danger:true}))return;await perform('browser:close',{botId:bot.id});};
$("screen-expand").onclick=openBrowserTheater;
$("side-screen-frame").onclick=openBrowserTheater;
$("side-screen-frame").onkeydown=e=>{if(e.key==='Enter'||e.key===' '){e.preventDefault();openBrowserTheater();}};
$("browser-dim").onclick=closeBrowserTheater;
$("hide-panel").onclick=hideSidePanel;
$("activity-toggle").onclick=()=>{const visible=$( "activity-body" ).classList.toggle("hidden");$("activity-toggle").setAttribute("aria-expanded",String(!visible));};
$("more-options").onclick=()=>setResponseOptions($("response-options").classList.contains("hidden"));
document.addEventListener("pointerdown",event=>{if(event.target instanceof Node&&!ModelSelect.containsPopup(event.target)&&!$("response-options").contains(event.target)&&!$("more-options").contains(event.target)&&!$("response-options").classList.contains("hidden"))setResponseOptions(false);});
$("browser-go").onclick=()=>{const url=($("address") as HTMLInputElement).value;if(current()&&url)void perform("browser:navigate",{botId:current()!.id,url});};
$("address").onkeydown=e=>{if(e.key==="Enter")$("browser-go").click();};
for(const [id,action] of [["browser-back","browser:back"],["browser-forward","browser:forward"],["browser-reload","browser:reload"]])$(id).onclick=()=>void perform(action,{botId:current()?.id});
$("browser-pause").onclick=()=>void perform("browser:pause",{botId:current()?.id,value:!state?.browser?.paused});
$("browser-shield").onclick=async()=>{const bot=current(),wasPrivate=state?.browser?.private;if(!bot)return;if(wasPrivate&&!await dialogs.confirm({title:'Unshield this page?',message:'Your bot will then be able to read and interact with this page.',confirmLabel:'Unshield page'}))return;await perform('browser:private',{botId:bot.id,value:!wasPrivate});};
$("min").onclick=()=>void perform("window:min");$("max").onclick=()=>void perform("window:max");$("close").onclick=()=>void perform("window:close");
window.addEventListener("resize",()=>{layoutBrowser();const bot=current();if(bot)queryEditors.get(bot.id)?.reveal();});const browserResize=new ResizeObserver(layoutBrowser);browserResize.observe($("browser-surface"));browserResize.observe($("screen-surface"));
dismissOnBackdrop(modal,closeDialog);
document.addEventListener('visibilitychange',()=>marimoUI.syncVisibility());
window.addEventListener("keydown",e=>{if(e.defaultPrevented||e.key!=="Escape")return;if(!modal.classList.contains("hidden"))closeDialog();else if(!$("response-options").classList.contains("hidden"))setResponseOptions(false);else if(theater)closeBrowserTheater();else if(sidebarSelection.size)clearBotSelection();});
let creatingCollection=false;
window.pikins.onAppShortcut(shortcut=>{
  if(!state||document.hidden||sidebarDrag.holding||dialogs.isOpen||sidebarContext.isOpen||ModelSelect.isOpen||speechComposer?.capturing||creatingCollection||!modal.classList.contains('hidden')||!$('birth-overlay').classList.contains('hidden'))return;
  if(shortcut==='new-bot')botDialog();
  else if(shortcut==='new-collection'){creatingCollection=true;void createBotCollection(undefined,true).catch(error=>showToast(error instanceof Error?error.message:String(error))).finally(()=>{creatingCollection=false;});}
});
setInterval(()=>{
  if(!state)return;
  const now=Date.now();
  for(const card of subagentCards.values())card.tick(now);
  for(const view of state.views){
    if(!view.busy)continue;
    const motion=botUiState(view.bot.id,view,state.data.approvals);
    const row=botRows.get(view.bot.id);if(row)updateSidebarActivity(row,view.bot,view,motion,now);
    if(view.bot.id===state.data.activeBotId){const working=transcriptNodes.get(`${view.bot.id}:working`);if(working)updateWorking(working.node,view.bot,view,motion,now);}
  }
},1000);
speechComposer=new SpeechComposer($<HTMLButtonElement>('speech-mic'),$('speech-status'),{
  send,botId:()=>current()?.id,settings:()=>speechSettings(state?.data.speech),
  blocked:()=>document.hidden||sidebarDrag.holding||dialogs.isOpen||ModelSelect.isOpen||sidebarContext.isOpen||!modal.classList.contains('hidden')||!$('birth-overlay').classList.contains('hidden')||$<HTMLTextAreaElement>('message').disabled||queryEditors.has(current()?.id??''),
  setup:()=>settingsDialog(),notify:showToast,
  insert:(botId,text)=>{
    if(!state?.data.bots.some(bot=>bot.id===botId)){showToast('The target bot was removed. Transcript discarded.');return;}
    if(current()?.id===botId){const input=$<HTMLTextAreaElement>('message'),inserted=insertSpeechText(input.value,text,input.selectionStart);input.value=inserted.text;input.setSelectionRange(inserted.cursor,inserted.cursor);resizeComposer();if(!dialogs.isOpen&&modal.classList.contains('hidden'))input.focus();}
    else{const draft=composerDrafts.get(botId)??{text:'',attachment:null};composerDrafts.set(botId,{...draft,text:insertSpeechText(draft.text,text).text});showToast('Transcript added to the original bot’s draft.');}
  },
});
window.pikins.onSpeechShortcut(shortcut=>speechComposer?.shortcut(shortcut));
function releaseTimelineFollow(){if(!isDocfoo(current()?.id??'')){timelineScroll.stopFollowing();timelineSavedAnchor=timelineAnchor();}}
$('transcript').addEventListener('wheel',event=>{if(!event.ctrlKey&&event.deltaY<0)releaseTimelineFollow();},{passive:true});
$('transcript').addEventListener('touchstart',event=>{timelineTouchY=event.touches[0]?.clientY;},{passive:true});
$('transcript').addEventListener('touchmove',event=>{const y=event.touches[0]?.clientY;if(y!==undefined&&timelineTouchY!==undefined&&y>timelineTouchY)releaseTimelineFollow();timelineTouchY=y;},{passive:true});
$('transcript').addEventListener('keydown',event=>{if(['ArrowUp','PageUp','Home'].includes(event.key)&&!(event.target as Element).closest('input,textarea,select,[contenteditable="true"]'))releaseTimelineFollow();});
$('transcript').addEventListener('scroll',()=>{if(!isDocfoo(current()?.id??'')){timelineSavedAnchor=timelineAnchor();const transcript=$('transcript');timelineScroll.observe(transcript.scrollTop,transcript.scrollHeight,transcript.clientHeight,!!state?.views.find(view=>view.bot.id===current()?.id)?.history?.hasNewer);queueTimelinePaint();}},{passive:true});
$('chat-latest').onclick=()=>void pageHistory('latest');
window.pikins.onUpdate(update=>{if(state){state=applyViewUpdate(state,update);render();}else void refreshView();});
$<HTMLInputElement>('font-slider').oninput=()=>appearance.update({chatFontSize:Number($<HTMLInputElement>('font-slider').value)});
$<HTMLInputElement>('font-slider').onchange=()=>{void appearance.save();};
installReadingControls({
  blocked:()=>!state||document.hidden||theater||sidebarDrag.holding||dialogs.isOpen||sidebarContext.isOpen||ModelSelect.isOpen||!!speechComposer?.capturing||creatingCollection||!modal.classList.contains('hidden')||!$('response-options').classList.contains('hidden')||!$('birth-overlay').classList.contains('hidden'),
  teammates:toggleSidebar,space:toggleSidePanel,
});
function renderWindowState(value:{maximized:boolean}){const button=$('max');button.title=value.maximized?'Restore window':'Maximize window';button.setAttribute('aria-label',button.title);button.dataset.maximized=String(value.maximized);}
window.pikins.onDialog(request=>{void dialogs.confirm(request).then(confirmed=>perform('dialog:respond',{id:request.id,confirmed}));});
window.pikins.onWindowState(renderWindowState);void send('window:state').then(value=>renderWindowState(value as {maximized:boolean}));
window.pikins.onBrowserLaunch(botId=>{if(current()?.id===botId&&!panelOpen)openSidePanel();});
window.pikins.onView(view=>{state=view;render();});window.pikins.onBrowserPreviewClick(botId=>{if(current()?.id===botId&&panelOpen&&!theater&&modal.classList.contains('hidden'))openBrowserTheater();});window.pikins.onWarning(showToast);window.pikins.onAuthPrompt(info=>providerAuth.prompt(info));window.pikins.onAuthEvent(event=>providerAuth.event(event));
void send("view").then(view=>{state=view as AppView;render();});
