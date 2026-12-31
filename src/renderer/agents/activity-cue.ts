import type { BotView } from '../../shared/contracts/ipc.js';
import type { BotUiState } from '../../shared/agents/bot-ui-state.js';
import { avatarKey, type AvatarIdentity } from '../../shared/avatars/avatar.js';
import { mascot } from '../avatars/mascot.js';

export type ActivityPhase = BotUiState | 'writing';

export function activityPhase(view: Pick<BotView, 'activity'> | undefined, state: BotUiState): ActivityPhase {
  return state === 'working' && /^(?:I am writing a reply|(?:DocFoo · )?Writing the answer)(?:…|\.{3})?$/.test(view?.activity ?? '') ? 'writing' : state;
}

export function activityActionLabel(view: Pick<BotView, 'subagentSetups'> | undefined, phase: ActivityPhase): string {
  if (phase === 'approval') return 'Approval needed';
  if (phase === 'qna') return view?.subagentSetups?.some(request => request.status === 'pending') ? 'Subagent setup needed' : 'Answers needed';
  return '';
}

type ActivityView = Pick<BotView, 'activity' | 'busy' | 'activitySince' | 'subagentSetups'>;
const STATUS_COPY: Readonly<Record<string, string>> = Object.freeze({
  'I am waiting for a response…': 'Responding',
  'I am thinking…': 'Thinking',
  'I am writing a reply…': 'Writing a reply',
  'Writing the answer…': 'Writing a reply',
  'DocFoo · Writing the answer…': 'Writing a reply',
  'I am preparing an action…': 'Preparing an action',
  'I am connecting…': 'Connecting',
  'I am restoring this query…': 'Restoring the query…',
  'I am updating this query…': 'Updating the query…',
  'I am starting a fresh conversation…': 'Starting a fresh conversation…',
  'I am waiting for your approval…': 'Your approval is needed…',
  'A teammate is waiting for your approval…': 'A teammate needs your approval…',
  'I am waiting for your answers…': 'Your answers are needed…',
  'A teammate is waiting for your answers…': 'A teammate needs your answers…',
  'I am waiting for subagent setup…': 'Subagent setup is needed…',
  'A teammate is waiting for subagent setup…': 'A teammate needs subagent setup…',
  'An action failed; I am waiting for a response…': 'An action failed. Waiting for the model…',
});
function conversationalActivity(view: Pick<ActivityView, 'activity' | 'busy' | 'activitySince'> | undefined): string {
  const raw = view?.activity || 'I am waiting for a response…', key = raw.replace(/\.{3}$/, '…');
  return (Object.hasOwn(STATUS_COPY, key) ? STATUS_COPY[key]! : raw).replace(/(?:…|\.{3})$/, '');
}

export function activityLabel(view: ActivityView | undefined, phase: ActivityPhase, _now = Date.now()): string {
  if (phase === 'idle') return '';
  return activityActionLabel(view, phase) || (phase === 'writing' ? 'Writing a reply' : conversationalActivity(view));
}

export function activityDetail(view: Pick<ActivityView, 'activity' | 'busy' | 'activitySince'> | undefined, now = Date.now()): string {
  const label = conversationalActivity(view);
  if (!view?.busy || !view.activitySince) return label;
  const seconds = Math.floor(Math.max(0, now - view.activitySince) / 1000);
  if (seconds < 5) return label;
  const elapsed = seconds < 60 ? `${seconds}s` : `${Math.floor(seconds / 60)}m ${String(seconds % 60).padStart(2, '0')}s`;
  return `${label.replace(/…$/, '')} · ${elapsed}`;
}

function span(className: string): HTMLSpanElement {
  const node = document.createElement('span'); node.className = className; return node;
}
function typingDots(): HTMLSpanElement {
  const dots = span('state-dots'); dots.setAttribute('aria-hidden', 'true');
  for (let i = 0; i < 3; i++) dots.append(document.createElement('i'));
  return dots;
}
export function createActivityPill(): HTMLSpanElement {
  const pill = span('working-pill'), label = span('working-label'), dots = typingDots();
  dots.classList.add('status-dots'); pill.setAttribute('role', 'status');
  pill.append(label, dots); return pill;
}
function actionIcon(state: 'approval' | 'qna'): string {
  return `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${state === 'approval' ? '<path d="m12 3 8 3v6c0 5-8 9-8 9s-8-4-8-9V6Z"/><path d="m8.5 12 2.2 2.2 4.8-4.8"/>' : '<rect x="3" y="3" width="18" height="18" rx="5"/><path d="M9 9a3 3 0 1 1 5 2.2c-1.3.8-2 1.4-2 2.8"/><path d="M12 17h.01"/>'}</svg>`;
}

export function updateStateIndicator(node: HTMLElement, value: BotUiState, setup = false, writing = false): void {
  const phase = value === 'working' && writing ? 'writing' : value;
  node.setAttribute('role', 'img');
  node.setAttribute('aria-label', value === 'approval' ? 'Approval needed' : value === 'qna' ? (setup ? 'Subagent setup needed' : 'Answers needed') : phase === 'writing' ? 'Writing a reply' : value === 'working' ? 'Working' : 'Idle');
  if (node.dataset.phase === phase) return;
  node.dataset.state = value; node.dataset.phase = phase; node.replaceChildren();
  node.classList.toggle('needs-action', value === 'approval' || value === 'qna');
  node.classList.toggle('running-indicator', value === 'working'); node.classList.add('state-indicator');
  if (phase === 'writing') node.append(typingDots());
  else if (value === 'approval' || value === 'qna') node.innerHTML = actionIcon(value);
}

export function updateActivityCue(node: HTMLElement, bot: AvatarIdentity, phase: ActivityPhase, detail: string): void {
  if (!node.querySelector('.activity-action')) {
    const badge = span('activity-action'); badge.setAttribute('aria-hidden', 'true');
    node.append(badge);
  }
  const avatar = node.querySelector<HTMLElement>('.avatar');
  if (!avatar || avatar.dataset.avatarKey !== avatarKey(bot)) {
    const next = mascot(bot); next.title = ''; next.setAttribute('aria-hidden', 'true');
    if (avatar) avatar.replaceWith(next); else node.prepend(next);
  }
  if (node.dataset.phase !== phase) {
    node.dataset.phase = phase; node.dataset.state = phase === 'writing' ? 'working' : phase;
    node.querySelector<HTMLElement>('.activity-action')!.innerHTML = phase === 'approval' || phase === 'qna' ? actionIcon(phase) : '';
  }
  node.classList.add('activity-cue'); node.style.setProperty('--activity-color', bot.color);
  node.title = detail; node.setAttribute('role', 'img'); node.setAttribute('aria-label', `${bot.name} · ${detail}`);
}
