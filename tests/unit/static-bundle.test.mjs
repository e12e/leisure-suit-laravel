import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, "../..");

const JS_ABS_RE =
  /(?:from\s+|import\s*\(\s*|(?:src|href)\s*=\s*)["']\/(?!\/)[^"']*["']|url\(\s*["']?\/(?!\/)[^)"']*["']?\)|["']\/(?:assets|js|css|style\.css|app\.js|stage\.js|modes\.js|map\.js|auth\.js|js-entry\.js|transport\.js|storage\.js|speech\.js|manifest\.json|index\.html)[^"']*["']/;

function makeSampleInput(overrides = {}) {
  return {
    worldId: "sample-gazette",
    title: "Sample Gazette",
    siteTitle: "Sample Gazette",
    subtitle: "Portable Hypertext Press",
    intro: "Welcome to Sample Gazette.",
    slug: "sample-gazette",
    lslSource: 'Title is "Sample Gazette".\nNewsroom is a room.\n',
    includeWorkflows: false,
    includeCloudflareWorkflow: false,
    generatedAssets: [
      {
        id: "newsroom-plate-01",
        mimeType: "image/png",
        bytes: Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
      },
    ],
    snapshot: {
      worldId: "sample-gazette",
      title: "Sample Gazette",
      currentRoom: "newsroom",
      things: [
        {
          id: "lead-story",
          kind: "article",
          name: "Lead Story",
          roomId: "newsroom",
          isContent: true,
          description: "Front-page dispatch.",
          properties: {
            title: "Portable Gazette",
            slug: "portable-gazette",
            body: "# Gazette\n\nRead [[darkroom-notes|Darkroom Notes]] and [[missing-page|Draft Link]].",
          },
        },
        {
          id: "darkroom-notes",
          kind: "article",
          name: "Darkroom Notes",
          roomId: "darkroom",
          isContent: true,
          description: "Notes on print development.",
          properties: {
            title: "Darkroom Notes",
            slug: "darkroom-notes",
            body: "## Safelight\n\nBack to [[portable-gazette|Portable Gazette]].",
          },
        },
      ],
      relations: {},
      flags: { authenticated: false },
    },
    scene: {
      title: "Sample Gazette",
      subtitle: "Portable Hypertext Press",
      intro: "Welcome to Sample Gazette.",
      room: {
        id: "newsroom",
        name: "Newsroom",
        route: "/newsroom",
        backdrop: "asset:newsroom-plate-01",
      },
      allThings: [
        {
          id: "lead-story",
          kind: "article",
          name: "Lead Story",
          roomId: "newsroom",
          isContent: true,
          description: "Front-page dispatch.",
          properties: {
            title: "Portable Gazette",
            slug: "portable-gazette",
            body: "# Gazette\n\nRead [[darkroom-notes|Darkroom Notes]] and [[missing-page|Draft Link]].",
          },
        },
        {
          id: "darkroom-notes",
          kind: "article",
          name: "Darkroom Notes",
          roomId: "darkroom",
          isContent: true,
          description: "Notes on print development.",
          properties: {
            title: "Darkroom Notes",
            slug: "darkroom-notes",
            body: "## Safelight\n\nBack to [[portable-gazette|Portable Gazette]].",
          },
        },
      ],
    },
    ...overrides,
  };
}

function asText(val) {
  if (typeof val === "string") return val;
  if (val instanceof Uint8Array || ArrayBuffer.isView(val)) {
    return new TextDecoder().decode(val);
  }
  return String(val ?? "");
}

test("static-bundle.js is browser-pure, free of HTML emitters and JS_ABS_RE literals, and returns Source-Pack synchronously", async () => {
  const bundlePath = path.join(repoRoot, "adapters/browser/web/static-bundle.js");
  assert.equal(fs.existsSync(bundlePath), true, "Expected adapters/browser/web/static-bundle.js");
  const src = fs.readFileSync(bundlePath, "utf8");
  assert.equal(/node:(?:fs|path|child_process|crypto)/.test(src), false, "Must not import node:*");
  assert.equal(JS_ABS_RE.test(src), false, "static-bundle.js source must pass build_browser JS_ABS_RE");
  assert.equal(src.includes("js-entry.js"), false, "Must not import js-entry.js");

  for (const retired of [
    "baseCssText",
    "renderWikiDesignStaticHtml",
    "buildWikiDesignStaticCss",
    "compileStandardWebStaticBundle",
    "buildStandardWebCss",
    "buildStaticTalContext",
  ]) {
    assert.equal(src.includes(retired), false, `Retired HTML/CSS emitter still present: ${retired}`);
  }

  const mod = await import("../../adapters/browser/web/static-bundle.js");
  const compileFn = mod.compileStaticBundle || mod.buildStaticBundle || mod.default;
  assert.equal(typeof compileFn, "function");
  assert.equal(typeof mod.buildStaticBundle, "function");
  assert.equal(typeof mod.createStoredZipBytes, "function");

  const out = compileFn(makeSampleInput());
  assert.equal(typeof out?.then, "undefined", "compileStaticBundle must return synchronously");
  assert.ok(out && typeof out.files === "object" && out.manifest && typeof out.manifest === "object");

  const files = out.files;
  for (const required of [
    "manifest.json",
    ".nojekyll",
    "snapshot.json",
    "world.lsl",
    "assets/pwa-icon.svg",
  ]) {
    assert.ok(Object.hasOwn(files, required), `Missing emitted Source-Pack file: ${required}`);
  }
  assert.equal(Object.hasOwn(files, "index.html"), false, "Source-Pack must not emit hand-coded index.html");
  assert.equal(Object.hasOwn(files, "p/portable-gazette.html"), false, "Source-Pack must not emit hand-coded subpages");
  assert.equal(Object.hasOwn(files, ".github/workflows/pages.yml"), false);
  assert.equal(Object.hasOwn(files, ".github/workflows/deploy-cloudflare.yml"), false);

  const assetKey = Object.keys(files).find((k) => k.startsWith("assets/") && k.includes("newsroom-plate-01"));
  assert.ok(assetKey, "Expected generated asset under assets/");
  assert.ok(files[assetKey] instanceof Uint8Array);
  assert.deepEqual(
    Array.from(files[assetKey]),
    [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a],
  );
});

test("static-bundle emits strictly ./-relative Source-Pack manifest/assets and canonical TAL/METAL renders relative subpages", async () => {
  const { compileStaticBundle } = await import("../../adapters/browser/web/static-bundle.js");
  const { buildTalMetalContext, renderSiteWithTalMetal } = await import("../../dist/js-entry.js");
  const input = makeSampleInput();
  const { files } = compileStaticBundle(input);

  for (const rel of Object.keys(files)) {
    assert.equal(rel.startsWith("/"), false, `Key must be relative: ${rel}`);
    assert.equal(rel.includes(".."), false, `Key must not contain ..: ${rel}`);
  }

  const manifest = JSON.parse(asText(files["manifest.json"]));
  assert.equal(manifest.start_url, "./");
  assert.equal(manifest.scope, "./");
  assert.equal(manifest.id, "./");
  assert.ok(manifest.icons.every((ic) => typeof ic.src === "string" && ic.src.startsWith("./")));

  const homeData = buildTalMetalContext({
    title: input.title,
    subtitle: input.subtitle,
    intro: input.intro,
    things: input.scene.allThings,
    allThings: input.scene.allThings,
    staticMode: true,
    isHome: true,
  });
  const indexHtml = renderSiteWithTalMetal({
    designKey: "corporate-wiki",
    templateName: "wiki-handbook",
    layoutName: homeData.layoutName,
    context: homeData.context,
  });
  assert.match(indexHtml, /href=["']\.\/p\/portable-gazette\.html["']/);
  assert.equal(indexHtml.includes("/u/"), false);
  assert.equal(indexHtml.includes("## "), false);
  assert.equal(indexHtml.includes("[["), false);

  const pageData = buildTalMetalContext({
    title: input.title,
    subtitle: input.subtitle,
    intro: input.intro,
    things: input.scene.allThings,
    allThings: input.scene.allThings,
    record: input.scene.allThings[0],
    staticMode: true,
    isHome: false,
  });
  const pageHtml = renderSiteWithTalMetal({
    designKey: "corporate-wiki",
    templateName: "wiki-handbook",
    layoutName: pageData.layoutName,
    context: pageData.context,
  });
  assert.match(pageHtml, /href=["']\.\/darkroom-notes\.html["']/);
  assert.match(pageHtml, /href=["']\.\.\/index\.html["']/);
  assert.equal(pageHtml.includes('href="#wiki/'), false);
  assert.equal(pageHtml.includes("/u/"), false);
});

test("static-bundle scrubs secrets/host-paths in Source-Pack and canonical TAL/METAL escapes XSS", async () => {
  const { compileStaticBundle } = await import("../../adapters/browser/web/static-bundle.js");
  const { buildTalMetalContext, renderSiteWithTalMetal } = await import("../../dist/js-entry.js");
  const fakeGemini = "AIza" + "SyFakeUnitSecret123456789012345678901";
  const fakeGh = "ghp_" + "FakeUnitGhToken12345678901234567";
  const input = makeSampleInput({
    apiKey: fakeGemini,
    githubToken: fakeGh,
  });
  input.snapshot.user_secrets = { gemini: fakeGemini };
  input.snapshot.hostDir = "/" + "Users/e12e/secret-dir";
  input.scene.allThings[0].properties.title = '<script>alert("xss")</script> Gazette';
  input.scene.allThings[0].properties.body =
    'Hello <img src=x onerror="alert(1)"> [bad](javascript:alert(1)).';
  input.snapshot.things[0].properties = { ...input.scene.allThings[0].properties };

  const { files } = compileStaticBundle(input);
  for (const [rel, val] of Object.entries(files)) {
    const txt = asText(val);
    assert.equal(txt.includes(fakeGemini), false, `${rel} leaked apiKey`);
    assert.equal(txt.includes(fakeGh), false, `${rel} leaked githubToken`);
    assert.equal(txt.includes("user_secrets"), false, `${rel} leaked user_secrets`);
    assert.equal(txt.includes("/" + "Users/e12e"), false, `${rel} leaked host path`);
  }

  const pageData = buildTalMetalContext({
    title: input.title,
    things: input.scene.allThings,
    allThings: input.scene.allThings,
    record: input.scene.allThings[0],
    staticMode: true,
    isHome: false,
  });
  const pageHtml = renderSiteWithTalMetal({
    designKey: "corporate-wiki",
    templateName: "wiki-handbook",
    layoutName: pageData.layoutName,
    context: pageData.context,
  });
  assert.equal(pageHtml.includes("<script>alert"), false);
  assert.equal(/<img\b/i.test(pageHtml), false);
  assert.equal(/href=["']javascript:/i.test(pageHtml), false);
});

test("static-bundle emits SHA-pinned workflows only when requested and builds valid stored ZIP bytes", async () => {
  const { compileStaticBundle, createStoredZipBytes } = await import(
    "../../adapters/browser/web/static-bundle.js"
  );

  const { files } = compileStaticBundle(
    makeSampleInput({
      includeWorkflows: true,
      includeCloudflareWorkflow: true,
      cloudflareProjectName: "my_bad..project! 1",
    }),
  );

  const pagesYml = asText(files[".github/workflows/pages.yml"]);
  const cfYml = asText(files[".github/workflows/deploy-cloudflare.yml"]);
  assert.ok(pagesYml.includes("permissions:"), "pages.yml needs explicit permissions");
  assert.ok(cfYml.includes("permissions:"), "deploy-cloudflare.yml needs explicit permissions");
  assert.equal(/\b(?:write-all|read-all)\b/i.test(pagesYml + cfYml), false);
  assert.ok(pagesYml.includes("lsl-pages.yml@"), "pages.yml must reference reusable lsl-pages.yml");

  for (const wf of [pagesYml, cfYml]) {
    const uses = [...wf.matchAll(/uses:\s*([^\s#]+)/g)].map((m) => m[1]);
    assert.ok(uses.length >= 1);
    for (const u of uses) {
      assert.match(u, /@(?:[0-9a-f]{40}|[0-9a-f]{64})$/, `Must be SHA pinned: ${u}`);
    }
  }
  assert.ok(cfYml.includes("actions/setup-node@49933ea5288caeca8642d1e84afbd3f7d6820020"));
  assert.ok(cfYml.includes("CLOUDFLARE_API_TOKEN"));
  assert.ok(cfYml.includes("CLOUDFLARE_ACCOUNT_ID"));
  assert.equal(cfYml.includes(".."), false, "Project name in workflow must be sanitized");

  const zipBytes = createStoredZipBytes(files);
  assert.ok(zipBytes instanceof Uint8Array);
  assert.ok(zipBytes.byteLength > 200);
  assert.equal(zipBytes[0], 0x50);
  assert.equal(zipBytes[1], 0x4b);
  assert.equal(zipBytes[2], 0x03);
  assert.equal(zipBytes[3], 0x04);
  const tailStr = Buffer.from(zipBytes.slice(-30)).toString("latin1");
  assert.ok(tailStr.includes("PK\x05\x06"), "Expected EOCD signature in stored zip");
});

function readStoredZipEntries(zipBytes) {
  const entries = new Map();
  const dv = new DataView(zipBytes.buffer, zipBytes.byteOffset, zipBytes.byteLength);
  let cursor = 0;
  while (cursor + 30 <= zipBytes.byteLength && dv.getUint32(cursor, true) === 0x04034b50) {
    const compSize = dv.getUint32(cursor + 18, true);
    const nameLen = dv.getUint16(cursor + 26, true);
    const extraLen = dv.getUint16(cursor + 28, true);
    const nameStart = cursor + 30;
    const dataStart = nameStart + nameLen + extraLen;
    const name = new TextDecoder().decode(zipBytes.subarray(nameStart, nameStart + nameLen));
    const data = zipBytes.slice(dataStart, dataStart + compSize);
    entries.set(name, data);
    cursor = dataStart + compSize;
  }
  return entries;
}

test("PATH-02: generatedAssets with interior .. collapse safely and survive createStoredZipBytes", async () => {
  const { compileStaticBundle, createStoredZipBytes } = await import(
    "../../adapters/browser/web/static-bundle.js"
  );
  const { files } = compileStaticBundle(
    makeSampleInput({
      generatedAssets: [
        { id: "foo/../bar", mimeType: "image/png", bytes: new Uint8Array([1]) },
        { id: "foo..bar", mimeType: "image/png", bytes: new Uint8Array([2]) },
      ],
    }),
  );

  const assetKeys = Object.keys(files).filter((k) => k.startsWith("assets/generated-"));
  assert.equal(assetKeys.length, 2, `Expected 2 emitted generatedAssets, got ${JSON.stringify(assetKeys)}`);
  for (const key of Object.keys(files)) {
    assert.equal(key.includes(".."), false, `Bundle key must not contain '..': ${key}`);
  }

  const zipBytes = createStoredZipBytes(files);
  const zipEntries = readStoredZipEntries(zipBytes);
  for (const key of assetKeys) {
    assert.ok(zipEntries.has(key), `ZIP archive dropped generatedAsset key: ${key}`);
    assert.deepEqual(Array.from(zipEntries.get(key)), Array.from(files[key]));
  }
});

test("SECRET-02: secondary snapshot paths (room.name, rec.kind, rec.description) scrub secrets and host paths", async () => {
  const { compileStaticBundle } = await import("../../adapters/browser/web/static-bundle.js");
  const fakeGemini = "AIza" + "SySecondaryLeakCheck12345678901234567";
  const fakeOpenAi = "sk-proj-" + "SecondaryLeakCheck1234567890123456";
  const macPath = "/" + "Users/eve/private-project";
  const linuxPath = "/" + "home/eve/secret-notes";

  const srcRec = {
    id: "src-page",
    kind: `article ${fakeOpenAi}`,
    name: "Source Page",
    roomId: "newsroom",
    isContent: true,
    description: `Fallback desc ${fakeGemini} at ${macPath}`,
    properties: {
      title: `Source Title ${fakeOpenAi} ${linuxPath}`,
      slug: "src-page",
      body: "   ",
    },
  };

  const input = makeSampleInput({
    apiKey: fakeGemini,
  });
  input.snapshot.room = { name: `Newsroom ${fakeGemini} ${macPath}` };
  input.snapshot.things = [srcRec];

  const { files } = compileStaticBundle(input);
  for (const rel of ["snapshot.json", "world.lsl", "manifest.json"]) {
    const txt = asText(files[rel]);
    assert.equal(txt.includes(fakeGemini), false, `${rel} leaked AIza secret`);
    assert.equal(txt.includes(fakeOpenAi), false, `${rel} leaked sk-proj- secret`);
    assert.equal(txt.includes(macPath), false, `${rel} leaked ${"/" + "Users/"} path`);
    assert.equal(txt.includes(linuxPath), false, `${rel} leaked ${"/" + "home/"} path`);
  }
});

test("PATH-03: generatedAssets safeId alias emits distinct non-clobbering asset entries", async () => {
  const { compileStaticBundle } = await import("../../adapters/browser/web/static-bundle.js");
  const b1 = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 1]);
  const b2 = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 2]);
  const input = makeSampleInput({
    generatedAssets: [
      { id: "foo-bar", mimeType: "image/png", bytes: b1 },
      { id: "foo/bar", mimeType: "image/png", bytes: b2 },
    ],
  });

  const { files } = compileStaticBundle(input);
  assert.deepEqual(Array.from(files["assets/generated-foo-bar.png"]), Array.from(b1));
  assert.deepEqual(Array.from(files["assets/generated-foo-bar-2.png"]), Array.from(b2));

  const revInput = makeSampleInput({
    generatedAssets: [
      { id: "foo/bar", mimeType: "image/png", bytes: b2 },
      { id: "foo-bar", mimeType: "image/png", bytes: b1 },
    ],
  });
  const revOut = compileStaticBundle(revInput);
  assert.deepEqual(Array.from(revOut.files["assets/generated-foo-bar.png"]), Array.from(b2));
  assert.deepEqual(Array.from(revOut.files["assets/generated-foo-bar-2.png"]), Array.from(b1));
});

test("DATA_WIKILINK_ID_LEAK: secret-shaped rec.id is scrubbed in Source-Pack and canonical markdownToHtml resolves slug", async () => {
  const { compileStaticBundle } = await import("../../adapters/browser/web/static-bundle.js");
  const { markdownToHtml } = await import("../../dist/js-entry.js");
  const secretId = "AIzaSySecretId0123456789ABCDEFGH";
  const targetRec = {
    id: secretId,
    kind: "article",
    name: "Safe Target",
    roomId: "newsroom",
    isContent: true,
    description: "Target description",
    properties: {
      slug: "safe-target",
      title: "Safe Target",
      body: "Safe target body.",
    },
  };
  const linkerRec = {
    id: "linker",
    kind: "article",
    name: "Linker",
    roomId: "newsroom",
    isContent: true,
    description: "Linker description",
    properties: {
      slug: "linker",
      title: "Linker",
      body: "Read [[safe-target]] for details.",
    },
  };
  const input = makeSampleInput();
  input.scene.allThings = [targetRec, linkerRec];
  input.snapshot.things = [targetRec, linkerRec];

  const { files } = compileStaticBundle(input);
  for (const [rel, content] of Object.entries(files)) {
    assert.equal(asText(content).includes(secretId), false, `${rel} leaked secret rec.id`);
  }

  const html = markdownToHtml(linkerRec.properties.body, [targetRec, linkerRec]);
  assert.match(html, /href=["']#wiki\/safe-target["']/);
  assert.equal(html.includes(secretId), false, "markdownToHtml must not leak secret rec.id");
});

test("SECRET_IN_PROP_SLUG: secret in properties never leaks into Source-Pack filenames or contents", async () => {
  const { compileStaticBundle } = await import("../../adapters/browser/web/static-bundle.js");
  const customSecret = "cstm-secret-slug-val-123456";
  const page1 = {
    id: "page-1",
    kind: "article",
    name: "Page 1",
    roomId: "newsroom",
    isContent: true,
    description: "Page 1 description",
    properties: {
      slug: customSecret,
      title: "Page 1",
      body: "Page 1 body.",
    },
  };
  const allSecretPage = {
    id: "AIza" + "SyAllSecretFields0123456789ABCD",
    slug: customSecret,
    kind: "article",
    name: customSecret,
    roomId: "newsroom",
    isContent: true,
    description: "Hidden slug/title fallback",
    properties: {
      slug: customSecret,
      title: customSecret,
      body: "Fallback page body.",
    },
  };

  const input = makeSampleInput({ apiKey: customSecret });
  input.scene.allThings = [page1, allSecretPage];
  input.snapshot.things = [page1, allSecretPage];

  const { files } = compileStaticBundle(input);
  for (const [rel, content] of Object.entries(files)) {
    assert.equal(rel.toLowerCase().includes(customSecret), false, `Key leaked secret: ${rel}`);
    assert.equal(asText(content).includes(customSecret), false, `${rel} leaked secret in contents`);
  }
});

test("GAP-03: static-bundle scrubs Bearer/Basic/x-goog-api-key secrets across all outputs and strips transient session flags", async () => {
  const { compileStaticBundle } = await import("../../adapters/browser/web/static-bundle.js");
  const bearerToken = "tok_bearer_secret_9876543210abcdef";
  const basicToken = "dXNlcjpzZWNyZXRwYXNzd29yZDEyMzQ=";
  const googKey = "custom-goog-key-0123456789abcdef";

  const input = makeSampleInput({
    lslSource: [
      'Title is "Sample Gazette".',
      `Intro is "Auth Bearer ${bearerToken} Basic ${basicToken} x-goog-api-key=${googKey}".`,
      "Newsroom is a room.",
    ].join("\n"),
  });
  input.scene.allThings[0].properties.body =
    `Header Bearer ${bearerToken} and Basic ${basicToken} with x-goog-api-key: ${googKey}.`;
  input.scene.allThings[0].properties.extra = {
    authHeader: `Bearer ${bearerToken}`,
    googHeader: `x-goog-api-key=${googKey}`,
  };
  input.snapshot.things[0].properties = { ...input.scene.allThings[0].properties };
  input.snapshot.flags = {
    authenticated: true,
    "session-user-id": "user-secret-123",
    "session-handle": "alice_private",
    "custom-flag": "keep-me",
  };

  const { files } = compileStaticBundle(input);
  for (const [rel, val] of Object.entries(files)) {
    const txt = asText(val);
    assert.equal(txt.includes(bearerToken), false, `${rel} leaked Bearer secret`);
    assert.equal(txt.includes(basicToken), false, `${rel} leaked Basic secret`);
    assert.equal(txt.includes(googKey), false, `${rel} leaked x-goog-api-key secret`);
  }

  const snap = JSON.parse(asText(files["snapshot.json"]));
  assert.equal(Object.hasOwn(snap.flags, "session-user-id"), false, "session-user-id must be stripped from flags");
  assert.equal(Object.hasOwn(snap.flags, "session-handle"), false, "session-handle must be stripped from flags");
  assert.equal(snap.flags.authenticated, true);
  assert.equal(snap.flags["custom-flag"], "keep-me");
  assert.equal(JSON.stringify(snap).includes(bearerToken), false);
  assert.equal(JSON.stringify(snap).includes(basicToken), false);
  assert.equal(JSON.stringify(snap).includes(googKey), false);
});

test("GAP-07: static-bundle with publicOnly:true excludes published:false drafts, locked-room entities, and world.lsl", async () => {
  const { compileStaticBundle } = await import("../../adapters/browser/web/static-bundle.js");
  const draftRec = {
    id: "wasm-roadmap-draft",
    kind: "post",
    name: "WASM Roadmap Draft",
    roomId: "drafts-archive",
    isContent: true,
    description: "Unpublished manuscript.",
    properties: {
      title: "WASM Bundle Roadmap",
      slug: "wasm-bundle-roadmap",
      body: "## Secret Draft\n\nDo not publish.",
      published: false,
    },
  };
  const lockedRec = {
    id: "velvet-ledger",
    kind: "ledger",
    name: "The Velvet Ledger",
    roomId: "vip-lounge",
    isContent: true,
    description: "Private VIP ledger.",
    properties: {
      title: "Velvet Ledger",
      slug: "velvet-ledger",
      body: "VIP secrets.",
    },
  };
  const input = makeSampleInput({
    publicOnly: true,
    sitemap: {
      rooms: [
        { id: "newsroom", locked: false },
        { id: "drafts-archive", locked: true },
        { id: "vip-lounge", locked: true },
      ],
    },
  });
  input.scene.allThings.push(draftRec, lockedRec);
  input.snapshot.things.push(draftRec, lockedRec);
  input.snapshot.revisions = {
    "lead-story": [{ version: 1, properties: { title: "Lead Story v1" } }],
    "wasm-roadmap-draft": [{ version: 1, properties: { title: "Secret Draft v1" } }],
  };
  input.snapshot.log = [
    "Created WASM Bundle Roadmap (wasm-roadmap-draft).",
    "Deleted Secret Deleted Manuscript.",
  ];
  input.scene.log = [...input.snapshot.log];

  const { files } = compileStaticBundle(input);
  assert.equal(Object.hasOwn(files, "world.lsl"), false);
  assert.equal(Object.hasOwn(files, "index.html"), false);

  const snap = JSON.parse(asText(files["snapshot.json"]));
  assert.equal(snap.things.some((t) => t.id === "wasm-roadmap-draft"), false);
  assert.equal(snap.things.some((t) => t.id === "velvet-ledger"), false);
  assert.equal(Object.hasOwn(snap.revisions || {}, "wasm-roadmap-draft"), false);
  assert.equal(Object.hasOwn(snap.revisions || {}, "lead-story"), true);
  assert.deepEqual(snap.log, [], "GAP-13: publicOnly snapshot.json must clear activity log");
  assert.equal(asText(files["snapshot.json"]).includes("WASM Bundle Roadmap"), false);
  assert.equal(asText(files["snapshot.json"]).includes("Secret Deleted Manuscript"), false);
});
