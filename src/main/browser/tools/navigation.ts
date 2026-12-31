import { Type } from "typebox";
import { defineTool } from "@earendil-works/pi-coding-agent";
import type { BrowserController } from "../browser.js";
import { browserAddress } from "../browser-files.js";

export function createNavigationTools(browser: BrowserController, onLaunch: () => void = () => {}): ReturnType<typeof defineTool>[] {
  const text = (value: string) => ({ content: [{ type: "text" as const, text: value }], details: {} });

  return [
    defineTool({
      name: "navigate",
      label: "Navigate",
      description: "Open an http(s) URL or a local browser-compatible file (HTML, PDF, images, etc.) in the active tab, or a new tab with new_tab=true. Local paths resolve in the selected workspace; external file/resource folders require read consent. Waits for loading; use screenshot for visual inspection, especially PDFs/images without readable page text.",
      parameters: Type.Object({
        url: Type.String({ description: "HTTP(S) URL, bare domain, file:// URL, or absolute/workspace-relative file path. Use a file URL for PDF fragments such as #page=2." }),
        new_tab: Type.Optional(Type.Boolean({ description: "Open in a new tab instead of the active one." })),
      }),
      execute: async (_toolCallId, params, signal) => {
        try {
          signal?.throwIfAborted();
          const address = browserAddress(params.url, browser.localFiles?.workspace);
          const previousTab = browser.getActiveId();
          let url: string;
          if (address.kind === 'file') {
            if (!browser.localFiles) return text('Choose a coding workspace before opening local files.');
            const page = browser.getWebContents(), previousUrl = page?.getURL();
            url = await browser.localFiles.authorize(address, signal);
            await browser.refreshPrivacy();
            signal?.throwIfAborted();
            if (browser.isBlocked() || browser.getActiveId() !== previousTab || page?.getURL() !== previousUrl) {
              return text('Page changed or became private/paused while authorizing the local file. Navigate again only after the user resumes access.');
            }
            if (!browser.localFiles.canRead(url)) return text('Local browser file access was revoked or changed.');
          } else url = address.url;
          const navigation = browser.navigateAndWait(url, params.new_tab ?? false);
          if (params.new_tab ? browser.getActiveId() !== previousTab : !!browser.getWebContents()) onLaunch();
          return text(await navigation);
        } catch (error) {
          return { ...text(error instanceof Error ? error.message : String(error)), details: { failed: true } };
        }
      },
    }),

    defineTool({
      name: "back",
      label: "Back",
      description: "Go back in the active tab's history and wait for the page.",
      parameters: Type.Object({}),
      execute: async () => text(await browser.backAndWait()),
    }),

    defineTool({
      name: "forward",
      label: "Forward",
      description: "Go forward in the active tab's history and wait for the page.",
      parameters: Type.Object({}),
      execute: async () => text(await browser.forwardAndWait()),
    }),

    defineTool({
      name: "reload",
      label: "Reload",
      description: "Reload a browser tab without changing the active tab. Defaults to the active tab; use tab for a local HTML preview mentioned in user comments.",
      parameters: Type.Object({ tab: Type.Optional(Type.Number({ description: "Tab ID from get_state or the user's HTML comments." })) }),
      execute: async (_id, params) => text(await browser.reloadAndWait(params.tab)),
    }),
  ];
}
