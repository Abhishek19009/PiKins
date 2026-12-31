import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, rmSync, existsSync, readdirSync, renameSync, symlinkSync } from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { createHash, randomUUID, createCipheriv, createDecipheriv } from 'node:crypto';
import { createServer } from 'node:http';
import { pipeline } from 'node:stream/promises';
import { createWriteStream } from 'node:fs';
import yazl from 'yazl';
import { SessionManager } from '@earendil-works/pi-coding-agent';
import { Store, createBot, closeStores, profileText } from './profile-fixture.mjs';
import { collectBackup, prepareBackupContent, backupRelative, portableModels, mergeRestoredModels, displayedFigures } from '../dist/main/backup/backup-content.js';
import { encryptBackup, decryptBackup, extractBackup } from '../dist/main/backup/backup-archive.js';
import { atomicJson, installRestore, recoverRestore, finishRestore } from '../dist/main/backup/backup-restore.js';
import { KoofrClient } from '../dist/main/integrations/koofr/koofr-client.js';
import { KoofrBackup } from '../dist/main/integrations/koofr/koofr-backup.js';
import { transcriptMessages } from '../dist/main/chat/messages.js';
import { imageFormat } from '../dist/main/media/media-format.js';
import { Docfoo } from '../dist/main/docfoo/docfoo.js';
import { PEER_OUTGOING } from '../dist/main/agents/collaboration.js';
import { BACKUP_MAX_DOWNLOAD, restoreWarning } from '../dist/shared/backup/backup.js';
const pass = 'a long offline snapshot passphrase';
const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Wl6fWQAAAAASUVORK5CYII=', 'base64');
const png2 = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jMZkAAAAASUVORK5CYII=', 'base64');
const image = bytes => ({ id: createHash('sha256').update(bytes).digest('hex'), name: 'Current image.png', ...imageFormat(bytes), bytes: bytes.length });
const assistant = (text, timestamp, stopReason = 'stop') => ({ role: 'assistant', content: [{ type: 'text', text }], timestamp, stopReason, api: 'openai-completions', provider: 'openai', model: 'gpt-4o-mini', usage: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0, totalTokens: 2, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } } });
const user = (text, timestamp) => ({ role: 'user', content: text, timestamp });
function put(file, value) { mkdirSync(path.dirname(file), { recursive: true }); writeFileSync(file, value); }
async function fixture(fn) {
  const root = mkdtempSync(path.join(os.tmpdir(), 'pikins-backup-'));
  try { return await fn(root); } finally { await closeStores(root); rmSync(root, { recursive: true, force: true }); }
}
async function seed(root) {
  const store = new Store(root), bot = store.bot(store.data.activeBotId), sessions = path.join(root, 'sessions', bot.id);
  const old = SessionManager.create(root, sessions); old.appendMessage(user('PRE_CLEAR_PRIVATE_TEXT', 1)); old.appendMessage(assistant('Old cleared answer', 2));
  const current = SessionManager.create(root, sessions);
  current.appendMessage({ role: 'system', content: 'CURRENT_SYSTEM_CONTEXT', sections: [], timestamp: 9 });
  current.appendMessage({ role: 'user', content: [{ type: 'text', text: 'Current request' }, { type: 'image', data: png.toString('base64'), mimeType: 'image/png' }], timestamp: 10 });
  const keep = current.appendMessage(assistant('Current answer', 11));
  current.appendMessage(user('ABANDONED_BRANCH_PRIVATE_TEXT', 12)); current.appendMessage(assistant('Abandoned answer', 13));
  current.branch(keep); current.appendCustomEntry('pikins.undo');
  current.appendMessage(user('HIDDEN_FAILED_PRIVATE_TEXT', 14)); current.appendMessage(assistant('Failed answer', 15, 'error'));
  current.appendMessage(user('After the hidden failure', 16)); current.appendMessage(assistant('Current complete answer', 17));
  current.appendCustomEntry(PEER_OUTGOING, { exchangeId: 'current-exchange' });
  Object.assign(bot, { sessionFile: current.getSessionFile(), hiddenTurnTimes: [14], memory: ['Keep my memory'], subagentSettings: { explore: { modelKey: 'openai/gpt-4o-mini', thinking: 'off' }, work: { modelKey: 'openai/o3-mini', thinking: 'high' } }, avatarVariant: 7, workspace: path.join(root, 'workspace'), summary: 'PRE_CLEAR_SUMMARY' });
  store.data.handoffs = [
    { id: 'current-exchange', fromId: bot.id, toId: 'builtin-docfoo', question: 'Current exchange', answer: 'Current exchange answer', status: 'done', createdAt: 18 },
    { id: 'cleared-exchange', fromId: bot.id, toId: 'builtin-docfoo', question: 'PRE_CLEAR_EXCHANGE', answer: 'Old exchange answer', status: 'done', createdAt: 1 }
  ];
  const ref = image(png); put(path.join(root, 'chat-images', `${ref.id}.original`), png); put(path.join(root, 'chat-images', `${ref.id}.json`), JSON.stringify({ ...ref, persisted: true }));
  put(path.join(root, 'chat-images', `${'e'.repeat(64)}.original`), 'UNREFERENCED_IMAGE');
  put(path.join(root, 'sessions', randomUUID(), 'old.jsonl'), 'DELETED_BOT_PRIVATE_TEXT');
  put(path.join(root, 'workspace', 'heavy-output.bin'), 'WORKSPACE_PRIVATE_FILES'); put(path.join(root, 'plugins', 'docfoo', 'docfoo.exe'), 'HEAVY_BINARY');
  put(path.join(root, 'pi', 'credentials.dpapi'), 'DESTINATION_PROVIDER_SECRET'); put(path.join(root, 'Partitions', `pikins-${bot.id}`, 'Cookies'), 'BROWSER_LOGIN');
  put(path.join(root, 'pi', 'models.json'), JSON.stringify({ command: 'SECRET_COMMAND', providers: { openai: { apiKey: 'MODEL_CONFIG_SECRET', baseUrl: 'https://example.invalid', modelOverrides: { 'gpt-4o-mini': { contextWindow: 64000, maxTokens: 2048, unknown: 'SECRET_OVERRIDE' } } } } }));
  const skillId = randomUUID(); store.data.skills = [{ id: skillId, name: 'portable-skill', description: 'My skill', color: '#507dab', installed: true, manualOnly: false, revision: 1, createdAt: 1, updatedAt: 1 }];
  put(path.join(root, 'skills', skillId, 'SKILL.md'), '---\nname: portable-skill\ndescription: My skill\n---\nDo this portable thing.\n');
  store.data.routines = [{ id: randomUUID(), botId: bot.id, name: 'Routine', prompt: 'Run later', schedule: { kind: 'interval', minutes: 5 }, enabled: true, running: false, nextRunAt: Date.now() + 300000, lastRunAt: 1, lastResult: 'PRE_CLEAR_ROUTINE_RESULT' }];
  store.data.composio.grants = [{ id: 'old-grant', botId: bot.id, toolkit: 'x', accountId: 'private-account', accountLabel: 'account', tools: [], sessionId: null, updatedAt: 1 }];
  store.data.composio.audit = [{ id: 'old-audit', botId: bot.id, toolkit: 'x', accountLabel: 'account', tool: 'TOOL', at: 1, status: 'success', summary: 'PRE_CLEAR_AUDIT' }];
  const library = path.join(root, 'external-library'); put(path.join(library, 'resources', 'paper', 'figure.png'), png2); put(path.join(library, 'resources', 'paper', 'not-shown.png'), 'NOT_A_DISPLAYED_FIGURE');
  store.data.docfoo.queries = [
    { id: 'visible-query', query: 'Current DocFoo query', library, scope: '', createdAt: 20, status: 'done', result: { answer: 'Current DocFoo answer\n![Figure](paper/figure.png)', citations: [], figures: [{ path: 'paper/figure.png' }, { path: 'paper/not-shown.png' }], model: 'model' } },
    { id: 'cleared-query', query: 'PRE_CLEAR_DOCFOO_QUERY', library, scope: '', createdAt: 1, status: 'done', hidden: true, result: { answer: 'PRE_CLEAR_DOCFOO_ANSWER', citations: [], figures: [], model: 'model' } }
  ];
  await store.save(); return { store, bot, current, ref, skillId, old };
}

 test('snapshot includes only every bot’s current branch and referenced images, never cleared/workspace/heavy/secret data', () => fixture(async root => {
  const { store, bot, skillId } = await seed(root), stage = path.join(root, 'stage');
  store.data.docfoo.queries[0].result.figures[0].url='file:///old-machine/docfoo/resources/paper/figure.png';store.data.handoffs[0].docfooQueryId='visible-query';
  store.data.compaction={thresholdTokens:464000};store.data.composio.connectionId='PRIVATE_CONNECTION_BINDING';
  put(path.join(root,'composio-auth.dpapi'),'PRIVATE_BROWSER_CREDENTIAL');await store.save();
  const manifest = collectBackup(root, stage);
  const text = manifest.files.filter(f => !f.path.endsWith('.original')).map(f => readFileSync(path.join(stage, f.path), 'utf8')).join('\n');
  for (const omitted of ['PRE_CLEAR_', 'ABANDONED_BRANCH_', 'HIDDEN_FAILED_', 'WORKSPACE_PRIVATE', 'DELETED_BOT_', 'BROWSER_LOGIN', 'DESTINATION_PROVIDER_SECRET', 'MODEL_CONFIG_SECRET', 'SECRET_COMMAND', 'SECRET_OVERRIDE', 'NOT_A_DISPLAYED', 'PRIVATE_CONNECTION_BINDING', 'PRIVATE_BROWSER_CREDENTIAL']) assert.ok(!text.includes(omitted), omitted);
  assert.equal(manifest.images, 2); assert.equal(manifest.files.filter(f => f.path.startsWith('sessions/')).length, 1);
  assert.ok(manifest.files.some(f => f.path === `skills/${skillId}/SKILL.md`)); assert.ok(!manifest.files.some(f => f.path.includes('workspace') || f.path.includes('credentials') || f.path.includes('Partitions')));
  assert.ok(readFileSync(path.join(stage, `sessions/${bot.id}/current.jsonl`), 'utf8').includes('pikins-backup-image'));
  const target = path.join(root, 'other-machine'); prepareBackupContent(stage, target);
  const restored = JSON.parse(readFileSync(path.join(stage, 'pikins.json'))), restoredBot = restored.bots.find(b => b.id === bot.id);
  assert.equal(restoredBot.workspace, null); assert.equal(restoredBot.avatarVariant, 7); assert.deepEqual(restoredBot.memory, ['Keep my memory']); assert.deepEqual(restoredBot.subagentSettings, bot.subagentSettings);
  assert.equal(restoredBot.sessionFile, path.join(target, 'sessions', bot.id, 'current.jsonl')); assert.equal(restored.routines[0].enabled, false); assert.equal(restored.routines[0].lastResult, '');
  assert.deepEqual(restored.compaction,{thresholdTokens:464000});assert.equal(restored.composio.connectionId,undefined);
  assert.ok(!manifest.files.some(file=>file.path==='composio-auth.dpapi'));
  assert.deepEqual(restored.composio.grants, []); assert.notEqual(restored.composio.userId, ''); assert.equal(restored.handoffs.length, 1);
  assert.equal(restored.docfoo.library, null); assert.equal(restored.docfoo.queries.length, 1); assert.equal(restored.docfoo.queries[0].result.figures.length, 1);
  const reopened = SessionManager.open(path.join(stage, 'sessions', bot.id, 'current.jsonl'));
  assert.equal(reopened.getHeader().cwd, path.join(target, 'agents', bot.id));
  const messages = transcriptMessages({ sessionManager: reopened }, [], [], () => image(png));
  assert.deepEqual(messages.filter(m => m.role === 'user').map(m => m.text), ['Current request', 'After the hidden failure']); assert.equal(messages[0].images[0].id, image(png).id);
  const docfoo = new Docfoo(new Store(stage), () => {}, undefined, { library: path.join(root, 'new-library'), directory: root, connections: { options: () => [], preferred: () => null }, chatFigure: id => ({ bytes: readFileSync(path.join(stage, 'chat-images', `${id}.original`)), file: path.join(stage, 'chat-images', `${id}.original`) }) });
  assert.equal(docfoo.image('visible-query', 'paper/figure.png').data, png2.toString('base64'));
  assert.deepEqual(docfoo.figureForBot(bot.id,'file:///old-machine/docfoo/resources/paper/figure.png').bytes,png2);
  assert.throws(()=>docfoo.figureForBot(randomUUID(),'file:///old-machine/docfoo/resources/paper/figure.png'),/not a DocFoo figure/);
  assert.throws(() => docfoo.image('visible-query', '../../unrelated.png'), /not referenced/);
}));

