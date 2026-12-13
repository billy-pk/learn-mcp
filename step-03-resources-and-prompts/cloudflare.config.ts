import { bindings, defineConfig } from "cf/config";
import * as entrypoint from "./src/index.ts" with { type: "cf-worker" };

export default defineConfig({
  worker: {
    name: "learn-mcp-step-03",
    // The day this step was created, in UTC. Cloudflare rejects a date still in the future there.
    compatibilityDate: "2026-12-12",
    entrypoint,
    env: {
      // The learn-mcp-step-03-notes namespace. An ID is not a secret.
      NOTES: bindings.kv({ id: "2e0c9d3bbb49434dbbc330832270bce7" }),
    },
  },
});
