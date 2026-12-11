import { bindings, defineConfig } from "cf/config";
import * as entrypoint from "./src/index.ts" with { type: "cf-worker" };

export default defineConfig({
  worker: {
    name: "learn-mcp-step-02",
    // The day this step was created, in UTC. Cloudflare rejects a date still in the future there.
    compatibilityDate: "2026-12-11",
    entrypoint,
    env: {
      // The learn-mcp-step-02-notes namespace. An ID is not a secret.
      NOTES: bindings.kv({ id: "88fd5c9b183d4f4c821cd6992d63d48c" }),
    },
  },
});
