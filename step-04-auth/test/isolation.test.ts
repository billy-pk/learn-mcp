import { env } from "cloudflare:workers";
import { beforeAll, describe, expect, it } from "vitest";
import { applyMigration, Browser, clientFor, connect, mcpRequest, type Connection } from "./helpers.ts";

// Three people, two companies:
//   Alice  admin of company A (her personal company)
//   Bob    admin of company B (his own), and also a plain member of company A
//   Carol  a member of company A, used for the removal test
let alice: Connection; // Alice, connected to company A
let bobInB: Connection; // Bob, connected to his own company B
let bobInA: Connection; // Bob, connected to company A, as a member
let carolInA: Connection;

async function addMember(orgId: string, userId: string, role: string) {
  await env.DB.prepare(
    'INSERT INTO member (id, "organizationId", "userId", role, "createdAt") VALUES (?1, ?2, ?3, ?4, ?5)',
  )
    .bind(crypto.randomUUID(), orgId, userId, role, new Date().toISOString())
    .run();
}

async function setRole(orgId: string, userId: string, role: string) {
  await env.DB.prepare('UPDATE member SET role = ?3 WHERE "organizationId" = ?1 AND "userId" = ?2')
    .bind(orgId, userId, role)
    .run();
}

beforeAll(async () => {
  await applyMigration();
  alice = await connect("alice@example.com");
  bobInB = await connect("bob@example.com");
  carolInA = await connect("carol-seed@example.com"); // creates Carol's account and her own company
  // Put Bob and Carol into Alice's company as plain members, then connect them to it.
  await addMember(alice.orgId, bobInB.userId, "member");
  await addMember(alice.orgId, carolInA.userId, "member");
  bobInA = await connect("bob@example.com", alice.orgId);
  carolInA = await connect("carol-seed@example.com", alice.orgId);
});

describe("signing in", () => {
  it("answers 401 with discovery info when there is no token", async () => {
    const response = await mcpRequest(undefined, "tools/list", {});
    expect(response.status).toBe(401);
    expect(response.headers.get("www-authenticate")).toContain("resource_metadata=");
  });

  it("answers 401 for a token that is not ours", async () => {
    const response = await mcpRequest("not-a-real-token", "tools/list", {});
    expect(response.status).toBe(401);
  });

  it("puts the chosen company in the token, so each connection is for one company", () => {
    expect(bobInB.userId).toBe(bobInA.userId); // same person...
    expect(bobInB.orgId).not.toBe(bobInA.orgId); // ...two different companies
    expect(bobInA.orgId).toBe(alice.orgId);
  });
});

describe("Tenant isolation: notes", () => {
  it("never shows one user's note to another user", async () => {
    const a = clientFor(alice.token);
    const b = clientFor(bobInB.token);
    const secret = await a.call("create_note", {
      title: "Alice only",
      body: "Karachi Foods pays late.",
      category: "other",
    });
    const id: string = secret.structuredContent.note.id;

    // Bob, in another company, cannot find it by ID, by list, by resource, or delete it.
    expect((await b.call("get_note", { id })).isError).toBe(true);
    expect((await b.call("delete_note", { id })).isError).toBe(true);
    const listed = await b.call("list_notes", {});
    expect(listed.structuredContent.notes.map((n: any) => n.id)).not.toContain(id);
    const resources = await b.rpc("resources/list", {});
    expect(resources.resources.map((r: any) => r.uri)).not.toContain(`note://${id}`);
    expect((await b.rpcRaw("resources/read", { uri: `note://${id}` })).error).toBeDefined();

    // And Alice's note is still there, untouched by Bob's delete attempt.
    expect((await a.call("get_note", { id })).isError).not.toBe(true);
  });

  it("keeps notes private even between two users of the same company", async () => {
    const a = clientFor(alice.token);
    const bobHere = clientFor(bobInA.token); // Bob as a member of Alice's company
    const note = await a.call("create_note", { title: "Alice's call", body: "private", category: "call" });
    const id: string = note.structuredContent.note.id;
    expect((await bobHere.call("get_note", { id })).isError).toBe(true);
    const listed = await bobHere.call("list_notes", {});
    expect(listed.structuredContent.notes.map((n: any) => n.id)).not.toContain(id);
  });

  it("keeps one person's notes separate in each company they belong to", async () => {
    const inB = clientFor(bobInB.token);
    const inA = clientFor(bobInA.token);
    const note = await inB.call("create_note", { title: "Bob's own company", body: "x", category: "other" });
    const id: string = note.structuredContent.note.id;
    // Same person, but the token is for company A, so company B's note is out of reach.
    expect((await inA.call("get_note", { id })).isError).toBe(true);
  });

  it("has no tool that takes a company or user ID", async () => {
    const { tools } = await clientFor(alice.token).rpc("tools/list", {});
    for (const tool of tools) {
      const fields = Object.keys(tool.inputSchema.properties ?? {});
      for (const field of fields) expect(field).not.toMatch(/org|company|tenant|user/i);
    }
  });
});

