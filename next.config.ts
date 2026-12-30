import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  output: "standalone",
  // Do not ship a build with unresolved TypeScript errors.
  reactStrictMode: false,
};

export default nextConfig;
