import { defineConfig } from "vite";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const webRoot = resolve(dirname(fileURLToPath(import.meta.url)), "../..");

export default defineConfig({
  publicDir: resolve(webRoot, "public"),
  resolve: {
    alias: {
      "@": resolve(webRoot, "src"),
    },
  },
});
