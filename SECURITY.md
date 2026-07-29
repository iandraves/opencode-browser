# Security Policy

## Supported Version

Security fixes target the current `main` branch and the deployed GitHub Pages build.

## Browser Threat Model

OpenCode Browser TUI is a static application. It has no backend, shell, process execution, host filesystem access, Git runtime, or arbitrary agent network tool. Agent file operations are restricted to a virtual `/workspace` stored as immutable browser blobs in OPFS when available, with IndexedDB fallback. Confined JavaScript and MicroPython run in bounded disposable workers; MicroPython receives only a read-only workspace snapshot and has no browser, JavaScript, package-installation, or network bridge. The human-only `/command` surface can run only a workspace `.py` file or constrained ripgrep search in those disposable read-only workers. It performs no shell expansion, does not resolve programs through `PATH`, and is never advertised as a model tool. The bounded `websearch` tool can call only OpenCode's fixed unauthenticated Exa MCP endpoint; the model cannot supply a URL, headers, or credentials. Exa still receives ordinary connection metadata such as the client IP, browser user agent, and request origin.

Model prompts, attachments, tool results, and API keys are sent directly from the browser to the provider selected by the user. Official provider keys are verified against that provider's model-list API before storage, and only provider-returned IDs with an explicitly supported browser adapter are exposed. Browser agent tools never request interactive permission: a model can send a bounded query directly to the fixed Exa endpoint when `websearch` is available. The query can include information already visible to the model; the instruction not to send prompts, workspace data, or secrets is not a technical confidentiality boundary. Returned search text remains in the local transcript. Confined JavaScript cannot search, and after search content enters a user request, the runtime disables model-initiated JavaScript, Python, mutation, and further search for that request. Prior web-assisted responses and external tool output are omitted from later model context. Provider and search-service availability and data handling are governed by those services. Endpoints must support browser CORS.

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
