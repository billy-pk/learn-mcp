import { cloudflareTest } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vitest/config";

// Run the tests inside the Workers runtime, configured by cloudflare.config.ts.
export default defineConfig({
  plugins: [cloudflareTest({ config: true })],
});
