import type { BrowserWindow } from 'electron';
import type { AppView } from '../../shared/contracts/ipc.js';
import type { Engine } from '../agents/engine.js';
import type { Store } from '../storage/store.js';

export async function prepareReadingControlsSmoke(engine: Engine, store: Store): Promise<void> {
  await engine.activate(store.data.activeBotId);
  const host = await engine.getHost(store.data.activeBotId), timestamp = Date.now() - 5000;
  const query = { role: 'user' as const, content: 'Use the available reading space.', timestamp };
  const reply = { role: 'assistant' as const, content: [{ type: 'text' as const, text: 'Readable text should reflow into the available space without stretching images or shrinking controls. '.repeat(70) }],
    timestamp: timestamp + 1, api: 'openai-completions' as const, provider: 'openai', model: 'offline-reading-fixture', stopReason: 'stop' as const,
    usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } } };
  host.session.agent.state.messages.push(query, reply); host.session.sessionManager.appendMessage(query); host.session.sessionManager.appendMessage(reply);
  await engine.activate(store.data.activeBotId);
}

export async function readingControlsUiSmoke(win: BrowserWindow, hooks: {
  demo: () => AppView; publish: (view: AppView) => void; shot: (name: string) => Promise<void>;
}) {
  const js = <T>(code: string): Promise<T> => win.webContents.executeJavaScript(code);
  const delay = () => new Promise(resolve => setTimeout(resolve, 100));
  const check = async (name: string, code: string) => { if (!await js<boolean>(code)) throw new Error(`Reading controls UI check failed: ${name}`); };
  const wait = async (code: string) => { for (let i = 0; i < 60; i++) { if (await js<boolean>(code)) return; await delay(); } throw new Error(`Reading controls UI timeout: ${code}`); };
  const original = await js<AppView['data']['appearance']>("window.pikins.action('view').then(v=>v.data.appearance)");
  const [width, height] = win.getSize(), zoom = win.webContents.getZoomFactor();
  const panels = await js<{ team: boolean; space: boolean }>("({team:document.getElementById('toggle-sidebar').getAttribute('aria-expanded')==='true',space:document.getElementById('toggle-panel').getAttribute('aria-expanded')==='true'})");
  const close = () => js("document.querySelector('#modal:not(.hidden) .dialog-header button[aria-label=\"Close dialog\"]')?.click();true");
  const press = (key: string, properties = '') => js(`(()=>{const e=new KeyboardEvent('keydown',{key:'${key}',bubbles:true,cancelable:true,${properties}});(document.activeElement||document.body).dispatchEvent(e);return e.defaultPrevented})()`);
  const wheel = (selector: string, properties = '') => js(`(()=>{const e=new WheelEvent('wheel',{ctrlKey:true,deltaY:-120,bubbles:true,cancelable:true,${properties}});document.querySelector(${JSON.stringify(selector)}).dispatchEvent(e);return e.defaultPrevented})()`);
  const font = async (value: number) => {
    await js(`(()=>{const s=document.getElementById('font-slider');s.value='${value}';s.dispatchEvent(new Event('input'));s.dispatchEvent(new Event('change'))})()`);
    await wait(`window.pikins.action('view').then(v=>v.data.appearance.chatFontSize===${value})`);
  };
  const fixture = async () => {
    const view = hooks.demo(), selected = view.views.find(item => item.bot.id === view.data.activeBotId)!;
    selected.messages = [{ id: 'reading-width-query', role: 'user', text: 'Use the available reading space.', time: Date.now() - 2000 },
      { id: 'reading-width-reply', role: 'assistant', text: 'Readable text should reflow into the available space without stretching images or shrinking controls. '.repeat(70), time: Date.now() - 1000 }];
    hooks.publish(view); await delay();
  };
  const geometry = async () => {
    for (let i = 0; i < 60; i++) {
      const result = await js<{ bubble: number; composer: number; center: number } | null>(`(()=>{const bubble=document.querySelector('[data-timeline-key$=":message:reading-width-reply"] .bubble');return bubble?{bubble:bubble.getBoundingClientRect().width,composer:document.querySelector('.composer').getBoundingClientRect().width,center:document.querySelector('.center').clientWidth}:null})()`);
      if (result) return result;
      await fixture();
    }
    throw new Error('Reading width fixture was replaced before geometry could be sampled.');
  };
  try {
    await close();
    await js(`window.pikins.action('settings:appearance',${JSON.stringify({ ...original, chatFontSize: 16, chatWidth: 'adaptive' })})`);
    await wait("document.documentElement.dataset.chatWidth==='adaptive'");
    await js("if(document.getElementById('toggle-sidebar').getAttribute('aria-expanded')!=='true')document.getElementById('toggle-sidebar').click();if(document.getElementById('toggle-panel').getAttribute('aria-expanded')==='true')document.getElementById('toggle-panel').click();true");
    await font(16);
    for (const selector of ['#message', '#search', '#font-slider', '#thinking']) {
      await js(`document.querySelector('${selector}').focus();true`); await press('c'); await press('s');
      await check('editing and selection controls never toggle', "document.getElementById('toggle-sidebar').getAttribute('aria-expanded')==='true'&&document.getElementById('toggle-panel').getAttribute('aria-expanded')==='false'");
    }
    await js("(()=>{const editor=document.createElement('div');editor.id='reading-editable';editor.contentEditable='true';editor.innerHTML='<span tabindex=\"0\">Keep this text</span>';document.body.append(editor);editor.firstElementChild.focus();return true})()");
    await press('c'); await press('s');
    await check('nested contenteditable is protected', "document.getElementById('toggle-sidebar').getAttribute('aria-expanded')==='true'&&document.getElementById('toggle-panel').getAttribute('aria-expanded')==='false'");
    await js("document.getElementById('reading-editable').remove();document.getElementById('edit-bot').focus();true");
    await press('c');
    await check('C works from ordinary buttons and keeps window controls reachable', "document.getElementById('sidebar').classList.contains('hidden')&&document.getElementById('chat-window-controls').contains(document.getElementById('window-controls'))&&document.activeElement.id==='toggle-sidebar'");
    for (const property of ['repeat:true', 'isComposing:true', 'ctrlKey:true', 'altKey:true', 'metaKey:true', 'shiftKey:true']) await press('c', property);
    await check('holding/modifying C does not toggle again', "document.getElementById('toggle-sidebar').getAttribute('aria-expanded')==='false'");
    await press('C'); await press('s');
    await check('S opens bot space', "document.getElementById('toggle-panel').getAttribute('aria-expanded')==='true'&&!document.getElementById('sidepanel').classList.contains('hidden')");
    await js("document.getElementById('hide-panel').focus();true"); await press('s');
    await check('S closes bot space without leaving focus in hidden content', "document.getElementById('toggle-panel').getAttribute('aria-expanded')==='false'&&document.activeElement.id==='toggle-panel'");
    await js("document.getElementById('more-options').click();document.activeElement?.blur();true"); await press('c'); await press('s');
    await check('response popover blocks C/S', "document.getElementById('toggle-sidebar').getAttribute('aria-expanded')==='true'&&document.getElementById('toggle-panel').getAttribute('aria-expanded')==='false'");
    await js("document.getElementById('more-options').click();true");
    for (const selector of ['body', '#transcript', '#sidebar', '#message', '#font-slider']) {
      if (!await wheel(selector)) throw new Error('Ctrl+wheel was not consumed over ' + selector);
    }
    await wait("window.pikins.action('view').then(v=>v.data.appearance.chatFontSize===21)");
    await check('wheel synchronizes preview, output, accessible value and composer', "document.getElementById('font-value').textContent==='21'&&document.getElementById('font-slider').getAttribute('aria-valuetext')==='21 pixels'&&getComputedStyle(document.getElementById('message')).fontSize==='21px'");
    await wheel('#transcript', 'deltaY:120'); await wait("window.pikins.action('view').then(v=>v.data.appearance.chatFontSize===20)");
    for (const property of ['ctrlKey:false', 'altKey:true', 'metaKey:true', 'shiftKey:true', 'deltaY:0,deltaX:120']) {
      if (await wheel('#transcript', property)) throw new Error('Ordinary/modified scrolling was consumed.');
    }
    await font(40); await wheel('#transcript'); await check('upper limit is 40', "document.getElementById('font-slider').value==='40'");
    await font(14); await wheel('#transcript', 'deltaY:120'); await check('lower limit is still 14', "document.getElementById('font-slider').value==='14'");
    win.show(); win.focus(); win.webContents.focus(); await delay();
    const point = await js<{ x: number; y: number }>("(()=>{const r=document.getElementById('transcript').getBoundingClientRect();return {x:Math.round(r.x+r.width/2),y:Math.round(r.y+r.height/2)}})()");
    const ownedDebugger = !win.webContents.debugger.isAttached();
    if (ownedDebugger) win.webContents.debugger.attach('1.3');
    try {
      await win.webContents.debugger.sendCommand('Input.dispatchMouseEvent', { type: 'mouseWheel', ...point, deltaX: 0, deltaY: -120, modifiers: 2 });
      await wait("document.getElementById('font-slider').value==='15'");
      if (win.webContents.getZoomFactor() !== zoom) throw new Error('Ctrl+wheel changed page zoom.');
    } finally { if (ownedDebugger) win.webContents.debugger.detach(); }

    win.setSize(1600, 900); await delay(); await font(40); await fixture();
    await js("document.getElementById('toggle-panel').click();true"); await fixture(); const both = await geometry();
    await js("document.getElementById('toggle-sidebar').click();true"); await fixture(); const one = await geometry();
    await js("document.getElementById('toggle-panel').click();true"); await fixture(); const neither = await geometry();
    if (!(both.composer < one.composer && one.composer < neither.composer && Math.abs(neither.bubble - neither.composer) < 2 && neither.composer >= neither.center - 42)) throw new Error(`Large-text bubbles/composer did not reclaim collapsed sidebar space: ${JSON.stringify({ both, one, neither })}`);
    await hooks.shot('reading-adaptive-40-collapsed');
    await font(16); await fixture(); const adaptive = await geometry();
    if (!(adaptive.composer < adaptive.center - 100 && Math.abs(adaptive.bubble - adaptive.composer) < 2)) throw new Error('Adaptive small-text column lost its reading cap.');
    await js("document.getElementById('settings').click();document.activeElement?.blur();true"); await press('c'); await press('s');
    await check('settings dialog blocks C/S', "document.getElementById('toggle-sidebar').getAttribute('aria-expanded')==='false'&&document.getElementById('toggle-panel').getAttribute('aria-expanded')==='false'");
    await wheel('.settings-dialog .dialog-body'); await wait("window.pikins.action('view').then(v=>v.data.appearance.chatFontSize===17)");
    await js("document.getElementById('appearance-chat-width').value='full';document.getElementById('appearance-chat-width').dispatchEvent(new Event('change'));true");
    await wait("window.pikins.action('view').then(v=>v.data.appearance.chatWidth==='full'&&document.documentElement.dataset.chatWidth==='full')");
    await close(); await fixture(); const full = await geometry();
    if (!(full.composer > adaptive.composer + 100 && full.composer >= full.center - 42 && Math.abs(full.bubble - full.composer) < 2)) throw new Error('Saved Full width option did not fill the chat.');
    await hooks.shot('reading-full-width-17-collapsed');
    win.setSize(900, 590); await delay(); await font(40); await fixture();
    await check('40 px narrow chat reflows without horizontal overflow', "['.transcript','.composer','.message.assistant .bubble'].every(s=>{const n=document.querySelector(s);return n.scrollWidth<=n.clientWidth+1})&&document.querySelector('.composer').getBoundingClientRect().right<=document.querySelector('.center').getBoundingClientRect().right");
    await hooks.shot('reading-full-width-40-narrow');
    return { readingZoom: true, panelHotkeys: true, adaptiveChatWidth: true };
  } finally {
    await close();
    await js(`window.pikins.action('settings:appearance',${JSON.stringify(original)})`);
    await js(`document.getElementById('reading-editable')?.remove();if((document.getElementById('toggle-sidebar').getAttribute('aria-expanded')==='true')!==${panels.team})document.getElementById('toggle-sidebar').click();if((document.getElementById('toggle-panel').getAttribute('aria-expanded')==='true')!==${panels.space})document.getElementById('toggle-panel').click();true`);
    win.setSize(width, height); hooks.publish(hooks.demo()); await delay();
  }
}
