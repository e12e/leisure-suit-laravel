/**
 * Pure Browser Source-Pack Bundler & Stored ZIP Writer.
 * Emits portable Source-Pack files (world.lsl, sanitized snapshot.json,
 * manifest.json, .nojekyll, relative ./assets/... binary media, optional
 * SHA-pinned GitHub Actions workflows) and synchronous PKZIP stored bytes.
 * Canonical HTML/CSS rendering lives in Racket (`lsl build --target web`).
 */

const LSL_PAGES_REUSABLE_REF =
  "e12e/leisure-suit-laravel/.github/workflows/lsl-pages.yml@04d987e10bce4554931cf731ba4471851fbbd8652a271179f650692fc0aa43cd";

const DEFAULT_PWA_ICON_SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512" role="img" aria-label="Static LSL Site">
  <rect width="512" height="512" rx="88" fill="#111214"/>
  <rect x="28" y="28" width="456" height="456" rx="68" fill="#18191c" stroke="#ffbe55" stroke-width="18"/>
  <rect x="68" y="88" width="376" height="232" rx="22" fill="#0d0e11" stroke="#60a5fa" stroke-width="12"/>
  <text x="256" y="232" text-anchor="middle" font-family="ui-monospace, Menlo, Consolas, monospace" font-weight="700" font-size="112" fill="#ffbe55">LSL</text>
  <rect x="116" y="360" width="280" height="56" rx="16" fill="#ffbe55"/>
  <text x="256" y="399" text-anchor="middle" font-family="ui-monospace, Menlo, Consolas, monospace" font-weight="700" font-size="34" fill="#1b1206">SOURCE</text>