test('freshly cleared, unpersisted Pi sessions stay empty rather than falling back to archived chats', () => fixture(async root => {
  const { store, bot } = await seed(root), empty = SessionManager.create(root, path.join(root, 'sessions', bot.id));
  bot.sessionFile = empty.getSessionFile(); assert.equal(existsSync(bot.sessionFile), false); await store.save();
  const stage = path.join(root, 'stage'), manifest = collectBackup(root, stage); prepareBackupContent(stage, root);
  assert.equal(manifest.files.some(f => f.path.startsWith('sessions/')), false);
  assert.equal(JSON.parse(readFileSync(path.join(stage, 'pikins.json'))).bots.find(b => b.id === bot.id).sessionFile, null);
}));

test('a DocFoo reply cleared only in its own chat remains intact when still visible in a current caller exchange', () => fixture(async root => {
  const { store } = await seed(root), query = store.data.docfoo.queries[0];
  query.hidden = true; query.query = 'CLEARED_DOCFOO_QUESTION'; store.data.handoffs[0].docfooQueryId = query.id; store.data.handoffs[0].answer = query.result.answer; await store.save();
  const stage = path.join(root, 'stage'); collectBackup(root, stage); prepareBackupContent(stage, root);
  const data = JSON.parse(readFileSync(path.join(stage, 'pikins.json'))), kept = data.docfoo.queries[0];
  assert.equal(kept.hidden, true); assert.equal(kept.query, ''); assert.equal(kept.result.answer, query.result.answer); assert.equal(kept.result.figures.length, 1);
  assert.equal(data.handoffs[0].answer, query.result.answer); assert.equal(data.docfoo.queries.length, 1);
  const docfoo = new Docfoo(new Store(stage), () => {}); assert.deepEqual(docfoo.messages(), []);
}));

