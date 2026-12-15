import { McpServer } from "@modelcontextprotocol/server";
import { createMcpHandler } from "agents/mcp/server";
import { registerNotePrompts } from "./prompts.ts";
import { registerNoteResources } from "./resources.ts";
import { registerNoteTools } from "./notes.ts";
import { registerMemberTools } from "./members.ts";
import { requireMcpAuth } from "@better-auth/mcp";
import { createAuth, mcpResource } from "./auth.ts";
import { resolveIdentity, runAs } from "./identity.ts";
import { authPage } from "./pages.ts";

// Called for every request, so no request ever shares a server with another.
function createServer(): McpServer {
  const server = new McpServer({ name: "learn-mcp-step-04", version: "1.0.0" });
  // Tools change notes, so they tell the handler when the resource list changed.
  registerNoteTools(server, () => handler.notify.resourcesChanged());
  registerMemberTools(server);
  registerNoteResources(server);
  registerNotePrompts(server);
  return server;
}

// Created once: the handler holds no request data, and it owns the notify controls
// that reach clients holding a subscriptions/listen stream open.
const handler = createMcpHandler(createServer, { route: "/mcp" });

// /mcp: a valid token, then a current membership, then the MCP handler with the identity attached.
async function handleMcp(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
  // requireMcpAuth checks the token's signature, issuer, audience (this server's /mcp URL)
  // and expiry. With no valid token it answers 401 plus a WWW-Authenticate header pointing
  // at our discovery document, which is what makes Claude and ChatGPT start the sign-in.
  return requireMcpAuth(
    createAuth(env),
    async (verified, claims) => {
      // The token is valid. Now check this user still belongs to the company they chose.
      const identity = await resolveIdentity(env.DB, claims);
      if (!identity) {
        return Response.json(
          {
            error: "forbidden",
            error_description:
              "You are not a member of the company chosen for this connection. Reconnect and choose a company.",
          },
          { status: 403 },
        );
      }
      // Tools read identity with currentIdentity(); it is gone when the request ends.
      return runAs(identity, () => handler(verified, env, ctx));
    },
    { resource: mcpResource(env) },
  )(request);
}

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

    if (pathname === "/mcp") return handleMcp(request, env, ctx);
    return new Response("Not found", { status: 404 });
  },
} satisfies ExportedHandler<Env>;
