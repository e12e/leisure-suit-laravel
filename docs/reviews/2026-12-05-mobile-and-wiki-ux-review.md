# Critical UX Review: Mobile Interaction, Swipe Navigation, and Wiki Workflows

- **Date:** 2026-12-05
- **Baseline:** `main` (`c692372`)
- **Evaluation Lenses:** [The Magpie Architect Canon](https://github.com/e12e/leisure-suit-laravel), Modern Web Guidance (`tabs`, `scroll-snap-state-sync`, `stack-drill-down`), and direct inspection of the live-deployed browser modules, Edge SSR renderer, and stylesheets. *(Live Chrome DevTools telemetry timed out awaiting remote debugging approval; all pixel budgets and DOM failures below are derived directly from the HTML/CSS/JS source shipped on `main`.)*

---

## Executive Verdict

Three capabilities in `c692372` hold structural weight:

1. One compiled `#lang lsl` world powers Adventure, Browse Site, Wizard, native SQLite, and Cloudflare Workers without duplicating domain rules.
2. Touch targets (`min-block-size: 44px`), safe-area insets, `1rem` coarse-pointer inputs, PWA manifests/service workers, IndexedDB outbox queuing, and `409` 3-way merge reconciliation are in place.
3. The underlying wiki primitives exist (`Markdown` rendering, `[[wikilinks]]`, redlink detection, inbound backlinks, revision snapshots, and unique slug checks).

Despite those primitives, using the system on a phone—and trying to read, write, edit, or search a wiki in either **Browse Site** or **Adventure** mode—fails in everyday use. On `390x844` mobile viewports, stacked header chrome steals roughly half of the screen before content begins. **Browse Site** presents raw Markdown inside database debug cards rather than a readable encyclopedia, hides wiki pages inside separate adventure rooms, and provides no way to create pages without leaving the view. **Adventure mode** works decently as a toy CRUD showcase, yet feels pointless and obstructive as a wiki client: clicking `CREATE` silently ejects you into developer tools, `SEARCH` is missing from `LSL Blog & Wiki` altogether, and editing forces you through puzzle-lock choreography before revealing any form controls.

---

## 1. Mobile Interaction Audit (`390x844` Viewport Budget & Chrome Tax)

Our recent mobile pass collapsed the secondary `.accessible-audio-bar` controls and `.header-secondary-drawer` behind disclosure buttons on screens `<= 720px` (`adapters/browser/web/index.html`, `adapters/browser/web/styles/tokens.css`). That removed the worst overflow bugs, yet the top of the screen remains severely overtaxed.

### 1.1 Vertical Chrome Breakdown Before `#stage-frame` or `#browse-content` (`390px` width)

| Stacked Region | Elements Rendered at `390px` | Est. Block Height | Canon Rule Violated |
| --- | --- | --- | --- |
| `.accessible-audio-bar` | `#mobile-audio-toggle` button row inside bordered panel (`padding`, margins, gaps) | ~62 px | **Rule 2** (Reading canvas first), **Rule 7** (Data-ink) |
| `.top-header` Title Row | `#app-title` (`<h1>`) + `#app-subtitle` | ~56 px | **Rule 7** |
| `.header-controls` Row 1–2 | `World` label + `#world-select` + `#world-picker-note` (`Selects active .lsl app`) + `Graphics` label + `#graphics-select` | ~112 px | **Rule 5** (Help text for a select), **Rule 2** |
| `.header-controls` Row 3–4 | `.mode-switcher`: `Adventure`, `Browse Site`, `Wizard / Build Site` wrapping across two lines at 390 px | ~100 px | Modern Web Guidance `tabs` (must stay on one row) |
| `.header-controls` Row 5–6 | `Bar Map` (`#open-map-btn`), `#auth-slot` (`Passkey Notice` / sign-in button), `#pwa-status-slot` (`Online` badge + install button), `#mobile-header-toggle` (`Details`) | ~108 px | **Rule 1** (Few, load-bearing spaces), **Rule 3** |
| **Total Top Chrome** | **All header bands before `<main>` begins** | **~438–480 px (52–57% of `844px`)** | **Rule 2** (fails >= 80% content threshold) |
| `.bottom-footer` | `Reset World`, `Export JSON`, `Import JSON` + `.music-slot` (chords, tracker select, MOD archive, Play, volume range) | ~220 px (below fold) | **Rule 1**, **Rule 2** |

### 1.2 Specific Mobile Failures in the Codebase

1. **Multi-row wrapping on `.mode-switcher` (`adapters/browser/web/index.html:46-50`, `styles/tokens.css:203-207`):** Because `Browse Site` and `Wizard / Build Site` have multi-word labels and sit alongside two `<select>` controls and four utility buttons inside the same wrapping `.header-controls` flex box, the mode tabs break across lines on `390px` phones. Per Modern Web Guidance (`tabs`), primary view switchers should stay on a single row so active position and tap targets remain predictable.
2. **Permament `.hint-text` inside the chrome (`adapters/browser/web/index.html:35`):** `#world-picker-note` (`Selects active .lsl app`) repeats what a `World` `<select>` already communicates (**Rule 5**: signifiers over instructions; **Rule 7**: remove redundant labels).
3. **Hidden stage hotspot labels on phones (`adapters/browser/web/styles/modes.css:541-549`):** Under `@media (max-width: 640px)`, `.hotspot-btn:not(.exit-hotspot) .hotspot-tag { display: none; }` suppresses object names on the room canvas until focus/hover/active. Sighted touch users see unlabelled dashed amber boxes over a dark illustration and cannot tell which box is `Rulebook Reference` versus `Ada` without tapping blindly (**Rule 5** violation).
4. **Developer utility bloat in published SSR pages (`/u/:handle/:slug`, `adapters/edge/cloudflare/src/edge/render.js:45-61,178-184`):** Every published wiki page renders an uncollapsed 5-button + `<select>` audio bar (`Read Aloud`, `Stop`, `Summary`, `Rate`, `Voice`, optional `Install Site App`), followed by `nav.actions` mixing consumer links with developer endpoints (`Open Interactive Reader App`, `Play in Adventure`, `Open World in Adventure Sandbox`, `View JSON Snapshot`, `MCP Endpoint`). At `390px`, that consumes most of the initial viewport before the first article appears.

---

## 2. Evaluating Horizontal Scroll / Swipe Between Modes & Screens

> User intuition: *"Probably we should have the ability to scroll left and right to different screens, different modes."*

Adding lateral navigation aligns closely with the structural constraints we just measured—provided the interaction separates **peer mode switching** from **hierarchical wiki reading** so horizontal gestures do not fight each other.

### 2.1 Why Horizontal Navigation Solves Real Friction Here

1. **Reclaims ~210 px of top chrome:** Moving `Adventure` / `Wiki` / `Studio` out of `.header-controls` into a pinned single-row **bottom tab bar** (3–4 short labels: `Wiki`, `Adventure`, `Map`, `Build`) paired with horizontal swipe moves primary navigation into the natural bottom thumb zone.
2. **Clarifies the mental model:** Right now all three views feel like isolated sub-applications hidden behind wrapped header buttons. Placing them side-by-side in a horizontal pager makes their spatial relationship visible: the same live database is the room stage (left), the readable wiki (center), and the compiler/schema workbench (right).

### 2.2 Architectural Rules & Mobile Gesture Pitfalls (Per Modern Web Guidance)

Implementing horizontal scroll naively (`overflow-x: auto` on `#main-content`) would introduce serious mobile bugs. Per Modern Web Guidance (`scroll-snap-state-sync`, `stack-drill-down`, `tabs`), two distinct axes must remain clean:

1. **Peer Mode Paging (Top-Level Views: `Adventure` <-> `Wiki` <-> `Studio`):**
   - Use a CSS grid scroll-snap track:
     `display: grid; grid-auto-flow: column; grid-auto-columns: 100%; overflow-x: auto; scroll-snap-type: x mandatory; scroll-snap-stop: always; overscroll-behavior-x: none;`
   - Each pane scrolls vertically on its own (`overflow-y: auto`) so tall content in `Browse / Wiki` or `Wizard` never stretches `Adventure` or leaves phantom scrollbars.
   - Sync the active bottom tab via the `scrollsnapchange` event (`event.snapTargetInline`), paired with an `IntersectionObserver` fallback (`threshold: 1`) for Safari and Firefox where `scroll-snap-events` lacks full support.
   - Apply `inert` to all non-active mode panes on snap commit so keyboard focus and screen readers never wander off-screen into hidden modes.
   - Respect `@media (prefers-reduced-motion: no-preference) { scroll-behavior: smooth; }` rather than hardcoding smooth behavior in JS.
2. **Hierarchical Drill-Down Inside Wiki Reading (Index -> Article -> Linked Article):**
   - Do **not** nest a second horizontal card carousel inside the Wiki pane while the outer container also snaps horizontally; competing horizontal scrollers trap touch gestures.
   - Inside Wiki mode, drill-down (`Index` -> `/p/:slug`) follows the `stack-drill-down` model with real `<a href>` links, `history.pushState` / `popstate`, `document.title` updates, an explicit `Back` button (critical because iOS Safari and Android intercept edge-swipes for OS browser history even with `overscroll-behavior-x: none`), and `.focus({ preventScroll: true })`.
   - Protect horizontal `<pre><code>` blocks (`overscroll-behavior-x: contain`) and `<input type="range">` audio sliders (or move `.music-slot` into a sheet) so code blocks and volume sliders do not accidentally page the app.

---

## 3. Why "Browse Site" Feels Useless and Does Not Look Like a Wiki

In `adapters/browser/web/modes/browse.js`, **Browse Site** is not actually designed as a wiki or reader; it is a generic database inspector lightly relabelled with a `Read Article` button.

### 3.1 Code-Level UX Failures in `Browse Site`

1. **Unrendered Raw Markdown Dumped on Directory Cards (`modes/browse.js:93-98`):**
   `bodyP.textContent = String(props.body || props.summary);` injects raw Markdown syntax directly into every directory card. On `LSL Blog & Wiki`, users immediately read literal `## Portable Dispatches ... - Explore [[rulebook-lifecycle|Rulebook Lifecycle Reference]]` as broken plain text (**Rule 7**, broken presentation).
2. **Database CRUD Chrome Everywhere (`modes/browse.js:20-202`):**
   Every record card displays an indented dark card with a bright cyan left stripe, uppercase/badge `post` or `wikipage` pills, `Slug: rulebook-lifecycle`, raw ` /wiki · id:rulebook-reference` provenance strings, and three buttons per item (`Read Article`, `Inspect in Adventure`, `Edit in Wizard`). A visitor reading a wiki expects typography, clean prose links, and categories—not primary keys and cross-mode debug buttons (**Rule 2**, **Rule 7**).
3. **Room-Scoped Default Hides the Actual Wiki (`modes/browse.js:790`, `examples/blog-wiki.lsl:14-64`):**
   `blog-wiki` starts in `Editorial Desk` (`/site`). Because `browseState.scope` defaults to `"room"`, opening **Browse Site** shows 2 `Post`s and **zero `WikiPage`s** (because the `WikiPage` records sit inside `/wiki`, and drafts sit behind auth in `/drafts`). Meanwhile `#browse-sitemap-sidebar` is pushed to the bottom below everything on mobile (`<= 900px`), and `.sitemap-mini-graph` is hidden under `600px` (`styles/modes.css:553-555`). A new user trying `LSL Blog & Wiki` thinks there is no wiki until they tap `All site records (8)` or scroll down to a room switcher named `Table-of-Contents`.
4. **Impossible to Create a Page Directly in Wiki Mode (`modes/browse.js:354-360, 816-829`):**
   - There is **no `+ New Page` or `Create Page` button** anywhere in `renderBrowseView`.
   - On an empty route (line 820), the UI literally tells the user: `"No content articles on this route yet. Switch to Wizard / Build Site to create one."`
   - Clicking an unresolved `[[wikilink]]` (redlink, lines 354–360) kicks the user out of Browse into the developer `Wizard` tab. Once ejected into Wizard on mobile, they land on Starter Site Templates, Edge Passkey Auth, Publish settings, and a 14-row `#lang lsl` source editor (`modes/wizard.js:68-420`), scrolling roughly 1,000+ pixels before reaching the prefilled form.
5. **Article Reader Keeps Directory Chrome and Breaks Back Navigation (`modes/browse.js:204-442, 479-657`):**
   - Clicking `Read Article` still renders the full `browse-header` (`AUTH: guest`, `Use The Author Badge` prompt) and `browse-controls` (search inputs, kind `<select>`, `Current route` / `All site records` toggle) above the article.
   - Selecting an article or clicking a `[[wikilink]]` only mutates `browseState.selectedThingId` in memory without `history.pushState`. On mobile, pressing the phone's Back button/gesture exits the entire site or leaves the page instead of returning to the previous wiki article.
   - The reader lacks an auto-generated section outline/TOC (`##` headings) and requires scrolling past all prose just to see whether backlinks or revisions exist.
6. **Published Static/SSR Wiki Sites (`/u/:handle/:slug`, `adapters/edge/cloudflare/src/edge/render.js:75-278`):**
   - Rendered as flat boxes showing `Kind: wikipage | Room: wiki-archive` plus raw property bullet lists (`slug: ...`, `published: true`) alongside rendered HTML.
   - Zero client-side or server search input on `/u/:handle/:slug`, zero category/topic navigation, zero inline edit or create workflow (even for the signed-in site owner), forcing the user back into `/?site=@handle/slug&mode=browse` (which reloads the heavy IDE/adventure bundle).

---

## 4. Why "Adventure Mode" Feels Useless for a Wiki (Adding, Editing, Searching)

Asking a user to manage a wiki through a Sierra/SCUMM adventure parser highlights a fundamental mismatch between **spatial puzzle mechanics** and **knowledge work**:

| Wiki Task | What a User Expects | What Happens in Adventure Mode (`c692372`) | Result |
| --- | --- | --- | --- |
| **Add text (`CREATE`)** | Tap `+ New Page`, write title + Markdown, save. | Clicking `CREATE` (`app.js:372-373`) **ejects the user out of Adventure into `Wizard / Build Site`**, landing above templates, Passkeys, and the `#lang lsl` compiler studio. Typing `create wikipage "Foo"` in the parser requires exact quoted syntax and fails with `401` unless you already unlocked `The Author Badge`. | **Broken.** Silent context switch + hidden form + puzzle gate. |
| **Edit text (`EDIT`)** | Tap `Edit`, change text, save. | Tapping `EDIT` + `Racket Dispatch` opens `#reader-dialog` in edit mode (`reader-modal.js:82-148`). It lets an unauthenticated user edit the whole form and hit `Save Revision`, then **rejects the save with `HTTP 401: Author badge required to edit posts.`** without any `Unlock Badge` button inside the dialog. Missing redlinks in `#reader-dialog` (`line 160`) say `"Switch to Wizard to create it."` Tapping `EDIT` + non-content item (`app.js:969-971`) ejects to Wizard. | **Frustrating.** Lost edits on `401`, dead-end redlinks, scattered modal/tab jumps. |
| **Search (`SEARCH`)** | Type query, tap matching page to open it. | **`SEARCH` is missing from the SCUMM verb grid on `blog-wiki`** (`verbs.js:41-43` only adds `SEARCH` if rules define a `search` verb or the world is `where-is-larry` / `tiny-linkedin`). Using the text parser (`search rulebook`) logs plain text lines into `#transcript`, which sits **below** `.controls-panel` on mobile (`styles/modes.css:526-532`) and has **no clickable links** to open the found page. Clicking `SEARCH` on worlds that *do* have it (`app.js:374-375`) ejects the user into Browse mode. | **Invisible / Unusable.** Missing verb button; non-interactive transcript results. |
| **Scale > 6 pages** | Scannable list or tree of topics. | Rooms have fixed spatial coordinates; `groupRoomHotspots` (`verbs.js:54-80`) shows up to 6 items as floating boxes and sweeps the rest into `Archive Shelf (+N)`—an unsearchable popup list (`reader-modal.js:231-258`). | **Collapse.** Room plates cannot represent a real wiki directory. |

More broadly, **Canon Rule 11** (*Courtyard before sanctuary*) and **Rule 1** (*Few, load-bearing spaces*) expose why the Adventure layer of `LSL Blog & Wiki` currently feels hollow:
- Playing the adventure has **no real gameplay objective** (you tap one badge, walk across 3 static SVG rooms, and every article opens the exact same modal dialog you could read faster without walking).
- Meanwhile, the adventure rules (`Before updating a WikiPage when not authenticated -> 401`) actively **sabotage normal wiki authoring** without giving clear in-context resolution.

---

## 5. Concrete Redesign Blueprint (What to Cut, Merge, and Build)

### 5.1 Mobile Shell & Lateral Mode Navigation (Applying Rules 1, 2, 3, and 9)

1. **Collapse Top Chrome to `<= 52 px` Single Row:**
   - Keep only the current world/site title, a quick **Search** icon button (`⌘K` / instant search sheet), and an `⋯` overflow menu button.
   - Move `World` selector, `Graphics` selector (`SCI` vs `Noir`), `Auth` / `Passkey` / `Offline Sync` status, `Audio & Voice`, `Tracker / MOD Player`, `Map`, and `Export/Import JSON` out of permanent header/footer bands into clean sheets inside the `⋯` / utility drawer.
   - Outcome on `390x844`: primary content/stage starts at **`~52 px`**, giving **~87% of viewport height** to user content (**Rule 2**).
2. **Fixed Bottom Tab Bar + Horizontal Swipe (`<= 56 px`):**
   - Single-row bottom tabs (`Wiki`, `Adventure`, `Build`) with icon + visible text label (**Rule 5**), `48 px` minimum height (**Rule 9**), and underline/fill + `aria-selected="true"`.
   - Wire CSS `scroll-snap-type: x mandatory` + `scrollsnapchange` (with `IntersectionObserver` fallback) + `inert` on off-screen panes so swiping left/right smoothly moves between `Wiki`, `Adventure`, and `Build`.
   - Exclude `<pre><code>` blocks and sliders via `overscroll-behavior-x: contain`, and keep canvas hotspots always readable on phones via a compact pill strip or non-obscuring edge labels rather than `display: none`.

### 5.2 Turning "Browse Site" Into a Real Wiki (Applying Rules 2, 4, 7, 12)

1. **Make `Wiki` the Default Landing Mode for Content Worlds (`blog-wiki`, `tiny-linkedin`):** Keep `leftys-bar`, `oregon-trail`, and `where-is-larry` opening in `Adventure` mode; open knowledge/directory sites directly in a clean reader canvas with one-tap swipe/tab access to Adventure.
2. **Real Wiki Home / Category Index Instead of Raw Card Dumps:**
   - Default to **All Content (`Editorial` / `Wiki Archive` / `Drafts` filter pills)** with a clean page list: Article Title + 1–2 line plain-prose excerpt (stripped of raw `#`, `[[`, backtick syntax, or rendered cleanly) + last updated / link count.
   - Strip internal debug identifiers (`id:rulebook-reference`, `Inspect in Adventure`, `Edit in Wizard`) from reading lists; tuck secondary cross-mode jumps into a compact `⋯` menu on the page header.
3. **Wiki-Native Search, Create, Edit, and Redlinks (Never Eject to Wizard):**
   - **Unified Instant Search:** One prominent search box at the top of Wiki (plus header Search sheet) that filters live as you type, jumps straight into `history.pushState` article routes, and offers **`+ Create wiki page "<query>"`** when nothing matches.
   - **Always-Present `+ New Page` Sheet:** Opens a focused Markdown composer right inside Wiki mode (choose kind `WikiPage` or `Post`, auto-generated slug preview, target room/category, `body` Markdown textarea with live wikilink autocomplete, and an inline **Unlock Author Badge** button when auth is needed so work is never lost on `401`).
   - **True Wiki Article View:** Centered `65ch` measure, clean rendered Markdown with clickable `[[wikilinks]]`, inline redlink creation sheet (staying inside Wiki), collapsible `On This Page` heading outline, clean collapsible `Backlinks (N)` and `Revisions (N)` drawers, and native `history.pushState` / `popstate` support so mobile Back returns to the previous article.
   - **Upgrade SSR Published Sites (`/u/:handle/:slug`):** Add client-side instant filter search, category tabs, clean prose-only cards, and subtle owner actions rather than 5 developer links above the fold.

### 5.3 Making "Adventure Mode" Meaningful for a Wiki

1. **Eliminate Surprise Mode Ejections (`app.js:372-375, 969-971`):**
   - `CREATE` opens an in-world Compose sheet (with one-tap Author Badge unlock if unauthenticated).
   - `SEARCH` is enabled whenever `hasContent` is true (`verbs.js`) and opens a clickable **Card Catalog** modal (`Read`, `Edit`, `Go to room`).
   - `EDIT` on a locked page shows an inline **`Unlock with Author Badge (1 tap)`** recovery action right inside `#reader-dialog` instead of discarding user edits with a `401`.
2. **Replace Mobile Verb Grid Fatigue with Contextual Sheet Actions:** Keep the classic 10-button SCUMM verb grid for desktop retro nostalgia or an expandable drawer on phones, while tapping a hotspot or room chip on mobile opens an immediate action sheet (`Read`, `Edit`, `Talk`, `Take`, `Go`) weighted to that object.
3. **Give Wiki Adventures an Actual Playable Editorial Loop:** Instead of empty locks, let NPCs like `Ada` act as an interactive editorial guide (`Quest`: unlock press badge -> fix the broken `[[redlink]]` in Drafts -> review backlinks -> publish live), turning the adventure rooms into a live spatial editor/tour for new contributors while keeping the `Wiki` tab effortless for everyday reading and writing.

---

## 6. Prioritized Implementation Roadmap

| Priority | Scope | Files Primarily Affected | Acceptance Criteria |
| --- | --- | --- | --- |
| **P0** | Fix Wiki usability blockers immediately | `modes/browse.js`, `verbs.js`, `reader-modal.js`, `app.js` | Strip raw Markdown from directory cards; default `blog-wiki` Browse to all content pages; add `+ New Page` and inline redlink creation in Browse without ejecting to Wizard; add `SEARCH` verb for content worlds; add one-tap `Unlock` recovery inside `401` edit dialogs; add `history.pushState` for article navigation. |
| **P1** | Compact Mobile Shell & Horizontal Swipe Pager | `index.html`, `app.js`, `modes.js`, `styles/tokens.css`, `styles/modes.css` | Collapse top chrome to `<= 52px` single row (`Title` + `Search` + `⋯`); add `56px` bottom tab bar (`Wiki` / `Adventure` / `Build`) synced with CSS `scroll-snap-type: x mandatory` (`scrollsnapchange` + `IntersectionObserver` fallback + `inert`); show readable mobile stage hotspot labels. |
| **P2** | Wiki-first SSR & Editorial Adventure Loop | `adapters/edge/cloudflare/src/edge/render.js`, `examples/blog-wiki.lsl` | Add instant search/filter + cleaner header hierarchy on `/u/:handle/:slug`; default content worlds to Wiki view when opened from reader links; wire an optional guided editorial loop in Adventure mode. |

### Architectural Constraint (ADR 0017 Alignment)

Every P0–P2 change above must be implemented as generic capabilities in `#lang lsl` and portable `core/` IR (`core/lsl-compiler.rkt`, `core/rulebooks.rkt`, `core/format.rkt`, `core/search.rkt`), not as special-cased JavaScript branching per `worldId` (`leftys-bar`, `blog-wiki`, `tiny-linkedin`, `oregon-trail`, `where-is-larry`). See [ADR 0017](../adr/0017-lsl-as-the-true-framework-zero-js-world-special-cases.md) and the unified sequence in [LSL-First Framework Roadmap](../plans/lsl-framework-first-roadmap.md).