test('device-local DocFoo study threads and their hidden answers never enter portable backups', () => fixture(async root => {
  const { store } = await seed(root), commentId = randomUUID();
  store.data.docfoo.studyDocuments = [{ id: randomUUID(), library: path.join(root, 'private-library'), file: 'paper/content.md', comments: [{ id: commentId, question: 'DEVICE_LOCAL_STUDY_QUESTION', context: 'DEVICE_LOCAL_STUDY_CONTEXT', anchor: { revision: 'a'.repeat(64), start: 0, end: 5, text: 'Quote', prefix: '', suffix: '' }, createdAt: 1, updatedAt: 1, status: 'done', queryId: 'study-query' }] }];
  store.data.docfoo.queries.push({ id: 'study-query', studyCommentId: commentId, hidden: true, query: 'DEVICE_LOCAL_STUDY_PROMPT', library: path.join(root, 'private-library'), scope: 'paper', status: 'done', createdAt: 1, result: { answer: 'DEVICE_LOCAL_STUDY_ANSWER', citations: [], figures: [], model: 'fixture' } }); await store.save();
  const stage = path.join(root, 'study-stage'); collectBackup(root, stage);
  const exported = readFileSync(path.join(stage, 'pikins.json'), 'utf8'); assert.ok(!exported.includes('DEVICE_LOCAL_STUDY_')); assert.ok(!exported.includes('private-library')); assert.equal(JSON.parse(exported).docfoo.studyDocuments, undefined);
  prepareBackupContent(stage, root); const restored = new Store(stage).data.docfoo;
  assert.deepEqual(restored.studyDocuments, []); assert.ok(!restored.queries.some(query => query.id === 'study-query'));
  assert.equal(store.data.docfoo.studyDocuments[0].comments.length, 1);
}));

 test('compaction remains resumable without including abandoned branch summaries', () => fixture(async root => {
  const { store, bot, current } = await seed(root), first = current.getBranch().find(e => e.type === 'message' && e.message.role === 'user');
  current.appendCompaction('CURRENT_COMPACTION_CONTEXT', first.id, 500); await store.save();
  const stage = path.join(root, 'stage'); collectBackup(root, stage); prepareBackupContent(stage, root);
  const manager = SessionManager.open(path.join(stage, 'sessions', bot.id, 'current.jsonl'));
  assert.ok(manager.buildSessionContext().messages.some(m => m.role === 'compactionSummary' && m.summary === 'CURRENT_COMPACTION_CONTEXT'));
  assert.ok(transcriptMessages({ sessionManager: manager }).some(m => m.role === 'compaction'));
}));

