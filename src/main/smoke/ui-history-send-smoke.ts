import type { BrowserWindow } from 'electron';
import { createAssistantMessageEventStream, type AssistantMessage } from '@earendil-works/pi-ai';
import type { AppView } from '../../shared/contracts/ipc.js';
import type { Engine } from '../agents/engine.js';

const delay = (ms = 80) => new Promise(resolve => setTimeout(resolve, ms));

export async function historySendUiSmoke(engine: Engine, win: BrowserWindow, botId: string, hooks: {
  publish: (view: AppView) => void;
}): Promise<{ historySendScroll: boolean; historySendPaging: boolean; historySendPending: boolean; historySendAnchor: boolean }> {
  const host = await engine.getHost(botId), session = host.session, manager = session.sessionManager;
  const nativeStream = session.agent.streamFunction;
  const throttling=win.webContents.getBackgroundThrottling();win.webContents.setBackgroundThrottling(false);
  const reader = (engine as unknown as { historyReader: { read: (request: { direction: string }) => Promise<unknown> } }).historyReader;
  const nativeRead = reader.read.bind(reader);
  const js = (code: string) => win.webContents.executeJavaScript(code);
  const view = () => engine.snapshot().views.find(item => item.bot.id === botId)!;
  const wait = async (stage: string, predicate: () => boolean | Promise<boolean>) => {
    for (let i = 0; i < 100; i++) {
      if (await predicate()) { console.log('PIKINS_SEND_SCROLL_CHECK', stage); return; }
      await delay();
    }
    console.error('PIKINS_SEND_SCROLL_FAILED',stage,{history:view().history,historyError:view().historyError,busy:view().busy,entries:manager.getBranch().length},await js("JSON.stringify((()=>{const t=document.getElementById('transcript'),n=window.__sendAnchorNode;return {top:t.scrollTop,height:t.scrollHeight,viewport:t.clientHeight,gap:t.scrollHeight-t.scrollTop-t.clientHeight,anchor:window.__sendAnchor,expectedOffset:window.__sendOffset,offset:n?.getBoundingClientRect().top-t.getBoundingClientRect().top,input:document.getElementById('message').value,sendHidden:document.getElementById('send').classList.contains('hidden'),latestHidden:document.getElementById('chat-latest').classList.contains('hidden'),olderHidden:document.querySelector('#transcript .history-edge')?.classList.contains('hidden'),olderDisabled:document.querySelector('#transcript .history-edge')?.disabled,rows:t.querySelectorAll('[data-timeline-key]').length};})())"));
    throw new Error(`Send scroll UI check failed: ${stage}`);
  };
  const tail = (text: string) => js(`(()=>{const t=document.getElementById('transcript');return t.textContent.includes(${JSON.stringify(text)})&&t.scrollHeight-t.scrollTop-t.clientHeight<2})()`);
  const answer = (text: string): AssistantMessage => ({ role: 'assistant', content: [{ type: 'text', text }], timestamp: Date.now(), stopReason: 'stop', api: 'openai-completions', provider: 'openai', model: 'offline-scroll-fixture', usage: { input: 100, output: 10, cacheRead: 0, cacheWrite: 0, totalTokens: 110, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } } });
  const append = (text: string) => {
    manager.appendMessage({ role: 'user', content: text, timestamp: Date.now() });
    manager.appendMessage(answer(`${text} reply.\n\n${'Earlier scroll fixture paragraph.\n\n'.repeat(24)}`));
    session.refreshContext();
  };
  let response: { started: boolean; write: (text: string) => void; finish: () => void } | undefined;
  let releaseRead = () => {};
  session.agent.streamFunction = model => {
    if (!response) throw new Error('Unexpected provider request in send-scroll fixture.');
    const stream = createAssistantMessageEventStream();
    const partial: AssistantMessage = { ...answer(''), api: model.api, provider: model.provider, model: model.id, stopReason: 'pending' };
    stream.push({ type: 'start', partial });
    stream.push({ type: 'text_start', contentIndex: 0, partial });
    response.write = text => {
      (partial.content[0] as { type: 'text'; text: string }).text += text;
      stream.push({ type: 'text_delta', contentIndex: 0, delta: text, partial });
    };
    response.finish = () => {
      stream.push({ type: 'text_end', contentIndex: 0, content: (partial.content[0] as { text: string }).text, partial });
      stream.push({ type: 'done', reason: 'stop', message: { ...partial, stopReason: 'stop' } });
      stream.end();
    };
    response.started = true;
    return stream;
  };
  const send = async (text: string, enter = false) => {
    response = { started: false, write: () => {}, finish: () => {} };
    await js(`(()=>{const input=document.getElementById('message');input.value=${JSON.stringify(text)};input.dispatchEvent(new Event('input'));${enter ? "input.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',bubbles:true}))" : "document.getElementById('send').click()"};})()`);
    await wait(`SDK accepted ${text}`, () => !!response?.started);
  };
  const finish = async (text: string) => {
    response!.write(`${text}\n\n${'The latest streamed reply stays visible.\n\n'.repeat(40)}`);
    await wait(`stream follows ${text}`, () => tail(text));
    response!.finish();
    await wait(`completed ${text}`, () => !engine.isBusy(botId));
    await wait(`completed tail ${text}`, () => tail(text));
  };
  const latest = async () => {
    await engine.historyPage(botId, 'latest'); hooks.publish(engine.snapshot()); await delay();
    await js("document.getElementById('transcript').scrollTop=document.getElementById('transcript').scrollHeight"); await delay();
  };
  try {
    append('Small send-scroll history'); await latest();
    await wait('small overflowing send fixture without virtualization', () => js("document.querySelectorAll('#transcript [data-timeline-key]').length<=24&&document.getElementById('transcript').scrollHeight-document.getElementById('transcript').clientHeight>200"));
    await js("(()=>{const t=document.getElementById('transcript');t.dispatchEvent(new WheelEvent('wheel',{deltaY:-500,bubbles:true}));t.scrollTop=0;})()"); await delay();
    await wait('small chat is scrolled up before Send', () => js("(()=>{const t=document.getElementById('transcript');return t.scrollHeight-t.scrollTop-t.clientHeight>200;})()"));
    await send('Clicked send returns to latest');
    await wait('clicked send shows the new query at the bottom', () => tail('Clicked send returns to latest'));
    response!.write('First streamed send-scroll reply.\n\n'.repeat(40));
    await wait('clicked send follows the live reply', () => tail('First streamed send-scroll reply.'));
    await js("(()=>{const t=document.getElementById('transcript');t.dispatchEvent(new WheelEvent('wheel',{deltaY:-300,bubbles:true}));t.scrollTop-=300;})()"); await delay();
    await js("(()=>{const t=document.getElementById('transcript'),top=t.getBoundingClientRect().top,n=[...t.querySelectorAll('[data-timeline-key]')].find(n=>n.getBoundingClientRect().bottom>top&&n.getBoundingClientRect().top<top+t.clientHeight);window.__sendAnchor=n.dataset.timelineKey;window.__sendAnchorNode=n;window.__sendOffset=n.getBoundingClientRect().top-top;const input=document.getElementById('message');input.value='Unsent busy draft';input.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',bubbles:true}));})()");
    response!.write('New reply paragraphs while reading earlier text.\n\n'.repeat(40));
    await delay(240);
    const anchored = "(()=>{const t=document.getElementById('transcript'),n=window.__sendAnchorNode;return !!n?.isConnected&&Math.abs(n.getBoundingClientRect().top-t.getBoundingClientRect().top-window.__sendOffset)<3&&t.scrollHeight-t.scrollTop-t.clientHeight>200&&document.getElementById('message').value==='Unsent busy draft';})()";
    await wait('scrolling up during a reply preserves reading position and the busy draft', () => js(anchored));
    response!.finish(); await wait('small send settles', () => !engine.isBusy(botId));
    await wait('completion does not recapture the scrolled-up reader', () => js(anchored));

    for (let i = 0; i < 60; i++) append(`Virtual send-scroll history ${i}`);
    await latest();
    await wait('virtualized send fixture', () => js("document.querySelector('#transcript .timeline-spacer').getBoundingClientRect().height>0&&document.querySelectorAll('#transcript [data-timeline-key]').length<=80"));
    await js("(()=>{const t=document.getElementById('transcript');t.dispatchEvent(new WheelEvent('wheel',{deltaY:-500,bubbles:true}));t.scrollTop-=500;})()"); await delay();
    await wait('virtualized chat is scrolled up before Enter', () => js("(()=>{const t=document.getElementById('transcript');return t.scrollHeight-t.scrollTop-t.clientHeight>300;})()"));
    await send('Enter send returns to latest', true);
    await wait('Enter send reveals the new query in a virtualized chat', () => tail('Enter send returns to latest'));
    await finish('Virtual send-scroll response');

    await js("document.getElementById('transcript').scrollTop=160");
    await wait('older window ready for send', () => !!view().history?.hasNewer);
    await wait('older page request settled', () => js("!document.getElementById('chat-latest').disabled"));
    await send('Send leaves the older history window');
    await wait('send loads the latest history window and its new query', async () => !view().history?.hasNewer && await tail('Send leaves the older history window'));
    await finish('Paged send-scroll response');

    let readingOlder = false;
    reader.read = async request => {
      const page = await nativeRead(request);
      if (request.direction === 'older') { readingOlder = true; await new Promise<void>(resolve => { releaseRead = resolve; }); }
      return page;
    };
    await js("document.getElementById('transcript').scrollTop=160");
    await wait('older page is in flight before send', () => readingOlder);
    await send('Send waits for in-flight history');
    releaseRead();
    await wait('send is not lost behind the older page request', async () => !view().history?.hasNewer && await tail('Send waits for in-flight history'));
    await finish('Pending-page send-scroll response');
    return { historySendScroll: true, historySendPaging: true, historySendPending: true, historySendAnchor: true };
  } finally {
    releaseRead(); response?.finish(); reader.read = nativeRead; session.agent.streamFunction = nativeStream;
    win.webContents.setBackgroundThrottling(throttling);
    if (engine.isBusy(botId)) engine.stop(botId);
  }
}
