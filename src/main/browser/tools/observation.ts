import { Type } from "typebox";
import { defineTool } from "@earendil-works/pi-coding-agent";
import type { BrowserController } from "../browser.js";
import type { Media } from '../../media/media.js';
import { formatSnapshot } from "../snapshot.js";

export function createObservationTools(browser: BrowserController,media?:Media): ReturnType<typeof defineTool>[] {
  const tabParam = Type.Optional(
    Type.Number({ description: "Tab id from get_state/list_tabs. Defaults to the active tab." }),
  );

  const text = (value: string) => ({ content: [{ type: "text" as const, text: value }], details: {} });

  return [
    defineTool({
      name: "get_state",
      label: "Get browser state",
      description:
        "Current browser state: active tab id, URL, title, loading status and whether back/forward history exists.",
      parameters: Type.Object({}),
      execute: async () => {
        if (browser.agentPaused) {
          return text("Agent access is paused. Tab details are hidden until the user resumes it.");
        }
        if (browser.isPrivate()) {
          return text(
            "The active tab is private. Its URL and title are hidden from the agent. Ask the user to unmark it with the shield button.",
          );
        }
        const active = browser.getTabs().find((tab) => tab.id === browser.getActiveId());
        if (!active) return text("No tabs are open.");
        const wc = browser.getWebContents(active.id);
        const back = wc?.navigationHistory.canGoBack() ? "yes" : "no";
        const forward = wc?.navigationHistory.canGoForward() ? "yes" : "no";
        return text(
          [
            `Active tab [${active.id}] ${JSON.stringify(active.title)}`,
            `URL: ${active.url}`,
            `Loading: ${active.loading ? "yes" : "no"}`,
            `History: back ${back}, forward ${forward}`,
          ].join("\n"),
        );
      },
    }),

    defineTool({
      name: "read_page",
      label: "Read page",
      description:
        "Snapshot a page: URL, title, visible text and numbered refs (e.g. [e3] button \"Sign in\") for interactive elements. Refs are only valid for the most recent read_page of that page.",
      parameters: Type.Object({
        tab: tabParam,
        mode: Type.Optional(
          Type.Union([Type.Literal("full"), Type.Literal("text")], {
            description: "full (default) = elements + visible text; text = visible text only.",
          }),
        ),
      }),
      execute: async (_toolCallId, params) => {
        const data = await browser.snapshotData(params.tab);
        if (!data) {
          return text(
            params.tab === undefined ? "Could not read the active page." : `Could not read tab ${params.tab}.`,
          );
        }
        if (!data.text && data.elements.length === 0) {
          return text(`The page looks empty (${data.url}).`);
        }
        return text(formatSnapshot(data, params.mode ?? "full"));
      },
    }),

    defineTool({
      name:'list_page_images',label:'Find page images',description:'List visible, loaded image URLs and alt text on the current permitted page. Use the returned public image URLs with share_images when asked to show pictures. Does not download images or inherit browser cookies.',parameters:Type.Object({tab:tabParam}),execute:async(_id,p)=>{
        const wc=browser.getWebContents(p.tab);if(!wc)return text('No page is available.');
        const images=await wc.executeJavaScript("(()=>Array.from(document.images).filter(img=>{const r=img.getBoundingClientRect();return img.naturalWidth>=16&&img.naturalHeight>=16&&r.width>0&&r.height>0&&r.bottom>0&&r.top<innerHeight&&r.right>0&&r.left<innerWidth}).slice(0,40).map(img=>({url:img.currentSrc||img.src,alt:img.alt.slice(0,160),width:img.naturalWidth,height:img.naturalHeight})).filter(img=>/^https?:\\/\\//i.test(img.url)&&img.url.length<=4000))()") as Array<{url:string;alt:string;width:number;height:number}>;
        return text(images.length?JSON.stringify(images):'No visible public image URLs were found. You can share an approved screenshot instead.');
      },
    }),

    defineTool({
      name: "screenshot",
      label: "Screenshot",
      description:
        "PNG screenshot of the active tab's viewport. Set share:true whenever the user or an approved routine requests a screenshot in chat; otherwise captures are only for your visual reasoning. Approval is still required. Only claim sharing when this tool confirms it.",
      parameters: Type.Object({ tab: tabParam,share:Type.Optional(Type.Boolean({description:'Show this actual capture as a persistent image in chat.'})) }),
      execute: async (_toolCallId, params) => {
        if (params.tab !== undefined && params.tab !== browser.getActiveId()) {
          return text("Screenshots only work on the active tab. Call switch_tab first.");
        }
        const shot = await browser.screenshot();
        if (!shot) return text("Could not capture the active page.");
        const requested=params.share===true&&!!media;
        return {
          content: [
            { type: "image" as const, data: shot.data, mimeType: "image/png" },
            { type: "text" as const, text: `Screenshot of the active tab (${shot.width}x${shot.height}).${requested?' Capture requested for sharing in chat.':''}` },
          ],
          details: requested?{shareCapture:true,capturedAt:Date.now()}:{},
        };
      },
    }),

    defineTool({
      name: "scroll",
      label: "Scroll page",
      description: "Scroll the page, or scroll a specific element (by ref) into view.",
      parameters: Type.Object({
        direction: Type.Union([Type.Literal("up"), Type.Literal("down")]),
        amount: Type.Optional(Type.Number({ description: "Pixels to scroll; defaults to ~90% of the viewport." })),
        ref: Type.Optional(Type.String({ description: "Element ref from read_page to scroll into view instead." })),
        tab: tabParam,
      }),
      execute: async (_toolCallId, params) => {
        const result = await browser.scrollPage(
          { direction: params.direction, amount: params.amount, ref: params.ref },
          params.tab,
        );
        return text(result);
      },
    }),

    defineTool({
      name: "wait_for",
      label: "Wait for page",
      description: "Wait until the page finishes loading, a CSS selector appears, or the page text contains a string.",
      parameters: Type.Object({
        kind: Type.Union([Type.Literal("idle"), Type.Literal("selector"), Type.Literal("text")], {
          description: "idle = loading finished; selector = CSS selector exists; text = page text contains value.",
        }),
        value: Type.Optional(Type.String({ description: "Selector or text (not needed for idle)." })),
        timeoutMs: Type.Optional(Type.Number({ description: "Maximum wait in ms (default 10000, max 30000)." })),
        tab: tabParam,
      }),
      execute: async (_toolCallId, params) => {
        const result = await browser.waitFor(
          { kind: params.kind, value: params.value, timeoutMs: params.timeoutMs },
          params.tab,
        );
        return text(result);
      },
    }),
  ];
}
