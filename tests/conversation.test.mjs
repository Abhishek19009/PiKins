import {test} from 'node:test';
import assert from 'node:assert/strict';
import {conversationEntries} from '../dist/renderer/chat/conversation.js';
import {toMessages} from '../dist/main/chat/messages.js';

test('only actual browser use gets a single current-turn Browser card',()=>{
  const messages=[
    {role:'user',text:'Check the team',time:1},
    {role:'tool',toolName:'bot_status',text:'internal details'},
    {role:'assistant',text:'Everyone is ready',time:2},
  ];
  assert.equal(conversationEntries('chief',messages,'https://example.com').filter(entry=>entry.kind==='browser').length,0);
  messages.push({role:'user',text:'Open a page',time:3},{role:'tool',toolName:'composio_find_tools',text:'raw schema'},
    {role:'tool',toolName:'navigate',text:'Opened page'},
    {role:'assistant',text:'I found it',time:4},
    {role:'tool',toolName:'read_page',text:'Page contents'});
  const entries=conversationEntries('chief',messages,'https://example.com');
  assert.equal(entries.filter(entry=>entry.kind==='browser').length,1);
  assert.equal(entries.find(entry=>entry.kind==='browser').steps.length,2);
  assert.equal(entries.some(entry=>entry.message?.text==='raw schema'),false);
  messages.push({role:'user',text:'Thanks',time:5},{role:'assistant',text:'You are welcome',time:6});
  assert.equal(conversationEntries('chief',messages,'https://example.com').some(entry=>entry.kind==='browser'),false);
});

test('hidden failed turns produce no query, browser card, or stray date divider',()=>{
  const history=[{role:'user',content:'This turn must be hidden',timestamp:1},
    {role:'toolResult',toolName:'navigate',content:[{type:'text',text:'Opened a site'}],isError:false,timestamp:2},
    {role:'assistant',content:[{type:'text',text:'This draft must be hidden'}],stopReason:'error',timestamp:3}];
  assert.deepEqual(conversationEntries('bot',toMessages(history),'https://example.com'),[]);
  history.push({role:'user',content:'This turn succeeded',timestamp:4},
    {role:'assistant',content:[{type:'text',text:'All done'}],stopReason:'stop',timestamp:5});
  const entries=conversationEntries('bot',toMessages(history),'https://example.com');
  assert.deepEqual(entries.filter(entry=>entry.message).map(entry=>entry.message.text),['This turn succeeded','All done']);
  assert.equal(entries.filter(entry=>entry.kind==='day').length,1);
});

test('question batches have stable timeline identities before and after submission and stay bot-scoped',()=>{
  const batch={id:'call-1',botId:'chief',createdAt:3,afterMessageTime:2,turnTime:1,status:'pending',questions:[]};
  const messages=[{role:'user',text:'Make a plan',time:1},{role:'assistant',text:'A few decisions first.',time:2},
    {role:'tool',toolName:'navigate',text:'Opened a page',time:4}];
  const entries=conversationEntries('chief',messages,'https://example.com',[batch,{...batch,id:'other',botId:'worker'}]);
  assert.equal(entries.filter(entry=>entry.kind==='qna').length,1);
  assert.equal(entries.findIndex(entry=>entry.kind==='qna'),entries.findIndex(entry=>entry.kind==='assistant')+1);
  assert.equal(entries.find(entry=>entry.kind==='qna').key,'chief:qna:call-1');
  const answered={...batch,status:'answered',answers:[]};messages.push({role:'qna',text:'',qna:answered,time:5});
  const submitted=conversationEntries('chief',messages,'https://example.com',[batch]);
  assert.equal(submitted.filter(entry=>entry.kind==='qna').length,1);
  assert.equal(submitted.find(entry=>entry.kind==='qna').key,'chief:qna:call-1');
  assert.equal(submitted.find(entry=>entry.kind==='qna').qna.status,'answered');
});

test('scheduled runs appear as timeline events, not user prompts, and start a fresh browser turn',()=>{
  const entries=conversationEntries('chief',[
    {role:'user',text:'Set up the routine',time:1},
    {role:'assistant',text:'Done',time:2},
    {role:'routine',text:'News watch',time:3},
    {role:'tool',toolName:'navigate',text:'Opened page',time:4},
    {role:'assistant',text:'Here is the update',time:5},
  ],'https://example.com');
  assert.equal(entries.filter(entry=>entry.kind==='user').length,1);
  assert.equal(entries.find(entry=>entry.kind==='routine').message.text,'News watch');
  assert.equal(entries.find(entry=>entry.kind==='browser').key,'chief:browser:2');
  assert.equal(entries.at(-1).message.text,'Here is the update');
});

test('adjacent follow-up exchanges group into one stable inline thread and never expose hidden tool results',()=>{
  const first={id:'ask-1',threadId:'ask-1',fromId:'writer',toId:'pdf',question:'Threshold?',answer:'$40',status:'done',createdAt:2};
  const second={...first,id:'ask-2',question:'Page?',answer:'Page 8',createdAt:4};
  const messages=[{role:'user',id:'query',text:'Ask @pdf-bot',time:1},{role:'collaboration',id:'anchor-1',text:'',collaborationId:'ask-1',time:2},
    {role:'tool',toolName:'ask_bot',text:'HIDDEN TOOL DETAILS',time:3},{role:'collaboration',id:'anchor-2',text:'',collaborationId:'ask-2',time:4},{role:'assistant',text:'$40, page 8.',time:5}];
  const entries=conversationEntries('writer',messages,undefined,[],[first,second]);
  assert.equal(entries.filter(entry=>entry.kind==='collaboration').length,1);assert.equal(entries.find(entry=>entry.kind==='collaboration').key,'writer:collaboration:ask-1');
  assert.deepEqual(entries.find(entry=>entry.kind==='collaboration').exchanges.map(item=>item.id),['ask-1','ask-2']);
  assert.ok(!JSON.stringify(entries).includes('HIDDEN TOOL DETAILS'));
  assert.equal(conversationEntries('writer',messages.slice(0,1),undefined,[],[first,second]).some(entry=>entry.kind==='collaboration'),false);
});

