import { defineConfig } from "cf/config";
import * as entrypoint from "./src/index.ts" with { type: "cf-worker" };

export default defineConfig({
  worker: {
    name: "learn-mcp-step-01",
    // The day this step was created, in UTC. Cloudflare rejects a date still in the future there.
    compatibilityDate: "2026-12-10",
    entrypoint,
  },
});
