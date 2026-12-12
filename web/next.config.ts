import type { NextConfig } from "next";
import { ClientModuleInventoryPlugin } from "./scripts/license/client-module-inventory-plugin.mjs";

const nextConfig: NextConfig = {
  output: "export",
  typescript: { tsconfigPath: "tsconfig.build.json" },
  images: { unoptimized: true },
  webpack(config, { dev, isServer }) {
    if (!dev && !isServer) {
      config.plugins ??= [];
      config.plugins.push(new ClientModuleInventoryPlugin());
    }
    return config;
  },
};

export default nextConfig;
