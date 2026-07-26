# Contributing

OpenCode Browser TUI is an independent browser adaptation of [OpenCode](https://github.com/anomalyco/opencode). Keep changes focused on the static browser runtime, the DOM-backed OpenTUI renderer, or the platform boundaries shared with `packages/tui`.

## Setup

Install the Bun version declared in `package.json`, then install dependencies from the repository root:

```sh
bun install --frozen-lockfile
```

Run browser checks from `packages/browser-tui`:

```sh
bun typecheck
bun test
./node_modules/.bin/playwright install chromium firefox webkit
bun run test:e2e
bun run build
```

Run shared TUI checks from `packages/tui`:

```sh
bun typecheck
bun test
```

Tests must not be run from the repository root.

## Pull Requests

- Explain the user-visible behavior and why the change belongs in the browser adaptation.
- Add focused unit or cross-browser coverage for behavior changes.
- Preserve native TUI behavior unless the change intentionally updates a shared contract.
- Include screenshots for renderer or layout changes.
- Do not commit API keys, provider payloads, workspace data, generated Playwright reports, or build output.
- Keep static hosting, browser CORS, and the no-backend security model intact.

Changes that apply generally to OpenCode rather than this browser adaptation should be proposed to the [upstream repository](https://github.com/anomalyco/opencode).

## Security

Do not open a public issue for a vulnerability. Follow [`SECURITY.md`](SECURITY.md) instead.
