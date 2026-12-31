import { test } from 'node:test';
import assert from 'node:assert/strict';
import { telegramAnswer, formattedChunks } from '../dist/main/integrations/telegram/format.js';

const text=parts=>parts.filter(part=>part.kind==='text').map(part=>part.text).join('\n');
const spans=(parts,type)=>parts.filter(part=>part.kind==='text').flatMap(part=>part.entities.filter(entity=>entity.type===type).map(entity=>part.text.slice(entity.offset,entity.offset+entity.length)));

test('Markdown renders to native entities with literal punctuation and UTF-16 emoji offsets',()=>{
  const parts=telegramAnswer('😀 **bold _italic_** and ~~old~~, `x_*[]<>` [site](https://example.com/a?q=1&b=2).');
  assert.equal(text(parts),'😀 bold italic and old, x_*[]<> site.');
  assert.deepEqual(spans(parts,'bold'),['bold italic']);assert.deepEqual(spans(parts,'italic'),['italic']);assert.deepEqual(spans(parts,'strikethrough'),['old']);assert.deepEqual(spans(parts,'code'),['x_*[]<>']);
  const entities=parts[0].entities;assert.equal(entities.find(entity=>entity.type==='bold').offset,3);assert.equal(entities.find(entity=>entity.type==='text_link').url,'https://example.com/a?q=1&b=2');
  assert.equal(telegramAnswer('\\*literal\\* &amp; &lt;x&gt; &#x1f600;')[0].text,'*literal* & <x> 😀');
});

test('headings, lists, task lists, quotes and tables retain readable structure without unsupported tags',()=>{
  const parts=telegramAnswer('# Heading\n\n- First\n- [x] Done\n\n1. One\n2. Two\n\n> A **quoted** line\n\n| Name | Value |\n|---|---|\n| A | 42 |');
  assert.deepEqual(spans(parts,'bold'),['Heading','quoted']);assert.match(text(parts),/• First\n• \[x\] Done/);assert.match(text(parts),/1\. One\n2\. Two/);
  assert.deepEqual(spans(parts,'blockquote'),['A quoted line\n\n']);assert.match(spans(parts,'pre')[0],/Name\s+\| Value/);assert.match(spans(parts,'pre')[0],/A\s+\| 42/);
  assert.ok(!text(parts).includes('|---|'));
  assert.deepEqual(telegramAnswer('# **Bold heading**')[0].entities,[{type:'bold',offset:0,length:12}]);
});

test('TeX is monospace, is not interpreted as emphasis, and never becomes an image or model call',()=>{
  const parts=telegramAnswer(String.raw`Shape $C \times T \times I \times S$, $\mathrm{ACA}_I$ and \(x_1^2\).

$$
f(x) = \frac{a_b}{c}
$$

\[
y^2
\]`);
  assert.deepEqual(spans(parts,'code'),[String.raw`C \times T \times I \times S`,String.raw`\mathrm{ACA}_I`,String.raw`x_1^2`]);
  assert.deepEqual(spans(parts,'pre'),[String.raw`f(x) = \frac{a_b}{c}`,'y^2']);assert.equal(spans(parts,'italic').length,0);assert.ok(parts.every(part=>part.kind==='text'));
});

test('fenced code stays literal and unclosed/malformed Markdown remains readable',()=>{
  const parts=telegramAnswer('```python\nprint("<script> **not bold** ![](local.png)")\n```\n\n**Unclosed and `unfinished');
  assert.deepEqual(spans(parts,'pre'),['print("<script> **not bold** ![](local.png)")']);assert.equal(parts[0].entities.find(entity=>entity.type==='pre').language,'python');
  assert.ok(text(parts).endsWith('**Unclosed and `unfinished'));assert.ok(parts.every(part=>part.kind==='text'));
});

