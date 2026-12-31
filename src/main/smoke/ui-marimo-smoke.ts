import { dialog, type BrowserWindow, type WebContents } from 'electron';
import { createServer } from 'node:http';
import { existsSync, readFileSync, realpathSync } from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { PythonRuntime } from '../runtime/python-runtime.js';
import type { Engine } from '../agents/engine.js';
import type { Store } from '../storage/store.js';
import type { AppView } from '../../shared/contracts/ipc.js';
import { emptyNotebook } from '../integrations/marimo/marimo.js';
import { notebookValidation } from '../integrations/marimo/marimo-runtime.js';
import { notebookLink } from '../../shared/integrations/marimo/marimo.js';
export async function marimoUiSmoke(engine: Engine, store: Store, win: BrowserWindow, root: string, hooks: { action(name: string, payload?: unknown): Promise<unknown>; publish(view: AppView): void; notebookContents(): WebContents | undefined; notebookVisible(): boolean; live: boolean }) {
  const bounded=<T>(operation:Promise<T>,label:string,ms=15000)=>new Promise<T>((resolve,reject)=>{const timer=setTimeout(()=>reject(new Error(`Marimo smoke operation timed out: ${label}`)),ms);operation.then(value=>{clearTimeout(timer);resolve(value);},error=>{clearTimeout(timer);reject(error);});});
  const js = <T>(code: string) => bounded(win.webContents.executeJavaScript(code) as Promise<T>,'renderer JavaScript'), delay = (ms = 100) => new Promise(resolve => setTimeout(resolve, ms));
  const startedAt=Date.now();
  const wait = async (label: string, check: () => Promise<boolean> | boolean, timeout = 12000) => { console.log('PIKINS_MARIMO_CHECK',Math.round((Date.now()-startedAt)/1000)+'s',label);const end = Date.now() + timeout; while (Date.now() < end) { if (await check()) return; await delay(); } console.error('PIKINS_MARIMO_DIAGNOSTIC',label,engine.marimo.snapshot().phase,engine.marimo.snapshot().error??'');throw new Error(`Marimo smoke timeout: ${label}`); };
  const dom = (code: string) => () => js<boolean>(code);
  const publish = async () => { hooks.publish(engine.snapshot()); await delay(); };
  const originalOpen = dialog.showOpenDialog, originalSave = dialog.showSaveDialog;
  const bot = store.bot(store.data.activeBotId); let stopped = 0;
  if(hooks.live&&process.env.PIKINS_MARIMO_TEST_RUNTIME){
    const cachedRoot=realpathSync(process.env.PIKINS_MARIMO_TEST_RUNTIME),temporary=realpathSync(os.tmpdir());
    if(!cachedRoot.startsWith(temporary+path.sep))throw new Error('Only an isolated temporary test runtime can be reused.');
    const cached=new PythonRuntime(cachedRoot);if(!await cached.hasMarimo())throw new Error('Cached test runtime does not have the pinned package.');
    Object.defineProperties(engine.marimo.python,{directory:{value:cached.directory},executable:{value:cached.executable}});
    engine.marimo.python.installMarimo=async(signal,progress)=>{signal.throwIfAborted();progress('Reusing isolated test runtime; no reinstall');};
  }
  if (!hooks.live) {
    engine.marimo.python.installMarimo = async (_signal, progress) => { progress('Fixture installation progress'); };
    engine.marimo.runtime.check = async () => notebookValidation();
    engine.marimo.runtime.start = async () => {
      const server = createServer((_request, response) => { response.setHeader('Content-Type', 'text/html'); response.end('<!doctype html><html><body><h1>Marimo fixture editor</h1><button id="add-cell">Add cell</button><div id="cells"><textarea>initial cell</textarea></div><script>document.getElementById("add-cell").onclick=()=>document.getElementById("cells").appendChild(document.createElement("textarea"));</script></body></html>'); });
      await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve)); const address = server.address(); const origin = `http://127.0.0.1:${typeof address === 'object' && address ? address.port : 0}`;
      return { origin, editorUrl: origin, execute: async () => 'PAIRING_FIXTURE_OK', stop: async () => { stopped++; await new Promise<void>(resolve => server.close(() => resolve())); } };
    };
  }
  try {
    win.show();win.focus();await delay();
    await js("document.getElementById('plugins').click();true");
    if(await js('!!document.getElementById("marimo-install")'))throw new Error('Marimo is still a standalone card before installation.');
    await js("document.querySelectorAll('.plugin-tabs button')[1].click();document.querySelector('.plugin-search input').value='marimo';document.querySelector('.plugin-search button').click();true");
    await wait('local plugin in common catalogue search', dom("!!document.getElementById('marimo-install')&&document.querySelectorAll('.plugin-tabs button').length===3&&document.querySelectorAll('.plugin-grid .marimo-plugin').length===1"));
    await wait('Marimo logo decoded and visible',dom("(()=>{const img=document.querySelector('.marimo-logo img');return img?.naturalWidth>0&&getComputedStyle(img).opacity==='1'})()"));
    await js("document.getElementById('marimo-install').click();true"); await wait('install confirmation', dom("!!document.getElementById('app-confirmation')")); await js("document.querySelector('[data-confirmation=accept]').click();true");
    await wait('installation', () => {const status=engine.marimo.snapshot();if(status.error&&!status.installing)throw new Error(status.error);return engine.marimo.installed;}, hooks.live ? 3 * 60000 : 12000); await publish();
    if (engine.skills.list().filter(skill => skill.plugin === 'marimo' && skill.installed).length !== 3) throw new Error('Managed skills not installed.');
    await js("document.querySelectorAll('.catalogue-tabs button')[1].click();true");
    await wait('managed read-only originals', dom("(()=>{const cards=[...document.querySelectorAll('.skill-card')];return cards.map(n=>n.dataset.skillName).sort().join(',')==='anywidget-generator,marimo-notebook,marimo-pair'&&cards.every(n=>n.textContent.includes('Marimo-managed')&&n.textContent.includes('Editable copy')&&!n.textContent.includes('Uninstall'))})()"));
    const content = emptyNotebook().replace('    mo.md("# New notebook")', '    from pathlib import Path\n    Path(__file__).with_name("AUTO_EXECUTED.txt").write_text("should not autorun")\n    mo.md("# New notebook")');
    const notebook = await engine.marimo.write({ name: 'Team notebook', content });
    if (!notebook.validation.passed || notebook.validation.executed) throw new Error('Save did not report static-only validation.');
    const checked = await engine.marimo.check(notebook.id); if (!checked.cached || checked.revision !== notebook.revision) throw new Error('Unchanged write was linted twice.');
    await publish();
    const host=await engine.getHost(bot.id),manager=host.session.sessionManager; const now = Date.now();
    manager.appendMessage({ role: 'user', content: `Open ${notebookLink(notebook.id)}`, timestamp: now });
    manager.appendMessage({ role: 'assistant', content: [{ type: 'text', text: `[Team notebook](${notebookLink(notebook.id)})\n\n${notebookLink(notebook.id)}\n\n\`do not decorate ${notebookLink(notebook.id)}\`\n\n[Unsafe](javascript:alert(1))` }], api: 'openai-completions', provider: 'openai', model: 'fixture', usage: { input:0, output:0, cacheRead:0, cacheWrite:0, totalTokens:0, cost:{input:0,output:0,cacheRead:0,cacheWrite:0,total:0} }, stopReason:'stop', timestamp:now+1 });
    bot.sessionFile = manager.getSessionFile()!; await store.save(); await engine.activate(bot.id); await publish();
    await js("document.querySelector('#modal .dialog-header button').click();true");
    await wait('neat safe chat chips', dom("document.querySelectorAll('#transcript .marimo-link').length===3&&[...document.querySelectorAll('#transcript .marimo-link')].every(n=>!!n.querySelector('img'))&&!!document.querySelector('#transcript code')&&!document.querySelector('#transcript a[href^=javascript]')"));
    await js("document.querySelector('#transcript .message.assistant .marimo-link').click();true");
    await wait('isolated editor loaded', () => { const contents = hooks.notebookContents(); return !!contents && !contents.isLoading(); }, 90000);
    const contents = hooks.notebookContents()!, serverOrigin = new URL(contents.getURL()).origin;
    if (contents.session === win.webContents.session || !await contents.executeJavaScript('typeof window.pikins === "undefined" && typeof require === "undefined" && typeof process === "undefined"')) throw new Error('Notebook renderer acquired app authority.');
    await wait('editor UI', () => contents.executeJavaScript(hooks.live ? '!!document.querySelector(".cm-editor")' : '!!document.getElementById("add-cell")'), 60000);
    if (!hooks.live) { await contents.executeJavaScript('document.getElementById("add-cell").click();true'); if (!await contents.executeJavaScript('document.querySelectorAll("textarea").length===2')) throw new Error('Fixture editor interaction failed.'); }
    const marker = path.join(root, 'marimo', 'notebooks', notebook.id, 'AUTO_EXECUTED.txt'); if (existsSync(marker)) throw new Error('Opening executed a cell without consent.');
    const originalRun=engine.run;let pairingRequest='';
    try{engine.run=async(_botId,text)=>{pairingRequest=text;return 'Fixture user pairing request accepted';};await js('document.querySelector(".marimo-pair-bar input").value="Inspect these cells";document.querySelector(".marimo-pair-bar button[type=submit]").click();true');await wait('user pairing request reaches selected bot',()=>pairingRequest.includes(notebook.id)&&pairingRequest.includes('Inspect these cells'));}finally{engine.run=originalRun;}
    const tool = engine.marimo.tools(bot).find(tool => tool.name === 'marimo_execute')!;
    const run = async (code: string, trust=false) => {
      const alreadyTrusted=engine.marimo.snapshot().executionBotIds.includes(bot.id);
      const pending = tool.execute('pair', { id: notebook.id, code }, new AbortController().signal, undefined, {} as never);
      if(!alreadyTrusted){await wait('pending approval', () => store.data.approvals.some(approval => approval.notebookId === notebook.id && approval.status === 'pending')); await publish();
      await wait('approval in popup', dom("!!document.querySelector('.marimo-popup-approvals .marimo-approval')"));
      await js(`document.querySelector('.marimo-popup-approvals [data-approval-decision=${trust?'allow-notebook':'allow'}]').click();true`);}
      const result = await bounded(pending,'approved notebook execution',30000);
      if ((result as { isError?: boolean }).isError) throw new Error(result.content.map(part => part.type === 'text' ? part.text : '').join('\n')); return result;
    };
    const help = await run('import marimo._code_mode as cm; help(cm)',true);
    if (hooks.live && !help.content.some(part => part.type === 'text' && part.text.includes('get_context'))) throw new Error('Real Marimo code-mode help failed.');
    if (hooks.live) {
      await run('import marimo._code_mode as cm\nasync with cm.get_context() as ctx:\n    cid = ctx.create_cell("live_value = 42", hide_code=False)\n    ctx.run_cell(cid)\n    print("LIVE_PAIRING_OK")');
      await wait('live cell saved to Python artifact', () => engine.marimo.read(notebook.id).content.includes('live_value = 42'), 20000);
      if (existsSync(marker)) throw new Error('Unrelated initial cells autoran during pairing.');
    }
    const epoch=engine.marimo.snapshot().activeRequestId;
    await contents.executeJavaScript('window.__marimoRestoreMarker="retained";true');
    await js('document.querySelector("#modal .dialog-header button").click();true');
    await wait('minimize preserves runtime and frees the app',async()=>!hooks.notebookVisible()&&await js<boolean>('document.getElementById("modal").classList.contains("hidden")&&!document.getElementById("marimo-running").classList.contains("hidden")'));
    if(engine.marimo.snapshot().activeNotebookId!==notebook.id||engine.marimo.snapshot().activeRequestId!==epoch||hooks.notebookContents()!==contents)throw new Error('Minimize destroyed notebook state.');
    if(!await js('(()=>{const input=document.getElementById("message");input.value="Background draft";input.focus();return !input.disabled&&document.activeElement===input;})()'))throw new Error('Main app remained blocked.');
    await run('print("BACKGROUND_PAIRING_OK")');
    await js('document.querySelector("#marimo-running [data-marimo-revoke]").click();true');await wait('revoke is available while minimized',()=>engine.marimo.snapshot().executionBotIds.length===0);
    const revoked=tool.execute('revoked',{id:notebook.id,code:'print("FRESH_CONSENT")'},new AbortController().signal,undefined,{} as never);
    await wait('background work asks again after revoke',()=>store.data.approvals.some(a=>a.status==='pending'&&a.notebookId===notebook.id));await publish();
    await wait('main app offers scoped consent',dom('!!document.querySelector("#approvals [data-approval-decision=allow-notebook]")'));await js('document.querySelector("#approvals [data-approval-decision=allow-notebook]").click();true');await bounded(revoked,'renewed background consent',30000);
    if(!hooks.live){
      const other=await engine.marimo.write({name:'Switch target'}),switching=hooks.action('marimo:open',{id:other.id,requestId:crypto.randomUUID()});
      await wait('switching requires explicit termination',dom('document.getElementById("confirmation-title")?.textContent==="Switch running notebook?"'));await js('document.querySelector("[data-confirmation=cancel]").click();true');
      if(await switching!==null||engine.marimo.snapshot().activeNotebookId!==notebook.id||engine.marimo.snapshot().activeRequestId!==epoch)throw new Error('Cancelled switch interrupted the running notebook.');await engine.marimo.remove(other.id);
    }
    await js('document.querySelector("#marimo-running [data-marimo-restore]").click();true');await wait('restore reuses the same editor',()=>hooks.notebookVisible()&&hooks.notebookContents()===contents);
    if(!await contents.executeJavaScript('window.__marimoRestoreMarker==="retained"')||engine.marimo.snapshot().activeRequestId!==epoch)throw new Error('Restore reloaded the editor or reset the kernel.');
    if(hooks.live){const state=await run('import marimo._code_mode as cm\nprint("RETAINED_VALUE", cm.get_context().globals.get("live_value"))');if(!state.content.some(part=>part.type==='text'&&part.text.includes('RETAINED_VALUE 42')))throw new Error('Kernel globals did not survive minimizing.');}
    const deletion = hooks.action('marimo:delete', { id: notebook.id }); await wait('native surface hidden for decision', async()=>{const title=await js<string>('document.getElementById("confirmation-title")?.textContent??""');if(title&&title!=='Delete notebook?'){console.log('PIKINS_MARIMO_EXTRA_CONFIRMATION',title);await js('document.querySelector("[data-confirmation=cancel]")?.click();true');return false;}return title==='Delete notebook?';}); await js("document.querySelector('[data-confirmation=cancel]').click();true"); if (await bounded(deletion,'cancelled delete') !== false) throw new Error('Cancelled deletion changed notebook.');
    const terminate=async()=>{await js('document.querySelector("#modal [data-marimo-terminate]").click();true');await wait('explicit termination confirmation',dom('document.getElementById("confirmation-title")?.textContent==="Terminate notebook runtime?"'));};
    await terminate();await js('document.querySelector("[data-confirmation=cancel]").click();true');if(engine.marimo.snapshot().activeNotebookId!==notebook.id||!engine.marimo.snapshot().executionBotIds.includes(bot.id))throw new Error('Cancelled termination changed the runtime.');
    await terminate();await js('document.querySelector("[data-confirmation=accept]").click();true');await wait('terminate stops kernel and clears grants', () => engine.marimo.snapshot().activeNotebookId === null&&engine.marimo.snapshot().executionBotIds.length===0);
    await wait('server processes stopped', async () => hooks.live ? !await fetch(serverOrigin + '/health', {signal:AbortSignal.timeout(1500)}).then(response => response.ok).catch(() => false) : stopped === 1);
    const exported = path.join(root, 'exported-notebook.py'); dialog.showSaveDialog = (async () => ({ canceled: false, filePath: exported })) as typeof dialog.showSaveDialog;
    await hooks.action('marimo:export', { id: notebook.id }); if (!readFileSync(exported,'utf8').includes('import marimo')) throw new Error('Python export failed.');
    dialog.showOpenDialog = (async () => ({ canceled:false, filePaths:[exported] })) as typeof dialog.showOpenDialog;
    const imported = await hooks.action('marimo:import') as {id:string}; if (imported.id === notebook.id || engine.marimo.list().length !== 2) throw new Error('Import did not create a shared file.');
    await hooks.action('marimo:uninstall'); if (engine.marimo.installed || engine.marimo.list().length !== 2 || engine.skills.list().some(skill => skill.plugin === 'marimo' && skill.installed)) throw new Error('Uninstall erased files or retained active tools/skills.');
    if (hooks.live && !existsSync(engine.marimo.python.executable)) throw new Error('Uninstall erased the universal Python environment.');
    return { marimo: true, localPlugin: true, sharedLinks: true, managedSkills: true, isolatedEditor: true, popupApprovals: true, noAutorun: true, fileImportExport: true, runtimeStops: true, minimizeRestore: true, scopedExecution: true, realRuntime: hooks.live };
  } finally { dialog.showOpenDialog = originalOpen; dialog.showSaveDialog = originalSave; await engine.marimo.close(); }
}
