# OpenCode Browser TUI

[![Browser TUI](https://github.com/iandraves/opencode-browser/actions/workflows/browser-tui.yml/badge.svg)](https://github.com/iandraves/opencode-browser/actions/workflows/browser-tui.yml)

The real OpenCode terminal UI, adapted to run as a static browser application. It reuses the upstream `packages/tui` Solid component tree with a DOM-backed OpenTUI renderer, an embedded Worker runtime, and a persistent virtual workspace. No OpenCode server is required.

[Launch OpenCode Browser TUI](https://iandraves.github.io/opencode-browser/)

> [!IMPORTANT]
> This is an independent project based on [anomalyco/opencode](https://github.com/anomalyco/opencode). It is not built by or affiliated with the OpenCode team.

![OpenCode Browser TUI](packages/browser-tui/e2e/visual.pw.ts-snapshots/connected-home-chromium.png)

## Capabilities

- OpenAI Responses, Anthropic Messages, Gemini, and HTTPS OpenAI-compatible Chat Completions
- Credential-scoped official-provider model discovery instead of an unverified static model list
- Streaming text and provider-native function calls
- Sandboxed workspace tools, confined JavaScript, and one-shot MicroPython 1.28 execution
- Human-only read-only commands for workspace Python files and constrained ripgrep searches
- A persistent virtual workspace rooted at `/workspace`
- Durable sessions, messages, files, UI state, and encrypted provider credentials where browser vault persistence is supported
- Folder import and versioned workspace bundle import/export
- Chromium, Firefox, WebKit, mobile viewport, and terminal-cell geometry coverage

## Security And Limits

Model requests go directly from the browser to the selected provider. The provider endpoint must support browser CORS; this project intentionally does not ship a credential-bearing proxy.

The browser runtime has no shell, process execution, host filesystem access, Git runtime, arbitrary tool network access, or binary-file editing. The human-only `/command` surface accepts only workspace `.py` files and constrained ripgrep searches; it is not advertised to the model. MicroPython and ripgrep run in bounded disposable workers over read-only workspace snapshots. Its bounded `websearch` tool calls only OpenCode's fixed unauthenticated Exa MCP endpoint. GitHub Pages project sites share a `github.io` origin, so provider credentials are session-only on that fallback deployment. WebKit also keeps credentials session-only because it cannot reliably persist the non-extractable vault key. The dedicated `bookstate.ai` hostname provides meaningful origin isolation and durable credentials in supported browsers.

See [`packages/browser-tui/README.md`](packages/browser-tui/README.md) for the complete capability, security, and browser-support details.

## Development

Install dependencies from the repository root:

```sh
bun install --frozen-lockfile
```

Then work from `packages/browser-tui`:

```sh
bun run dev
bun typecheck
bun test
./node_modules/.bin/playwright install chromium firefox webkit
bun run test:e2e
bun run build
```

Shared TUI changes are verified from `packages/tui` with `bun typecheck` and `bun test`.

## Attribution

This repository preserves the history and license of [OpenCode](https://github.com/anomalyco/opencode), which is released under the MIT License. Browser-specific implementation lives primarily in `packages/browser-tui`, with platform boundaries extracted into `packages/tui`.
