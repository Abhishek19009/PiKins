import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import path from 'node:path';
import type { BrowserWindow, WebContents } from 'electron';
import type { AppView } from '../../shared/contracts/ipc.js';

export async function browserCommentSizingUiSmoke(win: BrowserWindow, page: WebContents, root: string, hooks: {
  view: () => AppView; publish: (view: AppView) => void;
}): Promise<void> {
  const js = async <T>(code: string): Promise<T> => {
    try { return await win.webContents.executeJavaScript(code) as T; }
    catch (error) { throw new Error(`Browser comment sizing script failed: ${code}`, { cause: error }); }
  };
  const delay = () => new Promise(resolve => setTimeout(resolve, 60));
  const until = async (code: string) => { for (let i = 0; i < 70; i++) { if (await js<boolean>(code)) return; await delay(); } throw new Error(`Browser comment sizing timeout: ${code}`); };
  const original = { ...hooks.view().data.appearance }, [width, height] = win.getSize(), appZoom = win.webContents.getZoomFactor(), pageZoom = page.getZoomFactor();
  const previewFont = await page.executeJavaScript('getComputedStyle(document.body).fontSize');
  const font = async (size: number) => {
    await js(`(()=>{const slider=document.getElementById('font-slider');slider.value='${size}';slider.dispatchEvent(new Event('input'));slider.dispatchEvent(new Event('change'));return true})()`);
    await until(`window.pikins.action('view').then(view=>view.data.appearance.chatFontSize===${size})`);
  };
  const paint = async () => {
    const view = structuredClone(hooks.view()), browser = view.browser!, annotations = browser.annotations!, bot = view.views.find(item => item.bot.id === browser.botId)!;
    assert.ok(annotations.comments.length, 'Font checks need a real saved comment.');
    const rootId = 'browser-font-fixture-root', now = Date.now();
    bot.busy = true;
    annotations.selection = [annotations.comments[0]!.targets[0]!];
    annotations.progress = { id: 'font-progress', rootId, taskId: 'font-task', state: 'running', startedAt: now, activity: 'Reading the file', reply: 'A readable **bot update** with `inline code`.\n\n```text\nReadable code details\n```' };
    view.data.approvals.push({ id: 'font-approval', botId: browser.botId, rootId, tool: 'write_file', description: 'Update the selected page using your comments.', args: '{"path":"preview.html","content":"Larger readable text"}', status: 'pending', createdAt: now, expiresAt: now + 60_000 });
    bot.qna = [{ id: 'font-question', botId: browser.botId, rootId, status: 'pending', createdAt: now, questions: [{ id: 'choice', label: 'Page style', prompt: 'Which style should this page use?', recommended: 'simple', options: [{ value: 'simple', label: 'Simple layout', description: 'Keep the page readable.' }, { value: 'detailed', label: 'Detailed layout' }] }] }];
    hooks.publish(view);
    await until("!!document.querySelector('#annotation-questions .qna-option-description')&&!!document.querySelector('#annotation-approvals .primary')&&!!document.querySelector('#annotation-response pre code')");
  };
  const checkSize = async (size: number) => {
    const detail = 16;
    assert.equal(await js<boolean>("['#annotation-panel','#annotation-comment','.annotation-card p','#annotation-progress-title','#annotation-progress-status','#annotation-response .markdown','#annotation-questions .qna-prompt'].every(selector=>getComputedStyle(document.querySelector(selector)).fontSize==='18px')"), true, `Sidebar text must stay at 18px when chat is ${size}px.`);
    assert.equal(await js<boolean>(`['.annotation-instructions','#annotation-hint','.annotation-target>span','.annotation-card strong','.annotation-components','#annotation-save','#annotation-send','.annotation-approval pre','.annotation-approval .primary','#annotation-response pre code','#annotation-questions .qna-hint','#annotation-questions .qna-option-description','#annotation-questions .qna-footer button'].every(selector=>getComputedStyle(document.querySelector(selector)).fontSize==='${detail}px')`), true, `Supporting text must stay at 16px when chat is ${size}px.`);
    assert.equal(await js<boolean>("window.__browserFontInput===document.getElementById('annotation-comment')&&window.__browserFontInput.value===window.__browserFontDraft&&window.__browserFontInput.selectionStart===4&&window.__browserFontInput.selectionEnd===8"), true, 'Sizing must not replace the editor or discard its draft/selection.');
  };
  const checkLayout = async () => {
    assert.equal(await js<boolean>("['#annotation-panel','.annotation-card','.annotation-progress','#annotation-questions .qna-card','.annotation-editor-actions','.annotation-card-actions'].every(selector=>[...document.querySelectorAll(selector)].every(node=>node.scrollWidth<=node.clientWidth+1))"), true, 'Large sidebar text must reflow without horizontal clipping.');
    assert.deepEqual(await js("(()=>{const panel=document.getElementById('annotation-panel'),bounds=panel.getBoundingClientRect();return [...panel.querySelectorAll('button,textarea')].filter(node=>node.getClientRects().length).flatMap(node=>{const r=node.getBoundingClientRect();return r.left>=bounds.left&&r.right<=bounds.right+1?[]:[{id:node.id,className:node.className,text:node.textContent,font:getComputedStyle(node).fontSize,left:r.left,right:r.right,panelLeft:bounds.left,panelRight:bounds.right}];});})()"), [], 'Sidebar controls must stay within its width.');
    await js("(()=>{const panel=document.getElementById('annotation-panel');panel.scrollTop=panel.scrollHeight;return true})()"); await delay();
    assert.equal(await js<boolean>("(()=>{const panel=document.getElementById('annotation-panel').getBoundingClientRect(),send=document.getElementById('annotation-send').getBoundingClientRect(),comments=document.getElementById('annotation-comments').getBoundingClientRect();return send.height>0&&send.top>=panel.top&&send.bottom<=panel.bottom+1&&send.top>=comments.bottom;})()"), true, 'Send must remain reachable by scrolling, without overlaying comments or the editor.');
  };
  const shot = async (name: string) => {
    try {
      const rect = await js<Electron.Rectangle>("(()=>{const r=document.getElementById('annotation-panel').getBoundingClientRect();return {x:Math.floor(r.x),y:Math.floor(r.y),width:Math.ceil(r.width),height:Math.ceil(r.height)}})()");
      const image = await win.webContents.capturePage(rect);
      if (!image.isEmpty()) { const file = path.join(root, `${name}.png`); writeFileSync(file, image.toPNG()); console.log('PIKINS_BROWSER_WORKSPACE_SHOT', file); }
    } catch {  }
  };
  try {
    await js("window.__browserFontInput=document.getElementById('annotation-comment');window.__browserFontDraft=window.__browserFontInput.value;window.__browserFontInput.focus();window.__browserFontInput.setSelectionRange(4,8);true");
    for (const size of [14, 16, 24, 40]) { await font(size); await paint(); await checkSize(size); await checkLayout(); }
    await font(16); await paint();
    assert.equal(await js<boolean>("(()=>{const e=new WheelEvent('wheel',{ctrlKey:true,deltaY:-120,bubbles:true,cancelable:true});document.getElementById('annotation-comment').dispatchEvent(e);return e.defaultPrevented;})()"), true, 'Ctrl+wheel must retain chat sizing without changing the fixed sidebar.');
    await until("window.pikins.action('view').then(view=>view.data.appearance.chatFontSize===17)"); await paint(); await checkSize(17);
    assert.equal(await js<boolean>("(()=>{const e=new WheelEvent('wheel',{deltaY:120,bubbles:true,cancelable:true});document.getElementById('annotation-panel').dispatchEvent(e);return !e.defaultPrevented&&document.getElementById('font-slider').value==='17';})()"), true, 'Normal sidebar scrolling must not change text size.');
    win.setSize(900, 590); await delay(); await font(40); await paint(); await checkSize(40); await checkLayout(); await shot('browser-comments-fixed18-narrow');
    assert.equal(win.webContents.getZoomFactor(), appZoom); assert.equal(page.getZoomFactor(), pageZoom);
    assert.equal(await page.executeJavaScript('getComputedStyle(document.body).fontSize'), previewFont, 'App text sizing must not resize previewed HTML.');
    win.setSize(width, height); await font(16); await delay(); hooks.publish(hooks.view()); await delay();
    await js("document.getElementById('annotation-panel').scrollTop=0;true"); await shot('browser-comments-fixed18');
  } finally {
    await js(`window.pikins.action('settings:appearance',${JSON.stringify(original)})`);
    win.setSize(width, height); hooks.publish(hooks.view());
    await js("delete window.__browserFontInput;delete window.__browserFontDraft;true");
  }
}
