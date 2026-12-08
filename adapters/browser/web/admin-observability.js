/**
 * Admin Observability Dashboard & Scrubbed Log Viewer.
 * - Uses strictly DOM APIs (createElement / createElementNS / textContent); no raw HTML string injection.
 * - Uses strictly relative ./api/... endpoints.
 * - Preserves ADR 0017: zero hardcoded showcase worldIds, room IDs, or entity IDs.
 */

const SVG_NS = "http://www.w3.org/2000/svg";
const VALID_WINDOWS = ["1h", "24h", "7d"];
const VALID_STATUS_FILTERS = [
  { value: "all", label: "All" },
  { value: "errors", label: "Errors" },
  { value: "4xx", label: "4xx" },
  { value: "5xx", label: "5xx" },
];

function setChildren(el, nodes) {
  if (!el) return;
  if (typeof el.replaceChildren === "function") {
    el.replaceChildren(...nodes);
    return;
  }
  while (el.firstChild) {
    el.removeChild(el.firstChild);
  }
  for (const node of nodes) {
    el.appendChild(node);
  }
}

function makeEl(doc, tag, { className = "", text = "", attrs = {} } = {}) {
  const el = doc.createElement(tag);
  if (className) el.className = className;
  if (text !== "") el.textContent = text;
  for (const [k, v] of Object.entries(attrs)) {
    if (v !== undefined && v !== null) {
      el.setAttribute(k, String(v));
    }
  }
  return el;
}

function makeSvgEl(doc, tag, attrs = {}, text = "") {
  const el = doc.createElementNS(SVG_NS, tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v !== undefined && v !== null) {
      el.setAttribute(k, String(v));
    }
  }
  if (text !== "") {
    el.textContent = text;
  }
  return el;
}

function normalizeWindowValue(raw) {
  const clean = String(raw || "24h").trim().toLowerCase();
  return VALID_WINDOWS.includes(clean) ? clean : "24h";
}

function normalizeStatusValue(raw) {
  const clean = String(raw || "all").trim().toLowerCase();
  return VALID_STATUS_FILTERS.some((item) => item.value === clean) ? clean : "all";
}

async function fetchAdminJson(fetchImpl, url) {
  if (typeof fetchImpl !== "function") {
    return { ok: false, status: 0, json: null, error: "Fetch API unavailable." };
  }
  try {
    const res = await fetchImpl(url, {
      method: "GET",
      credentials: "same-origin",
      headers: { Accept: "application/json" },
    });
    let data = null;
    try {
      data = await res.json();
    } catch {
      data = null;
    }
    if (!res.ok || !data || data.ok === false) {
      return {
        ok: false,
        status: res.status || 500,
        json: data,
        error: data?.error || `Request failed (${res.status || "error"}).`,
      };
    }
    return { ok: true, status: res.status, json: data, error: "" };
  } catch (err) {
    return {
      ok: false,
      status: 0,
      json: null,
      error: err?.message || "Network error loading telemetry.",
    };
  }
}

