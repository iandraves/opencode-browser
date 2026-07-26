# Security Policy

## Supported Version

Security fixes target the current `main` branch and the deployed GitHub Pages build.

## Browser Threat Model

OpenCode Browser TUI is a static application. It has no backend, shell, process execution, host filesystem access, Git runtime, or arbitrary agent network tool. Agent file operations are restricted to a virtual `/workspace` stored in IndexedDB.

Model prompts, attachments, tool results, and API keys are sent directly from the browser to the provider selected by the user. Provider availability and data handling are governed by that provider. Endpoints must support browser CORS.

Provider credentials are encrypted at rest where durable browser storage is supported. The encryption key and ciphertext live in the same browser origin, so this protects against accidental disclosure rather than code already executing on that origin. GitHub Pages project sites share a `github.io` origin and WebKit does not reliably persist the non-extractable vault key; credentials are session-only in those environments.

The content security policy permits only same-origin scripts and workers, but GitHub Pages cannot set response-header-only controls such as `frame-ancestors`, COOP, or COEP. A dedicated hostname on a host that supports security headers provides stronger origin isolation.

## Reporting A Vulnerability

Report vulnerabilities privately through [GitHub Security Advisories](https://github.com/iandraves/opencode-browser/security/advisories/new). Include the affected browser, a minimal reproduction, the expected impact, and sanitized diagnostics. Never include a real provider API key or private workspace content.

For vulnerabilities in upstream OpenCode outside the browser runtime, report them to [anomalyco/opencode](https://github.com/anomalyco/opencode/security/advisories/new).

## Out Of Scope

- A provider rejecting browser requests or omitting CORS headers
- Provider-side retention, billing, account, or model behavior
- Code intentionally executed through browser developer tools on the application origin
- Data exposure after a user installs a malicious browser extension with access to the site
