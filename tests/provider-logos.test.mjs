import assert from 'node:assert/strict';
import { readFile, readdir } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { getProviderLogoMetadata, providerLogo } from '../dist/renderer/providers/provider-logos.js';
import { builtinProviders } from '@earendil-works/pi-ai/providers/all';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const source = path.join(root, 'src/renderer/assets');
const built = path.join(root, 'dist/renderer/assets');
const cases = [
  ['pikins', 'pikins'],
  ['openai', 'openai'], ['openai-codex', 'openai'], ['anthropic', 'anthropic'],
  ['google', 'google'], ['google-vertex', 'vertexai'], ['gemini', 'gemini'],
  ['xai', 'xai'], ['groq', 'groq'], ['mistral', 'mistral'], ['deepseek', 'deepseek'],
  ['openrouter', 'openrouter'], ['amazon-bedrock', 'bedrock'],
  ['azure-openai-responses', 'azureai'], ['github-copilot', 'githubcopilot'],
  ['ant-ling', 'antgroup'], ['baseten', 'baseten'], ['cerebras', 'cerebras'],
  ['cloudflare-ai-gateway', 'cloudflare'], ['fireworks', 'fireworks'],
  ['huggingface', 'huggingface'], ['inferx', 'inferx'], ['inception', 'inception'], ['llamacpp', 'llamacpp'], ['kimi-coding', 'kimi'], ['minimax-cn', 'minimax'],
  ['moonshotai-cn', 'moonshot'], ['nvidia', 'nvidia'], ['opencode-go', 'opencode'],
  ['qwen-token-plan-individual', 'qwen'], ['together', 'together'],
  ['vercel-ai-gateway', 'vercel'], ['zai-coding-cn', 'zai'],
  ['meta', 'meta'], ['radius', 'radius'], ['typesafe', 'typesafe'],
  ['xiaomi', 'xiaomi'], ['xiaomi-token-plan-ams', 'xiaomi'],
  ['xiaomi-token-plan-cn', 'xiaomi'], ['xiaomi-token-plan-sgp', 'xiaomi'],
];

class Element {
  constructor(tagName) { this.tagName = tagName; this.attributes = new Map(); this.children = []; this.className = ''; this.textContent = ''; }
  setAttribute(name, value) { this.attributes.set(name, String(value)); }
  getAttribute(name) { return this.attributes.get(name) ?? null; }
  appendChild(child) { this.children.push(child); return child; }
}
function withDocument(work) {
  const previous = globalThis.document;
  globalThis.document = { createElement: tag => new Element(tag) };
  try { work(); } finally { if (previous === undefined) delete globalThis.document; else globalThis.document = previous; }
}

test('explicit provider IDs resolve to allowlisted local logos; names cannot invent a brand', () => {
  for (const [id, asset] of cases) assert.equal(getProviderLogoMetadata(id)?.assetId, asset, id);
  assert.equal(getProviderLogoMetadata(' OPENAI-CODEX ')?.assetId, 'openai');
  assert.deepEqual(getProviderLogoMetadata(' InferX '), { assetId: 'inferx', brandName: 'InferX', monochrome: true });
  for (const id of ['my-local-provider', 'company-alias', 'toString', '__proto__', 'https://example.com/openai.svg', '../openai', '<img src=x>']) assert.equal(getProviderLogoMetadata(id), undefined);
  withDocument(() => {
    const local = providerLogo('my-local-provider', 'OpenAI');
    assert.equal(local.children.length, 0);
    assert.equal(local.className, 'provider-logo provider-logo-fallback');
    assert.equal(local.textContent, 'OP');
  });
});

test('every installed built-in provider has an explicit local logo, including classifier-only providers', () => {
  const providers = builtinProviders(); assert.ok(providers.length >= 40);
  for (const provider of providers) assert.ok(getProviderLogoMetadata(provider.id), `Missing logo for ${provider.name} (${provider.id})`);
});

test('provider logos use only vetted local images and safe text fallbacks', () => withDocument(() => {
  for (const [id, asset] of cases) {
    const logo = providerLogo(id);
    assert.equal(logo.tagName, 'span'); assert.equal(logo.getAttribute('aria-hidden'), 'true');
    assert.equal(logo.children.length, 1);
    const image = logo.children[0];
    assert.equal(image.tagName, 'img'); assert.equal(image.getAttribute('src'), asset === 'pikins' ? './assets/icon.svg' : `./assets/providers/${asset}.svg`);
    assert.equal(image.getAttribute('alt'), ''); assert.equal(image.getAttribute('width'), '24');
    assert.equal(image.getAttribute('onerror'), null);
  }
  const custom = providerLogo('custom/unsafe?provider', 'North Star AI');
  assert.equal(custom.textContent, 'NS'); assert.equal(custom.children.length, 0);
  const unsafe = providerLogo('anything', '<img src=x onerror=alert(1)>');
  assert.equal(unsafe.children.length, 0); assert.ok(unsafe.textContent.length <= 2);
  assert.equal(providerLogo('pikins').className, 'provider-logo');
  assert.equal(providerLogo('google').className, 'provider-logo');
  assert.equal(providerLogo('openai').className, 'provider-logo provider-logo-monochrome');
  assert.equal(providerLogo('inferx').className, 'provider-logo provider-logo-monochrome');
  assert.equal(providerLogo('meta').className, 'provider-logo');
  for (const id of ['radius', 'typesafe', 'xiaomi', 'inception']) assert.equal(providerLogo(id).className, 'provider-logo provider-logo-monochrome');
}));

