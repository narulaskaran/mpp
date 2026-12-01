import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // Leave optional mppx integrations out of Next's server bundle.
  serverExternalPackages: ["mppx"],
};

export default nextConfig;
