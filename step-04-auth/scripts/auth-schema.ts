// Only for `npx auth generate`. The Better Auth CLI cannot open a Cloudflare D1 database, and it
// looks for an exported `auth`. D1 speaks SQLite, so this builds the same auth (same plugins, so the
// same tables) over a throwaway in-memory SQLite database, and the CLI reads the schema from it.
// It never runs in the Worker. The secret is random on every run and is never stored or used.
import { DatabaseSync } from "node:sqlite";
import { createAuth } from "../src/auth.ts";

export const auth = createAuth({
  DB: new DatabaseSync(":memory:") as unknown as D1Database,
  BETTER_AUTH_URL: "http://localhost:5173",
  BETTER_AUTH_SECRET: crypto.randomUUID() + crypto.randomUUID(),
});