function buildVolumeAndErrorSvg(doc, series) {
  const width = 520;
  const height = 156;
  const padLeft = 36;
  const padRight = 14;
  const padTop = 16;
  const padBottom = 28;
  const plotW = width - padLeft - padRight;
  const plotH = height - padTop - padBottom;

  const svg = makeSvgEl(doc, "svg", {
    viewBox: `0 0 ${width} ${height}`,
    role: "img",
    "aria-label": "Access volume and error rates chart",
    class: "admin-telemetry-svg",
    width: String(width),
    height: String(height),
  });

  const safeSeries = Array.isArray(series) ? series : [];
  const maxReqs = Math.max(1, ...safeSeries.map((pt) => Number(pt?.requests || 0)));

  svg.appendChild(
    makeSvgEl(doc, "line", {
      x1: padLeft,
      y1: padTop + plotH,
      x2: padLeft + plotW,
      y2: padTop + plotH,
      stroke: "currentColor",
      "stroke-opacity": "0.35",
      "stroke-width": "1",
    }),
  );

  svg.appendChild(
    makeSvgEl(
      doc,
      "text",
      {
        x: padLeft - 4,
        y: padTop + 8,
        "text-anchor": "end",
        "font-size": "9",
        fill: "currentColor",
      },
      String(maxReqs),
    ),
  );
  svg.appendChild(
    makeSvgEl(
      doc,
      "text",
      {
        x: padLeft - 4,
        y: padTop + plotH,
        "text-anchor": "end",
        "font-size": "9",
        fill: "currentColor",
      },
      "0",
    ),
  );

  if (safeSeries.length === 0) {
    svg.appendChild(
      makeSvgEl(
        doc,
        "text",
        {
          x: width / 2,
          y: height / 2,
          "text-anchor": "middle",
          "font-size": "11",
          fill: "currentColor",
        },
        "No telemetry buckets in selected window",
      ),
    );
    return svg;
  }

  const slotW = plotW / safeSeries.length;
  const barW = Math.max(4, Math.min(24, slotW * 0.68));
  const ratePoints = [];

  const labelStep = safeSeries.length > 12 ? Math.ceil(safeSeries.length / 6) : 1;

  for (let i = 0; i < safeSeries.length; i += 1) {
    const pt = safeSeries[i] || {};
    const reqs = Math.max(0, Number(pt.requests || 0));
    const errs = Math.max(0, Math.min(reqs, Number(pt.errors || 0)));
    const xCenter = padLeft + i * slotW + slotW / 2;
    const xBar = xCenter - barW / 2;

    const reqH = reqs > 0 ? Math.max(2, (reqs / maxReqs) * plotH) : 0;
    const errH = errs > 0 ? Math.max(2, (errs / maxReqs) * plotH) : 0;

    if (reqH > 0) {
      svg.appendChild(
        makeSvgEl(doc, "rect", {
          x: xBar.toFixed(1),
          y: (padTop + plotH - reqH).toFixed(1),
          width: barW.toFixed(1),
          height: reqH.toFixed(1),
          rx: "2",
          fill: "#3b82f6",
          "fill-opacity": "0.75",
          "data-bucket": pt.label || String(i),
          "data-requests": String(reqs),
        }),
      );
    }

    if (errH > 0) {
      svg.appendChild(
        makeSvgEl(doc, "rect", {
          x: xBar.toFixed(1),
          y: (padTop + plotH - errH).toFixed(1),
          width: barW.toFixed(1),
          height: errH.toFixed(1),
          rx: "2",
          fill: "#ef4444",
          "fill-opacity": "0.9",
          "data-bucket": pt.label || String(i),
          "data-errors": String(errs),
        }),
      );
    }

    const errRate = reqs > 0 ? errs / reqs : 0;
    const rateY = padTop + plotH - errRate * plotH;
    ratePoints.push(`${xCenter.toFixed(1)},${rateY.toFixed(1)}`);

    if (i % labelStep === 0 || i === safeSeries.length - 1) {
      svg.appendChild(
        makeSvgEl(
          doc,
          "text",
          {
            x: xCenter.toFixed(1),
            y: height - 8,
            "text-anchor": "middle",
            "font-size": "9",
            fill: "currentColor",
          },
          String(pt.label || ""),
        ),
      );
    }
  }

  if (ratePoints.length > 1) {
    svg.appendChild(
      makeSvgEl(doc, "polyline", {
        points: ratePoints.join(" "),
        fill: "none",
        stroke: "#f59e0b",
        "stroke-width": "1.5",
        "data-series": "error-rate",
      }),
    );
  }

  return svg;
}

