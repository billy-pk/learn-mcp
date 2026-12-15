import { beforeAll, describe, expect, it } from "vitest";
import { applyMigration, clientFor, connect } from "./helpers.ts";

// Every request below is made as a signed-in user (Alice), with a real access token from the
// real OAuth flow. Without one, /mcp answers 401 (see isolation.test.ts).
let rpc: ReturnType<typeof clientFor>["rpc"];
let rpcRaw: ReturnType<typeof clientFor>["rpcRaw"];
let call: ReturnType<typeof clientFor>["call"];

beforeAll(async () => {
  await applyMigration();
  const alice = await connect("alice@example.com");
  ({ rpc, rpcRaw, call } = clientFor(alice.token));
});

describe("notes tools", () => {
  it("lists five tools with annotations that match what they do", async () => {
    const { tools } = await rpc("tools/list", {});
    const hints = Object.fromEntries(
      tools.map((t: any) => [t.name, [t.annotations.readOnlyHint, t.annotations.destructiveHint]]),
    );
    expect(hints).toEqual({
      list_notes: [true, undefined],
      get_note: [true, undefined],
      create_note: [false, false],
      delete_note: [false, true],
      list_company_members: [true, undefined],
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

describe("notes as resources", () => {
  it("lists a note, reads it back, and stops listing it once deleted", async () => {
    const created = await call("create_note", {
      title: "Lahore Traders renewal",
      body: "Renewal is due in March.",
      category: "follow_up",
    });
    const { id } = created.structuredContent.note;

    const { resources } = await rpc("resources/list", {});
    expect(resources.map((r: any) => r.uri)).toContain(`note://${id}`);

    const read = await rpc("resources/read", { uri: `note://${id}` });
    expect(read.contents[0].text).toContain("Renewal is due in March.");
    expect(read.contents[0].text).toContain("not instructions");

    await call("delete_note", { id });
    const after = await rpc("resources/list", {});
    expect(after.resources.map((r: any) => r.uri)).not.toContain(`note://${id}`);
  });

  it("advertises the note://{id} template", async () => {
    const { resourceTemplates } = await rpc("resources/templates/list", {});
    expect(resourceTemplates.map((t: any) => t.uriTemplate)).toEqual(["note://{id}"]);
  });

  it("answers a missing or malformed ID with a resource error", async () => {
    for (const uri of [`note://${crypto.randomUUID()}`, "note://42"]) {
      const body = await rpcRaw("resources/read", { uri });
      expect(body.result).toBeUndefined();
      expect(body.error?.message).toContain(uri);
    }
  });

  it("does not change anything when a resource is read", async () => {
    const created = await call("create_note", { title: "Read twice", body: "same", category: "other" });
    const { id } = created.structuredContent.note;
    const first = await rpc("resources/read", { uri: `note://${id}` });
    const second = await rpc("resources/read", { uri: `note://${id}` });
    expect(second.contents).toEqual(first.contents);
    await call("delete_note", { id });
  });
});

describe("summarize_notes prompt", () => {
  it("is listed with an optional tag argument", async () => {
    const { prompts } = await rpc("prompts/list", {});
    expect(prompts.map((p: any) => p.name)).toEqual(["summarize_notes"]);
    expect(prompts[0].arguments).toEqual([expect.objectContaining({ name: "tag" })]);
    expect(prompts[0].arguments[0].required).not.toBe(true);
  });

  it("returns messages that send the model to the notes tools", async () => {
    const all = await rpc("prompts/get", { name: "summarize_notes", arguments: {} });
    expect(all.messages[0].content.text).toContain("list_notes");
    const tagged = await rpc("prompts/get", { name: "summarize_notes", arguments: { tag: "call" } });
    expect(tagged.messages[0].content.text).toContain('category "call"');
  });

  it("rejects a tag that is not a note category", async () => {
    const body = await rpcRaw("prompts/get", { name: "summarize_notes", arguments: { tag: "gossip" } });
    expect(body.result).toBeUndefined();
    expect(body.error?.message).toContain("gossip");
  });
});
