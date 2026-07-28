import { fileURLToPath, URL } from "node:url"
import { defineConfig } from "vite"
import solid from "vite-plugin-solid"

const source = (value: string) => fileURLToPath(new URL(value, import.meta.url))
const wasiSmokeTest = process.env.VITE_OPENCODE_WASI_SMOKE_TEST === "1"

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
    // Vite's scanner does not follow the lazy mount or worker URL entry edges.
    entries: [
      "index.html",
      "src/mount.tsx",
      "src/runtime/runtime.worker.ts",
      "src/runtime/javascript.worker.ts",
      "src/runtime/python.worker.ts",
      "src/runtime/wasi.worker.ts",
    ],
    // The shared TUI stays unbundled, so its bare dependencies must cross that scan boundary explicitly.
    include: [
      "@opencode-ai/tui > fuzzysort",
      "@opencode-ai/tui > remeda",
      "@opencode-ai/tui > strip-ansi",
      "node:path",
      "path",
    ],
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
      {
        find: /^\.\/runtime\/wasi-test-entry$/,
        replacement: source(
          wasiSmokeTest ? "./src/runtime/wasi-test-entry.ts" : "./src/runtime/wasi-test-disabled.ts",
        ),
      },
      {
        find: /^\.\/wasi-modules$/,
        replacement: source(
          wasiSmokeTest ? "./src/runtime/wasi-modules-test.ts" : "./src/runtime/wasi-modules.ts",
        ),
      },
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
  worker: {
    format: "es",
  },
  build: {
    target: "esnext",
    sourcemap: true,
    assetsInlineLimit(filePath) {
      if (filePath.endsWith(".wasm")) return false
    },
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