test('interleaved clarifications stay before the follow-up that answers them',()=>{
  const first={id:'research',threadId:'research',fromId:'chief',toId:'lin',question:'Research a London station',answer:'Research saved',status:'done',createdAt:2};
  const clarification={...first,id:'clarify',threadId:'clarify',fromId:'lin',toId:'chief',question:'Which station?',answer:'Choose one yourself',createdAt:4};
  const followup={...first,id:'choose',question:'Choose a busy station yourself',answer:'Chose Waterloo',createdAt:5};
  const messages=[{role:'user',id:'query',text:'Research London',time:1},
    {role:'collaboration',id:'outgoing',collaborationId:first.id,text:'',time:2},
    {role:'assistant',id:'ack',text:'Lin is researching',time:3},
    {role:'collaboration',id:'incoming',collaborationId:clarification.id,text:'',time:4},
    {role:'collaboration',id:'followup',collaborationId:followup.id,text:'',time:5},
    {role:'collaboration',id:'completion',collaborationId:first.id,text:'',time:6}];
  const before=conversationEntries('chief',messages.slice(0,4),undefined,[],[first,clarification,followup]);
  const after=conversationEntries('chief',messages,undefined,[],[first,clarification,followup]);
  assert.deepEqual(after.filter(e=>e.kind!=='day').map(e=>e.exchanges?.map(h=>h.id)??e.message.id),['query',['research'],'ack',['clarify'],['choose']]);
  const cards=after.filter(e=>e.kind==='collaboration');
  assert.deepEqual(cards.map(e=>e.key),['chief:collaboration:research','chief:collaboration:clarify','chief:collaboration:choose']);
  assert.equal(cards[0].exchanges[0].question,first.question,'The original card must not preview the later choose instruction');
  assert.equal(cards[0].key,before.find(e=>e.exchanges?.[0].id==='research').key);
  assert.equal(new Set(after.map(e=>e.key)).size,after.length,'Split segments need distinct DOM identities');
});

test('same-thread follow-ups do not jump across assistant replies or later human turns',()=>{
  const first={id:'one',threadId:'thread',fromId:'chief',toId:'lin',question:'First',answer:'Done',status:'done',createdAt:1};
  const second={...first,id:'two',question:'Second',createdAt:3},third={...first,id:'three',question:'Third',createdAt:5};
  const messages=[{role:'collaboration',id:'a',collaborationId:'one',text:'',time:1},
    {role:'assistant',id:'reply',text:'An update',time:2},
    {role:'collaboration',id:'b',collaborationId:'two',text:'',time:3},
    {role:'user',id:'next-turn',text:'Continue',time:4},
    {role:'collaboration',id:'c',collaborationId:'three',text:'',time:5}];
  const entries=conversationEntries('chief',messages,undefined,[],[first,second,third]);
  assert.deepEqual(entries.filter(e=>e.kind==='collaboration').map(e=>e.exchanges.map(h=>h.id)),[['one'],['two'],['three']]);
});

test('duplicate completion anchors neither create date dividers nor split adjacent follow-ups',()=>{
  const first={id:'one',threadId:'one',fromId:'chief',toId:'lin',question:'First',answer:'Done',status:'done',createdAt:1};
  const second={...first,id:'two',question:'Second',createdAt:2};
  const messages=[{role:'collaboration',id:'outgoing',collaborationId:'one',text:'',time:1},
    {role:'collaboration',id:'duplicate',collaborationId:'one',text:'',time:86400001},
    {role:'collaboration',id:'followup',collaborationId:'two',text:'',time:2}];
  const entries=conversationEntries('chief',messages,undefined,[],[first,second]);
  assert.equal(entries.filter(e=>e.kind==='day').length,1);
  assert.deepEqual(entries.filter(e=>e.kind==='collaboration').map(e=>e.exchanges.map(h=>h.id)),[['one','two']]);
});

test('canonical query IDs stay stable when compaction markers are hidden from chat',()=>{
  const messages=[{id:'request-a',role:'user',text:'Keep this',time:1},{id:'reply-a',role:'assistant',text:'Kept reply',time:2}];
  const before=conversationEntries('bot',messages);
  messages.push({id:'compact-a',role:'compaction',text:'Chat is compacted',time:3},{id:'request-b',role:'user',text:'Continue',time:4});
  const after=conversationEntries('bot',messages);
  assert.equal(after.find(entry=>entry.message?.id==='request-a').key,before.find(entry=>entry.message?.id==='request-a').key);
  assert.equal(after.find(entry=>entry.message?.id==='reply-a').key,'bot:message:reply-a');
  assert.equal(after.some(entry=>entry.message?.role==='compaction'),false);
  assert.equal(after.filter(entry=>entry.kind==='assistant').length,1);
});
