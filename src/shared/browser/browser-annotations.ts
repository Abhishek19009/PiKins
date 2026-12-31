export const ANNOTATION_MAX_TARGETS = 8;
export const ANNOTATION_MAX_COMMENTS = 20;
export const ANNOTATION_MAX_TEXT = 2000;
export const ANNOTATION_MAX_HTML = 1200;
export const ANNOTATION_MAX_SELECTOR = 1024;

export interface AnnotationTarget { selector: string; tag: string; text: string; html: string; }
export interface HtmlComment { id: string; comment: string; targets: AnnotationTarget[]; sending?: boolean; }
export interface CommentProgress {
  id: string; rootId: string; taskId: string; state: 'running' | 'done' | 'failed' | 'stopped';
  startedAt: number; activity: string; reply: string; error?: string;
}
export interface HtmlAnnotations {
  key: string; documentId: number; available: boolean; reason: string; enabled: boolean;
  selection: AnnotationTarget[]; comments: HtmlComment[]; progress?: CommentProgress;
}
export interface AnnotationPickerSettings {
  documentId: number; enabled: boolean; comments: Array<{ number: number; selectors: string[] }>;
}

export function browserPageUrl(url: string): boolean { return /^(https?|file):/i.test(url); }

export function htmlFileKey(url: string): string {
  try { const file = new URL(url); if (file.protocol !== 'file:') return ''; file.search = ''; file.hash = ''; return file.href; }
  catch { return ''; }
}

export function annotationTargets(value: unknown): AnnotationTarget[] {
  if (!Array.isArray(value) || value.length > ANNOTATION_MAX_TARGETS) throw new Error('Choose up to 8 areas of the page.');
  const seen = new Set<string>();
  return value.map(target => {
    if (!target || typeof target !== 'object' || Array.isArray(target)) throw new Error('Invalid component selection.');
    const { selector, tag, text, html } = target as Record<string, unknown>;
    if (typeof selector !== 'string' || !selector || selector.length > ANNOTATION_MAX_SELECTOR ||
        typeof tag !== 'string' || !tag || tag.length > 80 || typeof text !== 'string' || text.length > 240 ||
        typeof html !== 'string' || html.length > ANNOTATION_MAX_HTML || seen.has(selector)) throw new Error('Invalid component selection.');
    seen.add(selector); return { selector, tag, text, html };
  });
}
