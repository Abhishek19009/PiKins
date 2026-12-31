import { createHash, randomUUID } from 'node:crypto';
import path from 'node:path';
import { realpathSync } from 'node:fs';
import type { Store } from '../storage/store.js';
import type { DocfooComment, DocfooStudyDocument, DocfooCommentsState } from '../../shared/docfoo/docfoo-comments.js';
import { validDocfooAnchor, nearestDocfooGraph, DOCFOO_COMMENT_QUESTION_LIMIT, DOCFOO_COMMENT_CONTEXT_LIMIT } from '../../shared/docfoo/docfoo-comments.js';
import { docfooScope, type DocfooCollectionView, type DocfooDocument } from '../../shared/docfoo/docfoo.js';
import { redactSecrets } from '../security/redact.js';

export const docfooDocumentRevision = (markdown: string): string => createHash('sha256').update(markdown).digest('hex');
const busy = (comment: DocfooComment) => comment.status === 'queued' || comment.status === 'running';
export function sameDocfooLibrary(a: string, b: string): boolean {
  const canonical = (value: string) => { try { return realpathSync(value); } catch { return path.normalize(value); } };
  const first = canonical(a), second = canonical(b);
  return process.platform === 'win32' ? first.toLowerCase() === second.toLowerCase() : first === second;
}

