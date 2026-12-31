import type { ResourceSettings } from "../app/resources.js";
import type { ResearchSettings } from '../app/research.js';
import type { SpeechSettings } from '../speech/speech.js';
import type { Appearance } from "../app/appearance.js";
import type { AvatarAccessories } from '../avatars/avatar-accessories.js';
import type { DocfooData, DocfooView } from '../docfoo/docfoo.js';
import type { SidebarOrganization } from '../agents/bot-collections.js';
import type { MarimoView } from '../integrations/marimo/marimo.js';
export interface SessionUsage {
  input: number; output: number; cost: number; contextPercent: number | null;
  contextTokens?: number; contextEstimated?: boolean;
}
export interface Bot {
  id: string; name: string; color: string; role: "chief" | "bot"; avatarVariant?: number; accessories?: AvatarAccessories; handle?: string;
  instructions: string; memory: string[]; workspace: string | null;
  memoryLearning?: import('../chat/memory/memory.js').MemoryLearning;
  appendPrompt?: string;
  modelKey: string | null; thinking: string | null; defaultModelKey?: string | null; defaultThinking?: string | null; sessionFile: string | null;
  summary: string; updatedAt: number; browserUrl: string;
  hiddenTurnTimes?: number[];
  usage?: SessionUsage; lastRunCost?: number;
  transcript?: import('../chat/transcript.js').TranscriptArchive;
  archivedUsage?: import('../chat/transcript.js').ArchivedUsage;
  sessionModelKey?: string; sessionThinking?: string; sessionLevels?: string[];
  subagentSettings?: import('../agents/subagent-setup.js').SubagentSettings;
}
export interface Routine {
  id: string; botId: string; name: string; prompt: string; enabled: boolean;
  schedule: { kind: "interval"; minutes: number } | { kind: "daily"; time: string; timezone: string };
  nextRunAt: number; lastRunAt: number | null; lastResult: string; running: boolean;
}
export interface Approval {
  id: string; botId: string; tool: string; description: string; args: string;
  createdAt: number; expiresAt: number;
  status: "pending" | "approved" | "denied" | "expired" | "interrupted";
  workspace?: string | null;
  rootId?: string;
  taskId?: string;
  notebookId?: string;
  notebookRequestId?: string;
}
export interface BotIdentity { id: string; name: string; handle?: string; color: string; avatarVariant?: number; accessories?: AvatarAccessories; }
export interface Handoff {
  id: string; fromId: string; toId: string; question: string; answer: string;
  status: "pending" | "running" | "done" | "failed" | "cancelled" | "interrupted"; createdAt: number;
  rootId?: string; parentId?: string; threadId?: string; completedAt?: number;
  deliverySource?: import('../chat/delivery-context.js').DeliverySource;
  detached?: boolean;
  denied?: boolean;
  toTaskId?: string;
  reportStatus?: "pending" | "delivering" | "delivered" | "failed" | "interrupted";
  reportedToId?: string;
  reportError?: string;
  from?: BotIdentity; to?: BotIdentity;
  fromSessionId?: string; toSessionId?: string; fromEntryId?: string; toEntryId?: string;
  unreadFor?: string[];
  waitingFor?: "approval" | "answers" | "teammate" | "setup";
  docfooQueryId?: string;
  liveReply?: Message;
  partialAnswer?: string;
}
export interface ComposioGrant {
  id: string; botId: string; toolkit: string; accountId: string; accountLabel: string;
  tools: string[]; sessionId: string | null; updatedAt: number;
}
export interface ComposioAudit {
  id: string; botId: string; toolkit: string; accountLabel: string; tool: string;
  at: number; status: "approved" | "denied" | "success" | "failed" | "blocked";
  summary: string;
}
export interface ComposioData { userId: string; grants: ComposioGrant[]; audit: ComposioAudit[];  keyRevision?: string; }
export interface ComposioToolkit { slug: string; name: string; description: string; logo?: string; categories: string[]; noAuth: boolean; }
export interface ComposioAccount { id: string; toolkit: string; alias: string; displayName: string; status: string; }
export interface ComposioToolInfo { slug: string; name: string; description: string; access: "read" | "write"; tags: string[]; }
export interface ComposioStatus { configured: boolean; source?: 'saved' | 'environment'; error?: string; grantCount: number; accountsRevision?: number; }
export interface BotSelection { modelKey: string; thinking: string; }
export interface SkillInfo { id:string; name:string; description:string; color:string; installed:boolean; manualOnly:boolean; revision:number; createdAt:number; updatedAt:number; plugin?: 'marimo' | 'documents'; files?: string[]; }
export interface SkillDocument { markdown:string; name:string; description:string; body:string; manualOnly:boolean; }
export interface AppData { compaction?: import('../app/compaction.js').CompactionSettings; marimo?: { installed: boolean }; research?: ResearchSettings; speech?: SpeechSettings; sidebar?: SidebarOrganization; docfoo?: DocfooData; skills?:SkillInfo[]; version: 1; bots: Bot[]; routines: Routine[]; approvals: Approval[]; handoffs: Handoff[]; activeBotId: string; composio?: ComposioData; lastBotSelection?: BotSelection | null; futureBotAppendPrompt?: string; botHandles?: Record<string, string>; botIdentities?: Record<string, BotIdentity>; resources?: ResourceSettings; appearance: Appearance; }
export interface QnaOption { value: string; label: string; description?: string; }
export interface QnaQuestion {
  id: string; label: string; prompt: string; options: QnaOption[];
  multiple?: boolean; allowOther?: boolean; recommended?: string;
}
export interface QnaAnswer { questionId: string; values: string[]; custom?: string; }
export interface QnaBatch {
  id: string; botId: string; questions: QnaQuestion[]; createdAt: number;
  status: "pending" | "answered" | "cancelled"; answers?: QnaAnswer[];
  afterMessageTime?: number; turnTime?: number; rootId?: string; taskId?: string;
}
export interface ChatDraft { text: string; attachment: { id: string; names: string[]; images?:import('../media/media.js').ChatImage[]; files?:import('../media/chat-files.js').ChatFile[] } | null; }
export interface QueryEditDraft { text: string; attachmentNames: string[]; }
export type SessionAction = "undo" | "edit" | "compact";
export interface Message { subagentSetup?:import('../agents/subagent-setup.js').SubagentSetup; subagent?:import('../agents/subagent-progress.js').SubagentProgress; readOnly?: boolean; responseState?:import('../chat/responses.js').ResponseState; role: "user" | "assistant" | "tool" | "routine" | "qna" | "compaction" | "collaboration" | "images" | "files" | "subagent" | "subagent_setup" | "delivery"; files?:import('../media/chat-files.js').ChatFile[]; images?:import('../media/media.js').ChatImage[]; text: string; id?: string; time?: number; toolName?: string; failed?: boolean; qna?: QnaBatch; collaborationId?: string; docfooQueryId?: string; }
export interface ModelLimits { contextWindow: number; maxTokens: number; }
export interface ModelLimitOverride { contextWindow?: number; maxTokens?: number; }
export interface ModelOverrideInfo { key: string; name: string; provider: string; defaults: ModelLimits; effective: ModelLimits; override: ModelLimitOverride; }
export interface ModelRefreshResult { aborted: boolean; errors: Array<{ provider: string; message: string }>; }
export interface ModelInfo { key: string; name: string; provider: string; levels?: string[]; overridden?: boolean; }
export interface DialogOptions { title: string; message: string; confirmLabel?: string; cancelLabel?: string; danger?: boolean; alert?: boolean; }
export interface DialogRequest extends DialogOptions { id: string; }
export interface BotView { subagentSetups?:import('../agents/subagent-setup.js').SubagentSetup[]; subagents?:import('../agents/subagent-progress.js').SubagentProgress[]; history?: import('../chat/history.js').HistoryWindow; historyError?: string; piState?: "live" | "snoozed" | "waking"; browserTabs?: number; bot: Bot; messages: Message[]; draft?: Message | null; pendingReplies?: Message[]; qna?: QnaBatch[]; collaborations?: Handoff[]; unreadCollaboration?: boolean; historyReady?: boolean; hasHistory?: boolean; sessionAction?: SessionAction; trimming?: boolean; busy: boolean; activity: string; activitySince: number | null; modelKey: string | null; thinking: string | null; levels: string[]; usage: SessionUsage | null; }
export interface AppView { marimo?: MarimoView; docfoo?: DocfooView; data: AppData; views: BotView[]; models: ModelInfo[]; browser: BrowserView | null; composio?: ComposioStatus; error?: string; }
export type BotUpdate = Omit<BotView, "bot" | "messages" | "collaborations" | "pendingReplies"> & { botId: string; messages?: Message[]; collaborations?: Handoff[]; pendingReplies?: Message[] };
export interface AppUpdate { marimo?: MarimoView; docfoo?: DocfooView; data?: AppData; views: BotUpdate[]; models?: ModelInfo[]; browser: BrowserView | null; composio?: ComposioStatus; error?: string; }
export interface BrowserView { botId: string; url: string; title: string; loading: boolean; private: boolean; paused: boolean; visible: boolean; tabs?: TabInfo[]; activeTabId?: number; annotations?: import('../browser/browser-annotations.js').HtmlAnnotations | null; }
export interface WindowState { maximized: boolean; }
export interface LayoutRect { x: number; y: number; width: number; height: number; }
export interface TabInfo { id: number; url: string; title: string; loading: boolean; private: boolean; annotationCount?: number; }
export interface PageState { url: string; title: string; loading: boolean; canGoBack: boolean; canGoForward: boolean; private: boolean; }
export type AuthMethodType = "api_key" | "oauth";
export interface AuthMethodInfo { type: AuthMethodType; name: string; loginLabel?: string; isSubscription?: boolean; canLogin: boolean; }
export interface AuthProviderInfo { id: string; name: string; methods: AuthMethodInfo[]; configured: boolean; source?: string; label?: string; credentialType?: AuthMethodType; }
export type AuthPromptInfo = { id: string; loginId: string } & (
  { kind: "text" | "secret" | "manual_code"; message: string; placeholder?: string } |
  { kind: "select"; message: string; options: Array<{ id: string; label: string; description?: string }> }
);
export type AuthEventInfo = { loginId: string } & (
  { kind: "info"; message: string; links?: Array<{url: string; label?: string}> } |
  {kind: "auth_url"; url: string; instructions?: string} |
  {kind: "device_code"; userCode: string; verificationUri: string; intervalSeconds?: number; expiresInSeconds?: number} |
  {kind: "progress"; message: string} |
  {kind: "login_state"; state: "running" | "finished"}
);
