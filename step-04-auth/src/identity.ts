import { AsyncLocalStorage } from "node:async_hooks";
import { ORG_CLAIM } from "./auth.ts";

// Who is calling: the user, the company they chose when they connected, and their role there.
// Tools get this from currentIdentity(). No tool ever takes a company or user as an argument,
// because a model (or an attacker who talks to it) could then ask for someone else's data.

export type Role = "admin" | "member";
export type Identity = { userId: string; orgId: string; role: Role };

// The MCP handler builds a fresh server for every request, so identity cannot be stored on the
// server. AsyncLocalStorage keeps it attached to this one request, even across awaits, and two
// concurrent requests never see each other's value.
const store = new AsyncLocalStorage<Identity>();

export function runAs<T>(identity: Identity, fn: () => T): T {
  return store.run(identity, fn);
}

export function currentIdentity(): Identity {
  const identity = store.getStore();
  // Only reachable if a route forgot to verify the token first, so fail closed.
  if (!identity) throw new Error("No verified user for this request.");
  return identity;
}

// Turns a verified token into an Identity, or undefined if this user may not act for this company.
// The user and company come from the token (signed by us, aimed at this server). The ROLE does
// not: it is read from the membership table on every request, so removing someone from a company
// or demoting them takes effect on their very next call, even though their token is still valid.
export async function resolveIdentity(
  db: D1Database,
  claims: { sub?: string; [claim: string]: unknown },
): Promise<Identity | undefined> {
  const userId = claims.sub;
  const orgId = claims[ORG_CLAIM];
  if (typeof userId !== "string" || typeof orgId !== "string") return undefined;

  const row = await db
    .prepare('SELECT role FROM member WHERE "organizationId" = ?1 AND "userId" = ?2')
    .bind(orgId, userId)
    .first<{ role: string }>();
  if (!row) return undefined; // not (or no longer) a member of that company

  // Better Auth stores several roles as "admin,member". Owners are treated as admins.
  const roles = row.role.split(",").map((r) => r.trim());
  const role: Role = roles.includes("admin") || roles.includes("owner") ? "admin" : "member";
  return { userId, orgId, role };
}
