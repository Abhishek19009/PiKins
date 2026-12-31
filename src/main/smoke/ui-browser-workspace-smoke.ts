import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import type { BrowserWindow, WebContents } from 'electron';
import type { Engine } from '../agents/engine.js';
import { createBot, type Store } from '../storage/store.js';
import type { AppView } from '../../shared/contracts/ipc.js';
import { browserCommentSizingUiSmoke } from './ui-browser-comment-sizing-smoke.js';

export async function browserWorkspaceUiSmoke(engine: Engine, store: Store, win: BrowserWindow, root: string, hooks: {
  action: (name: string, payload?: unknown) => Promise<unknown>; publish: (view: AppView) => void;
}) {
  const active = store.data.activeBotId, bot = createBot('HTML editor'), peer = createBot('Other HTML editor');
  const workspace = path.join(root, 'annotation project #1 %'); mkdirSync(workspace);
  const file = path.join(workspace, 'preview #1 %.html'), other = path.join(workspace, 'second.html');
  const source = '<!doctype html><meta http-equiv="Content-Security-Policy" content="default-src \'self\'; script-src \'self\'; style-src \'self\'"><title>Annotated preview</title><link rel="stylesheet" href="styles.css"><script src="page.js" defer></script><section id="hero"><h1 id="headline">Original heading</h1></section><button id="cta">Original button</button><a id="link" href="second.html">Navigate elsewhere</a><iframe id="embedded" src="second.html"></iframe>';
  writeFileSync(file, source); writeFileSync(other, '<title>Second preview</title><h1 id="second">Second document</h1>');
  writeFileSync(path.join(workspace, 'styles.css'), 'body{font:18px system-ui;padding:30px}#hero{padding:20px;border:1px solid #ccc}button,a{display:block;margin-top:24px;padding:15px}iframe{display:block;width:200px;height:80px;margin-top:20px}');
  writeFileSync(path.join(workspace, 'page.js'), 'window.pageClicks=0;document.getElementById("cta").onclick=()=>window.pageClicks++;');
  bot.workspace = peer.workspace = workspace; bot.modelKey = peer.modelKey = 'openai/gpt-4o-mini'; peer.browserUrl = 'about:blank';
  await store.transaction(() => { store.data.bots.push(bot, peer); });
  const delay = () => new Promise(resolve => setTimeout(resolve, 70));
  const js = async <T>(code: string): Promise<T> => {
    try { return await win.webContents.executeJavaScript(code) as T; }
    catch (failure) { throw new Error(`Browser workspace chrome script failed: ${code.slice(0, 250)}`, { cause: failure }); }
  };
  const until = async (name: string, predicate: () => boolean | Promise<boolean>) => {
    if (process.env.PIKINS_BROWSER_WORKSPACE_DEBUG === '1') console.log('PIKINS_BROWSER_WORKSPACE_CHECK', name);
    for (let i = 0; i < 150; i++) { if (await predicate()) return; await delay(); }
    const chrome = await js("({modal:document.getElementById('modal').className,confirmation:!!document.getElementById('app-confirmation'),options:document.getElementById('response-options').className,panel:document.getElementById('sidepanel').className,toast:document.getElementById('toast').textContent})");
    throw new Error(`Browser workspace smoke timed out: ${name}; ${JSON.stringify({ browser: engine.snapshot().browser, chrome })}`);
  };
  const ui = (name: string, code: string) => until(name, () => js<boolean>(code));
  const publish = async () => { hooks.publish(engine.snapshot()); await delay(); };
  const runtime = engine.getRuntime()!; await runtime.setRuntimeApiKey('openai', 'offline-browser-workspace-fixture'); await engine.refreshModels(false, false, ['openai']);
  let originalPrompt: Awaited<ReturnType<Engine['getHost']>>['session']['prompt'] | undefined;
  let host: Awaited<ReturnType<Engine['getHost']>> | undefined;
  try {
    await hooks.action('activate', { botId: bot.id });
    await hooks.action('browser:navigate', { botId: bot.id, url: file });
    const browser = engine.browser(bot.id), first = browser.getActiveId();
    await until('local HTML metadata', () => !!browser.getAnnotations()?.available); await publish();
    await js("document.getElementById('toggle-panel').click()");
    await until('local HTML overview attached', () => browser.visible);
    await ui('local preview is visualized', "document.getElementById('side-screen').classList.contains('screen-live')&&!document.getElementById('browser-tabs').classList.contains('hidden')");
    await js("document.getElementById('screen-expand').click()");
    await ui('expanded browser', "document.getElementById('sidepanel').classList.contains('browser-theater')");
    await js("document.querySelector('.browser-tab-new').click()"); await until('second tab created', () => browser.getTabs().length === 2);
    const second = browser.getActiveId(); await hooks.action('browser:navigate', { botId: bot.id, url: other });
    await until('second HTML ready', () => !!browser.getAnnotations()?.available); await publish();
    await js(`document.querySelector('[data-tab-id="${first}"]').click()`); await until('tab switched', () => browser.getActiveId() === first);
    await ui('active tab aria', `document.querySelector('[data-tab-id="${first}"]').getAttribute('aria-selected')==='true'&&document.querySelectorAll('[role=tab]').length===2`);
    await js("document.getElementById('annotation-toggle').click()");
    await ui('comments sidebar', "!document.getElementById('annotation-panel').classList.contains('hidden')");
    const wc = browser.getWebContents(first)!;
    await until('isolated picker mounted under strict CSP', () => wc.executeJavaScript("!!document.querySelector('[data-pikins-annotation-overlay]')"));
    assert.equal(await wc.executeJavaScript("typeof window.pikins==='undefined'&&typeof require==='undefined'&&typeof ipcRenderer==='undefined'"), true);
    const click = async (contents: WebContents, selector: string, shift = false) => {
      win.focus(); contents.focus(); await delay();
      const painted = () => contents.executeJavaScript('new Promise(resolve=>{const timer=setTimeout(()=>resolve(true),250);requestAnimationFrame(()=>requestAnimationFrame(()=>{clearTimeout(timer);resolve(true)}))})');
      await contents.executeJavaScript(`document.querySelector(${JSON.stringify(selector)}).scrollIntoView({block:'center',inline:'nearest',behavior:'instant'});true`);
      await painted();
      const point = await contents.executeJavaScript(`(()=>{const rect=document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect();return {x:Math.round(rect.x+rect.width/2),y:Math.round(rect.y+rect.height/2)}})()`);
      const attached = contents.debugger.isAttached(); if (!attached) contents.debugger.attach('1.3');
      try {
        await contents.debugger.sendCommand('Input.dispatchMouseEvent', { type: 'mouseMoved', ...point, modifiers: shift ? 8 : 0 });
        await painted();
        await contents.debugger.sendCommand('Input.dispatchMouseEvent', { type: 'mousePressed', ...point, button: 'left', buttons: 1, clickCount: 1, modifiers: shift ? 8 : 0 });
        await contents.debugger.sendCommand('Input.dispatchMouseEvent', { type: 'mouseReleased', ...point, button: 'left', buttons: 0, clickCount: 1, modifiers: shift ? 8 : 0 });
      } finally { if (!attached && contents.debugger.isAttached()) contents.debugger.detach(); }
      await delay(); await publish();
    };
    const type = async (text: string) => js(`(()=>{const input=document.getElementById('annotation-comment');input.value=${JSON.stringify(text)};input.dispatchEvent(new Event('input'));return true})()`);
    const request = () => ({ botId: bot.id, tabId: browser.getActiveId(), documentId: browser.getAnnotations()!.documentId });
    await wc.executeJavaScript("document.getElementById('headline').dispatchEvent(new MouseEvent('click',{bubbles:true}));true");
    assert.equal(browser.getAnnotations()?.selection.length, 0);
    await click(wc, '#headline'); await until('select component', () => browser.getAnnotations()?.selection[0]?.selector === '#headline');
    await js("document.querySelector('.annotation-parent').click()"); await until('select parent', () => browser.getAnnotations()?.selection[0]?.selector === '#hero');
    await click(wc, '#cta'); await until('multiple components', () => browser.getAnnotations()?.selection.length === 2);
    assert.equal(await wc.executeJavaScript('window.pageClicks'), 0);
    await click(wc, '#cta'); await until('click deselects an area', () => browser.getAnnotations()?.selection.length === 1);
    await click(wc, '#cta'); await until('re-add component', () => browser.getAnnotations()?.selection.length === 2);
    await type('Change heading and button together.'); await js("document.getElementById('annotation-save').click()");
    await until('comment queued', () => browser.getAnnotations()?.comments.length === 1);
    assert.deepEqual(browser.getAnnotations()!.comments[0]!.targets.map(target => target.selector), ['#hero', '#cta']);
    await click(wc, '#embedded'); await until('select embedded frame as a component', () => browser.getAnnotations()?.selection[0]?.selector === '#embedded');
    await click(wc, '#embedded'); await until('click clears selection', () => browser.getAnnotations()?.selection.length === 0);
    await click(wc, '#link'); await until('link selected without navigation', () => browser.getAnnotations()?.selection[0]?.selector === '#link');
    assert.equal(wc.getURL(), pathToFileURL(file).href);
    await type('An extra comment to remove'); await js("document.getElementById('annotation-save').click()");
    await until('second comment queued', () => browser.getAnnotations()?.comments.length === 2); await publish();
    await js("document.querySelectorAll('.annotation-card-actions')[1].lastElementChild.click()"); await until('remove comment', () => browser.getAnnotations()?.comments.length === 1);
    await type('Keep this unsubmitted text across tabs and reloads.');
    await js(`document.querySelector('[data-tab-id="${second}"]').click()`); await until('other tab active', () => browser.getActiveId() === second);
    assert.equal(browser.getAnnotations()?.comments.length, 0);
    await js(`document.querySelector('[data-tab-id="${first}"]').click()`); await until('original tab active', () => browser.getActiveId() === first);
    await ui('typed draft restored', "document.getElementById('annotation-comment').value==='Keep this unsubmitted text across tabs and reloads.'");
    await browser.reloadAndWait(); await until('reload metadata', () => !!browser.getAnnotations()?.available); await publish();
    assert.equal(browser.getAnnotations()?.comments.length, 1);
    await ui('typed draft survived reload', "document.getElementById('annotation-comment').value==='Keep this unsubmitted text across tabs and reloads.'");
    await browserCommentSizingUiSmoke(win, wc, root, { view: () => engine.snapshot(), publish: hooks.publish });
    assert.equal(readFileSync(file, 'utf8'), source);
    await hooks.action('activate', { botId: peer.id }); await publish();
    await assert.rejects(hooks.action('browser:annotations-send', { botId: bot.id, tabId: first, documentId: 1 }), /owning bot/);
    assert.equal(engine.browser(peer.id).getAnnotations()?.comments.length ?? 0, 0);
    assert.ok(engine.browser(peer.id).getTabs().every(tab => tab.url !== pathToFileURL(file).href));
    await hooks.action('activate', { botId: bot.id }); await publish();
    assert.equal(browser.getAnnotations()?.comments.length, 1);
    await browser.setAnnotationMode(first, browser.getAnnotations()!.documentId, false);
    await wc.executeJavaScript("const secret=document.createElement('input');secret.type='password';secret.id='secret';document.body.append(secret)");
    await assert.rejects(hooks.action('browser:annotations-send', request()), /Unshield/); assert.equal(browser.getAnnotations()?.comments.length, 1);
    await wc.executeJavaScript("document.getElementById('secret').remove()"); browser.setPrivate(first, false);
    browser.setAgentPaused(true); await assert.rejects(hooks.action('browser:annotations-send', request()), /Resume/); browser.setAgentPaused(false);
    await publish(); await type('');

    host = await engine.getHost(bot.id); originalPrompt = host.session.prompt;
    let fail = true, received = '';
    host.session.prompt = async text => {
      received = text;
      const user = { role: 'user' as const, content: text, timestamp: Date.now() }; host!.session.sessionManager.appendMessage(user); host!.session.agent.state.messages.push(user);
      if (fail) { fail = false; throw new Error('Annotation fixture response failed; drafts must remain.'); }
      const write = host!.session.agent.state.tools.find(tool => tool.name === 'write_file')!;
      const result = await write.execute('annotation-write', { path: path.basename(file), content: source.replace('Original heading', 'Modified heading').replace('Original button', 'Modified button') }, new AbortController().signal, () => {});
      assert.match(result.content.filter(part => part.type === 'text').map(part => 'text' in part ? part.text : '').join(''), /Wrote/);
      const assistant = { role: 'assistant' as const, content: [{ type: 'text' as const, text: 'Updated the original HTML based on your component comments.' }], api: 'openai-completions' as const, provider: 'openai', model: 'smoke-fixture', usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } }, stopReason: 'stop' as const, timestamp: Date.now() };
      host!.session.sessionManager.appendMessage(assistant); host!.session.agent.state.messages.push(assistant);
    };
    await publish(); await ui('send enabled before failure test', "!document.getElementById('annotation-send').disabled");
    await js("document.getElementById('annotation-send').click()");
    await until('failed send restored', () => !engine.isBusy(bot.id) && browser.getAnnotations()?.comments[0]?.sending === false);
    assert.match(received, /Change heading and button together/); assert.match(received, /#hero/); assert.match(received, /#cta/); assert.ok(received.includes(JSON.stringify(file)));
    await publish();
    await js("document.querySelector('.annotation-card-actions').firstElementChild.click()"); await type('Change heading and button together, keeping the file name.');
    await js("document.getElementById('annotation-send').click()");
    await until('write consent requested', () => store.data.approvals.some(item => item.botId === bot.id && item.tool === 'write_file' && item.status === 'pending'));
    await publish(); await ui('send disabled while working', "document.getElementById('annotation-send').disabled&&!document.getElementById('annotation-comment').disabled");
    await assert.rejects(hooks.action('browser:annotations-send', request()), /finish/);
    await ui('progress and permission stay in the sidebar', "document.getElementById('sidepanel').classList.contains('browser-theater')&&!document.getElementById('annotation-progress').classList.contains('hidden')&&!!document.querySelector('#annotation-approvals [data-approval-id]')");
    await until('picker resumes while bot working', () => wc.executeJavaScript("!!document.querySelector('[data-pikins-annotation-overlay]')"));
    await click(wc, '#cta'); await until('new selection while working', () => browser.getAnnotations()?.selection.length === 1);
    await type('A new unsent batch, not part of the ongoing edit.'); await js("document.getElementById('annotation-save').click()");
    await until('new draft while working', () => browser.getAnnotations()?.comments.length === 2);
    const approval = store.data.approvals.find(item => item.botId === bot.id && item.tool === 'write_file' && item.status === 'pending')!;
    await js(`document.querySelector('#annotation-approvals [data-approval-id="${approval.id}"] .primary').click()`);
    await until('bot completed', () => !engine.isBusy(bot.id));
    assert.ok(engine.approvals.permissionsFor(bot.id).tools.includes('write_file'), 'Sidebar approval must remember this action type, not just allow once.');
    await until('original preview refreshed', () => wc.executeJavaScript("document.getElementById('headline').textContent==='Modified heading'"));
    assert.equal(browser.getActiveId(), first); assert.equal(browser.getTabs().length, 2);
    assert.equal(browser.getAnnotations()?.comments.length, 1); assert.match(browser.getAnnotations()!.comments[0]!.comment, /new unsent batch/);
    assert.match(received, /keeping the file name/); assert.doesNotMatch(received, /new unsent batch/);
    assert.match(readFileSync(file, 'utf8'), /Modified button/); assert.doesNotMatch(readFileSync(file, 'utf8'), /pikins-annotation/);
    await publish(); await ui('bot response in chat', "document.getElementById('transcript').textContent.includes('Updated the original HTML')");
    await ui('final feedback visible without leaving the page', "document.getElementById('annotation-progress').dataset.state==='done'&&document.getElementById('annotation-response').textContent.includes('Updated the original HTML')");
    const userMessages=engine.snapshot().views.find(view=>view.bot.id===bot.id)!.messages.filter(message=>message.role==='user');
    assert.ok(userMessages.some(message=>message.text.includes('keeping the file name')));
    assert.ok(userMessages.every(message=>!message.text.includes('pikins-page-comments')&&!message.text.includes('Selected components')&&!message.text.includes('"selector"')));
    await js(`document.querySelector('[data-close-tab="${second}"]').click()`); await until('close individual background tab', () => browser.getTabs().length === 1);
    assert.equal(browser.getActiveId(), first);
    await js(`document.querySelector('[data-close-tab="${first}"]').click()`); await ui('unsent close confirmation', "!!document.getElementById('app-confirmation')");
    await js("document.querySelector('[data-confirmation=cancel]').click()"); await publish(); assert.equal(browser.getTabs().length, 1);
    return { localPreviewUI: true, visibleTabs: true, isolatedPicker: true, multiSelect: true, commentEditing: true,
      draftRetention: true, privacy: true, failureRecovery: true, approvedOriginalEdit: true, previewRefresh: true, busyDrafts: true, commentTextSizing: true };
  } finally {
    if (host && originalPrompt) host.session.prompt = originalPrompt;
    for (const fixture of [bot, peer]) { engine.stop(fixture.id); await engine.prepareBotDeletion(fixture.id); engine.forgetBot(fixture.id); }
    await store.transaction(() => { store.data.bots = store.data.bots.filter(item => item.id !== bot.id && item.id !== peer.id); store.data.activeBotId = active; });
    await engine.activate(active);
  }
}
