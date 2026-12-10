import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // contracts ships TypeScript source.
  transpilePackages: ["@axiom/contracts"],
  // Stop next dev/build from writing a managed AGENTS.md; agent guidance lives in the root CLAUDE.md.
  agentRules: false,
  experimental: {
    agentUpgrade: false,
  },
};

export default nextConfig;