test('raw HTML cannot execute, local/unsafe/credential links cannot become clickable, and images never fetch URLs',()=>{
  const parts=telegramAnswer('<script>alert(1)</script>\n\n[bad](javascript:alert%281%29) [file](file:///C:/secret) [app](pikins://notebook/id) [credential](https://user:secret@example.com) [good](https://example.com)\n\n![remote](https://example.com/figure.png)');
  assert.match(text(parts),/<script>alert\(1\)<\/script>/);assert.equal(parts.filter(part=>part.kind==='figure').length,0);
  const urls=parts.flatMap(part=>part.entities.filter(entity=>entity.type==='text_link').map(entity=>entity.url));assert.deepEqual(urls,['https://example.com/','https://example.com/figure.png']);
  const bound=telegramAnswer('![unknown](https://example.com/figure.png)',[]);assert.equal(bound[0].text,'[Figure unavailable: unknown]');assert.equal(bound[0].entities.length,0);
});

test('only embedded, recorded figures become ordered photo parts; duplicates and nonembedded evidence do not upload',()=>{
  const figures=[{path:'Library/paper/assets/main.jpg',url:'file:///recorded/main.jpg'},{path:'Library/paper/assets/detail.png',markdown:'![Detail](assets/detail.png)'},{path:'Library/paper/assets/extra.png'}];
  const parts=telegramAnswer('**Main diagram:**\n\n![](Library/paper/assets/main.jpg)\n\nWhat it shows.\n\n![Detail](assets/detail.png)\n\nAgain ![Same](file:///recorded/main.jpg).\n\n![Not returned](../secret.png)',figures);
  assert.deepEqual(parts.map(part=>part.kind),['text','figure','text','figure','text']);
  assert.deepEqual(parts.filter(part=>part.kind==='figure'),[{kind:'figure',path:figures[0].path,caption:'Figure 1 · main.jpg'},{kind:'figure',path:figures[1].path,caption:'Figure 2 · Detail'}]);
  assert.ok(text(parts).includes('Again [Figure 1].'));assert.ok(text(parts).includes('[Figure unavailable: Not returned]'));assert.ok(!text(parts).includes('![]('));
});

test('reference-style and encoded figure aliases bind to the exact recorded resource',()=>{
  const parts=telegramAnswer('![Graph][image]\n\n[image]: Library/my%20paper/assets/f.png',[{path:'Library/my paper/assets/f.png'}]);
  assert.equal(parts[0].kind,'figure');assert.equal(parts[0].path,'Library/my paper/assets/f.png');
  const caption=telegramAnswer('!['+'😀'.repeat(900)+'](f.png)',[{path:'f.png'}])[0].caption;
  assert.ok(caption.length<=1000);assert.ok(!/[\uD800-\uDBFF]$/.test(caption));
});

test('long styled messages split safely, keep every character and rebase all native entities',()=>{
  const original='😀'.repeat(2800)+' '+ 'z'.repeat(6000),parts=telegramAnswer('**'+original+'**');
  assert.equal(parts.map(part=>part.text).join(''),original);assert.ok(parts.length>1);
  for(const part of parts){
    assert.ok(part.text.length<=3800);assert.ok(!/[\uD800-\uDBFF]$/.test(part.text));assert.deepEqual(part.entities,[{type:'bold',offset:0,length:part.text.length}]);
  }
  const raw='a'.repeat(3799)+'😀'+'b'.repeat(5000),chunks=formattedChunks(raw,[{type:'code',offset:3700,length:2000}]);
  assert.equal(chunks.map(part=>part.text).join(''),raw);for(const part of chunks)for(const entity of part.entities)assert.ok(entity.offset>=0&&entity.length>0&&entity.offset+entity.length<=part.text.length);
  assert.throws(()=>formattedChunks('x',[],1),/Invalid/);assert.throws(()=>formattedChunks('x',[],5000),/Invalid/);
});

test('Telegram-forbidden entity nesting is omitted while emphasis and text stay intact',()=>{
  const parts=telegramAnswer('> **Bold** `code` [link](https://example.com)\n>\n> ```js\n> 1 < 2\n> ```');
  for(const part of parts)for(const entity of part.entities)if(['code','pre'].includes(entity.type)){
    assert.equal(part.entities.some(other=>other!==entity&&other.offset<entity.offset+entity.length&&other.offset+other.length>entity.offset),false);
  }
  assert.deepEqual(spans(parts,'code'),['code']);assert.deepEqual(spans(parts,'pre'),['1 < 2']);assert.match(text(parts),/Bold code link/);
});
