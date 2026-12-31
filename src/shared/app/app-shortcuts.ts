export type AppShortcut = 'new-bot' | 'new-collection';
export interface AppKeyInput {
  type: string; code: string; control: boolean; alt: boolean; shift: boolean; meta: boolean; isComposing?: boolean;
}
export function appShortcut(input: AppKeyInput): AppShortcut | null {
  if (input.type !== 'keyDown' || input.isComposing || input.code !== 'KeyN' || !input.control || input.alt || input.meta) return null;
  return input.shift ? 'new-collection' : 'new-bot';
}
export const CREATION_SHORTCUTS = [
  { action: 'new-bot', keys: 'Ctrl + N', label: 'Create a bot', detail: 'Opens the bot form with the name field focused.' },
  { action: 'new-collection', keys: 'Ctrl + Shift + N', label: 'Create a bot collection', detail: 'Creates a sidebar collection and focuses its name editor.' },
] as const;
