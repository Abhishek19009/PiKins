import assert from 'node:assert/strict';
import { readFile, stat, readdir } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createSiteServer } from '../serve.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const html = await readFile(path.join(root, 'index.html'), 'utf8');
const css = await readFile(path.join(root, 'styles.css'), 'utf8');
const nativeMotion = await readFile(path.join(root, 'assets/brand/team/motion.css'), 'utf8');
const manifest = JSON.parse(await readFile(path.join(root, 'assets/screenshots/manifest.json'), 'utf8'));
const review = JSON.parse(await readFile(path.join(root, 'captures-review/manifest.json'), 'utf8'));
const ids = [...html.matchAll(/\bid="([^"]+)"/g)].map(match => match[1]);
assert.equal(ids.length, new Set(ids).size, 'HTML IDs must be unique');
for (const [, id] of html.matchAll(/href="#([^"]+)"/g)) assert.ok(ids.includes(id), `Missing anchor #${id}`);
for (const [, references] of html.matchAll(/(?:aria-labelledby|aria-controls)="([^"]+)"/g)) {
  for (const id of references.split(' ')) assert.ok(ids.includes(id), `Missing ARIA reference ${id}`);
}
for (const [, relative] of html.matchAll(/(?:src|href|srcset|data-light|data-dark)="(\.\/[^"#]+)"/g)) {
  assert.ok((await stat(path.resolve(root, relative))).isFile(), `Missing asset ${relative}`);
}
const featureOrder = ['work', 'docfoo', 'browser', 'connections', 'marimo', 'control', 'study', 'telegram'];
assert.deepEqual([...html.matchAll(/<section\b[^>]*class="[^"]*\bchapter\b[^"]*"[^>]*id="([^"]+)"/g)].map(match => match[1]), featureOrder, 'Feature sections follow the requested teammates-first order');
const featureNav = html.match(/<nav aria-label="Feature sections">([\s\S]*?)<\/nav>/)[1];
assert.deepEqual([...featureNav.matchAll(/href="#([^"]+)"/g)].map(match => match[1]), featureOrder, 'Navigation matches section order');
assert.match(html, /class="feature-explorer wrap"[^>]*data-feature-explorer/, 'Features share one selectable content area');
assert.match(html, /<h2 id="feature-heading">Explore features<\/h2>/, 'Give the feature explorer a visible heading');
assert.match(html, /class="feature-content"/, 'Keep selected feature content below its navigation');
assert.ok(!/feature-picker|feature-select/.test(html + css), 'Mobile uses the same visible feature links, not a duplicate dropdown');
assert.match(css, /@media \(max-width: 720px\)[\s\S]*?\.feature-index nav \{ display: grid; grid-template-columns: repeat\(2, minmax\(0, 1fr\)\); \}/, 'Mobile features form a two-column grid');
const featureNames = [...featureNav.matchAll(/<span>\d{2}<\/span>([^<]+)<\/a>/g)].map(match => match[1]);
assert.equal(featureNames.length, featureOrder.length, 'Keep all eight full feature names in the shared navigation');
const featureLabels = featureNames.map((name, i) => `${String(i + 1).padStart(2, '0')} / ${name}`);
assert.deepEqual([...html.matchAll(/class="chapter-number eyebrow">([^<]+)<\/span>/g)].map(match => match[1]), featureLabels, 'Numbered chapter labels match the feature tabs exactly');
const teammateChapter = html.match(/<section class="chapter chapter--wide" id="work"[\s\S]*?<\/section>/)[0];
const teammateViews = [
  ['work-handoff', 'Chief delegation'],
  ['work-routines', 'Routines'],
  ['work-teammate', 'Customization & memory'],
  ['work-models', 'Any model'],
  ['work-skills', 'Skills'],
  ['work-documents', 'Office'],
];
assert.deepEqual([...teammateChapter.matchAll(/<button\b[^>]*aria-controls="([^"]+)"[^>]*>([^<]+)<\/button>/g)].map(([, id, label]) => [id, label.replaceAll('&amp;', '&')]), teammateViews, 'Teammates tabs use the requested names and order');
assert.deepEqual([...teammateChapter.matchAll(/<figure class="gallery-panel" id="([^"]+)"/g)].map(match => match[1]), teammateViews.map(([id]) => id), 'Teammates panels match the tab order');
assert.match(teammateChapter, /<p id="work-description" aria-live="polite" aria-atomic="true">[^<]*report back to Chief\. This is a similar feature as Chief of Staff in GrokBot\.<\/p>/, 'Chief delegation includes the comparison in its accessible default description');
assert.match(teammateChapter, /data-description-target="work-description"/, 'Teammates gallery controls its summary paragraph');
const teammateDescriptions = [...teammateChapter.matchAll(/data-description="([^"]+)"/g)].map(match => match[1]);
assert.equal(teammateDescriptions.length, 5, 'Every other Teammates view has its own brief description');
assert.equal(new Set(teammateDescriptions).size, 5, 'Teammates descriptions are distinct');
assert.ok(teammateDescriptions.every(text => text.length > 50), 'Descriptions explain each feature, not just its label');
const docfooChapter = html.match(/<section class="chapter chapter--wide" id="docfoo"[\s\S]*?<\/section>/)[0];
assert.match(docfooChapter, /<p id="docfoo-description" aria-live="polite" aria-atomic="true">DocFoo indexes papers, books and documents into a knowledge graph\.[^<]*hard refusal[^<]*repeated agentic searches[^<]*bots’ context clean[^<]*exact sources[^<]*sensitive medical applications\.<\/p>/, 'DocFoo retains the revised source-grounding description as its accessible default');
assert.match(docfooChapter, /data-description-target="docfoo-description"/, 'DocFoo gallery controls its own summary paragraph');
const docfooDescriptions = [...docfooChapter.matchAll(/<figure[^>]*id="([^"]+)"[^>]*data-description="([^"]+)"/g)].map(([, id, text]) => [id, text]);
assert.deepEqual(docfooDescriptions.map(([id]) => id), ['research-library', 'research-retrieval', 'research-boundary'], 'Collection, retrieval replay and evidence limits each have a description');
assert.equal(new Set(docfooDescriptions.map(([, text]) => text)).size, 3, 'DocFoo descriptions are distinct');
assert.ok(docfooDescriptions.every(([, text]) => text.length > 50), 'DocFoo descriptions explain the selected view');
const appsChapter = html.match(/<section class="chapter" id="connections"[\s\S]*?<\/section>/)[0];
assert.match(appsChapter, /<h2 id="connections-title">Integrate 1,500\+ apps through Composio\.<\/h2>/, 'Apps uses the requested integration heading');
assert.match(appsChapter, /<p id="apps-description" aria-live="polite" aria-atomic="true">Connect external apps,[^<]*By providing app access,[^<]*all destructive actions require your approval first\.[^<]*Google products, news, office apps[^<]*LinkedIn and X\.<\/p>/, 'Apps retains the revised access, approval and platform copy as its accessible default');
assert.match(appsChapter, /data-description-target="apps-description"/, 'Apps gallery controls its summary paragraph');
const appsDescriptions = [...appsChapter.matchAll(/<figure[^>]*id="([^"]+)"[^>]*data-description="([^"]+)"/g)].map(([, id, text]) => [id, text]);
assert.deepEqual(appsDescriptions.map(([id]) => id), ['apps-app-access', 'apps-app-result'], 'Tool access and App result each have a description');
assert.equal(new Set(appsDescriptions.map(([, text]) => text)).size, 2, 'Apps descriptions are distinct');
assert.ok(appsDescriptions.every(([, text]) => text.length > 50), 'Apps descriptions explain the selected view');
const marimoChapter = html.match(/<section class="chapter chapter--wide" id="marimo"[\s\S]*?<\/section>/)[0];
assert.match(marimoChapter, /<p>Marimo notebooks are excellent tools for knowledge workers\. Unlike Jupyter notebooks, <a href="https:\/\/marimo\.io\/">marimo<\/a> notebooks are reactive and stored as plain Python files, making them highly portable\. PiKins offers first-class integration with marimo, allowing you to visualize, edit, and collaborate on notebooks with your teammates directly within PiKins\.<\/p>/, 'Marimo uses the supplied integration copy and links to its official site');
const heroSummary = html.match(/<div class="hero-summary">([\s\S]*?)<\/div>/)[1];
assert.match(heroSummary, /We achieve this by integrating <a[^>]*>DocFoo<\/a>, a reliable, non-agentic retrieval engine\. See <a href="#docfoo" data-feature-link>DocFoo integration<\/a> for more details\./, 'Intro uses the shorter DocFoo copy and links to the DocFoo feature');
assert.ok(!heroSummary.includes("DocFoo's responses are rich"), 'Remove the previous long DocFoo introduction');
const browserChapter = html.match(/<section class="chapter chapter--wide" id="browser"[\s\S]*?<\/section>/)[0];
assert.deepEqual([...browserChapter.matchAll(/<button\b[^>]*aria-controls="([^"]+)"[^>]*>([^<]+)<\/button>/g)].map(([, id, label]) => [id, label]), [
  ['browser-persistent', 'Persistent browser'], ['browser-editing', 'Editing workflow'],
], 'Browser offers the two requested sub-tabs in order');
assert.deepEqual([...browserChapter.matchAll(/<div class="gallery-panel" id="([^"]+)"/g)].map(match => match[1]), ['browser-persistent', 'browser-editing'], 'Browser has two associated panels');
assert.match(browserChapter, /data-copy-target="browser-copy"/, 'Browser presents its selected heading and copy above the gallery tabs');
assert.ok(!browserChapter.includes('>Browser.</h2>'), 'No redundant floating Browser heading');
assert.match(browserChapter, /id="browser-persistent-copy" data-gallery-copy><h2 id="browser-title">Persistent browser\.<\/h2>/, 'Persistent browser uses the shared feature heading level');
const persistentPanel = browserChapter.slice(browserChapter.indexOf('<div class="gallery-panel" id="browser-persistent"'), browserChapter.indexOf('<div class="gallery-panel" id="browser-editing"'));
assert.match(persistentPanel, /Each teammate in PiKins gets a separate browser instance[^<]*navigate webpages[^<]*set routine[^<]*sensitive information and login details[^<]*pause or block access to specific webpages\./, 'Persistent browser explains independent instances, interaction and access controls');
assert.ok(!/data-comparison|gallery-placeholder/.test(persistentPanel), 'Persistent browser has real content, separate from the editing comparison');
assert.deepEqual([...persistentPanel.matchAll(/data-screenshot="([^"]+)"/g)].map(match => match[1]), ['persistent-browser'], 'Persistent browser includes its genuine public Google Maps capture');
const editingPanel = browserChapter.slice(browserChapter.indexOf('<div class="gallery-panel" id="browser-editing"'));
assert.match(editingPanel, /<h2 id="browser-editing-title">Convenient DOM-based editing workflow<\/h2><p>Select an element in the preview,[^<]*you review the updated page in the same preview\.<\/p>/, 'The editing workflow uses the requested heading and retains its description');
for (const detail of ['Element-linked comments', 'Local HTML source edits', 'Before/after preview']) assert.ok(editingPanel.includes(`<li>${detail}</li>`), `Editing workflow retains ${detail}`);
assert.match(editingPanel, /data-comparison/, 'The original comparison lives in Editing workflow');
assert.deepEqual([...editingPanel.matchAll(/data-screenshot="([^"]+)"/g)].map(match => match[1]), ['browser-before', 'browser-after'], 'Editing workflow keeps both original image links');
const securityChapter = html.match(/<section class="chapter" id="control"[\s\S]*?<\/section>/)[0];
const securityViews = [
  ['control-questions', 'Clarifying questions'],
  ['control-document-approval', 'Code execution'],
  ['control-notebook-approval', 'Notebook write'],
];
assert.deepEqual([...securityChapter.matchAll(/<button\b[^>]*aria-controls="([^"]+)"[^>]*>([^<]+)<\/button>/g)].map(([, id, label]) => [id, label]), securityViews, 'Security retains three sub-tabs without Live Python');
assert.deepEqual([...securityChapter.matchAll(/<figure class="gallery-panel" id="([^"]+)"/g)].map(match => match[1]), securityViews.map(([id]) => id), 'Security panels match its remaining sub-tabs');
assert.match(securityChapter, /<p>To increase security, PiKins scopes file reads and writes[^<]*Access outside that workspace requires separate approval\.[^<]*File writes, edits and destructive operations require your permission\.[^<]*clarification questions in the conversation before they act\.<\/p>/, 'Security explains file scoping, approvals and clarification questions');
assert.ok(!html.includes('python-approval'), 'Retired Live Python view is absent from every page fallback');
assert.equal((html.match(/<h1\b/g) || []).length, 1, 'One primary heading');
const headline = html.match(/<h1[^>]*>([\s\S]*?)<\/h1>/)[1];
assert.equal(headline.replace(/<[^>]*>/g, '').replace(/\s+/g, ' ').trim(), 'Reliable teammates for knowledge workers.');
assert.equal((headline.match(/class="headline-line /g) || []).length, 2, 'Two typographic headline lines');
assert.equal((headline.match(/class="headline-word"/g) || []).length, 5, 'Reveal whole words, not individual letters');
assert.equal((headline.match(/class="headline-pixel /g) || []).length, 4, 'Four small avatar-colored accents');
assert.match(headline, /class="headline-underline" aria-hidden="true"/, 'Underline beneath teammates is decorative');
assert.ok(!/headline-focus-in|filter:\s*blur\(/.test(css), 'Remove the rejected focus/blur reveal');
assert.match(html, /id="hero-title" data-headline-state="settled"/, 'The no-JS and reduced-motion default is the complete headline');
assert.ok(!/Requirements and setup|id="faq"|href="#faq"|>Credits<|on your desktop/.test(html), 'Removed standalone requirements section, old FAQ navigation, Credits link and old tagline');
assert.ok(!/class="foundation"/.test(html), 'Replace the four-column feature strip');
const questions = html.match(/<section class="common-questions" id="questions" aria-labelledby="questions-heading">([\s\S]*?)<\/section>/)?.[1];
assert.ok(questions, 'Q&A forms a named section');
assert.match(questions, /<h2 id="questions-heading">Q&amp;A<\/h2>/, 'Use the requested Q&A heading');
assert.match(questions, /<div class="faq-list">/, 'Keep the disclosure list separate from its heading');
assert.ok(html.indexOf('id="features"') < html.indexOf('id="questions"') && html.indexOf('id="questions"') < html.indexOf('id="workflow"'), 'Keep questions after features and before Getting started / Download PiKins');
assert.deepEqual([...questions.matchAll(/<summary>([^<]+)<\/summary>/g)].map(match => match[1].replaceAll('&amp;', '&')), [
  'How is PiKins different from GrokBot or OpenAI Dots?',
  'Does PiKins support remote connections and mobile support?',
  'Is PiKins fully free & open source? Can we use local models with it?',
  'Does PiKins support VPS hosting or persistent cloud computers?',
  'Why does Windows SmartScreen warn me when I install the app?',
], 'Keep remote/mobile before free/local models and append the SmartScreen question');
assert.equal((questions.match(/<details>/g) || []).length, 5, 'Use five native details, all initially collapsed');
const questionAnswers = [...questions.matchAll(/<details>[\s\S]*?<p>([\s\S]*?)<\/p>[\s\S]*?<\/details>/g)].map(match => match[1].replace(/<[^>]*>/g, '').trim());
assert.equal(questionAnswers.length, 5, 'Every question has an answer');
assert.ok(questionAnswers.every(answer => answer.length > 150 && !/placeholder|to be added/i.test(answer)), 'Replace all placeholder answers with substantive copy');
for (const topic of ['inspired by GrokBot', 'students, researchers and medical practitioners', 'free and open-source', 'MIT license', 'docfoo.work@gmail.com']) assert.ok(questionAnswers[0].includes(topic), `Keep the supplied comparison copy: ${topic}`);
assert.match(questions, /href="mailto:docfoo\.work@gmail\.com">docfoo\.work@gmail\.com<\/a>/, 'Make the suggestions email directly usable');
for (const fact of ['Telegram', 'awake and online', 'not end-to-end encrypted']) assert.ok(questionAnswers[1].includes(fact), `Keep the remote-access fact: ${fact}`);
for (const fact of ['MIT-licensed', 'llama.cpp server']) assert.ok(questionAnswers[2].includes(fact), `Keep the free app and local-model choices: ${fact}`);
const providerSetup = (html.match(/<h3>Connect a provider\.<\/h3><p>([\s\S]*?)<\/p>/)?.[1] ?? '').replace(/<[^>]*>/g, '');
for (const copy of [questionAnswers[2], providerSetup]) {
  for (const fact of ['Cosmic PiKins', 'free, built-in endpoint', 'selected by default']) assert.ok(copy.includes(fact), `Highlight the ready-to-use default: ${fact}`);
  assert.doesNotMatch(copy, /\b(?:rate|usage)[ -]limits\b/i, 'Keep the requested default-model copy free of limit disclaimers');
}
for (const fact of ['llama.cpp provider is built in', 'default port (8080)', 'PiKins will automatically detect it', 'No setup needed.']) assert.ok(providerSetup.includes(fact), `Explain the ready-to-use local provider: ${fact}`);
assert.ok(!html.includes('A model-provider connection is required.'), 'Do not imply manual provider setup is required with the built-in default');
for (const fact of ['desktop app', 'don’t provide a supported headless server setup', 'always-on computer', 'doesn’t provide or manage a cloud computer']) assert.ok(questionAnswers[3].includes(fact), `Keep the platform-neutral hosting guidance: ${fact}`);
assert.doesNotMatch(questionAnswers[3], /\b(?:Windows|Linux)\b/, 'Keep the hosting answer independent of the desktop OS');
assert.doesNotMatch(html, /Windows desktop (?:app|assistant)|always-on Windows computer|For Windows\./i, 'Use platform-neutral product descriptions; keep OS names for actual downloads and installation guidance');
for (const fact of ['isn’t code-signed', 'Use the official download links. We provide checksums for verification.', 'unrecognized app', 'More info', 'Run anyway', 'if Windows offers those options and you trust the download', 'Don’t turn off Windows security']) assert.ok(questionAnswers[4].includes(fact), `Keep the revised unsigned-installer guidance: ${fact}`);
assert.match(html, /<title>PiKins \| Reliable teammates for knowledge workers\.<\/title>/);
assert.match(html, /<meta property="og:title" content="PiKins \| Reliable teammates for knowledge workers\.">/);
assert.ok(!/linear-gradient|radial-gradient/.test(css), 'Keep the original flat app palettes');
for (const motion of ['soft-appear', 'hero-arrive', 'headline-word-in', 'headline-rule-in', 'headline-pixel-in']) assert.match(css, new RegExp(`@keyframes ${motion}\\b`));
for (const motion of ['blink', 'pixel-bob', 'pixel-hop', 'pixel-peek', 'pixel-twitch', 'pixel-tail', 'pixel-shadow', 'docfoo-display']) assert.match(nativeMotion, new RegExp(`@keyframes ${motion}\\b`), `Use native app motion: ${motion}`);
assert.ok(!/@keyframes bot-|rotate\(|translateY\(-12px\)/.test(nativeMotion + css), 'No large avatar hops, rotations or hover leans');
assert.match(nativeMotion, /steps\(1,end\)/, 'Native whole-pixel gestures');
assert.match(css, /@media \(prefers-reduced-motion: no-preference\)/, 'Opt into decorative motion only when allowed');
assert.match(css, /@media \(prefers-reduced-motion: reduce\)\s*\{\s*\*, \*::before, \*::after \{ animation: none !important; transition: none !important;/, 'Reduced motion disables every animation and transition');
assert.ok(!/motion-toggle|motion-control|Pause animations/.test(html), 'No on-page pause button');
assert.deepEqual([...html.matchAll(/data-bot-avatar="([^"]+)"/g)].map(match => match[1]), ['chief', 'ada', 'lin', 'mira', 'docfoo']);
assert.match(html, /assets\/brand\/team\/avatars\.js/, 'Local layered avatar enhancement');
assert.match(html, /assets\/brand\/team\/motion\.css/, 'Exported native animation stylesheet');
assert.match(html, /id="research-sources"[^>]*>[\s\S]*?class="docfoo-bot"[\s\S]*?data-bot-avatar="docfoo"/, 'DocFoo belongs to the Cross-document answer panel');
const docfooAvatar = await readFile(path.join(root, 'assets/brand/team/docfoo.svg'), 'utf8');
assert.match(docfooAvatar, /data-layer="screen-logo" transform="translate\(16 15\) scale\(0\.65\) translate\(-16 -15\)"/, 'Preserve the native Genie screen logo');
assert.equal((html.match(/class="hero-bot hero-bot--/g) || []).length, 4, 'Four animal-bot companions');
for (const [bot, gear, layers] of [
  ['chief-wizard', 'wizard:none:none', ['accessory-hat']],
  ['ada-lab', 'none:round:lab-coat', ['accessory-outfit', 'accessory-glasses']],
  ['lin', null, []],
  ['mira-cap', 'cap:none:none', ['accessory-hat']],
]) {
  assert.match(html, new RegExp(`src="\\./assets/brand/team/${bot}\\.svg"`), `Reuse the app avatar and accessories: ${bot}`);
  const svg = await readFile(path.join(root, `assets/brand/team/${bot}.svg`), 'utf8');
  if (gear) assert.ok(svg.includes(`data-accessories="${gear}"`), `${bot}: native accessory selection`);
  for (const layer of layers) assert.ok(svg.includes(`data-layer="${layer}"`), `${bot}: native ${layer} artwork`);
}
assert.ok(!/Georgia|Times New Roman|--room:|--paper:|reading-room/.test(css), 'No serif marketing treatment or separate green section palette');
assert.match(css, /html \{ scroll-behavior: auto;/);
assert.ok(!/scroll-behavior:\s*smooth|scroll-snap-type/.test(css), 'No animated or snapping scroll effects');
assert.ok(!/\.feature-index\s*\{[^}]*position:\s*(?:sticky|fixed)/.test(css), 'Feature menu scrolls naturally with its content');
assert.match(css, /prefers-reduced-motion: reduce/);
assert.ok(!/Actual app capture|not a UI mockup|Your desktop research workspace|A real research session/i.test(html), 'No capture-provenance sales copy');
assert.ok(!/Hand off the work|Keep the decisions|Their to-do list|For the deep dive|Leave a thought|Put your team|Away from/i.test(html), 'Remove the rejected marketing copy');
for (const [, heading] of html.matchAll(/<h[12][^>]*>([\s\S]*?)<\/h[12]>/g)) assert.ok(!/<em\b/.test(heading), 'Plain sans-serif section headings');
for (const feature of ['Persistent AI teammates.', 'Integrate 1,500+ apps through Composio.', 'Convenient DOM-based editing workflow', 'Document questions with citations and figures.', 'Read, annotate and ask questions.', 'Inbuilt marimo notebook integration.', 'Tool permissions and approvals.', 'Telegram conversation sync.']) assert.ok(html.includes(feature), `Direct feature heading: ${feature}`);
assert.match(html, /win-x64-setup\.exe/);
assert.match(html, /win-x64-portable\.zip/);
assert.match(html, /connect-src 'none'/, 'No runtime external API requests');
assert.ok(!/https?:\/\/[^"']+\.(?:js|css|woff2)/.test(html), 'No remote code or fonts');
assert.equal((html.match(/data-download=/g) || []).length, 2);
assert.match(html, /class="onboarding-grid"/, 'Setup and downloads share a compact layout');
assert.match(html, /<ol class="steps" aria-label="Setup steps">/, 'Keep three ordered setup steps');
assert.match(html, /<h2 id="download-title">Download PiKins\.<\/h2>/, 'Downloads have a peer heading beside Getting started');
assert.equal((html.match(/class="download-card-heading"/g) || []).length, 3);
assert.match(html, /<button[^>]*id="hero-linux-download"[^>]*disabled>[\s\S]*?Download for Linux[\s\S]*?Coming soon[\s\S]*?<\/button>/);
assert.match(html, /<h3 id="linux-setup-title">Linux setup<\/h3>/);
assert.match(html, /<button[^>]*id="linux-coming-soon"[^>]*disabled>[\s\S]*?Download AppImage<\/button>/);
assert.match(html, /id="linux-release-status">Coming soon · AppImage/);
assert.equal((html.match(/class="linux-logo"/g) || []).length, 2, 'Use Tux for both Linux options');
assert.match(css, /assets\/platforms\/linux\.svg/, 'Linux mark is a locally hosted penguin, not a generic terminal icon');
const tux = await readFile(path.join(root, 'assets/platforms/linux.svg'));
assert.equal(createHash('sha1').update(`blob ${tux.length}\0`).update(tux).digest('hex'), '381d3d8a8213499407e0bb08973e2a4869ebc8f6', 'Preserve the original Simple Icons Tux geometry');
assert.ok(!/href="[^"]*(?:linux|\.AppImage|\.deb|\.rpm)/i.test(html), 'Do not invent a Linux download URL');
for (const [, attrs] of html.matchAll(/<img\b([^>]*)>/g)) assert.match(attrs, /\balt="[^"]*"/, 'Every image has alt text');

const telegram = html.match(/<section class="telegram[\s\S]*?<\/section>/)?.[0];
assert.ok(telegram, 'Telegram phone section exists');
assert.match(telegram, /Example conversation/, 'The illustration is identified as an example');
assert.match(telegram, /assets\/telegram\/logo\.svg/, 'Use Telegram’s own logo');
assert.match(css, /assets\/telegram\/chat-pattern\.svg/, 'Use Telegram’s recognizable chat wallpaper');
assert.ok(!/data-screenshot=/.test(telegram), 'Do not include the illustration in captured-scene records');
assert.equal((telegram.match(/class="phone-message /g) || []).length, 4);
assert.ok(!/<(?:input|button|textarea)\b/.test(telegram), 'Illustrative phone chrome must not pretend to accept input');
assert.deepEqual(await readFile(path.join(root, 'assets/examples/workshop-brief.pdf')), await readFile(path.join(root, 'captures-review/workshop-brief.pdf')), 'The sample download is the existing PDF, unchanged');

const paletteFrom = block => Object.fromEntries([...block.matchAll(/--([\w-]+): (#[a-f0-9]{3}(?:[a-f0-9]{3})?);/g)].map(([, key, value]) => [key, value]));
const light = paletteFrom(css.match(/:root \{([\s\S]*?)\n\}/)[1]);
const dark = paletteFrom(css.match(/:root\[data-theme='dark'\] \{([\s\S]*?)\n\}/)[1]);
const expectedLight = { canvas:'#dadfdb', surface:'#d1d8d2', card:'#dadfdb', raised:'#d1d8d2', border:'#bcc7be', 'border-strong':'#a0aca2', ink:'#000', muted:'#4c584f', link:'#303833', 'link-hover':'#45634d', accent:'#45634d', 'control-fill':'#303833', 'control-ink':'#fff', 'control-hover':'#45634d', focus:'#45634d' };
const expectedDark = { canvas:'#000', surface:'#151815', card:'#000', raised:'#202820', border:'#303830', 'border-strong':'#505d51', ink:'#eee', muted:'#a6afa5', link:'#dde2d9', 'link-hover':'#a6c8b6', accent:'#a6c8b6', 'control-fill':'#dde2d9', 'control-ink':'#000', 'control-hover':'#a6c8b6', focus:'#a6c8b6' };
assert.deepEqual(light, expectedLight, 'Screenshot-matched sage-gray canvas with charcoal links and readable muted text');
assert.match(html, /<meta name="theme-color" content="#dadfdb">/, 'Initial browser chrome matches the Light canvas');
assert.deepEqual(dark, expectedDark, 'Off-white links and brand-sage accents on black');
assert.doesNotMatch(css, /#(?:0076df|0059ab|82baff|b0d4ff)\b/i, 'Do not reintroduce the rejected blue UI palette');
assert.match(css, /font-family: Lato, Arial, sans-serif;/, 'Use the reference typeface');
assert.match(css, /font-size: 16px; line-height: 1\.3;/, 'Match the reference body typography');
assert.match(css, /--measure: 1000px;/, 'Reference content width excludes its two 30px gutters');
assert.match(html, /preload[^>]+Lato-Regular\.woff2/, 'Preload the local reference font');
for (const face of ['Regular', 'Bold']) {
  const bytes = await readFile(path.join(root, `assets/fonts/Lato-${face}.woff2`));
  assert.equal(bytes.subarray(0, 4).toString(), 'wOF2', `Valid local Lato ${face} font`);
}
assert.match(await readFile(path.join(root, 'assets/fonts/Lato-OFL.txt'), 'utf8'), /SIL OPEN FONT LICENSE/);
function luminance(hex) {
  if (hex.length === 4) hex = '#' + [...hex.slice(1)].map(value => value + value).join('');
  const c = hex.slice(1).match(/../g).map(value => parseInt(value, 16) / 255).map(value => value <= .04045 ? value / 12.92 : ((value + .055) / 1.055) ** 2.4);
  return .2126 * c[0] + .7152 * c[1] + .0722 * c[2];
}
function readable(foreground, background, label) {
  const a = luminance(foreground), b = luminance(background);
  assert.ok((Math.max(a, b) + .05) / (Math.min(a, b) + .05) >= 4.5, `Text contrast: ${label}`);
}
for (const [name, palette] of [['light', light], ['dark', dark]]) {
  for (const foreground of ['ink', 'muted']) for (const background of ['canvas', 'surface', 'card']) readable(palette[foreground], palette[background], `${name} ${foreground}/${background}`);
  readable(palette.ink, palette.raised, `${name} selected control`);
  readable(palette.link, palette.canvas, `${name} neutral links`);
  readable(palette['link-hover'], palette.canvas, `${name} hovered links`);
  readable(palette.accent, palette.raised, `${name} selected accent`);
  readable(palette['control-ink'], palette['control-fill'], `${name} selection`);
}

readable('#17212b', '#ffffff', 'phone reply');
readable('#62747d', '#ffffff', 'phone metadata');
readable('#0875be', '#ffffff', 'phone sender');
readable('#17212b', '#e3ffc9', 'phone user message');
readable('#4f7344', '#e3ffc9', 'phone user metadata');
readable('#ffffff', '#5d765b', 'phone date');

const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const byFile = new Map(manifest.captures.map(entry => [entry.file, entry]));
const sourceScenes = new Map(review.scenes.map(scene => [scene.id, scene]));
const comparisonRetake = JSON.parse(await readFile(path.join(root, 'captures-review/browser-comparison/retake.json'), 'utf8'));
assert.equal(comparisonRetake.pageState.zoomFactor, 1, 'Browser comparison uses 100% page zoom');
assert.deepEqual(comparisonRetake.pageState.viewport, [939, 666], 'Browser page viewport matches the original before surface');
assert.equal(comparisonRetake.pageState.devicePixelRatio, 1.5);
assert.equal(hash(await readFile(path.join(root, 'captures-review/browser-comparison/workshop-report-after.html'))), comparisonRetake.sourceSha256, 'Preserve the actual generated HTML used for the native recapture');
assert.equal(hash(await readFile(path.join(root, 'captures-review/browser-comparison/native-page.png'))), comparisonRetake.nativeSurfaceSha256, 'Native page capture remains unchanged');
for (const theme of ['light', 'dark']) {
  const before = sourceScenes.get('05-browser-comments-before').variants[theme];
  const after = sourceScenes.get('06-browser-comments-after').variants[theme];
  const correction = after.stagedState.comparisonPageCapture;
  assert.deepEqual(after.surfaces, before.surfaces, 'Comparison layers have matching native dimensions and framing');
  assert.equal(correction.referenceBeforeSha256, before.sha256, 'The before image is unchanged');
  assert.equal(correction.sourceSha256, comparisonRetake.sourceSha256);
  assert.equal(correction.nativeSurfaceSha256, comparisonRetake.nativeSurfaceSha256);
  assert.equal(correction.zoomFactor, 1); assert.equal(correction.resized, false);
  assert.ok(correction.unchangedChrome, 'Keep the original app UI and real recorded response');
  assert.ok(correction.calibration.meanAbsoluteError < .25, 'Unedited page text matches the before scale and pixel origin');
  assert.equal(hash(await readFile(path.join(root, 'captures-review', correction.originalParent))), comparisonRetake.originalAfter[theme].sha256, 'Archive the unmodified original after capture');
}
const mapsRun = JSON.parse(await readFile(path.join(root, 'captures-review/persistent-browser-maps-run.json'), 'utf8'));
assert.equal(mapsRun.bot.name, 'Ada');
assert.ok(mapsRun.actions.some(action => action.tool === 'type' && action.result.includes('museums near the British Museum in London')), 'Maps screenshot follows a genuine bot search submission');
assert.ok(mapsRun.actions.some(action => action.tool === 'read_page' && action.result.includes('Google Maps')), 'Bot actually read the public Maps results');
assert.ok(mapsRun.cleanup.allTasksIdle && mapsRun.cleanup.browserPaused && mapsRun.cleanup.temporaryPermissionsRevoked, 'The isolated capture run is cleaned up');
const mapsPair = sourceScenes.get('26-persistent-browser-google-maps');
assert.deepEqual(mapsPair.variants.light.surfaces, mapsPair.variants.dark.surfaces, 'Maps captures share native framing');
for (const theme of ['light', 'dark']) {
  const state = mapsPair.variants[theme].stagedState;
  assert.equal(state.actualTheme, theme); assert.equal(state.publicSearch, true);
  assert.equal(state.pageZoom, 1); assert.equal(state.taskComplete, true);
  assert.equal(state.page.query, 'museums near the British Museum in London');
  assert.equal(state.page.signedInAccountVisible, false);
  assert.ok(state.nativeParentPaintVerified);
  assert.ok(theme === 'light' ? state.capturedChromeMean > 100 : state.capturedChromeMean < 60, 'Native Maps capture chrome matches its theme');
}
const focusRetakes = JSON.parse(await readFile(path.join(root, 'captures-review/focus-retakes/retake.json'), 'utf8'));
assert.equal(focusRetakes.unchangedDemoSessions, 4, 'Recapturing saved results does not alter conversations');
assert.equal(focusRetakes.allTasksIdle, true);
assert.equal(focusRetakes.records.length, 6);
for (const sceneId of ['25-marimo-live-pairing-result', '12-teammate-reuses-docfoo-evidence', '03-attachments-skill-and-document-outputs']) {
  const scene = sourceScenes.get(sceneId);
  assert.equal(scene.variants.light.stagedState.savedResponseSha256, scene.variants.dark.stagedState.savedResponseSha256, 'Both themes show the same saved response');
  for (const theme of ['light', 'dark']) {
    const capture = scene.variants[theme], state = capture.stagedState;
    assert.equal(state.minimizeFocused, false); assert.equal(state.minimizeFocusVisible, false);
    assert.equal(state.outlineStyle, 'none'); assert.equal(state.outlineWidth, '0px');
    assert.equal(state.activeElementTag, 'BODY'); assert.equal(state.selectedText, '');
    assert.equal(state.responseUnchanged, true); assert.equal(state.noNewModelCalls, true); assert.equal(state.noImageRetouching, true);
    assert.match(state.defocusedBy, /Native mouse click/);
    assert.ok(theme === 'light' ? state.capturedChromeMean > 100 : state.capturedChromeMean < 60, 'Retaken parent paint matches the actual theme');
    assert.equal(hash(await readFile(path.join(root, 'captures-review', state.originalCapture))), state.originalSha256, 'Keep the original focused capture for provenance');
    assert.equal(focusRetakes.records.find(record => record.sceneId === sceneId && record.theme === theme).sha256, capture.sha256);
  }
}
const decisionRoot = path.join(root, 'captures-review/decision-retakes');
const decisionBefore = JSON.parse(await readFile(path.join(decisionRoot, 'before.json'), 'utf8'));
const decisionRun = JSON.parse(await readFile(path.join(decisionRoot, 'run.json'), 'utf8'));
assert.equal(decisionRun.modelKey, 'openai-codex/gpt-6.1-sol');
assert.equal(decisionRun.thinking, 'low');
assert.equal(decisionRun.modelCalls.length, 1, 'Only one new model call is needed for the real clarification batch');
assert.ok(decisionRun.modelCalls.every(c => c.provider === 'openai-codex' && c.model === 'gpt-6.1-sol' && c.thinking === 'low'));
assert.equal(decisionRun.toolCalls.length, 1); assert.equal(decisionRun.toolCalls[0].name, 'qna');
assert.equal(decisionRun.toolCalls[0].id, decisionRun.qna.id);
assert.deepEqual(decisionRun.toolCalls[0].arguments.questions, decisionRun.qna.questions, 'Show the actual model-generated questions, not a reconstructed interview');
assert.ok(decisionRun.originalSourceSessionsUnchanged && decisionRun.originalRoutinesUnchanged && decisionRun.schedulerDisabled);
for (const key of ['allTasksIdle', 'noPendingQuestions', 'noPendingApprovals', 'routinesPaused', 'temporaryPermissionsRevoked', 'appClosed']) assert.equal(decisionRun.cleanup[key], true, `Decision retake cleanup: ${key}`);
assert.equal(decisionRun.records.length, 4);
assert.equal(Object.keys(decisionBefore.reviewHashes).length, 54); assert.equal(Object.keys(decisionBefore.publishedHashes).length, 104);
assert.equal(Object.keys(decisionBefore.archives.review).length, 4); assert.equal(Object.keys(decisionBefore.archives.published).length, 8);
const delegationRoot = path.join(root, 'captures-review/delegation-retake');
const delegationBefore = JSON.parse(await readFile(path.join(delegationRoot, 'before.json'), 'utf8'));
const delegationRun = JSON.parse(await readFile(path.join(delegationRoot, 'run.json'), 'utf8'));
const londonRoot = path.join(root, 'captures-review/london-training');
const londonBefore = JSON.parse(await readFile(path.join(londonRoot, 'before.json'), 'utf8'));
const londonRun = JSON.parse(await readFile(path.join(londonRoot, 'run.json'), 'utf8'));
const cleanRoot = path.join(root, 'captures-review/london-training-clean');
const cleanBefore = JSON.parse(await readFile(path.join(cleanRoot, 'before.json'), 'utf8'));
const cleanRun = JSON.parse(await readFile(path.join(cleanRoot, 'run.json'), 'utf8'));
const cleanCapturePath = (file, published = false) => {
  const archived = cleanBefore.archives[published ? 'published' : 'review'][file];
  return archived ? path.join(cleanRoot, archived) : path.join(root, published ? 'assets/screenshots' : 'captures-review', file);
};
const londonCapturePath = (file, published = false) => {
  const archived = londonBefore.archives[published ? 'published' : 'review'][file];
  return archived ? path.join(londonRoot, archived) : cleanCapturePath(file, published);
};
const delegationCapturePath = (file, published = false) => {
  const archived = delegationBefore.archives[published ? 'published' : 'review'][file];
  return archived ? path.join(delegationRoot, archived) : londonCapturePath(file, published);
};
const preservedCapturePath = (file, published = false) => {
  const archived = decisionBefore.archives[published ? 'published' : 'review'][file];
  return archived ? path.join(decisionRoot, archived) : delegationCapturePath(file, published);
};
for (const [file, digest] of Object.entries(decisionBefore.reviewHashes)) assert.equal(hash(await readFile(preservedCapturePath(file))), digest, `Preserve unrelated review capture or superseded original: ${file}`);
for (const [file, digest] of Object.entries(decisionBefore.publishedHashes)) assert.equal(hash(await readFile(preservedCapturePath(file, true))), digest, `Preserve unrelated published asset or superseded original: ${file}`);
for (const [id, name, panelId] of [['20-clarifying-questions', 'questions', 'control-questions'], ['13-team-routines', 'routines', 'work-routines']]) {
  const scene = sourceScenes.get(id);
  assert.deepEqual(scene.variants.light.logicalViewport, scene.variants.dark.logicalViewport);
  const panel = html.match(new RegExp(`<figure[^>]*id="${panelId}"[^>]*>([\\s\\S]*?)<\\/figure>`))?.[1];
  assert.ok(panel?.includes(`data-screenshot="${name}"`), `Correct screenshot mapping: ${panelId}`);
  assert.match(panel, /width="1920" height="1275"/, 'Reserve the actual compact capture dimensions');
  for (const theme of ['light', 'dark']) {
    const capture = scene.variants[theme], state = capture.stagedState;
    const record = decisionRun.records.find(r => r.sceneId === id && r.theme === theme);
    assert.ok(record); assert.equal(record.sha256, capture.sha256);
    assert.equal(hash(await readFile(path.join(root, 'captures-review', capture.file))), capture.sha256);
    assert.equal(state.actualTheme, theme); assert.equal(state.pageZoom, 1);
    assert.deepEqual(capture.logicalViewport, [1280, 850]); assert.deepEqual(capture.surfaces, []);
    assert.ok(state.nativeParentPaintVerified && state.noImageRetouching);
    assert.ok(theme === 'light' ? state.nativePaintProbe.mean >= 130 : state.nativePaintProbe.mean <= 80, 'The native subject paint must match its theme');
    assert.equal(state.minimizeFocused, false); assert.equal(state.minimizeFocusVisible, false); assert.equal(state.selectedText, '');
    assert.equal(state.approvalCards, 0, 'Unrelated pending approvals must not replace the intended feature');
    if (name === 'questions') {
      assert.equal(state.primaryUi, 'pending-qna'); assert.equal(state.qnaStatus, 'pending'); assert.equal(state.qnaId, decisionRun.qna.id);
      assert.equal(state.requestText, decisionRun.request); assert.ok(state.requestFullyVisible && state.qnaFullyVisible && state.hasNextButton);
      assert.equal(state.modalOpen, false, 'Use the actual inline Q&A UI, not a simulated popup');
      assert.deepEqual(state.tabs, [...decisionRun.qna.questions.map(q => q.label), 'Confirm']);
      assert.equal(state.prompt, decisionRun.qna.questions[0].prompt);
      assert.deepEqual(state.optionLabels, [...decisionRun.qna.questions[0].options.map(o => o.label), 'Type your own answer']);
      assert.deepEqual(state.selectedDraftValues, ['research']); assert.equal(state.progress, '1 of 2 answered');
      assert.ok(parseFloat(state.bodyFont) >= 18);
    } else {
      assert.equal(state.primaryUi, 'routine-editor'); assert.equal(state.dialogTitle, 'Edit routine');
      assert.ok(state.dialogFullyVisible && state.saveButton && state.noRoutineExecution);
      assert.equal(state.toastVisible, false, 'Wait for cancellation toasts to disappear naturally');
      assert.match(state.ownerText, /^Ada/); assert.match(state.pausedHint, /paused/);
      assert.deepEqual(state.routineSchedule, { kind: 'daily', time: '09:00', timezone: 'Asia/Kolkata' });
      for (const value of ['Morning source check', state.routinePrompt, 'daily', '09:00', 'Asia/Kolkata']) assert.ok(state.inputs.some(input => input.value === value), `Native routine field: ${value}`);
    }
  }
}
assert.deepEqual(sourceScenes.get('20-clarifying-questions').variants.light.stagedState.selectedDraftValues, sourceScenes.get('20-clarifying-questions').variants.dark.stagedState.selectedDraftValues, 'Both themes show the same unsubmitted answer draft');
const technicalRoot = path.join(root, 'captures-review/technical-workflow');
const technicalRun = JSON.parse(await readFile(path.join(technicalRoot, 'run.json'), 'utf8'));
const technicalBefore = JSON.parse(await readFile(path.join(technicalRoot, 'before.json'), 'utf8'));
const technicalResults = JSON.parse(await readFile(path.join(technicalRoot, 'results.json'), 'utf8'));
const independentResults = JSON.parse(await readFile(path.join(technicalRoot, 'review-results.json'), 'utf8'));
assert.equal(technicalRun.modelKey, 'openai-codex/gpt-6.1-sol');
assert.equal(technicalRun.thinking, 'low');
assert.ok(technicalRun.modelCalls.length > 0 && technicalRun.modelCalls.every(call => call.provider === 'openai-codex' && call.model === 'gpt-6.1-sol' && call.thinking === 'low'), 'Every new generative teammate call uses Sol with low reasoning, never Luna');
assert.equal(technicalRun.docfoo.model, technicalRun.modelKey);
assert.equal(technicalRun.docfoo.thinking, 'low');
assert.ok(technicalRun.docfoo.citations.some(citation => citation.file === 'Papers/flash-attention/content.md'), 'Actual indexed-paper retrieval feeds the downstream work');
for (const name of ['DocFoo', 'Ada', 'Lin']) assert.ok(technicalRun.tasks.some(task => task.to === name && task.status === 'done' && task.reportStatus === 'delivered'), `${name} actually completes and reports the delegated task`);
assert.equal(technicalResults.base_cases.length, 12); assert.equal(technicalResults.additional_challenging_cases.length, 2); assert.equal(independentResults.cases.length, 16);
assert.ok([...technicalResults.base_cases, ...technicalResults.additional_challenging_cases, ...independentResults.cases].every(result => result.passed), 'All thirty actual CPU cases pass');
assert.equal(independentResults.kernel_dense_trap_passed, true, 'Independent review verifies the reusable tiled kernel does not call the dense reference');
assert.ok(technicalResults.base_cases.every(result => result.largest_score_tile_elements <= 1024), 'Score tiles remain bounded');
assert.ok(technicalRun.cleanup.allTasksIdle && technicalRun.cleanup.noPendingApprovals && technicalRun.cleanup.routinesPaused && technicalRun.cleanup.temporaryPermissionsRevoked && technicalRun.cleanup.appClosed, 'The new isolated capture run is cleaned up');
for (const [file, metadata] of Object.entries(technicalRun.files)) assert.equal(hash(await readFile(path.join(technicalRoot, file))), metadata.sha256, `Preserve the actual technical artifact: ${file}`);
for (const [file, digest] of Object.entries(technicalBefore.unrelatedReview)) assert.equal(hash(await readFile(preservedCapturePath(file))), digest, `Preserve earlier hero-run baselines, including archived decision originals: ${file}`);
for (const [file, digest] of Object.entries(technicalBefore.unrelatedPublished)) assert.equal(hash(await readFile(preservedCapturePath(file, true))), digest, `Preserve earlier publication baselines, including archived decision originals: ${file}`);
assert.match(html, /data-title="Human-led FlashAttention workflow with DocFoo evidence, Ada’s design and Lin’s tested prototype"/);
const handoffCaptures = JSON.parse(await readFile(path.join(technicalRoot, 'captures.json'), 'utf8'));
const previousHandoffs = JSON.parse(await readFile(path.join(technicalRoot, 'handoff-only-framing/captures.json'), 'utf8'));
const recapCaptures = JSON.parse(await readFile(path.join(technicalRoot, 'recap-framing/captures.json'), 'utf8'));
assert.deepEqual(previousHandoffs.sessionHashes, recapCaptures.sessionHashes, 'Preserve the earlier read-only framing correction and its original conversations');
assert.ok(technicalRun.nativeHandoffRetake.noNewModelCalls && technicalRun.nativeHandoffRetake.savedSessionsUnchanged && technicalRun.nativeHandoffRetake.appClosed, 'The earlier native-handoff retake was closed');
const humanRoot = path.join(technicalRoot, 'human-led');
const humanRun = JSON.parse(await readFile(path.join(humanRoot, 'run.json'), 'utf8'));
const humanResults = JSON.parse(await readFile(path.join(humanRoot, 'results.json'), 'utf8'));
assert.equal(humanRun.request, 'Can you coordinate with Ada and Lin to build a FlashAttention prototype? Have DocFoo gather the relevant evidence, Ada can design and Lin can implement. Put together a report with citations and actual results.', 'Use the user-approved human wording exactly');
assert.equal(handoffCaptures.request, humanRun.request);
assert.deepEqual(handoffCaptures.sessionHashes, humanRun.sessionHashes, 'Capture the completed fresh workflow without changing its messages');
assert.ok(humanRun.modelCalls.length > 0 && humanRun.modelCalls.every(call => call.provider === 'openai-codex' && call.model === 'gpt-6.1-sol' && call.thinking === 'low'));
assert.ok(humanRun.docfoo.queries.length > 0 && humanRun.docfoo.queries.every(query => query.model === 'openai-codex/gpt-6.1-sol' && query.citations.some(c => c.file === 'Papers/flash-attention/content.md')));
assert.equal(humanResults.total, 116); assert.equal(humanResults.passed, 116); assert.ok(humanResults.cases.every(c => c.passed));
assert.ok(humanRun.executionResults.some(result => result.bot === 'Lin' && !result.isError && result.text.includes('116/116')), 'The new numerical results come from actual execution');
assert.ok(humanRun.cleanup.allTasksIdle && humanRun.cleanup.noPendingApprovals && humanRun.cleanup.routinesPaused && humanRun.cleanup.temporaryPermissionsRevoked && humanRun.cleanup.appClosed, 'Close the fresh human-led run safely');
for (const [file, metadata] of Object.entries(humanRun.files)) assert.equal(hash(await readFile(path.join(humanRoot, file))), metadata.sha256, `Preserve the actual human-led deliverable: ${file}`);
const reportV1 = JSON.parse(await readFile(path.join(humanRoot, 'report-v1/run.json'), 'utf8'));
assert.ok(humanRun.reportRefresh.numericalInputsUnchanged && humanRun.reportRefresh.noExperimentsRerun && humanRun.reportRefresh.nativePreviewVerified, 'The professional-report pass changes presentation, not the experiment');
for (const file of ['attention.py', 'test_attention.py', 'results.json', 'design.md']) assert.equal(humanRun.files[file].sha256, reportV1.files[file].sha256, `Report work must not change ${file}`);
const errorBins = dtype => {
  const values = humanResults.cases.filter(c => c.name.startsWith(`${dtype}/`)).map(c => c.max_abs_error), limits = [0, 1e-16, 1e-14, 1e-12, 1e-8, 1e-6];
  return [values.filter(v => v === 0).length, ...limits.slice(1).map((upper, i) => values.filter(v => v > limits[i] && v <= upper).length), values.filter(v => v > limits.at(-1)).length];
};
const expectedReportBins = [...errorBins('float32'), ...errorBins('float64')];
assert.deepEqual(humanRun.reportRefresh.chartCounts, expectedReportBins, 'The visualization is computed from real errors, excluding rejection placeholders');
assert.doesNotMatch(html, /assets\/demo\/hero-demo|id="hero-demo"/, 'Keep the replacement as a genuine static screenshot, not a simulated app');
const heroPair = sourceScenes.get('01-chief-team-result');
for (const theme of ['light', 'dark']) {
  const hero = heroPair.variants[theme], state = hero.stagedState;
  assert.equal(state.minimizeFocused, false, `${theme} hero minimize control must not be focused`);
  assert.equal(state.minimizeFocusVisible, false, `${theme} hero must not have a focus ring`);
  assert.equal(state.outlineStyle, 'none'); assert.equal(state.outlineWidth, '0px');
  assert.equal(state.reportVisible, true); assert.equal(state.browserPreviewVisible, true);
  assert.equal(hero.surfaces.length, 1, 'Retain the visible native browser preview');
  assert.equal(hero.surfaces[0].kind, 'browser');
  assert.deepEqual(state.heroRefresh.pinnedBots, [], `${theme} hero keeps Chief and DocFoo unpinned`);
  assert.equal(state.heroRefresh.cancelledQuestionsVisible, false, `${theme} intro excludes the cancelled question turn`);
  assert.deepEqual(Object.fromEntries(state.heroRefresh.avatarAccessories.map(bot => [bot.name, bot.accessories])), {
    Chief: 'wizard:none:none', DocFoo: 'none:none:none', Ada: 'none:round:lab-coat', Lin: 'none:none:none', Mira: 'cap:none:none',
  }, `${theme} hero uses the native accessory settings`);
  assert.equal(state.modelKey, humanRun.modelKey); assert.equal(state.thinking, 'low');
  assert.equal(state.routinesVisible, true); assert.equal(state.activityVisible, true);
  assert.ok(state.visibleTaskCards.length >= 1, 'Keep the real completion/activity card visible with the browser and routines');
  assert.equal(state.humanRequest.text, humanRun.request); assert.equal(state.humanRequest.id, humanRun.userMessageId);
  assert.equal(state.humanRequest.fullyVisible, true); assert.equal(state.humanRequest.precedesHandoffs, true, 'The human request must be fully visible above the teammate exchanges');
  assert.equal(state.handoffCardsVisible, true); assert.equal(state.noNewModelCalls, true); assert.equal(state.savedSessionsUnchanged, true);
  assert.equal(state.nativeHandoffCards.length, 3, 'Show all three actual DocFoo/Ada/Lin exchange cards following the human request');
  assert.deepEqual(state.nativeHandoffCards.map(card => card.threadId), humanRun.initialTaskIds);
  for (const card of state.nativeHandoffCards) {
    const task = humanRun.tasks.find(task => task.id === card.threadId);
    assert.ok(task && task.status === 'done', 'Each visible native card belongs to a genuine saved handoff');
    assert.equal(card.status, 'done'); assert.equal(card.fullyVisible, true); assert.equal(card.disclosure, 'View exchange');
    assert.ok(card.botChips.length >= 3 && card.botChips.every(chip => chip.tag === 'BUTTON' && chip.avatar && chip.color), 'Preserve the native clickable, colored avatar/name chips');
    assert.ok(card.botChips.some(chip => chip.name === 'Chief') && card.botChips.some(chip => chip.name === task.to));
  }
  for (const name of ['DocFoo', 'Ada', 'Lin']) {
    assert.ok(state.nativeHandoffCards.some(card => card.botChips.some(chip => chip.name === name)), `${name} appears in a native exchange card`);
    assert.ok(state.inlineBotChips.some(chip => chip.name === name), `${name}'s actual @mentions use inline native bot chips`);
  }
  assert.match(state.browserHeading, /FlashAttention prototype validation/);
  const reportView = state.professionalReport;
  assert.deepEqual(reportView.viewport, [1280, 605]); assert.equal(reportView.pageZoom, 1, 'Enlarge actual report fonts, not browser zoom or screenshot pixels');
  assert.ok(parseFloat(reportView.bodyFont) >= 18 && parseFloat(reportView.titleFont) >= 38 && parseFloat(reportView.tableFont) >= 16 && parseFloat(reportView.chartFont) >= 16, 'Readable report body, headings, tables and chart labels');
  assert.ok(reportView.chartVisible && reportView.noHorizontalOverflow && reportView.memoryQualification);
  assert.deepEqual(reportView.chartCounts, expectedReportBins); assert.equal(reportView.sourceLabels.length, 4); assert.equal(reportView.detailGroups, 4);
  assert.equal(state.noImageRetouching, true); assert.equal(state.nativeParentPaintVerified, true);
  assert.equal(state.browserReportSourceSha256, humanRun.files['report.html'].sha256);
  const previous = technicalBefore.previousScene.variants[theme];
  assert.equal(hash(await readFile(path.join(technicalRoot, 'previous', previous.file))), previous.sha256, 'Archive the genuine earlier workshop hero unchanged');
}
assert.deepEqual(heroPair.variants.light.surfaces.map(surface => surface.bounds), heroPair.variants.dark.surfaces.map(surface => surface.bounds), 'Hero native surface bounds match across themes');
assert.equal(delegationRun.request, humanRun.request); assert.equal(delegationRun.userMessageId, humanRun.userMessageId);
assert.deepEqual(delegationRun.sessionHashes, humanRun.sessionHashes, 'Reuse the actual saved workflow without altering conversations');
assert.deepEqual(delegationRun.taskIds, humanRun.initialTaskIds);
assert.ok(delegationRun.noNewModelCalls && delegationRun.savedSessionsUnchanged && delegationRun.originalSourceSessionsUnchanged && delegationRun.handoffsUnchanged);
for (const key of ['allTasksIdle', 'noPendingApprovals', 'noPendingQuestions', 'routinesPaused', 'temporaryPermissionsRevoked', 'appClosed']) assert.equal(delegationRun.cleanup[key], true, `Delegation capture cleanup: ${key}`);
assert.equal(delegationRun.records.length, 2);
assert.equal(Object.keys(delegationBefore.reviewHashes).length, 54); assert.equal(Object.keys(delegationBefore.publishedHashes).length, 104);
assert.equal(Object.keys(delegationBefore.archives.review).length, 2); assert.equal(Object.keys(delegationBefore.archives.published).length, 4);
for (const [file, digest] of Object.entries(delegationBefore.reviewHashes)) assert.equal(hash(await readFile(delegationCapturePath(file))), digest, `Delegation retake preserves unrelated review captures or archives its original: ${file}`);
for (const [file, digest] of Object.entries(delegationBefore.publishedHashes)) assert.equal(hash(await readFile(delegationCapturePath(file, true))), digest, `Delegation retake preserves unrelated published assets or archives its original: ${file}`);
const delegationPair = londonBefore.previousScene;
for (const theme of ['light', 'dark']) {
  const capture = delegationPair.variants[theme], state = capture.stagedState;
  const record = delegationRun.records.find(r => r.theme === theme);
  assert.equal(record.sha256, capture.sha256); assert.equal(hash(await readFile(londonCapturePath(capture.file))), capture.sha256);
  assert.equal(state.actualTheme, theme); assert.equal(state.primaryUi, 'human-request-and-native-handoffs');
  assert.deepEqual(capture.logicalViewport, [1280, 900]); assert.deepEqual([capture.width, capture.height], [1920, 1350]);
  assert.deepEqual(capture.surfaces, []); assert.equal(state.pageZoom, 1); assert.equal(state.fontSize, 18);
  assert.ok(state.sidePanelHidden && state.composeVisible && state.nativeParentPaintVerified && state.noImageRetouching && state.noNewModelCalls && state.savedSessionsUnchanged);
  assert.ok(theme === 'light' ? state.capturedChromeMean > 100 : state.capturedChromeMean < 60, 'Native delegation chrome matches the selected theme');
  for (const key of ['approvalCards', 'pendingQuestions']) assert.equal(state[key], 0, 'Do not bury the delegation workflow in unrelated decision UI');
  for (const key of ['clippedFollowingAssistant', 'modalOpen', 'toastVisible', 'minimizeFocused', 'minimizeFocusVisible']) assert.equal(state[key], false, `Clean delegation framing: ${key}`);
  assert.equal(state.outlineStyle, 'none'); assert.equal(state.outlineWidth, '0px'); assert.equal(state.selectedText, '');
  assert.deepEqual(state.humanRequest, { id: humanRun.userMessageId, text: humanRun.request, fullyVisible: true, precedesHandoffs: true });
  assert.deepEqual(state.nativeHandoffCards.map(c => c.threadId), humanRun.initialTaskIds);
  for (const [index, card] of state.nativeHandoffCards.entries()) {
    const task = humanRun.tasks.find(t => (t.threadId ?? t.id) === card.threadId);
    const saved = delegationRun.tasks[index];
    assert.equal(saved.question, task.question); assert.equal(saved.answer, task.answer); assert.equal(saved.status, 'done');
    assert.equal(card.status, 'done'); assert.equal(card.fullyVisible, true); assert.equal(card.expanded, false); assert.equal(card.disclosure, 'View exchange');
    assert.ok(card.botChips.length >= 3 && card.botChips.every(c => c.tag === 'BUTTON' && c.avatar && c.color), 'Keep real clickable avatar/name chips, not plain mentions');
    assert.ok(card.botChips.some(c => c.name === 'Chief') && card.botChips.some(c => c.name === task.to));
  }
  assert.match(state.nativeHandoffCards[2].response, /116\/116 passed/, 'The implementation card shows the actual passing result');
}
assert.deepEqual(delegationPair.variants.light.stagedState.nativeHandoffCards.map(c => c.text), delegationPair.variants.dark.stagedState.nativeHandoffCards.map(c => c.text), 'Both themes show the same saved exchanges');
const delegationPanel = html.match(/<figure[^>]*id="work-handoff"[^>]*>([\s\S]*?)<\/figure>/)?.[1];
assert.match(delegationPanel, /data-screenshot="handoff"/); assert.match(delegationPanel, /width="2160" height="1500"/);
assert.ok(!delegationPanel.includes('pending file-write'), 'Caption must describe the completed delegation, not the superseded approval state');
assert.equal(londonRun.modelKey, 'openai-codex/gpt-6-luna');
assert.ok(londonRun.modelCalls.length && londonRun.modelCalls.every(c => c.provider === 'openai-codex' && c.model === 'gpt-6-luna'), 'The user requested Luna for this distinct demo');
assert.ok(londonRun.browserActions.some(a => a.tool === 'read_page' && a.text.includes('google.com/maps')), 'Lin actually read Google Maps');
for (const name of ['Lin', 'Ada']) assert.ok(londonRun.tasks.some(t => t.to === name && t.status === 'done'));
for (const [file, digest] of Object.entries(londonBefore.reviewHashes)) assert.equal(hash(await readFile(londonCapturePath(file))), digest);
for (const [file, digest] of Object.entries(londonBefore.publishedHashes)) assert.equal(hash(await readFile(londonCapturePath(file, true))), digest);
for (const [file, metadata] of Object.entries(londonRun.files)) assert.equal(hash(await readFile(path.join(londonRoot, file))), metadata.sha256);
const londonBeforeOrder = JSON.parse(await readFile(path.join(londonRoot, 'pre-order-fix/run.json'), 'utf8'));
assert.deepEqual(londonRun.sessionHashes, londonBeforeOrder.sessionHashes, 'Ordering recapture does not rewrite the saved conversation');
assert.deepEqual(londonRun.files, londonBeforeOrder.files, 'Ordering recapture does not change the exercise');
assert.ok(londonRun.chronologyFix.adjacentRequestsOnly && londonRun.chronologyFix.noNewModelCalls && londonRun.chronologyFix.savedSessionsUnchanged);
for (const theme of ['light', 'dark']) {
  const capture = cleanBefore.previousScene.variants[theme];
  assert.equal(hash(await readFile(cleanCapturePath(capture.file))), capture.sha256);
  assert.equal(capture.sha256, londonRun.records.find(r => r.theme === theme).sha256);
  assert.equal(capture.stagedState.visibleRequest, londonRun.request, 'Show the original prompt at the beginning, not the continuation');
  assert.equal(capture.stagedState.adaStatus, 'done'); assert.equal(capture.stagedState.exercise.trainingOnly, true);
  assert.equal(capture.stagedState.noModelCallsDuringCapture, true);
  assert.deepEqual(capture.stagedState.exchangeOrder.map(e => e.id), ['75f319f4-b65b-4135-97af-9ee15ec2a1f9', '3f842f47-b9d9-4dcb-a473-53ac5e439706', '8783cb70-7e51-4095-93a7-6e76df066599', '2e9951fc-d7e4-4b47-a8be-e880912155ff'], 'A later choose-a-station request stays after the clarification');
  assert.ok(!capture.stagedState.exchangeOrder[0].request.includes('Choose a busy'));
  assert.equal(hash(await readFile(path.join(londonRoot, 'pre-order-fix', capture.file))), londonBeforeOrder.records.find(r => r.theme === theme).sha256);
}
assert.equal(cleanRun.request, londonRun.request, 'Do not change the original human prompt to conceal the delegation issue');
assert.equal(cleanRun.modelKey, 'openai-codex/gpt-6-luna');
assert.ok(cleanRun.modelCalls.length && cleanRun.modelCalls.every(c => c.provider === 'openai-codex' && c.model === 'gpt-6-luna'));
assert.equal(cleanRun.selection.delegatedChoice, true); assert.equal(cleanRun.selection.askedChiefWhichStation, false);
assert.match(cleanRun.selection.linRequest, /Identify and select.*yourself/);
assert.match(cleanRun.selection.linResult, /Selected.*Waterloo/);
assert.ok(!cleanRun.tasks.some(t => t.to === 'Chief' && /which.{0,40}station|specify.{0,40}station/i.test(t.question)), 'Lin must not ask Chief to make the delegated station choice');
assert.ok(cleanRun.browserActions.some(a => a.tool === 'read_page' && a.text.includes('google.com/maps')));
assert.ok(cleanRun.researchReads.some(r => r.text.includes('Waterloo')), 'Ada actually reads Lin’s completed research');
for (const [file, metadata] of Object.entries(cleanRun.files)) assert.equal(hash(await readFile(path.join(cleanRoot, file))), metadata.sha256);
for (const [file, digest] of Object.entries(cleanBefore.reviewHashes)) assert.equal(hash(await readFile(cleanCapturePath(file))), digest);
for (const [file, digest] of Object.entries(cleanBefore.publishedHashes)) assert.equal(hash(await readFile(cleanCapturePath(file, true))), digest);
const originalReportRun = JSON.parse(await readFile(path.join(cleanRoot, 'report-original/run.json'), 'utf8'));
assert.deepEqual(cleanRun.sessionHashes, originalReportRun.sessionHashes, 'The manual report pass must not change conversation history');
assert.deepEqual(cleanRun.modelCalls, originalReportRun.modelCalls, 'No bot calls for the manual report redesign');
assert.ok(cleanRun.presentationRefresh.noBotCalls && cleanRun.presentationRefresh.presentationOnly && cleanRun.presentationRefresh.unchangedCasesKeyAndScoring);
const manualReport = await readFile(path.join(cleanRoot, 'training.html'), 'utf8');
const originalReport = await readFile(path.join(cleanRoot, 'report-original/training.html'), 'utf8');
assert.equal(hash(originalReport), originalReportRun.files['training.html'].sha256);
assert.equal(manualReport.match(/<script>([\s\S]*?)<\/script>/)[1], originalReport.match(/<script>([\s\S]*?)<\/script>/)[1], 'Keep every scenario, answer key and scoring function unchanged');
assert.deepEqual([...manualReport.matchAll(/href="([^"]+)"/g)].map(m => m[1]), cleanRun.presentationRefresh.sourceLinks);
for (const name of ['research.md', 'facilitator.md']) assert.equal(cleanRun.files[name].sha256, originalReportRun.files[name].sha256);
for (const theme of ['light', 'dark']) {
  const capture = sourceScenes.get('02-team-delegation-and-approval').variants[theme], state = capture.stagedState;
  assert.equal(capture.sha256, cleanRun.records.find(r => r.theme === theme).sha256);
  assert.equal(state.visibleRequest, cleanRun.request); assert.equal(state.originalPromptFullyVisible, true);
  assert.equal(state.researchExpanded, true); assert.match(state.linRequest, /Identify and select.*yourself/);
  assert.match(state.linResult, /Selected.*Waterloo/); assert.equal(state.noModelCallsDuringCapture, true);
  assert.equal(state.exercise.bodyFont, '28px'); assert.equal(state.exercise.titleFont, '72px'); assert.equal(state.exercise.tableFont, '26px');
  assert.equal(state.exercise.pageZoom, 1); assert.ok(state.exercise.noHorizontalOverflow && state.exercise.startVisible);
  assert.deepEqual(state.exercise.metricValues, ['8', '4', '2', '10 min']);
  assert.equal(state.exercise.nativePreviewCapture.noImageResizing, true);
}
const names = new Set([...html.matchAll(/data-screenshot="([^"]+)"/g)].map(match => match[1]));
assert.equal(names.size, 26, 'The page uses 26 selected review scenes');
assert.equal(manifest.scenes.length, 26);
assert.equal(manifest.captures.length, 52);
assert.deepEqual(new Set(manifest.scenes.map(scene => scene.name)), names, 'Publish only scenes used by the page');
assert.equal(review.scenes.length, 27, 'Keep the complete original review set');
assert.equal(review.captures.length, 54);
const reviewOnlyScene = '16-marimo-live-pairing-approval';
assert.ok(!manifest.scenes.some(scene => scene.sourceScene === reviewOnlyScene), 'Live Python is review-only');
assert.deepEqual(new Set([...manifest.scenes.map(scene => scene.sourceScene), reviewOnlyScene]), new Set(review.scenes.map(scene => scene.id)), 'Every review scene is explicitly published or retained for review only');
for (const theme of ['light', 'dark']) {
  const original = sourceScenes.get(reviewOnlyScene).variants[theme];
  assert.equal(hash(await readFile(path.join(root, 'captures-review', original.file))), original.sha256, 'Retired Live Python original remains unchanged');
}
for (const name of names) {
  for (const theme of ['light', 'dark']) {
    const file = `${name}-${theme}.png`, entry = byFile.get(file);
    assert.ok(entry, `Missing capture provenance: ${file}`);
    const source = sourceScenes.get(entry.sourceScene)?.variants[theme];
    assert.ok(source, `Unknown review source: ${file}`);
    assert.equal(entry.theme, theme);
    assert.equal(entry.width, source.width); assert.equal(entry.height, source.height);
    assert.equal(entry.sha256, source.sha256, `Must publish the approved original: ${file}`);
    const original = await readFile(path.join(root, 'assets/screenshots', file));
    assert.equal(hash(original), entry.sha256, `Changed original ${file}`);
    const preview = await readFile(path.join(root, 'assets/screenshots', entry.preview));
    assert.equal(hash(preview), entry.previewSha256, `Changed preview ${entry.preview}`);
    assert.match(html, new RegExp(`srcset="\\./assets/screenshots/${name}-${theme}\\.webp"`));
  }
}
const images = (await readdir(path.join(root, 'assets/screenshots'))).filter(name => /\.(png|webp)$/.test(name));
assert.equal(images.length, 104, 'No obsolete images in the published screenshot directory');

const server = createSiteServer();
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
const origin = `http://127.0.0.1:${server.address().port}`;
try {
  const page = await fetch(origin); assert.equal(page.status, 200);
  assert.match(page.headers.get('content-type'), /text\/html/);
  for (const asset of ['/assets/fonts/Lato-Regular.woff2', '/assets/fonts/Lato-Bold.woff2', '/assets/brand/icon.svg', '/assets/screenshots/team-dark.webp']) {
    assert.equal((await fetch(origin + asset, { method: 'HEAD' })).status, 200);
  }
  for (const privatePath of ['/.work/session.json', '/tools/check.mjs', '/serve.mjs', '/artifacts/browser-check.log', '/captures-review/captures.jsonl', '/%2e%2e/package.json', '/assets/%2e%2e/README.md']) {
    assert.equal((await fetch(origin + privatePath)).status, 404, `Must not expose ${privatePath}`);
  }
  const pdf = await fetch(origin + '/assets/examples/workshop-brief.pdf');
  assert.equal(pdf.status, 200); assert.equal(pdf.headers.get('content-type'), 'application/pdf');
  assert.deepEqual(Buffer.from(await pdf.arrayBuffer()), await readFile(path.join(root, 'assets/examples/workshop-brief.pdf')));
  assert.equal((await fetch(origin, { method: 'POST' })).status, 405);
} finally { await new Promise(resolve => server.close(resolve)); }
console.log('PASS: horizontal feature browser and two-column mobile grid, titled question section, teammates-first section order, academic Lato typography and palette, direct headings, fixed hero, combined setup/download section, anchors, ARIA references, local assets, all 26 published scenes / 52 approved originals and preview hashes, defocused human-led technical hero with the exact human request, three native handoffs, real DocFoo/Sol retrieval and 116 executed CPU checks, browser/routines/activity retention, actual pending Q&A, native routine editor and original-prompt London delegation demo in both themes, unchanged other captures, Telegram illustration and sample PDF, deployment boundaries, text contrast, and motion policy.');
