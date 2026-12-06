/**
 * External CSP-safe client-side search, room/category filtering, and TOC focus
 * enhancement for published /u/:handle/:slug and /u/:handle/:slug/p/:record pages.
 */
(() => {
  const searchInput =
    document.getElementById("pub-search-input") ||
    document.querySelector('input[type="search"], input[id*="search" i], input[id*="filter" i]');
  const grid = document.getElementById("pub-records-grid");
  const cards = grid ? Array.from(grid.querySelectorAll("article.card")) : [];
  const tabs = Array.from(
    document.querySelectorAll(
      '.pub-tabs [data-filter], .pub-tabs [data-room], .pub-tabs [data-category], .pub-tabs [role="tab"]',
    ),
  );
  const countEl = document.getElementById("pub-records-count");
  const emptyEl = document.getElementById("pub-search-empty");
  const statusEl = document.getElementById("pub-search-status");

  function tabKey(tab) {
    return String(
      tab.dataset?.filter || tab.dataset?.room || tab.dataset?.category || "all",
    )
      .trim()
      .toLowerCase();
  }

  let activeFilter = "all";
  for (const tab of tabs) {
    if (
      tab.getAttribute("aria-pressed") === "true" ||
      tab.getAttribute("aria-selected") === "true"
    ) {
      activeFilter = tabKey(tab);
      break;
    }
  }

  function applyFilters() {
    const query = String(searchInput?.value || "").trim().toLowerCase();
    for (const tab of tabs) {
      const selected = tabKey(tab) === activeFilter;
      tab.setAttribute("aria-pressed", selected ? "true" : "false");
      tab.classList.toggle("is-active", selected);
    }

    let visibleCount = 0;
    for (const card of cards) {
      const cardRoom = String(card.dataset?.room || "").trim().toLowerCase();
      const cardKind = String(card.dataset?.kind || "").trim().toLowerCase();
      const roomMatch =
        activeFilter === "all" || cardRoom === activeFilter || cardKind === activeFilter;
      const haystack = String(card.dataset?.search || card.textContent || "").toLowerCase();
      const textMatch = !query || haystack.includes(query);
      const show = roomMatch && textMatch;
      card.hidden = !show;
      if (show) visibleCount += 1;
    }

    if (countEl) {
      countEl.textContent = String(visibleCount);
    }
    if (emptyEl) {
      emptyEl.hidden = visibleCount > 0 || cards.length === 0;
    }
    if (statusEl) {
      statusEl.textContent =
        cards.length === 0 ? "" : `Showing ${visibleCount} of ${cards.length} records.`;
    }
  }

  if (searchInput) {
    searchInput.addEventListener("input", applyFilters);
    searchInput.addEventListener("search", applyFilters);
  }

  for (const tab of tabs) {
    tab.addEventListener("click", () => {
      activeFilter = tabKey(tab);
      applyFilters();
    });
  }

  const tocLinks = Array.from(document.querySelectorAll('.article-toc a[href^="#"]'));
  for (const link of tocLinks) {
    link.addEventListener("click", () => {
      const href = link.getAttribute("href") || "";
      const rawId = href.slice(1);
      if (!rawId) return;
      let targetId = rawId;
      try {
        targetId = decodeURIComponent(rawId);
      } catch {
        // Use rawId if decoding fails
      }
      const heading = document.getElementById(targetId);
      if (heading && typeof heading.focus === "function") {
        heading.setAttribute("tabindex", "-1");
        heading.focus({ preventScroll: true });
      }
    });
  }
})();
