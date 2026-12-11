import { McpServer } from "@modelcontextprotocol/server";
import { createMcpHandler } from "agents/mcp/server";
import { registerNoteTools } from "./notes.ts";

// Called for every request, so no request ever shares a server with another.
function createServer(): McpServer {
  const server = new McpServer({ name: "learn-mcp-step-02", version: "1.0.0" });
  registerNoteTools(server);
  return server;
}

// Created once: the handler itself holds no request data. It serves /mcp.
const handler = createMcpHandler(createServer, { route: "/mcp" });

export default {
  fetch: (request, env, ctx) => handler(request, env, ctx),
} satisfies ExportedHandler<Env>;
