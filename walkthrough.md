# Security Summary

**Reviewed Files**: 22
**Issues Resolved**: 7

### Issues Resolved
| Area | File | Line | What Was Happening | Impact | Status | How It Was Fixed |
|---|---|---|---|---|---|---|
| Unsanitized HTML in Chat | `components/ChatMessage.tsx` | 49 | Chat message markdown segments outside fenced code blocks were inserted via `dangerouslySetInnerHTML` without HTML escaping first. | High | Fixed | Escaped all HTML entities before applying safe markdown tags and validated uploaded image data URLs. |
| Live Preview Sandbox Escape | `components/nexto-code/LivePreviewPane.tsx` | 150 | Preview iframe combined `allow-scripts` with `allow-same-origin` and accepted `postMessage` console events without checking `event.source`. | High | Fixed | Removed `allow-same-origin` from the sandbox attribute, enforced `event.source` matching, and escaped `</style>` / HTML breaks in `utils/codePreviewBuilder.ts`. |
| Hardcoded Session Key Fallback | `server/cryptoSession.ts` | 3 | A static fallback encryption string was hardcoded in source code when environment secrets were not configured. | High | Fixed | Replaced the static string with a per-boot `crypto.randomBytes(32)` key and domain-separated HMAC purpose keys. |
| Unprotected AI, Voice & Code APIs | `server/app.ts`, `server/codeAgentRoutes.ts`, `server.ts` | 83 | AI streaming, voice TTS/transcription, coding agent, and `/api/live` WebSocket routes accepted unattested cross-site/bot traffic without origin locks or rate limits. | High | Fixed | Added HMAC-signed client attestation (`nexto_client_seal`), strict same-origin and `Sec-Fetch-Site` enforcement, sliding-window rate limits, WebSocket origin/seal validation, and strict payload size caps. |
| Wildcard `*.vercel.app` & `postMessage('*')` Trust | `App.tsx`, `server/nextAuthRoutes.ts`, `server/githubRoutes.ts`, `components/nexto-code/GitHubPanelModal.tsx`, `components/NextLoginModal.tsx` | 59 | Any arbitrary `*.vercel.app` clone could iframe, trigger OAuth redirects, or intercept auth `postMessage` events sent with wildcard `'*'`. | High | Fixed | Replaced wildcard subdomain matching with exact host allowlists, stored verified opener origins inside signed OAuth state, and bound `postMessage` calls to exact verified target origins. |
| Missing Anti-Clone Headers & Exposed Source Maps | `vercel.json`, `vite.config.ts`, `server/securityMiddleware.ts`, `utils/clientSecurity.ts` | 1 | Production lacked `Content-Security-Policy` (`frame-ancestors`), `X-Content-Type-Options`, `HSTS`, source-map stripping, and runtime domain locking. | Medium | Fixed | Added production HTTP security headers + strict `frame-ancestors`, disabled Vite production source maps (`sourcemap: false`), and added runtime authorized-host enforcement in `App.tsx`. |
| Vulnerable Direct Build Package | `package.json` | 32 | Installed `vite` (`6.4.1`) carried known path-traversal and dev WebSocket advisories (`<=6.4.3`). | High | Fixed | Upgraded `vite` to `^7.0.0` (resolving all direct `vite` security advisories). |

### Safeguards Verified
| Area | File | How It's Protected |
|---|---|---|
| API Keys & Secrets | `server/app.ts`, `server/nextAuthRoutes.ts`, `server/githubRoutes.ts` | `GEMINI_API_KEY`, `NEXT_SSO_SECRET`, and `GITHUB_CLIENT_SECRET` are read strictly on the server via `process.env` and never bundled into client code. |
| Encrypted OAuth & SSO Sessions | `server/cryptoSession.ts`, `server/nextAuthRoutes.ts` | GitHub tokens and Next SSO user sessions are sealed with AES-256-GCM authenticated encryption and stored in `HttpOnly; Secure; SameSite=None; Partitioned` cookies or sealed server tokens. |
| Coding Agent Path Confinement | `server/codeAgentRoutes.ts`, `utils/zipTransfer.ts` | File write/read/patch/ZIP paths normalize slashes, strip leading `/`, and reject null bytes or `..` directory traversal segments. |
| GitHub Input Validation | `server/githubRoutes.ts` | Owner, repository, and branch names are strictly matched against character allowlist regexes (`GITHUB_OWNER_RE`, `GITHUB_REPO_RE`, `GITHUB_BRANCH_RE`). |
| Stored Browser State | `App.tsx`, `utils/clientSecurity.ts`, `components/nexto-code/NextoCodeIDE.tsx` | Saved chat history, custom emotes, brightness settings, and IDE workspace files loaded from `localStorage` are validated and bounded before rendering. |

---

## PoC Verification

### 1. Unsanitized HTML / Script Injection in Chat Messages
#### Summary
| Field | Value |
|---|---|
| Issue Type | Unsanitized HTML Rendering |
| Impact | High |
| Affected File | `components/ChatMessage.tsx:41` |
| Test Scenario | Rendered message payload containing `<img src=x onerror=alert(1)>` outside backtick code fences |

#### How It Was Fixed
`formatContent` now passes every non-code segment through `escapeHtml()` before applying `<strong>`, inline `<code>`, and `<br />` replacements, and user images pass `isSafeImageDataUrl()`.