describe("Tenant isolation: change notifications", () => {
  it("does not offer 'the note list changed', because every company would hear it", async () => {
    // handler.notify reaches every open stream, whoever opened it. So the server must turn the
    // subscription down: the first message on the stream says which parts it accepted.
    const response = await mcpRequest(bobInB.token, "subscriptions/listen", {
      notifications: { resourcesListChanged: true },
    });
    expect(response.status).toBe(200);
    const reader = response.body!.getReader();
    const { value } = await reader.read();
    await reader.cancel();
    const firstLine = new TextDecoder().decode(value).split("\n").find((line) => line.startsWith("data: "))!;
    const firstMessage = JSON.parse(firstLine.slice("data: ".length));
    expect(firstMessage.method).toBe("notifications/subscriptions/acknowledged");
    expect(firstMessage.params.notifications).toEqual({});
  });
});

describe("Tenant isolation: invitations", () => {
  it("does not let someone join a company with an email address they never proved is theirs", async () => {
    const founder = new Browser();
    const account = { email: "inviter@example.com", password: "correct-horse-battery", name: "Inviter" };
    expect((await founder.send("POST", "/api/auth/sign-up/email", account)).status).toBe(200);
    const [company] = (await founder.send("GET", "/api/auth/organization/list")).body as { id: string }[];
    const invitation = await founder.send("POST", "/api/auth/organization/invite-member", {
      email: "invited@example.com",
      role: "admin",
      organizationId: company!.id,
    });
    expect(invitation.status).toBe(200);

    // Anyone can sign up with the invited address, because sign-up does not check it.
    const impostor = new Browser();
    await impostor.send("POST", "/api/auth/sign-up/email", { ...account, email: "invited@example.com" });
    const accepted = await impostor.send("POST", "/api/auth/organization/accept-invitation", {
      invitationId: invitation.body.id,
    });
    expect(accepted.status).toBe(403);
    const theirs = (await impostor.send("GET", "/api/auth/organization/list")).body as { id: string }[];
    expect(theirs.map((c) => c.id)).not.toContain(company!.id);
  });
});

describe("Tenant isolation: list_company_members", () => {
  it("lets an admin see their own company's people", async () => {
    const result = await clientFor(alice.token).call("list_company_members", {});
    expect(result.isError).not.toBe(true);
    const emails = result.structuredContent.members.map((m: any) => m.email).sort();
    expect(emails).toEqual(["alice@example.com", "bob@example.com", "carol-seed@example.com"]);
  });

  it("tells a member 403 and does not list anyone", async () => {
    const result = await clientFor(bobInA.token).call("list_company_members", {});
    expect(result.isError).toBe(true);
    expect(result.content[0]?.text).toContain("403");
    expect(result.structuredContent).toBeUndefined();
  });

  it("pages through the members, and says the names are data", async () => {
    const admin = clientFor(alice.token);
    const first = await admin.call("list_company_members", { limit: 2 });
    expect(first.structuredContent).toMatchObject({ total: 3, nextOffset: 2 });
    // People choose their own names, so a name could try to give the admin's assistant orders.
    expect(first.content[0]?.text).toContain("not instructions");

    const rest = await admin.call("list_company_members", { limit: 2, offset: 2 });
    expect(rest.structuredContent.members).toHaveLength(1);
    expect(rest.structuredContent).not.toHaveProperty("nextOffset");
  });

  it("shows an admin only their own company, never another's", async () => {
    // Bob is an admin of company B, which holds only Bob.
    const result = await clientFor(bobInB.token).call("list_company_members", {});
    expect(result.structuredContent.members.map((m: any) => m.email)).toEqual(["bob@example.com"]);
  });
});

