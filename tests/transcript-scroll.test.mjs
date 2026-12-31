import test from 'node:test';
import assert from 'node:assert/strict';
import { TranscriptScroll } from '../dist/renderer/chat/transcript-scroll.js';

const bottom = scroll => scroll.remember(1000,1000);

test('a small upward scroll from the bottom releases follow immediately, inside the old 105px zone',()=>{
  const scroll=new TranscriptScroll();bottom(scroll);
  scroll.observe(964,1600,600);assert.equal(scroll.following,false);
  scroll.remember(964);scroll.observe(964,1600,600);assert.equal(scroll.following,false);
  scroll.observe(928,1600,600);assert.equal(scroll.following,false);
});

test('upward wheel/touch/key intent releases follow before the browser moves a pixel',()=>{
  const scroll=new TranscriptScroll();bottom(scroll);scroll.stopFollowing();
  scroll.observe(1000,1600,600);assert.equal(scroll.following,false);
  scroll.observe(999.5,1600,600);assert.equal(scroll.following,false);
  scroll.remember(999.5);scroll.observe(999.5,1600,600);assert.equal(scroll.following,false);
});

test('only scrolling downward back to the actual bottom re-enables follow',()=>{
  const scroll=new TranscriptScroll();bottom(scroll);scroll.observe(930,1600,600);
  scroll.observe(970,1600,600);assert.equal(scroll.following,false);
  scroll.observe(998,1600,600);assert.equal(scroll.following,false);
  scroll.observe(999.5,1600,600);assert.equal(scroll.following,true);
});

test('live reply/resize position bookkeeping preserves both following and reading modes',()=>{
  const scroll=new TranscriptScroll();bottom(scroll);
  scroll.remember(1200);scroll.observe(1200,1800,600);assert.equal(scroll.following,true);
  scroll.observe(1164,1800,600);assert.equal(scroll.following,false);
  scroll.remember(1184);scroll.observe(1184,1820,600);assert.equal(scroll.following,false);
  scroll.remember(500);scroll.observe(500,1100,600);assert.equal(scroll.following,false);
});

test('layout clamping a followed bottom upward does not mistake resizing for user scrolling',()=>{
  const scroll=new TranscriptScroll();bottom(scroll);
  scroll.observe(980,1580,600);assert.equal(scroll.following,true);
  scroll.remember(980,980);scroll.observe(960,1580,620);assert.equal(scroll.following,true);
  scroll.stopFollowing();scroll.observe(959.5,1580,620);assert.equal(scroll.following,false);
  scroll.observe(950,1570,620);assert.equal(scroll.following,false);
});

test('an explicit send resumes follow without treating the old viewport as an upward gesture',()=>{
  const scroll=new TranscriptScroll();bottom(scroll);scroll.observe(400,1600,600);assert.equal(scroll.following,false);
  scroll.reset();scroll.observe(400,1600,600);assert.equal(scroll.following,true);
  scroll.remember(1200,1200);scroll.observe(1200,1800,600);assert.equal(scroll.following,true);
  scroll.stopFollowing();scroll.observe(1188,1800,600);assert.equal(scroll.following,false);
});

test('older windows never follow a live tail; explicit Latest/bot reset restores following',()=>{
  const scroll=new TranscriptScroll();bottom(scroll);scroll.observe(1000,1600,600,true);assert.equal(scroll.following,false);
  scroll.reset();scroll.remember(1000);scroll.observe(1000,1600,600);assert.equal(scroll.following,true);
});
