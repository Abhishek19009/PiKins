import { existsSync, lstatSync, realpathSync } from 'node:fs';
import path from 'node:path';
import type { Bot } from '../../shared/contracts/ipc.js';
import type { Approvals } from '../security/approvals.js';

export function pathInside(root: string, target: string): boolean {
  const relative = path.relative(root, target);
  return relative === '' || (relative !== '..' && !relative.startsWith('..' + path.sep) && !path.isAbsolute(relative));
}

export type FileAction = 'read' | 'list' | 'write' | 'delete';

export class WorkspaceAccess {
  readonly root: string;
  private readonly selected: string;
  constructor(private bot: Bot, private approvals: Approvals, private requester = '') {
    if (!bot.workspace) throw new Error('Choose a coding workspace first.');
    this.selected = bot.workspace;
    this.root = realpathSync(this.selected);
  }

  assertAuthorized(): void {
    if (this.bot.workspace !== this.selected || realpathSync(this.selected) !== this.root) {
      throw new Error('Workspace access was revoked or changed.');
    }
  }

  resolve(requested: string, forWrite = false): string {
    this.assertAuthorized();
    if (!requested || requested.includes('\0')) throw new Error('Choose a valid file path.');
    const target = path.resolve(this.root, requested);
    if (existsSync(target)) {
      if (forWrite && lstatSync(target).isSymbolicLink()) throw new Error('Symlink write/delete targets are not permitted.');
      const resolved = realpathSync(target);
      if (forWrite && resolved === this.root) throw new Error('Choose a file path.');
      return resolved;
    }
    try { if (lstatSync(target).isSymbolicLink()) throw new Error('Dangling symlink targets are not permitted.'); }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
    if (!forWrite) throw new Error('File does not exist.');
    let ancestor = path.dirname(target);
    while (!existsSync(ancestor)) {
      const parent = path.dirname(ancestor);
      if (parent === ancestor) throw new Error('Parent directory is unavailable.');
      ancestor = parent;
    }
    return path.resolve(realpathSync(ancestor), path.relative(ancestor, target));
  }

  revalidate(requested: string, expected: string, forWrite = false): void {
    if (this.resolve(requested, forWrite) !== expected) throw new Error('File destination changed during approval; request approval again.');
  }

  async authorize(action: FileAction, requested: string, signal?: AbortSignal, details = ''): Promise<string> {
    signal?.throwIfAborted();
    const writing = action === 'write' || action === 'delete';
    const target = this.resolve(requested, writing);
    const outside = !pathInside(this.root, target);
    const tool = action === 'delete' ? 'delete_file' : outside ? `outside_workspace_${action}` : action === 'write' ? 'write_file' : undefined;
    if (tool) {
      const description = `${this.requester ? this.requester + ': ' : ''}${action === 'delete' ? 'Permanently delete' : action[0].toUpperCase() + action.slice(1)} ${requested}${outside ? ' OUTSIDE the selected workspace' : ''}. Destination: ${target}. Workspace: ${this.root}.`;
      const args = JSON.stringify({ operation: action, requestedPath: requested, resolvedPath: target, workspace: this.root, ...(details ? { details } : {}) }, null, 2);
      if (!await this.approvals.request(this.bot.id, tool, description, signal, undefined, undefined, args)) throw new Error('Denied or expired');
    }
    signal?.throwIfAborted();
    this.revalidate(requested, target, writing);
    return target;
  }
}
