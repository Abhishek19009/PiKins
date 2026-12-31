import test from 'node:test';
import assert from 'node:assert/strict';
import { imageFormat } from '../dist/main/media/media-format.js';
import { publicAddress,publicImageUrl,fetchPublicImage } from '../dist/main/media/public-images.js';
import { validImageRef } from '../dist/shared/media/media.js';
import { toMessages } from '../dist/main/chat/messages.js';
import { conversationEntries } from '../dist/renderer/chat/conversation.js';
import { browserTools } from '../dist/main/browser/browser-tools.js';
import { withSkillContext } from '../dist/shared/skills/skill-references.js';
import { restoreQuery } from '../dist/main/chat/chat-session.js';
const png=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Wl6fWQAAAAASUVORK5CYII=','base64');
const image={id:'a'.repeat(64),name:'Screenshot.png',mimeType:'image/png',width:1,height:1,bytes:png.length,capturedAt:123};
const shot={role:'toolResult',toolCallId:'tool-1',toolName:'screenshot',content:[{type:'image',data:png.toString('base64'),mimeType:'image/png'}],details:{chatImages:[image]},timestamp:2};
test('image sniffing validates actual formats, sizes and dimensions before bitmap decoding',()=>{
 assert.deepEqual(imageFormat(png),{mimeType:'image/png',width:1,height:1});assert.equal(validImageRef(image),true);
 for(const bytes of [Buffer.from('<svg><script>alert(1)</script></svg>'),Buffer.from('not an image'),Buffer.alloc(10_000_001)])assert.throws(()=>imageFormat(bytes));
 const oversized=Buffer.from(png);oversized.writeUInt32BE(16001,16);assert.throws(()=>imageFormat(oversized),/dimensions/);assert.equal(validImageRef({...image,id:'../../secrets'}),false);assert.equal(validImageRef({...image,width:0}),false);
});
test('public-image URL policy rejects credentials, local/reserved addresses and non-web protocols',async()=>{
 for(const address of ['127.0.0.1','10.1.2.3','192.168.0.3','172.16.0.1','169.254.169.254','0.0.0.0','100.64.0.1','198.18.0.1','192.0.2.3','203.0.113.3','224.0.0.1','::1','::ffff:127.0.0.1','fc00::1','fe80::1','2001:db8::1','2001:0000:0:0:0:0:0:1','2002:7f00:1::','3fff::1'])assert.equal(publicAddress(address),false,address);
 for(const address of ['1.1.1.1','8.8.8.8','2606:4700:4700::1111'])assert.equal(publicAddress(address),true,address);
 for(const url of ['file:///C:/secret.png','data:image/png;base64,x','https://user:pass@example.com/a.png','http://localhost/a.png','https://example.com:8080/a.png'])assert.throws(()=>publicImageUrl(url));
 assert.equal(publicImageUrl('https://example.com/a.png').hostname,'example.com');await assert.rejects(()=>fetchPublicImage('http://127.0.0.1/a.png'),/Private|reserved/);
});
test('user image content is projected as metadata, not base64 IPC payloads, with original # query restored',()=>{
 const original='Please use #pdf-scan',user={role:'user',content:[{type:'text',text:withSkillContext(original,[{name:'pdf-scan',body:'Hidden details'}])},{type:'image',data:png.toString('base64'),mimeType:'image/png'}],timestamp:1};
 const result=toMessages([user],[],[],()=>image);assert.equal(result[0].text,original);assert.deepEqual(result[0].images,[image]);assert.ok(!JSON.stringify(result).includes(png.toString('base64')));assert.equal(restoreQuery(user).text,original);assert.equal(restoreQuery(user).attachment.images.length,1);
});
test('only real explicitly shared successful tool images become galleries; hidden captures stay quiet',()=>{
 const user={role:'user',content:'Show the page.',timestamp:1};const messages=toMessages([user,shot]);assert.equal(messages.filter(m=>m.role==='images').length,1);assert.equal(toMessages([user,{...shot,details:{}}]).some(m=>m.role==='images'),false);assert.equal(toMessages([user,{...shot,isError:true}]).some(m=>m.role==='images'),false);assert.equal(toMessages([user,{...shot,toolName:'untrusted_tool'}]).some(m=>m.role==='images'),false);
 assert.equal(conversationEntries('b',messages,'https://example.com').filter(m=>m.kind==='images').length,1);
 assert.deepEqual(toMessages([user,shot],[1]),[]);
});
test('explicit images during teammate tasks appear only in the recipient chat, without fake assistant replies',()=>{
 const peer={role:'custom',customType:'pikins.peer.request',content:'Message from @caller',details:{exchangeId:'e'},timestamp:1};
 return import('../dist/main/agents/collaboration.js').then(({PEER_REQUEST})=>{peer.customType=PEER_REQUEST;const messages=toMessages([peer,shot]);assert.equal(messages.filter(m=>m.role==='images').length,1);assert.equal(messages.some(m=>m.role==='tool'||m.role==='assistant'),false);});
});
test('page image discovery uses the same privacy gate and does not bypass private/paused pages',async()=>{
 let blocked=false,reads=0;const browser={agentPaused:false,touch(){},async refreshPrivacy(){},isPrivate(){return blocked;},isBlocked(){return blocked;},getWebContents(){return {async executeJavaScript(code){reads++;const img={currentSrc:'https://example.com/photo.png',alt:'Photo',naturalWidth:100,naturalHeight:100,getBoundingClientRect:()=>({width:100,height:100,left:0,right:100,top:0,bottom:100})};return new Function('document','innerWidth','innerHeight',`return ${code}`)({images:[img]},500,500);}};}};
 const tool=browserTools('b',browser,{request:async()=>true}).find(t=>t.name==='list_page_images');const result=await tool.execute('t',{});assert.match(result.content[0].text,/photo.png/);assert.equal(reads,1);blocked=true;const hidden=await tool.execute('t',{});assert.doesNotMatch(hidden.content[0].text,/photo.png/);assert.equal(reads,1);
});
test('shared screenshot materialisation occurs after approval and final privacy checks',async()=>{
 let blocked=false,denied=false,stored=0;
 const browser={agentPaused:false,touch(){},async refreshPrivacy(){},isPrivate(){return blocked;},isBlocked(){return blocked;},getActiveId(){return 1;},getTabs(){return [{id:1,url:'https://example.com/page',title:'Page'}];},async screenshot(){return {data:png.toString('base64'),width:1,height:1};}};
 const approval={async request(){return !denied;}},media={put(){stored++;return image;},retain(){},releaseDraft(){},trackDraft(){}};
 const tool=browserTools('b',browser,approval,undefined,media).find(t=>t.name==='screenshot');
 let result=await tool.execute('t',{share:true});assert.deepEqual(result.details.chatImages,[image]);assert.equal(stored,1);
 result=await tool.execute('t',{});assert.equal(result.details.chatImages,undefined);assert.equal(stored,1);
 denied=true;result=await tool.execute('t',{share:true});assert.equal(result.details.chatImages,undefined);assert.equal(stored,1);denied=false;
 browser.screenshot=async()=>{blocked=true;return {data:png.toString('base64'),width:1,height:1};};result=await tool.execute('t',{share:true});assert.equal(result.details.chatImages,undefined);assert.equal(stored,1);
});