function buildTopRoutesSvg(doc, topRoutes) {
  const safeRoutes = Array.isArray(topRoutes) ? topRoutes.slice(0, 8) : [];
  const rowHeight = 22;
  const height = Math.max(64, safeRoutes.length * rowHeight + 24);
  const width = 520;
  const labelW = 104;
  const valueW = 92;
  const barMaxW = width - labelW - valueW - 16;

  const svg = makeSvgEl(doc, "svg", {
    viewBox: `0 0 ${width} ${height}`,
    role: "img",
    "aria-label": "Top route groups chart",
    class: "admin-telemetry-svg",
    width: String(width),
    height: String(height),
  });

  if (safeRoutes.length === 0) {
    svg.appendChild(
      makeSvgEl(
        doc,
        "text",
        {
          x: width / 2,
          y: height / 2,
          "text-anchor": "middle",
          "font-size": "11",
          fill: "currentColor",
        },
        "No route traffic recorded",
      ),
    );
    return svg;
  }

  const maxReqs = Math.max(1, ...safeRoutes.map((r) => Number(r?.requests || 0)));

  for (let i = 0; i < safeRoutes.length; i += 1) {
    const r = safeRoutes[i] || {};
    const y = 12 + i * rowHeight;
    const reqs = Math.max(0, Number(r.requests || 0));
    const errs = Math.max(0, Number(r.errors || 0));
    const w = reqs > 0 ? Math.max(3, (reqs / maxReqs) * barMaxW) : 0;
    const errW = errs > 0 && reqs > 0 ? Math.max(2, (errs / reqs) * w) : 0;

    svg.appendChild(
      makeSvgEl(
        doc,
        "text",
        {
          x: labelW - 8,
          y: y + 12,
          "text-anchor": "end",
          "font-size": "10",
          fill: "currentColor",
        },
        String(r.routeGroup || "app"),
      ),
    );

    if (w > 0) {
      svg.appendChild(
        makeSvgEl(doc, "rect", {
          x: labelW,
          y: y + 2,
          width: w.toFixed(1),
          height: "12",
          rx: "2",
          fill: "#10b981",
          "fill-opacity": "0.8",
          "data-route-group": String(r.routeGroup || "app"),
        }),
      );
    }

    if (errW > 0) {
      svg.appendChild(
        makeSvgEl(doc, "rect", {
          x: labelW,
          y: y + 2,
          width: errW.toFixed(1),
          height: "12",
          rx: "2",
          fill: "#ef4444",
          "fill-opacity": "0.9",
        }),
      );
    }

    svg.appendChild(
      makeSvgEl(
        doc,
        "text",
        {
          x: labelW + barMaxW + 8,
          y: y + 12,
          "text-anchor": "start",
          "font-size": "10",
          fill: "currentColor",
        },
        `${reqs} req (${errs} err)`,
      ),
    );
  }

  return svg;
}

