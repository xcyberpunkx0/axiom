import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // contracts ships TypeScript source.
  transpilePackages: ["@axiom/contracts"],
};

export default nextConfig;
