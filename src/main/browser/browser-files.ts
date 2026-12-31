import { existsSync, realpathSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import type { Bot } from '../../shared/contracts/ipc.js';
import type { Approvals } from '../security/approvals.js';
import { classifyOmnibox } from './omnibox.js';
import { pathInside, WorkspaceAccess } from '../workspace/workspace-access.js';

export type BrowserAddress =
  | { kind: 'url'; url: string }
  | { kind: 'file'; path: string; search: string; hash: string };

const DOCUMENT_NAME = /\.(?:html?|xhtml|pdf|png|jpe?g|gif|webp|bmp|avif|ico|svgz?|txt|json|xml|css|js|mjs|mp4|webm|mov|mp3|wav|ogg|md)$/i;

export function browserAddress(input: string, workspace?: string | null): BrowserAddress {
  const text = input.trim();
  if (!text || text.includes('\0')) throw new Error('Choose a web address or local file path.');
  if (/^file:/i.test(text)) {
    const url = new URL(text);
    return { kind: 'file', path: fileURLToPath(url), search: url.search, hash: url.hash };
  }
  const file = (): BrowserAddress => ({ kind: 'file', path: text, search: '', hash: '' });
  if (path.isAbsolute(text) || /^[a-z]:[\\/]/i.test(text) || /^\.{1,2}[\\/]/.test(text)) return file();
  if (/^https?:\/\//i.test(text)) {
    const intent = classifyOmnibox(text);
    if (intent.kind === 'url') return intent;
    throw new Error('Choose a valid http(s) URL.');
  }
  const intent = classifyOmnibox(text);
  if (/^[a-z][a-z\d+.-]*:/i.test(text) && intent.kind !== 'url') {
    throw new Error('Only http(s) URLs, file:// URLs and local file paths are supported.');
  }
  if (text.includes('\\') || !text.includes('/') && DOCUMENT_NAME.test(text) || workspace && existsSync(path.resolve(workspace, text))) return file();
  if (intent.kind === 'url') return intent;
  if (text.includes('/')) return file();
  throw new Error('Choose a web address or local file path, not search text.');
}

export class BrowserFileAccess {
  private scopes = new Map<string, () => void>();

  constructor(private bot: () => Bot, private approvals: Approvals) {}

  get workspace(): string | null { return this.bot().workspace; }

  async authorize(address: Extract<BrowserAddress, { kind: 'file' }>, signal?: AbortSignal): Promise<string> {
    const bot = this.bot(), access = new WorkspaceAccess(bot, this.approvals, 'Browser preview (including local files in this folder and its subdirectories)');
    signal?.throwIfAborted();
    const file = access.resolve(address.path);
    if (!statSync(file).isFile()) throw new Error('Choose a regular file, not a directory.');
    const outside = !pathInside(access.root, file);
    const root = outside ? path.dirname(file) : access.root;
    const epoch = this.approvals.authorizationEpoch(bot.id);
    if (outside) await access.authorize('read', root, signal,
      `Browser preview of ${file}. This allows the page to load local files/resources within ${root} and its subdirectories.`);
    const validate = () => {
      access.assertAuthorized();
      if (this.bot().workspace !== bot.workspace || realpathSync(root) !== root || outside && this.approvals.authorizationEpoch(bot.id) !== epoch) {
        throw new Error('Local browser file access was revoked or changed.');
      }
    };
    signal?.throwIfAborted();
    access.revalidate(address.path, file);
    validate();
    this.scopes.set(root, validate);
    const url = pathToFileURL(file);
    url.search = address.search;
    url.hash = address.hash;
    return url.href;
  }

  readUrl(url: string): string | null {
    try {
      const file = realpathSync(fileURLToPath(url));
      if (!statSync(file).isFile()) return null;
      for (const [root, validate] of this.scopes) {
        try { validate(); } catch { this.scopes.delete(root); continue; }
        if (pathInside(root, file)) return pathToFileURL(file).href;
      }
    } catch {  }
    return null;
  }

  canRead(url: string): boolean { return this.readUrl(url) !== null; }

  clear(): void { this.scopes.clear(); }
}
