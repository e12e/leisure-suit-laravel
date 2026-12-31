import { withBrowserPage } from "../lib/browser-harness.mjs";

const CUSTOM_CONTENT_WORLD_LSL = `#lang lsl

Title is "Field Notebook".
Default mode is "browse".
Default scope is "all".

A Memo is a kind of content.
A Memo has a text called title and a unique slug called slug and a markdown called body and a boolean called published.

Study is a room at "/study".
The description of Study is "Oak desk.".
The backdrop of Study is "site.svg".
The exit north of Study is at 42, 12 size 16 by 16.

Vault is a room at "/vault".
Vault is north of Study.
The description of Vault is "Vault room.".
The backdrop of Vault is "drafts.svg".
The exit south of Vault is at 42, 84 size 16 by 14.

Brass Key is a thing in Study.
The description of Brass Key is "Desk key.".
The hotspot of Brass Key is at 72, 70 size 12 by 12.

Note One is a Memo in Study with title "Field Note One" and slug "note-one" and body "## Alpha\\n\\n**Bold** prose with [[missing-glossary|Missing Glossary]] and [[note-two|Note Two]].\\n\\n## Beta\\n\\n\`\`\`js\\nconst ok = true;\\n\`\`\`" and published true.
The description of Note One is "Study memo.".
The hotspot of Note One is at 24, 34 size 16 by 16.

Note Two is a Memo in Vault with title "Note Two" and slug "note-two" and body "## Vault\\n\\nSee [[note-one|Field Note One]]." and published true.
The description of Note Two is "Vault memo.".
The hotspot of Note Two is at 38, 44 size 16 by 16.

The player starts in Study.
The player starts not authenticated.

Before creating a Memo when the player is not authenticated: refuse 401 with "Brass Key required.".
Before updating a Memo when the player is not authenticated: refuse 401 with "Brass Key required.".
Check entering Vault when the player is not authenticated: refuse 401 with "Brass Key required.".
Instead of using Brass Key: set authenticated to true and say "Unlocked with Brass Key.".
Carry out creating a Memo: create a Memo and say "Created Memo.".
Carry out updating a Memo: record revision and say "Updated Memo.".
`;

function extractWikilinkTargets(bodyText) {
  const out = [];
  const stripped = String(bodyText || "").replace(/```[\s\S]*?```/g, "");
  const re = /\[\[([^\[\]]+?)\]\]/g;
  let m;
  while ((m = re.exec(stripped)) !== null) {
    const inner = m[1].trim();
    if (!inner) continue;
    const bar = inner.indexOf("|");
    out.push(bar >= 0 ? inner.slice(0, bar).trim() : inner);
  }
  return out;
}

function normKey(s) {
  return String(s || "")
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

function findUnresolvedTargets(allThings, bodyText) {
  const known = new Set();
  for (const t of allThings || []) {
    for (const c of [t.id, t.name, t.properties?.slug, t.properties?.title]) {
      const k = normKey(c);
      if (k) known.add(k);
    }
  }
  return extractWikilinkTargets(bodyText).filter((target) => !known.has(normKey(target)));
}

async function getBrowseCardsInfo(page) {
  return page.eval(() => {
    const cards = Array.from(document.querySelectorAll("#browse-content .record-card"));
    return cards.map((card) => {
      const title = (card.querySelector(".record-card-title")?.textContent || "").trim();
      const body = (card.querySelector(".record-body")?.textContent || "").trim();
      const fullText = (card.textContent || "").trim();
      const buttons = Array.from(card.querySelectorAll("button")).map((b) =>
        (b.textContent || "").trim(),
      );
      return {
        entityId: card.dataset.entityId || "",
        kind: card.dataset.kind || "",
        title,
        body,
        fullText,
        buttons,
      };
    });
  });
}

async function openBrowseArticleByTitle(page, titleText) {
  const tryOpenInDom = () =>
    page.eval((needle) => {
      const cards = Array.from(document.querySelectorAll("#browse-content .record-card"));
      for (const card of cards) {
        const titleEl = card.querySelector(".record-card-title");
        if (!titleEl || !titleEl.textContent?.includes(needle)) continue;
        const btn =
          card.querySelector("button[data-read-thing-id]") ||
          Array.from(card.querySelectorAll("button")).find((b) => /read/i.test(b.textContent || "")) ||
          card.querySelector("a");
        if (!btn) continue;
        btn.click();
        return true;
      }
      return false;
    }, titleText);

  let clicked = await tryOpenInDom();
  if (!clicked) {
    const switchedToWiki = await page.eval(() => {
      const wikiTab = document.querySelector('#browse-content button[data-blog-tab="wiki"]');
      if (!wikiTab) return false;
      wikiTab.click();
      return true;
    });
    if (switchedToWiki) {
      clicked = await tryOpenInDom();
    }
  }
  if (!clicked) {
    throw new Error(`Could not find Read trigger for article '${titleText}' in #browse-content`);
  }
  await page.waitFor(
    (needle) => {
      const reader = document.querySelector("#browse-article-reader");
      const h = reader?.querySelector("#article-reader-title, h2, h3");
      return Boolean(reader && h && h.textContent?.includes(needle));
    },
    { args: [titleText], label: `article reader '${titleText}'` },
  );
}

async function openBrowseComposeSheet(page) {
  await page.clickByMatch(
    "#browse-content button",
    /^\+\s*new\b|^create\b|\+\s*create\b/i,
    { label: "+ New <Kind> button in Browse" },
  );
  await page.waitFor(
    () => {
      const containers = [
        document.querySelector("#browse-content form"),
        ...Array.from(document.querySelectorAll("dialog[open]")),
      ].filter(Boolean);
      return containers.some(
        (c) =>
          c.querySelector("input[name='title'], input[id*='title']") &&
          c.querySelector("textarea[name='body'], textarea[id*='body']"),
      );
    },
    { timeoutMs: 2500, label: "Browse compose sheet/form" },
  );
}

async function fillComposeForm(page, { title, slug, body, published }) {
  const filled = await page.eval(
    (vals) => {
      const scopes = [
        ...Array.from(document.querySelectorAll("dialog[open]")),
        document.querySelector("#browse-content"),
      ].filter(Boolean);
      let form = null;
      for (const s of scopes) {
        const candidate = Array.from(s.querySelectorAll("form")).find((f) =>
          f.querySelector("textarea[name='body'], textarea[id*='body']"),
        );
        if (candidate) {
          form = candidate;
          break;
        }
      }
      if (!form) return { ok: false, reason: "compose form not found" };

      const setInput = (el, v) => {
        if (!el || v === undefined) return;
        if (el.type === "checkbox") {
          el.checked = Boolean(v);
        } else {
          el.value = String(v);
        }
        el.dispatchEvent(new Event("input", { bubbles: true }));
        el.dispatchEvent(new Event("change", { bubbles: true }));
      };

      const titleEl = form.querySelector("input[name='title'], input[id*='title']");
      const slugEl = form.querySelector("input[name='slug'], input[id*='slug']");
      const bodyEl = form.querySelector("textarea[name='body'], textarea[id*='body']");
      const pubEl = form.querySelector("input[name='published'], input[id*='published']");

      setInput(titleEl, vals.title);
      if (vals.slug !== undefined) setInput(slugEl, vals.slug);
      setInput(bodyEl, vals.body);
      if (vals.published !== undefined) setInput(pubEl, vals.published);

      return {
        ok: true,
        titleVal: titleEl?.value ?? "",
        slugVal: slugEl?.value ?? "",
        bodyVal: bodyEl?.value ?? "",
      };
    },
    { title, slug, body, published },
  );
  if (!filled?.ok) {
    throw new Error(`Compose form missing: ${filled?.reason || "unknown"}`);
  }
  return filled;
}

async function submitComposeForm(page) {
  const token = `sub-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  const clicked = await page.eval((tok) => {
    const scopes = [
      ...Array.from(document.querySelectorAll("dialog[open]")),
      document.querySelector("#browse-content"),
    ].filter(Boolean);
    for (const s of scopes) {
      const form = Array.from(s.querySelectorAll("form")).find((f) =>
        f.querySelector("textarea[name='body'], textarea[id*='body']"),
      );
      if (!form) continue;
      const btn = form.querySelector("button[type='submit'], button.primary-btn");
      if (btn) {
        form.dataset.lslSubmitToken = tok;
        btn.click();
        return true;
      }
    }
    return false;
  }, token);
  if (!clicked) {
    throw new Error("Compose submit button not found");
  }
  await page.waitFor(
    (tok) => {
      const pending = document.querySelector(`form[data-lsl-submit-token="${tok}"]`);
      if (!pending) return true;
      const dlg = pending.closest("dialog");
      if (dlg && !dlg.open) return true;
      return false;
    },
    { args: [token], timeoutMs: 5000, label: "compose form submission settle" },
  );
}

async function findBottomTabBar(page) {
  return page.eval(() => {
    const candidates = Array.from(
      document.querySelectorAll("[role='tablist'], nav.bottom-tabs, nav.mobile-tab-bar, .bottom-tab-bar"),
    );
    for (const el of candidates) {
      const st = getComputedStyle(el);
      if (st.display === "none" || st.visibility === "hidden") continue;
      const r = el.getBoundingClientRect();
      if (r.width <= 0 || r.height <= 0) continue;
      const tabs = Array.from(el.querySelectorAll("[role='tab'], button")).map((t) => {
        const tr = t.getBoundingClientRect();
        return {
          text: (t.textContent || "").trim(),
          mode: t.dataset?.mode || "",
          ariaSelected: t.getAttribute("aria-selected"),
          left: tr.left,
          top: tr.top,
          width: tr.width,
          height: tr.height,
        };
      });
      return {
        found: true,
        position: st.position,
        rect: { left: r.left, top: r.top, right: r.right, bottom: r.bottom, width: r.width, height: r.height },
        tabs,
      };
    }
    return { found: false };
  });
}

async function findModePagerInfo(page) {
  return page.eval(() => {
    const adv = document.querySelector("#adventure-view");
    const browse = document.querySelector("#browse-view");
    const wizard = document.querySelector("#wizard-view");
    const candidates = [
      document.querySelector("#mode-pager"),
      document.querySelector(".mode-pager"),
      document.querySelector(".modes-pager"),
      document.querySelector(".mode-track"),
      adv?.parentElement,
      document.querySelector("#main-content"),
    ].filter(Boolean);
    let pager = null;
    for (const el of candidates) {
      const st = getComputedStyle(el);
      if (st.scrollSnapType && st.scrollSnapType !== "none") {
        pager = {
          tag: el.tagName,
          id: el.id || "",
          className: el.className || "",
          scrollSnapType: st.scrollSnapType,
          overscrollBehaviorX: st.overscrollBehaviorX,
          scrollBehavior: st.scrollBehavior,
          scrollLeft: el.scrollLeft,
          scrollWidth: el.scrollWidth,
          clientWidth: el.clientWidth,
        };
        break;
      }
    }
    const paneInfo = (el) => {
      if (!el) return null;
      const r = el.getBoundingClientRect();
      return {
        inert: Boolean(el.inert || el.hasAttribute("inert")),
        hidden: Boolean(el.hidden),
        left: r.left,
        width: r.width,
        height: r.height,
      };
    };
    return {
      pager,
      panes: {
        adventure: paneInfo(adv),
        browse: paneInfo(browse),
        wizard: paneInfo(wizard),
      },
    };
  });
}

async function clickHeaderSearchTrigger(page) {
  await page.clickByMatch(
    "header button, header a[role='button']",
    /search/i,
    { touch: true, label: "Header Search button" },
  );
}

async function clickHeaderOverflowTrigger(page) {
  await page.clickByMatch(
    "header button",
    /\u22ef|\u2026|\.\.\.|more|overflow|menu|options/i,
    { touch: true, label: "Header overflow (⋯) button" },
  );
}

const BROWSE_SEARCH_INPUT_SELECTOR =
  "#browse-search-input, #browse-content input[type='search'], #browse-content input[name='q'], #browse-content input[placeholder*='search' i]";

async function submitBrowseSearchIfPresent(page, { pressEnterIfNoButton = false } = {}) {
  const btnVisible = await page.eval(() => {
    const btn =
      document.querySelector("#browse-search-btn") ||
      document.querySelector("#browse-content form button[type='submit']");
    if (!btn || btn.inert || btn.closest("[inert]")) return false;
    const st = getComputedStyle(btn);
    const r = btn.getBoundingClientRect();
    return st.display !== "none" && st.visibility !== "hidden" && r.width > 0 && r.height > 0;
  });
  if (btnVisible) {
    await page.click("#browse-search-btn, #browse-content form button[type='submit']", {
      label: "Browse search submit button",
    });
  } else if (pressEnterIfNoButton) {
    await page.pressKey("Enter");
  }
}

async function triggerBrowseSearch(page, query, { submit = true } = {}) {
  await page.fill(BROWSE_SEARCH_INPUT_SELECTOR, query);
  if (submit) {
    await submitBrowseSearchIfPresent(page, { pressEnterIfNoButton: true });
  }
}

async function setBrowseKindFilter(page, kindName) {
  const selectVisible = await page.eval(() => {
    const sel = document.querySelector("#browse-search-kind");
    if (!sel || sel.inert || sel.closest("[inert]")) return false;
    const st = getComputedStyle(sel);
    const r = sel.getBoundingClientRect();
    return st.display !== "none" && st.visibility !== "hidden" && r.width > 0 && r.height > 0;
  });
  if (selectVisible) {
    await page.fill("#browse-search-kind", kindName);
    return;
  }
  const clicked = await page.eval((kind) => {
    const re = new RegExp(`^${kind}s?$`, "i");
    const btns = Array.from(document.querySelectorAll("#browse-content button")).filter(
      (b) => !b.closest(".record-card") && !b.inert && !b.closest("[inert]"),
    );
    for (const b of btns) {
      const st = getComputedStyle(b);
      const r = b.getBoundingClientRect();
      if (st.display === "none" || st.visibility === "hidden" || r.width <= 0 || r.height <= 0) continue;
      const dataKind = (b.dataset?.kind || "").toLowerCase();
      const label = (b.textContent || "").trim();
      if (dataKind === kind.toLowerCase() || re.test(label)) {
        b.click();
        return true;
      }
    }
    return false;
  }, kindName);
  if (!clicked) {
    throw new Error(`Expected visible #browse-search-kind <select> or kind filter pill for '${kindName}'`);
  }
}

