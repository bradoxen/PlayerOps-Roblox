import path from "node:path";
import { fileURLToPath } from "node:url";

const projectDir = path.dirname(fileURLToPath(import.meta.url));

/** @type {import('next').NextConfig} */
const nextConfig = {
  webpack: (config) => {
    // The ESM build of libsodium-wrappers imports a ./libsodium.mjs file the
    // package does not ship; bundle the self-contained CJS build instead.
    // vitest.config.ts applies the same alias for tests.
    config.resolve.alias["libsodium-wrappers$"] = path.resolve(
      projectDir,
      "node_modules/libsodium-wrappers/dist/modules/libsodium-wrappers.js"
    );
    return config;
  },
};

export default nextConfig;
