const { app, BrowserWindow } = require('electron');
const { mkdtempSync, mkdirSync, writeFileSync } = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const root = mkdtempSync(path.join(os.tmpdir(), 'pikins-subagent-ui-'));
mkdirSync(path.join(root, 'profile')); app.setPath('userData', path.join(root, 'profile')); app.disableHardwareAcceleration();
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
const watchdog = setTimeout(() => { console.error('Subagent UI check timed out.'); app.exit(1); }, 35000);
app.whenReady().then(async () => {
  const win = new BrowserWindow({ width: 1100, height: 740, show: true, backgroundColor: '#000000', webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false, backgroundThrottling: false } });
  const js = script => win.webContents.executeJavaScript(script);
  async function ready() { for (let i = 0; i < 100; i++) { if (await js('!!window.fixture')) return; await delay(40); } throw new Error('Card fixture did not load.'); }
  async function check(name, script) { if (!await js(script)) throw new Error(`Subagent UI assertion failed: ${name}`); console.log('PIKINS_SUBAGENT_CHECK', name); }
  async function motion(value) { await win.webContents.debugger.sendCommand('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value }] }); }
  async function shot(name) {
    let image, failure;
    for (let attempt = 0; attempt < 4; attempt++) {
      await delay(250);
      try { image = await win.capturePage(); if (!image.isEmpty()) break; } catch (error) { failure = error; }
      try { image = await win.webContents.capturePage(); if (!image.isEmpty()) break; } catch (error) { failure = error; }
    }
    if (!image || image.isEmpty()) { console.warn('PIKINS_SUBAGENT_CAPTURE_UNAVAILABLE', name, String(failure)); return; }
    const file = path.join(root, name + '.png'); writeFileSync(file, image.toPNG()); console.log('PIKINS_SUBAGENT_SHOT', file);
  }
  try {
    await win.loadFile(path.join(__dirname, 'subagent-card-ui.html')); await ready();
    win.webContents.debugger.attach('1.3'); await motion('no-preference');
    await check('compact working row with abstract explore animation', `(()=>{const c=fixture.card.element,s=c.querySelector('summary');return !c.open&&s.textContent.includes('engine.ts')&&!s.textContent.includes('src/main/')&&c.querySelector('.subagent-orbit')&&getComputedStyle(c.querySelector('.subagent-orbit')).animationName==='subagent-orbit'&&s.getAttribute('aria-expanded')==='false'&&c.getBoundingClientRect().height<65})()`);
    await js(`window.__orbit=fixture.card.element.querySelector('.subagent-orbit');window.__transform=getComputedStyle(window.__orbit).transform;fixture.card.update({...fixture.progress})`); await delay(180);
    await check('animation does not restart on progress updates', `window.__orbit===fixture.card.element.querySelector('.subagent-orbit')&&getComputedStyle(window.__orbit).transform!==window.__transform`);
    await shot('subagent-working-collapsed');
    await js(`fixture.card.element.querySelector('summary').click()`); await delay(60);
    await check('clean grouped history without task dump or nested scrolling', `(()=>{const c=fixture.card.element,list=c.querySelector('.subagent-actions');return c.open&&!c.querySelector('.subagent-task')&&c.querySelectorAll('.subagent-action').length===3&&!c.querySelector('.subagent-action-state')&&!c.querySelector('code')&&getComputedStyle(list).overflowY==='visible'})()`);
    await shot('subagent-working-expanded');
    const saved = await js(`(()=>{const p=fixture.finishSubagent(fixture.progress,'completed',undefined,fixture.progress.startedAt+21000);window.__card=fixture.card.element;fixture.card.update(p);return p})()`);
    await check('done is static and repeated actions are grouped', `fixture.card.element===window.__card&&fixture.card.element.open&&fixture.card.element.querySelector('.subagent-status').textContent==='Done'&&!fixture.card.element.querySelector('.subagent-orbit')&&!fixture.card.element.querySelector('.subagent-spinner')&&fixture.card.element.querySelector('.subagent-action-count').textContent==='×2'`);
    await shot('subagent-completed-expanded');
    const reloaded = new Promise(resolve => win.webContents.once('did-finish-load', resolve)); win.webContents.reloadIgnoringCache(); await reloaded; await ready(); await js(`fixture.card.update(${JSON.stringify(saved)})`);
    await check('completed history restores collapsed', `!fixture.card.element.open&&fixture.card.element.dataset.state==='completed'`);
    await js(`document.documentElement.dataset.theme='light'`); await shot('subagent-completed-light');
    await js(`document.documentElement.dataset.theme='dark';const raw='ls -l girl-with-flower.html && wc -l girl-with-flower.html && grep -nE LONG_PRIVATE_COMMAND girl-with-flower.html';const p={...fixture.progress,id:'visual-work',agent:'work',task:'Create a flower webpage\\nFULL_TASK_DUMP_MUST_NOT_APPEAR',actions:[{id:'shell-1',...fixture.describeSubagentAction('run_shell',{command:raw}),state:'completed',startedAt:Date.now()-2000},{id:'shell-2',...fixture.describeSubagentAction('run_shell',{command:raw}),state:'running',startedAt:Date.now()-1000}]};window.__work=p;window.__second=new fixture.SubagentCard(true);window.__second.update(p);fixture.root.append(window.__second.element)`);
    await check('work uses animated abstract tiles and never displays commands', `(()=>{const c=window.__second.element,t=c.querySelector('.subagent-tiles i');return !!t&&getComputedStyle(t).animationName==='subagent-assemble'&&!c.textContent.includes('LONG_PRIVATE_COMMAND')&&!c.textContent.includes('FULL_TASK_DUMP')&&!c.querySelector('code')})()`);
    await shot('subagent-work-animated');
    await motion('reduce'); await delay(60);
    await check('reduced motion is respected', `getComputedStyle(window.__second.element.querySelector('.subagent-tiles i')).animationName==='none'`); await motion('no-preference');
    await js(`window.__second.update(fixture.finishSubagent(window.__work,'failed','Private raw error details'))`);
    await check('failed has no working animation or raw error dump', `window.__second.element.querySelector('.subagent-status').textContent==='Failed'&&!window.__second.element.querySelector('.subagent-tiles')&&!window.__second.element.textContent.includes('Private raw error details')`);
    await js(`window.__second.update(fixture.finishSubagent(window.__work,'stopped','Stopped by the user.'))`);
    await check('stopped is distinct from done', `window.__second.element.querySelector('.subagent-status').textContent==='Stopped'`);
    await js(`fixture.card.update({...${JSON.stringify(saved)},task:'<img data-danger src=x onerror=alert(1)>',actions:[{...${JSON.stringify(saved.actions[0])},detail:'very-long-path/'.repeat(60)+'file.ts'}]});fixture.card.element.querySelector('summary').click();document.documentElement.style.setProperty('--chat-font-size','32px')`);
    win.setSize(480, 700); await delay(100);
    await check('utility type stays compact, responsive and text-only', `(()=>{const c=fixture.card.element;return !document.querySelector('[data-danger]')&&c.scrollWidth<=c.clientWidth+1&&parseFloat(getComputedStyle(c).fontSize)===13&&!c.textContent.includes('very-long-path/')})()`);
    console.log('PIKINS_SUBAGENT_UI_READY', JSON.stringify({ clean: true, grouped: true, abstractAnimations: true, noCommands: true, reducedMotion: true, restored: true, responsive: true }));
    clearTimeout(watchdog); win.destroy(); app.quit();
  } catch (error) { console.error(error); clearTimeout(watchdog); win.destroy(); app.exit(1); }
});