</svg>
`;

const SECRET_KEY_RE =
  /(?:user_secrets|api[_-]?key|secret|token|password|passphrase|credential|private[_-]?key|githubToken|cloudflareToken|neocitiesKey|BYOK_MASTER_KEY)/i;

const TRANSIENT_SESSION_FLAG_KEYS = new Set([
  "session-user-id",
  "session-handle",
  "session-role",
  "session-auth-enforced",
]);

const SECRET_SCRUB_PATTERNS = [
  [new RegExp("\\bBearer\\s+[A-Za-z0-9._\\-+/=]{8,}", "gi"), "Bearer [REDACTED]"],
  [new RegExp("\\bBasic\\s+[A-Za-z0-9._\\-+/=]{8,}", "gi"), "Basic [REDACTED]"],
  [new RegExp("x-goog-api-key\\s*[:=]\\s*[^\\s,;\"']+", "gi"), "x-goog-api-key=[REDACTED]"],
  [
    /(?:ghp_[A-Za-z0-9_]{12,}|gho_[A-Za-z0-9_]{12,}|ghu_[A-Za-z0-9_]{12,}|ghs_[A-Za-z0-9_]{12,}|github_pat_[A-Za-z0-9_]{12,}|AIza[0-9A-Za-z_-]{16,}|sk-(?:proj-)?[A-Za-z0-9_-]{16,}|BYOK_MASTER_KEY)/g,
    "[REDACTED]",
  ],
];

const HOST_PATH_REGEX = new RegExp("(?:^|[\\s\"'=:(])(?:/Users|/home)/[^\\s\"'<>)]+", "g");
const DATA_IMAGE_URI_RE = /^data:(image\/(?:png|webp|jpeg));base64,([A-Za-z0-9+/=]+)$/i;

function scrubHostAndSecrets(text, knownSecrets = []) {
  let out = String(text ?? "");
  for (const s of knownSecrets) {
    if (typeof s === "string" && s.trim().length >= 6) {
      const trimmed = s.trim();
      out = out.split(trimmed).join("[REDACTED]");
      try {
        const encoded = encodeURIComponent(trimmed);
        if (encoded && encoded !== trimmed) {
          out = out.split(encoded).join("[REDACTED]");
        }
      } catch {
        // Ignore encoding edge cases
      }
    }
  }
  for (const [re, replacement] of SECRET_SCRUB_PATTERNS) {
    out = out.replace(re, replacement);
  }
  out = out.replace(HOST_PATH_REGEX, (m) => {
    const lead = m.startsWith("/") ? "" : m[0];
    return `${lead}[HOST_PATH]`;
  });
  return out;
}

function sanitizeSnapshotValue(val, knownSecrets = [], depth = 0, parentKey = "") {
  if (depth > 24 || val === null || val === undefined) return val;
  if (typeof val === "string") return scrubHostAndSecrets(val, knownSecrets);
  if (typeof val === "number" || typeof val === "boolean") return val;
  if (Array.isArray(val)) {
    return val.map((item) => sanitizeSnapshotValue(item, knownSecrets, depth + 1, parentKey));
  }
  if (typeof val === "object") {
    const out = {};
    for (const [k, v] of Object.entries(val)) {
      if (k === "__proto__" || k === "constructor" || k === "prototype") continue;
      if (SECRET_KEY_RE.test(k)) continue;
      if (parentKey === "flags" && TRANSIENT_SESSION_FLAG_KEYS.has(k)) continue;
      out[k] = sanitizeSnapshotValue(v, knownSecrets, depth + 1, k);
    }
    return out;
  }
  return null;
}

function collectKnownSecrets(options) {
  const secrets = [];
  if (!options || typeof options !== "object") return secrets;
  for (const [k, v] of Object.entries(options)) {
    if (SECRET_KEY_RE.test(k) && typeof v === "string" && v.trim().length >= 6) {
      secrets.push(v.trim());
    }
  }
  return secrets;
}

function extensionForMime(mimeType) {
  const m = String(mimeType || "").toLowerCase();
  if (m === "image/png") return "png";
  if (m === "image/webp") return "webp";
  if (m === "image/jpeg" || m === "image/jpg") return "jpg";
  if (m === "image/svg+xml") return "svg";
  return "bin";
}

function sanitizeAssetSegment(rawId, fallback = "asset") {
  const clean = String(rawId || "")
    .trim()
    .replace(/[^a-zA-Z0-9._-]+/g, "-")
    .replace(/\.{2,}/g, "-")
    .replace(/^\.+|\.+$/g, "")
    .replace(/^-+|-+$/g, "");
  return clean || fallback;
}

function sanitizeCfProjectName(raw) {
  const clean = String(raw || "")
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return clean || "lsl-site";
}

function toUint8Array(raw) {
  if (raw instanceof Uint8Array) return raw;
  if (raw instanceof ArrayBuffer) return new Uint8Array(raw);
  if (ArrayBuffer.isView(raw)) {
    return new Uint8Array(raw.buffer, raw.byteOffset, raw.byteLength);
  }
  return new TextEncoder().encode(String(raw ?? ""));
}

function decodeBase64ToBytes(b64) {
  if (typeof globalThis.Buffer === "function") {
    return new Uint8Array(globalThis.Buffer.from(b64, "base64"));
  }
  const bin = globalThis.atob(b64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i += 1) {
    bytes[i] = bin.charCodeAt(i);
  }
  return bytes;
}

function fnv1a32Hex(bytes) {
  let hash = 0x811c9dc5;
  for (let i = 0; i < bytes.length; i += 1) {
    hash ^= bytes[i];
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash.toString(16).padStart(8, "0");
}

function extractDataImageToBundleAsset(rawDataUrl, files, mediaCache = null) {
  const m = String(rawDataUrl || "").trim().match(DATA_IMAGE_URI_RE);
  if (!m) return "";
  const mimeType = m[1].toLowerCase();
  const b64 = m[2];
  if (mediaCache && mediaCache.has(rawDataUrl)) {
    return mediaCache.get(rawDataUrl);
  }
  let bytes;
  try {
    bytes = decodeBase64ToBytes(b64);
  } catch {
    return "";
  }
  if (!bytes || bytes.byteLength === 0) return "";
  const ext = mimeType === "image/png" ? "png" : mimeType === "image/jpeg" ? "jpg" : "webp";
  const digestHex = fnv1a32Hex(bytes);
  let relPath = `assets/media/${digestHex}.${ext}`;
  let suffix = 2;
  while (Object.hasOwn(files, relPath)) {
    const existing = files[relPath];
    if (
      existing instanceof Uint8Array &&
      existing.byteLength === bytes.byteLength &&
      existing[0] === bytes[0]
    ) {
      break;
    }
    relPath = `assets/media/${digestHex}-${suffix}.${ext}`;
    suffix += 1;
  }
  files[relPath] = bytes;
  if (mediaCache) mediaCache.set(rawDataUrl, relPath);
  return relPath;
}

function normalizeStaticSurface(raw) {
  const norm = String(raw || "").trim().toLowerCase();
  if (!norm) return "";
  if (norm === "web" || norm === "web-only" || norm === "web only") return "web";
  if (norm === "game" || norm === "game-only" || norm === "game only") return "game";
  if (norm === "hybrid" || norm === "studio") return "hybrid";
  return "";
}

function buildGithubPagesWorkflowYaml({ target = "web", interactive = false } = {}) {
  const safeTarget = target === "game" ? "game" : "web";
  const interactiveLine = safeTarget === "web" && interactive ? "\n      interactive: true" : "";
  return `name: Deploy LSL Site to GitHub Pages

