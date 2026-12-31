const { app, BrowserWindow } = require('electron');
const assert = require('node:assert/strict');
const { mkdirSync, writeFileSync } = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const root = path.resolve(__dirname, '..');
const artifacts = path.join(root, 'artifacts');
mkdirSync(artifacts, { recursive: true });
app.setPath('userData', path.join(artifacts, 'browser-profile'));
app.commandLine.appendSwitch('force-device-scale-factor', '1');
app.commandLine.appendSwitch('disable-backgrounding-occluded-windows');
app.commandLine.appendSwitch('disable-renderer-backgrounding');
app.commandLine.appendSwitch('disable-features', 'CalculateNativeWinOcclusion');
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const bounded = (promise, label) => Promise.race([promise, new Promise((_, reject) => setTimeout(() => reject(new Error(`Timed out: ${label}`)), 8000))]);
let server;
console.log('Browser test entry; waiting for Electron.');
setTimeout(() => { console.error('Internal 55-second test limit reached.'); app.exit(1); }, 55_000).unref();

app.whenReady().then(async () => {
  const { createSiteServer } = await import(pathToFileURL(path.join(root, 'serve.mjs')).href);
  server = createSiteServer();
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const url = `http://127.0.0.1:${server.address().port}/`;
  const win = new BrowserWindow({ width: 1440, height: 1000, show: true, webPreferences: { contextIsolation: true, sandbox: true, nodeIntegration: false, backgroundThrottling: false } });
  win.setContentSize(1440, 1000);
  await bounded(win.loadURL('about:blank'), 'initial Chromium target');
  win.webContents.debugger.attach('1.3');
  const command = (name, value) => bounded(win.webContents.debugger.sendCommand(name, value), name);
  const js = async code => {
    const result = await command('Runtime.evaluate', { expression: code, returnByValue: true, awaitPromise: true, userGesture: true });
    if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description || result.exceptionDetails.text);
    return result.result.value;
  };
  const rendererErrors = [], failedRequests = [];
  win.webContents.debugger.on('message', (_event, method, params) => {
    if (method === 'Runtime.exceptionThrown') rendererErrors.push(params.exceptionDetails.exception?.description || params.exceptionDetails.text);
    if (method === 'Network.responseReceived' && params.response.status >= 400) failedRequests.push(`${params.response.status} ${params.response.url}`);
  });
  await command('Page.enable'); await command('Runtime.enable'); await command('Network.enable');
  await command('Page.addScriptToEvaluateOnNewDocument', {source: `
    window.__headlineStarts=[];
    document.addEventListener('animationstart',event=>{
      if(!event.animationName.startsWith('headline-'))return;
      const style=getComputedStyle(event.target);
      const animation=event.target.getAnimations().find(item=>item.animationName===event.animationName);
      const keyframes=animation?.effect.getKeyframes().map(frame=>({filter:frame.filter,y:new DOMMatrix(frame.transform).m42}))||[];
      window.__headlineStarts.push({name:event.animationName,text:event.target.textContent.trim(),delay:parseFloat(style.animationDelay),duration:parseFloat(style.animationDuration),iterations:style.animationIterationCount,keyframes});
    });
  `});
  async function wait(code, label) {
    for (let i = 0; i < 100; i++) {
      try { if (await js(code)) return; } catch {  }
      await sleep(40);
    }
    throw new Error(`Timed out: ${label}`);
  }
  async function reload() { await bounded(win.loadURL(url), 'reload'); }
  async function media(theme, reduced = false) {
    await command('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: theme }, { name: 'prefers-reduced-motion', value: reduced ? 'reduce' : 'no-preference' }] });
  }
  async function checkHeadline() {
    await wait("document.getElementById('hero-title').dataset.headlineState==='settled'", 'headline finishes once');
    const result=await js(`(()=>{
      const title=document.getElementById('hero-title');
      const primary=getComputedStyle(title.querySelector('.headline-line--primary'));
      const secondary=getComputedStyle(title.querySelector('.headline-line--secondary'));
      return{starts:window.__headlineStarts,animations:title.getAnimations({subtree:true}).length,readable:[...title.querySelectorAll('.headline-word')].every(e=>getComputedStyle(e).opacity==='1'&&getComputedStyle(e).transform==='none'&&getComputedStyle(e).filter==='none'),imagesUnfiltered:[...document.querySelectorAll('.screenshot-frame,.screenshot-link img')].every(e=>getComputedStyle(e).filter==='none'),underline:!!title.querySelector('.headline-team > .headline-underline'),underlinedWord:title.querySelector('.headline-team > .headline-word')?.textContent,pixels:title.querySelectorAll('.headline-pixel').length,accentsVisible:[...title.querySelectorAll('.headline-pixel')].every(e=>getComputedStyle(e).opacity==='1'),primarySize:parseFloat(primary.fontSize),secondarySize:parseFloat(secondary.fontSize),primaryWeight:Number(primary.fontWeight),secondaryWeight:Number(secondary.fontWeight)};
    })()`);
    assert.equal(result.starts.length,10,'Five words, one underline and four pixels enter exactly once');
    const words=result.starts.filter(e=>e.name==='headline-word-in');
    assert.deepEqual(words.map(e=>e.text),['Reliable','teammates','for','knowledge','workers.']);
    assert.deepEqual(words.map(e=>Math.round(e.delay*1000)),[0,80,180,240,300],'Short word stagger');
    assert.equal(Math.max(...words.map(e=>Math.round((e.delay+e.duration)*1000))),780,'Words finish within 800ms');
    assert.equal(Math.max(...result.starts.map(e=>Math.round((e.delay+e.duration)*1000))),1040,'Restored underline and pixels complete the entrance in 1.04 seconds');
    assert.equal(result.starts.every(e=>e.keyframes.every(frame=>!frame.filter||frame.filter==='none')),true,'No blur in the restored entrance');
    assert.equal(result.starts.every(e=>e.iterations==='1'),true,'No looping headline effects');
    assert.equal(result.animations,0,'Headline is completely still after its entrance');
    assert.equal(result.readable,true,'No word stays blurred, transparent or displaced');
    assert.equal(result.imagesUnfiltered,true,'App screenshots remain unfiltered');
    assert.equal(result.underline,true,'The underline has been restored');
    assert.equal(result.underlinedWord,'teammates','Underline only the requested word');
    assert.equal(result.pixels,4,'Restore all four avatar-colored accents');
    assert.equal(result.accentsVisible,true,'Accents stay visible after the entrance');
    assert.equal(result.primarySize,36,'Reference-sized desktop heading');
    assert.equal(result.secondarySize,36,'Both headline lines share the reference type scale');
    assert.equal(result.primaryWeight,400,'Academic headings use regular Lato');
    assert.equal(result.secondaryWeight,400);
    return result;
  }
  async function screenshot(name, full = false) {
    await command('Input.dispatchMouseEvent', {type:'mouseMoved',x:4,y:4});
    await js(`(async()=>{
      await document.fonts.ready;
      await Promise.all([...document.querySelectorAll('img[data-light]')].filter(i=>{const b=i.getBoundingClientRect();return b.top<innerHeight&&b.bottom>0&&i.checkVisibility()}).map(i=>i.decode()));
      await new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)));
      await Promise.all(document.getAnimations().filter(a=>a.effect?.getComputedTiming().iterations!==Infinity).map(a=>a.finished.catch(()=>{})));
    })()`);
    const options = { format: 'png', fromSurface: true, captureBeyondViewport: full };
    if (full) options.clip = await js('({x:0,y:0,width:innerWidth,height:document.documentElement.scrollHeight,scale:1})');
    const { data } = await command('Page.captureScreenshot', options);
    writeFileSync(path.join(artifacts, `${name}.png`), Buffer.from(data, 'base64'));
  }
  async function go(id) {
    await js(`(() => {
      const target=document.getElementById('${id}'), chapter=target.closest('.chapter');
      if(chapter?.hidden)document.querySelector('.feature-index a[href="#'+chapter.id+'"]').click();
      document.activeElement.blur();
      const offset=chapter&&innerWidth<=720?88:98;
      window.scrollTo({top:target.getBoundingClientRect().top+scrollY-offset,behavior:'instant'});
    })()`);
    await wait(`(()=>{const s=document.getElementById('${id}');return [...s.querySelectorAll('.gallery-panel:not([hidden]) img')].filter(i=>i.checkVisibility()&&i.getBoundingClientRect().top<innerHeight&&i.getBoundingClientRect().bottom>0).every(i=>i.complete&&i.naturalWidth>0)})()`, `${id} visible images`);
    await sleep(250);
    if(['docfoo','study','marimo','work','connections','browser','control','telegram'].includes(id)) {
      assert.equal(await js(`document.getElementById('${id}').getBoundingClientRect().top>=document.querySelector('.site-header').getBoundingClientRect().bottom+8`), true, 'Selected feature heading is not obscured by the header');
    }
  }
  async function checkDecisionImage(panelId, scene) {
    const image = await js(`(async()=>{
      const panel=document.getElementById('${panelId}'),img=panel.querySelector('img');
      if(panel.hidden||!img.checkVisibility())throw Error('Decision screenshot panel is hidden');
      await img.decode();
      return{theme:document.documentElement.dataset.theme,source:img.currentSrc,width:img.naturalWidth,height:img.naturalHeight,declaredWidth:img.width,declaredHeight:img.height,alt:img.alt};
    })()`);
    assert.ok(image.source.endsWith(`/${scene}-${image.theme}.webp`), 'Correct native screenshot and theme selected');
    const height=scene==='handoff'?1500:1275, width=scene==='handoff'?2160:1920;
    assert.deepEqual([image.width,image.height],[width,height], 'Use the corrected native capture, not the unrelated old scene');
    assert.ok(image.alt.includes(scene==='questions'?'active clarification panel':scene==='handoff'?'Waterloo research':'paused routine'));
    assert.equal(await js(`document.querySelector('#${panelId} img').getAttribute('width')`), String(width));
    assert.equal(await js(`document.querySelector('#${panelId} img').getAttribute('height')`), String(height));
  }
  console.log('Checking native themes and hero.');
  await media('dark'); await reload();
  await js('localStorage.clear()'); await reload();
  await wait("document.documentElement.dataset.theme==='dark' && document.querySelector('[role=tab][aria-selected=true]')", 'initial system theme');
  await wait("document.querySelector('#hero-capture img').complete && document.querySelector('#hero-capture img').naturalWidth===2160", 'hero image');
  await sleep(650);
  assert.equal(await js('getComputedStyle(document.body).backgroundColor'), 'rgb(0, 0, 0)');
  assert.equal(await js("getComputedStyle(document.querySelector('.hero-summary a')).color"),'rgb(221, 226, 217)','Dark-mode links are off-white, not blue');
  assert.equal(await js("getComputedStyle(document.querySelector('.hero-summary a')).textDecorationLine"),'underline','Inline links remain identifiable without colored text');
  assert.equal(await js("getComputedStyle(document.querySelector('.theme-control [aria-pressed=true]')).color"),'rgb(166, 200, 182)','Use the logo sage only for restrained active accents');
  assert.match(await js("document.querySelector('#hero-capture img').currentSrc"), /team-dark\.webp$/);
  assert.equal(await js("document.getElementById('hero-title').textContent.replace(/\\s+/g,' ').trim()"), 'Reliable teammates for knowledge workers.');
  await checkHeadline();
  await command('Accessibility.enable');
  const accessibility=await command('Accessibility.getFullAXTree');
  const primaryHeadings=accessibility.nodes.filter(node=>node.role?.value==='heading'&&node.properties?.some(property=>property.name==='level'&&property.value.value===1));
  assert.equal(primaryHeadings.length,1,'One accessible primary heading');
  assert.equal(primaryHeadings[0].name.value.replace(/\s+/g,' ').trim(),'Reliable teammates for knowledge workers.','Decorative underline preserves the full spoken headline');
  assert.equal(await js("document.querySelector('#faq, a[href=\"#faq\"]')"), null);
  assert.equal(await js("[...document.querySelectorAll('.site-footer a')].some(a=>a.textContent==='Credits')"), false);
  assert.equal(await js("document.querySelector('.site-footer p').textContent"), 'PiKinsReliable teammates for knowledge workers.');
  assert.equal(await js("['hero-linux-download','linux-coming-soon'].every(id=>{const b=document.getElementById(id);return b.matches(':disabled')&&!b.hasAttribute('href')&&getComputedStyle(b).cursor==='not-allowed'})"), true, 'Linux is visibly unavailable, with no working download');
  assert.equal(await js("getComputedStyle(document.getElementById('hero-linux-download')).color===getComputedStyle(document.querySelector('.hero-meta')).color"), true, 'Dark Linux placeholder uses muted text');
  console.log('Checking native layered avatars, whole-pixel gestures, blinks, accessories and no pause button.');
  await wait("document.querySelectorAll('.hero-bots .mascot-character').length===4", 'four native animal avatars');
  assert.deepEqual(await js("[...document.querySelectorAll('.hero-bots [data-bot-avatar]')].map(e=>e.dataset.botAvatar)"), ['chief','ada','lin','mira'], 'Original teammate order');
  assert.equal(await js("!!document.querySelector('[data-bot-avatar=chief] .mascot-accessory-hat')&&!!document.querySelector('[data-bot-avatar=ada] .mascot-accessory-outfit')&&!!document.querySelector('[data-bot-avatar=ada] .mascot-accessory-glasses')&&!!document.querySelector('[data-bot-avatar=mira] .mascot-accessory-hat')"), true, 'Keep the native accessories');
  assert.equal(await js("document.getElementById('motion-toggle')"), null, 'Pause button has been removed');
  await wait("document.documentElement.dataset.motion==='running'&&[...document.querySelectorAll('.hero-bots [data-bot-avatar]')].every(e=>e.hasAttribute('data-avatar-visible'))", 'visible bots animate');
  await js(`(()=>{
    for(const figure of document.querySelectorAll('.hero-bots .mascot-character')){
      const style=getComputedStyle(figure),animation=figure.getAnimations()[0];
      if(!/^pixel-(bob|hop|peek)$/.test(style.animationName)||!style.animationTimingFunction.startsWith('steps(1'))throw Error('Use the native stepped gesture');
      const timing=animation.effect.getTiming(),saved=animation.currentTime,poses=new Set();
      animation.pause();
      for(const phase of [0,.24,.4,.68,.72,.78,.86,.9]){
        animation.currentTime=timing.delay+Number(timing.duration)*(Math.ceil(Math.abs(timing.delay)/Number(timing.duration))+1+phase);
        const transform=getComputedStyle(figure).transform,matrix=new DOMMatrix(transform);
        if(Math.abs(matrix.m41)>1.01||Math.abs(matrix.m42)>2.01||Math.abs(matrix.m11-1)>.001||Math.abs(matrix.m22-1)>.001||Math.abs(matrix.m12)>.001||Math.abs(matrix.m21)>.001)throw Error('Native gestures must stay within 1–2 pixels, without rotation');
        poses.add(transform);
      }
      animation.currentTime=saved;animation.play();
      if(poses.size<2)throw Error('Native gesture must actually change the pose: '+JSON.stringify({name:style.animationName,timing,poses:[...poses]}));
    }
    const eye=document.querySelector('.hero-bots .mascot-eye'),blink=eye.getAnimations()[0];
    const timing=blink.effect.getTiming(),saved=blink.currentTime;
    blink.pause();blink.currentTime=timing.delay+Number(timing.duration)*(Math.ceil(Math.abs(timing.delay)/Number(timing.duration))+1+.485);
    if(Math.abs(new DOMMatrix(getComputedStyle(eye).transform).m22-.25)>.001)throw Error('Preserve native eye blinking: '+JSON.stringify({timing,transform:getComputedStyle(eye).transform}));
    blink.currentTime=saved;blink.play();
  })()`);
  const botPoint=await js("(()=>{const r=document.querySelector('.hero-bot').getBoundingClientRect();return{x:r.x+r.width/2,y:r.y+r.height/2}})()");
  await command('Input.dispatchMouseEvent', {type:'mouseMoved',...botPoint}); await sleep(200);
  assert.equal(await js("getComputedStyle(document.querySelector('.bot-name')).opacity"), '1', 'Hover identifies the little teammate');
  assert.equal(await js("getComputedStyle(document.querySelector('.hero-bot .bot-art')).transform"), 'none', 'Hover must not rotate or lift the avatar');
  await screenshot('desktop-dark');
  await js("document.querySelector('[data-theme-choice=light]').click()"); await reload();
  await wait("document.documentElement.dataset.theme==='light'", 'saved preference');
  await wait("document.querySelector('#hero-capture img').currentSrc.endsWith('team-light.webp') && document.querySelector('#hero-capture img').complete", 'light hero');
  await sleep(650);
  await checkHeadline();
  assert.equal(await js('getComputedStyle(document.body).backgroundColor'), 'rgb(218, 223, 219)', 'Light page matches the app screenshot canvas');
  assert.deepEqual(await js(`(()=>{
    const body=getComputedStyle(document.body),title=getComputedStyle(document.getElementById('hero-title'));
    const link=getComputedStyle(document.querySelector('.hero-summary a'));
    const wrap=document.querySelector('.hero').getBoundingClientRect(),mark=document.querySelector('.hero-mark').getBoundingClientRect();
    const summary=document.querySelector('.hero-summary').getBoundingClientRect();
    return{family:body.fontFamily,size:body.fontSize,lineHeight:body.lineHeight,ink:body.color,link:link.color,headingWeight:title.fontWeight,width:wrap.width,markSize:mark.width,markOnRight:mark.left>=summary.right+59,localFaces:[...document.fonts].filter(f=>f.status==='loaded').map(f=>f.family)};
  })()`),{family:'Lato, Arial, sans-serif',size:'16px',lineHeight:'20.8px',ink:'rgb(0, 0, 0)',link:'rgb(48, 56, 51)',headingWeight:'400',width:1000,markSize:300,markOnRight:true,localFaces:['Lato','Lato']},'Reference typography, narrow page, neutral links and circular intro mark');
  assert.equal(await js("document.querySelector('meta[name=theme-color]').content"),'#dadfdb','Browser chrome follows the sage-gray page');
  await media('light'); await media('dark');
  assert.equal(await js('document.documentElement.dataset.theme'), 'light', 'Manual preference wins over OS change');
  await js("document.querySelector('[data-theme-choice=dark]').click();document.querySelector('[data-theme-choice=light]').click()");
  assert.equal(await js("document.getElementById('hero-title').dataset.headlineState==='settled'&&window.__headlineStarts.length===10&&document.getElementById('hero-title').getAnimations({subtree:true}).length===0"),true,'Theme changes do not replay the headline');
  assert.equal(await js("getComputedStyle(document.getElementById('hero-linux-download')).color===getComputedStyle(document.querySelector('.hero-meta')).color"), true, 'Light Linux placeholder uses muted text');
  await js("(()=>{const before=location.href;const b=document.getElementById('hero-linux-download');let clicked=false;const listener=()=>clicked=true;b.addEventListener('click',listener);b.click();b.removeEventListener('click',listener);if(clicked||location.href!==before)throw Error('Coming-soon controls must not activate')})()");
  await screenshot('desktop-light');
  await go('features');
  assert.equal(await js("document.querySelector('.feature-index > h2').textContent"), 'Explore features');
  await screenshot('features-light');
  await js("document.querySelector('[data-theme-choice=dark]').click()");
  await screenshot('features-dark');
  await js("document.querySelector('[data-theme-choice=light]').click()");

  console.log('Checking populated Q&A, question order and native disclosures.');
  await go('questions');
  assert.equal(await js("document.getElementById('questions').nextElementSibling.id"), 'workflow', 'Questions immediately precede Getting started / Download PiKins');
  assert.equal(await js("document.querySelector('#questions h2').textContent"), 'Q&A');
  assert.equal(await js("document.getElementById('questions').getAttribute('aria-labelledby')"), 'questions-heading');
  assert.equal(await js("document.querySelector('.foundation')"), null, 'The old four-column feature strip is removed');
  assert.equal(await js("document.querySelectorAll('#questions details').length"), 5, 'Five common questions');
  assert.equal(await js("document.querySelectorAll('#questions details[open]').length"), 0, 'Questions start collapsed');
  assert.deepEqual(await js("[...document.querySelectorAll('#questions summary')].map(summary=>summary.textContent)"), [
    'How is PiKins different from GrokBot or OpenAI Dots?',
    'Does PiKins support remote connections and mobile support?',
    'Is PiKins fully free & open source? Can we use local models with it?',
    'Does PiKins support VPS hosting or persistent cloud computers?',
    'Why does Windows SmartScreen warn me when I install the app?',
  ], 'Remote/mobile precedes free/local models, with SmartScreen last');
  assert.equal(await js("[...document.querySelectorAll('#questions details')].every(item=>{const text=item.querySelector('p')?.textContent.trim();return text?.length>150&&!/placeholder|to be added/i.test(text)})"), true, 'All five questions have substantive answers');
  await js(`(()=>{
    for(const selector of ['#questions details:nth-child(3) > p','.steps li:nth-child(2) > p']){
      const copy=document.querySelector(selector).textContent;
      for(const fact of ['Cosmic PiKins','free, built-in endpoint','selected by default'])if(!copy.includes(fact))throw Error('Missing built-in default copy: '+fact);
      if(/\\b(?:rate|usage)[ -]limits\\b/i.test(copy))throw Error('Do not reintroduce limit disclaimers');
    }
  })()`);
  await js("document.querySelector('#questions summary').focus()");
  assert.equal(await js("document.activeElement===document.querySelector('#questions summary')"), true, 'Question summary receives keyboard focus');
  await command('Input.dispatchKeyEvent', {type:'keyDown',key:'Enter',code:'Enter',windowsVirtualKeyCode:13,text:'\r'});
  await command('Input.dispatchKeyEvent', {type:'keyUp',key:'Enter',code:'Enter',windowsVirtualKeyCode:13});
  await wait("document.querySelector('#questions details').open", 'Enter opens a question');
  assert.equal(await js("getComputedStyle(document.querySelector('#questions summary'),'::after').content"), '"−"', 'Open question has a minus sign');
  assert.equal(await js("document.querySelector('#questions details > p').checkVisibility()"), true, 'Open answer is visible');
  await screenshot('questions-light');
  await js("document.querySelector('[data-theme-choice=dark]').click()");
  await screenshot('questions-dark');
  await js("document.querySelector('[data-theme-choice=light]').click();document.querySelector('#questions summary').focus()");
  await command('Input.dispatchKeyEvent', {type:'keyDown',key:' ',code:'Space',windowsVirtualKeyCode:32,text:' '});
  await command('Input.dispatchKeyEvent', {type:'keyUp',key:' ',code:'Space',windowsVirtualKeyCode:32});
  await wait("!document.querySelector('#questions details').open", 'Space closes a question');
  assert.equal(await js("getComputedStyle(document.querySelector('#questions summary'),'::after').content"), '"+"', 'Closed question has a plus sign');
  await js("[...document.querySelectorAll('#questions summary')].forEach(s=>s.click())");
  assert.equal(await js("document.querySelectorAll('#questions details[open]').length"), 5, 'Questions can be opened independently');
  await js("[...document.querySelectorAll('#questions summary')].forEach(s=>s.click())");

  assert.deepEqual(await js("[...document.querySelectorAll('section.chapter')].map(section=>section.id)"), ['work','docfoo','browser','connections','marimo','control','study','telegram'], 'Teammates-first feature order');
  assert.equal(await js("[...document.querySelectorAll('.feature-index nav a')].every(tab=>document.querySelector(tab.hash+' .chapter-number').textContent.replace(/^\\d{2} \\/ /,'')===tab.textContent.replace(/^\\d{2}/,'').trim())"), true, 'Every numbered chapter label matches its feature tab');
  console.log('Checking the intro link opens and jumps to DocFoo integration.');
  await js("document.getElementById('feature-tab-work').click()");
  for (const activation of ['pointer', 'keyboard']) {
    await js("(()=>{const link=document.querySelector('.hero-summary [data-feature-link]');link.focus();link.scrollIntoView({block:'center',behavior:'instant'})})()");
    if (activation === 'pointer') {
      const introPoint=await js("(()=>{const r=document.querySelector('.hero-summary [data-feature-link]').getClientRects()[0];return{x:r.x+r.width/2,y:r.y+r.height/2}})()");
      await command('Input.dispatchMouseEvent', {type:'mousePressed',...introPoint,button:'left',clickCount:1});
      await command('Input.dispatchMouseEvent', {type:'mouseReleased',...introPoint,button:'left',clickCount:1});
    } else {
      await command('Input.dispatchKeyEvent', {type:'keyDown',key:'Enter',code:'Enter',windowsVirtualKeyCode:13,text:'\r'});
      await command('Input.dispatchKeyEvent', {type:'keyUp',key:'Enter',code:'Enter',windowsVirtualKeyCode:13});
    }
    const introJump=await js("(()=>{const panel=document.getElementById('docfoo'),content=document.querySelector('.feature-content');return{visible:!panel.hidden,hash:location.hash,focus:document.activeElement.id,selected:document.querySelector('.feature-index [aria-selected=true]').getAttribute('aria-controls'),top:content.getBoundingClientRect().top,offset:parseFloat(getComputedStyle(content).scrollMarginTop)+parseFloat(getComputedStyle(document.documentElement).scrollPaddingTop)}})()");
    assert.deepEqual({visible:introJump.visible,hash:introJump.hash,focus:introJump.focus,selected:introJump.selected}, {visible:true,hash:'#docfoo',focus:'docfoo',selected:'docfoo'}, `Intro ${activation} opens and focuses DocFoo`);
    assert.ok(Math.abs(introJump.top-introJump.offset)<2, `Intro ${activation} respects the page scroll offset even when DocFoo is already selected: ${JSON.stringify(introJump)}`);
  }
  console.log('Checking feature selection, horizontal keyboard navigation, history and deep links.');
  await go('docfoo');
  await wait("[...document.querySelectorAll('.hero-bots [data-bot-avatar]')].every(e=>!e.hasAttribute('data-avatar-visible'))", 'offscreen bots suspend');
  assert.equal(await js("[...document.querySelectorAll('.hero-bots .bot-art')].every(e=>e.getAnimations({subtree:true}).every(a=>a.playState==='paused'))"), true, 'No continuous offscreen animation');
  assert.equal(await js("document.querySelector('[data-bot-avatar=docfoo] svg').getAttribute('viewBox')"), '0 0 34 34', 'Use the dedicated native DocFoo owl');
  assert.equal(await js("document.querySelector('[data-bot-avatar=docfoo] .mascot-screen-logo').getAttribute('transform')"), 'translate(16 15) scale(0.65) translate(-16 -15)', 'Preserve the Genie logo transform');
  assert.equal(await js("document.querySelectorAll('[data-bot-avatar=docfoo] .mascot-eye').length"), 0, 'DocFoo has its native screen face, not animal eyes');
  await wait("document.querySelector('[data-bot-avatar=docfoo]').hasAttribute('data-avatar-visible')", 'DocFoo activates in the Cross-document answer panel');
  await js("document.getElementById('research-tab-library').click()");
  assert.equal(await js("document.querySelector('.docfoo-bot').checkVisibility()"), false, 'DocFoo belongs only to the Cross-document answer panel');
  await js("document.getElementById('research-tab-sources').click()");
  console.log('Checking DocFoo selection-specific descriptions.');
  const docfooDescriptions = [
    'DocFoo indexes papers, books and documents into a knowledge graph. All answers are grounded in source material. If the evidence doesn’t contain the information you’re looking for, you get a hard refusal instead of hallucinated gibberish. This approach increases the overall reliability of the system while reducing the cost of repeated agentic searches. It also keeps the bots’ context clean. You can open a cited passage in the reader and inspect recorded retrieval. Being able to see the exact sources and the reasons for evidence selection is crucial for sensitive medical applications.',
    'Organize your papers, books and documents into a collection and index them into a knowledge graph. Collections provide a one-stop place where you can view all the scanned copies of your documents.',
    'Replay the recorded graph retrieval behind an answer. Inspect the entities and evidence selected for your query to understand which sources contributed to the response.',
    'DocFoo identifies when the selected documents do not support an answer. If the requested information is missing from the evidence, it refuses to speculate rather than filling the gap with an unsupported claim.',
  ];
  assert.equal(await js("document.getElementById('docfoo-description').textContent"), docfooDescriptions[0], 'Returning to the first DocFoo tab restores the full description');
  const docfooViews = await js(`(() => {
    const tabs=[...document.querySelectorAll('#docfoo .gallery-tab')];
    const description=document.getElementById('docfoo-description');
    const views=tabs.map(tab=>{
      tab.click();
      if(document.getElementById(tab.getAttribute('aria-controls')).hidden)throw Error('DocFoo panel must follow its tab');
      return{id:tab.getAttribute('aria-controls'),label:tab.textContent,description:description.textContent};
    });
    const key=(index,key)=>tabs[index].dispatchEvent(new KeyboardEvent('keydown',{key,bubbles:true,cancelable:true}));
    const check=index=>{
      if(document.activeElement!==tabs[index]||tabs[index].getAttribute('aria-selected')!=='true'||description.textContent!==views[index].description)throw Error('Keyboard selection must update the DocFoo description');
    };
    key(3,'Home');check(0);
    key(0,'ArrowRight');check(1);
    key(1,'End');check(3);
    key(3,'ArrowRight');check(0);
    return views;
  })()`);
  assert.deepEqual(docfooViews.map(view=>[view.id,view.label]), [
    ['research-sources','Cross-document answer'], ['research-library','Collection'],
    ['research-retrieval','Retrieval replay'], ['research-boundary','Evidence limits'],
  ]);
  assert.deepEqual(docfooViews.map(view=>view.description), docfooDescriptions, 'Every DocFoo selection shows its own relevant description');
  assert.equal(await js("document.querySelector('.feature-index nav').getAttribute('aria-orientation')"), 'horizontal');
  assert.deepEqual(await js("[...document.querySelectorAll('.feature-content > .chapter')].filter(p=>!p.hidden).map(p=>p.id)"), ['docfoo']);
  await js(`(() => {
    const tabs=[...document.querySelectorAll('.feature-index [role=tab]')];
    for(let i=0;i<tabs.length;i++){
      tabs[i].click();
      const panels=[...document.querySelectorAll('.feature-content > .chapter')];
      if(panels.filter(p=>p.checkVisibility()).length!==1||panels[i].hidden)throw Error('One feature at a time');
      if(location.hash!==tabs[i].hash)throw Error('Feature URL');
      if(tabs.filter(t=>t.getAttribute('aria-selected')==='true').length!==1)throw Error('Selected feature');
      const bounds=tabs[i].getBoundingClientRect(), content=document.querySelector('.feature-content').getBoundingClientRect();
      if(bounds.bottom>content.top-40)throw Error('Feature tabs must sit above the content with a clear gap');
      if(i){
        const previous=tabs[i-1].getBoundingClientRect();
        if(bounds.top<previous.top-1||Math.abs(bounds.top-previous.top)<1&&bounds.left<previous.right)throw Error('Horizontal tabs must follow reading order without overlapping');
      }
      if(content.height>1400)throw Error('Inactive features must not take page space');
    }
    const key=(i,key)=>tabs[i].dispatchEvent(new KeyboardEvent('keydown',{key,bubbles:true,cancelable:true}));
    key(7,'Home');key(0,'ArrowRight');
    if(document.activeElement!==tabs[1]||document.getElementById('docfoo').hidden)throw Error('Horizontal ArrowRight');
    key(1,'End');key(7,'ArrowRight');
    if(document.activeElement!==tabs[0])throw Error('Feature keyboard wrapping');
    key(0,'ArrowLeft');
    if(document.activeElement!==tabs[7])throw Error('Horizontal ArrowLeft');
    tabs[1].click();tabs[2].click();history.back();
  })()`);
  await wait("!document.getElementById('docfoo').hidden && location.hash==='#docfoo'", 'feature Back');
  await js('history.forward()');
  await wait("!document.getElementById('browser').hidden && location.hash==='#browser'", 'feature Forward');
  await go('marimo');
  await js("document.getElementById('feature-tab-marimo').focus()");
  await command('Input.dispatchKeyEvent', {type:'keyDown',key:'ArrowLeft',code:'ArrowLeft',windowsVirtualKeyCode:37});
  await command('Input.dispatchKeyEvent', {type:'keyUp',key:'ArrowLeft',code:'ArrowLeft',windowsVirtualKeyCode:37});
  assert.equal(await js('document.activeElement.id'), 'feature-tab-connections', 'Native horizontal feature keyboard');
  const point=await js("(()=>{const r=document.getElementById('feature-tab-connections').getBoundingClientRect();return{x:r.x+r.width/2,y:r.y+r.height/2}})()");
  await command('Input.dispatchMouseEvent', {type:'mousePressed',...point,button:'left',clickCount:1});
  await command('Input.dispatchMouseEvent', {type:'mouseReleased',...point,button:'left',clickCount:1});
  assert.equal(await js("document.getElementById('connections').hidden"), false, 'Native click selects the feature below the tabs');
  await bounded(win.loadURL(url+'#work-models'), 'nested feature deep link');
  await wait("!document.getElementById('work').hidden && !document.getElementById('work-models').hidden", 'nested gallery deep link');
  await bounded(win.loadURL(url+'#work-models'), 'navigate to deep link again');
  await wait("document.querySelector('#work-tab-models').getAttribute('aria-selected')==='true' && !document.getElementById('work').hidden", 'incoming deep link remains usable');
  await js("document.querySelector('.feature-index a[href=\"#study\"]').click();document.querySelector('.feature-index a[href=\"#work\"]').click()");
  assert.equal(await js("document.querySelector('#work-tab-models').getAttribute('aria-selected')"), 'true', 'Gallery selection survives feature changes');
  assert.equal(await js("document.getElementById('work-description').textContent"), 'PiKins uses Pi agent as its backend. This means all models and providers supported by Pi are automatically supported.', 'The description follows deep links and survives feature changes');
  await bounded(win.loadURL(url+'#research-retrieval'), 'DocFoo retrieval deep link');
  await wait("!document.getElementById('docfoo').hidden && !document.getElementById('research-retrieval').hidden", 'DocFoo gallery deep link');
  assert.equal(await js("document.getElementById('docfoo-description').textContent"), docfooDescriptions[2], 'DocFoo description follows a direct gallery link');
  await js("document.getElementById('feature-tab-work').click();document.getElementById('feature-tab-docfoo').click()");
  assert.equal(await js("document.getElementById('docfoo-description').textContent"), docfooDescriptions[2], 'DocFoo description survives feature changes');
  await bounded(win.loadURL(url+'#browser-editing'), 'Browser editing deep link');
  await wait("!document.getElementById('browser').hidden&&!document.getElementById('browser-editing').hidden", 'Browser editing panel opens from a direct link');
  assert.equal(await js("document.querySelector('[data-comparison]').checkVisibility()"), true, 'Editing deep link reveals the original comparison');
  await bounded(win.loadURL(url+'#browser-persistent'), 'Persistent browser deep link');
  await wait("!document.getElementById('browser').hidden&&!document.getElementById('browser-persistent').hidden", 'Persistent browser panel opens from a direct link');
  assert.equal(await js("document.querySelector('#browser-persistent .screenshot-frame').checkVisibility()&&!document.querySelector('[data-comparison]').checkVisibility()"), true, 'Persistent browser deep link shows the Maps capture without the editing comparison');
  console.log('Checking real refresh starts at the hero, with and without a URL fragment.');
  for (const hash of ['#docfoo', '#work-models', '#download', '']) {
    await bounded(win.loadURL(url + hash), 'navigate before refresh');
    await js('window.scrollTo(0,1400);window.__beforeRefresh=true');
    await command('Page.reload', {ignoreCache:true});
    await wait("!window.__beforeRefresh&&document.readyState==='complete'&&performance.getEntriesByType('navigation')[0]?.type==='reload'&&document.querySelector('.feature-index [role=tab][aria-selected=true]')", 'real browser reload');
    await wait('scrollY===0', `refresh scroll reset from ${hash || 'no hash'}`);
    await sleep(100);
    assert.equal(await js('location.hash'), '', 'Refresh clears the old section fragment');
    assert.equal(await js('scrollY'), 0, `Refresh from ${hash || 'no hash'} starts at the hero instead of restoring the previous position (${await js('history.scrollRestoration')})`);
    await js("history.pushState(null,'','#study');history.pushState(null,'','#work');history.back()");
    await wait("location.hash==='#study'&&!document.getElementById('study').hidden", 'Back after refresh');
    assert.equal(await js('history.scrollRestoration'), 'auto', 'Actual Back/Forward navigation restores native scroll restoration');
    await js('history.forward()');
    await wait("location.hash==='#work'&&!document.getElementById('work').hidden", 'Forward after refresh');
  }
  console.log('Checking ordinary wheel scrolling and stationary feature selection.');
  await go('docfoo');
  const beforeScroll=await js("({y:scrollY,menu:document.querySelector('.feature-index').getBoundingClientRect().top,content:document.querySelector('.feature-content').getBoundingClientRect().top})");
  await command('Input.dispatchMouseEvent', {type:'mouseWheel',x:1000,y:500,deltaX:0,deltaY:140});
  await wait(`scrollY>${beforeScroll.y}+20`, 'ordinary page wheel scroll');
  await sleep(400);
  const afterScroll=await js("({y:scrollY,menu:document.querySelector('.feature-index').getBoundingClientRect().top,content:document.querySelector('.feature-content').getBoundingClientRect().top})");
  assert.ok(Math.abs((beforeScroll.menu-afterScroll.menu)-(beforeScroll.content-afterScroll.content))<1, 'Feature tabs and content move together, without a pinned/parallax effect');
  assert.ok(beforeScroll.menu-afterScroll.menu>20, 'The menu must not stay pinned');
  await js("document.getElementById('feature-tab-connections').click()");
  await sleep(100);
  const afterSelection=await js('scrollY');
  assert.ok(Math.abs(afterSelection-afterScroll.y)<1, `Feature selection must not reposition the viewport: ${afterScroll.y} → ${afterSelection}`);
  console.log('Checking all seven galleries and keyboard navigation.');
  assert.equal(await js("document.querySelectorAll('[data-gallery]').length"), 7);
  assert.equal(await js("new Set([...document.querySelectorAll('[data-screenshot]')].map(e=>e.dataset.screenshot)).size"), 26);
  await js(`(() => {
    for(const gallery of document.querySelectorAll('[data-gallery]')){
      document.querySelector('.feature-index a[href="#'+gallery.closest('.chapter').id+'"]').click();
      const tabs=[...gallery.querySelectorAll('[role=tab]')], panels=tabs.map(t=>document.getElementById(t.getAttribute('aria-controls')));
      tabs.at(-1).click();
      if(tabs.at(-1).getAttribute('aria-selected')!=='true'||panels.at(-1).hidden||panels.filter(p=>!p.hidden).length!==1)throw Error('Gallery selection');
      tabs.at(-1).dispatchEvent(new KeyboardEvent('keydown',{key:'Home',bubbles:true,cancelable:true}));
      if(document.activeElement!==tabs[0]||panels[0].hidden)throw Error('Home navigation');
      const vertical=tabs[0].parentElement.getAttribute('aria-orientation')==='vertical';
      tabs[0].dispatchEvent(new KeyboardEvent('keydown',{key:vertical?'ArrowDown':'ArrowRight',bubbles:true,cancelable:true}));
      if(document.activeElement!==tabs[1]||panels[1].hidden)throw Error('Arrow navigation');
      tabs[0].click();
    }
    return true;
  })()`);
  console.log('Checking Teammates tab order and selection-specific descriptions.');
  await go('work');
  const teammateViews = await js(`(() => {
    const tabs=[...document.querySelectorAll('#work .gallery-tab')];
    const description=document.getElementById('work-description');
    const views=tabs.map(tab=>{
      tab.click();
      if(document.getElementById(tab.getAttribute('aria-controls')).hidden)throw Error('Teammates panel must follow its tab');
      return{id:tab.getAttribute('aria-controls'),label:tab.textContent,description:description.textContent};
    });
    const key=(index,key)=>tabs[index].dispatchEvent(new KeyboardEvent('keydown',{key,bubbles:true,cancelable:true}));
    const check=index=>{
      if(document.activeElement!==tabs[index]||tabs[index].getAttribute('aria-selected')!=='true'||description.textContent!==views[index].description)throw Error('Keyboard selection must update the Teammates description');
    };
    key(5,'Home');check(0);
    key(0,'ArrowRight');check(1);
    key(1,'End');check(5);
    key(5,'ArrowRight');check(0);
    return views;
  })()`);
  assert.deepEqual(teammateViews.map(view=>[view.id,view.label]), [
    ['work-handoff','Chief delegation'], ['work-routines','Routines'],
    ['work-teammate','Customization & memory'], ['work-models','Any model'],
    ['work-skills','Skills'], ['work-documents','Office'],
  ]);
  assert.deepEqual(teammateViews.map(view=>view.description), [
    'Give each teammate its own model, thinking level, instructions, saved memory and workspace. Ask Chief to delegate research, checks or document creation. The teammates work in their own conversations and report back to Chief. This is a similar feature as Chief of Staff in GrokBot.',
    'Schedule recurring tasks and assign a teammate to own each routine. Keep active schedules running or pause them when they are not needed.',
    'Customize each teammate’s role, instructions, preferences and workspace. Each bot in PiKins has a long-term, independent memory system. It can autonomously store and update its memory based on your preferences.',
    'PiKins uses Pi agent as its backend. This means all models and providers supported by Pi are automatically supported.',
    'Give teammates reusable instructions for repeatable tasks, from document work to notebooks. Shared skills help the team follow the same workflow.',
    'PiKins provides native support for working with all Office documents, including PDF, XLSX, DOCX and PPTX files. Connect to Google Docs, Slides and Sheets for collaborative work.',
  ], 'Every Teammates selection shows its own relevant description');
  await go('work');
  await js("document.getElementById('work-tab-routines').click()");
  await checkDecisionImage('work-routines', 'routines');
  await screenshot('desktop-routines-corrected');
  await js("document.getElementById('work-tab-handoff').click()");
  await checkDecisionImage('work-handoff', 'handoff');
  await screenshot('desktop-chief-delegation-corrected');
  await js("document.querySelector('.hero-preview [data-screenshot]').click()");
  await wait("document.getElementById('dialog-image').complete&&document.getElementById('dialog-image').naturalWidth===2160", 'original image');
  assert.equal(await js('document.getElementById("image-dialog").open'), true);
  await js("document.getElementById('image-size').click()");
  assert.equal(await js("document.getElementById('image-size').getAttribute('aria-pressed')"), 'true');
  await command('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
  await command('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
  await wait("!document.getElementById('image-dialog').open", 'native Escape');
  await wait("document.activeElement.dataset.screenshot==='team'", 'dialog focus restoration');
  assert.equal(await js('document.activeElement.dataset.screenshot'), 'team', 'Dialog restores focus');

  console.log('Checking Security copy and the remaining three sub-tabs.');
  await go('control');
  assert.deepEqual(await js("[...document.querySelectorAll('#control .gallery-tab')].map(tab=>[tab.getAttribute('aria-controls'),tab.textContent])"), [
    ['control-questions','Clarifying questions'], ['control-document-approval','Code execution'], ['control-notebook-approval','Notebook write'],
  ]);
  assert.deepEqual(await js("[...document.querySelectorAll('#control .gallery-panel')].map(panel=>panel.id)"), ['control-questions','control-document-approval','control-notebook-approval']);
  assert.equal(await js("document.querySelector('#control .chapter-copy p').textContent"), 'To increase security, PiKins scopes file reads and writes to the workspace you have selected for a teammate. Access outside that workspace requires separate approval. File writes, edits and destructive operations require your permission. Teammates can ask clarification questions in the conversation before they act.');
  assert.equal(await js("document.querySelector('[data-screenshot=python-approval]')"), null, 'Live Python is not part of the page');
  await js("document.getElementById('control-tab-questions').click()");
  await checkDecisionImage('control-questions', 'questions');
  await screenshot('desktop-clarifying-questions-corrected');

  console.log('Checking Apps copy and selection-specific descriptions.');
  await go('connections');
  assert.equal(await js("document.getElementById('connections-title').textContent"), 'Integrate 1,500+ apps through Composio.');
  const appsViews = await js(`(() => {
    const tabs=[...document.querySelectorAll('#connections .gallery-tab')];
    const description=document.getElementById('apps-description');
    const views=tabs.map(tab=>{
      tab.click();
      if(document.getElementById(tab.getAttribute('aria-controls')).hidden)throw Error('Apps panel must follow its tab');
      return{id:tab.getAttribute('aria-controls'),label:tab.textContent,description:description.textContent};
    });
    const key=(index,key)=>tabs[index].dispatchEvent(new KeyboardEvent('keydown',{key,bubbles:true,cancelable:true}));
    const check=index=>{
      if(document.activeElement!==tabs[index]||tabs[index].getAttribute('aria-selected')!=='true'||description.textContent!==views[index].description)throw Error('Keyboard selection must update the Apps description');
    };
    key(2,'Home');check(0);
    key(0,'ArrowRight');check(1);
    key(1,'End');check(2);
    key(2,'ArrowRight');check(0);
    return views;
  })()`);
  assert.deepEqual(appsViews.map(view=>[view.id,view.label]), [
    ['apps-apps','App catalogue'], ['apps-app-access','Tool access'], ['apps-app-result','App result'],
  ]);
  assert.deepEqual(appsViews.map(view=>view.description), [
    'Connect external apps, then select the accounts and individual tools each teammate can use. By providing app access, teammates can read and interact with the platforms you frequently work with. We have made sure that all destructive actions require your approval first. Almost all major platforms are supported, including Google products, news, office apps and social media platforms such as LinkedIn and X.',
    'Choose the connected accounts and individual tools each teammate can use. For example, Ada has access to three read-only Hacker News tools. Destructive actions require your approval before they run.',
    'Teammates can use their granted app tools to fetch information and bring the results back into the conversation. Here, Ada creates a Hacker News reading list with source links.',
  ], 'Every Apps selection shows its own relevant description');
  await js("document.getElementById('apps-tab-app-access').click();document.getElementById('feature-tab-work').click();document.getElementById('feature-tab-connections').click()");
  assert.equal(await js("!document.getElementById('apps-app-access').hidden&&document.getElementById('apps-description').textContent"), appsViews[1].description, 'Apps selection and description survive feature changes');
  await js("document.getElementById('apps-tab-apps').click()");
  assert.equal(await js("document.getElementById('apps-description').textContent"), appsViews[0].description, 'Returning to App catalogue restores the supplied copy');

  console.log('Checking the defocused native screenshots.');
  await js(`(async()=>{
    const names=new Set([...document.querySelectorAll('[data-screenshot]')].map(element=>element.dataset.screenshot));
    for(const name of names)for(const theme of ['light','dark']){
      const image=new Image();image.src='./assets/screenshots/'+name+'-'+theme+'.png';await image.decode();
      const canvas=document.createElement('canvas');canvas.width=100;canvas.height=80;
      const context=canvas.getContext('2d');context.drawImage(image,0,0);
      const pixels=context.getImageData(0,0,100,80).data;
      let blue=0;
      for(let i=0;i<pixels.length;i+=4)if(pixels[i+2]>105&&pixels[i+1]>75&&pixels[i]<150&&pixels[i+2]-pixels[i]>30)blue++;
      // Reader headers have a few blue text-antialiasing pixels; a minimize
      // focus ring occupies over 500. Corrected window captures must have none.
      if(blue>150||(['pairing','evidence','documents'].includes(name)&&blue>0))throw Error(name+' '+theme+' still has a blue minimize outline');
    }
  })()`);

  console.log('Checking Browser sub-tabs, preserved editing content and comparison.');
  await go('browser');
  assert.deepEqual(await js("[...document.querySelectorAll('#browser .gallery-tab')].map(tab=>[tab.getAttribute('aria-controls'),tab.textContent])"), [['browser-persistent','Persistent browser'],['browser-editing','Editing workflow']]);
  assert.equal(await js("!document.getElementById('browser-persistent').hidden&&document.getElementById('browser-editing').hidden&&document.querySelector('#browser-persistent .screenshot-frame').checkVisibility()&&!document.querySelector('[data-comparison]').checkVisibility()"), true, 'Persistent browser opens first with its Google Maps capture and no editing comparison');
  assert.equal(await js("document.querySelector('#browser-persistent-copy p').textContent"), 'Each teammate in PiKins gets a separate browser instance to work with. Teammates can autonomously navigate webpages, interact with them and fetch information according to a set routine. Browser access is tightly controlled to protect sensitive information and login details. You can also pause or block access to specific webpages. Teammates can also open non-HTML files, such as images, PDFs and animations, directly in the browser, where you can send comments and feedback on specific parts of files instead of relying on vague prompts. We find that this approach provides a superior collaborative experience.');
  await screenshot('desktop-browser-persistent');
  await js("document.querySelector('#browser-persistent .screenshot-link').click()");
  await wait("document.getElementById('image-dialog').open&&document.getElementById('dialog-image').complete&&document.getElementById('dialog-image').naturalWidth===2160", 'Google Maps original opens in the image dialog');
  assert.match(await js("document.getElementById('image-dialog-title').textContent"), /Ada searches Google Maps/);
  await js("document.getElementById('image-close').click()");
  await wait("!document.getElementById('image-dialog').open&&document.activeElement.dataset.screenshot==='persistent-browser'", 'Maps dialog focus restoration before sub-tab keyboard navigation');
  await js("document.getElementById('browser-tab-persistent').focus()");
  await command('Input.dispatchKeyEvent', {type:'keyDown',key:'ArrowRight',code:'ArrowRight',windowsVirtualKeyCode:39});
  await command('Input.dispatchKeyEvent', {type:'keyUp',key:'ArrowRight',code:'ArrowRight',windowsVirtualKeyCode:39});
  assert.equal(await js("document.activeElement.id==='browser-tab-editing'&&document.getElementById('browser-persistent').hidden&&!document.getElementById('browser-editing').hidden&&document.querySelector('[data-comparison]').checkVisibility()"), true, 'Native keyboard navigation selects the editing workflow');
  assert.equal(await js("document.querySelector('#browser-editing-title').textContent"), 'Convenient DOM-based editing workflow');
  assert.equal(await js("document.querySelector('#browser-editing-copy p').textContent"), 'Select an element in the preview, write what you want changed, and send the comments to a teammate. The teammate edits the source file; you review the updated page in the same preview.');
  assert.deepEqual(await js("[...document.querySelectorAll('#browser-editing-copy .detail-list li')].map(item=>item.textContent)"), ['Element-linked comments','Local HTML source edits','Before/after preview']);
  const comparisonScales=await js(`(async()=>{
    const results=[];
    for(const theme of ['light','dark']){
      const images=await Promise.all(['before','after'].map(async state=>{const image=new Image();image.src='./assets/screenshots/browser-'+state+'-'+theme+'.png';await image.decode();return image}));
      // The unedited page eyebrow must occupy identical source pixels, not just
      // identically sized outer screenshots. This catches the old enlarged page.
      const pixels=images.map(image=>{const canvas=document.createElement('canvas');canvas.width=540;canvas.height=23;const context=canvas.getContext('2d');context.drawImage(image,195,416,540,23,0,0,540,23);return context.getImageData(0,0,540,23).data});
      let error=0;for(let i=0;i<pixels[0].length;i++)if(i%4!==3)error+=Math.abs(pixels[0][i]-pixels[1][i]);
      results.push({theme,dimensions:images.map(image=>[image.naturalWidth,image.naturalHeight]),meanAbsoluteError:error/(540*23*3)});
    }
    const layers=[...document.querySelectorAll('.compare-stage img')].map(image=>{const r=image.getBoundingClientRect();return[r.x,r.y,r.width,r.height]});
    if(JSON.stringify(layers[0])!==JSON.stringify(layers[1]))throw Error('Comparison images must share display bounds');
    return results;
  })()`);
  for(const result of comparisonScales){
    assert.deepEqual(result.dimensions, [[2160,1500],[2160,1500]]);
    assert.ok(result.meanAbsoluteError<.25, `${result.theme} comparison preserves the same page scale and origin: ${result.meanAbsoluteError}`);
  }
  await js("(()=>{const r=document.querySelector('.compare-range');r.value='0';r.dispatchEvent(new Event('input',{bubbles:true}));})()");
  assert.equal(await js("document.querySelector('.compare-stage').style.getPropertyValue('--split')"), '0%');
  await js("(()=>{const r=document.querySelector('.compare-range');r.value='100';r.dispatchEvent(new Event('input',{bubbles:true}));})()");
  assert.match(await js("document.querySelector('.compare-range').getAttribute('aria-valuetext')"), /^100% original/);
  await js("document.getElementById('browser-tab-persistent').click()");
  assert.equal(await js("document.querySelector('#browser-persistent .screenshot-frame').checkVisibility()&&!document.querySelector('#browser-editing-copy').checkVisibility()&&!document.querySelector('[data-comparison]').checkVisibility()"), true, 'Returning to Persistent browser shows Maps and hides all editing content');
  await js("document.getElementById('browser-tab-editing').click();document.getElementById('feature-tab-work').click();document.getElementById('feature-tab-browser').click()");
  assert.equal(await js("!document.getElementById('browser-editing').hidden&&document.querySelector('.compare-range').value==='100'&&document.querySelector('.compare-stage').style.getPropertyValue('--split')==='100%'"), true, 'Browser selection and comparison state survive sub-tab and feature changes');
  await js("document.querySelector('.compare-range').focus()");
  await command('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Home', code: 'Home', windowsVirtualKeyCode: 36 });
  await command('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Home', code: 'Home', windowsVirtualKeyCode: 36 });
  assert.equal(await js("document.querySelector('.compare-range').value"), '0', 'Native comparison keyboard');
  await js("(()=>{const r=document.querySelector('.compare-range');r.value='50';r.dispatchEvent(new Event('input',{bubbles:true}));r.blur()})()");
  await media('light', true);
  await wait("document.documentElement.dataset.motion==='paused'", 'live reduced-motion preference');
  assert.equal(await js('getComputedStyle(document.documentElement).scrollBehavior'), 'auto');
  await js("document.querySelector('#work-tab-documents').click()");
  assert.equal(await js('document.getAnimations().length'), 0, 'No motion under reduced-motion preference');
  await js("document.querySelector('#work-tab-handoff').click()");
  await media('light');
  assert.equal(await js('getComputedStyle(document.documentElement).scrollBehavior'), 'auto', 'No animated scrolling under normal motion preferences either');

  console.log('Capturing the story.');
  for (const [id, name] of [['docfoo','desktop-docfoo'],['study','desktop-study'],['marimo','desktop-marimo'],['work','desktop-work'],['connections','desktop-apps'],['browser','desktop-browser'],['control','desktop-control'],['telegram','desktop-telegram'],['workflow','desktop-getting-started'],['download','desktop-download']]) {
    if (id === 'browser') await js("document.getElementById('browser-tab-editing').click()");
    await go(id); await screenshot(name);
  }
  await js("document.querySelector('#lab-tab-notebook-damped').click()");
  await go('marimo'); await screenshot('desktop-marimo-damped');
  await js("document.querySelector('#lab-tab-notebook').click()");
  await js("document.querySelector('#work-tab-teammate').click()");
  await go('work'); await screenshot('desktop-team-setup');
  await js("document.querySelector('#work-tab-handoff').click()");

  console.log('Checking uniform feature screenshots, responsive layout and mobile controls.');
  const screenshotSizes = [], onboardingLayouts = [], avatarLayouts = [], featureLayouts = [];
  for (const width of [320, 390, 480, 560, 720, 768, 900, 1024, 1440, 1920]) {
    win.setContentSize(width, width < 600 ? 844 : 1000); await sleep(60);
    await js("window.scrollTo({top:0,behavior:'instant'})");
    assert.equal(await js('document.documentElement.scrollWidth<=innerWidth+1'), true, `Horizontal overflow at ${width}px`);
    assert.equal(await js(`(() => {
      const region=document.getElementById('questions').getBoundingClientRect();
      return [...document.querySelectorAll('#questions details')].every(item=>{
        const summary=item.querySelector('summary'),bounds=summary.getBoundingClientRect();
        if(bounds.height<44||bounds.left<region.left||bounds.right>region.right||summary.scrollWidth>summary.clientWidth)return false;
        const wasOpen=item.open;
        item.open=true;
        const answer=item.querySelector('p'),text=answer.getBoundingClientRect();
        const fits=text.height>0&&text.left>=region.left&&text.right<=region.right&&answer.scrollWidth<=answer.clientWidth+1;
        item.open=wasOpen;
        return fits;
      });
    })()`), true, `Question rows and expanded answers wrap without clipping and retain accessible tap targets at ${width}px`);
    featureLayouts.push(await js(`(()=>{
      document.getElementById('feature-tab-docfoo').click();
      const rect=selector=>document.querySelector(selector).getBoundingClientRect();
      const hero=rect('.hero'),features=rect('#features'),heading=rect('#feature-heading');
      const index=rect('.feature-index'),content=rect('.feature-content'),copy=rect('#docfoo .chapter-copy');
      const nav=document.querySelector('.feature-index nav');
      const bounds=nav.getBoundingClientRect(),tabs=[...nav.querySelectorAll('a')];
      const questions=rect('#questions'),questionHeading=rect('#questions-heading');
      const lastQuestion=rect('#questions details:last-child'),workflowHeading=rect('#workflow-title');
      if(!document.getElementById('feature-heading').checkVisibility()||!document.getElementById('questions-heading').checkVisibility())throw Error('Section headings must remain visible');
      if(features.top-hero.bottom<(innerWidth<=720?47:63))throw Error('Separate the feature explorer from the hero');
      if(content.top-index.bottom<(innerWidth<=720?35:47))throw Error('Separate feature navigation from the selected content');
      if(copy.width>900.5||Math.abs(copy.left+copy.right-content.left-content.right)>1)throw Error('Feature copy must be centered and readable');
      if(questionHeading.top-features.bottom<(innerWidth<=720?55:79))throw Error('Give Q&A its own section spacing');
      if(workflowHeading.top-lastQuestion.bottom<(innerWidth<=720?59:79))throw Error('Separate questions from setup and downloads');
      if(questions.width>900.5)throw Error('Keep question lines at a readable width');
      if(!nav.checkVisibility()||bounds.top<heading.bottom)throw Error('Feature links stay visible below their heading');
      for(const tab of tabs){
        const r=tab.getBoundingClientRect();
        if(!tab.checkVisibility()||r.height<44||r.left<bounds.left-1||r.right>bounds.right+1||tab.scrollWidth>tab.clientWidth+1)throw Error('All eight feature labels must fit with usable tap targets');
      }
      if(innerWidth<=720){
        const style=getComputedStyle(nav),gap=parseFloat(style.columnGap);
        if(style.display!=='grid'||style.gridTemplateColumns.split(' ').length!==2||Math.abs(bounds.width-index.width)>1)throw Error('Mobile uses a full-width two-column feature grid');
        if(new Set(tabs.map(tab=>Math.round(tab.getBoundingClientRect().top))).size!==4)throw Error('Mobile features occupy exactly four rows');
        tabs.forEach((tab,i)=>{
          const r=tab.getBoundingClientRect(),row=tabs[i-i%2].getBoundingClientRect();
          if(Math.abs(r.width-(bounds.width-gap)/2)>1||Math.abs(r.height-tabs[0].getBoundingClientRect().height)>1||Math.abs(r.top-row.top)>1||Math.abs(i%2?r.right-bounds.right:r.left-bounds.left)>1)throw Error('Mobile tiles keep equal sizes and reading order');
          if(i>=2&&r.top<tabs[i-2].getBoundingClientRect().bottom+gap-1)throw Error('Mobile feature rows must not overlap');
        });
      }else{
        if(getComputedStyle(nav).display!=='flex'||Math.abs(tabs[0].getBoundingClientRect().top-tabs[1].getBoundingClientRect().top)>1)throw Error('Desktop keeps its wrapping horizontal feature tabs');
        const rows=new Map();
        for(const tab of tabs){
          const r=tab.getBoundingClientRect(),top=Math.round(r.top);
          if(!rows.has(top))rows.set(top,[]);
          rows.get(top).push(r);
        }
        for(const row of rows.values()){
          if(Math.abs(row[0].left+row.at(-1).right-bounds.left-bounds.right)>1)throw Error('Center every feature-tab row, including short wrapped rows');
        }
      }
      return{width:innerWidth,navigationHeight:bounds.height,navigationLayout:innerWidth<=720?'two-column-grid':'wrapping-tabs',heroGap:features.top-hero.bottom,navigationGap:content.top-index.bottom,questionGap:questionHeading.top-features.bottom,setupGap:workflowHeading.top-lastQuestion.bottom};
    })()`));
    const avatarLayout=await js(`(()=>{
      const headline=document.getElementById('hero-title');
      if(headline.dataset.headlineState!=='settled'||headline.getAnimations({subtree:true}).length)throw Error('Scrolling/resizing must not replay the headline');
      for(const line of headline.querySelectorAll('.headline-line')){
        const bounds=line.getBoundingClientRect(),words=[...line.querySelectorAll('.headline-word')].map(word=>word.getBoundingClientRect());
        if(words.some(word=>Math.abs(word.top-words[0].top)>1||word.left<bounds.left-1||word.right>bounds.right+1))throw Error('Keep the headline on two readable lines without clipping: '+JSON.stringify({viewport:innerWidth,line:bounds.toJSON(),words:words.map(r=>r.toJSON())}));
      }
      const underline=headline.querySelector('.headline-underline').getBoundingClientRect();
      const word=headline.querySelector('.headline-team > .headline-word').getBoundingClientRect();
      const secondary=headline.querySelector('.headline-line--secondary').getBoundingClientRect();
      const rule=getComputedStyle(headline.querySelector('.headline-rule'));
      if(secondary.top-underline.bottom<4||Math.abs(underline.left-word.left)>1||Math.abs(underline.right-word.right)>1)throw Error('Keep the underline beneath teammates with clear space before the second line');
      if(rule.height!=='2px'||rule.backgroundColor!==getComputedStyle(headline).color||Number(rule.opacity)<.5)throw Error('Restore the original visible ink-colored rule');
      for(const pixel of headline.querySelectorAll('.headline-pixel')){
        const r=pixel.getBoundingClientRect();
        if(r.width<2||r.width>4||Math.abs(r.width-r.height)>.1)throw Error('Scale the four accent squares to the smaller headline');
      }
      const summary=document.querySelector('.hero-summary').getBoundingClientRect();
      const paragraphs=[...document.querySelectorAll('.hero-summary > p')];
      if(summary.top-headline.getBoundingClientRect().bottom<27)throw Error('Give the headline and introduction room to breathe');
      for(const [i,p] of paragraphs.entries()){
        const style=getComputedStyle(p);
        if(parseFloat(style.lineHeight)<parseFloat(style.fontSize)*1.5)throw Error('Use relaxed hero paragraph leading');
        if(i&&p.getBoundingClientRect().top-paragraphs[i-1].getBoundingClientRect().bottom<19)throw Error('Separate the introduction paragraphs');
      }
      const downloads=document.querySelector('.hero-downloads').getBoundingClientRect();
      const actions=document.querySelector('.hero-actions');
      const meta=document.querySelector('.hero-meta');
      if(downloads.top-summary.bottom<27||Math.abs(actions.firstElementChild.getBoundingClientRect().left-summary.left)>1||Math.abs(meta.getBoundingClientRect().left-summary.left)>1||getComputedStyle(meta).textAlign!=='left')throw Error('Left-align downloads and the platform note with the intro, with a clear gap above');
      const team=document.querySelector('.hero-team').getBoundingClientRect();
      const intro=document.querySelector('.hero-intro').getBoundingClientRect();
      const frame=document.querySelector('.hero-preview .screenshot-frame').getBoundingClientRect();
      if(team.left<frame.left-1||team.right>frame.right+1||team.top<intro.bottom+8)throw Error('Bots must not overlap the hero copy or escape the preview width');
      if(Math.abs(team.bottom-frame.top)>4)throw Error('Animal bots must perch immediately above the preview');
      if(document.getElementById('motion-toggle'))throw Error('Do not restore the pause button');
      return{viewport:innerWidth,width:team.width,clearance:team.top-intro.bottom,frameGap:frame.top-team.bottom};
    })()`);
    avatarLayouts.push(avatarLayout);
    const sizes = await js(`(() => {
      const frameWidth = selector => document.querySelector(selector).getBoundingClientRect().width;
      const content=document.querySelector('.feature-content').getBoundingClientRect();
      const expectedWidth=Math.min(900,content.width);
      const checkFrame=frame=>{
        const bounds=frame.getBoundingClientRect();
        if(Math.abs(bounds.width-expectedWidth)>1)throw Error('Every feature screenshot must use the shared responsive width');
        if(Math.abs(bounds.left+bounds.right-content.left-content.right)>1)throw Error('Every feature screenshot must be centered');
        if(Math.abs(bounds.height-bounds.width*25/36)>2)throw Error('Keep the shared capture aspect ratio without stretching');
      };
      const result={viewport:innerWidth,hero:frameWidth('.hero-preview .screenshot-frame'),featureWidth:expectedWidth};
      for(const [id,key]of [['docfoo','docfoo'],['study','study'],['marimo','marimo'],['work','teammates'],['connections','apps'],['browser','browser'],['control','permissions']]){
        document.querySelector('.feature-index a[href="#'+id+'"]').click();
        if(document.querySelectorAll('.feature-content > .chapter:not([hidden])').length!==1)throw Error('Inactive feature occupies space');
        const chapter=document.getElementById(id);
        const gallery=chapter.querySelector('[data-gallery]');
        const selected=gallery.querySelector('[role=tab][aria-selected=true]');
        if(id==='browser')document.getElementById('browser-tab-editing').click();
        const activeFrame=chapter.querySelector('.gallery-panel:not([hidden]) .screenshot-frame, .gallery-panel:not([hidden]) .compare-stage');
        checkFrame(activeFrame);
        result[key]=activeFrame.getBoundingClientRect().width;
        for(const tab of gallery.querySelectorAll('[role=tab]')){
          tab.click();
          const panel=document.getElementById(tab.getAttribute('aria-controls'));
          checkFrame(panel.querySelector('.screenshot-frame, .compare-stage'));
          if(panel.id==='browser-persistent'&&chapter.querySelector('[data-comparison]').checkVisibility())throw Error('Persistent browser must hide the editing comparison');
          if(id==='browser'){
            const copies=[...document.querySelectorAll('#browser-copy [data-gallery-copy]')].filter(copy=>copy.checkVisibility());
            if(copies.length!==1||copies[0].id!==panel.id+'-copy')throw Error('Browser heading and description must match the active panel');
            const copy=copies[0].getBoundingClientRect(),tabs=gallery.querySelector('[role=tablist]').getBoundingClientRect(),frame=panel.querySelector('.screenshot-frame, .compare-stage').getBoundingClientRect();
            if(copy.bottom>tabs.top||tabs.bottom>frame.top||Math.abs(copy.left-tabs.left)>1)throw Error('Browser must use the shared heading, description, sub-tabs, screenshot order');
            if(getComputedStyle(copies[0].querySelector('h2')).fontSize!==getComputedStyle(document.getElementById('connections-title')).fontSize)throw Error('Browser headings must match other feature headings');
          }
        }
        selected.click();
        if(id==='docfoo'){
          const bot=document.querySelector('.docfoo-bot').getBoundingClientRect();
          const frame=document.querySelector('#research-sources .screenshot-frame').getBoundingClientRect();
          const copy=document.querySelector('#docfoo .chapter-copy').getBoundingClientRect();
          if(bot.width!==64||bot.right>frame.right||bot.left<frame.left||Math.abs(bot.bottom-frame.top)>1||bot.top<copy.bottom+8)throw Error('DocFoo must fit above the frame at its top right, clear of the copy');
          for(const tab of document.querySelectorAll('.docfoo-gallery .gallery-tab')){
            const bounds=tab.getBoundingClientRect();
            if(bounds.left<bot.right&&bounds.right>bot.left&&bounds.top<bot.bottom&&bounds.bottom>bot.top)throw Error('DocFoo must not overlap gallery tabs');
          }
        }
      }
      document.querySelector('.feature-index a[href="#connections"]').click();
      const nav=document.querySelector('.feature-index nav');
      if(getComputedStyle(document.querySelector('.feature-index')).position!=='static'||!nav.checkVisibility())throw Error('Visible feature links must scroll with their content');
      const position=scrollY;
      for(const tab of nav.querySelectorAll('a')){
        tab.click();
        if(document.getElementById(tab.getAttribute('aria-controls')).hidden||location.hash!==tab.hash||tab.getAttribute('aria-selected')!=='true')throw Error('Every feature tile selects its content and updates the URL');
        if(nav.querySelectorAll('[aria-selected=true]').length!==1||nav.querySelectorAll('[tabindex="0"]').length!==1)throw Error('Keep one active and keyboard-reachable feature tab');
        const inactive=nav.querySelector('[aria-selected=false]');
        // Inspect the final colors, not the first frame of a color transition.
        for(const animation of nav.getAnimations({subtree:true}))if(animation instanceof CSSTransition)animation.finish();
        if(getComputedStyle(tab).backgroundColor===getComputedStyle(inactive).backgroundColor)throw Error('The selected feature must be visibly highlighted');
        if(Math.abs(scrollY-position)>1)throw Error('Feature selection must not reposition the page');
      }
      document.getElementById('feature-tab-study').click();
      if(document.documentElement.scrollWidth>innerWidth+1)throw Error('Selected feature overflows');
      return result;
    })()`);
    assert.ok(sizes.hero<=900.5, `The hero remains compact at ${width}px`);
    for(const key of ['docfoo','study','marimo','teammates','apps','browser','permissions']){
      assert.ok(Math.abs(sizes[key]-sizes.featureWidth)<1, `${key} uses the shared screenshot width at ${width}px`);
      assert.ok(Math.abs(sizes[key]-sizes.docfoo)<1, `${key} matches DocFoo at ${width}px`);
    }
    screenshotSizes.push(sizes);
    const onboarding=await js(`(() => {
      const workflow=document.getElementById('workflow'),download=document.getElementById('download');
      const grid=document.querySelector('.onboarding-grid'),steps=[...document.querySelectorAll('.steps li')];
      const cards=[...document.querySelectorAll('.download-card')];
      if(!workflow.contains(download)||steps.length!==3||cards.length!==3)throw Error('One setup/download section');
      for(let i=1;i<steps.length;i++)if(steps[i].getBoundingClientRect().top<steps[i-1].getBoundingClientRect().bottom)throw Error('Setup steps must be compact rows');
      for(const card of cards){
        const control=card.querySelector('[data-download],button');
        const a=control.getBoundingClientRect(),b=card.getBoundingClientRect();
        if(card.classList.contains('download-card--soon')&&(!control.disabled||control.hasAttribute('href')||control.textContent!=='Download AppImage'))throw Error('Linux setup is not available yet');
        if(a.width<=0||a.height<44||a.left<b.left||a.right>b.right)throw Error('Download target is clipped or too small');
        if(control.matches('a[data-download]')){
          const style=getComputedStyle(control);
          const portableStyle=getComputedStyle(document.querySelector('[data-download=portable]'));
          if(['borderTopWidth','borderRightWidth','borderBottomWidth','borderLeftWidth'].some(side=>parseFloat(style[side])!==1)||style.borderStyle!=='solid'||style.borderColor!==portableStyle.borderColor||style.justifyContent!=='center')throw Error('Both available download buttons retain matching standard outlines, without an accent border on setup');
        }
      }
      const style=getComputedStyle(grid);
      const windows=document.querySelector('[data-download=setup]').closest('.download-card').getBoundingClientRect();
      const portable=document.querySelector('[data-download=portable]').closest('.download-card').getBoundingClientRect();
      const linuxElement=document.querySelector('.download-card--soon');
      const windowsElement=document.querySelector('[data-download=setup]').closest('.download-card');
      const linux=linuxElement.getBoundingClientRect();
      for(const property of ['backgroundColor','color','borderColor'])if(getComputedStyle(linuxElement)[property]!==getComputedStyle(windowsElement)[property])throw Error('Linux card styling must match Windows; only its button is greyed out');
      if(getComputedStyle(linuxElement.querySelector('.button')).color===getComputedStyle(linuxElement.querySelector('h3')).color)throw Error('Only the AppImage button should use disabled styling');
      const leftHeading=document.getElementById('workflow-title'),rightHeading=document.getElementById('download-title');
      if(Math.abs(windows.width-linux.width)>1||Math.abs(windows.height-linux.height)>1)throw Error('Linux and Windows setup cards must have identical dimensions');
      if(Math.abs(windows.left-linux.left)>1||linux.top<=windows.bottom)throw Error('Linux setup belongs directly below Windows setup');
      if(getComputedStyle(leftHeading).fontSize!==getComputedStyle(rightHeading).fontSize)throw Error('Getting started and Download PiKins must share a heading size');
      if(!getComputedStyle(document.querySelector('.linux-logo')).maskImage.includes('/assets/platforms/linux.svg'))throw Error('Use the actual monochrome Tux logo');
      return{viewport:innerWidth,height:workflow.getBoundingClientRect().height,columns:style.gridTemplateColumns.split(' ').length,guideTop:document.querySelector('.setup-guide').getBoundingClientRect().top,downloadTop:download.getBoundingClientRect().top,headingTop:leftHeading.getBoundingClientRect().top,downloadHeadingTop:rightHeading.getBoundingClientRect().top,cardsShareRow:Math.abs(windows.top-portable.top)<1,windowsCard:{width:windows.width,height:windows.height},linuxCard:{width:linux.width,height:linux.height}};
    })()`);
    assert.equal(onboarding.columns, width>960?2:1, 'Setup/download layout adapts without oversized empty bands');
    assert.equal(onboarding.cardsShareRow, width>560, 'Download cards adapt to available width');
    if(width>960){
      assert.ok(Math.abs(onboarding.guideTop-onboarding.downloadTop)<1, 'Setup and downloads start on the same row');
      assert.ok(Math.abs(onboarding.headingTop-onboarding.downloadHeadingTop)<1, 'Getting started and Download PiKins headings share the same top edge');
      assert.ok(onboarding.height<680, 'Desktop onboarding stays compact with the additional Linux placeholder');
    }
    onboardingLayouts.push(onboarding);
    if (width === 320) {
      await js("document.querySelector('[data-theme-choice=light]').click();document.getElementById('feature-tab-work').click()");
      await go('features'); await screenshot('mobile-features-320');
    }
    if (width === 390) {
      await js("window.scrollTo({top:0,behavior:'instant'});document.querySelector('.menu-toggle').click()");
      assert.equal(await js("document.querySelector('.menu-toggle').getAttribute('aria-expanded')"), 'true');
      await js("document.querySelector('#site-nav a').click()");
      assert.equal(await js("document.querySelector('.menu-toggle').getAttribute('aria-expanded')"), 'false');
      await js("window.scrollTo({top:0,behavior:'instant'})"); await sleep(100); await screenshot('mobile-light');
      await js("document.querySelector('[data-theme-choice=dark]').click()"); await sleep(180); await screenshot('mobile-dark');
      await js("document.querySelector('[data-theme-choice=light]').click();document.getElementById('feature-tab-work').click()");
      await go('features'); await screenshot('mobile-features');
      await js("document.querySelector('[data-theme-choice=dark]').click()");
      await screenshot('mobile-features-dark');
      await js("document.querySelector('[data-theme-choice=light]').click()");
      const featurePoint=await js("(()=>{const r=document.getElementById('feature-tab-browser').getBoundingClientRect();return{x:r.x+r.width/2,y:r.y+r.height/2}})()");
      const featureScroll=await js('scrollY');
      await command('Emulation.setTouchEmulationEnabled', {enabled:true,maxTouchPoints:1});
      await command('Input.dispatchTouchEvent', {type:'touchStart',touchPoints:[{...featurePoint,id:1}]});
      await command('Input.dispatchTouchEvent', {type:'touchEnd',touchPoints:[]});
      await wait("!document.getElementById('browser').hidden&&location.hash==='#browser'&&document.getElementById('feature-tab-browser').getAttribute('aria-selected')==='true'", 'real mobile tap selects Browser');
      await command('Emulation.setTouchEmulationEnabled', {enabled:false});
      assert.ok(Math.abs(await js('scrollY')-featureScroll)<1, 'Tapping a feature tile leaves the viewport stationary');
      await js("document.getElementById('feature-tab-browser').focus({preventScroll:true})");
      for(const [key,code,target] of [['ArrowRight',39,'connections'],['End',35,'telegram'],['Home',36,'work']]){
        await command('Input.dispatchKeyEvent', {type:'keyDown',key,code:key,windowsVirtualKeyCode:code});
        await command('Input.dispatchKeyEvent', {type:'keyUp',key,code:key,windowsVirtualKeyCode:code});
        assert.equal(await js(`document.activeElement.id==='feature-tab-${target}'&&!document.getElementById('${target}').hidden&&location.hash==='#${target}'`), true, 'Native keyboard selects and focuses mobile feature tiles');
      }
      win.setContentSize(768,844); await sleep(60);
      assert.equal(await js("document.activeElement.id==='feature-tab-work'&&document.activeElement.checkVisibility()"), true, 'Focus survives switching to desktop tabs');
      win.setContentSize(390,844); await sleep(60);
      assert.equal(await js("document.activeElement.id==='feature-tab-work'&&document.activeElement.checkVisibility()"), true, 'Focus survives switching back to the mobile grid');
      await js("document.getElementById('feature-tab-docfoo').click();document.getElementById('feature-tab-browser').click();history.back()");
      await wait("!document.getElementById('docfoo').hidden&&document.getElementById('feature-tab-docfoo').getAttribute('aria-selected')==='true'&&location.hash==='#docfoo'", 'mobile Back restores the selected tile');
      await js('history.forward()');
      await wait("!document.getElementById('browser').hidden&&document.getElementById('feature-tab-browser').getAttribute('aria-selected')==='true'&&location.hash==='#browser'", 'mobile Forward restores the selected tile');
      await go('questions');
      const questionPoint=await js("(()=>{const r=document.querySelectorAll('#questions summary')[1].getBoundingClientRect();return{x:r.x+r.width/2,y:r.y+r.height/2}})()");
      await command('Input.dispatchMouseEvent', {type:'mousePressed',...questionPoint,button:'left',clickCount:1});
      await command('Input.dispatchMouseEvent', {type:'mouseReleased',...questionPoint,button:'left',clickCount:1});
      await wait("document.querySelectorAll('#questions details')[1].open", 'mobile remote-access question opens');
      await screenshot('mobile-questions');
      await js("document.querySelector('[data-theme-choice=dark]').click()");
      await screenshot('mobile-questions-dark');
      await js("document.querySelector('[data-theme-choice=light]').click()");
      const remotePoint=await js(`(()=>{const r=document.querySelector('#questions a[href="#telegram"]').getClientRects()[0];return{x:r.x+r.width/2,y:r.y+r.height/2}})()`);
      await command('Input.dispatchMouseEvent', {type:'mousePressed',...remotePoint,button:'left',clickCount:1});
      await command('Input.dispatchMouseEvent', {type:'mouseReleased',...remotePoint,button:'left',clickCount:1});
      await wait("!document.getElementById('telegram').hidden&&location.hash==='#telegram'&&document.activeElement.id==='telegram'", 'FAQ link opens and focuses Remote integration');
      await js("document.querySelectorAll('#questions summary')[1].click()");
      await js("(()=>{const item=document.querySelector('#questions details:last-child');item.open=true;document.activeElement.blur();item.scrollIntoView({block:'start',behavior:'instant'})})()");
      await screenshot('mobile-questions-smartscreen');
      await js("document.querySelector('[data-theme-choice=dark]').click()");
      await screenshot('mobile-questions-smartscreen-dark');
      await js("document.querySelector('[data-theme-choice=light]').click();document.querySelector('#questions details:last-child').open=false");
      await go('telegram'); await screenshot('mobile-telegram-intro');
      await go('telegram-phone'); await screenshot('mobile-telegram-phone');
      assert.equal(await js("document.querySelector('.phone-messages').children.length"), 4);
      assert.equal(await js("document.querySelector('.phone-compose').querySelectorAll('input,textarea,button').length"), 0);
      assert.equal(await js("document.getElementById('telegram-example-caption').textContent"), 'Example conversation');
      await js("document.getElementById('feature-tab-work').click();window.scrollTo(0,0);document.querySelector('.hero-summary [data-feature-link]').click()");
      assert.equal(await js("(()=>{const panel=document.getElementById('docfoo'),content=document.querySelector('.feature-content'),offset=parseFloat(getComputedStyle(content).scrollMarginTop)+parseFloat(getComputedStyle(document.documentElement).scrollPaddingTop);return !panel.hidden&&document.activeElement===panel&&document.getElementById('feature-tab-docfoo').getAttribute('aria-selected')==='true'&&Math.abs(content.getBoundingClientRect().top-offset)<2})()"), true, 'Mobile intro link opens DocFoo and jumps clear of the header');
      await go('docfoo'); await screenshot('mobile-docfoo');
      assert.equal(await js("getComputedStyle(document.querySelector('.feature-index')).position"), 'static', 'Mobile grid also scrolls naturally with the page');
      await go('marimo'); await screenshot('mobile-marimo');
      await go('workflow'); await screenshot('mobile-getting-started');
      await go('download'); await screenshot('mobile-download');
    }
  }

  writeFileSync(path.join(artifacts, 'screenshot-sizes.json'), JSON.stringify(screenshotSizes, null, 2) + '\n');
  writeFileSync(path.join(artifacts, 'onboarding-layout.json'), JSON.stringify(onboardingLayouts, null, 2) + '\n');
  writeFileSync(path.join(artifacts, 'avatar-layout.json'), JSON.stringify(avatarLayouts, null, 2) + '\n');
  writeFileSync(path.join(artifacts, 'feature-layout.json'), JSON.stringify(featureLayouts, null, 2) + '\n');
  win.setContentSize(1440,1000);
  await js("document.querySelector('[data-theme-choice=dark]').click()");
  await go('workflow'); await screenshot('desktop-getting-started-dark');

  console.log('Checking all published images.');
  win.setContentSize(1440, 1000);
  await media('light', true);
  await js("document.querySelector('[data-theme-choice=light]').click();document.querySelectorAll('img[data-light]').forEach(i=>i.loading='eager')");
  await wait("[...document.querySelectorAll('img[data-light]')].every(i=>i.complete&&i.naturalWidth===Number(i.getAttribute('width'))&&i.naturalHeight===Number(i.getAttribute('height'))&&i.currentSrc.endsWith('-light.webp'))", 'all 26 light images at their declared native dimensions');
  await js("document.querySelector('[data-theme-choice=dark]').click()");
  await wait("[...document.querySelectorAll('img[data-light]')].every(i=>i.complete&&i.naturalWidth===Number(i.getAttribute('width'))&&i.naturalHeight===Number(i.getAttribute('height'))&&i.currentSrc.endsWith('-dark.webp'))", 'all 26 dark images at their declared native dimensions');
  await go('docfoo'); await screenshot('desktop-docfoo-dark');
  await js("document.querySelector('[data-theme-choice=light]').click();window.scrollTo({top:0,behavior:'instant'})");
  await wait("[...document.querySelectorAll('img[data-light]')].every(i=>i.complete&&i.currentSrc.endsWith('-light.webp'))", 'all light images restored');
  await screenshot('full-page-light', true);

  console.log('Checking Help popup, clipboard feedback and support links.');
  assert.equal(await js("document.querySelector('[data-source-nav]').nextElementSibling.id"), 'help-trigger', 'Help follows GitHub');
  await js("document.getElementById('help-trigger').focus();document.getElementById('help-trigger').click()");
  await wait("document.getElementById('help-popup').matches(':popover-open')&&document.getElementById('help-trigger').getAttribute('aria-expanded')==='true'", 'Help opens');
  assert.equal(await js("document.getElementById('help-description').textContent"), 'Any queries? Contact us for help and support. For bugs and fixes, submit an issue via github issues.');
  assert.equal(await js("document.querySelector('.help-action[href]').href"), 'https://github.com/Abhishek19009/PiKins/issues');
  assert.equal(await js("document.querySelector('.help-action[href]').target"), '_blank');
  await js(`window.__clipboardWrite=navigator.clipboard.writeText; navigator.clipboard.writeText=async text=>{window.__copiedSupportEmail=text};document.getElementById('copy-support-email').click()`);
  await wait("document.getElementById('help-status').textContent==='Email address copied to clipboard.'", 'clipboard success feedback');
  assert.equal(await js('window.__copiedSupportEmail'), 'docfoo.work@gmail.com');
  await screenshot('help-light');
  await js("document.querySelector('[data-theme-choice=dark]').click()");
  await screenshot('help-dark');
  await js("navigator.clipboard.writeText=async()=>{throw new DOMException('Denied','NotAllowedError')};document.getElementById('copy-support-email').click()");
  await wait("document.getElementById('help-status').textContent.includes('Copy unavailable')", 'clipboard denial feedback');
  assert.equal(await js('getSelection().toString()'), 'docfoo.work@gmail.com', 'Manual-copy fallback selects the address');
  await js('navigator.clipboard.writeText=window.__clipboardWrite');
  await command('Input.dispatchKeyEvent', {type:'keyDown',key:'Escape',code:'Escape',windowsVirtualKeyCode:27});
  await command('Input.dispatchKeyEvent', {type:'keyUp',key:'Escape',code:'Escape',windowsVirtualKeyCode:27});
  await wait("!document.getElementById('help-popup').matches(':popover-open')&&document.getElementById('help-trigger').getAttribute('aria-expanded')==='false'", 'Escape dismisses Help');
  assert.equal(await js('document.activeElement.id'), 'help-trigger', 'Escape restores focus to Help');
  await js("document.querySelector('[data-theme-choice=light]').click()");
  for (const width of [320, 390]) {
    win.setContentSize(width, 844);
    await sleep(80);
    await js("window.scrollTo(0,0);if(!document.getElementById('site-nav').hasAttribute('data-open'))document.querySelector('.menu-toggle').click();document.getElementById('help-trigger').click()");
    await wait("document.getElementById('help-popup').matches(':popover-open')", 'mobile Help opens');
    assert.equal(await js("(()=>{const e=document.getElementById('help-popup'),r=e.getBoundingClientRect();return r.left>=15&&r.right<=innerWidth-15&&r.top>=15&&r.bottom<=innerHeight-15&&e.scrollWidth<=e.clientWidth})()"), true, 'Help fits narrow screens');
    await screenshot(`help-mobile-${width}`);
    await js("document.querySelector('.help-close').click()");
    await wait("!document.getElementById('help-popup').matches(':popover-open')", 'close button dismisses Help');
    await js("document.querySelector('.menu-toggle').click()");
  }
  win.setContentSize(1440, 1000);
  await sleep(80);
  await js("document.getElementById('help-trigger').click()");
  await wait("document.getElementById('help-popup').matches(':popover-open')", 'Help reopens');
  await command('Input.dispatchMouseEvent', {type:'mousePressed',x:10,y:400,button:'left',clickCount:1});
  await command('Input.dispatchMouseEvent', {type:'mouseReleased',x:10,y:400,button:'left',clickCount:1});
  await wait("!document.getElementById('help-popup').matches(':popover-open')", 'outside click dismisses Help');
  assert.deepEqual(rendererErrors, [], 'No renderer exceptions');
  assert.deepEqual(failedRequests, [], 'No failed asset requests');

  console.log('Checking print, denied storage and no-JS fallback.');
  await command('Emulation.setEmulatedMedia', {media:'print'});
  await wait("document.querySelector('#browser-editing .chapter-copy')?.checkVisibility()&&document.querySelector('#browser-persistent .chapter-copy')?.checkVisibility()", 'print media-change moves both Browser descriptions back into their panels');
  assert.equal(await js("[...document.querySelectorAll('.feature-content > .chapter')].filter(p=>p.checkVisibility()).length"), 8, 'Print includes every feature');
  assert.equal(await js("document.querySelector('#browser-persistent .screenshot-frame').checkVisibility()&&document.querySelector('#browser-editing .chapter-copy').checkVisibility()&&document.querySelector('[data-comparison]').checkVisibility()"), true, 'Print includes the Maps capture and editing comparison');
  assert.equal(await js("document.querySelector('.hero-team').checkVisibility()"), false, 'Do not print decorative hero bots');
  assert.equal(await js('document.getAnimations().length'), 0, 'Print disables all animation');
  assert.equal(await js('getComputedStyle(document.body).backgroundColor'), 'rgb(255, 255, 255)', 'Keep printed pages white rather than tinting the paper');
  await command('Emulation.setEmulatedMedia', {media:'screen'});
  await media('light');
  const blocked = await command('Page.addScriptToEvaluateOnNewDocument', { source: "window.__storageBlockedForTest=true;Object.defineProperty(window,'localStorage',{get(){throw new DOMException('Blocked','SecurityError')}});" });
  await reload();
  await wait("window.__storageBlockedForTest===true&&!document.querySelector('.theme-control').hidden", 'blocked storage');
  const previous = await js('document.documentElement.dataset.theme');
  await js(`document.querySelector('[data-theme-choice=${previous === 'dark' ? 'light' : 'dark'}]').click()`);
  assert.notEqual(await js('document.documentElement.dataset.theme'), previous);
  assert.equal(await js('document.documentElement.dataset.motion'), 'running', 'Native motion does not depend on storage or a removed control');
  await media('light',true); await reload();
  await wait("document.documentElement.dataset.motion==='paused'&&document.getElementById('hero-title').dataset.headlineState==='settled'",'reduced-motion headline from first load');
  assert.equal(await js("window.__headlineStarts.length===0&&[...document.querySelectorAll('.headline-word,.headline-pixel')].every(e=>getComputedStyle(e).opacity==='1'&&getComputedStyle(e).transform==='none'&&getComputedStyle(e).filter==='none')"),true,'Reduced-motion visitors get the complete headline and accents immediately');
  await media('light');
  await wait("document.documentElement.dataset.motion==='running'",'normal motion restored');
  assert.equal(await js("window.__headlineStarts.length===0&&document.getElementById('hero-title').dataset.headlineState==='settled'"),true,'Restoring motion does not start a skipped headline entrance');
  await command('Page.removeScriptToEvaluateOnNewDocument', { identifier: blocked.identifier });
  console.log('Checking a background load waits for first visibility before its one-shot headline.');
  const background = await command('Page.addScriptToEvaluateOnNewDocument', { source: "window.__pretendHidden=true;Object.defineProperty(document,'hidden',{get:()=>window.__pretendHidden});" });
  await reload();
  await wait("document.documentElement.dataset.motion==='paused'", 'background visit starts paused');
  assert.equal(await js('window.__headlineStarts.length'), 0, 'Background loading must not spend the entrance unseen');
  await js("window.__pretendHidden=false;document.dispatchEvent(new Event('visibilitychange'))");
  await checkHeadline();
  await js("window.__pretendHidden=true;document.dispatchEvent(new Event('visibilitychange'));window.__pretendHidden=false;document.dispatchEvent(new Event('visibilitychange'))");
  await sleep(100);
  assert.equal(await js("window.__headlineStarts.length===10&&document.getElementById('hero-title').dataset.headlineState==='settled'"), true, 'Returning to a previously viewed tab must not replay the entrance');
  await command('Page.removeScriptToEvaluateOnNewDocument', { identifier: background.identifier });
  const nojs = new BrowserWindow({ show: false, width: 390, height: 844, webPreferences: { javascript: false, sandbox: true, contextIsolation: true } });
  await bounded(nojs.loadURL(url), 'no-JS page');
  nojs.webContents.debugger.attach('1.3');
  const result = await nojs.webContents.debugger.sendCommand('Runtime.evaluate', { expression: "({scenes:new Set([...document.querySelectorAll('[data-screenshot]')].map(e=>e.dataset.screenshot)).size,panels:document.querySelectorAll('.gallery-panel[hidden]').length,hiddenFeatures:document.querySelectorAll('.feature-content > .chapter[hidden]').length,featureLinks:[...document.querySelectorAll('.feature-index a')].filter(tab=>tab.checkVisibility()).length,featureColumns:getComputedStyle(document.querySelector('.feature-index nav')).gridTemplateColumns.split(' ').length,downloads:document.querySelectorAll('[data-download]').length,linuxDisabled:document.querySelectorAll('#hero-linux-download:disabled,#linux-coming-soon:disabled').length,themeHidden:document.querySelector('.theme-control').hidden,comparisonHidden:document.querySelector('.compare-range').hidden,navVisible:getComputedStyle(document.getElementById('site-nav')).display!=='none'})", returnByValue: true });
  assert.deepEqual(result.result.value, { scenes: 26, panels: 0, hiddenFeatures: 0, featureLinks: 8, featureColumns: 2, downloads: 2, linuxDisabled: 2, themeHidden: true, comparisonHidden: true, navVisible: true });
  const staticBrowser=await nojs.webContents.debugger.sendCommand('Runtime.evaluate', {expression:"document.querySelector('#browser-persistent .screenshot-frame').checkVisibility()&&document.querySelector('#browser-editing .chapter-copy').checkVisibility()&&document.querySelector('[data-comparison]').checkVisibility()",returnByValue:true});
  assert.equal(staticBrowser.result.value, true, 'Without JavaScript both Browser panels and the original editing content remain visible');
  const staticBots=await nojs.webContents.debugger.sendCommand('Runtime.evaluate', {expression:"document.querySelectorAll('.bot-art img').length===5&&document.getElementById('motion-toggle')===null&&document.getAnimations().length===0",returnByValue:true});
  assert.equal(staticBots.result.value, true, 'Without JavaScript the bots stay visible and still, with no unusable control');
  const staticHeadline=await nojs.webContents.debugger.sendCommand('Runtime.evaluate',{expression:"document.getElementById('hero-title').dataset.headlineState==='settled'&&[...document.querySelectorAll('.headline-word,.headline-pixel')].every(e=>getComputedStyle(e).opacity==='1'&&getComputedStyle(e).transform==='none'&&getComputedStyle(e).filter==='none')",returnByValue:true});
  assert.equal(staticHeadline.result.value,true,'No-JS headline and restored accents are fully visible and still');
  const staticQuestions=await nojs.webContents.debugger.sendCommand('Runtime.evaluate',{expression:"(()=>{const items=document.querySelectorAll('#questions details');if(items.length!==5||[...items].some(d=>d.open))return false;items[4].querySelector('summary').click();return items[4].open&&items[4].querySelector('p').checkVisibility()})()",returnByValue:true});
  assert.equal(staticQuestions.result.value,true,'Native questions open without page JavaScript');
  assert.deepEqual(rendererErrors, []);
  nojs.destroy(); win.destroy(); await new Promise(resolve => server.close(resolve));
  console.log('PASS: academic Lato typography, neutral palette with subtle brand-sage accents, narrow centered page, circular project mark, regular-weight two-line headline, one-shot underline and avatar-colored accents beneath teammates, no blur, unchanged accessible heading, immediate reduced-motion/no-JS headline, five native layered avatars, original accessories, subtle stepped gestures and blinks, DocFoo Genie face and panel-specific placement, no pause UI, offscreen suspension, live reduced motion, safe avatar/tab placement at ten widths, selectable horizontal feature tabs, horizontal keyboard navigation, titled sections with responsive spacing, deep links and browser history, two-column mobile feature grid with real touch and keyboard selection, synchronized native scrolling with no pinned feature menu or selection-triggered repositioning, compact combined setup/download section, equal-size Linux/Windows cards, aligned peer headings, actual monochrome Tux logo, disabled AppImage download, print fallback, teammates-first order, uniform centered captures across every feature gallery panel, native/saved themes, 26 scenes, seven keyboard galleries, Persistent browser Maps and editing panels, before/after slider, Telegram illustration, original-image dialog, 10 widths, mobile navigation, reduced motion, all assets, blocked storage, and no-JS content.');
  app.exit(0);
}).catch(error => { console.error(error); server?.close(); app.exit(1); });
