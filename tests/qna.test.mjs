import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Qna, qnaTool, completedQna, qnaForView } from '../dist/main/agents/qna.js';
import { toMessages } from '../dist/main/chat/messages.js';
import { answerSummary } from '../dist/renderer/agents/qna.js';
import { SessionManager } from '@earendil-works/pi-coding-agent';

const questions = () => [
  { id: 'scope', label: 'Scope', prompt: 'Which scope?', options: [{ value: 'small', label: 'Small', description: 'A focused change.' }, { value: 'large', label: 'Large' }], recommended: 'small' },
  { id: 'checks', label: 'Checks', prompt: 'Which checks?', multiple: true, options: [{ value: 'unit', label: 'Unit tests' }, { value: 'ui', label: 'UI smoke' }] },
  { id: 'tone', label: 'Tone', prompt: 'Which tone?', options: [{ value: 'direct', label: 'Direct' }, { value: 'formal', label: 'Formal' }] },
];
const answers = () => [
  { questionId: 'scope', values: ['small'] },
  { questionId: 'checks', values: ['unit', 'ui'], custom: 'Also run lint.' },
  { questionId: 'tone', values: [], custom: '  Friendly and clear.  ' },
];

test('a whole batch resolves once with validated single, multiple and custom answers', async () => {
  const qna = new Qna(), source = questions(); let changes = 0; qna.onChange = () => changes++;
  const pending = qna.request('bot', 'call', source, undefined, { afterMessageTime: 20, turnTime: 10 });
  source[0].prompt = 'Changed outside manager';
  assert.equal(qna.pendingFor('bot')[0].questions[0].prompt, 'Which scope?');
  assert.equal(qna.pendingFor('bot')[0].status, 'pending');
  assert.equal(qna.respond('bot', 'call', answers().reverse()), true);
  const result = await pending;
  assert.equal(result.status, 'answered');
  assert.equal(result.afterMessageTime, 20); assert.equal(result.turnTime, 10);
  assert.deepEqual(result.answers, answers().map(answer => ({ ...answer, ...(answer.custom ? { custom: answer.custom.trim() } : {}) })));
  assert.deepEqual(qna.pendingFor('bot'), []); assert.equal(changes, 2);
  assert.throws(() => qna.respond('bot', 'call', answers()), /no longer waiting/);
  assert.equal(answerSummary(result.questions[1], result.answers[1]), 'Unit tests · UI smoke · Also run lint.');
});

test('batches are bot-scoped, may repeat in rounds, and never authorize any other request', async () => {
  const qna = new Qna(), first = qna.request('one', 'same-call-id', questions()), other = qna.request('two', 'same-call-id', questions());
  assert.throws(() => qna.respond('three', 'same-call-id', answers()), /no longer waiting/);
  assert.throws(() => qna.request('one', 'another', questions()), /already pending/);
  qna.respond('one', 'same-call-id', answers()); await first;
  assert.equal(qna.pendingFor('two').length, 1);
  const next = qna.request('one', 'round-two', [questions()[0]]);
  qna.respond('one', 'round-two', [{ questionId: 'scope', values: ['large'] }]);
  assert.equal((await next).answers[0].values[0], 'large');
  qna.cancelBot('two'); assert.equal((await other).status, 'cancelled');
});

test('malformed questions are rejected before showing a card', () => {
  const invalid = [[], [...questions(), questions()[0]], [{ ...questions()[0], options: [questions()[0].options[0]] }],
    [{ ...questions()[0], options: [questions()[0].options[0], questions()[0].options[0]] }],
    [{ ...questions()[0], recommended: 'missing' }], [{ ...questions()[0], label: ' ' }],
    [{ ...questions()[0], prompt: 'x'.repeat(2001) }], [{ ...questions()[0], multiple: 'yes' }],
    [{ ...questions()[0], allowOther: 'yes' }], [{ ...questions()[0], options: [{ value: '<script>', label: 'Bad ID' }, questions()[0].options[1]] }],
    Array.from({ length: 9 }, (_v, i) => ({ ...questions()[0], id: `q${i}` }))];
  for (const source of invalid) {
    const qna = new Qna(); assert.throws(() => qna.request('bot', 'call', source)); assert.equal(qna.pendingFor('bot').length, 0);
  }
});

test('invalid or incomplete submissions leave the batch waiting, including forged choices and approvals', async () => {
  const qna = new Qna(), source = questions(); source[0].allowOther = false;
  const pending = qna.request('bot', 'call', source);
  const invalid = [undefined, [], answers().slice(0, 2), [answers()[0], answers()[0], answers()[2]],
    [{ ...answers()[0], questionId: 'unknown' }, ...answers().slice(1)],
    [{ ...answers()[0], values: ['missing'] }, ...answers().slice(1)],
    [{ ...answers()[0], values: ['small', 'large'] }, ...answers().slice(1)],
    [{ ...answers()[0], values: ['small', 'small'] }, ...answers().slice(1)],
    [{ ...answers()[0], values: [], custom: 'Other' }, ...answers().slice(1)],
    [{ ...answers()[0], approved: true }, ...answers().slice(1)],
    [...answers().slice(0, 2), { ...answers()[2], custom: ' ' }],
    [...answers().slice(0, 2), { ...answers()[2], custom: 'x'.repeat(2001) }],
    [...answers().slice(0, 2), { ...answers()[2], values: ['direct'], custom: 'Custom plus single choice' }],
    [answers()[0], { ...answers()[1], values: [] , custom: undefined }, answers()[2]]];
  for (const input of invalid) { assert.throws(() => qna.respond('bot', 'call', input)); assert.equal(qna.pendingFor('bot').length, 1); }
  qna.respond('bot', 'call', answers()); assert.equal((await pending).status, 'answered');
});