export function renderAdminObservabilityPanel({
  containerEl,
  fetchImpl = globalThis.fetch,
  doc = containerEl?.ownerDocument || globalThis.document,
  initialWindow = "24h",
} = {}) {
  if (!containerEl || !doc) {
    throw new Error("renderAdminObservabilityPanel requires containerEl and document.");
  }

  const state = {
    window: normalizeWindowValue(initialWindow),
    statusFilter: "all",
    routeGroup: "",
    limit: 100,
    loading: false,
    error: "",
    metrics: null,
    logs: [],
    totalLogs: 0,
    backend: "unloaded",
  };

  const root = makeEl(doc, "section", {
    className: "admin-observability-panel",
    attrs: { "data-testid": "admin-observability-panel" },
  });

  // Header & Window Controls
  const header = makeEl(doc, "div", { className: "admin-observability-header" });
  const titleEl = makeEl(doc, "h3", {
    className: "admin-observability-title",
    text: "Telemetry & Request Logs",
  });
  header.appendChild(titleEl);

  const controls = makeEl(doc, "div", { className: "admin-observability-controls" });
  const windowLabel = makeEl(doc, "label", { text: "Window: " });
  const windowSelect = makeEl(doc, "select", {
    attrs: { "aria-label": "Telemetry window", "data-control": "window" },
  });
  for (const w of VALID_WINDOWS) {
    const opt = makeEl(doc, "option", { text: w, attrs: { value: w } });
    opt.value = w;
    opt.selected = state.window === w;
    windowSelect.appendChild(opt);
  }
  windowLabel.appendChild(windowSelect);
  controls.appendChild(windowLabel);

  const refreshBtn = makeEl(doc, "button", {
    className: "action-btn",
    text: "Refresh",
    attrs: { type: "button", "data-control": "refresh" },
  });
  controls.appendChild(refreshBtn);
  header.appendChild(controls);
  root.appendChild(header);

  const statusLine = makeEl(doc, "p", {
    className: "admin-observability-status",
    text: "Loading telemetry...",
    attrs: { "aria-live": "polite", "data-role": "status-line" },
  });
  root.appendChild(statusLine);

  // KPI Cards
  const kpiGrid = makeEl(doc, "div", {
    className: "admin-observability-kpis",
    attrs: { "data-role": "kpi-grid" },
  });
  root.appendChild(kpiGrid);

  // Charts
  const chartsWrap = makeEl(doc, "div", { className: "admin-observability-charts" });
  const volumeChartBox = makeEl(doc, "div", {
    className: "admin-observability-chart-box",
    attrs: { "data-role": "volume-chart" },
  });
  const routesChartBox = makeEl(doc, "div", {
    className: "admin-observability-chart-box",
    attrs: { "data-role": "routes-chart" },
  });
  chartsWrap.appendChild(volumeChartBox);
  chartsWrap.appendChild(routesChartBox);
  root.appendChild(chartsWrap);

  // Log Filters
  const logHeader = makeEl(doc, "div", { className: "admin-observability-log-filters" });
  const statusSelectLabel = makeEl(doc, "label", { text: "Status: " });
  const statusSelect = makeEl(doc, "select", {
    attrs: { "aria-label": "Log status filter", "data-control": "status-filter" },
  });
  for (const item of VALID_STATUS_FILTERS) {
    const opt = makeEl(doc, "option", { text: item.label, attrs: { value: item.value } });
    opt.value = item.value;
    opt.selected = state.statusFilter === item.value;
    statusSelect.appendChild(opt);
  }
  statusSelectLabel.appendChild(statusSelect);
  logHeader.appendChild(statusSelectLabel);

  const routeSelectLabel = makeEl(doc, "label", { text: "Route Group: " });
  const routeSelect = makeEl(doc, "select", {
    attrs: { "aria-label": "Route group filter", "data-control": "route-group-filter" },
  });
  const defaultRouteOpt = makeEl(doc, "option", { text: "All Routes", attrs: { value: "" } });
  defaultRouteOpt.value = "";
  routeSelect.appendChild(defaultRouteOpt);
  routeSelectLabel.appendChild(routeSelect);
  logHeader.appendChild(routeSelectLabel);
  root.appendChild(logHeader);

  // Scrubbed Logs Table
  const logsContainer = makeEl(doc, "div", {
    className: "admin-observability-logs",
    attrs: { "data-role": "logs-container" },
  });
  root.appendChild(logsContainer);

  setChildren(containerEl, [root]);

  function renderKpis() {
    const totals = state.metrics?.totals || {
      requests: 0,
      errors4xx: 0,
      errors5xx: 0,
      errorRatePct: 0,
      avgLatencyMs: 0,
      p95LatencyMs: 0,
    };

    const cards = [
      { label: "Total Requests", value: String(totals.requests ?? 0), key: "requests" },
      { label: "Error Rate", value: `${Number(totals.errorRatePct ?? 0)}%`, key: "error-rate" },
      {
        label: "4xx / 5xx",
        value: `${totals.errors4xx ?? 0} / ${totals.errors5xx ?? 0}`,
        key: "error-counts",
      },
      {
        label: "Avg / p95 ms",
        value: `${totals.avgLatencyMs ?? 0} / ${totals.p95LatencyMs ?? 0} ms`,
        key: "latency",
      },
      { label: "Backend", value: String(state.backend || "memory"), key: "backend" },
    ];

    const cardEls = cards.map((card) => {
      const box = makeEl(doc, "div", {
        className: "admin-kpi-card",
        attrs: { "data-kpi": card.key },
      });
      box.appendChild(makeEl(doc, "span", { className: "admin-kpi-label", text: card.label }));
      box.appendChild(makeEl(doc, "strong", { className: "admin-kpi-value", text: card.value }));
      return box;
    });
    setChildren(kpiGrid, cardEls);
  }

  function renderCharts() {
    const seriesTitle = makeEl(doc, "h4", { text: `Volume & Errors (${state.window})` });
    const volumeSvg = buildVolumeAndErrorSvg(doc, state.metrics?.series || []);
    setChildren(volumeChartBox, [seriesTitle, volumeSvg]);

    const routesTitle = makeEl(doc, "h4", { text: "Top Route Groups" });
    const routesSvg = buildTopRoutesSvg(doc, state.metrics?.topRoutes || []);
    setChildren(routesChartBox, [routesTitle, routesSvg]);
  }

  function syncRouteGroupOptions() {
    const known = new Set();
    for (const r of state.metrics?.topRoutes || []) {
      if (r?.routeGroup) known.add(String(r.routeGroup));
    }
    for (const row of state.logs || []) {
      if (row?.routeGroup) known.add(String(row.routeGroup));
    }
    if (state.routeGroup) {
      known.add(state.routeGroup);
    }

    const opts = [];
    const allOpt = makeEl(doc, "option", { text: "All Routes", attrs: { value: "" } });
    allOpt.value = "";
    allOpt.selected = state.routeGroup === "";
    opts.push(allOpt);

    for (const rg of Array.from(known).sort()) {
      const opt = makeEl(doc, "option", { text: rg, attrs: { value: rg } });
      opt.value = rg;
      opt.selected = state.routeGroup === rg;
      opts.push(opt);
    }
    setChildren(routeSelect, opts);
    routeSelect.value = state.routeGroup;
  }

  function renderLogsTable() {
    if (!Array.isArray(state.logs) || state.logs.length === 0) {
      const empty = makeEl(doc, "p", {
        className: "admin-observability-empty",
        text: "No matching request logs in this window.",
      });
      setChildren(logsContainer, [empty]);
      return;
    }

    const table = makeEl(doc, "table", {
      className: "admin-observability-table",
      attrs: { "data-role": "logs-table" },
    });
    const thead = makeEl(doc, "thead");
    const headRow = makeEl(doc, "tr");
    for (const col of ["Time", "Runtime", "Method", "Route Group", "Path", "Status", "Duration", "Error"]) {
      headRow.appendChild(makeEl(doc, "th", { text: col }));
    }
    thead.appendChild(headRow);
    table.appendChild(thead);

    const tbody = makeEl(doc, "tbody");
    for (const row of state.logs) {
      const tr = makeEl(doc, "tr", {
        className: Number(row?.statusCode || 200) >= 400 ? "admin-log-row-error" : "admin-log-row",
      });
      tr.appendChild(makeEl(doc, "td", { text: String(row?.createdAt || "") }));
      tr.appendChild(makeEl(doc, "td", { text: String(row?.runtime || "") }));
      tr.appendChild(makeEl(doc, "td", { text: String(row?.method || "") }));
      tr.appendChild(makeEl(doc, "td", { text: String(row?.routeGroup || "") }));
      tr.appendChild(makeEl(doc, "td", { text: String(row?.path || "") }));
      tr.appendChild(makeEl(doc, "td", { text: String(row?.statusCode ?? "") }));
      tr.appendChild(makeEl(doc, "td", { text: `${row?.durationMs ?? 0} ms` }));
      tr.appendChild(makeEl(doc, "td", { text: String(row?.errorMessage || "-") }));
      tbody.appendChild(tr);
    }
    table.appendChild(tbody);
    setChildren(logsContainer, [table]);
  }

  function render() {
    if (state.error) {
      statusLine.textContent = state.error;
    } else if (state.loading) {
      statusLine.textContent = "Loading telemetry...";
    } else {
      statusLine.textContent = `Backend: ${state.backend} | Window: ${state.window} | Showing ${state.logs.length} of ${state.totalLogs} logs`;
    }
    renderKpis();
    renderCharts();
    syncRouteGroupOptions();
    renderLogsTable();
  }

  async function fetchLogsOnly() {
    const logParams = new URLSearchParams({
      window: state.window,
      status: state.statusFilter,
      limit: String(state.limit),
    });
    if (state.routeGroup) {
      logParams.set("routeGroup", state.routeGroup);
    }
    const logsRes = await fetchAdminJson(fetchImpl, `./api/admin/logs?${logParams.toString()}`);
    if (!logsRes.ok) {
      state.error = logsRes.error;
      render();
      return { ok: false, status: logsRes.status, error: logsRes.error };
    }
    state.error = "";
    state.backend = logsRes.json.backend || state.backend;
    state.logs = Array.isArray(logsRes.json.logs) ? logsRes.json.logs : [];
    state.totalLogs = Number(logsRes.json.total ?? state.logs.length);
    render();
    return { ok: true, status: 200, logs: state.logs };
  }

  async function refresh() {
    state.loading = true;
    state.error = "";
    render();

    const metricsUrl = `./api/admin/metrics?window=${encodeURIComponent(state.window)}`;
    const logParams = new URLSearchParams({
      window: state.window,
      status: state.statusFilter,
      limit: String(state.limit),
    });
    if (state.routeGroup) {
      logParams.set("routeGroup", state.routeGroup);
    }
    const logsUrl = `./api/admin/logs?${logParams.toString()}`;

    const [metricsRes, logsRes] = await Promise.all([
      fetchAdminJson(fetchImpl, metricsUrl),
      fetchAdminJson(fetchImpl, logsUrl),
    ]);

    state.loading = false;
    if (!metricsRes.ok) {
      state.error = metricsRes.error;
      render();
      return { ok: false, status: metricsRes.status, error: metricsRes.error };
    }
    if (!logsRes.ok) {
      state.metrics = metricsRes.json;
      state.backend = metricsRes.json.backend || "memory";
      state.error = logsRes.error;
      render();
      return { ok: false, status: logsRes.status, error: logsRes.error };
    }

    state.metrics = metricsRes.json;
    state.backend = metricsRes.json.backend || logsRes.json.backend || "memory";
    state.logs = Array.isArray(logsRes.json.logs) ? logsRes.json.logs : [];
    state.totalLogs = Number(logsRes.json.total ?? state.logs.length);
    render();
    return { ok: true, status: 200, metrics: state.metrics, logs: state.logs };
  }

  windowSelect.addEventListener("change", () => {
    state.window = normalizeWindowValue(windowSelect.value);
    void refresh();
  });

  refreshBtn.addEventListener("click", () => {
    void refresh();
  });

  statusSelect.addEventListener("change", () => {
    state.statusFilter = normalizeStatusValue(statusSelect.value);
    void fetchLogsOnly();
  });

  routeSelect.addEventListener("change", () => {
    state.routeGroup = String(routeSelect.value || "").trim();
    void fetchLogsOnly();
  });

  const ready = refresh();

  return {
    root,
    ready,
    refresh,
    fetchLogsOnly,
    setWindow(nextWindow) {
      state.window = normalizeWindowValue(nextWindow);
      windowSelect.value = state.window;
      return refresh();
    },
    setStatusFilter(nextStatus) {
      state.statusFilter = normalizeStatusValue(nextStatus);
      statusSelect.value = state.statusFilter;
      return fetchLogsOnly();
    },
    setRouteGroupFilter(nextRouteGroup) {
      state.routeGroup = String(nextRouteGroup || "").trim();
      routeSelect.value = state.routeGroup;
      return fetchLogsOnly();
    },
    getState() {
      return { ...state };
    },
    destroy() {
      setChildren(containerEl, []);
    },
  };
}
