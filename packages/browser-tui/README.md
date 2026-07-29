# OpenCode Browser TUI

This package runs the real OpenCode TUI as a static browser application. It uses the existing `packages/tui` Solid component tree with a DOM-backed OpenTUI compatibility renderer and an embedded module Worker runtime. No OpenCode server is required.

## Capabilities

- OpenAI Responses, Anthropic Messages, Gemini, and HTTPS OpenAI-compatible Chat Completions
- Credential-scoped model discovery for OpenAI, Anthropic, and Gemini; models.dev supplies metadata but cannot make a model visible by itself
- Streaming text and provider-native function calls
- One globally serialized provider turn with draining cancellation and ordered endpoint mutations
- A persistent binary-safe virtual workspace rooted at `/workspace`
- Sandboxed `read`, `write`, `edit`, `glob`, `grep`, `list`, `delete`, confined JavaScript, and MicroPython agent tools
- Bounded live `websearch` through OpenCode's fixed unauthenticated Exa MCP transport
- Networkless ripgrep 14.1.1 regular-expression search in a one-shot WASI worker over a read-only workspace snapshot
- MicroPython 1.28 execution in a fresh one-shot worker over a read-only, binary-safe workspace snapshot
- A human-only `/command` surface for workspace Python files and constrained ripgrep searches
- `@file` discovery and file attachment context
- Durable sessions, messages, workspace manifests, TUI state, and encrypted provider credentials in IndexedDB where browser vault persistence is supported
- Durable running/completed/error metadata for each confined JavaScript child tool call
- Folder import and versioned workspace bundle import/export through the TUI command palette
- Exact browser-host local date, time, UTC offset, IANA time zone, and UTC instant in every user request's model context

Open the command palette with `ctrl+p`, then search for `Browser` to find workspace commands. The `/command` shortcut accepts only `python <workspace-file.py> [args...]` and `rg [approved flags] <pattern> [paths...]`. It does not invoke a shell, expand metacharacters, use environment variables, or search `PATH`, and it is never advertised as a model tool. Folder import accepts text and binary files and replaces the current virtual workspace. Workspace bundle wire version 2 stores every file as a base64 `{path,data}` entry, so exports round-trip arbitrary bytes.

Workspace bytes are immutable SHA-256-addressed blobs. New and migrated workspaces use OPFS only after a write/read/enumerate/delete capability probe succeeds; otherwise they use a namespaced blob area in the existing runtime IndexedDB database. Runtime state version 3 records that backend and reopens only the recorded backend on later loads. Recorded OPFS state is hydrated and orphan-collected before its write probe so quota held by stale blobs can be recovered; it never falls back to another backend. The complete blob set is verified before the worker reports ready. All runtime mutations and manifest publication share one serialized rollback boundary, and public state reads are defensive copies.

## Security Model

The application is static, but model requests leave the browser and go directly to the selected provider. Provider endpoints must support browser CORS. Web-search queries go directly to Exa's unauthenticated MCP endpoint, and the resulting text is then included in the local session transcript and subsequent model context. Unauthenticated does not mean anonymous: Exa can receive ordinary connection metadata such as the client IP, browser user agent, and request origin.

