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
    },
  },
});
