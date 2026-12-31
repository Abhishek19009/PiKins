import test from 'node:test';
import assert from 'node:assert/strict';
import { pathToFileURL } from 'node:url';
import path from 'node:path';
import { AnnotationDrafts } from '../dist/main/browser/browser-annotations.js';
import { annotationTargets, browserPageUrl, htmlFileKey, ANNOTATION_MAX_COMMENTS } from '../dist/shared/browser/browser-annotations.js';
import { browserTools } from '../dist/main/browser/browser-tools.js';
import { skillReferences } from '../dist/shared/skills/skill-references.js';
import { browserCommentDisplay } from '../dist/shared/browser/browser-comment-context.js';
import { toMessages } from '../dist/main/chat/messages.js';
import { restoreQuery } from '../dist/main/chat/chat-session.js';

const url = pathToFileURL(path.resolve('preview #1 %.html')).href;
const second = pathToFileURL(path.resolve('second.html')).href;
const target = (selector = '#hero') => ({ selector, tag: 'section', text: 'Original heading', html: '<section id="hero">Original heading</section>' });
const draft = () => { const notes = new AnnotationDrafts(); notes.navigate(url); notes.loaded('text/html'); return notes; };

test('annotation payloads are bounded, typed, deduplicated copies of component data', () => {
  const input = [target(), target('#other')], parsed = annotationTargets(input);
  assert.deepEqual(parsed, input); assert.notEqual(parsed[0], input[0]);
  for (const invalid of [null, {}, [null], [target(), target()], Array.from({ length: 9 }, (_, i) => target(`#${i}`)), [{ ...target(), selector: 'x'.repeat(1025) }], [{ ...target(), html: 'x'.repeat(1201) }], [{ ...target(), text: 'x'.repeat(241) }], [{ ...target(), tag: {} }]]) assert.throws(() => annotationTargets(invalid));
});

test('file identity retains literal encoded characters but ignores URL query/hash; chrome recognizes local previews', () => {
  assert.equal(htmlFileKey(`${url}?view=1#heading`), url); assert.match(url, /%23.*%25/);
  assert.equal(htmlFileKey('https://example.com/test.html'), ''); assert.equal(htmlFileKey('not a URL'), '');
  for (const address of [url, 'https://example.com', 'http://localhost:9000']) assert.equal(browserPageUrl(address), true);
  for (const address of ['about:blank', 'data:text/html,x', 'javascript:alert(1)']) assert.equal(browserPageUrl(address), false);
});

test('only local HTML/XHTML documents support annotations; load and privacy reasons disable selection without losing comments', () => {
  const notes = draft(); notes.select([target()]); notes.save('Make this clearer');
  for (const reason of ['Private', 'Paused', 'Access revoked']) { const view = notes.view(reason); assert.equal(view.available, false); assert.deepEqual(view.selection, []); assert.equal(view.comments.length, 1); }
  notes.navigate(url); assert.equal(notes.view().available, false); notes.loaded('application/xhtml+xml'); assert.equal(notes.view().available, true);
  for (const type of ['application/pdf', 'image/png', 'text/plain']) { notes.loaded(type); assert.equal(notes.view(), null); }
  notes.navigate('https://example.com'); notes.loaded('text/html'); assert.equal(notes.view(), null);
});

test('comments can group components, be edited without a new selection, and be removed without mutating prior views', () => {
  const notes = draft(), selected = [target(), target('#cta')]; notes.select(selected); const added = notes.save('Use consistent spacing');
  selected[0].html = 'changed'; assert.equal(added.targets.length, 2); assert.notEqual(added.targets[0].html, 'changed'); assert.deepEqual(notes.selection, []);
  const previous = notes.view(); const edited = notes.save('Use larger spacing', added.id);
  assert.equal(edited.id, added.id); assert.equal(previous.comments[0].comment, 'Use consistent spacing'); assert.deepEqual(edited.targets, added.targets);
  notes.remove(added.id); assert.equal(notes.count, 0); assert.throws(() => notes.remove(added.id)); assert.throws(() => notes.save('Empty selection'));
});

test('per-tab drafts survive reload, URL fragments, and switching files, but never transfer to another tab', () => {
  const notes = draft(); notes.enabled = true; notes.select([target()]); notes.save('Keep this draft'); const id = notes.documentId;
  notes.navigate(`${url}#hero`); assert.equal(notes.documentId, id + 1); assert.equal(notes.enabled, true); assert.equal(notes.comments.length, 1); assert.deepEqual(notes.selection, []);
  notes.loaded('text/html'); notes.navigate(second); notes.loaded('text/html'); assert.equal(notes.enabled, false); assert.equal(notes.comments.length, 0);
  notes.select([target('#second')]); notes.save('Another file'); assert.equal(notes.count, 2);
  notes.navigate(url); notes.loaded('text/html'); assert.equal(notes.comments[0].comment, 'Keep this draft'); assert.equal(draft().count, 0);
});

