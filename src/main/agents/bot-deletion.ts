import type { Store } from '../storage/store.js';
import type { ComposioGrant } from '../../shared/contracts/ipc.js';
import { assertOrdinaryBot } from '../../shared/docfoo/docfoo.js';

interface DeletionServices {
  busy(id: string): boolean;
  prepare(id: string): Promise<void>;
  clearStorage(id: string): Promise<void>;
  forget(id: string, grants: ComposioGrant[]): void;
}
export async function deleteBot(store: Store, id: string, services: DeletionServices): Promise<void> {
  assertOrdinaryBot(id);
  const bot = store.availableBot(id);
  if (bot.role === 'chief') throw new Error('Assign another Chief before deleting this bot.');
  if (services.busy(id)) throw new Error('Stop this bot and wait for it to finish before deleting it.');
  const unlock = store.beginBotDeletion(id);
  try {
    await services.prepare(id);
    await services.clearStorage(id);
    const grants = store.data.composio?.grants.filter(grant => grant.botId === id) ?? [];
    await store.transaction(() => {
      store.data.bots = store.data.bots.filter(bot => bot.id !== id);
      store.data.routines = store.data.routines.filter(routine => routine.botId !== id);
      if (store.data.composio) store.data.composio.grants = store.data.composio.grants.filter(grant => grant.botId !== id);
      if (store.data.activeBotId === id) store.data.activeBotId = store.data.bots[0]!.id;
    });
    services.forget(id, grants);
  } finally { unlock(); }
}
