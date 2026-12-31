import type { BrowserWindow } from 'electron';
import type { AgentSession } from '@earendil-works/pi-coding-agent';
import type { AppView } from '../../shared/contracts/ipc.js';
import type { Engine } from '../agents/engine.js';
import { createBot, type Store } from '../storage/store.js';
import { PEER_REQUEST, PEER_RESULT } from '../agents/collaboration.js';

type Assistant = Extract<AgentSession['messages'][number], { role: 'assistant' }>;
const content = (item: AgentSession['messages'][number] | undefined): string => item && 'content' in item ? typeof item.content === 'string' ? item.content : item.content.filter(part => part.type === 'text').map(part => 'text' in part ? part.text : '').join('\n') : '';
const answer = (text: string): Assistant => ({ role: 'assistant', content: [{ type: 'text', text }], timestamp: Date.now(), stopReason: 'stop', api: 'openai-completions', provider: 'openai', model: 'gpt-4o-mini', usage: { input: 100, output: 10, cacheRead: 0, cacheWrite: 0, totalTokens: 110, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } } });
const tool = (name: string, args: Extract<Assistant['content'][number], { type: 'toolCall' }>['arguments']): Assistant => ({ ...answer(''), stopReason: 'toolUse', content: [{ type: 'toolCall', id: 'chief-fixture-' + crypto.randomUUID(), name, arguments: args }] });
function stream(session: AgentSession, choose: (signal?: AbortSignal) => Promise<Assistant> | Assistant) {
  session.agent.streamFunction = async (model, _context, options) => {
    const message = { ...await choose(options?.signal), api: model.api, provider: model.provider, model: model.id };
    return { async *[Symbol.asyncIterator]() { yield { type: 'done' as const, reason: message.stopReason, message }; }, async result() { return message; } } as unknown as Awaited<ReturnType<AgentSession['agent']['streamFunction']>>;
  };
}
const boundary = (session: AgentSession) => {
  const index = session.messages.map(item => item.role === 'user' || item.role === 'custom' && [PEER_REQUEST, PEER_RESULT].includes(item.customType)).lastIndexOf(true);
  return { item: session.messages[index], text: content(session.messages[index]), results: session.messages.slice(index).filter(item => item.role === 'toolResult').map(item => item.role === 'toolResult' ? item.toolName : '') };
};
const aborted = async (signal?: AbortSignal) => { await new Promise<void>(resolve => { if (signal?.aborted) resolve(); else signal?.addEventListener('abort', () => resolve(), { once: true }); }); return { ...answer(''), stopReason: 'aborted' as const }; };

