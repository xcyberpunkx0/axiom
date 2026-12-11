import { defineConfig } from "tsup";

export default defineConfig({
  entry: ["src/server.ts", "src/worker.ts"],
  format: ["esm"],
  target: "node24",
  platform: "node",
  clean: true,
  sourcemap: true,
  // contracts ships TypeScript source, so it must be compiled into the bundle.
  noExternal: ["@axiom/contracts"],
});
