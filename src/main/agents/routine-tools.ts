import { defineTool, type ToolDefinition } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import type { Bot, Routine } from "../../shared/contracts/ipc.js";
import { resolveBot } from '../../shared/agents/bot-mentions.js';
import { assertOrdinaryBot } from '../../shared/docfoo/docfoo.js';
import type { Store } from "../storage/store.js";
import { nextOccurrence, type Scheduler } from "./scheduler.js";
import type { Approvals } from '../security/approvals.js';
import { redactSecrets } from '../security/redact.js';

const reply = (text: string) => ({ content: [{ type: "text" as const, text }], details: {} });
const scheduleSchema = Type.Union([
  Type.Object({ kind: Type.Literal('interval'), minutes: Type.Integer({ minimum: 1, maximum: 10080 }) }),
  Type.Object({ kind: Type.Literal('daily'), time: Type.String(), timezone: Type.String() }),
]);
const fingerprint = (r: Routine) => JSON.stringify([r.botId, r.name, r.prompt, r.enabled, r.schedule]);

export function routineTools(bot: Bot, store: Store, scheduler: Scheduler, approvals?: Approvals, context: () => { rootId?: string; taskId?: string } = () => approvals?.contextFor(bot.id) ?? {}): ToolDefinition[] {
  const chief = () => store.bot(bot.id).role === 'chief';
  const authorize = (ownerId: string) => {
    assertOrdinaryBot(ownerId); store.bot(ownerId);
    if (!chief() && ownerId !== bot.id) throw new Error('This routine belongs to another bot. Only Chief can manage team routines.');
  };
  const owner = (reference?: string) => {
    const target = reference ? resolveBot(store.data.bots, reference) : store.bot(bot.id);
    authorize(target.id); return target;
  };
  const routine = (id: string) => { const value = store.routine(id); authorize(value.botId); return value; };
  const approve = async (ownerId: string, tool: string, description: string, args: unknown, signal?: AbortSignal) => {
    if (!approvals) throw new Error('Routine approvals are unavailable.');
    return approvals.request(ownerId, tool, description, signal, undefined, undefined, JSON.stringify(args), context());
  };
  const safely = async (fn: () => Promise<string> | string) => { try { return reply(await fn()); } catch (error) { return reply(redactSecrets(error instanceof Error ? error.message : String(error))); } };
  return [
    defineTool({ name: 'list_routines', label: 'List routines', description: 'List routine IDs, owners, instructions, schedules, enabled/running status and last results. Chief sees every bot’s routines; other bots see only their own. Optionally filter by recipient @handle.', parameters: Type.Object({ recipient: Type.Optional(Type.String()) }), execute: async (_id, p) => safely(() => {
      const target = p.recipient ? owner(p.recipient) : undefined;
      return JSON.stringify(store.data.routines.filter(r => (chief() || r.botId === bot.id) && (!target || r.botId === target.id)).map(r => ({ ...r, owner: store.bot(r.botId).name, handle: store.bot(r.botId).handle })));
    }) }),
    defineTool({ name: 'pause_routine', label: 'Pause routine', description: 'Actually stop scheduled work when the user asks to stop, pause, cancel or ignore a routine. Use routineId from list_routines. Chief can pause any bot’s routine; all=true pauses ALL team routines for Chief, or only this bot’s for others. Use recipient to restrict all=true to one bot. No extra approval is needed to stop work. Does not resume or edit routines.', parameters: Type.Object({ routineId: Type.Optional(Type.String()), all: Type.Optional(Type.Boolean()), recipient: Type.Optional(Type.String()) }), execute: async (_id, p) => safely(async () => {
      if (p.all === true && p.routineId) return 'Choose one routineId or all=true, not both.';
      if (p.all !== true && !p.routineId) return 'Use list_routines to find the routineId, or all=true if the user asked to stop all routines.';
      const target = p.recipient ? owner(p.recipient) : undefined;
      if (p.routineId) routine(p.routineId);
      const values = store.data.routines.filter(r => (chief() || r.botId === bot.id) && (!target || r.botId === target.id) && (p.all === true || r.id === p.routineId));
      if (!values.length) return 'No matching routine is available to this bot.';
      const running = values.some(r => r.running);
      for (const value of values) await scheduler.update(value.id, { enabled: false });
      return `Paused ${values.map(r => r.name).join(', ')}. No more scheduled runs.${running ? ' Work already sent to an external app may have taken effect; pausing does not undo it.' : ''}`;
    }) }),
    defineTool({ name: 'propose_routine', label: 'Propose routine', description: 'Propose recurring work with user approval. Specify interval minutes or daily HH:MM and IANA timezone. Chief may set recipient to a bot @handle to create work executed by that bot; otherwise the routine belongs to you. Approval never lends Chief’s permissions to its owner.', parameters: Type.Object({ recipient: Type.Optional(Type.String()), name: Type.String({ minLength: 1, maxLength: 100 }), prompt: Type.String({ minLength: 1, maxLength: 12000 }), kind: Type.Union([Type.Literal('interval'), Type.Literal('daily')]), minutes: Type.Optional(Type.Number()), time: Type.Optional(Type.String()), timezone: Type.Optional(Type.String()) }), execute: async (_id, p, signal) => safely(async () => {
      const target = owner(p.recipient), schedule: Routine['schedule'] = p.kind === 'interval' ? { kind: 'interval', minutes: p.minutes ?? 0 } : { kind: 'daily', time: p.time ?? '', timezone: p.timezone ?? Intl.DateTimeFormat().resolvedOptions().timeZone };
      if (!p.name.trim() || !p.prompt.trim()) throw new Error('Name and task are required.');
      nextOccurrence(schedule);
      const ok = await approve(target.id, 'create_routine', `Create routine '${p.name}' for ${target.name}: ${p.prompt.slice(0, 250)}; ${JSON.stringify(schedule)}`, { name: p.name, prompt: p.prompt, schedule }, signal);
      if (!ok || signal?.aborted) return 'Routine not created: user declined, stopped the task or approval expired.';
      authorize(target.id);
      const result = await scheduler.add({ botId: target.id, name: p.name, prompt: p.prompt, schedule });
      return `Created routine ${result.name} (${result.id}) for @${target.handle}.`;
    }) }),
    defineTool({ name: 'update_routine', label: 'Update routine', description: 'Edit or resume an existing routine by ID. Chief can manage any owner; other bots only their own. Changing instructions, name, schedule or resuming requires user approval attributed to the owner. Pausing alone needs no extra approval. Editing a paused routine does not resume it unless enabled=true is explicitly approved.', parameters: Type.Object({ routineId: Type.String(), name: Type.Optional(Type.String({ minLength: 1, maxLength: 100 })), prompt: Type.Optional(Type.String({ minLength: 1, maxLength: 12000 })), schedule: Type.Optional(scheduleSchema), enabled: Type.Optional(Type.Boolean()) }), execute: async (_id, p, signal) => safely(async () => {
      const value = routine(p.routineId), before = fingerprint(value);
      const patch: Partial<Pick<Routine, 'name' | 'prompt' | 'schedule' | 'enabled'>> = {};
      if (p.name !== undefined) { if (!p.name.trim()) throw new Error('Name required.'); patch.name = p.name; }
      if (p.prompt !== undefined) { if (!p.prompt.trim()) throw new Error('Instructions required.'); patch.prompt = p.prompt; }
      if (p.schedule !== undefined) { nextOccurrence(p.schedule); patch.schedule = p.schedule; }
      if (p.enabled !== undefined) patch.enabled = p.enabled;
      if (!Object.keys(patch).length) throw new Error('Specify the changes to make.');
      const onlyPause = Object.keys(patch).length === 1 && patch.enabled === false;
      if (!onlyPause) {
        const ok = await approve(value.botId, 'edit_routine', `Update routine '${value.name}' for ${store.bot(value.botId).name}: ${JSON.stringify(patch).slice(0, 700)}`, patch, signal);
        if (!ok || signal?.aborted) return 'Routine unchanged: user declined, stopped the task or approval expired.';
        if (fingerprint(routine(value.id)) !== before) throw new Error('The routine changed while approval was pending. Review it again before proposing another change.');
      }
      await scheduler.update(value.id, patch); return `Updated routine ${value.name} (${value.id}); ${value.enabled ? 'enabled' : 'paused'}.`;
    }) }),
    defineTool({ name: 'remove_routine', label: 'Delete routine', description: 'Delete an existing routine by ID and cancel its scheduled work. Chief can delete any owner’s routine; other bots only their own. No extra approval is needed to stop future work. Deletion is permanent and does not undo external actions.', parameters: Type.Object({ routineId: Type.String() }), execute: async (_id, p) => safely(async () => {
      const value = routine(p.routineId); await scheduler.remove(value.id); return `Deleted routine ${value.name}. Completed external actions are not undone.`;
    }) }),
  ];
}
