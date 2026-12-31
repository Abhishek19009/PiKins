import type { AgentSession } from "@earendil-works/pi-coding-agent";
import { originalSkillQuery } from '../../shared/skills/skill-references.js';
import { browserCommentDisplay, COMMENT_CONTEXT_ID, splitBrowserCommentContext, withBrowserCommentContext } from '../../shared/browser/browser-comment-context.js';
import { transcriptMessages } from "./messages.js";
import { attachmentFiles, type ChatFile } from '../../shared/media/chat-files.js';

type UserMessage = Extract<AgentSession["messages"][number], { role: "user" }>;
export interface RestoredQuery {
  text: string;
  attachment: { text: string; names: string[]; files?: ChatFile[]; images: Array<{ type: "image"; data: string; mimeType: string }> } | null;
}

export function restoreQuery(message: UserMessage): RestoredQuery {
  const content = message.content;
  let text = typeof content === "string" ? content : content.filter(part => part.type === "text").map(part => part.text).join("");
  text=originalSkillQuery(text);
  const split=splitBrowserCommentContext(text), display=browserCommentDisplay(text);
  const context=split.context??(display!==text?`${COMMENT_CONTEXT_ID}\nPrevious preview request for reference only. Follow the current user message instead of its old comments.\n\n${text}`:undefined);
  text=display;
  const snippets: string[] = [], names: string[] = [];
  if(context){snippets.push(withBrowserCommentContext('',context).trimEnd());names.push('Page details');}
  text = text.replace(/(?:\n\n)?(<user_attachment name="([^"]*)">[\s\S]*?<\/user_attachment>)/g, (_match, snippet: string, name: string) => {
    snippets.push(snippet); names.push(name); return "";
  });
  const images = typeof content === "string" ? [] : content.filter(part => part.type === "image").map(part => ({ type: "image" as const, data: part.data, mimeType: part.mimeType }));
  for (const [index, image] of images.entries()) names.push(`Restored image ${index + 1}.${image.mimeType.split("/")[1]?.replace("jpeg", "jpg") || "png"}`);
  return { text, attachment: snippets.length || images.length ? { text: snippets.join("\n\n"), images, names, files: attachmentFiles(snippets.join('\n\n')) } : null };
}

export function queryDraft(session: Pick<AgentSession, "sessionManager">, entryId: string, hiddenTurnTimes: readonly number[] = []): RestoredQuery {
  const branch = session.sessionManager.getBranch(), index = branch.findIndex(item => item.id === entryId);
  const compacted = branch.map(item => item.type).lastIndexOf('compaction');
  if (index >= 0 && index < compacted) throw new Error('Compacted queries are read-only. Only queries submitted after compaction can be edited or undone.');
  const entry = branch[index];
  if (entry?.type !== "message" || entry.message.role !== "user" || !transcriptMessages(session, hiddenTurnTimes).some(message => message.id === entryId && message.role === "user")) {
    throw new Error("This query is no longer in the active conversation.");
  }
  return restoreQuery(entry.message);
}

export function prepareQueryEdit(session: AgentSession, entryId: string, text: string, hiddenTurnTimes: readonly number[] = []): { text: string; images: NonNullable<RestoredQuery["attachment"]>["images"] } {
  if (typeof text !== "string" || text.length > 12000) throw new Error("Queries must be at most 12,000 characters.");
  const draft = queryDraft(session, entryId, hiddenTurnTimes), attachment = draft.attachment;
  if (!text.trim() && !attachment) throw new Error("Enter a query.");
  return { text: [text, attachment?.text].filter(Boolean).join("\n\n") || `Please analyze attached file(s): ${attachment?.names.join(", ")}`, images: attachment?.images ?? [] };
}

export async function undoQuery(session: AgentSession, entryId: string, hiddenTurnTimes: readonly number[] = []): Promise<RestoredQuery> {
  const draft = queryDraft(session, entryId, hiddenTurnTimes), manager = session.sessionManager;
  if (manager.getLeafId() === entryId) manager.appendCustomEntry("pikins.undo");
  const result = await session.navigateTree(entryId, { summarize: false });
  if (result.cancelled) throw new Error("Undo cancelled.");
  manager.appendCustomEntry("pikins.undo");
  const context = manager.buildSessionContext(), model = session.model;
  if (model && (context.model?.provider !== model.provider || context.model.modelId !== model.id)) manager.appendModelChange(model.provider, model.id);
  if (context.thinkingLevel !== session.thinkingLevel) manager.appendThinkingLevelChange(session.thinkingLevel);
  return draft;
}
