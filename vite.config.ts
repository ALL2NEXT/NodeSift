import { readFileSync } from "node:fs";
import { defineConfig } from "vite";
import { assembleHtml } from "./scripts/html-fragments.mjs";

const { version } = JSON.parse(readFileSync(new URL("./package.json", import.meta.url), "utf8"));

// 本项目只构建 Tauri 前端应用，不提供独立网页预览入口。
export default defineConfig({
  define: { __APP_VERSION__: JSON.stringify(version) },
  clearScreen: false,
  server: {
    port: 1420,
    strictPort: true,
    watch: { ignored: ["**/src-tauri/**"] },
  },
  plugins: [{
    name: "nodesift-html-fragments",
    transformIndexHtml: { order: "pre", handler: html => assembleHtml(html) },
  }],
});