test('provider SVGs are safe, include selected brand colours, and match pinned provenance', async () => {
  const dir = path.join(source, 'providers');
  const manifest = JSON.parse(await readFile(path.join(dir, 'SOURCES.json'), 'utf8'));
  assert.equal(manifest.repository, 'https://github.com/lobehub/lobe-icons');
  assert.equal(manifest.commit, '79b551cf26aab9ea4ac701fb807160950a5b860f');
  assert.equal(manifest.files['inferx.svg'].sourceUrl, 'https://inferx.net/inferx-logo-symbol-media.svg');
  assert.equal(manifest.files['inferx.svg'].sourcePage, 'https://inferx.net/media');
  assert.match(manifest.files['inferx.svg'].license, /Not covered by the LobeHub MIT license/);
  for (const brand of ['radius', 'typesafe']) {
    assert.match(manifest.files[`${brand}.svg`].sourceUrl, /^https:\/\//);
    assert.match(manifest.files[`${brand}.svg`].license, /Not covered by the LobeHub MIT license/);
    assert.match(manifest.files[`${brand}.svg`].modifications, /path unchanged/);
  }
  const svgFiles = (await readdir(dir)).filter(file => file.endsWith('.svg')).sort();
  assert.deepEqual(svgFiles, Object.keys(manifest.files).sort());
  assert.deepEqual(svgFiles, [...new Set(cases.filter(([, asset]) => asset !== 'pikins').map(([, asset]) => asset + '.svg'))].sort());
  for (const file of svgFiles) {
    const bytes = await readFile(path.join(dir, file)), svg = bytes.toString('utf8');
    assert.equal(createHash('sha256').update(bytes).digest('hex'), manifest.files[file].sha256, file);
    assert.match(svg, /^<svg\b/);
    assert.doesNotMatch(svg, /<\s*(?:script|foreignObject|iframe|image|use|a)\b/i);
    assert.doesNotMatch(svg, /\bon[a-z]+\s*=|\b(?:href|src)\s*=/i);
    for (const [, url] of svg.matchAll(/url\(([^)]+)\)/g)) assert.match(url, /^#[\w-]+$/, file);
    assert.ok((await readFile(path.join(built, 'providers', file))).equals(bytes), file + ' copied to build');
  }
  assert.match(await readFile(path.join(dir, 'google.svg'), 'utf8'), /#4285F4/);
  assert.match(await readFile(path.join(dir, 'mistral.svg'), 'utf8'), /#FFAF00/);
});

test('PiKins provider reuses the original app logo without monochrome styling or duplicate artwork', async () => {
  assert.deepEqual(getProviderLogoMetadata(' PiKins '), { assetId: 'pikins', brandName: 'PiKins', monochrome: false });
  const canonical = await readFile(path.join(root, 'build/icon.svg'));
  assert.ok((await readFile(path.join(built, 'icon.svg'))).equals(canonical));
  const svg = canonical.toString('utf8');
  assert.match(svg, /^<svg\b/);
  assert.doesNotMatch(svg, /<\s*(?:script|foreignObject|iframe|image|use|a)\b|\bon[a-z]+\s*=|\b(?:href|src)\s*=/i);
  assert.match(svg, /#A6C8B6/);
});

test('font and redistribution licenses actually reach the distributable build', async () => {
  for (const file of ['fonts/InterVariable.woff2', 'fonts/OFL.txt', 'fonts/NOTICE.md', 'providers/LICENSE.txt', 'providers/LLAMACPP-LICENSE.txt', 'providers/NOTICE.md', 'providers/SOURCES.json']) {
    const original = await readFile(path.join(source, file));
    assert.ok((await readFile(path.join(built, file))).equals(original), file);
  }
  const font = await readFile(path.join(source, 'fonts/InterVariable.woff2'));
  assert.equal(font.subarray(0, 4).toString('ascii'), 'wOF2');
  assert.equal(font.readUInt32BE(8), font.length);
  assert.equal(createHash('sha256').update(font).digest('hex'), '693b77d4f32ee9b8bfc995589b5fad5e99adf2832738661f5402f9978429a8e3');
  assert.match(await readFile(path.join(built, 'fonts/OFL.txt'), 'utf8'), /SIL OPEN FONT LICENSE Version 1\.1/);
  assert.match(await readFile(path.join(built, 'providers/LICENSE.txt'), 'utf8'), /MIT License/);
});
