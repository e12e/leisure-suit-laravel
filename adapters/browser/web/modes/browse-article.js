/**
 * Browse Article Reader Panel (modes/browse-article.js).
 * Extracted from modes/browse.js to separate the 65ch article reader, inline
 * revision editor, TOC/backlinks/revisions drawers, sandbox mount, and comment
 * thread from the directory/archetype shell. DOM nodes built via createElement.
 */

import { computeBacklinks, renderMarkdownDom } from "./markdown.js";
import {
  attachMediaFieldControls,
  buildPropFieldInput,
  findAuthUnlockThing,
  humanizePropName,
  isSafeMediaImageUrl,
  readPropInputs,
  slugifyText,
  unlockAuthWithHint,
} from "./helpers.js";

export function renderArticleReaderPanel(
  doc,
  thing,
  scene,
  blueprint,
  roomMap,
  allThings,
  worldId,
  ctx,
  readerOpts = {},
  deps = {},
) {
  const {
    renderBrowseView,
    goBackToDirectory,
    openComposeOrFallback,
    getToc,
    buildTocListElement,
    buildArticleHref,
    navigateToArticle,
    findCommentCreateKind,
    collectArticleComments,
  } = deps;
  const { app, browseState, announce } = ctx;
  const wikiMode = Boolean(readerOpts.wikiMode);
  const props =
    thing.properties && typeof thing.properties === "object" ? thing.properties : {};
  const titleText = String(
    props.title || props.role || props.name || thing.name || thing.id,
  );
  const backlinksMap = computeBacklinks(allThings);
  const inbound = backlinksMap.get(thing.id) || [];
  const revisions = Array.isArray(scene?.revisions?.[thing.id])
    ? scene.revisions[thing.id]
    : [];
  const rInfo = roomMap.get(thing.roomId);

  doc.title = `${titleText} — ${scene?.title || "Wiki"} | Leisure Suit Laravel`;

  const panel = doc.createElement("article");
  panel.id = "browse-article-reader";
  panel.className = wikiMode ? "panel article-reader wiki-article-reader" : "panel article-reader";
  panel.setAttribute("aria-labelledby", "article-reader-title");

  if (wikiMode) {
    const crumbs = doc.createElement("nav");
    crumbs.className = "wiki-breadcrumbs";
    crumbs.setAttribute("aria-label", "Breadcrumb");

    const siteBtn = doc.createElement("button");
    siteBtn.type = "button";
    siteBtn.className = "wiki-crumb-link";
    siteBtn.textContent = scene?.title || "Wiki";
    siteBtn.addEventListener("click", () => {
      browseState.directoryRequested = true;
      browseState.autoOpenedLanding = false;
      browseState.selectedThingId = "";
      browseState.roomFilter = "";
      renderBrowseView(ctx);
    });
    crumbs.append(siteBtn);

    if (rInfo?.name) {
      const sep1 = doc.createElement("span");
      sep1.className = "wiki-crumb-sep";
      sep1.setAttribute("aria-hidden", "true");
      sep1.textContent = "/";
      const secBtn = doc.createElement("button");
      secBtn.type = "button";
      secBtn.className = "wiki-crumb-link";
      secBtn.textContent = rInfo.name;
      secBtn.addEventListener("click", () => {
        browseState.directoryRequested = true;
        browseState.autoOpenedLanding = false;
        browseState.selectedThingId = "";
        browseState.roomFilter = thing.roomId || "";
        browseState.scope = "all";
        renderBrowseView(ctx);
      });
      crumbs.append(sep1, secBtn);
    }

    const sep2 = doc.createElement("span");
    sep2.className = "wiki-crumb-sep";
    sep2.setAttribute("aria-hidden", "true");
    sep2.textContent = "/";
    const curSpan = doc.createElement("span");
    curSpan.className = "wiki-crumb-current";
    curSpan.setAttribute("aria-current", "page");
    curSpan.textContent = titleText;
    crumbs.append(sep2, curSpan);
    panel.append(crumbs);
  }

  const topBar = doc.createElement("div");
  topBar.className = "section-bar";

  const backBtn = doc.createElement("button");
  backBtn.type = "button";
  backBtn.id = "article-back-btn";
  backBtn.className = "action-btn";
  const stackLen = Array.isArray(browseState.articleStack) ? browseState.articleStack.length : 0;
  backBtn.textContent =
    stackLen > 1 || browseState.historyDepth > 1
      ? "Back"
      : wikiMode
        ? "All Pages"
        : "Back to Directory";
  backBtn.addEventListener("click", () => {
    browseState.directoryRequested = true;
    if (browseState.autoOpenedLanding && stackLen === 0) {
      browseState.autoOpenedLanding = false;
      browseState.selectedThingId = "";
      renderBrowseView(ctx);
      return;
    }
    goBackToDirectory(ctx);
  });

  const actionGroup = doc.createElement("div");
  actionGroup.className = "record-actions";

  const inlineEditBtn = doc.createElement("button");
  inlineEditBtn.type = "button";
  inlineEditBtn.id = "article-inline-edit-btn";
  inlineEditBtn.className = "action-btn";
  inlineEditBtn.textContent = browseState.inlineEdit
    ? "Cancel Edit"
    : wikiMode
      ? "Edit"
      : "Edit Inline";
  inlineEditBtn.addEventListener("click", () => {
    browseState.inlineEdit = !browseState.inlineEdit;
    browseState.readerStatus = "";
    browseState.inlineUnlockHint = null;
    if (!browseState.inlineEdit) {
      browseState.inlineDraftValues = {};
    }
    renderBrowseView(ctx);
  });

  if (wikiMode) {
    const historyBtn = doc.createElement("button");
    historyBtn.type = "button";
    historyBtn.id = "article-history-btn";
    historyBtn.className = "action-btn";
    historyBtn.textContent = "History";
    historyBtn.addEventListener("click", () => {
      const revDrawer = panel.querySelector("#article-revisions-drawer");
      if (revDrawer) {
        revDrawer.open = true;
        revDrawer.scrollIntoView?.({ block: "nearest" });
      }
    });

    const newPageBtn = doc.createElement("button");
    newPageBtn.type = "button";
    newPageBtn.id = "article-new-page-btn";
    newPageBtn.className = "action-btn";
    newPageBtn.textContent = "+ New Page";
    newPageBtn.addEventListener("click", () => {
      openComposeOrFallback(ctx, {
        kind: thing.kind || "wikipage",
        roomId: thing.roomId || undefined,
        onCreated: () => renderBrowseView(ctx),
      });
    });
    actionGroup.append(inlineEditBtn, historyBtn, newPageBtn);
  }

  const moreMenu = doc.createElement("details");
  moreMenu.className = "article-more-menu";
  const moreSummary = doc.createElement("summary");
  moreSummary.className = "action-btn";
  moreSummary.setAttribute("aria-label", "More article actions");
  moreSummary.textContent = "⋯";
  const moreList = doc.createElement("div");
  moreList.className = "article-more-actions";

  const advBtn = doc.createElement("button");
  advBtn.type = "button";
  advBtn.className = "action-btn";
  advBtn.textContent = "Open in Game";
  advBtn.addEventListener("click", () => {
    ctx.inspectThingInAdventure(thing.id, thing.roomId || null);
  });

  const wizBtn = doc.createElement("button");
  wizBtn.type = "button";
  wizBtn.className = "action-btn";
  wizBtn.textContent = "Edit in Build";
  wizBtn.addEventListener("click", () => {
    ctx.openThingInWizard(thing.id);
  });

  const recVoiceBtn = doc.createElement("button");
  recVoiceBtn.type = "button";
  recVoiceBtn.id = "article-record-voiceover-btn";
  recVoiceBtn.className = "action-btn";
  recVoiceBtn.textContent = "Record Voiceover";
  recVoiceBtn.addEventListener("click", () => {
    const voText = String(props.body || props.summary || thing.description || titleText);
    app?.openVoiceoverRecorder?.({
      text: voText,
      speaker: "narrator",
      label: titleText,
    });
  });

  if (wikiMode) {
    moreList.append(advBtn, wizBtn, recVoiceBtn);
    moreMenu.append(moreSummary, moreList);
    actionGroup.append(moreMenu);
  } else {
    moreList.append(advBtn, wizBtn);
    moreMenu.append(moreSummary, moreList);
    actionGroup.append(recVoiceBtn, inlineEditBtn, moreMenu);
  }
  topBar.append(backBtn, actionGroup);
  panel.append(topBar);

  const h3 = doc.createElement("h3");
  h3.id = "article-reader-title";
  h3.className = "article-reader-heading";
  h3.tabIndex = -1;
  h3.textContent = titleText;
  panel.append(h3);

  const readerPhotoUrl = [props.photo, props.avatar, props.image]
    .find((candidate) => isSafeMediaImageUrl(candidate));
  if (readerPhotoUrl && !browseState.inlineEdit) {
    const photoWrap = doc.createElement("div");
    photoWrap.className = "article-headshot-wrap";
    const img = doc.createElement("img");
    img.id = "article-headshot-img";
    img.className =
      thing.kind === "contact" || thing.kind === "person"
        ? "article-headshot-img is-portrait"
        : "article-headshot-img";
    img.src = readerPhotoUrl;
    img.alt = `${titleText} photo`;
    photoWrap.append(img);
    panel.append(photoWrap);
  }

  const metaLine = doc.createElement("p");
  metaLine.className = "record-meta-line";
  metaLine.textContent = [
    thing.kind,
    props.slug ? `/${props.slug}` : "",
    rInfo?.name || rInfo?.route || "",
    typeof props.published === "boolean"
      ? props.published
        ? "Published"
        : "Draft"
      : "",
  ]
    .filter(Boolean)
    .join(" · ");
  panel.append(metaLine);

  const authenticated = Boolean(scene?.flags?.authenticated);
  const authItem = findAuthUnlockThing(scene, blueprint, browseState.inlineUnlockHint);

  if (browseState.readerStatus) {
    const statusP = doc.createElement("p");
    statusP.className = browseState.readerOk ? "wizard-status-ok" : "dialog-error";
    statusP.textContent = browseState.readerStatus;
    panel.append(statusP);
  }

  const showUnlockBtn =
    !authenticated &&
    authItem &&
    (browseState.inlineEdit || (browseState.readerStatus && !browseState.readerOk));
  if (showUnlockBtn) {
    const unlockBtn = doc.createElement("button");
    unlockBtn.type = "button";
    unlockBtn.id = "article-inline-unlock-btn";
    unlockBtn.className = "action-btn primary-btn";
    const vLabel =
      (authItem.unlockVerb || "use").charAt(0).toUpperCase() +
      (authItem.unlockVerb || "use").slice(1);
    unlockBtn.textContent = `${vLabel} ${authItem.name} (Unlock)`;
    unlockBtn.addEventListener("click", async () => {
      const unlockRes = await unlockAuthWithHint(app, browseState.inlineUnlockHint);
      browseState.readerOk = Boolean(unlockRes?.ok);
      browseState.readerStatus = unlockRes?.ok
        ? `${unlockRes.res?.messages?.[0] || "Unlocked."} Click Save Revision to apply.`
        : unlockRes?.res?.messages?.[0] || "Unlock failed.";
      if (unlockRes?.ok) {
        browseState.inlineUnlockHint = null;
      }
      renderBrowseView(ctx);
      announce?.(browseState.readerStatus);
    });
    panel.append(unlockBtn);
  }

  const bodyText = String(props.body || props.summary || thing.description || "");

  if (browseState.inlineEdit) {
    const editForm = doc.createElement("form");
    editForm.id = "article-inline-edit-form";
    editForm.className = "wizard-form";
    const kindDef = scene.kinds?.[thing.kind];
    const kindProps = Array.isArray(kindDef?.properties) ? kindDef.properties : [];
    const propInputs = [];
    for (const pd of kindProps) {
      const hasDraft = Object.prototype.hasOwnProperty.call(
        browseState.inlineDraftValues || {},
        pd.name,
      );
      const initVal = hasDraft ? browseState.inlineDraftValues[pd.name] : props[pd.name];
      const { wrapper, input } = buildPropFieldInput(
        doc,
        "article-edit",
        pd,
        initVal,
      );
      input.addEventListener?.("input", () => {
        browseState.inlineDraftValues[pd.name] =
          input.dataset.propType === "boolean" ? Boolean(input.checked) : String(input.value ?? "");
      });
      input.addEventListener?.("change", () => {
        browseState.inlineDraftValues[pd.name] =
          input.dataset.propType === "boolean" ? Boolean(input.checked) : String(input.value ?? "");
      });
      attachMediaFieldControls({
        doc,
        app,
        propName: pd.name,
        kindName: thing.kind,
        inputEl: input,
        wrapperEl: wrapper,
        onChange: (val) => {
          browseState.inlineDraftValues[pd.name] = val;
        },
        labelPrefix: titleText,
      });
      propInputs.push(input);
      editForm.append(wrapper);
    }
    const saveBtn = doc.createElement("button");
    saveBtn.type = "submit";
    saveBtn.id = "article-inline-save-btn";
    saveBtn.className = "action-btn primary-btn";
    saveBtn.disabled = Boolean(browseState.inlineSubmitting);
    saveBtn.textContent = "Save Revision";
    editForm.append(saveBtn);

    editForm.addEventListener("submit", async (ev) => {
      ev.preventDefault();
      if (browseState.inlineSubmitting) return;
      for (const inp of propInputs) {
        const pName = inp.dataset?.propName;
        if (!pName) continue;
        browseState.inlineDraftValues[pName] =
          inp.dataset.propType === "boolean" ? Boolean(inp.checked) : String(inp.value ?? "");
      }
      if (typeof editForm.checkValidity === "function" && !editForm.checkValidity()) {
        editForm.reportValidity?.();
        return;
      }
      const parsed = readPropInputs(propInputs);
      if (parsed.error) {
        browseState.readerOk = false;
        browseState.readerStatus = parsed.error;
        renderBrowseView(ctx);
        announce?.(parsed.error);
        return;
      }
      browseState.inlineSubmitting = true;
      saveBtn.disabled = true;
      try {
        const res = await app.runAction(
          "update",
          thing.id,
          null,
          parsed.payload,
          `UPDATE ${thing.name}`,
        );
        browseState.inlineSubmitting = false;
        browseState.readerOk = Boolean(res?.ok);
        browseState.readerStatus =
          res?.messages?.[0] || (res?.ok ? "Revision saved." : "Update refused.");
        browseState.inlineUnlockHint = res?.ok ? null : res?.unlockHint || null;
        if (res?.ok) {
          browseState.inlineEdit = false;
          browseState.inlineDraftValues = {};
        }
        renderBrowseView(ctx);
        announce?.(browseState.readerStatus);
      } finally {
        browseState.inlineSubmitting = false;
        saveBtn.disabled = false;
      }
    });
    panel.append(editForm);
  } else {
    const toc = getToc(app, bodyText);
    if (readerOpts.tocOut) {
      readerOpts.tocOut.toc = toc;
      readerOpts.tocOut.panel = panel;
    }
    if (toc.length > 0 && !wikiMode) {
      const tocDetails = doc.createElement("details");
      tocDetails.className = "article-subsection article-toc article-drawer";
      const tocSummary = doc.createElement("summary");
      tocSummary.textContent = `On This Page (${toc.length})`;
      tocDetails.append(tocSummary);

      const nav = doc.createElement("nav");
      nav.setAttribute("aria-label", "On this page");
      nav.append(buildTocListElement(doc, toc, panel));
      tocDetails.append(nav);
      panel.append(tocDetails);
    }

    const hiddenMeta = new Set([
      "slug",
      "body",
      "summary",
      "published",
      "icon",
      "sprite",
      "x",
      "y",
      "starter-lsl",
      "solution-lsl",
      "check-kind",
      "hint",
      "lesson-order",
    ]);
    const metaEntries = Object.entries(props).filter(
      ([k, v]) =>
        !hiddenMeta.has(k) &&
        v !== null &&
        v !== undefined &&
        String(v).trim() !== "",
    );
    if (metaEntries.length > 0) {
      const dl = doc.createElement("dl");
      dl.className = "reader-meta-grid";
      for (const [k, v] of metaEntries) {
        const item = doc.createElement("div");
        item.className = "reader-meta-item";
        const dt = doc.createElement("dt");
        dt.textContent = humanizePropName(k);
        const dd = doc.createElement("dd");
        dd.textContent = typeof v === "boolean" ? (v ? "Yes" : "No") : String(v);
        item.append(dt, dd);
        dl.append(item);
      }
      panel.append(dl);
    }

    const prose = renderMarkdownDom(doc, bodyText, allThings, {
      buildWikiHref: (resolved) => buildArticleHref(worldId, resolved),
      onWorldTeleport: async (targetWorldId, roomRoute) => {
        const res = await app?.teleportToWorldRoute?.(targetWorldId, roomRoute);
        if (res && res.ok === false) {
          browseState.readerOk = false;
          browseState.readerStatus = res.messages?.[0] || "Unknown teleport target.";
          announce?.(browseState.readerStatus);
          renderBrowseView(ctx);
        }
      },
      onStageLink: async (stageRef) => {
        const res = await app?.enterStagePortal?.(stageRef);
        if (res && res.ok === false) {
          browseState.readerOk = false;
          browseState.readerStatus = res.error || "Stage portal unavailable.";
          announce?.(browseState.readerStatus);
        }
        renderBrowseView(ctx);
      },
      onWikilink: (resolved) => {
        navigateToArticle(ctx, resolved);
        announce?.(`Navigated to ${resolved.properties?.title || resolved.name}.`);
      },
      onMissingWikilink: (targetName) => {
        openComposeOrFallback(ctx, {
          kind: thing.kind,
          title: targetName,
          slug: slugifyText(targetName),
          onCreated: () => {
            renderBrowseView(ctx);
          },
        });
        announce?.(`Creating missing page "${targetName}".`);
      },
    });
    prose.addEventListener("click", (ev) => {
      const anchor = ev.target?.closest?.("a[href]");
      if (!anchor) return;
      const href = String(anchor.getAttribute("href") || "").trim();
      const lower = href.toLowerCase();
      if (lower === "lsl://tutorial" || lower.includes("mode=tutorial")) {
        ev.preventDefault();
        app?.openTutorial?.();
      } else if (lower.includes("mode=wizard")) {
        ev.preventDefault();
        (ctx.setMode || app?.setMode)?.("wizard");
      }
    });
    panel.append(prose);
    void app?.hydrateXanaduTransclusions?.(prose);

    if (String(props["starter-lsl"] || "").trim()) {
      const sandboxMount = doc.createElement("section");
      sandboxMount.className = "lsl-sandbox-mount";
      panel.append(sandboxMount);
      void import("../lsl-sandbox.js")
        .then(({ renderLslSandbox }) => {
          renderLslSandbox(sandboxMount, {
            doc,
            thing,
            onComplete: () => {
              announce?.(`Completed ${titleText}.`);
            },
          });
        })
        .catch(() => {
          // Leave static Markdown starter snippet visible if sandbox fails to load.
        });
    }
  }

  // Collapsible Backlinks drawer
  const backSec = doc.createElement("details");
  backSec.className = "article-subsection article-drawer";
  const backSummary = doc.createElement("summary");
  backSummary.textContent = `Backlinks (${inbound.length})`;
  backSec.append(backSummary);
  if (inbound.length === 0) {
    const noneP = doc.createElement("p");
    noneP.className = "hint-text";
    noneP.textContent = "No incoming [[wikilinks]] yet.";
    backSec.append(noneP);
  } else {
    const ul = doc.createElement("ul");
    ul.className = "backlinks-list";
    for (const ref of inbound) {
      const li = doc.createElement("li");
      const linkBtn = doc.createElement("button");
      linkBtn.type = "button";
      linkBtn.className = "action-btn";
      linkBtn.textContent = ref.title || ref.name;
      linkBtn.addEventListener("click", () => {
        const target = allThings.find((t) => t.id === ref.id);
        if (target) {
          navigateToArticle(ctx, target);
        }
      });
      li.append(linkBtn);
      ul.append(li);
    }
    backSec.append(ul);
  }
  panel.append(backSec);

  // Collapsible Talk Page drawer (ADR 0036: talkable kinds & TalkNote records)
  const slugForTalk = String(props.slug || slugifyText(titleText || thing.id)).toLowerCase();
  const talkNotes = allThings.filter((cand) => {
    if (!cand || String(cand.kind || "").toLowerCase() !== "talknote") return false;
    const cp = cand.properties && typeof cand.properties === "object" ? cand.properties : {};
    const tSlug = String(cp["target-slug"] || cp.targetSlug || "").toLowerCase();
    return tSlug === slugForTalk || tSlug === String(thing.id || "").toLowerCase();
  });
  const kindTraits = Array.isArray(scene?.kinds?.[thing.kind]?.traits)
    ? scene.kinds[thing.kind].traits.map((tr) => String(tr).toLowerCase())
    : [];
  const isTalkable =
    talkNotes.length > 0 ||
    kindTraits.includes("talkable") ||
    String(thing.kind || "").toLowerCase() === "wikipage";
  if (isTalkable) {
    const talkSec = doc.createElement("details");
    talkSec.id = "article-talk-drawer";
    talkSec.className = "article-subsection article-drawer";
    const talkSummary = doc.createElement("summary");
    talkSummary.textContent = `Talk Page (${talkNotes.length})`;
    talkSec.append(talkSummary);
    if (talkNotes.length === 0) {
      const emptyTalk = doc.createElement("p");
      emptyTalk.className = "hint-text";
      emptyTalk.textContent = `No discussion notes yet for /p/${slugForTalk}/talk.`;
      talkSec.append(emptyTalk);
    } else {
      const ul = doc.createElement("ul");
      ul.className = "talk-notes-list";
      for (const note of talkNotes) {
        const np = note.properties && typeof note.properties === "object" ? note.properties : {};
        const li = doc.createElement("li");
        const authorEl = doc.createElement("strong");
        authorEl.textContent = String(np.author || "Contributor");
        const bodyEl = doc.createElement("p");
        bodyEl.textContent = String(np.body || note.description || "");
        li.append(authorEl, bodyEl);
        ul.append(li);
      }
      talkSec.append(ul);
    }
    panel.append(talkSec);
  }

  // Collapsible Revision History drawer
  const revSec = doc.createElement("details");
  revSec.id = "article-revisions-drawer";
  revSec.className = "article-subsection article-drawer";
  const revSummary = doc.createElement("summary");
  revSummary.textContent = `Revision History (${revisions.length})`;
  revSec.append(revSummary);
  if (revisions.length === 0) {
    const noneR = doc.createElement("p");
    noneR.className = "hint-text";
    noneR.textContent = "No saved revisions yet. Edit and save to record a snapshot.";
    revSec.append(noneR);
  } else {
    const ul = doc.createElement("ul");
    ul.className = "revision-list";
    const recentRevisions = [...revisions].reverse().slice(0, 10);
    recentRevisions.forEach((rev, idx) => {
      const li = doc.createElement("li");
      const label = doc.createElement("span");
      label.textContent = `Revision #${rev.version || revisions.length - idx}: ${String(rev.properties?.title || rev.name || thing.name)}`;
      const restoreBtn = doc.createElement("button");
      restoreBtn.type = "button";
      restoreBtn.className = "action-btn";
      restoreBtn.textContent = "Restore";
      restoreBtn.addEventListener("click", async () => {
        const res = await app.runAction(
          "update",
          thing.id,
          null,
          rev.properties || {},
          `RESTORE ${thing.name} rev ${rev.version || revisions.length - idx}`,
        );
        browseState.readerOk = Boolean(res?.ok);
        browseState.readerStatus =
          res?.messages?.[0] || (res?.ok ? "Revision restored." : "Restore refused.");
        browseState.inlineUnlockHint = res?.ok ? null : res?.unlockHint || null;
        renderBrowseView(ctx);
        announce?.(browseState.readerStatus);
      });
      li.append(label, restoreBtn);
      ul.append(li);
    });
    revSec.append(ul);
  }
  panel.append(revSec);

  // Comment Thread & Inline Reply Form (ADR 0017 schema-driven)
  const commentCk = findCommentCreateKind(scene, blueprint);
  const matchingComments = collectArticleComments(allThings, thing);
  if (commentCk || matchingComments.length > 0) {
    const commentsSec = doc.createElement("section");
    commentsSec.id = "article-comments";
    commentsSec.className = "article-subsection article-comments";
    commentsSec.setAttribute("aria-labelledby", "article-comments-heading");

    const commentsH4 = doc.createElement("h4");
    commentsH4.id = "article-comments-heading";
    commentsH4.textContent = `Comments (${matchingComments.length})`;
    commentsSec.append(commentsH4);

    if (matchingComments.length === 0) {
      const noComments = doc.createElement("p");
      noComments.className = "hint-text";
      noComments.textContent = "No comments yet. Be the first to reply.";
      commentsSec.append(noComments);
    } else {
      const commentList = doc.createElement("ul");
      commentList.className = "comments-list";
      for (const c of matchingComments) {
        const cp = c.properties || c.props || {};
        const li = doc.createElement("li");
        const authorStrong = doc.createElement("strong");
        authorStrong.textContent = String(cp.author || "Reader").trim();
        const sep = doc.createTextNode(": ");
        const bodySpan = doc.createElement("span");
        bodySpan.textContent = String(cp.body || c.description || "").trim();
        li.append(authorStrong, sep, bodySpan);
        commentList.append(li);
      }
      commentsSec.append(commentList);
    }

    if (commentCk) {
      const form = doc.createElement("form");
      form.id = "article-comment-form";
      form.className = "inline-edit-form";

      const authorLabel = doc.createElement("label");
      authorLabel.htmlFor = "comment-author-input";
      authorLabel.textContent = "Name";
      const authorInput = doc.createElement("input");
      authorInput.id = "comment-author-input";
      authorInput.type = "text";
      authorInput.placeholder = "Reader";
      authorInput.maxLength = 80;

      const bodyLabel = doc.createElement("label");
      bodyLabel.htmlFor = "comment-body-input";
      bodyLabel.textContent = "Add a comment";
      const bodyInput = doc.createElement("textarea");
      bodyInput.id = "comment-body-input";
      bodyInput.rows = 3;
      bodyInput.required = true;
      bodyInput.placeholder = "Write a concise reply...";

      const submitBtn = doc.createElement("button");
      submitBtn.type = "submit";
      submitBtn.id = "comment-submit-btn";
      submitBtn.className = "action-btn primary-btn";
      submitBtn.textContent = "Post Comment";

      form.addEventListener("submit", async (ev) => {
        ev.preventDefault();
        const text = bodyInput.value.trim();
        if (!text) return;
        const author = authorInput.value.trim() || "Reader";
        const propNames = new Set(
          (commentCk.properties || []).map((p) => String(p?.name || "").toLowerCase()),
        );
        const targetField = propNames.has("target-slug")
          ? "target-slug"
          : propNames.has("post-slug")
            ? "post-slug"
            : "target-slug";
        const articleSlug = String(props.slug || thing.slug || thing.id || "").trim();
        const payload = {
          ...(propNames.has("title") ? { title: `Comment by ${author}` } : {}),
          author,
          [targetField]: articleSlug,
          body: text,
          ...(propNames.has("published") ? { published: true } : {}),
        };
        const res = await app.runAction(
          "create",
          commentCk.kind,
          null,
          payload,
          `COMMENT on ${articleSlug}`,
        );
        browseState.readerOk = Boolean(res?.ok);
        browseState.readerStatus =
          res?.messages?.[0] || (res?.ok ? "Comment posted." : "Comment refused.");
        browseState.inlineUnlockHint = res?.ok ? null : res?.unlockHint || null;
        renderBrowseView(ctx);
        announce?.(browseState.readerStatus);
      });

      form.append(authorLabel, authorInput, bodyLabel, bodyInput, submitBtn);
      commentsSec.append(form);
    }
    panel.append(commentsSec);
  }

  return panel;
}
