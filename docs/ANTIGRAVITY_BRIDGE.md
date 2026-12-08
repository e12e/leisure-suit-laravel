# Google Antigravity Bridge and MCP Integration

This document describes how to connect Google Antigravity and local Python SDK scripts to Leisure Suit Laravel, and why `#vault-dialog` does not expose a static Antigravity API key field.

---

## 1. Why There Is No Antigravity API Key Box in `#vault-dialog`

`#vault-dialog` (`adapters/browser/web/auth/vault.js` and `adapters/edge/cloudflare/src/edge/vault.js`) only stores secrets that the Cloudflare Edge Worker can forward over allowlisted server-side HTTPS requests (`ALLOWED_UPSTREAM_HOSTS` in `adapters/edge/cloudflare/src/edge/security.js`):

| Vault Provider ID | Purpose | Allowlisted Upstream Host |
| --- | --- | --- |
| `gemini` | Google AI Studio / Gemini chat, drafts, images, TTS | `generativelanguage.googleapis.com` |
| `openrouter` | OpenRouter chat and draft completions | `openrouter.ai` |
| `github_pages` | Static site deployment | `api.github.com` |
| `cloudflare_pages` | Static site deployment | `api.cloudflare.com` |
| `neocities` | Static site deployment | `neocities.org` |

Google Antigravity does not provide a public outbound REST API key for a stateless Cloudflare Worker to call. Instead, Antigravity runs locally as an agentic client and connects inbound to Leisure Suit Laravel over Model Context Protocol (MCP) endpoints or stdio.

---

## 2. Connecting Antigravity via MCP Endpoints

Leisure Suit Laravel exposes JSON-RPC 2.0 MCP servers (`protocolVersion: "2024-11-05"`) in three modes:

1. **Local Stdio Bridge (`scripts/mcp_stdio_server.mjs`)**
   - Offline bundle mode (runs directly against `dist/js-entry.js`):
     ```json
     {
       "mcpServers": {
         "leisure-suit-laravel": {
           "command": "node",
           "args": ["scripts/mcp_stdio_server.mjs", "--world", "leftys-bar"]
         }
       }
     }
     ```
   - Remote HTTP proxy mode (forwards stdio JSON-RPC to an Edge or self-hosted endpoint):
     ```json
     {
       "mcpServers": {
         "leisure-suit-laravel-remote": {
           "command": "node",
           "args": [
             "scripts/mcp_stdio_server.mjs",
             "--url",
             "https://your-host.example/api/mcp"
           ],
           "env": {
             "LSL_MCP_TOKEN": "lsl_mcp_replace_with_token"
           }
         }
       }
     }
     ```
2. **Main Project HTTP MCP (`POST /api/mcp`)**
   - Served by both the Cloudflare Edge Worker (`adapters/edge/cloudflare/src/mcp/main-tools.js`) and the native Racket HTTP server (`adapters/server/http.rkt`).
   - Exposes `list_worlds`, `get_world_scene`, `inspect_lsl_spec`, `compile_lsl_spec`, `search_world`, `run_world_command`, and `run_world_action`.
3. **Per-Site HTTP MCP (`POST /u/:handle/:slug/mcp`)**
   - Served by the Cloudflare Edge Worker (`adapters/edge/cloudflare/src/mcp/site-tools.js`) for any published user site.
   - Exposes `get_site_overview`, `list_rooms`, `get_room_scene`, `list_records`, `get_record_revisions`, `list_backlinks`, `search_site`, `get_lsl_spec`, `run_action`, and `create_record`.

### Provisioning an MCP Bearer Token

- On Cloudflare Edge deployments, sign in with a passkey, open the Account dialog, and create a revocable SHA-256-hashed token via `POST /api/mcp/tokens`. Pass it as `Authorization: Bearer <token>` (or `LSL_MCP_TOKEN` for `scripts/mcp_stdio_server.mjs`).
- On self-hosted native Racket servers (`adapters/server/main.rkt`), pass `--admin-token <token>` (or `LSL_ADMIN_TOKEN`) and supply `Authorization: Bearer <token>` on mutating MCP calls.

---

## 3. Connecting via Local Google Antigravity Python SDK (`scripts/`)

Local Python automation scripts placed in `scripts/` (or executed externally with `google-antigravity` / standard Python MCP clients) should interact with Leisure Suit Laravel through one of two deterministic paths:

1. **Subprocess Stdio (`scripts/mcp_stdio_server.mjs`):**
   - Spawn `node scripts/mcp_stdio_server.mjs` (local `dist/js-entry.js` or `--url https://your-host.example/u/<handle>/<slug>/mcp`) as the MCP transport.
   - Call `get_world_scene` or `get_room_scene` to read the active `vocabulary` (`verbs`, `visible-things`, `inventory`, `exits`, `kinds`).
   - Translate user intent into `run_world_action` / `run_action` or `run_world_command`.
2. **Direct HTTP JSON-RPC 2.0 (`POST /api/mcp` or `POST /u/:handle/:slug/mcp`):**
   - Send JSON-RPC `initialize`, `tools/list`, and `tools/call` requests with `Content-Type: application/json` and `Authorization: Bearer <LSL_MCP_TOKEN>`.
   - Inspect `result.structuredContent` for deterministic rulebook outcomes (`ok`, `status`, `messages`, `diffs`, `scene`).

---

## 4. Security and Translator-Only Boundary

- All natural-language interpretation performed by Antigravity, Edge BYOK (`POST /api/ai/chat-turn`), Browser Gemini Nano, or local loopback Ollama remains advisory only.
- Authoritative state changes, access checks (`401`/`403`), and `Before`/`Check`/`Carry out` rulebooks execute strictly inside `#lang lsl` (`core/actions.rkt` and `core/rulebooks.rkt`), never via generated SQL or direct state mutation.