test('SDK context edits survive portable snapshots without changing raw conversation history',()=>fixture(async root=>{
  const {store,bot,current}=await seed(root);
  const target=current.getBranch().find(entry=>entry.type==='message'&&entry.message.role==='assistant'&&entry.message.content.some(part=>part.type==='text'&&part.text==='Current answer'));
  current.appendContextEdit(target.id,{content:'Replacement model context'});await store.save();
  const stage=path.join(root,'context-edit-stage');collectBackup(root,stage);prepareBackupContent(stage,root);
  const restored=SessionManager.open(path.join(stage,'sessions',bot.id,'current.jsonl'));
  assert.ok(restored.buildSessionContext().messages.some(message=>message.role==='assistant'&&message.content.some(part=>part.type==='text'&&part.text==='Replacement model context')));
  assert.ok(transcriptMessages({sessionManager:restored}).some(message=>message.text==='Current answer'));
  assert.ok(restored.getBranch().some(entry=>entry.type==='context_edit'&&entry.targetId===target.id));
}));

 test('encrypted snapshots authenticate content and reject wrong passphrases/tampering before extraction', () => fixture(async root => {
  const {store}=await seed(root); const stage = path.join(root, 'stage'), manifest = collectBackup(root, stage), encrypted = path.join(root, 'snapshot.pkbak');
  await encryptBackup(stage, encrypted, pass, manifest); const bytes = readFileSync(encrypted);
  assert.ok(!bytes.includes('Current request')); assert.ok(!bytes.includes(pass));
  const before = profileText(store.file);
  await assert.rejects(decryptBackup(encrypted, path.join(root, 'wrong.zip'), 'a wrong but long passphrase'), /incorrect or.*corrupt/); assert.equal(existsSync(path.join(root, 'wrong.zip')), false);
  const corrupt = Buffer.from(bytes); corrupt[corrupt.length - 1] ^= 1; put(path.join(root, 'corrupt.pkbak'), corrupt);
  await assert.rejects(decryptBackup(path.join(root, 'corrupt.pkbak'), path.join(root, 'bad.zip'), pass), /incorrect or.*corrupt/);
  assert.equal(profileText(store.file), before);
  await decryptBackup(encrypted, path.join(root, 'good.zip'), pass); await extractBackup(path.join(root, 'good.zip'), path.join(root, 'unpacked'));
  prepareBackupContent(path.join(root, 'unpacked'), path.join(root, 'destination'));
}));

 test('strict paths, checksums, quotas, model secret exclusion and image-token scope', () => fixture(async root => {
  for (const p of ['../pikins.json', '/pikins.json', 'C:/pikins.json', 'sessions\\x\\current.jsonl', 'pi/credentials.dpapi', 'skills/../SKILL.md', 'chat-images/nope.original']) assert.throws(() => backupRelative(p));
  assert.deepEqual(portableModels({ providers: { p: { apiKey: 'SECRET', models: ['custom'], modelOverrides: { m: { maxTokens: 100, command: 'SECRET' } } } } }), { providers: { p: { modelOverrides: { m: { maxTokens: 100 } } } } });
  const merged=mergeRestoredModels({providers:{p:{apiKey:'LOCAL_SECRET',modelOverrides:{m:{contextWindow:100,maxTokens:10,headers:{Authorization:'LOCAL_HEADER_SECRET'}}}}}},{providers:{p:{modelOverrides:{m:{contextWindow:200}}}}});
  assert.equal(merged.providers.p.apiKey,'LOCAL_SECRET');assert.equal(merged.providers.p.modelOverrides.m.contextWindow,200);assert.equal(merged.providers.p.modelOverrides.m.maxTokens,undefined);assert.equal(merged.providers.p.modelOverrides.m.headers.Authorization,'LOCAL_HEADER_SECRET');
  const figures = [{ path: 'one.png' }, { path: 'two.png' }]; assert.deepEqual(displayedFigures('![One](one.png)\n```\n![Two](two.png)\n```', figures), [figures[0]]);
  await seed(root); const stage = path.join(root, 'stage'); assert.throws(() => collectBackup(root, stage, 10), /500 MB/);
  const good = path.join(root, 'good'); collectBackup(root, good); put(path.join(good, 'pikins.json'), '{}'); assert.throws(() => prepareBackupContent(good, root), /checksum/);
  async function zip(entries, output) { const z = new yazl.ZipFile(); const writing = pipeline(z.outputStream, createWriteStream(output)); for (const [name, value, mode] of entries) z.addBuffer(Buffer.from(value), name, { mode, compress: true }); z.end(); await writing; }
  for (const [name, entries] of [
    ['unknown', [['pi/credentials.dpapi', 'secret']]],
    ['linked', [['pikins.json', 'linked', 0o120777]]],
    ['duplicate', [['pikins.json', '{}'], ['pikins.json', '{}']]]
  ]) { const file = path.join(root, `${name}.zip`); await zip(entries, file); await assert.rejects(extractBackup(file, path.join(root, name))); }
  const quota = path.join(root, 'quota.zip'); await zip([['pikins.json', 'x'.repeat(500)]], quota); await assert.rejects(extractBackup(quota, path.join(root, 'quota'), 10), /expansion limit/);
}));

 test('restore transaction rolls back failures, survives a crash, retains one bounded recovery copy and never replaces credentials', () => fixture(async root => {
  const { store, bot } = await seed(root), before = profileText(store.file); await store.close();
  put(path.join(root,'pikins.json'),before);
  function prepared(name) { const dir = path.join(root, name); collectBackup(root, dir); prepareBackupContent(dir, root); return dir; }
  const next = prepared('next'), recovery = prepared('recovery');
  assert.throws(() => installRestore(root, next, recovery, [bot.id], relative => { if (relative === 'sessions') throw new Error('simulated disk failure'); }), /simulated/);
  assert.equal(profileText(store.file), before); assert.equal(readFileSync(path.join(root, 'pi', 'credentials.dpapi'), 'utf8'), 'DESTINATION_PROVIDER_SECRET');
  assert.equal(recoverRestore(root), false);
  const id = randomUUID(), transaction = path.join(root, '.koofr-restore-work', id); mkdirSync(path.join(transaction, 'old'), { recursive: true });
  const targets = ['pikins.json', 'sessions', 'skills', 'chat-images', 'pi/models.json', 'koofr-recovery'];
  atomicJson(path.join(root, '.koofr-restore.json'), { version: 1, id, phase: 'swapping', items: targets.map(relative => ({ relative, existed: existsSync(path.join(root, relative)) })), browserIds: [bot.id] });
  renameSync(path.join(root, 'pikins.json'), path.join(transaction, 'old', 'pikins.json')); put(path.join(root, 'pikins.json'), 'partial replacement');
  assert.equal(recoverRestore(root), false); assert.equal(readFileSync(path.join(root, 'pikins.json'),'utf8'), before);
  const incoming = prepared('incoming'), recovery2 = prepared('recovery2'); installRestore(root, incoming, recovery2, [bot.id]);
  assert.equal(recoverRestore(root), true); const cleared = []; await finishRestore(root, async id => { cleared.push(id); });
  assert.deepEqual(cleared, [bot.id]); assert.equal(recoverRestore(root), false); assert.ok(existsSync(path.join(root, 'koofr-recovery', 'pikins.json')));
  assert.equal(readFileSync(path.join(root, 'pi', 'credentials.dpapi'), 'utf8'), 'DESTINATION_PROVIDER_SECRET');
  assert.equal(readdirSync(path.join(root, 'sessions', bot.id)).length, 1); assert.ok(!readFileSync(path.join(root, 'koofr-recovery', 'sessions', bot.id, 'current.jsonl'), 'utf8').includes('PRE_CLEAR'));
}));

