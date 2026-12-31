import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { approvedMcpDestination } from "./composio-policy.js";
import { redactSecrets } from "../../security/redact.js";

export interface McpTool { name: string; description?: string; inputSchema: Record<string, unknown>; }
export type McpFetch = typeof fetch;
export class ComposioMcpBridge {
  private client: Client;
  private closed = false;
  usedAt = Date.now();
  private constructor(client: Client) {this.client=client;}
  static async connect(url: string, headers: Record<string, string>, fetchImpl: McpFetch = fetch): Promise<ComposioMcpBridge> {
    const endpoint=approvedMcpDestination(url);
    if (!headers["x-api-key"] && !headers["x-user-api-key"]) throw new Error("Composio did not provide an MCP credential.");
    const secureFetch: McpFetch = (input, init) => {
      const target=new URL(input instanceof Request ? input.url : String(input));
      if (target.origin !== endpoint.origin) throw new Error("MCP request crossed the authenticated origin.");
      return fetchImpl(input, {...init, redirect:"error"});
    };
    const transport=new StreamableHTTPClientTransport(endpoint,{requestInit:{headers},fetch:secureFetch});
    const client=new Client({name:"pikins",version:"0.1.0"},{capabilities:{}});
    try {await client.connect(transport,{timeout:15_000});return new ComposioMcpBridge(client);}
    catch(error){await transport.close().catch(()=>{});throw error;}
  }
  async tools():Promise<McpTool[]> {
    this.assertOpen();this.usedAt=Date.now();const tools:McpTool[]=[];let cursor:string|undefined;
    for(let page=0;page<10;page++){
      const response=await this.client.listTools(cursor?{cursor}:{},{timeout:15_000});
      for(const tool of response.tools)tools.push({name:tool.name,description:tool.description,inputSchema:tool.inputSchema as Record<string,unknown>});
      if(!response.nextCursor)break;cursor=response.nextCursor;
    }
    return tools;
  }
  async call(name:string,args:Record<string,unknown>,signal?:AbortSignal):Promise<string>{
    this.assertOpen();this.usedAt=Date.now();
    const result=await this.client.callTool({name,arguments:args},undefined,{timeout:60_000,signal});
    if(result.isError)throw new Error("Composio reported a tool error; check the connected account and task details.");
    const parts=Array.isArray(result.content)?result.content:[];
    const readable=parts.map(part=>part.type==="text"?part.text:`[${part.type} result omitted]`).join("\n");
    const body=readable||(result.structuredContent?JSON.stringify(result.structuredContent):"");
    return redactSecrets(body).slice(0,12000)||"Composio returned no text.";
  }
  async close():Promise<void>{if(this.closed)return;this.closed=true;await this.client.close().catch(()=>{});}
  private assertOpen():void{if(this.closed)throw new Error("MCP connection is closed.");}
}
