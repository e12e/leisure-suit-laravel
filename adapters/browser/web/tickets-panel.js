/**
 * CRT Terminal Tickets Panel UI (ADR 0038).
 *
 * - Strictly builds DOM with createElement / textContent / replaceChildren.
 * - Zero unsafe HTML string sinks or dynamic code execution.
 * - Supports Tier 1 declarative #lang lsl IR inspection, hotfix, resume, and patch export.
 */

function el(doc, tag, attrs = {}, text = "") {
  const node = doc.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v === undefined || v === null || v === false) continue;
    if (v === true) {
      node.setAttribute(k, "");
    } else {
      node.setAttribute(k, String(v));
    }
  }
  if (text !== "") {
    node.textContent = String(text);
  }
  return node;
}

function formatJson(value) {
  if (value === undefined || value === null) return "";
  if (typeof value === "string") return value;
  try {
    return JSON.stringify(value, null, 2);
  } catch {
    return String(value);
  }
}

function setNodeContent(node, ...children) {
  if (typeof node.replaceChildren === "function") {
    node.replaceChildren(...children);
    return;
  }
  while (node.firstChild) {
    node.removeChild(node.firstChild);
  }
  for (const child of children) {
    if (child) node.appendChild(child);
  }
}

/**
 * Render the accessible halted-session Tickets panel into container.
 */
