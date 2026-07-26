# OpenCode Browser TUI

This package runs the real OpenCode TUI as a static browser application. It uses the existing `packages/tui` Solid component tree with a DOM-backed OpenTUI compatibility renderer and an embedded module Worker runtime. No OpenCode server is required.

## Capabilities

- OpenAI Responses, Anthropic Messages, Gemini, and HTTPS OpenAI-compatible Chat Completions
- Streaming text and provider-native function calls
- A persistent virtual workspace rooted at `/workspace`
- Sandboxed `read`, `write`, `edit`, `glob`, `grep`, `list`, and `delete` agent tools
- `@file` discovery and file attachment context
- Durable sessions, messages, workspace files, TUI state, and encrypted provider credentials in IndexedDB where browser vault persistence is supported
- Folder import and versioned workspace bundle import/export through the TUI command palette

Open the command palette with `ctrl+p`, then search for `Browser` to find workspace commands. Folder import accepts UTF-8 text files and replaces the current virtual workspace.

## Security Model

The application is static, but model requests leave the browser and go directly to the selected provider. Provider endpoints must support browser CORS.

- Remote custom endpoints must use HTTPS. Plain HTTP is accepted only for `localhost` and loopback IPv4.
- Provider requests omit browser credentials, reject redirects, and use a no-referrer policy.
- API keys are encrypted with AES-256-GCM. The non-extractable key and ciphertext are stored separately in IndexedDB.
- Non-extractable does not protect against code already executing in this origin. A same-origin script could request decryption through Web Crypto. The CSP therefore permits only same-origin scripts and workers.
- GitHub Pages project sites under one `*.github.io` hostname share an origin. On that shared hostname, provider credentials are intentionally session-only and must be entered again after reload.
- WebKit also keeps provider credentials session-only because cloning its non-extractable vault key into IndexedDB is not reliable. A dedicated custom hostname provides meaningful origin isolation and durable credentials in supported browsers.
- One runtime tab may be open per origin. A second tab fails closed instead of racing IndexedDB state or encryption keys.
- Workspace paths are normalized and cannot escape `/workspace`.
- Files are limited to 2 MiB each, 50 MiB total, and 10,000 files. Tool output and search results are bounded.
- There is no shell, process execution, host filesystem access, arbitrary tool network access, Git runtime, or binary-file editing.

GitHub Pages cannot set custom response headers. `index.html` includes a CSP meta policy, but response-header-only controls such as `frame-ancestors`, COOP, and COEP require deployment on a host that supports headers.

Production hosting must use HTTPS. Loopback HTTP remains supported for local development because browsers treat it as a secure context. Public HTTPS pages that call a loopback model server may also require the browser's Local Network Access permission in addition to provider CORS headers.

## Development

From this package directory:

```sh
bun run dev
bun typecheck
bun test
./node_modules/.bin/playwright install chromium firefox webkit
bun run test:e2e -- --project=chromium
bun run build
```

The production base defaults to relative URLs. Set `OPENCODE_BROWSER_TUI_BASE` when deploying below a fixed path:

```sh
OPENCODE_BROWSER_TUI_BASE=/repository-name/ bun run build
```

The output is written to `dist/` and can be hosted as static files. The development server permits Vite's inline style injection; production builds remove that CSP exception.

## GitHub Pages

The `Browser TUI` workflow verifies all three Playwright engines, builds the minified static artifact, and deploys pushes from `main`. Before the first deployment, enable GitHub Pages in the repository settings and select GitHub Actions as the source. Configure a dedicated custom domain if provider credentials should persist across reloads; the default shared `github.io` origin uses session-only credentials.

## Browser Support

CI covers the Chromium, Firefox, and WebKit engines. Current Chrome/Edge, Firefox, and Safari are the intended browsers, but branded Edge and Safari still require release validation on their native platforms. The runtime does not require `SharedArrayBuffer`. Folder import uses a directory file input; workspace bundle import/export is the portable fallback.

Provider behavior still depends on each provider's CORS policy. A provider that rejects browser-origin requests requires a user-controlled CORS proxy or a different compatible endpoint; this package intentionally does not ship a credential-bearing backend.