#### Step-by-Step Trace
| Step | What Happens in the Code | Outcome |
|---|---|---|
| 1 | Payload `<img src=x onerror=alert(1)>` enters `formatContent` in `components/ChatMessage.tsx:41` | Split into text segment |
| 2 | Reaches `escapeHtml(segment)` at `components/ChatMessage.tsx:49` | Converted to `&lt;img src=x onerror=alert(1)&gt;` |
| 3 | Rendered via `dangerouslySetInnerHTML` at `components/ChatMessage.tsx:119` | **Handled Safely** — renders literal text, no DOM element or script executes |

#### Conclusion
**Fix Verified** - Raw HTML tags and inline event handlers in chat replies or restored chat history are neutralized into harmless text entities.

---

### 2. Live Preview Iframe Privilege Escalation & Console Spoofing
#### Summary
| Field | Value |
|---|---|
| Issue Type | Over-Permissive Iframe Sandbox & Unverified PostMessage Source |
| Impact | High |
| Affected File | `components/nexto-code/LivePreviewPane.tsx:32, 150` |
| Test Scenario | Sandboxed preview code attempting `window.parent.document` / `localStorage` access or spoofing `NEXTO_PREVIEW_CONSOLE` error messages |

#### How It Was Fixed
Removed `allow-same-origin` from the preview iframe's `sandbox` attribute so previewed code executes in an opaque origin, and enforced `event.source === iframeRef.current?.contentWindow` in the parent listener.

#### Step-by-Step Trace
| Step | What Happens in the Code | Outcome |
|---|---|---|
| 1 | Untrusted JS runs inside preview `<iframe srcDoc={srcDoc}>` | Isolated in opaque null origin |
| 2 | Attempt to read `window.parent.localStorage` or call `/api/auth/me` with credentials | Blocked by browser same-origin sandbox without `allow-same-origin` |
| 3 | External popup sends fake `{ type: 'NEXTO_PREVIEW_CONSOLE' }` to parent | Rejected at `components/nexto-code/LivePreviewPane.tsx:32` (`event.source` mismatch) |

#### Conclusion
**Fix Verified** - Untrusted code inside Nexto Code's live preview cannot access parent cookies, storage, DOM, or authenticated APIs.

---

### 3. Cross-Origin & Unattested Bot Requests to Paid AI / Code Endpoints
#### Summary
| Field | Value |
|---|---|
| Issue Type | Missing Origin Enforcement, Client Attestation & Rate Limiting |
| Impact | High |
| Affected File | `server/app.ts:91`, `server/codeAgentRoutes.ts:154`, `server/securityMiddleware.ts:281`, `server.ts:30` |
| Test Scenario | Direct `POST /api/chat/stream` or `POST /api/code/agent` without `nexto_client_seal` or with `Origin: https://evil-mod.vercel.app` |

#### How It Was Fixed
Protected `/api/chat/stream`, `/api/voice/*`, `/api/code/*`, `/api/github/*`, and WebSocket `/api/live` with `requireClientAttestation`, strict host-matching origin checks, `Sec-Fetch-Site: cross-site` rejection, and sliding-window IP rate limiters.

#### Step-by-Step Trace
| Step | What Happens in the Code | Outcome |
|---|---|---|
| 1 | Forged `POST /api/chat/stream` with `Origin: https://evil-mod.vercel.app` hits `requireClientAttestation` | Enters middleware at `server/securityMiddleware.ts:281` |
| 2 | `isSameRequestOrigin(req)` compares `Origin` host against server host | Returns `false` (`evil-mod.vercel.app` != server host) |
| 3 | Unattested direct request omits `nexto_client_seal` cookie and `X-Nexto-Seal` header | Responds `HTTP 403` before reaching Gemini SDK |

#### Conclusion
**Fix Verified** - External modded clones and unattested API scripts are blocked with `403 Forbidden` before consuming server AI quota.

---

### 4. Arbitrary `*.vercel.app` Clone Impersonation & Wildcard `postMessage('*')`
#### Summary
| Field | Value |
|---|---|
| Issue Type | Overly Broad Origin Allowlist & Wildcard PostMessage Target |
| Impact | High |
| Affected File | `App.tsx:66`, `server/nextAuthRoutes.ts:352`, `server/githubRoutes.ts:139` |
| Test Scenario | Hostile `https://evil-clone.vercel.app` framing Nexto or initiating GitHub/Next OAuth callbacks |

#### How It Was Fixed
Removed `.endsWith('.vercel.app')` wildcards across server and client allowlists in favor of exact host checks (`nexto-done.vercel.app`, `next-nexto.vercel.app`, `VERCEL_URL`, `APP_URL`, and `nexto-done-*` preview prefix), bound OAuth `openerOrigin` inside HMAC-signed state, added strict `CSP frame-ancestors`, and enforced `isAuthorizedRuntimeHost()` in `App.tsx`.

#### Step-by-Step Trace
| Step | What Happens in the Code | Outcome |
|---|---|---|
| 1 | `https://evil-clone.vercel.app` attempts to iframe `https://nexto-done.vercel.app` | Browser enforces `Content-Security-Policy: frame-ancestors 'self' https://next-nexto.vercel.app` |
| 2 | Attack site sends `postMessage` or requests `/api/auth/next/session` with forged origin | Rejected by `isAllowedOriginStrictly` / `isSameRequestOrigin` (`403`) |
| 3 | Cloned client bundle runs on unauthorized domain | Blocked on boot by `isAuthorizedRuntimeHost()` in `App.tsx:737` |

#### Conclusion
**Fix Verified** - Unauthorized domains and `*.vercel.app` clones cannot embed, intercept OAuth tokens from, or execute Nexto AI's UI or backend.
