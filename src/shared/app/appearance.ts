export const APPEARANCE_THEMES = Object.freeze({ dark: 'Dark', light: 'Light', 'excalidraw-light': 'Excalidraw light', 'excalidraw-dark': 'Excalidraw dark' });
export type AppearanceTheme = keyof typeof APPEARANCE_THEMES;
export const CHAT_WIDTHS = Object.freeze({ adaptive: 'Adaptive', full: 'Full width' });
export type ChatWidth = keyof typeof CHAT_WIDTHS;
export interface Appearance { theme: AppearanceTheme; chatFontSize: number; animations: boolean; chatWidth: ChatWidth; }

export const CHAT_FONT_MIN = 14;
export const CHAT_FONT_MAX = 40;
export const APPEARANCE_CANVAS: Readonly<Record<AppearanceTheme, string>> = Object.freeze({ dark: "#000000", light: "#dadfdb", 'excalidraw-light': "#dadfdb", 'excalidraw-dark': "#000000" });
export const DEFAULT_APPEARANCE: Readonly<Appearance> = Object.freeze({ theme: "dark", chatFontSize: 16, animations: true, chatWidth: 'adaptive' });

const isRecord = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value);
export const validTheme = (value: unknown): value is AppearanceTheme => typeof value === 'string' && Object.hasOwn(APPEARANCE_THEMES, value);
export const validChatWidth = (value: unknown): value is ChatWidth => typeof value === 'string' && Object.hasOwn(CHAT_WIDTHS, value);
const validChatFontSize = (value: unknown): value is number =>
  typeof value === "number" && Number.isInteger(value) && value >= CHAT_FONT_MIN && value <= CHAT_FONT_MAX;

export function normalizeAppearance(input: unknown): Appearance {
  const value = isRecord(input) ? input : {};
  return {
    theme: validTheme(value.theme) ? value.theme : DEFAULT_APPEARANCE.theme,
    chatFontSize: validChatFontSize(value.chatFontSize) ? value.chatFontSize : DEFAULT_APPEARANCE.chatFontSize,
    animations: typeof value.animations === "boolean" ? value.animations : DEFAULT_APPEARANCE.animations,
    chatWidth: validChatWidth(value.chatWidth) ? value.chatWidth : DEFAULT_APPEARANCE.chatWidth,
  };
}

export function parseAppearance(input: unknown): Appearance | null {
  if (!isRecord(input)) return null;
  const keys = Object.keys(input).sort();
  if (keys.length !== 4 || keys[0] !== 'animations' || keys[1] !== 'chatFontSize' || keys[2] !== 'chatWidth' || keys[3] !== 'theme') return null;
  if (!validTheme(input.theme) || !validChatFontSize(input.chatFontSize) || typeof input.animations !== "boolean" || !validChatWidth(input.chatWidth)) return null;
  return { theme: input.theme, chatFontSize: input.chatFontSize, animations: input.animations, chatWidth: input.chatWidth };
}