export async function chiefUiSmoke(engine: Engine, store: Store, win: BrowserWindow, hooks: { action: (name: string, payload: unknown) => Promise<unknown>; publish: (view: AppView) => void }): Promise<Record<string, boolean>> {
  const chief = store.data.bots.find(bot => bot.role === 'chief')!, worker = createBot('Chief fixture worker'), successor = createBot('Chief successor');
  worker.modelKey = successor.modelKey = 'openai/gpt-4o-mini'; store.data.bots.push(worker, successor); await store.save();
  const runtime = engine.getRuntime()!; await runtime.setRuntimeApiKey('openai', 'offline-chief-fixture');
  await engine.refreshModels(false,false,['openai']);
  const model = runtime.getModel('openai', 'gpt-4o-mini'); if (!model) throw new Error('Offline Chief model missing.');
  const js = <T = boolean>(code: string) => win.webContents.executeJavaScript(code) as Promise<T>;
  const emit = async () => { await engine.ensureHistory(store.data.activeBotId);hooks.publish(engine.snapshot()); await new Promise(resolve => setTimeout(resolve, 40)); };
  const wait = async (label: string, check: () => boolean | Promise<boolean>) => { for (let i = 0; i < 100; i++) { if (await check()) return; await emit(); } console.error('PIKINS_CHIEF_CHECK_FAILED', label); throw new Error('Chief check failed: ' + label); };
  const question = { questions: [{ id: 'style', label: 'Style', prompt: 'Choose the report style', options: [{ value: 'brief', label: 'Brief' }, { value: 'full', label: 'Detailed' }], allowOther: false }] };
  let releaseBlocker = () => {}, blockerStarted = false, blockerAborted = false;
  const blockerGate = new Promise<void>(resolve => { releaseBlocker = resolve; });
  let longChiefStarted = false;
  const hosts = await Promise.all([engine.getHost(chief.id), engine.getHost(worker.id)]);
  for (const host of hosts) await host.session.setModel(model);
  const originalChiefStream = hosts[0]!.session.agent.streamFunction;
  const chiefChoose = (session: AgentSession) => async (signal?: AbortSignal): Promise<Assistant> => {
    const turn = boundary(session);
    if (turn.item?.role === 'custom' && turn.item.customType === PEER_RESULT) return answer(turn.text.includes('cancelled') ? 'The assigned task was stopped.' : 'The teammate has finished the original assigned task.');
    if (turn.text === 'Long Chief response') { longChiefStarted = true; return aborted(signal); }
    if (turn.text === 'While worker waits') return answer('I am available for a new request while the teammate works.');
    const request = turn.text === 'Chief dispatch fixture' ? 'Approved report' : turn.text === 'Chief cancellation fixture' ? 'Cancellable work' : turn.text === 'Chief queued fixture' ? 'Queued work' : 'Handover report';
    return !turn.results.includes('ask_bot') ? tool('ask_bot', { recipient: worker.id, question: request }) : answer('I dispatched the task to the teammate and will report back when it finishes.');
  };
  stream(hosts[0]!.session, chiefChoose(hosts[0]!.session));
  stream(hosts[1]!.session, async signal => {
    const turn = boundary(hosts[1]!.session);
    if (turn.text === 'Unrelated worker blocker') { blockerStarted = true; await blockerGate; blockerAborted = !!signal?.aborted; return answer('Unrelated work finished.'); }
    if (turn.text.includes('Cancellable work')) return aborted(signal);
    if (turn.text.includes('Approved report') && !turn.results.includes('propose_routine')) return tool('propose_routine', { name: 'Worker report schedule', prompt: 'Prepare the report', kind: 'interval', minutes: 60 });
    if (!turn.results.includes('qna')) return tool('qna', question);
    return answer('Worker finished the approved report.');
  });
  const latest = () => store.data.handoffs.filter(item => item.fromId === chief.id || item.fromId === successor.id).at(-1)!;
  let blocked: Promise<string> | undefined;
  try {
    await hooks.action('activate', { botId: chief.id }); await emit();
    const ack = await engine.run(chief.id, 'Chief dispatch fixture');
    if (!ack.includes('dispatched') || latest().status === 'done') throw new Error('Chief waited for the worker instead of acknowledging dispatch.');
    await wait('approval mirrored in Chief', () => js(`document.querySelector('#approvals .approval-heading')?.textContent.includes(${JSON.stringify(worker.name)})`));
    if (engine.isBusy(chief.id) || !await js("!document.getElementById('send').classList.contains('hidden')&&document.getElementById('stop').classList.contains('hidden')")) throw new Error('Worker approval blocked Chief.');
    await js("document.querySelector('#approvals .primary').click()");
    await wait('worker questions mirrored in Chief', () => js(`!!document.querySelector('#team-questions .qna-card[data-bot-id="${worker.id}"]')`));
    await emit();
    if (!await js(`document.querySelector('.routine-row[data-bot-id="${worker.id}"] .routine-owner')?.textContent===${JSON.stringify(worker.name)}`)) throw new Error('Worker routine missing from Chief.');
    const extraPermission=engine.approvals.request(successor.id,'write_file','A separate bot action needs approval.');
    await store.flush();const extraApproval=store.data.approvals.find(item=>item.botId===successor.id&&item.status==='pending')!;await emit();
    if(!await js("(()=>{const region=document.querySelector('.human-interactions'),button=document.getElementById('send');return region.scrollHeight>region.clientHeight&&region.getBoundingClientRect().bottom<=button.getBoundingClientRect().top&&button.getBoundingClientRect().bottom<=innerHeight})()"))throw new Error('Simultaneous team questions and approvals displaced the composer.');
    await engine.approvals.respond(extraApproval.id,false);await extraPermission;
    const foreground = await engine.run(chief.id, 'While worker waits'); if (!foreground.includes('available')) throw new Error('Chief cannot respond during detached work.');
    await hooks.action('activate', { botId: worker.id }); await emit();
    if (!await js("!!document.querySelector('#transcript .qna-card')")) throw new Error('Worker lost its original Q&A card.');
    await hooks.action('activate', { botId: chief.id }); await emit();
    await js("(()=>{const card=document.querySelector('#team-questions .qna-card');card.querySelector('input').click();card.querySelector('.qna-navigation .primary').click();card.querySelector('.qna-navigation .primary').click()})()");
    await wait('automatic Chief follow-up', () => latest().reportStatus === 'delivered'); await emit();
    if (!await js("document.getElementById('transcript').textContent.includes('finished the original assigned task')&&!document.getElementById('transcript').textContent.includes('completion notification')")) throw new Error('Chief result did not project cleanly.');
    await js("document.getElementById('toggle-panel').click()"); await emit();
    await js(`document.querySelector('.routine-row[data-bot-id="${worker.id}"] .toggle').click()`);
    await wait('Chief routine pause', () => store.data.routines.some(r => r.botId === worker.id && !r.enabled));

    await engine.run(chief.id, 'Chief cancellation fixture'); const cancelled = latest();
    const long = engine.run(chief.id, 'Long Chief response').catch(() => 'Stopped'); await wait('Chief foreground started', () => longChiefStarted);
    await hooks.action('chat:stop', { botId: chief.id }); await long;
    if (cancelled.status !== 'running') throw new Error('Stopping Chief cancelled detached work.');
    await emit(); await js(`document.querySelector('[data-cancel-task="${cancelled.id}"]').click()`);
    await wait('explicit task cancellation and summary', () => cancelled.status === 'cancelled' && cancelled.reportStatus === 'delivered');

    blocked = engine.run(worker.id, 'Unrelated worker blocker'); await wait('unrelated worker running', () => blockerStarted);
    await engine.run(chief.id, 'Chief queued fixture'); const queued = latest();
    if (queued.status !== 'pending') throw new Error('Busy worker did not queue detached work.');
    await hooks.action('task:cancel', { botId: chief.id, id: queued.id }); await wait('queued cancellation reported', () => queued.status === 'cancelled' && queued.reportStatus === 'delivered');
    releaseBlocker(); await blocked; await wait('worker queue drained', () => !engine.isBusy(worker.id));
    if (blockerAborted) throw new Error('Cancelling queued work aborted an unrelated worker run.');

    await engine.run(chief.id, 'Chief handover fixture'); const handover = latest();
    await wait('handover question pending', () => engine.qna.pendingFor(worker.id).length > 0);
    await hooks.action('bot:chief', { botId: successor.id }); const successorHost = await engine.getHost(successor.id); await successorHost.session.setModel(model); stream(successorHost.session, chiefChoose(successorHost.session));
    await hooks.action('activate', { botId: successor.id }); await emit();
    if (!await js("!!document.querySelector('#team-questions .qna-card')&&document.querySelectorAll('.routine-row').length>0")) throw new Error('Pending controls did not follow the Chief role.');
    const batch = engine.qna.pendingFor(worker.id)[0]!; await hooks.action('qna:respond', { botId: worker.id, id: batch.id, answers: [{ questionId: 'style', values: ['brief'] }] });
    await wait('completion delivered to new Chief', () => handover.reportStatus === 'delivered' && handover.reportedToId === successor.id); await emit();
    if (!await js("document.getElementById('transcript').textContent.includes('finished the original assigned task')")) throw new Error('New Chief did not report the result.');
    return { chiefHub: true, detachedAcknowledgement: true, mirroredInteractions: true, globalRoutines: true, automaticResults: true, independentStop: true, safeQueuedCancellation: true, chiefHandover: true };
  } finally {
    releaseBlocker(); await blocked?.catch(() => {});
    await hooks.action('bot:chief', { botId: chief.id }); await hooks.action('activate', { botId: chief.id });
    for (const bot of [worker, successor]) {
      engine.stop(bot.id); engine.qna.cancelBot(bot.id);
      for (const routine of store.data.routines.filter(r => r.botId === bot.id)) await hooks.action('routine:remove', { id: routine.id });
      await engine.prepareBotDeletion(bot.id);engine.forgetBot(bot.id);
    }
    store.data.bots = store.data.bots.filter(bot => bot.id !== worker.id && bot.id !== successor.id); await store.save();
    const host = await engine.getHost(chief.id); host.session.agent.streamFunction = originalChiefStream; await emit();
  }
}
