import { normalizeIP } from "@better-auth/core/utils/ip";
import { requireMcpAuth } from "@better-auth/mcp";
import { McpServer } from "@modelcontextprotocol/server";
import { createMcpHandler } from "agents/mcp/server";
import { createAuth, mcpResource } from "./auth.ts";
import { resolveIdentity, runAs } from "./identity.ts";
import { registerMemberTools } from "./members.ts";
import { registerNoteTools } from "./notes.ts";
import { authPage } from "./pages.ts";
import { registerNotePrompts } from "./prompts.ts";
import { registerNoteResources } from "./resources.ts";

// Called for every request, so no request ever shares a server with another.
function createServer(): McpServer {
  const server = new McpServer(
    { name: "learn-mcp-step-04", version: "1.0.0" },
    // Step 03 told clients when the note list changed. The handler sends that to every open stream,
    // so one company would hear when another saves or deletes a note. It is switched off until each
    // user has a channel of their own (Durable Objects, step 11). Clients can list again instead.
    { capabilities: { resources: { listChanged: false } } },
  );
  registerNoteTools(server);
  registerMemberTools(server);
  registerNoteResources(server);
  registerNotePrompts(server);
  return server;
}

// Created once and shared by everyone, so it must never hold or send one user's data.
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

// Slows down password guessing: each address gets a few sign-ins or sign-ups a minute (see
// SIGN_IN_LIMIT in cloudflare.config.ts). Cloudflare sets CF-Connecting-IP, so callers cannot fake it.
// normalizeIP treats an IPv6 /64 block as one address, because one customer usually holds all of it.
async function tooManySignIns(request: Request, pathname: string, env: Env): Promise<boolean> {
  const isSignIn = pathname.startsWith("/api/auth/sign-in/") || pathname.startsWith("/api/auth/sign-up/");
  if (!isSignIn) return false;
  const address = normalizeIP(request.headers.get("CF-Connecting-IP") ?? "unknown");
  const { success } = await env.SIGN_IN_LIMIT.limit({ key: address });
  return !success;
}

export default {
  async fetch(request, env, ctx): Promise<Response> {
    const { pathname } = new URL(request.url);

    if (await tooManySignIns(request, pathname, env)) {
      // The sign-in page shows this message to the person.
      return Response.json({ message: "Too many attempts. Wait a minute and try again." }, { status: 429 });
    }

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
