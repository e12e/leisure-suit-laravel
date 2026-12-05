import test from "node:test";
import assert from "node:assert/strict";
import {
  escapeHtml,
  extractWikilinks,
  computeBacklinks,
  renderMarkdown,
} from "../../adapters/browser/web/modes/markdown.js";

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
  assert.match(html, /<h1>Main Heading<\/h1>/);
  assert.match(html, /<h2>Subheading<\/h2>/);
  assert.match(html, /<h3>Minor Heading<\/h3>/);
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