export function registerTests(suite) {
  // =========================================================================
  // FEATURE 11: Clean excerpts & category filter pills in Browse (5 T1 + 5 T2)
  // =========================================================================

  suite.test({
    id: "F11-T1-01",
    feature: 11,
    tier: 1,
    title: "Browse cards strip raw Markdown syntax via markdownExcerpt",
    tags: ["browse", "markdown", "mobile-ux"],
    fn: async ({ assert }) => {
      await withBrowserPage({ viewport: "mobile", urlPath: "/?world=blog-wiki&mode=browse" }, async (page) => {
        const cards = await getBrowseCardsInfo(page);
        assert.assert.ok(cards.length >= 2, `Expected >= 2 Browse cards, got ${cards.length}`);
        for (const c of cards) {
          assert.assert.ok(
            !c.body.includes("##") && !c.body.includes("[[") && !c.body.includes("]]") && !c.body.includes("**"),
            `Browse card '${c.title}' contains raw Markdown syntax in excerpt: ${c.body}`,
          );
        }
        assert.assert.ok(
          cards.some((c) => c.body.includes("Portable Dispatches") || c.body.includes("Five-Phase Pipeline")),
          "Expected clean prose excerpt text from markdown body",
        );
        page.assertClean("F11-T1-01");
      });
    },
  });

  suite.test({
    id: "F11-T1-02",
    feature: 11,
    tier: 1,
    title: "Browse directory cards omit DB chrome (id:, Slug:, Inspect in Adventure, Edit in Wizard)",
    tags: ["browse", "ux"],
    fn: async ({ assert }) => {
      await withBrowserPage({ viewport: "mobile", urlPath: "/?world=blog-wiki&mode=browse" }, async (page) => {
        const cards = await getBrowseCardsInfo(page);
        assert.assert.ok(cards.length >= 2, "Expected Browse cards");
        for (const c of cards) {
          assert.assert.ok(!/\bid:[a-z0-9-]+/i.test(c.fullText), `Card '${c.title}' leaks raw id: chrome: ${c.fullText}`);
          assert.assert.ok(!/\bSlug:\s*/i.test(c.fullText), `Card '${c.title}' leaks raw Slug: label`);
          assert.assert.ok(!c.buttons.includes("Inspect in Adventure"), `Card '${c.title}' should not expose 'Inspect in Adventure'`);
          assert.assert.ok(!c.buttons.includes("Edit in Wizard"), `Card '${c.title}' should not expose 'Edit in Wizard'`);
        }
        page.assertClean("F11-T1-02");
      });
    },
  });

  suite.test({
    id: "F11-T1-03",
    feature: 11,
    tier: 1,
    title: "blog-wiki Browse defaults to All scope per IR defaultScope",
    tags: ["browse", "ir"],
    fn: async ({ assert }) => {
      await withBrowserPage({ viewport: "mobile", urlPath: "/?world=blog-wiki&mode=browse" }, async (page) => {
        const cards = await getBrowseCardsInfo(page);
        const titles = cards.map((c) => c.title);
        assert.assert.ok(
          titles.some((t) => t.includes("Hello Racket World")),
          `Expected Post 'Hello Racket World' in default Browse view, got: ${JSON.stringify(titles)}`,
        );
        await page.click('#browse-content button[data-blog-tab="wiki"]', { label: "Reference Wiki tab" });
        const wikiCards = await getBrowseCardsInfo(page);
        const wikiTitles = wikiCards.map((c) => c.title);
        assert.assert.ok(
          wikiTitles.some((t) => t.includes("Rulebook Lifecycle Reference")),
          `Expected WikiPage 'Rulebook Lifecycle Reference' in Reference Wiki view, got: ${JSON.stringify(wikiTitles)}`,
        );
        page.assertClean("F11-T1-03");
      });
    },
  });

  suite.test({
    id: "F11-T1-04",
    feature: 11,
    tier: 1,
    title: "Room and category filter pills render dynamically from world IR",
    tags: ["browse", "pills"],
    fn: async ({ assert }) => {
      await withBrowserPage({ viewport: "mobile", urlPath: "/?world=blog-wiki&mode=browse" }, async (page) => {
        const pills = await page.eval(() =>
          Array.from(document.querySelectorAll("#browse-content button, #browse-sitemap-sidebar button")).map((b) => ({
            text: (b.textContent || "").trim(),
            pressed: b.getAttribute("aria-pressed"),
            selected: b.getAttribute("aria-selected"),
          })),
        );
        const hasDispatches = pills.some((p) => /\bdispatches\b/i.test(p.text));
        const hasRefWiki = pills.some((p) => /reference wiki/i.test(p.text));
        const hasWiki = pills.some((p) => /wiki archive|\/wiki/i.test(p.text));
        assert.assert.ok(hasDispatches && hasRefWiki && hasWiki, `Expected blog/wiki navigation pills, got: ${JSON.stringify(pills)}`);
        page.assertClean("F11-T1-04");
      });
    },
  });

  suite.test({
    id: "F11-T1-05",
    feature: 11,
    tier: 1,
    title: "Non-content world (leftys-bar) respects room/all scope cleanly",
    tags: ["browse", "leftys-bar"],
    fn: async ({ assert }) => {
      await withBrowserPage({ viewport: "mobile", urlPath: "/?world=leftys-bar&mode=browse" }, async (page) => {
        const initialCards = await getBrowseCardsInfo(page);
        assert.assert.ok(initialCards.some((c) => c.title.includes("ID Card")), "Expected Back Alley items in initial Browse");
        await page.clickByMatch("#browse-content button", /\ball\b/i, { label: "All records pill" });
        const allCards = await getBrowseCardsInfo(page);
        assert.assert.ok(
          allCards.some((c) => c.title.includes("House Ale") || c.title.includes("Reserve Bourbon")),
          "Expected /bar and /vip records after switching scope to All",
        );
        page.assertClean("F11-T1-05");
      });
    },
  });

  suite.test({
    id: "F11-T2-01",
    feature: 11,
    tier: 2,
    title: "Clicking category filter pills filters visible cards to matching room/category",
    tags: ["browse", "pills"],
    fn: async ({ assert }) => {
      await withBrowserPage({ viewport: "mobile", urlPath: "/?world=blog-wiki&mode=browse" }, async (page) => {
        await page.clickByMatch("#browse-content button, #browse-sitemap-sidebar button", /reference wiki|wiki archive|\/wiki/i, { label: "Wiki Archive pill" });
        const wikiCards = await getBrowseCardsInfo(page);
        assert.assert.ok(wikiCards.some((c) => c.title.includes("Rulebook Lifecycle Reference")));
        assert.assert.ok(!wikiCards.some((c) => c.title.includes("Hello Racket World")));

        await page.clickByMatch("#browse-content button, #browse-sitemap-sidebar button", /^(dispatches|all dispatches)\b/i, { label: "Dispatches pill" });
        const allCards = await getBrowseCardsInfo(page);
        assert.assert.ok(allCards.some((c) => c.title.includes("Hello Racket World")));
        page.assertClean("F11-T2-01");
      });
    },
  });

  suite.test({
    id: "F11-T2-02",
    feature: 11,
    tier: 2,
    title: "Custom non-showcase content world gets identical clean excerpts and category pills",
    tags: ["browse", "custom-world"],
    fn: async ({ assert }) => {
      await withBrowserPage({ viewport: "mobile", urlPath: "/?world=leftys-bar&mode=browse" }, async (page) => {
        const res = await page.eval((src) => window.lslApp.loadCustomWorld(src, "custom"), CUSTOM_CONTENT_WORLD_LSL);
        assert.assert.equal(res?.ok, true, `Custom world load failed: ${JSON.stringify(res?.errors)}`);
        await page.eval(() => window.lslApp.setMode("browse"));
        await page.waitFor(() => document.querySelectorAll("#browse-content .record-card").length >= 1, { label: "custom browse cards" });

        const cards = await getBrowseCardsInfo(page);
        const noteOne = cards.find((c) => c.title.includes("Field Note One"));
        assert.assert.ok(noteOne, `Expected Field Note One card, got ${JSON.stringify(cards)}`);
        assert.assert.ok(
          !noteOne.body.includes("##") && !noteOne.body.includes("[[") && !noteOne.body.includes("**"),
          `Custom world card contains raw Markdown: ${noteOne.body}`,
        );
        const pills = await page.eval(() =>
          Array.from(document.querySelectorAll("#browse-content button")).map((b) => (b.textContent || "").trim()),
        );
        assert.assert.ok(pills.some((p) => /study|\/study/i.test(p)), `Expected Study pill, got ${JSON.stringify(pills)}`);
        page.assertClean("F11-T2-02");
      });
    },
  });

  suite.test({
    id: "F11-T2-03",
    feature: 11,
    tier: 2,
    title: "Live instant search filters Wiki directory and clearing restores full list",
    tags: ["browse", "search"],
    fn: async ({ assert }) => {
      await withBrowserPage({ viewport: "mobile", urlPath: "/?world=blog-wiki&mode=browse" }, async (page) => {
        await page.fill("#browse-search-input", "Rulebook");
        await page.waitFor(
          () => {
            const text = document.querySelector("#browse-content")?.textContent || "";
            return text.includes("Rulebook Lifecycle Reference") && !text.includes("Hello Racket World");
          },
          { timeoutMs: 2500, label: "instant search filter for Rulebook" },
        );
        await page.fill("#browse-search-input", "");
        await page.waitFor(
          () => (document.querySelector("#browse-content")?.textContent || "").includes("Hello Racket World"),
          { timeoutMs: 2500, label: "restored list after clearing search" },
        );
        page.assertClean("F11-T2-03");
      });
    },
  });

  suite.test({
    id: "F11-T2-04",
    feature: 11,
    tier: 2,
    title: "Search with kind filter narrows results by content kind accurately",
    tags: ["browse", "search"],
    fn: async ({ assert }) => {
      await withBrowserPage({ viewport: "desktop", urlPath: "/?world=blog-wiki&mode=browse" }, async (page) => {
        await triggerBrowseSearch(page, "Portable", { submit: false });
        await setBrowseKindFilter(page, "post");
        await submitBrowseSearchIfPresent(page, { pressEnterIfNoButton: true });
        await page.waitFor(
          () => {
            const searchPanel = document.querySelector(".browse-search-results");
            const sel = searchPanel
              ? ".browse-search-results .search-hit-card .record-card-title"
              : "#browse-content .record-card .record-card-title";
            return Array.from(document.querySelectorAll(sel)).some((el) =>
              (el.textContent || "").includes("Portable Compiler Notes"),
            );
          },
          { timeoutMs: 2500, label: "Post search results" },
        );

        await setBrowseKindFilter(page, "wikipage");
        await submitBrowseSearchIfPresent(page, { pressEnterIfNoButton: false });
        await page.waitFor(
          () => {
            const searchPanel = document.querySelector(".browse-search-results");
            const sel = searchPanel
              ? ".browse-search-results .search-hit-card .record-card-title"
              : "#browse-content .record-card .record-card-title";
            const titles = Array.from(document.querySelectorAll(sel)).map((el) =>
              (el.textContent || "").trim(),
            );
            return !titles.some((t) => t.includes("Portable Compiler Notes"));
          },
          { timeoutMs: 2500, label: "WikiPage kind filter excludes Post" },
        );
        page.assertClean("F11-T2-04");
      });
    },
  });

  suite.test({
    id: "F11-T2-05",
    feature: 11,
    tier: 2,
    title: "tiny-linkedin Browse renders clean cards and safe external links without DB chrome",
    tags: ["browse", "tiny-linkedin"],
    fn: async ({ assert }) => {
      await withBrowserPage({ viewport: "mobile", urlPath: "/?world=tiny-linkedin&mode=browse" }, async (page) => {
        const cards = await getBrowseCardsInfo(page);
        const grace = cards.find((c) => c.title.includes("Grace Hopper"));
        assert.assert.ok(grace, "Expected Grace Hopper card in tiny-linkedin Browse");
        assert.assert.ok(!/\bid:[a-z0-9-]+/i.test(grace.fullText), "Card should omit id: chrome");
        assert.assert.ok(!grace.buttons.includes("Inspect in Adventure"), "Card should omit Inspect in Adventure button");
        const hasLinks = await page.eval(() =>
          Boolean(document.querySelector("#browse-content a[href^='https://'], #browse-content a[href^='mailto:']")),
        );
        assert.assert.ok(hasLinks, "Expected safe https:// and mailto: links on tiny-linkedin cards");
        page.assertClean("F11-T2-05");
      });
    },
  });

  suite.test({
    id: "F11-T2-06",
    feature: 11,
    tier: 2,
    title: "Mobile 390x844 nsfw-catalog and webapp-tutorial render zero raw |--- and zero horizontal overflow",
    tags: ["browse", "markdown", "tables", "mobile-ux", "overflow"],
    fn: async ({ assert }) => {
      await withBrowserPage({ viewport: "mobile", urlPath: "/?world=nsfw-catalog&mode=browse" }, async (page) => {
        const listMetrics = await page.eval(() => ({
          innerWidth: window.innerWidth,
          scrollWidth: document.documentElement.scrollWidth,
          browseText: document.querySelector("#browse-content")?.textContent || "",
        }));
        assert.assert.equal(listMetrics.innerWidth, 390, `Expected innerWidth 390, got ${listMetrics.innerWidth}`);
        assert.assert.ok(
          listMetrics.scrollWidth <= listMetrics.innerWidth,
          `nsfw-catalog Browse list horizontal overflow: scrollWidth=${listMetrics.scrollWidth} > innerWidth=${listMetrics.innerWidth}`,
        );
        assert.assert.equal(listMetrics.browseText.includes("|---"), false, "nsfw-catalog Browse list leaks raw |---");
        page.assertClean("F11-T2-06-nsfw-catalog-list");

        await page.click("#shop-tab-benchmarks", { label: "Benchmarks tab" });
        await page.waitFor(
          () => Boolean(document.querySelector("#shop-benchmarks-view .md-table-wrap table.md-table")),
          { timeoutMs: 3000, label: "nsfw-catalog Benchmarks table" },
        );
        const readerMetrics = await page.eval(() => {
          const reader =
            document.querySelector("#shop-benchmarks-view .article-reader") ||
            document.querySelector("#shop-benchmarks-view") ||
            document.querySelector("#browse-article-reader");
          return {
            innerWidth: window.innerWidth,
            scrollWidth: document.documentElement.scrollWidth,
            readerText: reader?.textContent || "",
            tableCount: reader ? reader.querySelectorAll(".md-table-wrap table.md-table").length : 0,
            thCount: reader ? reader.querySelectorAll(".md-table-wrap table.md-table th").length : 0,
          };
        });
        assert.assert.ok(readerMetrics.tableCount >= 1 && readerMetrics.thCount === 7, `Expected 7-col .md-table in nsfw-catalog reader, got ${JSON.stringify(readerMetrics)}`);
        assert.assert.equal(readerMetrics.readerText.includes("|---"), false, "nsfw-catalog Benchmark Telemetry leaks raw |---");
        assert.assert.ok(
          readerMetrics.scrollWidth <= readerMetrics.innerWidth,
          `nsfw-catalog Benchmark Telemetry horizontal overflow: scrollWidth=${readerMetrics.scrollWidth} > innerWidth=${readerMetrics.innerWidth}`,
        );
        page.assertClean("F11-T2-06-nsfw-catalog");
      });

      await withBrowserPage({ viewport: "mobile", urlPath: "/?world=webapp-tutorial&mode=browse" }, async (page) => {
        const listMetrics = await page.eval(() => ({
          innerWidth: window.innerWidth,
          scrollWidth: document.documentElement.scrollWidth,
          browseText: document.querySelector("#browse-content")?.textContent || "",
        }));
        assert.assert.equal(listMetrics.innerWidth, 390, `Expected innerWidth 390, got ${listMetrics.innerWidth}`);
        assert.assert.ok(
          listMetrics.scrollWidth <= listMetrics.innerWidth,
          `webapp-tutorial Browse list horizontal overflow: scrollWidth=${listMetrics.scrollWidth} > innerWidth=${listMetrics.innerWidth}`,
        );
        assert.assert.equal(listMetrics.browseText.includes("|---"), false, "webapp-tutorial Browse list leaks raw |---");

        await openBrowseArticleByTitle(page, "11. High-Performance Zero-JS Storefront: NextStar For Workgroups 3.11");
        const readerMetrics = await page.eval(() => ({
          innerWidth: window.innerWidth,
          scrollWidth: document.documentElement.scrollWidth,
          readerText: document.querySelector("#browse-article-reader")?.textContent || "",
        }));
        assert.assert.equal(readerMetrics.readerText.includes("|---"), false, "webapp-tutorial reader leaks raw |---");
        assert.assert.ok(
          readerMetrics.scrollWidth <= readerMetrics.innerWidth,
          `webapp-tutorial reader horizontal overflow: scrollWidth=${readerMetrics.scrollWidth} > innerWidth=${readerMetrics.innerWidth}`,
        );
        page.assertClean("F11-T2-06-webapp-tutorial");
      });
    },
  });

  // =========================================================================
  // FEATURE 12: Zero-ejection + New <Kind> & inline redlink creation
  // =========================================================================

  suite.test({
    id: "F12-T1-01",
    feature: 12,
    tier: 1,
    title: "Persistent + New <Kind> trigger present in Browse for content worlds",
    tags: ["browse", "create"],
    fn: async ({ assert }) => {
      await withBrowserPage({ viewport: "mobile", urlPath: "/?world=blog-wiki&mode=browse" }, async (page) => {
        const btnText = await page.eval(() => {
          const btns = Array.from(document.querySelectorAll("#browse-content button"));
          const match = btns.find((b) => /^\+\s*new\b/i.test((b.textContent || "").trim()));
          return match ? match.textContent.trim() : null;
        });
        assert.assert.ok(btnText, "Expected persistent '+ New <Kind>' button inside Browse");
        page.assertClean("F12-T1-01");
      });
    },
  });

  suite.test({
    id: "F12-T1-02",
    feature: 12,
    tier: 1,
    title: "Clicking + New <Kind> opens composer inside Browse without Wizard ejection",
    tags: ["browse", "create", "no-ejection"],
    fn: async ({ assert }) => {
      await withBrowserPage({ viewport: "mobile", urlPath: "/?world=blog-wiki&mode=browse" }, async (page) => {
        await openBrowseComposeSheet(page);
        const mode = await page.eval(() => window.lslApp.getMode());
        assert.assert.equal(mode, "browse", `Expected mode to remain 'browse', got '${mode}'`);
        page.assertClean("F12-T1-02");
      });
    },
  });

  suite.test({
    id: "F12-T1-03",
    feature: 12,
    tier: 1,
    title: "Compose title auto-generates slug preview via slugification",
    tags: ["browse", "create", "slug"],
    fn: async ({ assert }) => {
      await withBrowserPage({ viewport: "mobile", urlPath: "/?world=blog-wiki&mode=browse" }, async (page) => {
        await openBrowseComposeSheet(page);
        const filled = await fillComposeForm(page, { title: "Field Notes 2026" });
        assert.assert.equal(filled.slugVal, "field-notes-2026");
        page.assertClean("F12-T1-03");
      });
    },
  });

  suite.test({
    id: "F12-T1-04",
    feature: 12,
    tier: 1,
    title: "Unresolved [[redlink]] renders with missing-wikilink semantics inside Browse article",
    tags: ["browse", "redlink"],
    fn: async ({ assert }) => {
      await withBrowserPage({ viewport: "mobile", urlPath: "/?world=leftys-bar&mode=browse" }, async (page) => {
        await page.eval((src) => window.lslApp.loadCustomWorld(src, "custom"), CUSTOM_CONTENT_WORLD_LSL);
        await page.eval(() => window.lslApp.setMode("browse"));
        await openBrowseArticleByTitle(page, "Field Note One");
        const missing = await page.eval(() => {
          const el = document.querySelector("#browse-article-reader a.wikilink-missing");
          return el ? { text: el.textContent, target: el.dataset.wikilinkMissing || "" } : null;
        });
        assert.assert.ok(missing, "Expected a.wikilink-missing inside rendered article");
        assert.assert.ok(missing.target.includes("missing-glossary"));
        page.assertClean("F12-T1-04");
      });
    },
  });

  suite.test({
    id: "F12-T1-05",
    feature: 12,
    tier: 1,
    title: "Zero-match search in Browse offers inline creation without Wizard redirect",
    tags: ["browse", "search", "no-ejection"],
    fn: async ({ assert }) => {
      await withBrowserPage({ viewport: "mobile", urlPath: "/?world=blog-wiki&mode=browse" }, async (page) => {
        await triggerBrowseSearch(page, "Nonexistent Topic XYZ");
        await page.waitFor(
          () => (document.querySelector("#browse-content")?.textContent || "").includes("Nonexistent Topic XYZ"),
          { timeoutMs: 2500, label: "empty search prompt" },
        );
        const browseText = await page.text("#browse-content");
        assert.assert.ok(!/switch to wizard/i.test(browseText), "Browse must not tell users to switch to Wizard");
        const hasCreateBtn = await page.eval(() =>
          Array.from(document.querySelectorAll("#browse-content button")).some((b) =>
            /create|new/i.test(b.textContent || ""),
          ),
        );
        assert.assert.ok(hasCreateBtn, "Expected inline '+ Create ...' button on zero-match search");
        page.assertClean("F12-T1-05");
      });
    },
  });

  suite.test({
    id: "F12-T2-01",
    feature: 12,
    tier: 2,
    title: "Clicking inline [[redlink]] opens prefilled creation sheet inside Wiki mode",
    tags: ["browse", "redlink", "no-ejection"],
    fn: async ({ assert }) => {
      await withBrowserPage({ viewport: "mobile", urlPath: "/?world=leftys-bar&mode=browse" }, async (page) => {
        await page.eval((src) => window.lslApp.loadCustomWorld(src, "custom"), CUSTOM_CONTENT_WORLD_LSL);
        await page.eval(() => window.lslApp.setMode("browse"));
        await openBrowseArticleByTitle(page, "Field Note One");
        await page.click("#browse-article-reader a.wikilink-missing", { label: "missing wikilink" });

        await page.waitFor(
          () => {
            const scopes = [document.querySelector("#browse-content"), ...Array.from(document.querySelectorAll("dialog[open]"))].filter(Boolean);
            return scopes.some((s) => s.querySelector("input[name='title'], input[id*='title']"));
          },
          { timeoutMs: 2500, label: "inline redlink composer" },
        );
        const mode = await page.eval(() => window.lslApp.getMode());
        assert.assert.equal(mode, "browse", `Redlink click ejected from 'browse' to '${mode}'`);
        const prefill = await page.eval(() => {
          const scopes = [...Array.from(document.querySelectorAll("dialog[open]")), document.querySelector("#browse-content")].filter(Boolean);
          for (const s of scopes) {
            const t = s.querySelector("input[name='title'], input[id*='title']");
            const sl = s.querySelector("input[name='slug'], input[id*='slug']");
            if (t || sl) return { title: t?.value || "", slug: sl?.value || "" };
          }
          return null;
        });
        assert.assert.ok(
          prefill && /missing/i.test(`${prefill.title} ${prefill.slug}`),
          `Expected prefilled redlink title/slug, got: ${JSON.stringify(prefill)}`,
        );
        page.assertClean("F12-T2-01");
      });
    },
  });

  suite.test({
    id: "F12-T2-02",
    feature: 12,
    tier: 2,
    title: "Unauthenticated + New submission returns 401, preserves draft, and shows 1-tap unlock",
    tags: ["browse", "create", "401"],
    fn: async ({ assert }) => {
      await withBrowserPage({ viewport: "mobile", urlPath: "/?world=blog-wiki&mode=browse" }, async (page) => {
        await openBrowseComposeSheet(page);
        await fillComposeForm(page, {
          title: "Draft Protocol",
          body: "Preserved draft body text.",
        });
        await submitComposeForm(page);
        await page.waitFor(
          () => {
            const scopes = [
              ...Array.from(document.querySelectorAll("dialog[open]")),
              document.querySelector("#browse-content"),
            ].filter(Boolean);
            return scopes.some(
              (s) =>
                Boolean(s.querySelector(".dialog-error")) &&
                Boolean(
                  s.querySelector("#compose-unlock-btn") ||
                    Array.from(s.querySelectorAll("button")).some((btn) =>
                      /unlock|badge/i.test(btn.textContent || ""),
                    ),
                ),
            );
          },
          { timeoutMs: 5000, label: "401 inline error and 1-tap unlock button" },
        );

        const stateAfter = await page.eval(() => {
          const scopes = [...Array.from(document.querySelectorAll("dialog[open]")), document.querySelector("#browse-content")].filter(Boolean);
          for (const s of scopes) {
            const t = s.querySelector("input[name='title'], input[id*='title']");
            const b = s.querySelector("textarea[name='body'], textarea[id*='body']");
            if (!t && !b) continue;
            const unlockBtn = Array.from(s.querySelectorAll("button")).find((btn) =>
              /unlock|badge/i.test(btn.textContent || ""),
            );
            return {
              title: t?.value || "",
              body: b?.value || "",
              text: s.textContent || "",
              hasUnlock: Boolean(unlockBtn),
            };
          }
          return null;
        });
        assert.assert.ok(stateAfter, "Compose form should remain open after 401");
        assert.assert.equal(stateAfter.title, "Draft Protocol");
        assert.assert.equal(stateAfter.body, "Preserved draft body text.");
        assert.assert.ok(stateAfter.hasUnlock, "Expected inline 1-tap unlock button on 401");
        page.assertClean("F12-T2-02");
      });
    },
  });

  suite.test({
    id: "F12-T2-03",
    feature: 12,
    tier: 2,
    title: "Tapping 1-tap unlock inside + New sheet unlocks and submits preserved draft cleanly",
    tags: ["browse", "create", "unlock"],
    fn: async ({ assert }) => {
      await withBrowserPage({ viewport: "mobile", urlPath: "/?world=blog-wiki&mode=browse" }, async (page) => {
        await openBrowseComposeSheet(page);
        await fillComposeForm(page, {
          title: "Draft Protocol",
          body: "Preserved protocol body.",
          published: true,
        });
        await submitComposeForm(page);

        await page.clickByMatch(
          "dialog[open] button, #browse-content button",
          /unlock|author badge/i,
          { label: "Inline 1-tap unlock button" },
        );
        await page.waitFor(() => Boolean(window.lslApp.getScene()?.flags?.authenticated), { label: "authenticated true" });
        const formStillOpen = await page.eval(() => {
          const scopes = [...Array.from(document.querySelectorAll("dialog[open]")), document.querySelector("#browse-content")].filter(Boolean);
          return scopes.some((s) =>
            Array.from(s.querySelectorAll("form")).some((f) => Boolean(f.querySelector("textarea[name='body'], textarea[id*='body']"))),
          );
        });
        if (formStillOpen) {
          await submitComposeForm(page);
        }

        await page.waitFor(
          () => (document.querySelector("#browse-content")?.textContent || "").includes("Draft Protocol"),
          { label: "Draft Protocol created in Browse" },
        );
        assert.assert.equal(await page.eval(() => window.lslApp.getMode()), "browse");
        page.assertClean("F12-T2-03");
      });
    },
  });

  suite.test({
    id: "F12-T2-04",
    feature: 12,
    tier: 2,
    title: "Creating a page from zero-match search pre-fills query and resolves search",
    tags: ["browse", "search", "create"],
    fn: async ({ assert }) => {
      await withBrowserPage({ viewport: "mobile", urlPath: "/?world=blog-wiki&mode=browse" }, async (page) => {
        await page.eval(() => window.lslApp.runAction("use", "author-badge", null, {}, "USE Author Badge"));
        await triggerBrowseSearch(page, "Protocol Spec");
        await page.waitFor(
          () =>
            Array.from(document.querySelectorAll("#browse-content button")).some((b) =>
              /create.*protocol spec|^\+\s*create/i.test(b.textContent || ""),
            ),
          { timeoutMs: 2500, label: "Zero-match inline create button" },
        );
        await page.clickByMatch(
          "#browse-content button",
          /create.*protocol spec|^\+\s*create/i,
          { label: "Zero-match inline create button" },
        );
        await page.waitFor(
          () => {
            const scopes = [...Array.from(document.querySelectorAll("dialog[open]")), document.querySelector("#browse-content")].filter(Boolean);
            return scopes.some((s) => {
              const t = s.querySelector("input[name='title'], input[id*='title']");
              return t && /protocol spec/i.test(t.value);
            });
          },
          { timeoutMs: 2500, label: "prefilled Protocol Spec composer" },
        );
        await fillComposeForm(page, { title: "Protocol Spec", body: "Full protocol specification.", published: true });
        await submitComposeForm(page);
        await page.waitFor(
          () => window.lslApp.getScene().allThings.some((t) => /protocol spec/i.test(t.properties?.title || t.name)),
          { label: "Protocol Spec saved in world" },
        );
        page.assertClean("F12-T2-04");
      });
    },
  });

  suite.test({
    id: "F12-T2-05",
    feature: 12,
    tier: 2,
    title: "Custom world with custom kind of content uses + New <Kind> without special-casing",
    tags: ["browse", "create", "custom-world"],
    fn: async ({ assert }) => {
      await withBrowserPage({ viewport: "mobile", urlPath: "/?world=leftys-bar&mode=browse" }, async (page) => {
        await page.eval((src) => window.lslApp.loadCustomWorld(src, "custom"), CUSTOM_CONTENT_WORLD_LSL);
        await page.eval(() => window.lslApp.setMode("browse"));
        await page.clickByMatch("#browse-content button", /\+\s*new\s+memo/i, { label: "+ New Memo button" });
        await page.eval(() => window.lslApp.runAction("use", "brass-key", null, {}, "USE Brass Key"));
        await fillComposeForm(page, {
          title: "Field Memo Three",
          body: "Custom kind created in Browse.",
          published: true,
        });
        await submitComposeForm(page);
        await page.waitFor(
          () => (document.querySelector("#browse-content")?.textContent || "").includes("Field Memo Three"),
          { label: "Field Memo Three in custom Browse" },
        );
        assert.assert.equal(await page.eval(() => window.lslApp.getMode()), "browse");
        page.assertClean("F12-T2-05");
      });
    },
  });

  // =========================================================================
  // FEATURE 13: In-world Adventure SEARCH catalog, CREATE sheet & 401 recovery
  // =========================================================================

  suite.test({
    id: "F13-T1-01",
    feature: 13,
    tier: 1,
    title: "SEARCH verb is enabled in Adventure mode for blog-wiki and custom content worlds",
    tags: ["adventure", "verbs"],
    fn: async ({ assert }) => {
      await withBrowserPage({ viewport: "desktop", urlPath: "/?world=blog-wiki&mode=adventure" }, async (page) => {
        const verbs = await page.eval(() =>
          Array.from(document.querySelectorAll("#verb-grid button.verb-btn")).map((b) => b.dataset.verb),
        );
        for (const req of ["search", "read", "edit", "create"]) {
          assert.assert.ok(verbs.includes(req), `Expected verb '${req}' in blog-wiki verb grid, got ${JSON.stringify(verbs)}`);
        }
        page.assertClean("F13-T1-01");
      });
    },
  });

async function ensureClassicControlsOpen(page) {
  const st = await page.eval(() => ({
    classicOpen: Boolean(document.querySelector("#classic-controls-drawer")?.open),
    verbOpen: Boolean(document.querySelector("#mobile-verb-drawer")?.open),
    isMobile: window.innerWidth < 768,
  }));
  if (!st.classicOpen) {
    await page.click("#classic-controls-drawer > summary", { label: "Expand classic controls drawer" });
    await page.waitFor(() => Boolean(document.querySelector("#classic-controls-drawer")?.open), {
      label: "#classic-controls-drawer open",
    });
  }
  if (st.isMobile && !st.verbOpen) {
    await page.click("#mobile-verb-drawer > summary", { label: "Expand mobile verb drawer" });
    await page.waitFor(() => Boolean(document.querySelector("#mobile-verb-drawer")?.open), {
      label: "#mobile-verb-drawer open",
    });
  }
}

  suite.test({
    id: "F13-T1-02",
    feature: 13,
    tier: 1,
    title: "Clicking SEARCH in Adventure opens in-world Card Catalog modal without mode switch",
    tags: ["adventure", "search", "no-ejection"],
    fn: async ({ assert }) => {
      await withBrowserPage({ viewport: "desktop", urlPath: "/?world=blog-wiki&mode=adventure" }, async (page) => {
        await ensureClassicControlsOpen(page);
        await page.click("#verb-grid button[data-verb='search']", { label: "SEARCH verb button" });
        const mode = await page.eval(() => window.lslApp.getMode());
        assert.assert.equal(mode, "adventure", `Expected SEARCH to stay in 'adventure', got '${mode}'`);
        const modalOpen = await page.eval(() =>
          Array.from(document.querySelectorAll("dialog[open]")).some((d) =>
            Boolean(d.querySelector("input[type='search'], input[type='text']")),
          ),
        );
        assert.assert.ok(modalOpen, "Expected Card Catalog modal <dialog open> with search input");
        page.assertClean("F13-T1-02");
      });
    },
  });

  suite.test({
    id: "F13-T1-03",
    feature: 13,
    tier: 1,
    title: "Clicking CREATE in Adventure opens in-world Compose sheet without Wizard ejection",
    tags: ["adventure", "create", "no-ejection"],
    fn: async ({ assert }) => {
      await withBrowserPage({ viewport: "desktop", urlPath: "/?world=blog-wiki&mode=adventure" }, async (page) => {
        await ensureClassicControlsOpen(page);
        await page.click("#verb-grid button[data-verb='create']", { label: "CREATE verb button" });
        const mode = await page.eval(() => window.lslApp.getMode());
        assert.assert.equal(mode, "adventure", `Expected CREATE to stay in 'adventure', got '${mode}'`);
        const composeOpen = await page.eval(() =>
          Array.from(document.querySelectorAll("dialog[open]")).some((d) =>
            Boolean(d.querySelector("input[name='title'], input[id*='title']")),
          ),
        );
        assert.assert.ok(composeOpen, "Expected in-world Compose <dialog open> in Adventure");
        page.assertClean("F13-T1-03");
      });
    },
  });

  suite.test({
    id: "F13-T1-04",
    feature: 13,
    tier: 1,
    title: "401 edit inside #reader-dialog surfaces inline 1-tap unlockHint button",
    tags: ["adventure", "401", "unlock-hint"],
    fn: async ({ assert }) => {
      await withBrowserPage({ viewport: "desktop", urlPath: "/?world=blog-wiki&mode=adventure" }, async (page) => {
        await ensureClassicControlsOpen(page);
        await page.click("#verb-grid button[data-verb='edit']");
        await page.clickByMatch("#room-objects-list button", /Racket Dispatch/i, { label: "Racket Dispatch" });
        await page.waitFor(() => Boolean(document.querySelector("#reader-dialog[open] #reader-edit-form")), { label: "reader edit form" });
        await page.click("#reader-edit-save-btn");
        await page.waitFor(
          () => /Authentication required|Author Badge/i.test(document.querySelector("#reader-dialog")?.textContent || ""),
          { label: "401 message in reader-dialog" },
        );
        const hasUnlock = await page.eval(() =>
          Array.from(document.querySelectorAll("#reader-dialog button")).some((b) =>
            /author badge|unlock/i.test(b.textContent || ""),
          ),
        );
        assert.assert.ok(hasUnlock, "Expected inline 1-tap unlock button inside #reader-dialog on 401");
        page.assertClean("F13-T1-04");
      });
    },
  });

  suite.test({
    id: "F13-T1-05",
    feature: 13,
    tier: 1,
    title: "Room overflow (> 6 items) keeps Archive Shelf accessible in Adventure",
    tags: ["adventure", "archive-shelf"],
    fn: async ({ assert }) => {
      await withBrowserPage({ viewport: "desktop", urlPath: "/?world=blog-wiki&mode=adventure" }, async (page) => {
        await page.eval(async () => {
          await window.lslApp.runAction("use", "author-badge", null, {}, "USE Badge");
          for (let i = 1; i <= 4; i += 1) {
            await window.lslApp.runAction(
              "create",
              "post",
              null,
              { title: `Overflow Post ${i}`, slug: `overflow-${i}`, body: `Body ${i}`, published: true },
              `CREATE ${i}`,
            );
          }
        });
        await page.waitFor(() => Boolean(document.querySelector("#hotspot-layer .shelf-hotspot")), { label: "Archive Shelf hotspot" });
        await page.click("#hotspot-layer .shelf-hotspot");
        const shelfText = await page.text("#reader-dialog");
        assert.assert.ok(shelfText.includes("Archive Shelf"), "Expected Archive Shelf modal");
        page.assertClean("F13-T1-05");
      });
    },
  });

  suite.test({
    id: "F13-T2-01",
    feature: 13,
    tier: 2,
    title: "Card Catalog modal queries search action and opens Read directly in #reader-dialog",
    tags: ["adventure", "search", "reader"],
    fn: async ({ assert }) => {
      await withBrowserPage({ viewport: "desktop", urlPath: "/?world=blog-wiki&mode=adventure" }, async (page) => {
        await ensureClassicControlsOpen(page);
        await page.click("#verb-grid button[data-verb='search']");
        await page.waitFor(() => Boolean(document.querySelector("dialog[open] input[type='search'], dialog[open] input[type='text']")), { label: "Card Catalog input" });
        await page.fill("dialog[open] input[type='search'], dialog[open] input[type='text']", "Rulebook");
        await page.waitFor(
          () => (document.querySelector("dialog[open]")?.textContent || "").includes("Rulebook Lifecycle Reference"),
          { label: "Rulebook hit in Card Catalog" },
        );
        await page.clickByMatch("dialog[open] button", /^read\b/i, { label: "Read button in Card Catalog" });
        await page.waitFor(
          () => (document.querySelector("#reader-dialog[open]")?.textContent || "").includes("Five-Phase Pipeline"),
          { label: "Rulebook Lifecycle Reference in #reader-dialog" },
        );
        assert.assert.equal(await page.eval(() => window.lslApp.getMode()), "adventure");
        page.assertClean("F13-T2-01");
      });
    },
  });

  suite.test({
    id: "F13-T2-02",
    feature: 13,
    tier: 2,
    title: "Card Catalog Go action navigates Adventure stage to matching room",
    tags: ["adventure", "search", "navigation"],
    fn: async ({ assert }) => {
      await withBrowserPage({ viewport: "desktop", urlPath: "/?world=blog-wiki&mode=adventure" }, async (page) => {
        await ensureClassicControlsOpen(page);
        await page.click("#verb-grid button[data-verb='search']");
        await page.fill("dialog[open] input[type='search'], dialog[open] input[type='text']", "Routing");
        await page.waitFor(
          () => (document.querySelector("dialog[open]")?.textContent || "").includes("Filesystem Routing Guide"),
          { label: "Routing hit in Card Catalog" },
        );
        await page.clickByMatch("dialog[open] button", /^go\b/i, { label: "Go to room button in Card Catalog" });
        await page.waitFor(() => window.lslApp.getScene()?.room?.id === "wiki-archive", { label: "travel to wiki-archive" });
        page.assertClean("F13-T2-02");
      });
    },
  });

  suite.test({
    id: "F13-T2-03",
    feature: 13,
    tier: 2,
    title: "#reader-dialog 401 edit recovery preserves edits across 1-tap unlock and saves revision",
    tags: ["adventure", "401", "edit"],
    fn: async ({ assert }) => {
      await withBrowserPage({ viewport: "desktop", urlPath: "/?world=blog-wiki&mode=adventure" }, async (page) => {
        await ensureClassicControlsOpen(page);
        await page.click("#verb-grid button[data-verb='edit']");
        await page.clickByMatch("#room-objects-list button", /Racket Dispatch/i);
        await page.waitFor(() => Boolean(document.querySelector("#reader-edit-form")));
        await page.fill("#reader-dialog input[id*='title']", "Updated Racket World");
        await page.click("#reader-edit-save-btn");

        const preserved = await page.eval(() => document.querySelector("#reader-dialog input[id*='title']")?.value || "");
        assert.assert.equal(preserved, "Updated Racket World", "401 must preserve typed edits in #reader-dialog");

        await page.clickByMatch("#reader-dialog button", /author badge|unlock/i, { label: "1-tap unlock in #reader-dialog" });
        await page.waitFor(() => Boolean(window.lslApp.getScene()?.flags?.authenticated));
        const editFormStillOpen = await page.eval(() => Boolean(document.querySelector("#reader-dialog[open] #reader-edit-save-btn")));
        if (editFormStillOpen) {
          await page.click("#reader-edit-save-btn");
        }
        await page.waitFor(
          () =>
            !document.querySelector("#reader-edit-form") &&
            (document.querySelector("#reader-dialog")?.textContent || "").includes("Updated Racket World"),
          { label: "Updated title persisted after retry" },
        );
        page.assertClean("F13-T2-03");
      });
    },
  });

  suite.test({
    id: "F13-T2-04",
    feature: 13,
    tier: 2,
    title: "In-world CREATE sheet completes creation after 1-tap unlock without leaving Adventure",
    tags: ["adventure", "create", "unlock"],
    fn: async ({ assert }) => {
      await withBrowserPage({ viewport: "desktop", urlPath: "/?world=blog-wiki&mode=adventure" }, async (page) => {
        await ensureClassicControlsOpen(page);
        await page.click("#verb-grid button[data-verb='create']");
        await fillComposeForm(page, {
          title: "Adventure Post",
          body: "Created inside Adventure.",
          published: true,
        });
        await submitComposeForm(page);
        await page.clickByMatch("dialog[open] button", /author badge|unlock/i, { label: "1-tap unlock in Adventure CREATE" });
        await page.waitFor(() => Boolean(window.lslApp.getScene()?.flags?.authenticated));
        const createFormStillOpen = await page.eval(() =>
          Array.from(document.querySelectorAll("dialog[open] form")).some((f) =>
            Boolean(f.querySelector("textarea[name='body'], textarea[id*='body']")),
          ),
        );
        if (createFormStillOpen) {
          await submitComposeForm(page);
        }
        await page.waitFor(
          () => window.lslApp.getScene().allThings.some((t) => t.properties?.title === "Adventure Post"),
          { label: "Adventure Post created" },
        );
        assert.assert.equal(await page.eval(() => window.lslApp.getMode()), "adventure");
        page.assertClean("F13-T2-04");
      });
    },
  });

  suite.test({
    id: "F13-T2-05",
    feature: 13,
    tier: 2,
    title: "Custom .lsl world with custom unlock item gets unlockHint recovery in Adventure",
    tags: ["adventure", "custom-world", "unlock-hint"],
    fn: async ({ assert }) => {
      await withBrowserPage({ viewport: "desktop", urlPath: "/?world=leftys-bar&mode=adventure" }, async (page) => {
        await page.eval((src) => window.lslApp.loadCustomWorld(src, "custom"), CUSTOM_CONTENT_WORLD_LSL);
        await page.eval(() => window.lslApp.setMode("adventure"));
        await ensureClassicControlsOpen(page);
        await page.click("#verb-grid button[data-verb='edit']");
        await page.clickByMatch("#room-objects-list button", /Note One/i);
        await page.waitFor(() => Boolean(document.querySelector("#reader-edit-form")));
        await page.click("#reader-edit-save-btn");

        const unlockBtn = await page.eval(() => {
          const btn = Array.from(document.querySelectorAll("#reader-dialog button")).find((b) =>
            /brass key|unlock/i.test(b.textContent || ""),
          );
          return btn ? btn.textContent.trim() : null;
        });
        assert.assert.ok(unlockBtn && /brass key/i.test(unlockBtn), `Expected Brass Key unlock hint button, got: ${unlockBtn}`);
        await page.clickByMatch("#reader-dialog button", /brass key/i);
        await page.waitFor(() => Boolean(window.lslApp.getScene()?.flags?.authenticated));
        page.assertClean("F13-T2-05");
      });
    },
  });

  // =========================================================================
  // FEATURE 14: Wiki article view & history.pushState stack (5 T1 + 5 T2)
  // =========================================================================

  suite.test({
    id: "F14-T1-01",
    feature: 14,
    tier: 1,
    title: "Article reader applies comfortable reading measure (<= 65ch / <= 780px on desktop)",
    tags: ["wiki", "typography"],
    fn: async ({ assert }) => {
      await withBrowserPage({ viewport: "desktop", urlPath: "/?world=blog-wiki&mode=browse" }, async (page) => {
        await openBrowseArticleByTitle(page, "Rulebook Lifecycle Reference");
        const measure = await page.eval(() => {
          const prose = document.querySelector("#browse-article-reader .markdown-prose") || document.querySelector("#browse-article-reader");
          if (!prose) return null;
          return {
            maxWidth: getComputedStyle(prose).maxWidth,
            width: prose.getBoundingClientRect().width,
          };
        });
        assert.assert.ok(measure && measure.width > 0 && measure.width <= 780, `Expected constrained article measure <= 780px, got ${JSON.stringify(measure)}`);
        assert.assert.notEqual(measure.maxWidth, "none", "Expected explicit max-width on article prose");
        page.assertClean("F14-T1-01");
      });
    },
  });

  suite.test({
    id: "F14-T1-02",
    feature: 14,
    tier: 1,
    title: "Article reader hides directory search/filter clutter above the article",
    tags: ["wiki", "reader"],
    fn: async ({ assert }) => {
      await withBrowserPage({ viewport: "mobile", urlPath: "/?world=blog-wiki&mode=browse" }, async (page) => {
        await openBrowseArticleByTitle(page, "Hello Racket World");
        const controlsVisible = await page.eval(() => {
          const ctrl = document.querySelector(".browse-controls, #browse-search-form");
          if (!ctrl) return false;
          const st = getComputedStyle(ctrl);
          return !ctrl.hidden && st.display !== "none" && ctrl.getBoundingClientRect().height > 0;
        });
        assert.assert.equal(controlsVisible, false, "Directory search/filter controls should collapse/hide when reading an article");
        page.assertClean("F14-T1-02");
      });
    },
  });

  suite.test({
    id: "F14-T1-03",
    feature: 14,
    tier: 1,
    title: "Article reader renders On This Page TOC from headings",
    tags: ["wiki", "toc"],
    fn: async ({ assert }) => {
      await withBrowserPage({ viewport: "mobile", urlPath: "/?world=blog-wiki&mode=browse" }, async (page) => {
        await openBrowseArticleByTitle(page, "Rulebook Lifecycle Reference");
        const readerText = await page.text("#browse-article-reader");
        assert.assert.ok(/on this page/i.test(readerText), "Expected 'On This Page' TOC section in article reader");
        assert.assert.ok(readerText.includes("Five-Phase Pipeline"), "Expected heading entry in TOC/article");
        page.assertClean("F14-T1-03");
      });
    },
  });

  suite.test({
    id: "F14-T1-04",
    feature: 14,
    tier: 1,
    title: "Backlinks (N) and Revision History (N) subsections render cleanly",
    tags: ["wiki", "backlinks", "revisions"],
    fn: async ({ assert }) => {
      await withBrowserPage({ viewport: "mobile", urlPath: "/?world=blog-wiki&mode=browse" }, async (page) => {
        await openBrowseArticleByTitle(page, "Rulebook Lifecycle Reference");
        const text = await page.text("#browse-article-reader");
        assert.assert.match(text, /Backlinks\s*\(\s*[2-9]\d*\s*\)/);
        assert.assert.match(text, /Revision(?:s| History)\s*\(\s*\d+\s*\)/);
        page.assertClean("F14-T1-04");
      });
    },
  });

  suite.test({
    id: "F14-T1-05",
    feature: 14,
    tier: 1,
    title: "Opening an article pushes browser history state and updates document.title",
    tags: ["wiki", "history"],
    fn: async ({ assert }) => {
      await withBrowserPage({ viewport: "mobile", urlPath: "/?world=blog-wiki&mode=browse" }, async (page) => {
        const before = await page.eval(() => ({ len: window.history.length, title: document.title, href: window.location.href }));
        await openBrowseArticleByTitle(page, "Hello Racket World");
        const after = await page.eval(() => ({ len: window.history.length, title: document.title, href: window.location.href }));
        assert.assert.ok(after.len > before.len || after.href !== before.href, `Expected history.pushState on article open: ${JSON.stringify({ before, after })}`);
        assert.assert.ok(after.title.includes("Hello Racket World"), `Expected document.title to include article title, got '${after.title}'`);
        page.assertClean("F14-T1-05");
      });
    },
  });

  suite.test({
    id: "F14-T2-01",
    feature: 14,
    tier: 2,
    title: "Clicking resolved [[wikilink]] pushes history and history.back() restores prior article",
    tags: ["wiki", "history", "wikilink"],
    fn: async ({ assert }) => {
      await withBrowserPage({ viewport: "mobile", urlPath: "/?world=blog-wiki&mode=browse" }, async (page) => {
        await openBrowseArticleByTitle(page, "Hello Racket World");
        const beforeLink = await page.eval(() => ({ len: window.history.length, href: window.location.href }));
        await page.clickByMatch("#browse-article-reader a.wikilink", /Rulebook Lifecycle Reference/i, { label: "Rulebook wikilink" });
        await page.waitFor(
          () => (document.querySelector("#article-reader-title")?.textContent || "").includes("Rulebook Lifecycle Reference"),
          { label: "Rulebook Lifecycle Reference reader" },
        );
        const afterLink = await page.eval(() => ({ len: window.history.length, href: window.location.href }));
        assert.assert.ok(
          afterLink.len > beforeLink.len || afterLink.href !== beforeLink.href,
          `Expected history.pushState on wikilink navigation: ${JSON.stringify({ beforeLink, afterLink })}`,
        );
        await page.goBack();
        await page.waitFor(
          () => (document.querySelector("#article-reader-title")?.textContent || "").includes("Hello Racket World"),
          { label: "popstate restores Hello Racket World" },
        );
        page.assertClean("F14-T2-01");
      });
    },
  });

  suite.test({
    id: "F14-T2-02",
    feature: 14,
    tier: 2,
    title: "Returning via history.back() from initial article restores Wiki directory index",
    tags: ["wiki", "history"],
    fn: async ({ assert }) => {
      await withBrowserPage({ viewport: "mobile", urlPath: "/?world=blog-wiki&mode=browse" }, async (page) => {
        const before = await page.eval(() => ({ len: window.history.length, href: window.location.href }));
        await openBrowseArticleByTitle(page, "Hello Racket World");
        const afterOpen = await page.eval(() => ({ len: window.history.length, href: window.location.href }));
        assert.assert.ok(
          afterOpen.len > before.len || afterOpen.href !== before.href,
          `Expected history.pushState before calling history.back(): ${JSON.stringify({ before, afterOpen })}`,
        );
        await page.goBack();
        await page.waitFor(
          () => !document.querySelector("#browse-article-reader") && document.querySelectorAll("#browse-content .record-card").length >= 2,
          { label: "popstate returns to Wiki index" },
        );
        page.assertClean("F14-T2-02");
      });
    },
  });

  suite.test({
    id: "F14-T2-03",
    feature: 14,
    tier: 2,
    title: "Article drill-down moves keyboard focus into #browse-article-reader",
    tags: ["wiki", "a11y", "focus"],
    fn: async ({ assert }) => {
      await withBrowserPage({ viewport: "mobile", urlPath: "/?world=blog-wiki&mode=browse" }, async (page) => {
        await openBrowseArticleByTitle(page, "Hello Racket World");
        const focusedInside = await page.eval(() => {
          const reader = document.querySelector("#browse-article-reader");
          return Boolean(reader && document.activeElement && reader.contains(document.activeElement));
        });
        assert.assert.ok(focusedInside, "Expected focus to move inside #browse-article-reader after opening article");
        page.assertClean("F14-T2-03");
      });
    },
  });

  suite.test({
    id: "F14-T2-04",
    feature: 14,
    tier: 2,
    title: "Clicking On This Page TOC link targets heading anchor inside article",
    tags: ["wiki", "toc"],
    fn: async ({ assert }) => {
      await withBrowserPage({ viewport: "mobile", urlPath: "/?world=leftys-bar&mode=browse" }, async (page) => {
        await page.eval((src) => window.lslApp.loadCustomWorld(src, "custom"), CUSTOM_CONTENT_WORLD_LSL);
        await page.eval(() => window.lslApp.setMode("browse"));
        await openBrowseArticleByTitle(page, "Field Note One");
        const tocInfo = await page.eval(() => {
          const reader = document.querySelector("#browse-article-reader");
          if (!reader) return null;
          const details = reader.querySelector("details");
          if (details && !details.open) details.open = true;
          const links = Array.from(reader.querySelectorAll("nav a[href^='#'], details a[href^='#'], .toc a[href^='#']"));
          const headings = Array.from(reader.querySelectorAll("h2[id], h3[id]")).map((h) => h.id);
          return { links: links.map((a) => ({ text: a.textContent.trim(), href: a.getAttribute("href") })), headings };
        });
        assert.assert.ok(tocInfo && tocInfo.links.length >= 2, `Expected >= 2 TOC links, got ${JSON.stringify(tocInfo)}`);
        assert.assert.ok(tocInfo.headings.length >= 2, `Expected heading IDs matching TOC anchors, got ${JSON.stringify(tocInfo)}`);
        page.assertClean("F14-T2-04");
      });
    },
  });

  suite.test({
    id: "F14-T2-05",
    feature: 14,
    tier: 2,
    title: "Inline edit + revision restore works and XSS payload executes zero scripts",
    tags: ["wiki", "revisions", "security"],
    fn: async ({ assert }) => {
      await withBrowserPage({ viewport: "mobile", urlPath: "/?world=blog-wiki&mode=browse" }, async (page) => {
        await page.eval(() => window.lslApp.runAction("use", "author-badge", null, {}, "USE Badge"));
        await openBrowseArticleByTitle(page, "Rulebook Lifecycle Reference");
        await page.click("#article-inline-edit-btn");
        await page.fill("#article-inline-edit-form textarea", "## Five-Phase Pipeline\n\nSafe text <img src=x onerror=\"window.__xss=1\">");
        await page.click("#article-inline-save-btn");
        await page.waitFor(() => !document.querySelector("#article-inline-edit-form"));
        assert.assert.equal(await page.eval(() => window.__xss), undefined, "XSS payload must never execute");

        await page.click("#article-inline-edit-btn");
        await page.fill("#article-inline-edit-form textarea", "## Five-Phase Pipeline\n\nSecond revision body.");
        await page.click("#article-inline-save-btn");
        await page.waitFor(() => !document.querySelector("#article-inline-edit-form"));

        await page.eval(() => {
          const reader = document.querySelector("#browse-article-reader");
          if (!reader) return;
          for (const d of reader.querySelectorAll("details")) {
            if (/revision/i.test(d.textContent || "") && !d.open) {
              d.open = true;
            }
          }
        });
        await page.clickByMatch("#browse-article-reader button", /^restore$/i, { label: "Restore revision button" });
        await page.waitFor(
          () => (document.querySelector("#browse-article-reader")?.textContent || "").includes("Safe text"),
          { label: "Restored earlier revision body" },
        );
        page.assertClean("F14-T2-05");
      });
    },
  });

  // =========================================================================
  // FEATURE 15: Compact mobile top chrome (<= 52px) & ... overflow sheet
  // =========================================================================

  suite.test({
    id: "F15-T1-01",
    feature: 15,
    tier: 1,
    title: "Mobile 390x844 top header height is <= 52px",
    tags: ["mobile", "chrome"],
    fn: async ({ assert }) => {
      await withBrowserPage({ viewport: "mobile", urlPath: "/?world=leftys-bar" }, async (page) => {
        const rect = await page.getRect("header.top-header, header");
        assert.assert.ok(rect.height > 0 && rect.height <= 52, `Expected top header height <= 52px at 390x844, got ${rect.height}px`);
        page.assertClean("F15-T1-01");
      });
    },
  });

  suite.test({
    id: "F15-T1-02",
    feature: 15,
    tier: 1,
    title: "Mobile 390x844 has zero horizontal document overflow (scrollWidth <= 390)",
    tags: ["mobile", "overflow"],
    fn: async ({ assert }) => {
      await withBrowserPage({ viewport: "mobile", urlPath: "/?world=leftys-bar" }, async (page) => {
        const metrics = await page.eval(() => ({
          innerWidth: window.innerWidth,
          scrollWidth: document.documentElement.scrollWidth,
        }));
        assert.assert.equal(metrics.innerWidth, 390, `Expected innerWidth 390, got ${metrics.innerWidth}`);
        assert.assert.ok(metrics.scrollWidth <= 390, `Expected scrollWidth <= 390, got ${metrics.scrollWidth}`);
        page.assertClean("F15-T1-02");
      });
    },
  });

  suite.test({
    id: "F15-T1-03",
    feature: 15,
    tier: 1,
    title: "Top header shows title, Search, and overflow trigger while removing #world-picker-note",
    tags: ["mobile", "chrome"],
    fn: async ({ assert }) => {
      await withBrowserPage({ viewport: "mobile", urlPath: "/?world=leftys-bar" }, async (page) => {
        const info = await page.eval(() => {
          const note = document.querySelector("#world-picker-note");
          const title = document.querySelector("#app-title");
          const headerBtns = Array.from(document.querySelectorAll("header button"));
          const visible = headerBtns.filter((b) => {
            const st = getComputedStyle(b);
            const r = b.getBoundingClientRect();
            return st.display !== "none" && st.visibility !== "hidden" && r.width > 0 && r.height > 0;
          });
          return {
            noteExists: Boolean(note),
            titleVisible: Boolean(title && title.getBoundingClientRect().height > 0),
            hasSearch: visible.some((b) => /search/i.test(`${b.textContent} ${b.getAttribute("aria-label") || ""}`)),
            hasOverflow: visible.some((b) => /\u22ef|\u2026|\.\.\.|more|overflow|menu/i.test(`${b.textContent} ${b.getAttribute("aria-label") || ""}`)),
          };
        });
        assert.assert.equal(info.noteExists, false, "#world-picker-note must be removed from DOM");
        assert.assert.ok(info.titleVisible && info.hasSearch && info.hasOverflow, `Expected title + Search + overflow in header, got ${JSON.stringify(info)}`);
        page.assertClean("F15-T1-03");
      });
    },
  });

  suite.test({
    id: "F15-T1-04",
    feature: 15,
    tier: 1,
    title: "Secondary controls (World, Graphics, Audio, Reset) are tucked out of permanent bars at 390x844",
    tags: ["mobile", "chrome"],
    fn: async ({ assert }) => {
      await withBrowserPage({ viewport: "mobile", urlPath: "/?world=leftys-bar" }, async (page) => {
        const leaked = await page.eval(() => {
          const ids = ["#world-select", "#graphics-select", "#reset-btn", "#music-controls-slot"];
          return ids.filter((sel) => {
            const el = document.querySelector(sel);
            if (!el) return false;
            if (el.closest("dialog:not([open])") || el.closest("[hidden]") || el.closest("[inert]")) return false;
            const st = getComputedStyle(el);
            if (st.display === "none" || st.visibility === "hidden") return false;
            return el.getBoundingClientRect().height > 0;
          });
        });
        assert.assert.deepEqual(leaked, [], `Secondary controls should be tucked inside overflow/utility sheets at 390x844: ${JSON.stringify(leaked)}`);
        page.assertClean("F15-T1-04");
      });
    },
  });

  suite.test({
    id: "F15-T1-05",
    feature: 15,
    tier: 1,
    title: "Desktop 1280x800 preserves readable top bar without horizontal overflow or overlapping controls",
    tags: ["desktop", "chrome"],
    fn: async ({ assert }) => {
      await withBrowserPage({ viewport: "desktop", urlPath: "/?world=leftys-bar" }, async (page) => {
        const metrics = await page.eval(() => {
          const btns = Array.from(document.querySelectorAll("header button, header select")).filter((el) => {
            const st = getComputedStyle(el);
            const r = el.getBoundingClientRect();
            return st.display !== "none" && st.visibility !== "hidden" && r.width > 0 && r.height > 0;
          });
          const rects = btns.map((el) => {
            const r = el.getBoundingClientRect();
            return { label: el.id || el.textContent?.trim() || el.tagName, left: r.left, top: r.top, right: r.right, bottom: r.bottom };
          });
          let overlap = null;
          for (let i = 0; i < rects.length && !overlap; i += 1) {
            for (let j = i + 1; j < rects.length; j += 1) {
              const a = rects[i];
              const b = rects[j];
              const xOver = Math.min(a.right, b.right) - Math.max(a.left, b.left);
              const yOver = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top);
              if (xOver > 2 && yOver > 2) {
                overlap = [a.label, b.label];
                break;
              }
            }
          }
          return {
            sw: document.documentElement.scrollWidth,
            title: document.querySelector("#app-title")?.textContent?.trim() || "",
            headerHeight: document.querySelector("header")?.getBoundingClientRect().height || 0,
            controlCount: rects.length,
            overlap,
          };
        });
        assert.assert.ok(metrics.sw <= 1280, `Desktop scrollWidth ${metrics.sw} > 1280`);
        assert.assert.ok(metrics.title.includes("Lefty"), "Expected visible title on desktop");
        assert.assert.ok(metrics.headerHeight > 0 && metrics.controlCount >= 2, `Expected visible desktop header controls: ${JSON.stringify(metrics)}`);
        assert.assert.equal(metrics.overlap, null, `Desktop header controls overlap: ${JSON.stringify(metrics.overlap)}`);
        page.assertClean("F15-T1-05");
      });
    },
  });

  suite.test({
    id: "F15-T2-01",
    feature: 15,
    tier: 2,
    title: "Tapping ... overflow opens sheet with World Picker, Graphics, Map, Auth, and Export",
    tags: ["mobile", "overflow-sheet"],
    fn: async ({ assert }) => {
      await withBrowserPage({ viewport: "mobile", urlPath: "/?world=leftys-bar" }, async (page) => {
        await clickHeaderOverflowTrigger(page);
        await page.waitFor(
          () => {
            const ws = document.querySelector("#world-select");
            return Boolean(ws && ws.getBoundingClientRect().height >= 40);
          },
          { timeoutMs: 2500, label: "overflow sheet opened" },
        );
        const worldControls = await page.eval(() => {
          const check = (sel) => {
            const el = document.querySelector(sel);
            return el ? el.getBoundingClientRect().height : 0;
          };
          return {
            world: check("#world-select"),
            graphics: check("#graphics-select"),
            map: check("#open-map-btn"),
          };
        });
        await page.click("#utility-tab-audio", { label: "open Audio & Data tab" });
        const exportBtn = await page.eval(() => {
          const el = document.querySelector("#export-btn");
          return el ? el.getBoundingClientRect().height : 0;
        });
        const controls = { ...worldControls, exportBtn };
        assert.assert.ok(controls.world >= 44 && controls.graphics >= 44 && controls.map >= 44 && controls.exportBtn >= 44, `Expected >= 44px controls in overflow sheet: ${JSON.stringify(controls)}`);
        page.assertClean("F15-T2-01");
      });
    },
  });

  suite.test({
    id: "F15-T2-02",
    feature: 15,
    tier: 2,
    title: "Switching World inside ... overflow updates app title, mode, and active scene",
    tags: ["mobile", "overflow-sheet", "world-switch"],
    fn: async ({ assert }) => {
      await withBrowserPage({ viewport: "mobile", urlPath: "/?world=leftys-bar" }, async (page) => {
        await clickHeaderOverflowTrigger(page);
        await page.waitFor(() => Boolean(document.querySelector("#world-select")?.getBoundingClientRect().height > 0), { timeoutMs: 2500 });
        await page.fill("#world-select", "blog-wiki");
        await page.waitFor(
          () => (document.querySelector("#app-title")?.textContent || "").includes("LSL Blog & Wiki"),
          { label: "title updates to LSL Blog & Wiki" },
        );
        assert.assert.equal(await page.eval(() => window.lslApp.getMode()), "browse");
        page.assertClean("F15-T2-02");
      });
    },
  });

  suite.test({
    id: "F15-T2-03",
    feature: 15,
    tier: 2,
    title: "Switching Graphics (sci -> noir) inside ... overflow updates document theme",
    tags: ["mobile", "overflow-sheet", "theme"],
    fn: async ({ assert }) => {
      await withBrowserPage({ viewport: "mobile", urlPath: "/?world=leftys-bar" }, async (page) => {
        await clickHeaderOverflowTrigger(page);
        await page.waitFor(() => Boolean(document.querySelector("#graphics-select")?.getBoundingClientRect().height > 0), { timeoutMs: 2500 });
        await page.fill("#graphics-select", "noir");
        const style = await page.eval(() => document.documentElement.dataset.graphicsStyle);
        assert.assert.equal(style, "noir");
        page.assertClean("F15-T2-03");
      });
    },
  });

  suite.test({
    id: "F15-T2-04",
    feature: 15,
    tier: 2,
    title: "Tapping header Search button opens quick search sheet and jumps to result",
    tags: ["mobile", "search-sheet"],
    fn: async ({ assert }) => {
      await withBrowserPage({ viewport: "mobile", urlPath: "/?world=blog-wiki" }, async (page) => {
        await clickHeaderSearchTrigger(page);
        await page.waitFor(
          () => Boolean(document.querySelector("dialog[open] input[type='search'], dialog[open] input[type='text']")),
          { timeoutMs: 2500, label: "header quick search dialog" },
        );
        await page.fill("dialog[open] input[type='search'], dialog[open] input[type='text']", "Rulebook");
        await page.waitFor(
          () => (document.querySelector("dialog[open]")?.textContent || "").includes("Rulebook Lifecycle Reference"),
          { label: "Rulebook hit in quick search" },
        );
        await page.clickByMatch("dialog[open] button, dialog[open] a", /Rulebook Lifecycle Reference|^read\b/i, { label: "Select Rulebook hit" });
        await page.waitFor(
          () => (document.body.textContent || "").includes("Five-Phase Pipeline"),
          { label: "Rulebook article opened from quick search" },
        );
        page.assertClean("F15-T2-04");
      });
    },
  });

  suite.test({
    id: "F15-T2-05",
    feature: 15,
    tier: 2,
    title: "Closing ... overflow sheet via Escape leaves clean state and restores focus",
    tags: ["mobile", "overflow-sheet", "a11y"],
    fn: async ({ assert }) => {
      await withBrowserPage({ viewport: "mobile", urlPath: "/?world=leftys-bar" }, async (page) => {
        await clickHeaderOverflowTrigger(page);
        await page.waitFor(() => Boolean(document.querySelector("dialog[open]")), { timeoutMs: 2500, label: "open overflow dialog" });
        await page.pressKey("Escape");
        await page.waitFor(
          () => !document.querySelector("dialog[open]") || document.querySelector("#world-select")?.getBoundingClientRect().height === 0,
          { label: "overflow sheet closed on Escape" },
        );
        await page
          .waitFor(
            () => {
              const active = document.activeElement;
              if (!active || active.tagName !== "BUTTON" || !active.closest("header")) return false;
              const label = `${active.textContent || ""} ${active.getAttribute("aria-label") || ""}`;
              return /\u22ef|\u2026|\.\.\.|more|overflow|menu|options/i.test(label);
            },
            { timeoutMs: 800, label: "focus restored to header overflow trigger" },
          )
          .catch(() => {});
        const focusInfo = await page.eval(() => {
          const active = document.activeElement;
          const label = active ? `${active.textContent || ""} ${active.getAttribute("aria-label") || ""}`.trim() : "";
          const isHeaderOverflowBtn = Boolean(
            active &&
              active.tagName === "BUTTON" &&
              active.closest("header") &&
              /\u22ef|\u2026|\.\.\.|more|overflow|menu|options/i.test(label),
          );
          return {
            tag: active?.tagName || null,
            id: active?.id || "",
            label,
            isHeaderOverflowBtn,
          };
        });
        assert.assert.ok(
          focusInfo.isHeaderOverflowBtn,
          `Expected Escape on overflow sheet to restore focus to header overflow (⋯) trigger button, got activeElement=${JSON.stringify(focusInfo)}`,
        );
        page.assertClean("F15-T2-05");
      });
    },
  });

  // =========================================================================
  // FEATURE 16: 56px bottom tab bar + horizontal CSS scroll-snap pager
  // =========================================================================

  suite.test({
    id: "F16-T1-01",
    feature: 16,
    tier: 1,
    title: "Mobile 390x844 bottom tab bar is pinned at bottom with height <= 56px",
    tags: ["mobile", "tabs"],
    fn: async ({ assert }) => {
      await withBrowserPage({ viewport: "mobile", urlPath: "/?world=leftys-bar" }, async (page) => {
        const bar = await findBottomTabBar(page);
        assert.assert.equal(bar.found, true, "Expected visible bottom tab bar ([role='tablist']) at 390x844");
        assert.assert.ok(bar.rect.height > 0 && bar.rect.height <= 56, `Expected bottom tab bar <= 56px, got ${bar.rect.height}px`);
        assert.assert.ok(bar.rect.top >= 780 && bar.rect.bottom <= 845, `Expected bottom tab bar pinned at viewport bottom: ${JSON.stringify(bar.rect)}`);
        assert.assert.ok(bar.position === "fixed" || bar.position === "sticky", `Expected fixed/sticky bottom tab bar, got '${bar.position}'`);
        page.assertClean("F16-T1-01");
      });
    },
  });

  suite.test({
    id: "F16-T1-02",
    feature: 16,
    tier: 1,
    title: "Bottom tab bar has 3 single-row tabs (Wiki, Adventure, Build) >= 44px tall",
    tags: ["mobile", "tabs"],
    fn: async ({ assert }) => {
      await withBrowserPage({ viewport: "mobile", urlPath: "/?world=leftys-bar" }, async (page) => {
        const bar = await findBottomTabBar(page);
        assert.assert.equal(bar.found, true, "Expected bottom tab bar");
        assert.assert.equal(bar.tabs.length, 3, `Expected 3 bottom tabs, got ${JSON.stringify(bar.tabs)}`);
        const top0 = bar.tabs[0].top;
        for (const t of bar.tabs) {
          assert.assert.ok(Math.abs(t.top - top0) <= 4, `Tabs must remain on one row: ${JSON.stringify(bar.tabs)}`);
          assert.assert.ok(t.height >= 44, `Tab '${t.text}' height ${t.height}px < 44px`);
        }
        const labels = bar.tabs.map((t) => t.text.toLowerCase()).join(" ");
        assert.assert.ok(labels.includes("web") && labels.includes("game") && labels.includes("build"));
        page.assertClean("F16-T1-02");
      });
    },
  });

  suite.test({
    id: "F16-T1-03",
    feature: 16,
    tier: 1,
    title: "Mode pager enforces CSS scroll-snap-type: x mandatory and overscroll-behavior-x: none",
    tags: ["mobile", "scroll-snap"],
    fn: async ({ assert }) => {
      await withBrowserPage({ viewport: "mobile", urlPath: "/?world=leftys-bar" }, async (page) => {
        const info = await findModePagerInfo(page);
        assert.assert.ok(info.pager, "Expected horizontal CSS scroll-snap pager container");
        assert.assert.ok(info.pager.scrollSnapType.includes("x") && info.pager.scrollSnapType.includes("mandatory"), `Unexpected scrollSnapType: ${info.pager.scrollSnapType}`);
        assert.assert.equal(info.pager.overscrollBehaviorX, "none");
        page.assertClean("F16-T1-03");
      });
    },
  });

  suite.test({
    id: "F16-T1-04",
    feature: 16,
    tier: 1,
    title: "Active pane is non-inert while off-screen panes carry inert attribute",
    tags: ["mobile", "inert", "a11y"],
    fn: async ({ assert }) => {
      await withBrowserPage({ viewport: "mobile", urlPath: "/?world=leftys-bar" }, async (page) => {
        const info = await findModePagerInfo(page);
        assert.assert.equal(info.panes.adventure?.inert, false, "Active Adventure pane must not be inert");
        assert.assert.equal(info.panes.browse?.inert, true, "Off-screen Wiki pane must be inert");
        assert.assert.equal(info.panes.wizard?.inert, true, "Off-screen Build pane must be inert");
        page.assertClean("F16-T1-04");
      });
    },
  });

  suite.test({
    id: "F16-T1-05",
    feature: 16,
    tier: 1,
    title: "<pre><code> blocks guard horizontal touch scrolling with overscroll-behavior-x: contain",
    tags: ["mobile", "scroll-snap", "code"],
    fn: async ({ assert }) => {
      await withBrowserPage({ viewport: "mobile", urlPath: "/?world=leftys-bar&mode=browse" }, async (page) => {
        await page.eval((src) => window.lslApp.loadCustomWorld(src, "custom"), CUSTOM_CONTENT_WORLD_LSL);
        await page.eval(() => window.lslApp.setMode("browse"));
        await openBrowseArticleByTitle(page, "Field Note One");
        const preStyle = await page.getComputedStyle("#browse-article-reader pre", ["overscrollBehaviorX"], "code block <pre>");
        assert.assert.equal(preStyle.overscrollBehaviorX, "contain");
        page.assertClean("F16-T1-05");
      });
    },
  });

  suite.test({
    id: "F16-T2-01",
    feature: 16,
    tier: 2,
    title: "Tapping bottom tabs switches active pane, aria-selected, and inert state",
    tags: ["mobile", "tabs", "inert"],
    fn: async ({ assert }) => {
      await withBrowserPage({ viewport: "mobile", urlPath: "/?world=leftys-bar" }, async (page) => {
        const bar0 = await findBottomTabBar(page);
        assert.assert.equal(bar0.found, true, "Expected bottom tab bar");
        await page.clickByMatch("[role='tablist'] [role='tab']", /web/i, { touch: true, label: "Web bottom tab" });
        await page.waitFor(() => window.lslApp.getMode() === "browse", { label: "mode switched to browse" });
        const afterWiki = await findModePagerInfo(page);
        assert.assert.equal(afterWiki.panes.browse?.inert, false);
        assert.assert.equal(afterWiki.panes.adventure?.inert, true);

        await page.clickByMatch("[role='tablist'] [role='tab']", /build/i, { touch: true, label: "Build bottom tab" });
        await page.waitFor(() => window.lslApp.getMode() === "wizard", { label: "mode switched to wizard" });
        const afterBuild = await findModePagerInfo(page);
        assert.assert.equal(afterBuild.panes.wizard?.inert, false);
        assert.assert.equal(afterBuild.panes.browse?.inert, true);
        page.assertClean("F16-T2-01");
      });
    },
  });

  suite.test({
    id: "F16-T2-02",
    feature: 16,
    tier: 2,
    title: "Horizontal scroll/swipe on pager track syncs active tab and inert state",
    tags: ["mobile", "scroll-snap"],
    fn: async ({ assert }) => {
      await withBrowserPage({ viewport: "mobile", urlPath: "/?world=leftys-bar" }, async (page) => {
        const info = await findModePagerInfo(page);
        assert.assert.ok(info.pager, "Expected horizontal scroll-snap pager");
        const sel = info.pager.id ? `#${info.pager.id}` : "#main-content";
        const initialMode = await page.eval(() => window.lslApp.getMode());
        const targetLeft = await page.eval((s) => {
          const el = document.querySelector(s);
          return el ? Math.min(el.scrollWidth - el.clientWidth, el.scrollLeft + el.clientWidth) : 390;
        }, sel);
        await page.swipeTrack(sel, targetLeft);
        await page.waitFor((m0) => window.lslApp.getMode() !== m0, { timeoutMs: 2500, args: [initialMode], label: "mode synced after horizontal swipe" });
        page.assertClean("F16-T2-02");
      });
    },
  });

  suite.test({
    id: "F16-T2-03",
    feature: 16,
    tier: 2,
    title: "Keyboard focus never enters off-screen inert mode panes",
    tags: ["mobile", "inert", "a11y"],
    fn: async ({ assert }) => {
      await withBrowserPage({ viewport: "mobile", urlPath: "/?world=leftys-bar" }, async (page) => {
        const info = await findModePagerInfo(page);
        assert.assert.equal(info.panes.browse?.inert, true, "Wiki pane must be inert while Adventure is active");
        const leakedFocus = await page.eval(() => {
          const btn = document.querySelector("#browse-view button, #wizard-view button");
          if (btn) btn.focus();
          return Boolean(
            document.activeElement &&
              (document.querySelector("#browse-view")?.contains(document.activeElement) ||
                document.querySelector("#wizard-view")?.contains(document.activeElement)),
          );
        });
        assert.assert.equal(leakedFocus, false, "Focus must not land inside inert off-screen panes");
        page.assertClean("F16-T2-03");
      });
    },
  });

  suite.test({
    id: "F16-T2-04",
    feature: 16,
    tier: 2,
    title: "prefers-reduced-motion: reduce disables smooth scroll on pager",
    tags: ["mobile", "reduced-motion"],
    fn: async ({ assert }) => {
      await withBrowserPage({ viewport: "mobile", reducedMotion: true, urlPath: "/?world=leftys-bar" }, async (page) => {
        const reduced = await page.eval(() => matchMedia("(prefers-reduced-motion: reduce)").matches);
        assert.assert.equal(reduced, true);
        const info = await findModePagerInfo(page);
        assert.assert.ok(info.pager, "Expected scroll-snap pager");
        assert.assert.equal(info.pager.scrollBehavior, "auto");
        await page.clickByMatch("[role='tablist'] [role='tab']", /web/i, { touch: true });
        await page.waitFor(() => window.lslApp.getMode() === "browse");
        page.assertClean("F16-T2-04");
      });
    },
  });

  suite.test({
    id: "F16-T2-05",
    feature: 16,
    tier: 2,
    title: "blog-wiki opens directly on Wiki tab while leftys-bar opens on Adventure",
    tags: ["mobile", "default-mode"],
    fn: async ({ assert }) => {
      await withBrowserPage({ viewport: "mobile", urlPath: "/?world=blog-wiki" }, async (page) => {
        assert.assert.equal(await page.eval(() => window.lslApp.getMode()), "browse");
        const bar = await findBottomTabBar(page);
        assert.assert.equal(bar.found, true, "Expected bottom tab bar on blog-wiki");
        const wikiTab = bar.tabs.find((t) => /web/i.test(t.text));
        assert.assert.equal(wikiTab?.ariaSelected, "true");
        page.assertClean("F16-T2-05");
      });
    },
  });

  // =========================================================================
  // FEATURE 17: Readable mobile stage hotspot labels & contextual actions
  // =========================================================================

  suite.test({
    id: "F17-T1-01",
    feature: 17,
    tier: 1,
    title: "Non-exit stage hotspot labels remain visible (display !== none) at 390x844",
    tags: ["mobile", "hotspots"],
    fn: async ({ assert }) => {
      await withBrowserPage({ viewport: "mobile", urlPath: "/?world=leftys-bar&mode=adventure" }, async (page) => {
        const labels = await page.eval(() =>
          Array.from(document.querySelectorAll("#hotspot-layer .hotspot-btn:not(.exit-hotspot) .hotspot-tag")).map((tag) => {
            const st = getComputedStyle(tag);
            const r = tag.getBoundingClientRect();
            return {
              text: (tag.textContent || "").trim(),
              display: st.display,
              visibility: st.visibility,
              width: r.width,
              height: r.height,
            };
          }),
        );
        assert.assert.ok(labels.length >= 2, `Expected >= 2 non-exit hotspot labels, got ${labels.length}`);
        for (const l of labels) {
          assert.assert.notEqual(l.display, "none", `Hotspot label '${l.text}' hidden with display: none on mobile`);
          assert.assert.notEqual(l.visibility, "hidden", `Hotspot label '${l.text}' hidden`);
          assert.assert.ok(l.text.length > 0 && l.width > 0 && l.height > 0, `Hotspot label has empty rect: ${JSON.stringify(l)}`);
        }
        page.assertClean("F17-T1-01");
      });
    },
  });

  suite.test({
    id: "F17-T1-02",
    feature: 17,
    tier: 1,
    title: "Exit hotspot labels remain visible and bounded inside stage at 390x844",
    tags: ["mobile", "hotspots", "exits"],
    fn: async ({ assert }) => {
      await withBrowserPage({ viewport: "mobile", urlPath: "/?world=leftys-bar&mode=adventure" }, async (page) => {
        const info = await page.eval(() => {
          const frame = document.querySelector("#stage-frame")?.getBoundingClientRect();
          const exits = Array.from(document.querySelectorAll("#hotspot-layer .exit-hotspot .hotspot-tag")).map((t) => {
            const r = t.getBoundingClientRect();
            const st = getComputedStyle(t);
            return { text: (t.textContent || "").trim(), display: st.display, left: r.left, right: r.right, width: r.width, height: r.height };
          });
          return { frame: frame ? { left: frame.left, right: frame.right } : null, exits };
        });
        assert.assert.ok(info.frame && info.exits.length >= 1, "Expected stage frame and exit hotspot label");
        for (const ex of info.exits) {
          assert.assert.notEqual(ex.display, "none");
          assert.assert.ok(ex.width > 0 && ex.height > 0);
          assert.assert.ok(ex.left >= info.frame.left - 8 && ex.right <= info.frame.right + 8, `Exit label '${ex.text}' overflows stage: ${JSON.stringify(info)}`);
        }
        page.assertClean("F17-T1-02");
      });
    },
  });

  suite.test({
    id: "F17-T1-03",
    feature: 17,
    tier: 1,
    title: "blog-wiki mobile stage displays readable labels for Table-of-Contents, Author Badge, Ada, and Dispatch",
    tags: ["mobile", "hotspots", "blog-wiki"],
    fn: async ({ assert }) => {
      await withBrowserPage({ viewport: "mobile", urlPath: "/?world=blog-wiki&mode=adventure" }, async (page) => {
        const visibleTexts = await page.eval(() =>
          Array.from(document.querySelectorAll("#hotspot-layer .hotspot-tag"))
            .filter((t) => {
              const st = getComputedStyle(t);
              const r = t.getBoundingClientRect();
              return st.display !== "none" && r.width > 0 && r.height > 0;
            })
            .map((t) => (t.textContent || "").trim()),
        );
        for (const expected of ["Table-of-Contents", "Author Badge", "Ada", "Racket Dispatch"]) {
          assert.assert.ok(
            visibleTexts.some((txt) => txt.includes(expected)),
            `Expected visible mobile hotspot label for '${expected}', got: ${JSON.stringify(visibleTexts)}`,
          );
        }
        page.assertClean("F17-T1-03");
      });
    },
  });

  suite.test({
    id: "F17-T1-04",
    feature: 17,
    tier: 1,
    title: "Mobile 390x844 stage and hotspot labels do not cause horizontal page overflow",
    tags: ["mobile", "hotspots", "overflow"],
    fn: async ({ assert }) => {
      await withBrowserPage({ viewport: "mobile", urlPath: "/?world=blog-wiki&mode=adventure" }, async (page) => {
        const sw = await page.eval(() => document.documentElement.scrollWidth);
        assert.assert.ok(sw <= 390, `Expected scrollWidth <= 390 with hotspot labels rendered, got ${sw}`);
        page.assertClean("F17-T1-04");
      });
    },
  });

  suite.test({
    id: "F17-T1-05",
    feature: 17,
    tier: 1,
    title: "Desktop 1280x800 retains classic SCUMM verb grid visibility",
    tags: ["desktop", "verbs"],
    fn: async ({ assert }) => {
      await withBrowserPage({ viewport: "desktop", urlPath: "/?world=leftys-bar&mode=adventure" }, async (page) => {
        const btns = await page.eval(() =>
          Array.from(document.querySelectorAll("#verb-grid button.verb-btn")).map((b) => ({
            verb: b.dataset.verb,
            height: b.getBoundingClientRect().height,
          })),
        );
        assert.assert.ok(btns.length >= 6);
        for (const b of btns) {
          assert.assert.ok(b.height >= 44, `Desktop verb '${b.verb}' height ${b.height} < 44`);
        }
        page.assertClean("F17-T1-05");
      });
    },
  });

  suite.test({
    id: "F17-T2-01",
    feature: 17,
    tier: 2,
    title: "Tapping a hotspot on 390x844 mobile opens contextual action sheet for that object",
    tags: ["mobile", "hotspots", "action-sheet"],
    fn: async ({ assert }) => {
      await withBrowserPage({ viewport: "mobile", urlPath: "/?world=leftys-bar&mode=adventure" }, async (page) => {
        await page.clickByMatch("#hotspot-layer .hotspot-btn", /ID Card/i, { touch: true, label: "ID Card hotspot" });
        await page.waitFor(
          () => Array.from(document.querySelectorAll("dialog[open], [role='dialog']")).some((d) => /ID Card/i.test(d.textContent || "")),
          { timeoutMs: 2500, label: "contextual mobile action sheet for ID Card" },
        );
        const actions = await page.eval(() => {
          const dlg = Array.from(document.querySelectorAll("dialog[open], [role='dialog']")).find((d) => /ID Card/i.test(d.textContent || ""));
          return dlg ? Array.from(dlg.querySelectorAll("button")).map((b) => b.textContent.trim()) : [];
        });
        assert.assert.ok(actions.some((a) => /take/i.test(a)) && actions.some((a) => /use/i.test(a)), `Expected Take and Use actions in mobile sheet, got ${JSON.stringify(actions)}`);
        page.assertClean("F17-T2-01");
      });
    },
  });

  suite.test({
    id: "F17-T2-02",
    feature: 17,
    tier: 2,
    title: "Executing Take then Use from contextual action sheet unlocks authenticated: true",
    tags: ["mobile", "hotspots", "action-sheet"],
    fn: async ({ assert }) => {
      await withBrowserPage({ viewport: "mobile", urlPath: "/?world=leftys-bar&mode=adventure" }, async (page) => {
        await page.clickByMatch("#hotspot-layer .hotspot-btn", /ID Card/i, { touch: true });
        await page.waitFor(() => Boolean(document.querySelector("dialog[open]")), { timeoutMs: 2500 });
        await page.clickByMatch("dialog[open] button", /^take$/i, { touch: true, label: "Take in contextual sheet" });
        await page.waitFor(() => window.lslApp.getScene().inventory.some((t) => t.id === "id-card"));

        await ensureClassicControlsOpen(page);
        await page.clickByMatch("#inventory-list button, #hotspot-layer .hotspot-btn", /ID Card/i, { touch: true });
        await page.waitFor(() => Boolean(document.querySelector("dialog[open]")), { timeoutMs: 2500 });
        await page.clickByMatch("dialog[open] button", /^use$/i, { touch: true, label: "Use in contextual sheet" });
        await page.waitFor(() => window.lslApp.getScene().flags.authenticated === true);
        page.assertClean("F17-T2-02");
      });
    },
  });

  suite.test({
    id: "F17-T2-03",
    feature: 17,
    tier: 2,
    title: "Tapping content hotspot (Racket Dispatch) on 390x844 offers Read and opens #reader-dialog",
    tags: ["mobile", "hotspots", "reader"],
    fn: async ({ assert }) => {
      await withBrowserPage({ viewport: "mobile", urlPath: "/?world=blog-wiki&mode=adventure" }, async (page) => {
        await page.clickByMatch("#hotspot-layer .hotspot-btn", /Racket Dispatch/i, { touch: true });
        await page.waitFor(() => Boolean(document.querySelector("dialog[open]")), { timeoutMs: 2500 });
        await page.clickByMatch("dialog[open] button", /^read$/i, { touch: true, label: "Read in contextual sheet" });
        await page.waitFor(
          () => (document.querySelector("#reader-dialog[open]")?.textContent || "").includes("Hello Racket World"),
          { label: "#reader-dialog opens Hello Racket World" },
        );
        page.assertClean("F17-T2-03");
      });
    },
  });

  suite.test({
    id: "F17-T2-04",
    feature: 17,
    tier: 2,
    title: "Tapping exit hotspots on 390x844 travels when unlocked or shows 401 unlock hint when locked",
    tags: ["mobile", "hotspots", "exits"],
    fn: async ({ assert }) => {
      await withBrowserPage({ viewport: "mobile", urlPath: "/?world=blog-wiki&mode=adventure" }, async (page) => {
        const transcriptBefore = await page.eval(() => document.querySelectorAll("#transcript li").length);
        await page.clickByMatch("#hotspot-layer .exit-hotspot", /North|Drafts/i, { touch: true });
        await page.waitFor(
          (prevCount) => {
            const entries = Array.from(document.querySelectorAll("#transcript li")).slice(prevCount);
            const has401 =
              entries.some((li) => (li.textContent || "").includes("401")) ||
              Array.from(document.querySelectorAll("dialog[open], [role='dialog']")).some((d) =>
                (d.textContent || "").includes("401"),
              );
            return has401;
          },
          { args: [transcriptBefore], label: "401 logged for locked Drafts exit" },
        );
        const unlockInfo = await page.eval((prevCount) => {
          const dialogs = Array.from(document.querySelectorAll("dialog[open], [role='dialog']"));
          const dialogHint = dialogs.some((d) => /author badge|unlock/i.test(d.textContent || ""));
          const dialogUnlockBtn = dialogs.some((d) =>
            Array.from(d.querySelectorAll("button")).some((b) => /author badge|unlock/i.test(b.textContent || "")),
          );
          const newEntries = Array.from(document.querySelectorAll("#transcript li")).slice(prevCount);
          const transcriptHint = newEntries.some((li) => /author badge|unlock/i.test(li.textContent || ""));
          const advRecovery = Array.from(
            document.querySelectorAll("#adventure-view button, #adventure-view [role='alert'], #adventure-view [role='status'], #adventure-view .unlock-hint"),
          ).some((el) => {
            if (el.closest("#hotspot-layer, #room-objects-list, #inventory-list, #transcript")) return false;
            const st = getComputedStyle(el);
            if (st.display === "none" || st.visibility === "hidden") return false;
            return /author badge|unlock/i.test(el.textContent || "");
          });
          return { dialogHint, dialogUnlockBtn, transcriptHint, advRecovery };
        }, transcriptBefore);
        assert.assert.ok(
          unlockInfo.dialogHint || unlockInfo.dialogUnlockBtn || unlockInfo.transcriptHint || unlockInfo.advRecovery,
          `Expected 401 recovery unlock hint / 1-tap unlock prompt referencing Author Badge after locked exit tap, got: ${JSON.stringify(unlockInfo)}`,
        );
        if (await page.eval(() => Boolean(document.querySelector("dialog[open]")))) {
          await page.pressKey("Escape");
          await page.waitFor(() => !document.querySelector("dialog[open]"), { timeoutMs: 1200 }).catch(() => {});
        }
        await page.clickByMatch("#hotspot-layer .exit-hotspot", /East|Wiki/i, { touch: true });
        await page.waitFor(() => window.lslApp.getScene().room.id === "wiki-archive", { label: "traveled to wiki-archive" });
        page.assertClean("F17-T2-04");
      });
    },
  });

  suite.test({
    id: "F17-T2-05",
    feature: 17,
    tier: 2,
    title: "Custom .lsl world hotspots get readable mobile labels and contextual action sheet",
    tags: ["mobile", "hotspots", "custom-world"],
    fn: async ({ assert }) => {
      await withBrowserPage({ viewport: "mobile", urlPath: "/?world=leftys-bar&mode=adventure" }, async (page) => {
        await page.eval((src) => window.lslApp.loadCustomWorld(src, "custom"), CUSTOM_CONTENT_WORLD_LSL);
        await page.eval(() => window.lslApp.setMode("adventure"));
        const labels = await page.eval(() =>
          Array.from(document.querySelectorAll("#hotspot-layer .hotspot-btn:not(.exit-hotspot) .hotspot-tag")).map((t) => ({
            text: t.textContent.trim(),
            display: getComputedStyle(t).display,
          })),
        );
        assert.assert.ok(labels.some((l) => l.text.includes("Note One") && l.display !== "none"));
        await page.clickByMatch("#hotspot-layer .hotspot-btn", /Note One/i, { touch: true });
        await page.waitFor(() => Array.from(document.querySelectorAll("dialog[open]")).some((d) => /Note One/i.test(d.textContent || "")), { timeoutMs: 2500 });
        page.assertClean("F17-T2-05");
      });
    },
  });

  // =========================================================================
  // FEATURE 19: Optional guided editorial loop in examples/blog-wiki.lsl
  // =========================================================================

  suite.test({
    id: "F19-T1-01",
    feature: 19,
    tier: 1,
    title: "examples/blog-wiki.lsl compiles cleanly in both Racket and JS bundle with Browse defaults",
    tags: ["blog-wiki", "ir"],
    fn: async ({ assert, cli }) => {
      const src = cli.readRepoFile("examples/blog-wiki.lsl");
      const rkt = await cli.evalLslRacket(src);
      assert.assert.equal(rkt.compileOk, true, `Racket compile failed: ${JSON.stringify(rkt.errors)}`);
      const js = await cli.compileLslJs(src);
      assert.assertCompileOk(js, "examples/blog-wiki.lsl");
      assert.assert.equal(rkt.scene.defaultMode, "browse");
      assert.assert.equal(rkt.scene.defaultScope, "all");
    },
  });

  suite.test({
    id: "F19-T1-02",
    feature: 19,
    tier: 1,
    title: "Talking to Ada before unlocking guides toward The Author Badge",
    tags: ["blog-wiki", "ada-quest"],
    fn: async ({ assert, cli }) => {
      const st = await cli.initWorldJs("blog-wiki");
      const res = await cli.runActionJs(st, "talk", "ada");
      assert.assertEnvelope(res, { ok: true, status: 200, messageIncludes: "Author Badge" });
    },
  });

  suite.test({
    id: "F19-T1-03",
    feature: 19,
    tier: 1,
    title: "Drafts Archive holds an unpublished draft referencing an unresolved [[redlink]]",
    tags: ["blog-wiki", "ada-quest", "redlink"],
    fn: async ({ assert, cli }) => {
      const st = await cli.initWorldJs("blog-wiki");
      const scene = await cli.getSceneJs(st);
      const drafts = scene.allThings.filter((t) => t.roomId === "drafts-archive" && t.properties?.published === false);
      assert.assert.ok(drafts.length >= 1, "Expected >= 1 unpublished draft in Drafts Archive");
      const unresolved = drafts.flatMap((d) => findUnresolvedTargets(scene.allThings, d.properties?.body || ""));
      assert.assert.ok(
        unresolved.length >= 1,
        `Expected unpublished draft in Drafts Archive to reference at least one unresolved [[redlink]], got drafts=${JSON.stringify(drafts.map((d) => d.properties?.body))}`,
      );
    },
  });

  suite.test({
    id: "F19-T1-04",
    feature: 19,
    tier: 1,
    title: "Free Wiki reading and editing remain unblocked without talking to Ada",
    tags: ["blog-wiki", "ada-quest", "optional"],
    fn: async ({ assert, cli }) => {
      const st0 = await cli.initWorldJs("blog-wiki");
      const unlocked = await cli.runActionJs(st0, "use", "author-badge");
      assert.assertEnvelope(unlocked, { ok: true, status: 200 });
      const created = await cli.runActionJs(unlocked.state, "create", "wikipage", null, {
        title: "Direct Wiki Note",
        slug: "direct-wiki-note",
        body: "Created without speaking to Ada.",
        published: true,
      });
      assert.assertEnvelope(created, { ok: true, status: 201 });
    },
  });

  suite.test({
    id: "F19-T1-05",
    feature: 19,
    tier: 1,
    title: "Talking to Ada after badge unlock guides toward /drafts and broken redlink workflow",
    tags: ["blog-wiki", "ada-quest"],
    fn: async ({ assert, cli }) => {
      const st0 = await cli.initWorldJs("blog-wiki");
      const unlocked = await cli.runActionJs(st0, "use", "author-badge");
      const talk = await cli.runActionJs(unlocked.state, "talk", "ada");
      assert.assertEnvelope(talk, { ok: true, status: 200 });
      const msg = talk.messages.join(" ").toLowerCase();
      assert.assert.ok(
        msg.includes("draft") || msg.includes("/drafts") || msg.includes("redlink") || msg.includes("broken"),
        `Expected Ada post-unlock dialogue to guide toward Drafts/redlink loop, got: ${talk.messages.join(" ")}`,
      );
    },
  });

  suite.test({
    id: "F19-T2-01",
    feature: 19,
    tier: 2,
    title: "Browser Ada quest step 1-2: talk to Ada -> use Author Badge -> talk to Ada updates guidance",
    tags: ["blog-wiki", "ada-quest", "browser"],
    fn: async ({ assert }) => {
      await withBrowserPage({ viewport: "desktop", urlPath: "/?world=blog-wiki&mode=adventure" }, async (page) => {
        await page.eval(() => window.lslApp.runAction("talk", "ada", null, {}, "TALK Ada"));
        const msg1 = await page.text("#transcript");
        assert.assert.ok(msg1.includes("Author Badge"));
        await page.eval(() => window.lslApp.runAction("use", "author-badge", null, {}, "USE Author Badge"));
        await page.eval(() => window.lslApp.runAction("talk", "ada", null, {}, "TALK Ada"));
        const msg2 = await page.eval(() => window.lslApp.getLastResponse()?.messages?.join(" ") || "");
        assert.assert.match(msg2, /draft|\/drafts|redlink|broken/i);
        page.assertClean("F19-T2-01");
      });
    },
  });

  suite.test({
    id: "F19-T2-02",
    feature: 19,
    tier: 2,
    title: "Enter /drafts after badge unlock and resolve broken [[redlink]] in Browse",
    tags: ["blog-wiki", "ada-quest", "redlink"],
    fn: async ({ assert }) => {
      await withBrowserPage({ viewport: "mobile", urlPath: "/?world=blog-wiki&mode=browse" }, async (page) => {
        await page.eval(() => window.lslApp.runAction("use", "author-badge", null, {}, "USE Badge"));
        const draftTitle = await page.eval(() => {
          const sc = window.lslApp.getScene();
          const d = sc.allThings.find((t) => t.roomId === "drafts-archive" && t.properties?.published === false);
          return d?.properties?.title || d?.name || "";
        });
        assert.assert.ok(draftTitle, "Expected unpublished draft in Drafts Archive");
        await openBrowseArticleByTitle(page, draftTitle);
        await page.click("#browse-article-reader a.wikilink-missing", { label: "broken redlink in draft" });
        await page.waitFor(
          () => [...document.querySelectorAll("dialog[open], #browse-content form")].some((el) => el.querySelector("textarea")),
          { timeoutMs: 2500, label: "redlink creation form" },
        );
        await fillComposeForm(page, { body: "Resolved redlink target page.", published: true });
        const countBefore = await page.eval(() => window.lslApp.getScene().allThings.length);
        await submitComposeForm(page);
        await page.waitFor(
          (prev) => window.lslApp.getScene().allThings.length > prev,
          { args: [countBefore], label: "new page created from redlink" },
        );
        page.assertClean("F19-T2-02");
      });
    },
  });

  suite.test({
    id: "F19-T2-03",
    feature: 19,
    tier: 2,
    title: "Publish updated draft and verify backlinks update on target page",
    tags: ["blog-wiki", "ada-quest", "backlinks"],
    fn: async ({ assert }) => {
      await withBrowserPage({ viewport: "mobile", urlPath: "/?world=blog-wiki&mode=browse" }, async (page) => {
        await page.eval(() => window.lslApp.runAction("use", "author-badge", null, {}, "USE Badge"));
        const draft = await page.eval(() => {
          const sc = window.lslApp.getScene();
          return sc.allThings.find((t) => t.roomId === "drafts-archive" && t.properties?.published === false) || null;
        });
        assert.assert.ok(draft, "Expected draft in Drafts Archive");
        const unresolved = findUnresolvedTargets(await page.eval(() => window.lslApp.getScene().allThings), draft.properties?.body || "");
        assert.assert.ok(unresolved.length >= 1, "Expected unresolved redlink on unpublished draft");

        const targetSlug = normKey(unresolved[0]);
        await page.eval(
          async ({ draftId, slug, title }) => {
            await window.lslApp.runAction("create", "wikipage", null, { title, slug, body: "Published target.", published: true }, "CREATE target");
            await window.lslApp.runAction("update", draftId, null, { published: true }, "PUBLISH draft");
          },
          { draftId: draft.id, slug: targetSlug, title: unresolved[0] },
        );
        await page.eval(() => window.lslApp.setMode("browse"));
        await page.eval(() => {
          const wikiTab = document.querySelector('#browse-content button[data-blog-tab="wiki"]');
          if (wikiTab) wikiTab.click();
        });
        await openBrowseArticleByTitle(page, unresolved[0]);
        const readerText = await page.text("#browse-article-reader");
        assert.assert.match(readerText, /Backlinks\s*\(\s*[1-9]\d*\s*\)/);
        assert.assert.ok(readerText.includes(draft.properties?.title || draft.name));
        page.assertClean("F19-T2-03");
      });
    },
  });

  suite.test({
    id: "F19-T2-04",
    feature: 19,
    tier: 2,
    title: "Talking to Ada after resolving draft redlink and publishing reflects completion state",
    tags: ["blog-wiki", "ada-quest"],
    fn: async ({ assert, cli }) => {
      const st0 = await cli.initWorldJs("blog-wiki");
      const unlocked = await cli.runActionJs(st0, "use", "author-badge");
      const talkBefore = await cli.runActionJs(unlocked.state, "talk", "ada");
      const draft = unlocked.scene.allThings.find((t) => t.roomId === "drafts-archive" && t.properties?.published === false);
      assert.assert.ok(draft, "Expected unpublished draft in Drafts Archive");
      const unresolved = findUnresolvedTargets(unlocked.scene.allThings, draft.properties?.body || "");
      assert.assert.ok(unresolved.length >= 1, "Expected unresolved redlink in draft");

      const created = await cli.runActionJs(talkBefore.state, "create", "wikipage", null, {
        title: unresolved[0],
        slug: normKey(unresolved[0]),
        body: "Completed editorial target.",
        published: true,
      });
      assert.assertEnvelope(created, { ok: true, status: 201 });
      const published = await cli.runActionJs(created.state, "update", draft.id, null, { published: true });
      assert.assertEnvelope(published, { ok: true, status: 200 });

      const talkAfter = await cli.runActionJs(published.state, "talk", "ada");
      assert.assertEnvelope(talkAfter, { ok: true, status: 200 });
      assert.assert.notEqual(
        talkAfter.messages.join(" "),
        talkBefore.messages.join(" "),
        "Expected Ada dialogue to update after completing draft redlink fix and publishing",
      );
    },
  });

  suite.test({
    id: "F19-T2-05",
    feature: 19,
    tier: 2,
    title: "Editorial loop progress survives exportState -> reset -> importState in browser",
    tags: ["blog-wiki", "ada-quest", "serialization"],
    fn: async ({ assert }) => {
      await withBrowserPage({ viewport: "mobile", urlPath: "/?world=blog-wiki&mode=browse" }, async (page) => {
        const preTalkRes = await page.eval(() => window.lslApp.runAction("talk", "ada", null, {}, "TALK Ada"));
        assert.assert.ok((preTalkRes?.messages || []).join(" ").includes("Author Badge"), "Expected pre-unlock Ada guidance toward Author Badge");

        const unlockedScene = await page.eval(async () => {
          await window.lslApp.runAction("use", "author-badge", null, {}, "USE Badge");
          return window.lslApp.getScene();
        });
        const talkPostUnlock = await page.eval(async () => {
          const res = await window.lslApp.runAction("talk", "ada", null, {}, "TALK Ada");
          return (res?.messages || []).join(" ");
        });
        assert.assert.match(talkPostUnlock, /draft|\/drafts|redlink|broken/i, "Expected post-unlock Ada guidance toward Drafts/redlink loop");

        const draft = unlockedScene.allThings.find((t) => t.roomId === "drafts-archive" && t.properties?.published === false);
        assert.assert.ok(draft, "Expected unpublished draft in Drafts Archive");
        const unresolved = findUnresolvedTargets(unlockedScene.allThings, draft.properties?.body || "");
        assert.assert.ok(unresolved.length >= 1, "Expected unresolved redlink in Drafts Archive draft");

        const targetTitle = unresolved[0];
        const targetSlug = normKey(targetTitle);
        const loopResult = await page.eval(
          async ({ draftId, title, slug }) => {
            await window.lslApp.runAction(
              "create",
              "wikipage",
              null,
              { title, slug, body: "Resolved editorial target.", published: true },
              "CREATE target",
            );
            await window.lslApp.runAction("update", draftId, null, { published: true }, "PUBLISH draft");
            const talkDoneRes = await window.lslApp.runAction("talk", "ada", null, {}, "TALK Ada");
            const snap = await window.lslApp.getTransport().exportState();
            return {
              talkDone: (talkDoneRes?.messages || []).join(" "),
              snap,
            };
          },
          { draftId: draft.id, title: targetTitle, slug: targetSlug },
        );
        assert.assert.notEqual(
          loopResult.talkDone,
          talkPostUnlock,
          "Expected Ada dialogue to update after resolving draft redlink and publishing",
        );

        await page.eval(async (s) => {
          await window.lslApp.getTransport().reset();
          await window.lslApp.getTransport().importState(s);
        }, loopResult.snap);

        const restored = await page.eval(
          async ({ draftId, slug }) => {
            const sc = window.lslApp.getScene();
            const talkAfterImport = await window.lslApp.runAction("talk", "ada", null, {}, "TALK Ada");
            return {
              auth: sc.flags.authenticated,
              hasTargetPage: sc.allThings.some((t) => t.properties?.slug === slug),
              draftPublished: sc.allThings.find((t) => t.id === draftId)?.properties?.published === true,
              talkAfterImport: (talkAfterImport?.messages || []).join(" "),
            };
          },
          { draftId: draft.id, slug: targetSlug },
        );
        assert.assert.equal(restored.auth, true);
        assert.assert.equal(restored.hasTargetPage, true);
        assert.assert.equal(restored.draftPublished, true);
        assert.assert.equal(
          restored.talkAfterImport,
          loopResult.talkDone,
          "Expected Ada's post-completion editorial quest dialogue to survive exportState -> reset -> importState",
        );
        page.assertClean("F19-T2-05");
      });
    },
  });
}
