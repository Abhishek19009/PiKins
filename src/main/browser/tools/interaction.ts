import { Type } from "typebox";
import { defineTool } from "@earendil-works/pi-coding-agent";
import type { BrowserController } from "../browser.js";

export function createInteractionTools(browser: BrowserController): ReturnType<typeof defineTool>[] {
  const text = (value: string) => ({ content: [{ type: "text" as const, text: value }], details: {} });
  const tabParam = Type.Optional(
    Type.Number({ description: "Tab id from get_state/list_tabs. Defaults to the active tab." }),
  );

  return [
    defineTool({
      name: "click",
      label: "Click",
      description:
        "Click an element by ref from read_page using a real mouse click at its coordinates. Falls back to a DOM click when an overlay covers the element.",
      parameters: Type.Object({
        ref: Type.String({ description: "Element ref from the most recent read_page, e.g. e14." }),
        tab: tabParam,
      }),
      execute: async (_toolCallId, params) => text(await browser.clickRef(params.ref, params.tab)),
    }),

    defineTool({
      name: "type",
      label: "Type",
      description:
        "Type text into an input, textarea or contenteditable element by ref. Clears the field first unless clear=false; submit=true presses Enter afterwards.",
      parameters: Type.Object({
        ref: Type.String({ description: "Element ref from the most recent read_page." }),
        text: Type.String({ description: "Text to type." }),
        clear: Type.Optional(Type.Boolean({ description: "Clear the field first (default true)." })),
        submit: Type.Optional(Type.Boolean({ description: "Press Enter after typing (default false)." })),
        tab: tabParam,
      }),
      execute: async (_toolCallId, params) =>
        text(
          await browser.typeRef(
            params.ref,
            params.text,
            { clear: params.clear ?? true, submit: params.submit ?? false },
            params.tab,
          ),
        ),
    }),

    defineTool({
      name: "key_press",
      label: "Press key",
      description: "Press a key, optionally with modifiers (e.g. key \"Enter\", modifiers [\"Ctrl\"]).",
      parameters: Type.Object({
        key: Type.String({ description: "Key name: Enter, Tab, Escape, ArrowDown, Backspace, PageDown, or a single character." }),
        modifiers: Type.Optional(
          Type.Array(Type.String(), { description: "Modifiers: Alt, Ctrl, Meta, Shift." }),
        ),
        tab: tabParam,
      }),
      execute: async (_toolCallId, params) => text(await browser.keyPress(params.key, params.modifiers ?? [], params.tab)),
    }),

    defineTool({
      name: "hover",
      label: "Hover",
      description: "Move the real mouse over an element (menus, tooltips, hover-revealed buttons).",
      parameters: Type.Object({
        ref: Type.String({ description: "Element ref from the most recent read_page." }),
        tab: tabParam,
      }),
      execute: async (_toolCallId, params) => text(await browser.hoverRef(params.ref, params.tab)),
    }),
  ];
}