export function renderTicketsPanel(container, options = {}) {
  if (!container) return null;
  const doc = options.doc || globalThis.document;
  if (!doc || typeof doc.createElement !== "function") {
    throw new Error("A DOM document with createElement is required.");
  }

  const tickets = Array.isArray(options.tickets) ? options.tickets : [];
  const {
    onRefresh,
    onInspect,
    onEvalTier1,
    onHotfix,
    onResume,
    onExportPatch,
    onAnnounce,
  } = options;

  let activeTicket = tickets[0] || null;

  const root = el(doc, "section", {
    class: "tickets-panel",
    "aria-label": "Halted Session Tickets",
  });

  const header = el(doc, "div", { class: "tickets-panel-header" });
  const heading = el(doc, "h2", { class: "tickets-panel-title" }, "Halted Session Tickets");
  const refreshBtn = el(
    doc,
    "button",
    { type: "button", class: "tickets-btn tickets-btn-refresh" },
    "Refresh Tickets",
  );
  header.appendChild(heading);
  header.appendChild(refreshBtn);

  const statusRegion = el(doc, "div", {
    class: "tickets-status-output",
    role: "status",
    "aria-live": "polite",
    "aria-atomic": "true",
  });

  function announce(message) {
    const text = String(message ?? "");
    statusRegion.textContent = text;
    if (typeof onAnnounce === "function") {
      onAnnounce(text);
    }
  }

  const listWrap = el(doc, "div", { class: "tickets-list-wrap" });
  const listHeading = el(doc, "h3", { class: "tickets-subheading" }, `Tickets (${tickets.length})`);
  const ticketList = el(doc, "ul", {
    class: "tickets-list",
    role: "list",
    "aria-label": "Halted ticket list",
  });
  listWrap.appendChild(listHeading);
  listWrap.appendChild(ticketList);

  const inspector = el(doc, "div", {
    class: "tickets-inspector",
    "aria-label": "Ticket detail inspector",
  });

  const detailMeta = el(doc, "p", { class: "tickets-detail-meta" });
  const snapshotLabel = el(doc, "h4", { class: "tickets-detail-label" }, "Redacted Snapshot");
  const snapshotPre = el(doc, "pre", { class: "tickets-snapshot-pre" });
  const traceLabel = el(doc, "h4", { class: "tickets-detail-label" }, "Rule Trace");
  const tracePre = el(doc, "pre", { class: "tickets-trace-pre" });

  const tier1Wrap = el(doc, "div", { class: "tickets-tier1-wrap" });
  const tier1Label = el(
    doc,
    "label",
    { class: "tickets-field-label", for: "tickets-tier1-input" },
    "Tier 1 #lang lsl Query",
  );
  const tier1Input = el(doc, "input", {
    id: "tickets-tier1-input",
    type: "text",
    class: "tickets-tier1-input",
    placeholder: "route, status, error, room, flags, snapshot, trace",
  });
  const tier1Btn = el(
    doc,
    "button",
    { type: "button", class: "tickets-btn tickets-btn-eval" },
    "Run Tier 1 Eval",
  );
  tier1Wrap.appendChild(tier1Label);
  tier1Wrap.appendChild(tier1Input);
  tier1Wrap.appendChild(tier1Btn);

  const hotfixWrap = el(doc, "div", { class: "tickets-hotfix-wrap" });
  const hotfixLabel = el(
    doc,
    "label",
    { class: "tickets-field-label", for: "tickets-hotfix-textarea" },
    "Hotfix #lang lsl Source",
  );
  const hotfixTextarea = el(doc, "textarea", {
    id: "tickets-hotfix-textarea",
    class: "tickets-hotfix-textarea",
    rows: "6",
    placeholder: "#lang lsl",
  });
  const actionsRow = el(doc, "div", { class: "tickets-actions-row" });
  const hotfixBtn = el(
    doc,
    "button",
    { type: "button", class: "tickets-btn tickets-btn-hotfix" },
    "Validate & Apply Hotfix",
  );
  const resumeBtn = el(
    doc,
    "button",
    { type: "button", class: "tickets-btn tickets-btn-resume" },
    "Resume Session",
  );
  const exportBtn = el(
    doc,
    "button",
    { type: "button", class: "tickets-btn tickets-btn-export" },
    "Export Git Patch",
  );
  actionsRow.appendChild(hotfixBtn);
  actionsRow.appendChild(resumeBtn);
  actionsRow.appendChild(exportBtn);

  hotfixWrap.appendChild(hotfixLabel);
  hotfixWrap.appendChild(hotfixTextarea);
  hotfixWrap.appendChild(actionsRow);

  inspector.appendChild(detailMeta);
  inspector.appendChild(snapshotLabel);
  inspector.appendChild(snapshotPre);
  inspector.appendChild(traceLabel);
  inspector.appendChild(tracePre);
  inspector.appendChild(tier1Wrap);
  inspector.appendChild(hotfixWrap);

  function syncInspector() {
    if (!activeTicket) {
      detailMeta.textContent = "No ticket selected.";
      snapshotPre.textContent = "{}";
      tracePre.textContent = "[]";
      hotfixTextarea.value = "";
      return;
    }
    const id = String(activeTicket.id ?? "");
    const route = String(activeTicket.route ?? "/");
    const status = String(activeTicket.status ?? "halted");
    const err = String(activeTicket.errorMessage ?? activeTicket.error_message ?? "");
    detailMeta.textContent = `Ticket ${id} | Route: ${route} | Status: ${status}${err ? ` | Error: ${err}` : ""}`;
    snapshotPre.textContent = formatJson(activeTicket.snapshot ?? activeTicket.worldStateSnapshot ?? {});
    tracePre.textContent = formatJson(activeTicket.ruleTrace ?? activeTicket.trace ?? []);
    hotfixTextarea.value = String(
      activeTicket.patchedSource ?? activeTicket.originalSource ?? "",
    );
  }

  function renderList() {
    if (tickets.length === 0) {
      const empty = el(doc, "li", { class: "tickets-empty" }, "No halted tickets recorded.");
      setNodeContent(ticketList, empty);
      return;
    }
    const items = [];
    for (const ticket of tickets) {
      const id = String(ticket?.id ?? "");
      const route = String(ticket?.route ?? "/");
      const status = String(ticket?.status ?? "halted");
      const errorSummary = String(
        ticket?.errorMessage ?? ticket?.error_message ?? ticket?.error ?? "",
      ).slice(0, 120);

      const li = el(doc, "li", {
        class: "tickets-list-item",
        "data-ticket-id": id,
      });
      const selectBtn = el(doc, "button", {
        type: "button",
        class: "tickets-item-btn",
        "aria-pressed": activeTicket && activeTicket.id === id ? "true" : "false",
      });
      const idSpan = el(doc, "span", { class: "tickets-item-id" }, id);
      const routeSpan = el(doc, "span", { class: "tickets-item-route" }, route);
      const badge = el(
        doc,
        "span",
        { class: `tickets-status-badge tickets-status-${status}` },
        status,
      );
      const errSpan = el(
        doc,
        "span",
        { class: "tickets-item-error" },
        errorSummary || "No error message",
      );

      selectBtn.appendChild(idSpan);
      selectBtn.appendChild(routeSpan);
      selectBtn.appendChild(badge);
      selectBtn.appendChild(errSpan);
      selectBtn.addEventListener("click", async () => {
        activeTicket = ticket;
        if (typeof onInspect === "function") {
          try {
            const inspected = await onInspect(id, ticket);
            if (inspected && typeof inspected === "object") {
              activeTicket = inspected;
            }
          } catch (errObj) {
            announce(`Inspect failed: ${errObj?.message || errObj}`);
            return;
          }
        }
        renderList();
        syncInspector();
        announce(`Inspecting ticket ${id}`);
      });

      li.appendChild(selectBtn);
      items.push(li);
    }
    setNodeContent(ticketList, ...items);
  }

  refreshBtn.addEventListener("click", async () => {
    if (typeof onRefresh !== "function") return;
    try {
      await onRefresh();
      announce("Tickets refreshed.");
    } catch (errObj) {
      announce(`Refresh failed: ${errObj?.message || errObj}`);
    }
  });

  tier1Btn.addEventListener("click", async () => {
    if (!activeTicket) {
      announce("Select a ticket before running Tier 1 eval.");
      return;
    }
    if (typeof onEvalTier1 !== "function") return;
    const expr = String(tier1Input.value ?? "").trim();
    if (!expr) {
      announce("Enter a Tier 1 query or #lang lsl expression.");
      return;
    }
    try {
      const result = await onEvalTier1(activeTicket.id, expr, activeTicket);
      announce(formatJson(result));
    } catch (errObj) {
      announce(`Tier 1 eval failed: ${errObj?.message || errObj}`);
    }
  });

  hotfixBtn.addEventListener("click", async () => {
    if (!activeTicket) {
      announce("Select a ticket before applying a hotfix.");
      return;
    }
    if (typeof onHotfix !== "function") return;
    const source = String(hotfixTextarea.value ?? "");
    if (!source.trim()) {
      announce("Hotfix source cannot be empty.");
      return;
    }
    try {
      const result = await onHotfix(activeTicket.id, source, activeTicket);
      if (result?.ticket) {
        activeTicket = result.ticket;
        syncInspector();
      }
      announce(result?.patch ? `Hotfix applied.\n${result.patch}` : formatJson(result));
    } catch (errObj) {
      announce(`Hotfix failed: ${errObj?.message || errObj}`);
    }
  });

  resumeBtn.addEventListener("click", async () => {
    if (!activeTicket) {
      announce("Select a ticket before resuming.");
      return;
    }
    if (typeof onResume !== "function") return;
    try {
      const result = await onResume(activeTicket.id, activeTicket);
      if (result?.ticket) {
        activeTicket = result.ticket;
        syncInspector();
      }
      announce(`Session resumed for ticket ${activeTicket.id}.`);
    } catch (errObj) {
      announce(`Resume failed: ${errObj?.message || errObj}`);
    }
  });

  exportBtn.addEventListener("click", async () => {
    if (!activeTicket) {
      announce("Select a ticket before exporting a patch.");
      return;
    }
    if (typeof onExportPatch !== "function") return;
    try {
      const result = await onExportPatch(activeTicket.id, activeTicket);
      announce(result?.patch || formatJson(result));
    } catch (errObj) {
      announce(`Export failed: ${errObj?.message || errObj}`);
    }
  });

  renderList();
  syncInspector();

  root.appendChild(header);
  root.appendChild(listWrap);
  root.appendChild(inspector);
  root.appendChild(statusRegion);
  setNodeContent(container, root);

  return {
    root,
    statusRegion,
    getActiveTicket: () => activeTicket,
    setOutput: announce,
  };
}
