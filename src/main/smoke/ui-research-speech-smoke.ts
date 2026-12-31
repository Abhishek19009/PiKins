import path from 'node:path';
import type { BrowserWindow } from 'electron';
import type { Store } from '../storage/store.js';
import type { Engine } from '../agents/engine.js';
import { SpeechService, parseSpeechAudio } from '../speech/speech.js';
import { speechSettings, DEFAULT_SPEECH_MODEL } from '../../shared/speech/speech.js';
import type { AppView } from '../../shared/contracts/ipc.js';
import { physicalKeyboardSmokeEnabled, windowsTestKeyboard } from './ui-keyboard-smoke.js';
const KEY = 'offline-speech-ui-fixture-not-a-real-key';
export function speechUiFixture(store: Store, root: string) {
  const control = { keyMissing: false, modelsFail: false, transcriptionFail: false, hold: false, pending: false, uploads: 0, release: () => {} };
  const service = new SpeechService(() => speechSettings(store.data.speech), async () => control.keyMissing ? { source: 'none' } : { key: KEY, source: 'saved' }, path.join(root, 'speech-models.json'), async (url, options) => {
    if (String(url).includes('/models?')) {
      if (control.modelsFail) throw new Error('Offline refresh failure fixture');
      return new Response(JSON.stringify({ data: [{ id: DEFAULT_SPEECH_MODEL, name: 'Qwen ASR fixture', architecture: { output_modalities: ['transcription'] } }, { id: 'openai/whisper-1', name: 'Whisper fixture', architecture: { output_modalities: ['transcription'] } }, { id: 'audio/chat-model', name: 'Not transcription', architecture: { output_modalities: ['text'] } }] }));
    }
    if (!String(url).endsWith('/audio/transcriptions')) throw new Error('Unexpected speech fixture endpoint.');
    const payload = JSON.parse(String(options?.body));
    parseSpeechAudio({ id: '12345678-1234-1234-1234-123456789abc', ...payload.input_audio, durationMs: 1000 });
    control.uploads++;
    if (control.hold) {
      control.pending = true;
      await new Promise<void>((resolve, reject) => {
        const abort = () => reject(new Error('Speech fixture cancelled'));
        options?.signal?.addEventListener('abort', abort, { once: true });
        control.release = () => { options?.signal?.removeEventListener('abort', abort); resolve(); };
      }).finally(() => { control.pending = false; });
    }
    return control.transcriptionFail ? new Response(JSON.stringify({ error: { message: 'Offline transcription failure fixture' } }), { status: 503 }) : new Response(JSON.stringify({ text: 'speech fixture transcript' }));
  });
  return { service, control };
}
export async function researchSpeechUiSmoke(engine: Engine, store: Store, win: BrowserWindow, fixture: ReturnType<typeof speechUiFixture>, hooks: { action(name: string, payload?: unknown): Promise<unknown>; publish(view: AppView): void; shot(name: string): Promise<void> }) {
  const previous = { research: store.data.research, speech: store.data.speech, active: store.data.activeBotId }, bot = store.data.bots.find(item => item.role === 'chief')!, peer = await store.addBot('Speech draft target fixture', '#123456', '', { modelKey: 'ui/offline-model', thinking: 'off' });
  const js = <T>(code: string) => win.webContents.executeJavaScript(code) as Promise<T>, delay = (ms = 80) => new Promise(resolve => setTimeout(resolve, ms));
  const check = async (label: string, code: string) => { if (!await js<boolean>(code)) { console.error('PIKINS_INTEGRATION_ASSERTION',label); throw new Error(`Research/speech UI failed: ${label}`); } };
  const wait = async (label: string, code: string) => { for (let i = 0; i < 100; i++) { if (await js<boolean>(code)) return; await delay(); } console.error('PIKINS_INTEGRATION_TIMEOUT',label); throw new Error(`Research/speech UI timeout: ${label}`); };
  const publish = async () => { hooks.publish(engine.snapshot()); await delay(); }, close = () => js("document.querySelector('#modal:not(.hidden) .dialog-header button')?.click();true");
  const record = async () => { win.focus(); await delay(); await js("document.getElementById('speech-mic').click();true"); await wait('real fake-device recording', "document.getElementById('speech-mic').dataset.state==='recording'"); await delay(900); };
  const stop = () => js("document.getElementById('speech-mic').click();true");
  try {
    win.show(); win.focus(); await hooks.action('activate', { botId: bot.id }); await publish(); await close();
    await wait('microphone available', "!document.getElementById('speech-mic').disabled");
    await check('mic immediately before Send and no audio draft', "document.getElementById('speech-mic').nextElementSibling.id==='send'&&document.getElementById('speech-mic').title.includes('Alt + `')");
    await js("window.__speechGetUserMedia=navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);navigator.mediaDevices.getUserMedia=async options=>{const stream=await window.__speechGetUserMedia(options);window.__speechTrack=stream.getAudioTracks()[0];return stream};true");
    fixture.control.keyMissing=true;await js("document.getElementById('speech-mic').click();true");await wait('missing key opens setup without audio',"!!document.getElementById('speech-configure-openrouter')&&document.getElementById('speech-mic').dataset.state==='idle'&&document.getElementById('speech-connection-status').textContent.includes('not configured')");await check('no microphone or upload without key',"!window.__speechTrack");if(fixture.control.uploads)throw new Error('Missing-key activation uploaded audio.');fixture.control.keyMissing=false;await close();await publish();
    const host = await engine.getHost(bot.id), names = host.session.getActiveToolNames();
    if (!names.includes('web_search') || !names.includes('web_fetch') || names.includes('bash') || names.includes('speech_transcribe')) throw new Error('Research tools or restricted tool exposure is incorrect.');
    await js("document.getElementById('settings').click();true"); await wait('speech settings', "!!document.getElementById('speech-model')&&document.getElementById('speech-connection-status').hidden");
    await check('selected defaults and shared provider configuration', `document.getElementById('research-enabled').checked&&document.getElementById('research-provider').value==='parallel'&&document.getElementById('speech-model').value==='${DEFAULT_SPEECH_MODEL}'&&!document.getElementById('speech-key')&&!document.getElementById('speech-key-save')&&document.getElementById('speech-configure-openrouter').textContent==='Configure OpenRouter'&&document.getElementById('speech-hotkey').value==='Alt + \x60'`);
    await js("document.getElementById('research-provider').value='exa';document.getElementById('research-enabled').checked=false;document.getElementById('research-save').click();true");await wait('research preferences saved',"window.pikins.action('view').then(view=>view.data.research.provider==='exa'&&!view.data.research.enabled)");
    try{await host.session.agent.state.tools.find(tool=>tool.name==='web_search')!.execute('disabled-fixture',{query:'must not reach an API'},new AbortController().signal);throw new Error('Disabled research ran.');}catch(error){if(!(error instanceof Error)||!error.message.includes('disabled'))throw error;}
    await js("document.getElementById('research-provider').value='parallel';document.getElementById('research-enabled').checked=true;document.getElementById('research-save').click();true");await wait('research default restored',"window.pikins.action('view').then(view=>view.data.research.provider==='parallel'&&view.data.research.enabled)");
    await js("document.getElementById('speech-refresh').click();true"); await wait('only Transcription models refreshed', "document.getElementById('speech-model').options.length===2&&document.getElementById('speech-settings-status').textContent.includes('Loaded 2')");
    await check('refresh retains Qwen', `document.getElementById('speech-model').value==='${DEFAULT_SPEECH_MODEL}'&&!Array.from(document.getElementById('speech-model').options).some(option=>option.value==='audio/chat-model')`);
    fixture.control.modelsFail = true; await js("document.getElementById('speech-refresh').click();true"); await wait('refresh failure preserves cached models', "document.getElementById('speech-settings-status').textContent.includes('cached models')&&document.getElementById('speech-model').options.length===2"); fixture.control.modelsFail = false;
    await js("document.getElementById('shortcuts-tab').click();const h=document.getElementById('speech-hotkey');h.dispatchEvent(new KeyboardEvent('keydown',{key:'k',code:'KeyK',ctrlKey:true,shiftKey:true,bubbles:true,cancelable:true}));document.getElementById('speech-hotkey-save').click();true"); await wait('custom shortcut saved', "document.getElementById('speech-shortcut-status').textContent==='Shortcut saved.'");
    if (store.data.speech?.hotkey.code !== 'KeyK' || !store.data.speech.hotkey.control) throw new Error('Hotkey did not persist.');
    await js("document.getElementById('settings-tab').click();document.getElementById('speech-enabled').checked=false;document.getElementById('speech-save').click();true");
    await wait('model settings retain the separately saved shortcut', "window.pikins.action('view').then(view=>!view.data.speech.enabled&&view.data.speech.hotkey.code==='KeyK')");
    await js("document.getElementById('speech-enabled').checked=true;document.getElementById('speech-save').click();true");
    await wait('speech re-enabled without resetting shortcut', "window.pikins.action('view').then(view=>view.data.speech.enabled&&view.data.speech.hotkey.code==='KeyK')");
    await js("document.getElementById('shortcuts-tab').click();true");
    await js("document.getElementById('speech-hotkey-reset').click();document.getElementById('speech-hotkey-save').click();true"); await wait('default shortcut saved', "document.getElementById('speech-shortcut-status').textContent==='Shortcut saved.'");
    await js("document.getElementById('settings-tab').click();true");
    await js("document.getElementById('speech-configure-openrouter').click();true");
    await wait('speech uses shared OpenRouter provider setup', "document.getElementById('providers-tab').getAttribute('aria-selected')==='true'&&!!document.querySelector('.provider-row[data-provider-id=openrouter]')&&document.getElementById('settings-tab-panel').classList.contains('hidden')");
    await js("document.getElementById('settings-tab').click();true");
    await js("document.getElementById('speech-settings').querySelector('.settings-disclosure').open=true;document.getElementById('speech-settings').scrollIntoView({block:'start'});true"); await hooks.shot('speech-search-settings'); await close(); await publish();
    await js("document.getElementById('message').value='Typed prefix ';document.getElementById('message').setSelectionRange(13,13);true"); await record();await js("window.dispatchEvent(new KeyboardEvent('keyup',{code:'AltLeft',key:'Alt',bubbles:true}));true");await check('shortcut release does not stop click-toggle recording',"document.getElementById('speech-mic').dataset.state==='recording'"); await stop();
    await wait('recording inserts transcript into draft', "document.getElementById('speech-mic').dataset.state==='idle'&&document.getElementById('message').value==='Typed prefix speech fixture transcript'");
    if (engine.snapshot().views.find(item => item.bot.id === bot.id)!.messages.some(item => item.text.includes('speech fixture transcript'))) throw new Error('Speech was auto-sent.');
    await check('microphone track released after recording',"window.__speechTrack.readyState==='ended'");
    const rapidUploads=fixture.control.uploads,originalStatus=fixture.service.status.bind(fixture.service);
    try{
      fixture.service.status=async()=>{await delay(400);return originalStatus();};
      win.webContents.sendInputEvent({type:'keyDown',keyCode:'`',modifiers:['alt']});await wait('shortcut begins delayed microphone setup',"document.getElementById('speech-mic').dataset.state==='starting'");
      await js("window.dispatchEvent(new KeyboardEvent('keyup',{key:'Alt',code:'AltLeft',bubbles:true,cancelable:true}));true");await wait('release cancels microphone setup',"document.getElementById('speech-mic').dataset.state==='idle'");await delay(500);
      await check('release during setup cannot start a late recording',"document.getElementById('speech-mic').dataset.state==='idle'");if(fixture.control.uploads!==rapidUploads)throw new Error('A released shortcut uploaded a late recording.');
    }finally{fixture.service.status=originalStatus;}
    win.webContents.sendInputEvent({ type: 'keyDown', keyCode: '`', modifiers: ['alt'] }); await wait('native hold-to-talk', "document.getElementById('speech-mic').dataset.state==='recording'"); await delay(900);
    await js("document.getElementById('side-screen-frame').click();true"); await delay(); const browser = engine.browser(bot.id); engine.showBrowser(bot.id); browser.getWebContents()!.focus();
    browser.getWebContents()!.sendInputEvent({ type: 'keyUp', keyCode: '`', modifiers: [] });
    await wait('browser key release transcribes', "document.getElementById('speech-mic').dataset.state==='idle'&&document.getElementById('message').value.split('speech fixture transcript').length===3");
    await js("document.getElementById('browser-dim').click();true"); win.webContents.focus();
    const beforeCancel = fixture.control.uploads; await record(); await js("document.getElementById('settings').click();true"); await wait('dialog cancels capture', "document.getElementById('speech-mic').dataset.state==='idle'"); await delay(300); if (fixture.control.uploads !== beforeCancel) throw new Error('Opening a dialog uploaded cancelled audio.'); await close();
    await record(); await hooks.action('activate', { botId: peer.id }); await publish(); await wait('bot switch cancels recording', "document.getElementById('speech-mic').dataset.state==='idle'"); if (fixture.control.uploads !== beforeCancel) throw new Error('Bot switch uploaded cancelled audio.');
    await hooks.action('activate', { botId: bot.id }); await publish(); fixture.control.hold = true; await record(); await stop();
    for (let i = 0; i < 100 && !fixture.control.pending; i++) await delay(); if (!fixture.control.pending) throw new Error('Transcription never reached mock HTTP.');
    await hooks.action('activate', { botId: peer.id }); await publish(); await js("document.getElementById('message').value='Peer draft untouched';true"); fixture.control.release(); fixture.control.hold = false;
    await wait('original-bot transcript completes', "document.getElementById('speech-mic').dataset.state==='idle'"); await check('peer draft not overwritten', "document.getElementById('message').value==='Peer draft untouched'"); await hooks.action('activate', { botId: bot.id }); await publish();
    await check('original draft received pending transcript', "document.getElementById('message').value.split('speech fixture transcript').length===4");
    fixture.control.transcriptionFail = true; const beforeFailure = fixture.control.uploads, draft = await js<string>("document.getElementById('message').value"); await record(); await stop(); await wait('failure shown and recording discarded', "document.getElementById('speech-mic').dataset.state==='idle'&&document.getElementById('toast').textContent.includes('503')"); if (fixture.control.uploads !== beforeFailure + 1 || await js<string>("document.getElementById('message').value") !== draft) throw new Error('Transcription failure retried or overwrote the draft.'); fixture.control.transcriptionFail = false;
    await record(); win.emit('blur'); await wait('window blur discards recording', "document.getElementById('speech-mic').dataset.state==='idle'"); win.focus();
    const first = engine.approvals.request(bot.id, 'screenshot', 'Capture a public page'); await store.flush();await publish(); await js("document.querySelector('[data-approval-decision=allow-similar]').click();true"); if (!await first) throw new Error('Similar-action approval was not honored.'); if (!await engine.approvals.request(bot.id, 'screenshot', 'Second capture')) throw new Error('Remembered screenshot grant missing.');
    const next = engine.approvals.request(bot.id, 'click', 'Interact with a public page'); await store.flush();await publish(); await js("document.querySelector('[data-approval-decision=allow-all]').click();true"); if (!await next) throw new Error('Broad approval missing.');
    const dangerous = engine.approvals.request(bot.id, 'delete_file', 'Permanently delete a project file'); await store.flush();await publish(); await check('high risk only Allow once/Deny', "Array.from(document.querySelectorAll('#approvals [data-approval-id] button')).map(button=>button.textContent).join(',')==='Allow once,Deny'"); await js("document.querySelector('#approvals [data-approval-id] .secondary').click();true"); if (await dangerous) throw new Error('High risk consent was bypassed.');
    await js("document.getElementById('edit-bot').click();true"); await wait('Customize lists session-only permission grants', "document.querySelector('[data-permission-tool=\"*\"]')&&document.querySelector('[data-permission-tool=screenshot]')"); await js("document.getElementById('bot-permissions').scrollIntoView({block:'center'});true");await delay(150);await hooks.shot('session-permissions'); await js("document.getElementById('permissions-reset').click();true"); await wait('Customize resets grants', "document.getElementById('permissions-reset').disabled&&document.getElementById('bot-permissions').textContent.includes('No remembered permissions')"); await close();
    const keyboard=physicalKeyboardSmokeEnabled()?await windowsTestKeyboard(win):undefined;
    if(!keyboard)console.log('PIKINS_PHYSICAL_SHORTCUT_SKIPPED','Set PIKINS_PHYSICAL_KEYBOARD_SMOKE=1 on an unlocked Windows desktop to opt in.');
    if(keyboard){
      let blurs=0;const onBlur=()=>{blurs++;};win.on('blur',onBlur);
      try{
        for(const [context,firstRelease] of [['chat','backquote'],['chat','alt'],['browser','backquote']] as const){
          win.show();win.focus();await keyboard.focus();win.webContents.focus();await delay(200);
          const draft=`Physical shortcut ${context}/${firstRelease}: `;
          await js(`(()=>{const input=document.getElementById('message');input.value=${JSON.stringify(draft)};input.setSelectionRange(input.value.length,input.value.length);input.dispatchEvent(new Event('input',{bubbles:true}));return true})()`);
          if(context==='browser'){await js("document.getElementById('side-screen-frame').click();true");engine.showBrowser(bot.id);engine.browser(bot.id).getWebContents()!.focus();await delay(150);}
          await keyboard.verifyFocus();
          const uploads=fixture.control.uploads,blurStart=blurs;fixture.control.hold=true;
          const physicalWait=async(label:string,predicate:()=>Promise<boolean>)=>{
            for(let i=0;i<100;i++){
              if(blurs!==blurStart)throw new Error(`Physical shortcut ${context}/${firstRelease}: test window lost focus; recording may have been cancelled. Keep the desktop unlocked and untouched.`);
              if(await predicate())return;await delay();
            }
            const state=await js("({phase:document.getElementById('speech-mic').dataset.state,track:window.__speechTrack?.readyState,focused:document.hasFocus(),hidden:document.hidden,toast:document.getElementById('toast').textContent})");
            throw new Error(`Physical shortcut ${context}/${firstRelease}: ${label}; uploads before=${uploads}, after=${fixture.control.uploads}, pending=${fixture.control.pending}, Electron focused=${win.isFocused()}, renderer=${JSON.stringify(state)}`);
          };
          try{
            console.log('PIKINS_PHYSICAL_SHORTCUT',context,firstRelease);
            await keyboard.down('alt');await keyboard.down('backquote');
            await physicalWait('recording did not start',()=>js("document.getElementById('speech-mic').dataset.state==='recording'"));await delay(900);
            await keyboard.up(firstRelease);
            await physicalWait('first key release did not reach transcription',async()=>fixture.control.pending&&fixture.control.uploads===uploads+1&&await js("document.getElementById('speech-mic').dataset.state==='transcribing'&&window.__speechTrack.readyState==='ended'"));
            await check('held response leaves the original draft untouched',`document.getElementById('message').value===${JSON.stringify(draft)}`);
            await keyboard.up(firstRelease==='alt'?'backquote':'alt');await delay();
            if(fixture.control.uploads!==uploads+1)throw new Error(`Physical shortcut ${context}/${firstRelease}: duplicate transcription request after second key release.`);
            fixture.control.release();fixture.control.hold=false;
            await physicalWait('transcription did not complete in the original draft',()=>js(`document.getElementById('speech-mic').dataset.state==='idle'&&window.__speechTrack.readyState==='ended'&&document.getElementById('message').value===${JSON.stringify(draft+'speech fixture transcript')}`));
            if(fixture.control.uploads!==uploads+1)throw new Error(`Physical shortcut ${context}/${firstRelease}: expected exactly one request, saw ${fixture.control.uploads-uploads}.`);
          }finally{fixture.control.release();fixture.control.hold=false;}
          if(context==='browser'){await js("document.getElementById('browser-dim').click();true");win.webContents.focus();}
        }
      }finally{win.removeListener('blur',onBlur);await keyboard.close();}
    }
    return { apiResearch: true, sessionPermissions: true, speechInput: true, speechSettings: true, speechPrivacy: true, speechPhysicalRelease:keyboard?true:'skipped' as const };
  } finally {
    fixture.control.release(); fixture.service.cancelAll();await js("if(window.__speechGetUserMedia)navigator.mediaDevices.getUserMedia=window.__speechGetUserMedia;delete window.__speechGetUserMedia;delete window.__speechTrack;true"); engine.approvals.cancelBot(bot.id); engine.approvals.revoke(bot.id); await close();await engine.prepareBotDeletion(peer.id); engine.forgetBot(peer.id); store.data.bots = store.data.bots.filter(item => item.id !== peer.id); store.data.research = previous.research; store.data.speech = previous.speech; await store.save(); await hooks.action('activate', { botId: previous.active }); await publish();
  }
}