test('SQLite restore rolls back after database/sidecar moves and discards old sidecars on success',()=>fixture(async root=>{
  const {store}=await seed(root);await store.close();
  const prepared=name=>{const directory=path.join(root,name);collectBackup(root,directory);prepareBackupContent(directory,root);return directory;};
  const next=prepared('sqlite-next'),recovery=prepared('sqlite-recovery'),before=readFileSync(store.file);
  put(store.file+'-wal','old WAL sentinel');put(store.file+'-shm','old SHM sentinel');
  assert.throws(()=>installRestore(root,next,recovery,[],relative=>{if(relative==='pikins.sqlite-shm')throw new Error('late swap failure');}),/late swap failure/);
  assert.deepEqual(readFileSync(store.file),before);assert.equal(readFileSync(store.file+'-wal','utf8'),'old WAL sentinel');assert.equal(readFileSync(store.file+'-shm','utf8'),'old SHM sentinel');
  rmSync(store.file+'-wal');rmSync(store.file+'-shm');
  const incoming=prepared('sqlite-incoming'),recovery2=prepared('sqlite-recovery2');put(store.file+'-wal','stale WAL');put(store.file+'-shm','stale SHM');
  installRestore(root,incoming,recovery2,[]);await finishRestore(root,async()=>{});
  assert.equal(existsSync(store.file+'-wal'),false);assert.equal(existsSync(store.file+'-shm'),false);assert.ok(new Store(root).data.bots.length>0);
}));