on:
  push:
    branches: [main, gh-pages]
  workflow_dispatch:

permissions:
  contents: read
  pages: write
  id-token: write

concurrency:
  group: pages-\${{ github.ref }}
  cancel-in-progress: false

jobs:
  pages:
    uses: ${LSL_PAGES_REUSABLE_REF}
    with:
      world_file: 'world.lsl'
      target: '${safeTarget}'${interactiveLine}
`;
}

function buildCloudflareWorkflowYaml(projectName) {
  const safeName = sanitizeCfProjectName(projectName);
  return `name: Deploy Static LSL Site to Cloudflare

on:
  push:
    branches: [main]
  workflow_dispatch:

permissions:
  contents: read

jobs:
  deploy-cloudflare:
    runs-on: ubuntu-latest
    env:
      CF_SEND_TELEMETRY: "false"
    steps:
      - uses: actions/checkout@d23441a48e516b6c34aea4fa41551a30e30af803
      - uses: actions/setup-node@49933ea5288caeca8642d1e84afbd3f7d6820020
        with:
          node-version: '24'
      - name: Deploy to Cloudflare via cf CLI
        env:
          CLOUDFLARE_API_TOKEN: \${{ secrets.CLOUDFLARE_API_TOKEN }}
          CLOUDFLARE_ACCOUNT_ID: \${{ secrets.CLOUDFLARE_ACCOUNT_ID }}
        run: npx --yes cf@1 deploy . --message "Deploy ${safeName}"
