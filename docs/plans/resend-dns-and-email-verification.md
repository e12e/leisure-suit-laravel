# Plan: Configure Cloudflare DNS for Resend & Verify Live Email Auth

## Current State (Observed)
- Cloudflare Workers secrets `BYOK_MASTER_KEY`, `RESEND_API_KEY`, and `SUPER_ADMIN_EMAILS` are set on `leisure-suit-laravel-edge`.
- `GET https://lsl.updraft.work/api/auth/me` reports `emailVerificationRequired: true` and `emailProviderConfigured: true`.
- `adapters/edge/cloudflare/wrangler.toml` sets `EMAIL_FROM = "Leisure Suit Laravel <auth@lsl.updraft.work>"` and `SUPER_ADMIN_HANDLES = "e12e"`.
- No Resend DKIM, SPF, MX, or DMARC DNS records are published yet on `lsl.updraft.work` or `updraft.work`.

## Steps

### 1. Gather Exact DNS Values from Resend
In the Resend dashboard (**Domains -> Add Domain -> `lsl.updraft.work`** — or **`updraft.work`**):
- Copy the exact DNS records provided by Resend:
  1. **DKIM (`TXT`):** `resend._domainkey.lsl` (or `resend._domainkey` if using apex `updraft.work`) -> value `p=...`
  2. **SPF (`TXT`):** `send.lsl` (or `send` if using apex) -> `v=spf1 include:amazonses.com ~all`
  3. **Bounce MX (`MX`):** `send.lsl` (or `send` if using apex) -> `feedback-smtp.<region>.amazonses.com` (priority `10`)
  4. **Optional DMARC (`TXT`):** `_dmarc.lsl` (or `_dmarc`) -> `v=DMARC1; p=none;`

Note: If automatic **Configure DNS via Cloudflare** in Resend is used, verify the created records below instead of recreating duplicates.

### 2. Add Records in Cloudflare DNS (`updraft.work` zone)
Add the DKIM TXT, SPF TXT, Bounce MX, and DMARC TXT records in Cloudflare DNS (proxied status **DNS only / grey cloud** for all mail records) via Cloudflare Dashboard or Cloudflare API (`CLOUDFLARE_API_TOKEN` with `Zone:DNS:Edit`, never committed to git).

### 3. Verify DNS Propagation & Resend Domain Status
Run non-chained DNS lookups:
```text
dig +short TXT resend._domainkey.lsl.updraft.work
dig +short TXT send.lsl.updraft.work
dig +short MX send.lsl.updraft.work
dig +short TXT _dmarc.lsl.updraft.work
```
Then click **Verify DNS Records** in Resend (**Domains -> `lsl.updraft.work`**) and confirm status reaches **Verified**.

### 4. End-to-End Live Email & Super-Admin Verification
1. Open `https://lsl.updraft.work/`, open **Passkey Sign In**, enter handle `e12e` and your pre-registered email address, and click **Register Passkey**.
2. Confirm delivery of the email from `Leisure Suit Laravel <auth@lsl.updraft.work>` containing both the 6-digit code and clickable magic link.
3. Complete email verification (6-digit code or magic link) and enroll a passkey.
4. Confirm the account summary shows role `super_admin` + `email verified`, save the 8 backup recovery codes, and click **Refresh Global Panel** in the **Global Super-Admin** section (`GET /api/admin/overview`, `/api/admin/users`, `/api/admin/sites`).
5. Optionally test **Lost your passkey? -> Send Email Recovery Link** using email alone to verify passwordless recovery delivery.

### 5. Follow-Up Auth Dialog UI Fix (Implemented)
- Added `novalidate` to `<form id="auth-form">` and `autocapitalize="none"`, `autocorrect="off"`, `spellcheck="false"` on `#auth-email` in `adapters/browser/web/index.html` so custom JS validation always runs instead of native `type="email"` silently blocking submit and leaving stale handle errors visible.
- Cleared `#auth-dialog-status` on `input` events across auth dialog inputs (`#auth-handle`, `#auth-display-name`, `#auth-email`, `#auth-email-code`, `#auth-recovery-email`, `#auth-recovery-handle`, `#auth-recovery-email-code`, `#auth-recovery-code`) and passed `email` explicitly from `dialogForm` submit in `adapters/browser/web/auth.js`.
- Bumped Service Worker cache names to `lsl-shell-v5` / `lsl-pages-v5` in `adapters/browser/web/sw.js` and added unit test coverage in `tests/unit/email-auth-admin.test.mjs`.
- Reset the orphaned pre-email-auth `e12e` user row (`0` passkeys, `0` sites, `NULL` `email_hash`) via `python3 scripts/reset_edge_passkeys.py --mode full-reset --remote --confirm` to allow fresh email-verified registration.