async function davFixture(fn) {
  const files = new Map(), folders = new Set(), requests = []; let revision = 0, fault;
  const server = createServer(async (req, res) => {
    requests.push({ method: req.method, url: req.url, auth: req.headers.authorization });
    if (fault && fault(req, res)) return;
    if (req.headers.authorization !== `Basic ${Buffer.from('email@example.com:app-password').toString('base64')}`) { res.writeHead(401); res.end(); return; }
    const name = req.url.replace(/\/$/, '');
    if (req.method === 'PROPFIND') { res.writeHead(name === '/dav' || folders.has(name) ? 207 : 404); res.end(); return; }
    if (req.method === 'MKCOL') { const exists = folders.has(name); folders.add(name); res.writeHead(exists ? 405 : 201); res.end(); return; }
    if (req.method === 'GET') { const file = files.get(name); if (!file) { res.writeHead(404); res.end(); return; } res.writeHead(200, { ETag: file.etag, 'Content-Length': file.bytes.length }); res.end(file.bytes); return; }
    if (req.method === 'DELETE') { files.delete(name); res.writeHead(204); res.end(); return; }
    if (req.method === 'PUT') {
      const existing = files.get(name); if (req.headers['if-none-match'] === '*' && existing || req.headers['if-match'] && req.headers['if-match'] !== existing?.etag) { res.writeHead(412); res.end(); return; }
      const chunks = []; for await (const chunk of req) chunks.push(chunk); files.set(name, { bytes: Buffer.concat(chunks), etag: `"${++revision}"` }); res.writeHead(201); res.end(); return;
    }
    res.writeHead(405); res.end();
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const baseUrl = `http://127.0.0.1:${server.address().port}/dav/`;
  try { return await fn({ files, folders, requests, baseUrl, client: new KoofrClient('email@example.com', 'app-password', { baseUrl }), setFault: f => { fault = f; } }); }
  finally { server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); }
}

 test('WebDAV uses safe immutable publication, latest/previous retention and bounded downloads', () => fixture(root => davFixture(async ({ client, files, requests }) => {
  assert.match(await client.test(), /No PiKins snapshot/);
  for (let i = 1; i <= 3; i++) { const file = path.join(root, `snapshot-${i}.pkbak`); put(file, `encrypted snapshot ${i}`); await client.upload(file, i); }
  const indexFile = [...files.keys()].find(k => k.endsWith('/index.json')), index = JSON.parse(files.get(indexFile).bytes);
  assert.equal(index.latest.createdAt, 3); assert.equal(index.previous.createdAt, 2); assert.equal(files.size, 3);
  await client.download('previous', path.join(root, 'previous.pkbak')); assert.equal(readFileSync(path.join(root, 'previous.pkbak'), 'utf8'), 'encrypted snapshot 2');
  assert.ok(requests.some(r => r.method === 'MKCOL' && r.url.includes('/Koofr/PiKinsBackup')));
  assert.ok(requests.every(r => r.auth?.startsWith('Basic '))); assert.ok(!requests.some(r => r.url.includes('DocFooBackup')));
})));

 test('failed upload/promotion cannot destroy the latest snapshot; auth, redirects and missing snapshots fail clearly', () => fixture(root => davFixture(async ({ client, files, baseUrl, setFault }) => {
  const file = path.join(root, 'snapshot.pkbak'); put(file, 'encrypted fixture'); await client.upload(file, 1);
  const indexFile = [...files.keys()].find(k => k.endsWith('/index.json')), before = Buffer.from(files.get(indexFile).bytes);
  setFault((req, res) => { if (req.method === 'PUT' && req.url.endsWith('.pkbak')) { res.writeHead(503); res.end(); return true; } });
  await assert.rejects(client.upload(file, 2), /503/); assert.deepEqual(files.get(indexFile).bytes, before);
  setFault((req, res) => { if (req.method === 'PUT' && req.url.endsWith('/index.json')) { res.writeHead(412); res.end(); return true; } });
  await assert.rejects(client.upload(file, 2), /Another machine/); assert.deepEqual(files.get(indexFile).bytes, before); assert.equal(files.size, 2);
  setFault(undefined); await assert.rejects(client.download('previous', path.join(root, 'missing')), /No Previous/);
  await assert.rejects(new KoofrClient('email@example.com', 'wrong-password', { baseUrl }).test(), /app password/);
  setFault((req, res) => { res.writeHead(302, { Location: `${baseUrl}unexpected` }); res.end(); return true; }); await assert.rejects(client.test(), /reach Koofr/);
  setFault((req, res) => { res.writeHead(429); res.end(); return true; }); await assert.rejects(client.test(), /temporarily blocked/);
})));

 test('mount conflicts are not success, and oversized cloud responses are rejected before local restore writes', () => fixture(root => davFixture(async ({ client, folders, files, setFault }) => {
  const file = path.join(root, 'snapshot.pkbak'); put(file, 'encrypted fixture');
  setFault((req, res) => { if (req.method === 'MKCOL' && req.url.includes('/Koofr/')) { res.writeHead(409); res.end(); return true; } }); await client.upload(file, 1); assert.ok(folders.has('/dav/PiKinsBackup'));
  const indexFile = [...files.keys()].find(k => k.endsWith('/index.json')), record = JSON.parse(files.get(indexFile).bytes).latest;
  setFault((req, res) => { if (req.method === 'GET' && req.url.endsWith(record.name)) { res.writeHead(200, { 'Content-Length': BACKUP_MAX_DOWNLOAD + 1 }); res.end(); return true; } });
  await assert.rejects(client.download('latest', path.join(root, 'oversized')), /invalid size/); assert.equal(existsSync(path.join(root, 'oversized')), false);
})));

const seal = () => {
  const key = Buffer.alloc(32, 17);
  return { available: () => true, encrypt(value) { const iv = Buffer.alloc(12, 3), c = createCipheriv('aes-256-gcm', key, iv); const bytes = Buffer.concat([c.update(value), c.final()]); return Buffer.concat([iv, c.getAuthTag(), bytes]); }, decrypt(bytes) { const d = createDecipheriv('aes-256-gcm', key, bytes.subarray(0, 12)); d.setAuthTag(bytes.subarray(12, 28)); return Buffer.concat([d.update(bytes.subarray(28)), d.final()]).toString(); } };
};
const hooks = extra => ({ suspend: () => () => {}, confirm: async () => false, shutdown: async () => {}, browserIds: () => [], clearBrowser: async () => {}, restart: () => {}, ...extra });

test('corrupt optional Koofr settings disable the feature without preventing other app data from loading', () => fixture(root => {
  const store = new Store(root); put(path.join(root, 'koofr.json'), '{truncated');
  const service = new KoofrBackup(root, seal(), hooks()); assert.equal(service.state().enabled, false); assert.match(service.state().status, /could not be read/);
  assert.equal(new Store(root).bot(store.data.activeBotId).name, 'Chief');
}));

 test('optional-by-default, no cloud calls while disabled, no plaintext fallback or credential exposure', () => fixture(async root => {
  new Store(root); let calls = 0; const factory = () => ({ test: async () => { calls++; return 'Connected'; } });
  const service = new KoofrBackup(root, seal(), hooks(), factory);
  assert.equal(service.state().enabled, false); await assert.rejects(service.test(), /Enable Koofr/); await assert.rejects(service.backup(pass), /Enable Koofr/); assert.equal(calls, 0);
  service.configure({ enabled: true, email: 'email@example.com', password: 'app-password-private' });
  assert.ok(!readFileSync(path.join(root, 'koofr-password.dpapi')).includes('app-password-private')); assert.ok(!JSON.stringify(service.state()).includes('app-password-private'));
  await service.test(); assert.equal(calls, 1); service.configure({ enabled: false }); await assert.rejects(service.test(), /Enable Koofr/); assert.equal(calls, 1);
  const unavailable = new KoofrBackup(path.join(root, 'unavailable'), { ...seal(), available: () => false }, hooks(), factory);
  assert.throws(() => unavailable.configure({ enabled: true, email: 'email@example.com', password: 'private' }), /plaintext/); assert.equal(existsSync(path.join(root, 'unavailable', 'koofr-password.dpapi')), false);
}));

 test('worker-backed service validates before confirmation, cancellation changes nothing, successful restore keeps recovery and local secrets', () => fixture(async root => {
  const { store, bot } = await seed(root); let uploaded, confirmed = 0, allow = false, shutdown = 0, restarts = 0, suspended = 0; const cleared = [];
  const service = new KoofrBackup(root, seal(), hooks({
    suspend: async () => { suspended++; await store.flush(); return () => { suspended--; }; }, confirm: async summary => { confirmed++; assert.match(restoreWarning(summary), /current configuration and chats will get erased/); return allow; },
    shutdown: async () => { shutdown++; await store.close(); }, browserIds: () => [bot.id], clearBrowser: async id => { cleared.push(id); }, restart: () => { restarts++; }
  }), () => ({ upload: async file => { uploaded = readFileSync(file); }, download: async (_which, output) => { put(output, uploaded); } }));
  service.configure({ enabled: true, email: 'email@example.com', password: 'private-app-password' }); await service.backup(pass); assert.equal(suspended, 0); assert.equal(service.busy, false);
  bot.instructions = 'Destination instructions before restore'; await store.save(); const before = profileText(store.file);
  await assert.rejects(service.restore('latest', 'wrong but long passphrase'), /incorrect or.*corrupt/); assert.equal(confirmed, 0); assert.equal(profileText(store.file), before);
  await service.restore('latest', pass); assert.equal(confirmed, 1); assert.equal(shutdown, 0); assert.equal(profileText(store.file), before);
  allow = true; await service.restore('latest', pass); assert.equal(shutdown, 1); assert.equal(restarts, 1); assert.ok(cleared.includes(bot.id)); assert.equal(suspended, 0);
  const restored = new Store(root); assert.equal(restored.bot(bot.id).instructions, ''); assert.equal(restored.bot(bot.id).workspace, null); assert.equal(restored.data.routines[0].enabled, false);
  const recovery = JSON.parse(readFileSync(path.join(root, 'koofr-recovery', 'pikins.json'))), recoveredBot = recovery.bots.find(b => b.id === bot.id); assert.equal(recoveredBot.instructions, 'Destination instructions before restore');
  assert.equal(recoveredBot.sessionFile, path.join(root, 'koofr-recovery', 'sessions', bot.id, 'current.jsonl')); assert.ok(existsSync(recoveredBot.sessionFile));
  assert.equal(readFileSync(path.join(root, 'pi', 'credentials.dpapi'), 'utf8'), 'DESTINATION_PROVIDER_SECRET');
  const models = JSON.parse(readFileSync(path.join(root, 'pi', 'models.json'))); assert.equal(models.providers.openai.apiKey, 'MODEL_CONFIG_SECRET');
  assert.ok(existsSync(path.join(root, 'koofr-password.dpapi'))); assert.equal(service.state().enabled, true); assert.equal(readdirSync(path.join(root, '.koofr-work')).length, 0);
}));
