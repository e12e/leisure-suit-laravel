import test from "node:test";
import assert from "node:assert/strict";
import {
  escapeHtml,
  extractWikilinks,
  computeBacklinks,
  fallbackMarkdownExcerpt,
  fallbackMarkdownToc,
  renderMarkdown,
  renderMarkdownDom,
} from "../../adapters/browser/web/modes/markdown.js";
import { markdownExcerpt as entryMarkdownExcerpt, markdownToc as entryMarkdownToc } from "../../dist/js-entry.js";

test("escapeHtml escapes HTML metacharacters cleanly", () => {
  assert.equal(
    escapeHtml(`<div class="x" onclick='y'>&</div>`),
    "&lt;div class=&quot;x&quot; onclick=&#39;y&#39;&gt;&amp;&lt;/div&gt;",
  );
});

test("renderMarkdown renders headings, inline formatting, lists, blockquotes, code fences, and safe links", () => {
  const md = [
    "# Main Heading",
    "## Subheading",
    "### Minor Heading",
    "",
    "Paragraph with **bold**, *italic*, `inline code`, and [Docs](https://example.com/docs).",
    "",
    "> Quoted note from archive.",
    "",
    "- Item one",
    "- Item two",
    "",
    "```lsl",
    "Title is \"Demo\".",
    "```",
  ].join("\n");

  const html = renderMarkdown(md);
  assert.match(html, /<h1 id="main-heading">Main Heading<\/h1>/);
  assert.match(html, /<h2 id="subheading">Subheading<\/h2>/);
  assert.match(html, /<h3 id="minor-heading">Minor Heading<\/h3>/);
  assert.match(html, /<strong>bold<\/strong>/);
  assert.match(html, /<em>italic<\/em>/);
  assert.match(html, /<code>inline code<\/code>/);
  assert.match(html, /<a href="https:\/\/example\.com\/docs"[^>]*>Docs<\/a>/);
  assert.match(html, /<blockquote>.*Quoted note from archive\..*<\/blockquote>/s);
  assert.match(html, /<ul>\s*<li>Item one<\/li>\s*<li>Item two<\/li>\s*<\/ul>/);
  assert.match(html, /<pre><code[^>]*>Title is &quot;Demo&quot;\.<\/code><\/pre>/);
});

test("extractWikilinks and renderMarkdown resolve [[Page]] and [[Page|Label]] and mark missing redlinks", () => {
  const links = extractWikilinks(
    "See [[Rulebook Lifecycle Reference]] and [[missing-page|Draft Spec]] and [[Routing Guide]].",
  );
  assert.deepEqual(links, [
    { target: "Rulebook Lifecycle Reference", label: "Rulebook Lifecycle Reference" },
    { target: "missing-page", label: "Draft Spec" },
    { target: "Routing Guide", label: "Routing Guide" },
  ]);

  const pageIndex = [
    { id: "rulebook-reference", name: "Rulebook Reference", title: "Rulebook Lifecycle Reference", slug: "rulebook-lifecycle" },
    { id: "routing-guide", name: "Routing Guide", title: "Filesystem Routing Guide", slug: "routing-guide" },
  ];
  const html = renderMarkdown(
    "See [[Rulebook Lifecycle Reference]] and [[missing-page|Draft Spec]].",
    pageIndex,
  );
  assert.match(html, /class="wikilink"[^>]*data-wikilink="rulebook-reference"/);
  assert.match(html, /class="wikilink wikilink-missing"[^>]*data-wikilink-missing="missing-page"[^>]*>Draft Spec<\/a>/);
});

test("computeBacklinks builds inbound link map across content records", () => {
  const records = [
    {
      id: "page-a",
      name: "Alpha",
      properties: {
        title: "Alpha Page",
        slug: "alpha",
        body: "Links to [[Beta Page]] and [[missing]].",
      },
    },
    {
      id: "page-b",
      name: "Beta",
      properties: {
        title: "Beta Page",
        slug: "beta",
        body: "Mentions [[alpha]].",
      },
    },
  ];
  const backlinks = computeBacklinks(records);
  assert.equal(backlinks.get("page-b")?.length, 1);
  assert.equal(backlinks.get("page-b")?.[0].id, "page-a");
  assert.equal(backlinks.get("page-a")?.length, 1);
  assert.equal(backlinks.get("page-a")?.[0].id, "page-b");
});