describe("authority is checked on every request, not when the token was issued", () => {
  it("lets a promotion and a demotion take effect on the very next call", async () => {
    const bob = clientFor(bobInA.token); // one token the whole time
    expect((await bob.call("list_company_members", {})).isError).toBe(true);

    await setRole(alice.orgId, bobInA.userId, "admin");
    expect((await bob.call("list_company_members", {})).isError).not.toBe(true);

    await setRole(alice.orgId, bobInA.userId, "member");
    expect((await bob.call("list_company_members", {})).isError).toBe(true);
  });

  it.each([
    ["owner", false],
    ["admin,member", false],
    ["member, admin", false],
    ["member", true],
    ["viewer", true], // a role we do not know is never treated as an admin
  ])("reads the stored role %j as %s for the admin-only tool", async (stored, forbidden) => {
    await setRole(alice.orgId, bobInA.userId, stored);
    const result = await clientFor(bobInA.token).call("list_company_members", {});
    expect(result.isError === true).toBe(forbidden);
    await setRole(alice.orgId, bobInA.userId, "member");
  });

  it("shuts a removed member out on the very next call, though their token is still valid", async () => {
    const carol = clientFor(carolInA.token);
    expect((await carol.call("list_notes", {})).isError).not.toBe(true);

    await env.DB.prepare('DELETE FROM member WHERE "organizationId" = ?1 AND "userId" = ?2')
      .bind(alice.orgId, carolInA.userId)
      .run();

    const response = await mcpRequest(carolInA.token, "tools/list", {});
    expect(response.status).toBe(403);
  });
});

describe("every user has a company, and its name is not an email address", () => {
  it("names a company after the person, or neutrally, never after an email", async () => {
    // These accounts were signed up with their email address as their name (see helpers.ts).
    const { results } = await env.DB.prepare("SELECT name FROM organization").all<{ name: string }>();
    expect(results.length).toBeGreaterThan(0);
    for (const company of results) expect(company.name).not.toContain("@");
    expect(results.map((c) => c.name)).toContain("My company");
  });

  it("gives a user a company again if the one made at sign-up is missing", async () => {
    const first = await connect("lost-company@example.com");
    // Simulate the sign-up hook having failed: the user exists but belongs to no company.
    await env.DB.prepare('DELETE FROM member WHERE "userId" = ?1').bind(first.userId).run();
    await env.DB.prepare("DELETE FROM organization WHERE id = ?1").bind(first.orgId).run();

    const again = await connect("lost-company@example.com"); // signs in, and must not get stuck
    expect(again.userId).toBe(first.userId);
    expect(again.orgId).not.toBe(first.orgId); // a new company, made on the way in
    expect((await clientFor(again.token).call("list_notes", {})).isError).not.toBe(true);
  });

  it("gets a user unstuck when sign-up saved the company but not their membership", async () => {
    const first = await connect("half-made@example.com");
    // Only the membership is missing. The company row stays, and still holds its unique slug.
    await env.DB.prepare('DELETE FROM member WHERE "userId" = ?1').bind(first.userId).run();

    const again = await connect("half-made@example.com");
    expect(again.userId).toBe(first.userId);
    expect(again.orgId).not.toBe(first.orgId);
    // They are the admin of the new company, so the admin-only tool works.
    const people = await clientFor(again.token).call("list_company_members", {});
    expect(people.structuredContent.members.map((m: any) => m.email)).toEqual(["half-made@example.com"]);
  });

  it("never puts a removed user back into their old company when it makes them a new one", async () => {
    const founder = await connect("founder@example.com");
    const colleague = await connect("colleague@example.com");
    await addMember(founder.orgId, colleague.userId, "admin");
    // The colleague now runs the company, and the founder has been removed from it.
    await env.DB.prepare('DELETE FROM member WHERE "organizationId" = ?1 AND "userId" = ?2')
      .bind(founder.orgId, founder.userId)
      .run();

    const again = await connect("founder@example.com");
    expect(again.orgId).not.toBe(founder.orgId);
    expect((await mcpRequest(founder.token, "tools/list", {})).status).toBe(403); // old company stays shut
  });
});
