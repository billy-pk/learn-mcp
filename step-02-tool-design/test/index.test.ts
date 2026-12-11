import { exports } from "cloudflare:workers";
import { describe, expect, it } from "vitest";

type ToolResult = {
  isError?: boolean;
  content: { type: string; text: string }[];
  structuredContent?: any; // each tool has its own shape; the tests assert on it
};

// One stateless MCP request, sent to the Worker the way a client would send it.
async function rpc(method: string, params: Record<string, unknown>, name?: string) {
  const response = await exports.default.fetch("http://localhost/mcp", {
    method: "POST",
    headers: {
      Host: "localhost",
      "Content-Type": "application/json",
      Accept: "application/json, text/event-stream",
      "MCP-Protocol-Version": "2026-07-28",
      "Mcp-Method": method,
      ...(name && { "Mcp-Name": name }),
    },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method,
      params: {
        ...params,
        _meta: {
          "io.modelcontextprotocol/protocolVersion": "2026-07-28",
          "io.modelcontextprotocol/clientCapabilities": {},
          "io.modelcontextprotocol/clientInfo": { name: "vitest", version: "1.0.0" },
        },
      },
    }),
  });
  expect(response.status).toBe(200);
  return ((await response.json()) as { result: any }).result;
}

function call(name: string, args: Record<string, unknown>): Promise<ToolResult> {
  return rpc("tools/call", { name, arguments: args }, name);
}

describe("notes tools", () => {
  it("lists four tools with annotations that match what they do", async () => {
    const { tools } = await rpc("tools/list", {});
    const hints = Object.fromEntries(
      tools.map((t: any) => [t.name, [t.annotations.readOnlyHint, t.annotations.destructiveHint]]),
    );
    expect(hints).toEqual({
      list_notes: [true, undefined],
      get_note: [true, undefined],
      create_note: [false, false],
      delete_note: [false, true],
    });
  });

  it("creates, lists, reads and deletes a note", async () => {
    const created = await call("create_note", {
      title: "Karachi Foods price list",
      body: "Ali wants a price list on Friday.",
      category: "call",
    });
    const { id } = created.structuredContent.note;

    const listed = await call("list_notes", { category: "call" });
    expect(listed.structuredContent.notes.map((n: any) => n.id)).toContain(id);
    expect(listed.structuredContent.notes[0]).not.toHaveProperty("body");

    const read = await call("get_note", { id });
    expect(read.structuredContent.note.body).toBe("Ali wants a price list on Friday.");

    expect((await call("delete_note", { id })).structuredContent.deleted).toBe(true);
    expect((await call("get_note", { id })).isError).toBe(true);
  });

  it("pages through a long list", async () => {
    for (const title of ["one", "two", "three"]) {
      await call("create_note", { title, body: title, category: "meeting" });
    }
    const first = await call("list_notes", { category: "meeting", limit: 2 });
    expect(first.structuredContent).toMatchObject({ total: 3, nextOffset: 2 });
    const rest = await call("list_notes", { category: "meeting", limit: 2, offset: 2 });
    expect(rest.structuredContent.notes).toHaveLength(1);
    expect(rest.structuredContent).not.toHaveProperty("nextOffset");
  });

  it("tells the model what to do when a note is missing", async () => {
    for (const tool of ["get_note", "delete_note"]) {
      const result = await call(tool, { id: crypto.randomUUID() });
      expect(result.isError).toBe(true);
      expect(result.content[0]?.text).toContain("list_notes");
    }
  });

  it.each([
    ["get_note", { id: "42" }, "id"],
    ["create_note", { title: "  ", body: "x" }, "title"],
    ["create_note", { title: "x", body: "x", category: "gossip" }, "category"],
    ["list_notes", { limit: 500 }, "limit"],
  ])("rejects bad input to %s and names the field", async (tool, args, field) => {
    const result = await call(tool, args);
    expect(result.isError).toBe(true);
    expect(result.content[0]?.text).toContain(field);
  });
});
