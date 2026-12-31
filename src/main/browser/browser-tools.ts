import type { ToolDefinition } from "@earendil-works/pi-coding-agent";
import type { Media } from '../media/media.js';
import type { BrowserController } from "./browser.js";
import { createObservationTools } from "./tools/observation.js";
import { createNavigationTools } from "./tools/navigation.js";
import { createInteractionTools } from "./tools/interaction.js";
import type { Approvals } from "../security/approvals.js";
import { redactSecrets } from "../security/redact.js";

const pageTools = new Set(["read_page","list_page_images","screenshot","scroll","wait_for","click","type","key_press","hover","navigate","back","forward","reload"]);
export function browserTools(botId: string, browser: BrowserController, approval: Approvals, onLaunch?: () => void, media?:Media): ToolDefinition[] {
  const tools = [...createObservationTools(browser,media), ...createNavigationTools(browser, onLaunch), ...createInteractionTools(browser)];
  return tools.map(tool => {
    const execute = tool.execute.bind(tool);
    return {...tool, execute: async (id, params, signal, update, context) => {
      browser.touch();
      const p = (params ?? {}) as Record<string, unknown>;
      const tab = typeof p.tab === "number" ? p.tab : undefined;
      await browser.refreshPrivacy(tab);
      if (pageTools.has(tool.name) && (browser.agentPaused || browser.isPrivate(tab))) return {content:[{type:"text" as const,text:"Agent access to this page is paused or private. Ask the user to take over and sign in, then resume access."}],details:{}};
      const inputTool = ["click", "type", "key_press", "hover"].includes(tool.name);
      const picking = () => browser.isAnnotationPicking?.(tab) ?? browser.getAnnotations?.(tab)?.enabled;
      if (inputTool && picking()) return {content:[{type:"text" as const,text:"The user is selecting HTML components for comments. Browser input is unavailable until they finish annotation selection."}],details:{}};
      const gated = ["click", "type", "key_press", "screenshot"].includes(tool.name);
      let approvedPage:{id:number;url:string}|undefined;
      if (gated) {
        let detail = tool.name;
        const refDescription=typeof p.ref==="string"?await browser.describeRef(p.ref,tab):null;
        if (typeof p.ref === "string") detail += ` ${refDescription ?? p.ref}`;
        if (tool.name === "type") detail += `: ${redactSecrets(String(p.text ?? "").slice(0,120))}${p.submit ? " then submit" : ""}`;
        const active = browser.getTabs().find(t=>t.id === (tab ?? browser.getActiveId()));
        approvedPage=active?{id:active.id,url:active.url}:undefined;
        const allowed = await approval.request(botId, tool.name, redactSecrets(`${detail} on ${active?.url ?? "current page"}`), signal);
        if (!allowed) return {content:[{type:"text" as const,text:"User denied or approval expired. Do not retry without a new request."}],details:{}};
        if (inputTool && picking()) return {content:[{type:"text" as const,text:"The user started selecting HTML components while awaiting approval. Browser input was withheld."}],details:{}};
        const current = browser.getTabs().find(t=>t.id === (tab ?? browser.getActiveId()));
        if (browser.isBlocked(tab) || current?.id !== active?.id || current?.url !== active?.url || (refDescription&&typeof p.ref==="string"&&(await browser.describeRef(p.ref,tab))!==refDescription)) return {content:[{type:"text" as const,text:"Page changed or became private while awaiting approval. Read it again."}],details:{}};
      }
      const result=await execute(id, params, signal, update, context);
      if(pageTools.has(tool.name)){
        await browser.refreshPrivacy(tab);
        if(browser.agentPaused||browser.isPrivate(tab))return {content:[{type:"text" as const,text:"Page became private or bot access was paused. Result withheld."}],details:{}};
      }
      if(tool.name==='screenshot'){
        const current=browser.getTabs().find(t=>t.id===(tab??browser.getActiveId()));
        if(signal?.aborted||browser.isBlocked(tab)||current?.id!==approvedPage?.id||current?.url!==approvedPage?.url)return {content:[{type:'text' as const,text:'Capture cancelled or page changed. Screenshot withheld.'}],details:{}};
        const details=result.details as {shareCapture?:boolean;capturedAt?:number}|undefined,part=result.content.find(c=>c.type==='image');
        if(details?.shareCapture&&part?.type==='image'&&media){const source=current?.url&&/^https?:/.test(current.url)?new URL(current.url).origin:undefined;const image=await media.put(Buffer.from(part.data,'base64'),'Browser screenshot.png',{source,capturedAt:details.capturedAt},false,signal);media.trackDraft([image]);if(signal?.aborted||browser.isBlocked(tab)){media.releaseDraft([image]);return {content:[{type:'text' as const,text:'Capture cancelled or page became private. Screenshot withheld.'}],details:{}};}media.retain(image);return {...result,content:[...result.content,{type:'text' as const,text:'Shared the captured image in chat.'}],details:{chatImages:[image]}};}
      }
      return result;
    }};
  });
}