- Remote custom endpoints must use HTTPS. Plain HTTP is accepted only for `localhost` and loopback IPv4.
- Provider requests omit browser credentials, reject redirects, and use a no-referrer policy.
- Official provider connections are verified before storage by calling the provider's model-list API with the submitted key. The visible list is restricted to provider-returned model IDs that this browser adapter explicitly supports. OpenAI-compatible model IDs remain an explicit manual choice because that protocol has no universal discovery endpoint.
- Web search accepts only a query and bounded result count, calls only `https://mcp.exa.ai/mcp`, omits credentials and referrers, rejects redirects, enforces a 25-second deadline, and bounds both transport and tool output. Search results are explicitly marked as untrusted external content.
- Browser agent tools never pause for interactive permission prompts. Web search runs directly when the model calls it; a model-authored query can therefore include any prompt or workspace information already visible to that model despite instructions not to send secrets. Do not put sensitive data in a web-search-enabled session if that disclosure risk is unacceptable. The confined JavaScript tool still cannot invoke web search, and the fixed endpoint, query limits, output limits, and post-search lockdown remain enforced.
- A user request may issue at most three web searches and a provider turn may return at most 16 tool calls. After a successful search, only read-only workspace tools remain available until the next user request. Before a later request is sent to the model, the prior web-assisted response and external tool output are replaced with a fixed marker in model context while remaining visible in the local transcript.
- API keys are encrypted with AES-256-GCM. The non-extractable key and ciphertext are stored separately in IndexedDB.
- Non-extractable does not protect against code already executing in this origin. A same-origin script could request decryption through Web Crypto. The CSP therefore permits only same-origin scripts and workers.
- GitHub Pages project sites under one `*.github.io` hostname share an origin. On that shared hostname, provider credentials are intentionally session-only and must be entered again after reload.
- WebKit also keeps provider credentials session-only because cloning its non-extractable vault key into IndexedDB is not reliable. A dedicated custom hostname provides meaningful origin isolation and durable credentials in supported browsers.
- One runtime tab may be open per origin. A second tab fails closed instead of racing IndexedDB state or encryption keys. Browsers without the Web Locks API also fail startup rather than run without writer exclusion.
- Workspace paths are normalized and cannot escape `/workspace`.
- Files are limited to 2 MiB each, 50 MiB of raw workspace bytes total, and 10,000 files. Tool output and search results are bounded.
- Binary files appear in lists and glob results, are skipped by grep, and can be imported, exported, persisted, and fetched byte-for-byte. Text reads and edits reject NUL-containing or invalid UTF-8 files.
- Python is MicroPython rather than CPython. Each call receives a point-in-time `/workspace` snapshot and a fresh interpreter, then the worker is terminated. Browser and JavaScript bridges, sockets, network modules, package installation, stdin, and persistent writes are unavailable. Source and combined output are limited to 64 KiB, execution to 4 seconds, the GC heap to 8 MiB, and Wasm memory to a fixed 64 MiB.
- Model and human-command Python snapshots may omit unsupported paths, path conflicts, or files beyond the interpreter's aggregate metadata limits. Human commands always preserve the requested script. Any omission is reported before script stderr or model-tool output.
- Human commands accept only JSON-style double-quoted tokens, literal unquoted arguments, workspace `.py` paths, and a fixed allowlist of ripgrep flags. They cannot invoke arbitrary binaries, inline Python, shell syntax, network access, or persistent workspace mutation. Runs are globally serialized with model turns and mutations, cancellable, and output-bounded.
- Ripgrep snapshots preserve native glob semantics but may omit unsupported paths or files beyond aggregate guest path-metadata limits. Omissions are reported and mark the result as truncated.
- There is no shell, host filesystem access, arbitrary process execution, arbitrary tool network access, Git runtime, native LSP process, or binary-file editing tool. `websearch` is the only agent network tool and cannot choose its endpoint or request shape. Confined JavaScript, MicroPython, and pinned ripgrep WASI each run inside bounded workers; the native-style guests receive read-only workspace copies and are terminated after one operation.

GitHub Pages cannot set custom response headers. `index.html` includes a CSP meta policy, but response-header-only controls such as `frame-ancestors`, COOP, and COEP require deployment on a host that supports headers.

Production hosting must use HTTPS. Loopback HTTP remains supported for local development because browsers treat it as a secure context. Public HTTPS pages that call a loopback model server may also require the browser's Local Network Access permission in addition to provider CORS headers.

## Development

From this package directory:

```sh
bun run dev
bun typecheck
bun run test
./node_modules/.bin/playwright install chromium firefox webkit
bun run test:e2e -- --project=chromium
bun run test:wasi
bun run build
bun run audit:production
```

The tracked ripgrep artifact is built from commit `4649aa9700619f94cf9c66876e9549d83420e16c` with Rust 1.85.1 and `wasm32-wasip1`. Normal development verifies its length, SHA-256, imports, memory, and table limits without requiring Rust. To reproduce it, install that pinned toolchain and target, then run `bun run build:wasi-ripgrep`. The build remaps source paths and uses ripgrep's locked dependency graph; CI rebuilds the artifact byte-for-byte. Runtime notices are published as `THIRD_PARTY_NOTICES.txt`.

The tracked MicroPython MJS/Wasm pair is built from MicroPython commit `e0e9fbb17ed6fd06bb76e266ae554784c9c80804` with Emscripten 4.0.23. Normal development verifies both hashes and the exact reviewed Wasm imports, exports, fixed memory, and fixed table without requiring Emscripten. Activate that exact Emscripten release and run `bun run build:micropython` to reproduce the artifacts and notices; CI compares all three byte-for-byte.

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