`;
}

function extractMediaFromRecord(item, files, mediaCache) {
  if (!item || typeof item !== "object") return item;
  const props = item.properties && typeof item.properties === "object" ? { ...item.properties } : null;
  if (!props) return item;
  let changed = false;
  for (const mediaKey of ["photo", "avatar", "image"]) {
    const rawVal = props[mediaKey];
    if (typeof rawVal === "string" && DATA_IMAGE_URI_RE.test(rawVal)) {
      const mediaRel = extractDataImageToBundleAsset(rawVal, files, mediaCache);
      if (mediaRel) {
        props[mediaKey] = `./${mediaRel}`;
        changed = true;
      }
    }
  }
  return changed ? { ...item, properties: props } : item;
}

export function compileStaticBundle(options = {}) {
  const opts = options && typeof options === "object" ? options : {};
  const knownSecrets = collectKnownSecrets(opts);
  const scene = opts.scene && typeof opts.scene === "object" ? opts.scene : {};
  const blueprint = opts.blueprint && typeof opts.blueprint === "object" ? opts.blueprint : {};
  const rawSnapshot =
    opts.snapshot && typeof opts.snapshot === "object"
      ? opts.snapshot
      : opts.state && typeof opts.state === "object"
        ? opts.state
        : {};

  const deploySurface =
    normalizeStaticSurface(
      opts.deploySurface || scene.deploySurface || blueprint.deploySurface || rawSnapshot.deploySurface,
    ) || "web";

  const title = scrubHostAndSecrets(
    String(opts.title || opts.siteTitle || scene.title || blueprint.title || rawSnapshot.title || "LSL Site"),
    knownSecrets,
  );
  const subtitle = scrubHostAndSecrets(
    String(opts.subtitle || scene.subtitle || blueprint.subtitle || ""),
    knownSecrets,
  );
  const intro = scrubHostAndSecrets(
    String(opts.intro || scene.intro || blueprint.intro || ""),
    knownSecrets,
  );

  const files = {};
  const mediaCache = new Map();

  // 1. Emit PWA / Source-Pack icon + generated R2 assets
  files["assets/pwa-icon.svg"] = DEFAULT_PWA_ICON_SVG;

  const generatedAssets = Array.isArray(opts.generatedAssets) ? opts.generatedAssets : [];
  for (const asset of generatedAssets) {
    if (!asset || typeof asset !== "object") continue;
    const rawId = String(asset.id || "").trim();
    if (!rawId) continue;
    const safeId = sanitizeAssetSegment(rawId);
    const ext = extensionForMime(asset.mimeType);
    const prefix = safeId.startsWith("generated-") ? "" : "generated-";
    const baseRelPath = `assets/${prefix}${safeId}.${ext}`;
    let relPath = baseRelPath;
    let assetSuffix = 2;
    while (Object.hasOwn(files, relPath)) {
      relPath = `assets/${prefix}${safeId}-${assetSuffix}.${ext}`;
      assetSuffix += 1;
    }
    files[relPath] = toUint8Array(asset.bytes || new Uint8Array(0));
  }

  // Extract inline data:image/... heroImageUrl if present
  let extractedHeroRel = "";
  const rawHeroUrl = String(opts.heroImageUrl || rawSnapshot.heroImageUrl || "").trim();
  if (DATA_IMAGE_URI_RE.test(rawHeroUrl)) {
    const rel = extractDataImageToBundleAsset(rawHeroUrl, files, mediaCache);
    if (rel) extractedHeroRel = `./${rel}`;
  }

  // 2. Public-only draft and locked-room filtering + media extraction for snapshot.json
  const publicOnly = Boolean(opts.publicOnly);
  const sitemap = opts.sitemap && typeof opts.sitemap === "object" ? opts.sitemap : null;
  const lockedRoomIds = new Set(
    (Array.isArray(sitemap?.rooms) ? sitemap.rooms : [])
      .filter((r) => r?.locked === true && r?.id)
      .map((r) => String(r.id)),
  );
  const isPublicBundleItem = (item) => {
    if (!item || typeof item !== "object") return false;
    if (!publicOnly) return true;
    const pubVal = item.properties?.published ?? item.props?.published;
    if (pubVal === false) return false;
    if (pubVal === true) return true;
    if (item.roomId && lockedRoomIds.has(String(item.roomId))) return false;
    return true;
  };

  const baseThings = Array.isArray(rawSnapshot.things)
    ? rawSnapshot.things
    : Array.isArray(scene.allThings)
      ? scene.allThings
      : Array.isArray(scene.things)
        ? scene.things
        : [];
  const processedThings = baseThings
    .filter(isPublicBundleItem)
    .map((item) => extractMediaFromRecord(item, files, mediaCache));

  const processedAllThings = Array.isArray(rawSnapshot.allThings)
    ? rawSnapshot.allThings
        .filter(isPublicBundleItem)
        .map((item) => extractMediaFromRecord(item, files, mediaCache))
    : undefined;

  const processedInventory = Array.isArray(rawSnapshot.inventory)
    ? rawSnapshot.inventory
        .filter(isPublicBundleItem)
        .map((item) => extractMediaFromRecord(item, files, mediaCache))
    : undefined;

  let snapshotForOutput = {
    ...rawSnapshot,
    things: processedThings,
    ...(processedAllThings ? { allThings: processedAllThings } : {}),
    ...(processedInventory ? { inventory: processedInventory } : {}),
    ...(extractedHeroRel ? { heroImageUrl: extractedHeroRel } : {}),
  };

  if (publicOnly) {
    const visibleIds = new Set(processedThings.map((t) => String(t?.id || "")));
    const cleanRevs = {};
    if (rawSnapshot.revisions && typeof rawSnapshot.revisions === "object") {
      for (const [k, v] of Object.entries(rawSnapshot.revisions)) {
        if (visibleIds.has(k)) cleanRevs[k] = v;
      }
    }
    snapshotForOutput = {
      ...snapshotForOutput,
      revisions: cleanRevs,
      log: [],
    };
  }

  // 3. Emit Source-Pack manifest.json, .nojekyll, sanitized snapshot.json, and world.lsl
  const manifestObj = {
    id: "./",
    name: title,
    short_name: title.slice(0, 12) || "LSL",
    description: subtitle || intro || "Portable #lang lsl Source-Pack.",
    start_url: "./",
    scope: "./",
    display: "standalone",
    background_color: "#111214",
    theme_color: "#111214",
    deploySurface,
    icons: [
      {
        src: "./assets/pwa-icon.svg",
        sizes: "any",
        type: "image/svg+xml",
        purpose: "any",
      },
    ],
  };

  files[".nojekyll"] = "";
  files["manifest.json"] = `${JSON.stringify(manifestObj, null, 2)}\n`;
  files["snapshot.json"] = `${JSON.stringify(sanitizeSnapshotValue(snapshotForOutput, knownSecrets), null, 2)}\n`;

  if (!publicOnly || opts.includeLslSource === true) {
    const rawLsl =
      typeof opts.lslSource === "string" && opts.lslSource
        ? opts.lslSource
        : typeof blueprint.lslSource === "string" && blueprint.lslSource
          ? blueprint.lslSource
          : typeof rawSnapshot.lslSource === "string" && rawSnapshot.lslSource
            ? rawSnapshot.lslSource
            : `Title is "${title.replace(/"/g, "'")}".\n`;
    files["world.lsl"] = scrubHostAndSecrets(rawLsl, knownSecrets);
  }

  // 4. Optional SHA-pinned GitHub Actions workflows
  if (opts.includeWorkflows === true) {
    files[".github/workflows/pages.yml"] = buildGithubPagesWorkflowYaml({
      target: deploySurface === "game" ? "game" : "web",
      interactive: Boolean(opts.interactive),
    });
  }
  if (opts.includeCloudflareWorkflow === true) {
    files[".github/workflows/deploy-cloudflare.yml"] = buildCloudflareWorkflowYaml(
      opts.cloudflareProjectName || opts.slug || opts.worldId || title,
    );
  }

  return { files, manifest: manifestObj };
}

