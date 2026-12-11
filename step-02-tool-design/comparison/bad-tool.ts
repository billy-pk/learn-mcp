// Deliberately bad, for comparison only. The server never imports this file.
import type { McpServer } from "@modelcontextprotocol/server";
import { env } from "cloudflare:workers";
import { z } from "zod";

export function registerBadTool(server: McpServer): void {
  server.registerTool(
    "manage", // vague: manage what, and how?
    { inputSchema: z.object({ action: z.string(), data: z.string().optional() }) }, // loose
    async ({ action, data }) => {
      if (action === "add") await env.NOTES.put(String(Date.now()), data ?? "");
      if (action === "remove") await env.NOTES.delete(data ?? "");
      return { content: [{ type: "text", text: "ok" }] }; // no ID, even after a failure
    },
  );
}
