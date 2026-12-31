import type { ToolDefinition } from "@earendil-works/pi-coding-agent";
import type { Bot } from "../../shared/contracts/ipc.js";
import type { Approvals } from "../security/approvals.js";
export interface PluginTool { definition: ToolDefinition; access: "read" | "write"; description: string; }
export interface PluginProvider {
  id: string;
  toolsForBot(bot: Bot): PluginTool[];
  dispose(): void;
}
export function scopedPluginTools(bot: Bot, provider: PluginProvider, approvals: Approvals): ToolDefinition[] {
  return provider.toolsForBot(bot).map(({definition,access,description})=>{
    const execute=definition.execute.bind(definition);
    return {...definition,execute:async(id,params,signal,update,context)=>{
      if(access==="write"){
        const ok=await approvals.request(bot.id,`${provider.id}:${definition.name}`,description,signal);
        if(!ok)return {content:[{type:"text" as const,text:"Plugin action was declined or expired."}],details:{}};
      }
      return execute(id,params,signal,update,context);
    }};
  });
}
