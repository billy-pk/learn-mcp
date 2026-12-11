import { exports } from "cloudflare:workers";
import { describe, expect, it } from "vitest";

type CallReply = { id: number; result: { structuredContent: { greeting: string } } };

// One stateless MCP request, sent to the Worker the way a client would send it.
async function greet(id: number, name: string): Promise<CallReply> {
  const response = await exports.default.fetch("http://localhost/mcp", {
    method: "POST",
    headers: {
      // A real client always sends this; the handler refuses a request without it.
      Host: "localhost",
      "Content-Type": "application/json",
      Accept: "application/json, text/event-stream",
      "MCP-Protocol-Version": "2026-07-28",
      "Mcp-Method": "tools/call",
      "Mcp-Name": "greet",
    },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id,
      method: "tools/call",
      params: {
        name: "greet",
        arguments: { name },
        _meta: {
          "io.modelcontextprotocol/protocolVersion": "2026-07-28",
          "io.modelcontextprotocol/clientCapabilities": {},
          "io.modelcontextprotocol/clientInfo": { name: "vitest", version: "1.0.0" },
        },
      },
    }),
  });
  expect(response.status).toBe(200);
  return response.json();
}

describe("greet", () => {
  it("keeps 20 concurrent callers apart", async () => {
    const names = Array.from({ length: 20 }, (_, i) => `Caller-${i}`);

    const replies = await Promise.all(names.map((name, id) => greet(id, name)));

    replies.forEach((reply, i) => {
      expect(reply.id).toBe(i);
      expect(reply.result.structuredContent.greeting).toBe(
        `Hello, Caller-${i}! Welcome to Stockroom.`,
      );
    });
  });
});