test('Stop, tool abort, explicit cancel and shutdown release waiters and discard pending batches', async () => {
  for (const mode of ['stop', 'abort', 'cancel', 'shutdown']) {
    const qna = new Qna(), controller = new AbortController(), pending = qna.request('bot', 'call', questions(), controller.signal);
    if (mode === 'stop') qna.cancelBot('bot'); else if (mode === 'abort') controller.abort(); else if (mode === 'cancel') qna.cancel('bot', 'call'); else qna.shutdown();
    const result = await pending; assert.equal(result.status, 'cancelled'); assert.equal(result.answers, undefined); assert.equal(qna.pendingFor('bot').length, 0);
    controller.abort();
    assert.throws(() => qna.respond('bot', 'call', answers()), /no longer waiting/);
    if (mode === 'shutdown') assert.equal((await qna.request('bot', 'new', questions())).status, 'cancelled');
  }
  const qna = new Qna(), controller = new AbortController(); controller.abort();
  assert.equal((await qna.request('bot', 'aborted', questions(), controller.signal)).status, 'cancelled');
  assert.equal(qna.pendingFor('bot').length, 0);
});

test('a synchronous response on notification cannot strand a Q&A tool call', async () => {
  const qna = new Qna(); qna.onChange = () => { if (qna.pendingFor('bot').length) qna.respond('bot', 'call', answers()); };
  assert.equal((await qna.request('bot', 'call', questions())).status, 'answered');
});

test('only a human cancel invokes the terminal-task hook, before the waiter resumes', async () => {
  for (const mode of ['human', 'internal', 'abort', 'bot', 'shutdown', 'answer']) {
    const qna = new Qna(), controller = new AbortController(); let cancelled = 0, pendingEvents = 0, resumed = false;
    qna.onPending = item => { pendingEvents++; assert.equal(item.status, 'pending'); };
    qna.onCancel = item => { cancelled++; assert.equal(resumed, false); assert.equal(qna.pendingFor('bot').length, 0); assert.equal(item.taskId, 'task'); controller.abort(); };
    const waiting = qna.request('bot', 'call', questions(), controller.signal, { taskId: 'task', rootId: 'root' }).then(item => { resumed = true; return item; });
    if (mode === 'human') qna.cancel('bot', 'call'); else if (mode === 'internal') qna.cancel('bot', 'call', 'internal'); else if (mode === 'abort') controller.abort(); else if (mode === 'bot') qna.cancelBot('bot'); else if (mode === 'shutdown') qna.shutdown(); else qna.respond('bot', 'call', answers());
    assert.equal(cancelled, mode === 'human' ? 1 : 0); assert.equal(pendingEvents, 1); await waiting;
  }
});

test('pending notification failures never strand waiters, and immediate responses skip notifications', async () => {
  const qna = new Qna(); let errors = 0, events = 0;
  qna.onError = () => errors++; qna.onPending = () => { events++; throw new Error('Toast unavailable'); };
  const first = qna.request('bot', 'call', questions()); assert.equal(errors, 1); qna.cancelBot('bot'); await first;
  qna.onChange = () => { if (qna.pendingFor('bot').length) qna.respond('bot', 'next', answers()); };
  assert.equal((await qna.request('bot', 'next', questions())).status, 'answered'); assert.equal(events, 1);
});

test('the qna tool returns structured answers and completed cards restore from SDK transcript details', async () => {
  const qna = new Qna(), tool = qnaTool('bot', qna, () => ({ afterMessageTime: 2, turnTime: 1 }));
  assert.equal(tool.name, 'qna');
  const execution = tool.execute('call', { questions: questions() }, new AbortController().signal, () => {});
  qna.respond('bot', 'call', answers()); const result = await execution;
  assert.deepEqual(JSON.parse(result.content[0].text), { status: 'answered', answers: result.details.qna.answers });
  const user = { role: 'user', content: 'Plan this.', timestamp: 1 };
  const intermediate = { role: 'assistant', content: [{ type: 'text', text: 'I need a few choices before proceeding.' }], stopReason: 'toolUse', timestamp: 2 };
  const toolResult = { role: 'toolResult', toolCallId: 'call', toolName: 'qna', ...result, isError: false, timestamp: 3 };
  const manager = SessionManager.inMemory(); for (const message of [user, intermediate, toolResult]) manager.appendMessage(message);
  const restored = SessionManager.inMemory(process.cwd(), undefined, manager.getEntries()).buildSessionContext().messages;
  const visible = toMessages(restored); assert.deepEqual(visible.map(item => item.role), ['user', 'assistant', 'qna']);
  assert.equal(visible[2].text, ''); assert.equal(visible[2].qna.status, 'answered');
  assert.equal(visible[2].qna.answers[2].custom, 'Friendly and clear.');
  assert.deepEqual(toMessages(restored, [1]), []);
  assert.equal(new Qna().pendingFor('bot').length, 0);
  assert.equal(completedQna({ ...result.details.qna, status: 'pending' }), undefined);
  assert.equal(completedQna({ ...result.details.qna, answers: [] }), undefined);
});

test('question display and custom answers are redacted without changing choice identifiers', async () => {
  const qna = new Qna(), source = questions(); source[0].prompt = 'Use api_key=secret-value?';
  const pending = qna.request('bot', 'call', source);
  assert.equal(qnaForView(qna.pendingFor('bot')[0]).questions[0].prompt.includes('secret-value'), false);
  const submitted = answers(); submitted[2].custom = 'api_key=another-secret'; qna.respond('bot', 'call', submitted);
  const displayed = completedQna(await pending);
  assert.equal(JSON.stringify(displayed).includes('another-secret'), false);
  assert.deepEqual(displayed.answers[0].values, ['small']);
});
