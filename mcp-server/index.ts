import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { CallToolRequestSchema, ListToolsRequestSchema } from "@modelcontextprotocol/sdk/types.js";
import { mcpTools } from "../src/ai/mcp-tools.ts";
import { readLimitedBody } from "../src/ai/provider.ts";
import { loopbackRequest } from "../src/ai/loopback-http.ts";

const token = process.env.NOVEL_STUDIO_MCP_TOKEN;
const port = process.env.NOVEL_STUDIO_PORT ?? "3000";
if (!token || !/^[\w-]{43}$/.test(token) || !/^\d{1,5}$/.test(port) || Number(port) < 1 || Number(port) > 65535) {
  process.stderr.write("Set NOVEL_STUDIO_MCP_TOKEN and a valid NOVEL_STUDIO_PORT before starting the bridge.\n");
  process.exit(1);
}

const server = new Server({ name: "novel-studio", version: "0.1.0" }, { capabilities: { tools: {} } });
server.setRequestHandler(ListToolsRequestSchema, () => ({ tools: mcpTools }));
server.setRequestHandler(CallToolRequestSchema, async ({ params }, extra) => {
  const failure = (code: string) => ({ isError: true, content: [{ type: "text" as const, text: code }] });
  if (!mcpTools.some(tool => tool.name === params.name)) return failure("TOOL_UNAVAILABLE");
  const body = JSON.stringify(params);
  if (Buffer.byteLength(body) > 600 * 1024) return failure("PAYLOAD_TOO_LARGE");
  try {
    const response = await loopbackRequest(`http://127.0.0.1:${Number(port)}/api/v1/mcp/tools`,
      AbortSignal.any([extra.signal, AbortSignal.timeout(15_000)]), body, { Authorization: `Bearer ${token}` });
    const result = JSON.parse(await readLimitedBody(response, 256 * 1024));
    if (!response.ok) {
      const code = result?.error?.code;
      return failure(typeof code === "string" && /^[A-Z_]{1,48}$/.test(code) ? code : "SERVICE_UNAVAILABLE");
    }
    return { content: [{ type: "text", text: JSON.stringify(result) }] };
  } catch { return failure(extra.signal.aborted ? "CANCELLED" : "SERVICE_UNAVAILABLE"); }
});

server.onerror = () => process.stderr.write("Novel Studio MCP protocol error.\n");
await server.connect(new StdioServerTransport(undefined, undefined, { maxBufferSize: 700 * 1024 }));
process.stdin.on("end", () => void server.close());
