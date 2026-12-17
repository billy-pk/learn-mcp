import { bindings, defineConfig } from "cf/config";
import * as entrypoint from "./src/index.ts" with { type: "cf-worker" };

// The address people reach this Worker at. Tokens are issued by it and for its /mcp URL, so in
// production it must match the deployed address exactly.
const DEPLOYED_URL = "https://learn-mcp-step-04.bilalirshad735.workers.dev";
// What `npm run dev` serves on, so a browser can complete the sign-in locally (the session cookie
// is only marked Secure for an https address, and a browser won't send that to http://localhost).
const LOCAL_URL = "http://localhost:5173";

// `cf dev` runs in the "development" mode; builds, deploys and tests do not, so they get DEPLOYED_URL.
export default defineConfig(({ mode }) => ({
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
      // At most 10 sign-ins or sign-ups a minute from one address (counted per Cloudflare location).
      // The namespace is a number we choose. It must be unique in the account, or counts are shared.
      SIGN_IN_LIMIT: bindings.rateLimit({ namespace: "1004", simple: { limit: 10, period: 60 } }),
      // Not a secret, so it is written here, not in .dev.vars.
      BETTER_AUTH_URL: bindings.text(mode === "development" ? LOCAL_URL : DEPLOYED_URL),
      // Signs and encrypts auth data. A secret: set it with `cf workers secrets update` (never here).
      BETTER_AUTH_SECRET: bindings.secret(),
    },
  },
}));
