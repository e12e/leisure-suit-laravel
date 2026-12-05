/**
 * Scoped MCP Bearer Token management UI inside Wizard Mode.
 */

export function renderMcpTokenSlotView({
  mcpSlot,
  doc,
  edgeAvailable,
  authenticated,
  user,
  mcpState,
  publishState,
  fetchImpl,
  fetchSameOriginJson,
  rerender,
}) {
  if (!mcpSlot || !doc) {
    return;
  }
  if (!edgeAvailable || !authenticated || !user) {
    const note = doc.createElement("p");
    note.className = "hint-text";
    note.textContent = edgeAvailable
      ? "Sign in with a Passkey to create or revoke scoped MCP Bearer tokens for write access."
      : "Passkey-scoped MCP tokens are available on the Cloudflare Workers Edge deployment.";
    mcpSlot.replaceChildren(note);
    return;
  }

  const wrap = doc.createElement("div");
  wrap.className = "mcp-token-manager";

  const row = doc.createElement("div");
  row.className = "source-actions";

  const labelInput = doc.createElement("input");
  labelInput.id = "wizard-mcp-token-label";
  labelInput.type = "text";
  labelInput.placeholder = "Agent token label (e.g. Claude / Antigravity)";

  const scopeSelect = doc.createElement("select");
  scopeSelect.id = "wizard-mcp-token-scope";
  const optRw = doc.createElement("option");
  optRw.value = "read-write";
  optRw.textContent = "read-write";
  const optRead = doc.createElement("option");
  optRead.value = "read";
  optRead.textContent = "read-only";
  scopeSelect.append(optRw, optRead);

  const createBtn = doc.createElement("button");
  createBtn.type = "button";
  createBtn.id = "wizard-mcp-create-token-btn";
  createBtn.className = "action-btn primary-btn";
  createBtn.disabled = mcpState.busy;
  createBtn.textContent = mcpState.busy ? "Working..." : "Create MCP Token";
  createBtn.addEventListener("click", async () => {
    mcpState.busy = true;
    rerender();
    try {
      const res = await fetchSameOriginJson("./api/mcp/tokens", {
        method: "POST",
        body: {
          label: labelInput.value.trim() || "MCP Client Token",
          scope: scopeSelect.value,
          ...(publishState.slug.trim() ? { site_slug: publishState.slug.trim().toLowerCase() } : {}),
        },
        fetchImpl,
      });
      if (res.ok && res.json?.token) {
        mcpState.lastPlaintextToken = res.json.token;
        mcpState.statusText = "Created MCP token (shown below once — store it securely).";
        const listRes = await fetchSameOriginJson("./api/mcp/tokens", { method: "GET", fetchImpl });
        if (listRes.ok && Array.isArray(listRes.json?.tokens)) {
          mcpState.tokens = listRes.json.tokens;
        }
      } else {
        mcpState.statusText = res.json?.error || "Failed to create MCP token.";
      }
    } finally {
      mcpState.busy = false;
      rerender();
    }
  });

  const loadTokensBtn = doc.createElement("button");
  loadTokensBtn.type = "button";
  loadTokensBtn.id = "wizard-mcp-refresh-tokens-btn";
  loadTokensBtn.className = "action-btn";
  loadTokensBtn.textContent = "Load My Tokens";
  loadTokensBtn.addEventListener("click", async () => {
    mcpState.busy = true;
    rerender();
    try {
      const listRes = await fetchSameOriginJson("./api/mcp/tokens", { method: "GET", fetchImpl });
      if (listRes.ok && Array.isArray(listRes.json?.tokens)) {
        mcpState.tokens = listRes.json.tokens;
        mcpState.statusText = `Loaded ${mcpState.tokens.length} token(s).`;
      } else {
        mcpState.statusText = listRes.json?.error || "Could not load tokens.";
      }
    } finally {
      mcpState.busy = false;
      rerender();
    }
  });

  row.append(labelInput, scopeSelect, createBtn, loadTokensBtn);
  wrap.append(row);

  if (mcpState.lastPlaintextToken) {
    const secretBox = doc.createElement("p");
    secretBox.className = "wizard-status-ok";
    secretBox.id = "wizard-mcp-secret-preview";
    secretBox.textContent = `Token (shown once): ${mcpState.lastPlaintextToken}`;
    wrap.append(secretBox);
  }
  if (mcpState.statusText) {
    const st = doc.createElement("p");
    st.className = "hint-text";
    st.textContent = mcpState.statusText;
    wrap.append(st);
  }

  if (mcpState.tokens.length > 0) {
    const ul = doc.createElement("ul");
    ul.className = "blueprint-list";
    for (const tok of mcpState.tokens) {
      const li = doc.createElement("li");
      li.textContent = `${tok.label} [${tok.scope}]${tok.siteSlug ? ` (${tok.siteSlug})` : ""}${tok.revoked ? " [REVOKED]" : ""} `;
      if (!tok.revoked) {
        const revBtn = doc.createElement("button");
        revBtn.type = "button";
        revBtn.className = "action-btn";
        revBtn.textContent = "Revoke";
        revBtn.addEventListener("click", async () => {
          await fetchSameOriginJson(`./api/mcp/tokens/${encodeURIComponent(tok.id)}`, {
            method: "DELETE",
            fetchImpl,
          });
          const listRes = await fetchSameOriginJson("./api/mcp/tokens", { method: "GET", fetchImpl });
          if (listRes.ok && Array.isArray(listRes.json?.tokens)) {
            mcpState.tokens = listRes.json.tokens;
          }
          rerender();
        });
        li.append(revBtn);
      }
      ul.append(li);
    }
    wrap.append(ul);
  }

  mcpSlot.replaceChildren(wrap);
}
