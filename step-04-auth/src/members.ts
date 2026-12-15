import type { CallToolResult, McpServer } from "@modelcontextprotocol/server";
import { env } from "cloudflare:workers";
import { z } from "zod";
import { currentIdentity } from "./identity.ts";

const member = z.object({
  userId: z.string(),
  name: z.string(),
  email: z.string(),
  role: z.string(),
});

// A tool error is a normal result the model can read and act on.
function forbidden(): CallToolResult {
  return {
    isError: true,
    content: [
      {
        type: "text",
        text:
          "403 Forbidden: listing company members is for company admins only, and your role in " +
          "this company is member. Ask an admin of your company if you need this.",
      },
    ],
  };
}

export function registerMemberTools(server: McpServer): void {
  server.registerTool(
    "list_company_members",
    {
      title: "List company members",
      description:
        "List the people in the signed-in user's own company, with their name, email and role. " +
        "Admins only: a member gets a 403 error. Use when an admin asks who is on their team. " +
        "It cannot show any other company.",
      inputSchema: z.object({
        limit: z.number().int().min(1).max(100).default(50).describe("Most members to return"),
        offset: z.number().int().min(0).default(0).describe("Members to skip"),
      }),
      outputSchema: z.object({ members: z.array(member), total: z.number() }),
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async ({ limit, offset }) => {
      // The role is the one looked up in the database for this very request (see identity.ts).
      const { orgId, role } = currentIdentity();
      if (role !== "admin") return forbidden();

      // The company comes from the verified identity. It is never a tool argument.
      const total = await env.DB.prepare('SELECT COUNT(*) AS n FROM member WHERE "organizationId" = ?1')
        .bind(orgId)
        .first<{ n: number }>();
      const { results } = await env.DB.prepare(
        `SELECT m."userId" AS userId, u.name AS name, u.email AS email, m.role AS role
           FROM member m JOIN "user" u ON u.id = m."userId"
          WHERE m."organizationId" = ?1
          ORDER BY u.email LIMIT ?2 OFFSET ?3`,
      )
        .bind(orgId, limit, offset)
        .all<z.infer<typeof member>>();

      const members = results;
      const lines = members.map((m) => `- ${m.name} <${m.email}> [${m.role}]`);
      return {
        content: [{ type: "text", text: `${members.length} of ${total?.n ?? 0} members.\n${lines.join("\n")}` }],
        structuredContent: { members, total: total?.n ?? 0 },
      };
    },
  );
}
