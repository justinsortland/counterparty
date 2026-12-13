import type { NextConfig } from "next";
import path from "node:path"
import { PHASE_DEVELOPMENT_SERVER, PHASE_PRODUCTION_SERVER } from "next/constants";
import { assertLocalEnvironment } from "./lib/safety/environment";

const nextConfig: NextConfig = {
  turbopack: {
    root: path.resolve(__dirname),
  },
  experimental: {
    serverActions: {
      bodySizeLimit: "10mb",
    },
  },
};

// Builds never connect to anything, so only serving is checked.
export default function config(phase: string): NextConfig {
  if (phase === PHASE_DEVELOPMENT_SERVER) assertLocalEnvironment("next dev");
  if (phase === PHASE_PRODUCTION_SERVER) assertLocalEnvironment("next start");
  return nextConfig;
}
