import { McpServer } from "@modelcontextprotocol/server";
import { createMcpHandler } from "agents/mcp/server";
import { registerNotePrompts } from "./prompts.ts";
import { registerNoteResources } from "./resources.ts";
import { registerNoteTools } from "./notes.ts";
import { createAuth } from "./auth.ts";
import { authPage } from "./pages.ts";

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
  async fetch(request, env, ctx): Promise<Response> {
    const { pathname } = new URL(request.url);

    // Better Auth owns its API (/api/auth/*) and the discovery documents clients look for
    // (/.well-known/*: the authorization server and the protected resource).
    if (pathname.startsWith("/api/auth/") || pathname.startsWith("/.well-known/")) {
      return createAuth(env).handler(request);
    }
    // The sign-in, company and consent pages of the OAuth flow.
    const page = authPage(pathname);
    if (page) return page;

    // TODO(step 04, instruction 5): require a valid token here. /mcp is open until then.
    return handler(request, env, ctx);
  },
} satisfies ExportedHandler<Env>;
