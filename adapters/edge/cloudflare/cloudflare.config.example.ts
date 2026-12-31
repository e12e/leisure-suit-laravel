// Self-hosting template for deploying Leisure Suit Laravel Edge on your own
// Cloudflare account (Free plan compatible). Copy to `cloudflare.config.ts`,
// create your own D1 database + R2 bucket via `cf`, and replace the placeholders below.

import { bindings, defineConfig, triggers } from "cf/config";

export default defineConfig({
  worker: {
    name: "my-lsl-edge",
    entrypoint: "./src/worker.js",
    compatibilityDate: "2025-04-01",
    compatibilityFlags: ["nodejs_compat"],

    // Keep *.workers.dev enabled only until your Custom Domain + WAF rules are live,
    // then set workersDev: false and attach your domain so callers cannot bypass your zone WAF.
    // workersDev: false,
    // domains: ["lsl.example.com"],

    assets: {
      runWorkerFirst: ["/api/*", "/u/*", "/assets/voice/*", "/shop", "/shop/*"],
    },
    triggers: [
      triggers.scheduled({
        schedule: "15 * * * *",
      }),
    ],
    env: {
      ASSETS: bindings.assets(),
      DB: bindings.d1({
        name: "my-lsl-edge-db",
        id: "REPLACE_WITH_YOUR_D1_DATABASE_ID",
      }),
      SITE_ASSETS: bindings.r2({
        name: "my-lsl-site-assets",
      }),
      SPONSOR_URL: bindings.text(""),
      // Explicit WebAuthn Relying Party binding (recommended for production domains):
      // WEBAUTHN_RP_ID: bindings.text("lsl.example.com"),
      // WEBAUTHN_ORIGIN: bindings.text("https://lsl.example.com"),
      // Comma-separated bootstrap admin handles (case-insensitive):
      // ADMIN_HANDLES: bindings.text("alice,bob"),
      // Super-admin handles and/or precomputed salted-pepper email lookup hashes:
      // (Prefer `cf workers secrets update SUPER_ADMIN_EMAILS --worker my-lsl-edge` rather than putting plaintext emails in cloudflare.config.ts.)
      // SUPER_ADMIN_HANDLES: bindings.text("alice"),
      // SUPER_ADMIN_EMAIL_HASHES: bindings.text(""),
      // Email verification & pluggable provider (resend | postmark | mailgun | brevo | webhook | console):
      // EMAIL_VERIFICATION_REQUIRED: bindings.text("true"),
      // EMAIL_PROVIDER: bindings.text("resend"),
      // EMAIL_FROM: bindings.text("My App <auth@lsl.example.com>"),
      // ALLOW_CONSOLE_EMAIL: bindings.text("true"), // opt-in local dev mode when no provider API key is set
      // Optional R2/D1 safety quotas (defaults keep free tier bounded at $0/month):
      // MAX_GLOBAL_ASSETS_BYTES: bindings.text("2147483648"),
      // MAX_USER_ASSETS_BYTES: bindings.text("26214400"),
      // MAX_SITE_ASSETS_BYTES: bindings.text("15728640"),
      // MAX_SITE_ASSETS_COUNT: bindings.text("50"),
      // MAX_TOTAL_USERS: bindings.text("200"),
      // MAX_ACTIVE_CHALLENGES: bindings.text("1000"),
      // MAX_USER_SITES: bindings.text("20"),
    },
  },
});
