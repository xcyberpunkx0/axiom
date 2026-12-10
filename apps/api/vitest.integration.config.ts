import { defineConfig } from "vitest/config";

// Real network calls to Supabase: kept out of `pnpm test` and CI.
export default defineConfig({
  test: {
    include: ["src/**/*.integration.ts"],
    testTimeout: 30_000,
    hookTimeout: 60_000,
  },
});
