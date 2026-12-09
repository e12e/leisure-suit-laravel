#!/usr/bin/env node
/**
 * Precompute the HMAC-SHA256 `email_lookup` digest for SUPER_ADMIN_EMAIL_HASHES
 * so self-hosters never need to place plaintext email addresses in git or cloudflare.config.ts.
 *
 * Usage:
 *   EMAIL_HASH_PEPPER=... node scripts/hash_admin_email.mjs --email <admin-address>
 *   BYOK_MASTER_KEY=... node scripts/hash_admin_email.mjs <admin-address>
 */

import { computeEmailLookup, normalizeEmail } from "../adapters/edge/cloudflare/src/edge/email.js";

function parseArgs(argv) {
  let email = "";
  let pepper =
    process.env.EMAIL_HASH_PEPPER ||
    process.env.BYOK_MASTER_KEY ||
    process.env.VAULT_MASTER_KEY ||
    process.env.CHALLENGE_SIGNING_SECRET ||
    "";

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--email" && i + 1 < argv.length) {
      email = argv[i + 1];
      i += 1;
    } else if (arg === "--pepper" && i + 1 < argv.length) {
      pepper = argv[i + 1];
      i += 1;
    } else if (!arg.startsWith("-") && !email) {
      email = arg;
    }
  }
  return { email, pepper };
}

const { email, pepper } = parseArgs(process.argv.slice(2));
const normalized = normalizeEmail(email);

if (!normalized) {
  console.error("Usage: node scripts/hash_admin_email.mjs --email <valid-email> [--pepper <secret>]");
  process.exit(1);
}

if (!String(pepper).trim()) {
  console.error(
    "Missing secret pepper. Set EMAIL_HASH_PEPPER, BYOK_MASTER_KEY, VAULT_MASTER_KEY, or pass --pepper.",
  );
  process.exit(1);
}

const lookupHash = await computeEmailLookup(normalized, {
  EMAIL_HASH_PEPPER: String(pepper).trim(),
});

console.log(lookupHash);
