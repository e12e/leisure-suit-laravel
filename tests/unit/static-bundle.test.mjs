import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, "../..");

const HTML_ABS_RE = /(?:src|href|action|poster)\s*=\s*["']\/(?!\/)[^"']*["']/i;
const CSS_ABS_RE = /url\(\s*["']?\/(?!\/)[^)"'\s]*["']?\s*\)|@import\s+(?:url\s*\(\s*)?["']\/(?!\/)[^"']*["']/i;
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

test("static-bundle.js is browser-pure, free of JS_ABS_RE literals, and returns { files, manifest } synchronously", async () => {
  const bundlePath = path.join(repoRoot, "adapters/browser/web/static-bundle.js");
  assert.equal(fs.existsSync(bundlePath), true, "Expected adapters/browser/web/static-bundle.js");
  const src = fs.readFileSync(bundlePath, "utf8");
  assert.equal(/node:(?:fs|path|child_process|crypto)/.test(src), false, "Must not import node:*");
  assert.equal(JS_ABS_RE.test(src), false, "static-bundle.js source must pass build_browser JS_ABS_RE");
  assert.equal(src.includes("dist/js-entry.js"), false, "Must not hardcode dist/js-entry.js import");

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
    "index.html",
    "p/portable-gazette.html",
    "p/darkroom-notes.html",
    "manifest.webmanifest",
    "sw.js",
    "snapshot.json",
    "world.lsl",
    "assets/pwa-icon.svg",
  ]) {
    assert.ok(Object.hasOwn(files, required), `Missing emitted file: ${required}`);
  }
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

test("static-bundle emits strictly ./-relative paths, working cross-page links, and zero raw markdown or /u/ leaks", async () => {
  const { compileStaticBundle } = await import("../../adapters/browser/web/static-bundle.js");
  const { files } = compileStaticBundle(makeSampleInput());

  for (const [rel, content] of Object.entries(files)) {
    assert.equal(rel.startsWith("/"), false, `Key must be relative: ${rel}`);
    assert.equal(rel.includes(".."), false, `Key must not contain ..: ${rel}`);
    if (/\.(html|js|css|webmanifest)$/i.test(rel)) {
      const txt = asText(content);
      assert.equal(txt.includes("/u/"), false, `${rel} leaked /u/ path`);
      if (rel.endsWith(".html")) {
        assert.equal(HTML_ABS_RE.test(txt), false, `${rel} matched HTML_ABS_RE`);
        assert.equal(CSS_ABS_RE.test(txt), false, `${rel} matched CSS_ABS_RE`);
      } else if (rel.endsWith(".js")) {
        assert.equal(/["']\/(?!\/)[^"']*["']/.test(txt), false, `${rel} contains root-absolute string literal`);
      }
    }
  }

  const indexHtml = asText(files["index.html"]);
  assert.match(indexHtml, /href=["']\.\/p\/portable-gazette\.html["']/);
  assert.match(indexHtml, /href=["']\.\/manifest\.webmanifest["']/);
  assert.match(indexHtml, /href=["']\.\/assets\/pwa-icon\.svg["']/);
  assert.equal(indexHtml.includes("## "), false, "index.html leaked raw markdown heading");
  assert.equal(indexHtml.includes("[["), false, "index.html leaked raw wikilink syntax");

  const pageHtml = asText(files["p/portable-gazette.html"]);
  assert.match(pageHtml, /href=["']\.\/darkroom-notes\.html["']/);
  assert.match(pageHtml, /href=["']\.\.\/index\.html["']/);
  assert.equal(pageHtml.includes('href="#wiki/'), false, "p/*.html must rewrite #wiki/ links");

  const manifest = JSON.parse(asText(files["manifest.webmanifest"]));
  assert.equal(manifest.start_url, "./");
  assert.equal(manifest.scope, "./");
  assert.equal(manifest.id, "./");
  assert.ok(manifest.icons.every((ic) => typeof ic.src === "string" && ic.src.startsWith("./")));
});

test("static-bundle escapes XSS payloads and scrubs secrets/host-paths in snapshot.json", async () => {
  const { compileStaticBundle } = await import("../../adapters/browser/web/static-bundle.js");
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
  const pageHtml = asText(files["p/portable-gazette.html"]);
  assert.equal(pageHtml.includes("<script>alert"), false);
  assert.equal(/onerror\s*=/.test(pageHtml), false);
  assert.equal(pageHtml.includes("javascript:alert"), false);

  for (const [rel, val] of Object.entries(files)) {
    const txt = asText(val);
    assert.equal(txt.includes(fakeGemini), false, `${rel} leaked apiKey`);
    assert.equal(txt.includes(fakeGh), false, `${rel} leaked githubToken`);
    assert.equal(txt.includes("user_secrets"), false, `${rel} leaked user_secrets`);
    assert.equal(txt.includes("/" + "Users/e12e"), false, `${rel} leaked host path`);
  }
});

test("static-bundle emits SHA-pinned workflows matching repo SHAs only when requested and builds valid stored ZIP bytes", async () => {
  const { compileStaticBundle, createStoredZipBytes } = await import(
    "../../adapters/browser/web/static-bundle.js"
  );
  const pagesRepoYml = fs.readFileSync(path.join(repoRoot, ".github/workflows/pages.yml"), "utf8");
  const repoShas = [...pagesRepoYml.matchAll(/uses:\s*([^\s#]+)/g)].map((m) => m[1]);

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

  for (const wf of [pagesYml, cfYml]) {
    const uses = [...wf.matchAll(/uses:\s*([^\s#]+)/g)].map((m) => m[1]);
    assert.ok(uses.length >= 2);
    for (const u of uses) {
      assert.match(u, /@[0-9a-f]{40}$/, `Must be 40-char hex SHA pinned: ${u}`);
    }
  }
  for (const expectedSha of [
    "actions/checkout@d23441a48e516b6c34aea4fa41551a30e30af803",
    "actions/configure-pages@983d7736d9b0ae728b81ab479565c72886d7745b",
    "actions/upload-pages-artifact@56afc609e74202658d3ffba0e8f6dda462b719fa",
    "actions/deploy-pages@d6db90164ac5ed86f2b6aed7e0febac5b3c0c03e",
  ]) {
    assert.ok(repoShas.includes(expectedSha), `Expected repo pages.yml to include ${expectedSha}`);
    assert.ok(pagesYml.includes(expectedSha), `Emitted pages.yml must match ${expectedSha}`);
  }
  assert.ok(cfYml.includes("actions/setup-node@49933ea5288caeca8642d1e84afbd3f7d6820020"));
  assert.ok(cfYml.includes("CLOUDFLARE_API_TOKEN"));
  assert.ok(cfYml.includes("CLOUDFLARE_ACCOUNT_ID"));
  assert.equal(cfYml.includes(".."), false, "Project name in workflow must be sanitized");

  const zipBytes = createStoredZipBytes(files);
  assert.ok(zipBytes instanceof Uint8Array);
  assert.ok(zipBytes.byteLength > 200);
  // Local file header PK\x03\x04 and End of Central Directory PK\x05\x06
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
  const swText = asText(files["sw.js"]);
  assert.equal(swText.includes(".."), false, "sw.js PRECACHE_URLS must not contain '..'");

  const zipBytes = createStoredZipBytes(files);
  const zipEntries = readStoredZipEntries(zipBytes);
  for (const key of assetKeys) {
    assert.ok(zipEntries.has(key), `ZIP archive dropped generatedAsset key: ${key}`);
    assert.deepEqual(Array.from(zipEntries.get(key)), Array.from(files[key]));
  }
});

test("SECRET-02: secondary HTML paths (room.name, rec.kind, rec.description fallback, backlinks) scrub secrets and host paths", async () => {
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
  const targetRec = {
    id: "target-page",
    kind: "article",
    name: "Target Page",
    roomId: "newsroom",
    isContent: true,
    description: "Target description",
    properties: {
      title: "Target Page",
      slug: "target-page",
      body: "Target body.",
    },
  };
  // Ensure srcRec links to targetRec when body is non-empty on a separate backlink referrer,
  // AND srcRec exercises empty-body fallback when body is whitespace-only.
  const linkerRec = {
    id: "linker-page",
    kind: "article",
    name: "Linker Page",
    roomId: "newsroom",
    isContent: true,
    description: "Linker desc",
    properties: {
      title: `Linker ${fakeOpenAi} ${linuxPath}`,
      slug: "linker-page",
      body: "Links to [[target-page|Target Page]].",
    },
  };

  const input = makeSampleInput({
    apiKey: fakeGemini,
  });
  input.scene.room.name = `Newsroom ${fakeGemini} ${macPath}`;
  input.scene.allThings = [srcRec, targetRec, linkerRec];
  input.snapshot.things = [srcRec, targetRec, linkerRec];

  const { files } = compileStaticBundle(input);
  for (const rel of ["index.html", "p/src-page.html", "p/target-page.html", "p/linker-page.html"]) {
    const html = asText(files[rel]);
    assert.equal(html.includes(fakeGemini), false, `${rel} leaked AIza secret`);
    assert.equal(html.includes(fakeOpenAi), false, `${rel} leaked sk-proj- secret`);
    assert.equal(html.includes(macPath), false, `${rel} leaked ${"/" + "Users/"} path`);
    assert.equal(html.includes(linuxPath), false, `${rel} leaked ${"/" + "home/"} path`);
  }
});

test("PATH-03: generatedAssets safeId alias never clobbers an exact rawId match", async () => {
  const { compileStaticBundle } = await import("../../adapters/browser/web/static-bundle.js");
  const b1 = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 1]);
  const b2 = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 2]);
  const input = makeSampleInput({
    generatedAssets: [
      { id: "foo-bar", mimeType: "image/png", bytes: b1 },
      { id: "foo/bar", mimeType: "image/png", bytes: b2 },
    ],
  });
  input.scene.room.backdrop = "asset:foo-bar";

  const { files } = compileStaticBundle(input);
  const indexHtml = asText(files["index.html"]);
  assert.equal(
    indexHtml.includes('src="./assets/generated-foo-bar.png"'),
    true,
    "index.html must reference ./assets/generated-foo-bar.png for asset:foo-bar",
  );
  assert.equal(
    indexHtml.includes("./assets/generated-foo-bar-2.png"),
    false,
    "index.html must not clobber asset:foo-bar with ./assets/generated-foo-bar-2.png",
  );

  // Reverse order: exact rawId match must still resolve to its own asset (-2.png) instead of foo/bar's path
  const revInput = makeSampleInput({
    generatedAssets: [
      { id: "foo/bar", mimeType: "image/png", bytes: b2 },
      { id: "foo-bar", mimeType: "image/png", bytes: b1 },
    ],
  });
  revInput.scene.room.backdrop = "asset:foo-bar";
  const revOut = compileStaticBundle(revInput);
  assert.equal(
    asText(revOut.files["index.html"]).includes('src="./assets/generated-foo-bar-2.png"'),
    true,
    "reverse order: asset:foo-bar must resolve to its own exact rawId path",
  );
});

test("DATA_WIKILINK_ID_LEAK: secret-shaped rec.id is scrubbed from data-wikilink while preserving link href", async () => {
  const { compileStaticBundle } = await import("../../adapters/browser/web/static-bundle.js");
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
  const linkerHtml = asText(files["p/linker.html"]);
  assert.match(linkerHtml, /href=["']\.\/safe-target\.html["']/);
  assert.match(linkerHtml, /data-wikilink=["']safe-target["']/);
  for (const [rel, content] of Object.entries(files)) {
    if (rel.endsWith(".html")) {
      assert.equal(asText(content).includes(secretId), false, `${rel} leaked secret rec.id`);
    }
  }
});

test("COLLIDING_SECRET_ID_EXPLICIT_SLUG: colliding explicit properties.slug across secret-ID records resolves [[wikilinks]] to disambiguated ./<slug>-2.html", async () => {
  const { compileStaticBundle } = await import("../../adapters/browser/web/static-bundle.js");
  const secretOne = "AIza" + "SySecretOne0123456789ABCDEFGH";
  const secretTwo = "AIza" + "SySecretTwo0123456789ABCDEFGH";
  const alphaRec = {
    id: secretOne,
    kind: "article",
    name: "Alpha Note",
    roomId: "newsroom",
    isContent: true,
    description: "Alpha description",
    properties: {
      slug: "shared-slug",
      title: "Alpha Note",
      body: "Alpha note body.",
    },
  };
  const betaRec = {
    id: secretTwo,
    kind: "article",
    name: "Beta Note",
    roomId: "newsroom",
    isContent: true,
    description: "Beta description",
    properties: {
      slug: "shared-slug",
      title: "Beta Note",
      body: "Beta note body.",
    },
  };
  const hubRec = {
    id: "hub-page",
    kind: "article",
    name: "Hub Page",
    roomId: "newsroom",
    isContent: true,
    description: "Hub description",
    properties: {
      slug: "hub-page",
      title: "Hub Page",
      body: "Read [[Alpha Note]] and [[Beta Note]].",
    },
  };
  const input = makeSampleInput();
  input.scene.allThings = [alphaRec, betaRec, hubRec];
  input.snapshot.things = [alphaRec, betaRec, hubRec];

  const { files } = compileStaticBundle(input);
  assert.ok(Object.hasOwn(files, "p/shared-slug.html"));
  assert.ok(Object.hasOwn(files, "p/shared-slug-2.html"));
  assert.ok(Object.hasOwn(files, "p/hub-page.html"));

  const hubHtml = asText(files["p/hub-page.html"]);
  assert.match(hubHtml, /href=["']\.\/shared-slug\.html["'][^>]*>Alpha Note<\/a>/);
  assert.match(
    hubHtml,
    /href=["']\.\/shared-slug-2\.html["'][^>]*data-wikilink=["']shared-slug-2["'][^>]*>Beta Note<\/a>/,
  );

  for (const [rel, content] of Object.entries(files)) {
    const txt = asText(content);
    assert.equal(txt.includes(secretOne), false, `${rel} leaked secretOne`);
    assert.equal(txt.includes(secretTwo), false, `${rel} leaked secretTwo`);
  }
});

test("SECRET_IN_PROP_SLUG: secret in properties.slug/slug/title/name never leaks into filenames or contents and preserves working links", async () => {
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
  const page2 = {
    id: "page-2",
    kind: "article",
    name: "Page 2",
    roomId: "newsroom",
    isContent: true,
    description: "Page 2 description",
    properties: {
      slug: "page-2",
      title: "Page 2",
      body: "See [[Page 1]].",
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
  input.scene.allThings = [page1, page2, allSecretPage];
  input.snapshot.things = [page1, page2, allSecretPage];

  const { files } = compileStaticBundle(input);
  for (const [rel, content] of Object.entries(files)) {
    assert.equal(rel.toLowerCase().includes(customSecret), false, `Key leaked secret: ${rel}`);
    assert.equal(asText(content).includes(customSecret), false, `${rel} leaked secret in contents`);
  }

  assert.ok(Object.hasOwn(files, "p/page-1.html"));
  const page2Html = asText(files["p/page-2.html"]);
  assert.match(page2Html, /href=["']\.\/page-1\.html["'][^>]*>Page 1<\/a>/);
  assert.equal(page2Html.includes("redacted.html"), false, "Must not link to redacted.html");
});

test("SLUG-R4-ID-COLLIDES-WITH-DISAMBIGUATED-SLUG: earlier rec.id equal to later disambiguated slug must not hijack [[wikilink]] href", async () => {
  const { compileStaticBundle } = await import("../../adapters/browser/web/static-bundle.js");
  const rec1 = {
    id: "shared-slug-2",
    kind: "article",
    name: "Alpha Note",
    roomId: "newsroom",
    isContent: true,
    description: "Alpha description",
    properties: {
      slug: "shared-slug",
      title: "Alpha Note",
      body: "Alpha",
    },
  };
  const rec2 = {
    id: "beta-rec",
    kind: "article",
    name: "Beta Note",
    roomId: "newsroom",
    isContent: true,
    description: "Beta description",
    properties: {
      slug: "shared-slug",
      title: "Beta Note",
      body: "Beta",
    },
  };
  const hub = {
    id: "hub-page",
    kind: "article",
    name: "Hub Page",
    roomId: "newsroom",
    isContent: true,
    description: "Hub description",
    properties: {
      slug: "hub-page",
      title: "Hub Page",
      body: "Read [[Alpha Note]] and [[Beta Note]].",
    },
  };

  const input = makeSampleInput();
  input.scene.allThings = [rec1, rec2, hub];
  input.snapshot.things = [rec1, rec2, hub];

  const { files } = compileStaticBundle(input);
  assert.ok(Object.hasOwn(files, "p/shared-slug.html"));
  assert.ok(Object.hasOwn(files, "p/shared-slug-2.html"));
  assert.ok(Object.hasOwn(files, "p/hub-page.html"));

  const hubHtml = asText(files["p/hub-page.html"]);
  assert.match(hubHtml, /href=["']\.\/shared-slug\.html["'][^>]*>Alpha Note<\/a>/);
  assert.match(
    hubHtml,
    /href=["']\.\/shared-slug-2\.html["'][^>]*data-wikilink=["']beta-rec["'][^>]*>Beta Note<\/a>/,
  );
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
  assert.equal(Object.hasOwn(files, "p/wasm-bundle-roadmap.html"), false);
  assert.equal(Object.hasOwn(files, "p/velvet-ledger.html"), false);
  assert.equal(Object.hasOwn(files, "world.lsl"), false);

  const indexHtml = asText(files["index.html"]);
  assert.equal(indexHtml.includes("WASM Bundle Roadmap"), false);
  assert.equal(indexHtml.includes("Velvet Ledger"), false);

  const snap = JSON.parse(asText(files["snapshot.json"]));
  assert.equal(snap.things.some((t) => t.id === "wasm-roadmap-draft"), false);
  assert.equal(snap.things.some((t) => t.id === "velvet-ledger"), false);
  assert.equal(Object.hasOwn(snap.revisions || {}, "wasm-roadmap-draft"), false);
  assert.equal(Object.hasOwn(snap.revisions || {}, "lead-story"), true);
  assert.deepEqual(snap.log, [], "GAP-13: publicOnly snapshot.json must clear activity log");
  assert.equal(asText(files["snapshot.json"]).includes("WASM Bundle Roadmap"), false);
  assert.equal(asText(files["snapshot.json"]).includes("Secret Deleted Manuscript"), false);
});
