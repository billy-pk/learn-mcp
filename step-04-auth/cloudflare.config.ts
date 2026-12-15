import { bindings, defineConfig } from "cf/config";
import * as entrypoint from "./src/index.ts" with { type: "cf-worker" };

export default defineConfig({
  worker: {
    name: "learn-mcp-step-04",
    // The day this step was created, in UTC. Cloudflare rejects a date still in the future there.
    compatibilityDate: "2026-12-15",
    entrypoint,
    env: {
      // The learn-mcp-step-04-notes namespace. An ID is not a secret.
      NOTES: bindings.kv({ id: "bdf3b6051955401ea9cedc082f9f2ab3" }),
      // The learn-mcp-step-04-auth database: Better Auth's users, sessions and companies only.
      DB: bindings.d1({ id: "5d553bfe-9a07-4e8f-a973-30ce12e473e6" }),
      // The public address of this Worker. Tokens are issued by it and for its /mcp URL, so it
      // must match the deployed address exactly. Not a secret. Local dev overrides it in .dev.vars.
      BETTER_AUTH_URL: bindings.text("https://learn-mcp-step-04.bilalirshad735.workers.dev"),
      // Signs and encrypts auth data. A secret: set it with `cf workers secrets update` (never here).
      BETTER_AUTH_SECRET: bindings.secret(),
    },
  },
});