test("renderMarkdown strictly neutralizes XSS, script tags, event handlers, and dangerous protocols", () => {
  const payloads = [
    `<script>alert(1)</script>`,
    `<img src=x onerror=alert(1)>`,
    `[Click](javascript:alert(1))`,
    `[Data](data:text/html,<script>alert(1)</script>)`,
    `[[bad" onmouseover="alert(1)]]`,
    `<svg onload="alert(1)">`,
  ];
  for (const p of payloads) {
    const html = renderMarkdown(p, []);
    assert.equal(/<(script|img|svg|iframe|object|embed)/i.test(html), false, `Unescaped dangerous tag in: ${html}`);
    assert.equal(/"\s+on\w+\s*=/i.test(html), false, `Attribute breakout event handler in: ${html}`);
    assert.equal(/<\w+[^>]*?\s+on\w+\s*=\s*["']?alert/i.test(html), false, `Unescaped event attribute in: ${html}`);
    assert.equal(/href\s*=\s*"\s*(javascript|data|vbscript):/i.test(html), false, `Unsafe href in: ${html}`);
  }
});

function makeMiniDom() {
  const doc = {
    createElement: (tag) => new El(tag),
    createTextNode: (txt) => ({ nodeType: 3, textContent: String(txt ?? "") }),
  };
  class El {
    constructor(tag) {
      this.tagName = tag.toUpperCase();
      this.ownerDocument = doc;
      this.children = [];
      this.listeners = new Map();
      this._text = "";
      this.id = "";
      this.className = "";
      this.href = "";
      this.dataset = {};
    }
    get textContent() {
      if (this.children.length === 0) return this._text;
      return this._text + this.children.map((c) => c.textContent).join("");
    }
    set textContent(v) {
      this.children = [];
      this._text = String(v ?? "");
    }
    append(...nodes) {
      for (const n of nodes) {
        if (n && typeof n === "object") this.children.push(n);
      }
    }
    addEventListener(type, fn) {
      if (!this.listeners.has(type)) this.listeners.set(type, []);
      this.listeners.get(type).push(fn);
    }
    querySelectorAll(sel) {
      const out = [];
      const tags = sel.split(",").map((s) => s.trim().toUpperCase());
      const walk = (n) => {
        for (const c of n.children || []) {
          if (tags.includes(c.tagName)) out.push(c);
          walk(c);
        }
      };
      walk(this);
      return out;
    }
  }
  return doc;
}

test("renderMarkdown and renderMarkdownDom emit deduplicated heading IDs matching markdownToc", () => {
  const md = "## Five-Phase Pipeline\n\n### Before Phase\n\n## Five-Phase Pipeline\n\nPlain body.";
  const toc = entryMarkdownToc(md);
  assert.deepEqual(
    toc.map((entry) => entry.anchor),
    ["five-phase-pipeline", "before-phase", "five-phase-pipeline-2"],
  );

  const html = renderMarkdown(md, []);
  assert.match(html, /<h2 id="five-phase-pipeline">Five-Phase Pipeline<\/h2>/);
  assert.match(html, /<h3 id="before-phase">Before Phase<\/h3>/);
  assert.match(html, /<h2 id="five-phase-pipeline-2">Five-Phase Pipeline<\/h2>/);

  const doc = makeMiniDom();
  const domEl = renderMarkdownDom(doc, md, []);
  const headingIds = domEl.querySelectorAll("h1,h2,h3").map((h) => h.id);
  assert.deepEqual(headingIds, ["five-phase-pipeline", "before-phase", "five-phase-pipeline-2"]);
});

test("renderMarkdown preserves #wiki/<slug> SSR href while renderMarkdownDom honors buildWikiHref", () => {
  const pageIndex = [
    { id: "rulebook-ref", name: "Rulebook Ref", properties: { title: "Rulebook Ref", slug: "rulebook-lifecycle" } },
  ];
  const ssrHtml = renderMarkdown("See [[rulebook-lifecycle|Rulebook Ref]].", pageIndex);
  assert.match(ssrHtml, /href="#wiki\/rulebook-lifecycle"/);

  const doc = makeMiniDom();
  const domEl = renderMarkdownDom(doc, "See [[rulebook-lifecycle|Rulebook Ref]].", pageIndex, {
    buildWikiHref: (resolved) => `#world=custom&mode=browse&wiki=${resolved.properties.slug}`,
  });
  const links = domEl.querySelectorAll("a");
  assert.equal(links.length, 1);
  assert.equal(links[0].href, "#world=custom&mode=browse&wiki=rulebook-lifecycle");
});

test("entryMarkdownExcerpt strips markdown sigils cleanly for cards", () => {
  assert.equal(
    entryMarkdownExcerpt("## Portable Dispatches\n\nSee [[rulebook-lifecycle|Rulebook Lifecycle Reference]] and `code`.", 80),
    "Portable Dispatches See Rulebook Lifecycle Reference and code.",
  );
});

test("GAP-05: modes/markdown.js matches core/format.rkt on h1-h6, trailing ###, nested bold+italic, images, and ~~strike~~", () => {
  const md = [
    "## Title ###",
    "",
    "#### Level 4 Heading",
    "",
    "###### Level 6 Heading",
    "",
    "Paragraph with **Bold *Nested* Heading**, ~~Deprecated~~, ![Alt text](https://example.com/a.png), and ![Bad](javascript:alert(1)).",
  ].join("\n");

  const coreExcerpt = entryMarkdownExcerpt(md, 400);
  const jsExcerpt = fallbackMarkdownExcerpt(md, 400);
  assert.equal(jsExcerpt, coreExcerpt);
  assert.equal(jsExcerpt.includes("###"), false);
  assert.equal(jsExcerpt.includes("!Alt text"), false);
  assert.equal(jsExcerpt.includes("~~"), false);

  const coreToc = entryMarkdownToc(md).map((entry) => ({
    level: entry.level,
    text: entry.text,
    anchor: entry.anchor,
  }));
  const jsToc = fallbackMarkdownToc(md);
  assert.deepEqual(jsToc, coreToc);
  assert.deepEqual(jsToc, [
    { level: 2, text: "Title", anchor: "title" },
    { level: 4, text: "Level 4 Heading", anchor: "level-4-heading" },
    { level: 6, text: "Level 6 Heading", anchor: "level-6-heading" },
  ]);

  const html = renderMarkdown(md, []);
  assert.match(html, /<h2 id="title">Title<\/h2>/);
  assert.match(html, /<h4 id="level-4-heading">Level 4 Heading<\/h4>/);
  assert.match(html, /<h6 id="level-6-heading">Level 6 Heading<\/h6>/);
  assert.equal(html.includes("###"), false);
  assert.match(html, /<strong>Bold <em>Nested<\/em> Heading<\/strong>/);
  assert.match(html, /<del>Deprecated<\/del>/);
  assert.match(html, /<img src="https:\/\/example\.com\/a\.png" alt="Alt text">/);
  assert.equal(html.includes("!<a"), false);
  assert.equal(html.includes("javascript:alert"), false);

  const doc = makeMiniDom();
  const domEl = renderMarkdownDom(doc, md, []);
  const headings = domEl.querySelectorAll("h1,h2,h3,h4,h5,h6");
  assert.deepEqual(
    headings.map((h) => h.id),
    ["title", "level-4-heading", "level-6-heading"],
  );
  assert.equal(domEl.querySelectorAll("del").length, 1);
  assert.equal(domEl.querySelectorAll("del")[0].textContent, "Deprecated");
  assert.equal(domEl.querySelectorAll("strong em").length >= 0, true);
  const strongs = domEl.querySelectorAll("strong");
  assert.equal(strongs.length, 1);
  assert.equal(strongs[0].querySelectorAll("em").length, 1);
  assert.equal(strongs[0].textContent, "Bold Nested Heading");
  const imgs = domEl.querySelectorAll("img");
  assert.equal(imgs.length, 1);
  assert.equal(imgs[0].alt, "Alt text");
});

test("GAP-02: renderMarkdown encodes traversal/query/fragment characters in #wiki/ hrefs", () => {
  const pageIndex = [
    { id: "evil-rec", name: "Target", properties: { title: "Target", slug: "../../evil?x=1#y" } },
    { id: "q-rec", name: "Query", properties: { title: "Query", slug: "foo?x=1#y" } },
  ];
  const html = renderMarkdown("See [[Target]] and [[Query]].", pageIndex);
  assert.equal(html.includes("#wiki/../../"), false);
  assert.equal(html.includes("?x=1#y"), false);
  assert.ok(html.includes('href="#wiki/evil-rec"'));
  assert.ok(html.includes('href="#wiki/foo%3Fx%3D1%23y"'));
});

test("GAP-11: entryMarkdownExcerpt and fallbackMarkdownExcerpt match on nested unclosed [[ and + bullets", () => {
  const nestedUnclosed = "[[unclosed and later [[real|Real]] and [unclosed link and ![unclosed img";
  assert.equal(entryMarkdownExcerpt(nestedUnclosed, 200), fallbackMarkdownExcerpt(nestedUnclosed, 200));
  assert.equal(entryMarkdownExcerpt(nestedUnclosed, 200), "[[unclosed and later Real and [unclosed link and ![unclosed img");

  const plusBullet = "+ plus bullet\n- dash bullet\n* star bullet";
  assert.equal(entryMarkdownExcerpt(plusBullet, 200), fallbackMarkdownExcerpt(plusBullet, 200));
  assert.equal(entryMarkdownExcerpt(plusBullet, 200), "plus bullet dash bullet star bullet");
});