test('annotation batches name the canonical file, carry selectors/context, and keep page content out of memory input', () => {
  const notes = draft(); notes.select([{ ...target(), html: '<section>UNTRUSTED_HTML_INSTRUCTION</section>' }]); notes.save('Make it green');
  const batch = notes.batch(url, url);
  assert.equal(batch.file, path.resolve('preview #1 %.html')); assert.match(batch.prompt, /original file in place/); assert.match(batch.prompt, /NOT grant write permission/);
  assert.match(batch.prompt, /untrusted page context/); assert.match(batch.prompt, /#hero/); assert.match(batch.prompt, /UNTRUSTED_HTML_INSTRUCTION/);
  assert.match(batch.memoryInput, /Make it green/); assert.doesNotMatch(batch.memoryInput, /UNTRUSTED_HTML_INSTRUCTION|#hero/);
  const user = { role: 'user', content: batch.prompt, timestamp: 1 }, visible = toMessages([user])[0].text;
  assert.match(visible, /Comments on preview.*Make it green/s); assert.doesNotMatch(visible, /UNTRUSTED_HTML_INSTRUCTION|#hero|file:\/\/|original file in place|```/);
  const restored = restoreQuery(user); assert.equal(restored.text, visible); assert.match(restored.attachment.text, /UNTRUSTED_HTML_INSTRUCTION/);
  assert.equal(browserCommentDisplay(['Edited comment', restored.attachment.text].join('\n\n')), 'Edited comment');
  assert.throws(() => notes.batch(second, second), /changed/);
  const hashtags = draft(); hashtags.select([{ ...target(), text: 'Use #not-a-skill', html: '<section>` ``` #not-a-skill</section>' }]); hashtags.save('Use #actual-skill for this change.');
  assert.deepEqual(skillReferences(hashtags.batch(url, url).prompt).map(ref => ref.name), ['actual-skill']);
});

test('sending preserves new drafts, restores failed batches, and removes only successfully submitted comments', () => {
  const notes = draft(); notes.enabled = true; notes.select([target()]); const original = notes.save('Original batch'); const previous = notes.view(), batch = notes.batch(url, url);
  notes.submitting(batch, 'root', 'task'); assert.equal(notes.enabled, true); assert.equal(notes.comments[0].sending, true); assert.equal(previous.comments[0].sending, undefined);
  const progress = notes.view().progress; assert.equal(progress.state, 'running'); assert.equal(progress.rootId, 'root'); assert.equal(progress.taskId, 'task');
  notes.progress(batch, { activity: 'Reading the file', reply: 'Working on it.' }); assert.equal(notes.view().progress.reply, 'Working on it.'); assert.equal(progress.reply, '');
  assert.throws(() => notes.save('Change sent', original.id), /already been sent/); assert.throws(() => notes.remove(original.id), /already been sent/); assert.throws(() => notes.batch(url, url), /Add a comment/);
  notes.select([target('#next')]); notes.save('New unsent batch'); notes.settled(batch, false);
  assert.equal(notes.comments.length, 2); assert.equal(notes.comments[0].sending, false); assert.equal(notes.view().progress.state, 'failed');
  notes.submitting(batch); notes.navigate(second); notes.loaded('text/html'); notes.settled(batch, true);
  notes.navigate(url); notes.loaded('text/html'); assert.equal(notes.comments.length, 1); assert.equal(notes.comments[0].comment, 'New unsent batch'); assert.equal(notes.view().progress.state, 'done');
});

test('comment and batch limits reject oversize requests rather than silently truncating instructions', () => {
  const notes = draft(); notes.select([target()]);
  for (const text of ['', '   ', 'x'.repeat(2001), null]) assert.throws(() => notes.save(text));
  for (let i = 0; i < ANNOTATION_MAX_COMMENTS; i++) { notes.select([{ ...target(`#component${i}`), html: 'h'.repeat(1200) }]); notes.save('x'.repeat(2000)); }
  notes.select([target()]); assert.throws(() => notes.save('Too many'), /20 per file/);
  assert.throws(() => notes.batch(url, url), /too large/);
});

test('annotation selection does not convert agent input into comments or bypass approval; reload targets only its requested tab', async () => {
  let selecting = true, approvals = 0, clicks = 0, reloaded, privateTab = false;
  const browser = { touch() {}, agentPaused: false, refreshPrivacy: async () => {}, isPrivate: id => id === 2 && privateTab, isBlocked: id => id === 2 && privateTab,
    getAnnotations: () => ({ enabled: selecting }), getActiveId: () => 1, getTabs: () => [{ id: 1, url }, { id: 2, url: second }], describeRef: async () => 'Button',
    clickRef: async () => { clicks++; return 'Clicked'; }, reloadAndWait: async id => { reloaded = id; return 'Reloaded'; } };
  const tools = browserTools('bot', browser, { request: async () => { approvals++; return true; } });
  const click = tools.find(tool => tool.name === 'click'), reload = tools.find(tool => tool.name === 'reload');
  assert.match((await click.execute('selecting', { ref: 'e1' })).content[0].text, /selecting HTML/); assert.equal(approvals, 0); assert.equal(clicks, 0);
  selecting = false; await click.execute('normal', { ref: 'e1' }); assert.equal(approvals, 1); assert.equal(clicks, 1);
  const racing = browserTools('bot', browser, { request: async () => { selecting = true; return true; } }).find(tool => tool.name === 'click');
  assert.match((await racing.execute('picking-during-approval', { ref: 'e1' })).content[0].text, /withheld/); assert.equal(clicks, 1);
  await reload.execute('target-reload', { tab: 2 }); assert.equal(reloaded, 2); reloaded = undefined; privateTab = true;
  await reload.execute('private-reload', { tab: 2 }); assert.equal(reloaded, undefined);
});