export const buildStaticBundle = compileStaticBundle;
export const createStaticBundle = compileStaticBundle;
export default compileStaticBundle;

// ---------------------------------------------------------------------------
// Synchronous Stored ZIP (PKZIP) Archive Writer for Zero-Key Browser Export
// ---------------------------------------------------------------------------

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i += 1) {
    let c = i;
    for (let j = 0; j < 8; j += 1) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[i] = c >>> 0;
  }
  return table;
})();

function crc32(bytes) {
  let c = 0xffffffff;
  for (let i = 0; i < bytes.length; i += 1) {
    c = CRC_TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

export function createStoredZipBytes(filesObj) {
  const encoder = new TextEncoder();
  const entries =
    filesObj instanceof Map ? Array.from(filesObj.entries()) : Object.entries(filesObj || {});

  const localParts = [];
  const centralParts = [];
  let offset = 0;

  for (const [rawName, rawContent] of entries) {
    const cleanName = String(rawName || "").replace(/^\/+/, "");
    if (!cleanName || cleanName.includes("..")) continue;
    const nameBytes = encoder.encode(cleanName);
    const dataBytes = toUint8Array(rawContent);
    const sum = crc32(dataBytes);
    const size = dataBytes.byteLength;

    const localHeader = new Uint8Array(30 + nameBytes.byteLength);
    const ldv = new DataView(localHeader.buffer);
    ldv.setUint32(0, 0x04034b50, true);
    ldv.setUint16(4, 20, true);
    ldv.setUint16(6, 0x0800, true); // UTF-8 flag
    ldv.setUint16(8, 0, true); // store (no compression)
    ldv.setUint16(10, 0, true);
    ldv.setUint16(12, 0x5421, true);
    ldv.setUint32(14, sum, true);
    ldv.setUint32(18, size, true);
    ldv.setUint32(22, size, true);
    ldv.setUint16(26, nameBytes.byteLength, true);
    ldv.setUint16(28, 0, true);
    localHeader.set(nameBytes, 30);

    localParts.push(localHeader, dataBytes);

    const centralHeader = new Uint8Array(46 + nameBytes.byteLength);
    const cdv = new DataView(centralHeader.buffer);
    cdv.setUint32(0, 0x02014b50, true);
    cdv.setUint16(4, 20, true);
    cdv.setUint16(6, 20, true);
    cdv.setUint16(8, 0x0800, true);
    cdv.setUint16(10, 0, true);
    cdv.setUint16(12, 0, true);
    cdv.setUint16(14, 0x5421, true);
    cdv.setUint32(16, sum, true);
    cdv.setUint32(20, size, true);
    cdv.setUint32(24, size, true);
    cdv.setUint16(28, nameBytes.byteLength, true);
    cdv.setUint16(30, 0, true);
    cdv.setUint16(32, 0, true);
    cdv.setUint16(34, 0, true);
    cdv.setUint16(36, 0, true);
    cdv.setUint32(38, 0, true);
    cdv.setUint32(42, offset, true);
    centralHeader.set(nameBytes, 46);

    centralParts.push(centralHeader);
    offset += localHeader.byteLength + dataBytes.byteLength;
  }

  const centralSize = centralParts.reduce((acc, part) => acc + part.byteLength, 0);
  const eocd = new Uint8Array(22);
  const edv = new DataView(eocd.buffer);
  edv.setUint32(0, 0x06054b50, true);
  edv.setUint16(4, 0, true);
  edv.setUint16(6, 0, true);
  edv.setUint16(8, centralParts.length, true);
  edv.setUint16(10, centralParts.length, true);
  edv.setUint32(12, centralSize, true);
  edv.setUint32(16, offset, true);
  edv.setUint16(20, 0, true);

  const totalLen = offset + centralSize + eocd.byteLength;
  const out = new Uint8Array(totalLen);
  let cursor = 0;
  for (const part of localParts) {
    out.set(part, cursor);
    cursor += part.byteLength;
  }
  for (const part of centralParts) {
    out.set(part, cursor);
    cursor += part.byteLength;
  }
  out.set(eocd, cursor);
  return out;
}
