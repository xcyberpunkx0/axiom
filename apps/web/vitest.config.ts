import { defineConfig } from "vitest/config";

export default defineConfig({
  // The "@/" alias, as Next reads it.
  resolve: { tsconfigPaths: true },
  test: {
    env: {
      NEXT_PUBLIC_SUPABASE_URL: "http://supabase.test",
      NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: "test-key",
      NEXT_PUBLIC_API_URL: "http://api.test",
    },
  },
});
