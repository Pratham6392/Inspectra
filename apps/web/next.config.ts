import type { NextConfig } from "next";

const config: NextConfig = {
  // Internal workspace packages ship TypeScript source; Next compiles them.
  transpilePackages: [
    "@inspectra/auth",
    "@inspectra/config",
    "@inspectra/core",
    "@inspectra/db",
    "@inspectra/evals",
    "@inspectra/judges",
    "@inspectra/llm",
    "@inspectra/patterns",
    "@inspectra/queue",
    "@inspectra/storage",
  ],
};

export default config;