export class DocfooComments {
  private batches = new Map<string, AbortController>();
  private pending = new Set<Promise<void>>();
  get busy(): boolean { return this.batches.size > 0; }
  constructor(private store: Store, private changed: () => void, private hooks: {
    read: (document: DocfooStudyDocument) => DocfooDocument;
    validate: () => void;
    concurrency: () => 1 | 3;
    collections: (document: DocfooStudyDocument) => DocfooCollectionView[];
    run: (document: DocfooStudyDocument, comments: DocfooComment[], signal: AbortSignal) => Promise<void>;
  }) { this.store.data.docfoo!.studyDocuments ??= []; }
  private get data() { return this.store.data.docfoo!; }
  private async commit(change: () => void): Promise<void> {
    await this.store.transaction(change);
  }
  async register(library: string, source: DocfooDocument, scope?: string | null): Promise<DocfooDocument> {
    const document=await this.store.transaction(() => {
      let document=this.data.studyDocuments!.find(item=>sameDocfooLibrary(item.library,library)&&item.file===source.file);
      if(!document){document={id:randomUUID(),library,file:source.file,comments:[],scope};this.data.studyDocuments!.push(document);}
      else if(!this.batches.has(document.id))document.scope=document.selectedScope??scope;
      return document;
    });
    return { ...source, studyId: document.id, revision: docfooDocumentRevision(source.markdown) };
  }
  private document(id: unknown): DocfooStudyDocument {
    const document = typeof id === 'string' ? this.data.studyDocuments!.find(item => item.id === id) : undefined;
    if (!document) throw new Error('Study document is unavailable. Reopen it from Collections or a recorded citation.');
    return document;
  }
  state(id: unknown): DocfooCommentsState {
    const document = this.document(id), queries = new Set(document.comments.map(comment => comment.queryId));
    return { document, queries: this.data.queries.filter(query => queries.has(query.id)), concurrency: this.hooks.concurrency(), collections: this.hooks.collections(document) };
  }
  async selectScope(id: unknown, value: unknown): Promise<DocfooCommentsState> {
    const document = this.document(id);
    if (this.batches.has(document.id)) throw new Error('Wait for this document’s comment queries to finish before changing collections.');
    const collections = this.hooks.collections(document), scope = value === null ? undefined : docfooScope(value);
    if (scope !== undefined && !collections.some(item => item.scope === scope && item.searchable && !item.needsPreparation))
      throw new Error('Choose a prepared collection from this document’s library. No fallback collection will be used.');
    await this.commit(() => {
      document.selectedScope = scope;
      document.scope = scope ?? nearestDocfooGraph(document.file, collections.filter(item => item.searchable && !item.needsPreparation).map(item => item.scope));
    });
    this.changed(); return this.state(id);
  }
  async save(id: unknown, input: unknown): Promise<DocfooCommentsState> {
    const document = this.document(id);
    if (!input || typeof input !== 'object') throw new Error('Invalid study comment.');
    const value = input as Partial<DocfooComment>;
    if (typeof value.question !== 'string' || !value.question.trim() || value.question.length > DOCFOO_COMMENT_QUESTION_LIMIT)
      throw new Error(`Write a question of at most ${DOCFOO_COMMENT_QUESTION_LIMIT.toLocaleString()} characters.`);
    const existing = value.id === undefined ? undefined : document.comments.find(comment => comment.id === value.id);
    if (value.id !== undefined && !existing) throw new Error('This study comment no longer exists.');
    if (existing && busy(existing)) throw new Error('Stop this document’s comment queries before editing.');
    if (!existing) {
      if (!validDocfooAnchor(value.anchor) || typeof value.context !== 'string' || value.context.length > DOCFOO_COMMENT_CONTEXT_LIMIT)
        throw new Error('Select document text again to attach this comment.');
      if (value.anchor.revision !== docfooDocumentRevision(this.hooks.read(document).markdown))
        throw new Error('This document changed. Reopen it before adding comments.');
    }
    await this.commit(() => {
      if (existing) {
        if (existing.question !== value.question!.trim()) {
          this.discardQuery(existing); existing.question = value.question!.trim(); existing.status = 'draft'; existing.updatedAt = Date.now(); delete existing.error; delete existing.readAt;
        }
      } else document.comments.push({ id: randomUUID(), anchor: { ...value.anchor! }, context: value.context!, question: value.question!.trim(), status: 'draft', createdAt: Date.now(), updatedAt: Date.now() });
    });
    this.changed(); return this.state(id);
  }
  async remove(id: unknown, commentId: unknown): Promise<DocfooCommentsState> {
    const document = this.document(id), comment = document.comments.find(item => item.id === commentId);
    if (!comment) throw new Error('This study comment no longer exists.');
    if (busy(comment)) throw new Error('Stop this document’s comment queries before deleting.');
    await this.commit(() => { this.discardQuery(comment); document.comments = document.comments.filter(item => item !== comment); });
    this.changed(); return this.state(id);
  }
  async markRead(id: unknown, commentId: unknown): Promise<DocfooCommentsState> {
    const document = this.document(id), comment = document.comments.find(item => item.id === commentId);
    if (!comment) throw new Error('This study comment no longer exists.');
    if (comment.status === 'done' && comment.queryId && this.data.queries.some(query => query.id === comment.queryId && query.result) && (comment.readAt === undefined || comment.readAt < comment.updatedAt)) {
      await this.commit(() => { comment.readAt = Math.max(Date.now(), comment.updatedAt); }); this.changed();
    }
    return this.state(id);
  }
  private discardQuery(comment: DocfooComment): void {
    if (comment.queryId) this.data.queries = this.data.queries.filter(query => query.id !== comment.queryId || query.studyCommentId !== comment.id);
    delete comment.queryId;
  }
  async send(id: unknown): Promise<DocfooCommentsState> {
    const document = this.document(id);
    if (this.batches.has(document.id)) throw new Error('This document’s comments are already being answered.');
    this.hooks.validate(); this.hooks.read(document);
    const pending = document.comments.filter(comment => comment.status !== 'done' && !busy(comment));
    if (!pending.length) throw new Error('Add or edit a comment before sending.');
    const controller = new AbortController(); this.batches.set(document.id, controller);
    try { await this.commit(() => { for (const comment of pending) { this.discardQuery(comment); comment.status = 'queued'; delete comment.error; delete comment.readAt; } }); }
    catch (error) { this.batches.delete(document.id); throw error; }
    this.changed();
    const work = this.hooks.run(document, pending, controller.signal).catch(error => {
      for (const comment of pending.filter(busy)) {
        comment.status = controller.signal.aborted ? 'cancelled' : 'failed';
        comment.error = redactSecrets(error instanceof Error ? error.message : String(error));
      }
    }).finally(async () => { try { await this.store.save(); } finally { this.batches.delete(document.id); this.changed(); } });
    this.pending.add(work);
    void work.then(() => this.pending.delete(work), () => this.pending.delete(work));
    return this.state(id);
  }
  cancel(id: unknown): void { this.batches.get(this.document(id).id)?.abort(); }
  stopAll(): void { for (const controller of this.batches.values()) controller.abort(); }
  async shutdown(): Promise<void> { this.stopAll(); await Promise.allSettled([...this.pending]); }
}
