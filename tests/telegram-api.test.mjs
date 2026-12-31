import { test } from 'node:test';
import assert from 'node:assert/strict';
import { BotApi, TelegramApiError, telegramPhoto } from '../dist/main/integrations/telegram/api.js';

const token='123456789:'+ 'a'.repeat(35),png=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jMZkAAAAASUVORK5CYII=','base64');

test('photo uploads use sendPhoto multipart with real bytes and a literal identifying caption',async()=>{
  const calls=[],api=new BotApi(token,async(url,options)=>{calls.push({url,options});return new Response(JSON.stringify({ok:true,result:{message_id:1}}));});
  await api.upload(42,'diagram.png',png,undefined,{kind:'photo',caption:'Figure 1 · Main **diagram**'});
  const {url,options}=calls[0],form=options.body;assert.ok(url.endsWith('/sendPhoto'));assert.equal(form.get('chat_id'),'42');assert.equal(form.get('document'),null);assert.equal(form.get('parse_mode'),null);assert.equal(form.get('caption'),'Figure 1 · Main **diagram**');
  const photo=form.get('photo');assert.equal(photo.name,'diagram.png');assert.equal(photo.type,'image/png');assert.deepEqual(Buffer.from(await photo.arrayBuffer()),png);
  await api.upload(42,'source.txt',Buffer.from('original file'));assert.ok(calls[1].url.endsWith('/sendDocument'));assert.equal(calls[1].options.body.get('photo'),null);
});

test('photo preflight follows Telegram size/dimension/aspect constraints without bitmap decoding',async()=>{
  assert.equal(telegramPhoto(png),true);
  const sized=(width,height)=>{const bytes=Buffer.from(png);bytes.writeUInt32BE(width,16);bytes.writeUInt32BE(height,20);return bytes;};
  assert.equal(telegramPhoto(sized(9000,1000)),true);assert.equal(telegramPhoto(sized(9001,1000)),false);assert.equal(telegramPhoto(sized(4000,100)),false);
  const big=Buffer.alloc(10_000_001);png.copy(big);assert.equal(telegramPhoto(big),false);
  assert.throws(()=>telegramPhoto(Buffer.from('<svg onload="bad()"/>')),/valid PNG/);
  let requests=0;const api=new BotApi(token,async()=>{requests++;return new Response('{"ok":true}');});
  await assert.rejects(api.upload(42,'wide.png',sized(4000,100),undefined,{kind:'photo'}),/photo limits/);assert.equal(requests,0);
});

test('photo failures expose safe errors and definite API refusal codes, never tokens or raw bodies',async()=>{
  const offline=new BotApi(token,async()=>{throw new Error('network '+token);});await assert.rejects(offline.upload(42,'diagram.png',png,undefined,{kind:'photo'}),error=>!error.message.includes(token));
  const rejected=new BotApi(token,async()=>new Response(JSON.stringify({ok:false,error_code:400,description:'secret '+token}),{status:400}));
  await assert.rejects(rejected.upload(42,'diagram.png',png,undefined,{kind:'photo'}),error=>error instanceof TelegramApiError&&error.code===400&&!error.message.includes(token));
});
