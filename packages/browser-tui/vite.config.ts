import { fileURLToPath, URL } from "node:url"
import { defineConfig } from "vite"
import solid from "vite-plugin-solid"

const source = (value: string) => fileURLToPath(new URL(value, import.meta.url))

export default defineConfig(({ command }) => ({
  base: process.env.OPENCODE_BROWSER_TUI_BASE ?? "./",
  plugins: [
    solid({
      dev: false,
      hot: false,
      solid: {
        generate: "universal",
        moduleName: "@opentui/solid",
      },
    }),
    {
      name: "browser-tui-csp",
      transformIndexHtml(html) {
        if (command !== "build") return html
        return html.replace("style-src 'self' 'unsafe-inline'", "style-src 'self'")
      },
    },
  ],
  optimizeDeps: {
    exclude: [
      "@opencode-ai/tui",
      "@opentui/core",
      "@opentui/keymap",
      "@opentui/solid",
      "opentui-spinner",
      "solid-js",
      "solid-js/store",
      "solid-js/web",
    ],
  },
  resolve: {
    dedupe: ["@opentui/core", "@opentui/solid", "solid-js"],
    alias: [
      { find: /^@opentui\/core\/testing$/, replacement: source("./src/renderer/testing.ts") },
      { find: /^@opentui\/core$/, replacement: source("./src/renderer/core-next.ts") },
      { find: /^@opentui\/solid$/, replacement: source("./node_modules/@opentui/solid/index.js") },
      { find: /^opentui-spinner\/solid$/, replacement: source("./src/renderer/spinner.ts") },
      {
        find: /^solid-js\/dist\/solid\.js$/,
        replacement: source(
          command === "serve" ? "./node_modules/solid-js/dist/dev.js" : "./node_modules/solid-js/dist/solid.js",
        ),
      },
      {
        find: /^solid-js\/store$/,
        replacement: source(
          command === "serve"
            ? "./node_modules/solid-js/store/dist/dev.js"
            : "./node_modules/solid-js/store/dist/store.js",
        ),
      },
      {
        find: /^solid-js$/,
        replacement: source(
          command === "serve" ? "./node_modules/solid-js/dist/dev.js" : "./node_modules/solid-js/dist/solid.js",
        ),
      },
      { find: /^node:path$/, replacement: source("./node_modules/path-browserify/index.js") },
      { find: /^path$/, replacement: source("./node_modules/path-browserify/index.js") },
    ],
  },
  build: {
    target: "esnext",
    sourcemap: true,
    chunkSizeWarningLimit: 750,
    rollupOptions: {
      output: {
        manualChunks(id) {
          const path = id.replaceAll("\\", "/")
          if (path.includes("/yoga-layout/")) return "yoga"
          if (path.includes("/marked/") || path.includes("/diff/")) return "rich-text"
          if (path.includes("/@opentui+keymap@") || path.includes("/@opentui/keymap/")) return "keymap"
          if (path.includes("/solid-js/") || path.includes("/@opentui/solid/")) return "solid"
        },
      },
    },
  },
}))
