import { McpServer } from "@modelcontextprotocol/server";
import { createMcpHandler } from "agents/mcp/server";
import { registerNotePrompts } from "./prompts.ts";
import { registerNoteResources } from "./resources.ts";
import { registerNoteTools } from "./notes.ts";

// Called for every request, so no request ever shares a server with another.
function createServer(): McpServer {
  const server = new McpServer({ name: "learn-mcp-step-04", version: "1.0.0" });
  // Tools change notes, so they tell the handler when the resource list changed.
  registerNoteTools(server, () => handler.notify.resourcesChanged());
  registerNoteResources(server);
  registerNotePrompts(server);
  return server;
}

// Created once: the handler holds no request data, and it owns the notify controls
// that reach clients holding a subscriptions/listen stream open.
const handler = createMcpHandler(createServer, { route: "/mcp" });

export default {
  fetch: (request, env, ctx) => handler(request, env, ctx),
} satisfies ExportedHandler<Env>;
