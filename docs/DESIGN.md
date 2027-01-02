# Leisure Suit Laravel — Master Design Document

- **Status:** Active
- **Date:** 2027-01-02
- **Baseline:** `main` (`01ec47f`)
- **Related:** [GOALS.md](GOALS.md), [GAME_DESIGN.md](GAME_DESIGN.md), [PLAN.md](../PLAN.md), [README.md](../README.md), [ADR Index](adr/README.md)

This document defines the unified design of *Leisure Suit Laravel* (`#lang lsl`) from core principles and architecture through the authoring, theme, deployment, and debugging systems.

---

## 1. Purpose, Principles, and Non-Goals

### 1.1 Purpose
*Leisure Suit Laravel* started as a parody of the "Laravel Multiverse" and the Hacker News remark about "Laravel on Inform 7." It keeps the playful adventure tone—Lefty's CRUD Bar, ProTracker `.mod` scores, and retro games—while delivering real, fast, maintainable web applications and standalone games from a single declarative specification.

### 1.2 Core Design Principles
1. **One obvious way to solve most challenges.** A developer should not choose between five routers, three ORMs, and two bundlers to ship a blog, wiki, or store.
2. **Not only batteries included, but solar panels, a generator, and a repair shop.**
   - *Batteries:* schemas, routes, auth, search, templates, audio, and policies built in.
   - *Solar panels:* zero-JS ahead-of-time static output (`--target web`) that runs without a server.
   - *Generator:* local/VPS native Racket CS + SQLite/Postgres/BYOK Supabase and Cloudflare Edge runtimes when dynamic state is required.
   - *Repair shop:* built-in CRT terminal, MCP tools, halted-session ticket queue, and live debugging with patch export.
3. **As lean as possible, but no leaner.** Keep `core/` small, pure, and portable; strip workbench chrome from published sites and games; push optional complexity into external packs and adapters.

### 1.3 Codebase & Tutorial Guideline (`10× / 200×`)
Tutorials and baseline examples follow Laravel's official documentation and starter-kit flow (`laravel new`, routing, CRUD, auth, policies, Chirper, wiki, blog), targeting:
- **~10× fewer lines of application code** than an equivalent Laravel project (no separate controllers, migrations, Blade/React/Vue views, FormRequests, and Policy classes for standard apps).
- **~200× less total dependency and framework footprint** compared with a full PHP/Composer + Node/Vite + Livewire/Inertia/Tailwind scaffold, relying on a `.lsl` spec and the standalone `lsl` CLI binary (or static HTML output).

### 1.4 Explicit Non-Goals
Carried forward from [GOALS.md](GOALS.md):
- Never execute untrusted user JavaScript, arbitrary SQL, or server-side shell/FFI code.
- Never allow direct, unreviewed writes to canonical system worlds.
- Never force builder, studio, or portal chrome onto end users of standalone deployed websites or games.

---

## 2. Intellectual Lineage & Unified Conceptual Model

Each inspiration maps cleanly to one layer of `#lang lsl`:

| Inspiration | What LSL Borrows | LSL Representation |
| :--- | :--- | :--- |
| **Inform 7** | Readable natural-language specs, typed kinds, rooms, relations, rulebooks. | `#lang lsl` (`lang/reader.rkt`, `core/lsl-compiler.rkt`, `core/rulebooks.rkt`). |
| **WikiWikiWeb (C2)** | Zero-ceremony `[[wikilinks]]`, redlinks, backlinks, revisions, open/closed editing, plus **talk pages** and selective page/section locks. | `Include "wiki".`, `talkable`/`versioned` traits, `Allow ...` policies (`core/stdlib.rkt`). |
| **HyperCard** | Unified cards/stacks where authoring and using coexist, then export cleanly without edit chrome. | `Web` / `Game` / `Build` modes + standalone `--target web` and `--target game` stripping. |
| **ColdFusion & Fusebox** | Small set of practical high-level utilities instead of PHP spaghetti; clean section/layout wiring. | Fusebox sections/layouts mapped to rooms and TAL/METAL shells ([ADR 0025](adr/0025-deployment-surfaces-fusebox-layouts-and-tal-metal-templates.md), [ADR 0026](adr/0026-racket-tal-metal-and-unified-core-rendering.md)). |
| **Arc / Anarki** (`arclanguage/anarki`, `news.arc`) | Minimal primitives and macros (`defop`) that grow and replace cleanly without rewriting the whole app. | Kind refinement (`A WikiPage is a kind of Page.`), composable traits, and overridable `Include` packs. |
| **CSS Zen Garden** (`csszengarden.com`) | Immutable, semantic, ARIA-clean HTML5 skeleton completely decoupled from swappable CSS themes. | `packs/zengarden/` TAL skeleton + on-demand theme import and online theme browser + mandatory footer attribution ([ADR 0035](adr/0035-minimal-blog-composable-kinds-and-zengarden-themes.md)). |
| **Seaside (Smalltalk)** | Halted walkbacks (`WAWalkbackErrorHandler` / `WASessionContinuation`), resumable continuations, live repair, session resume. | Pure `ExecutionTicket` snapshots in `core/tickets.rkt` + delimited continuations (`racket/control`) in `adapters/server/seaside.rkt`. |
| **Laravel** | Pragmatic CLI ergonomics, clear conventions, auth/policy clarity, and structured onboarding tutorials. | `lsl` / `artisan` CLI, `docs/tutorial/` handbook, declarative schemas, passkeys, and `Allow` policies. |

---

## 3. Architecture Overview & Baseline Delta

### 3.1 Layered Architecture

```mermaid
flowchart TD
  subgraph Author["Authoring & Accessibility Layer"]
    Human["Human .lsl Spec"]
    Voice["Voice / Text Input (whisper.cpp)"]
    LLM["Small LLM Translator (Ollama / WASM)"]
    Aria["SXML ARIA Auditor (spoken + text report)"]
    Voice --> LLM
    LLM --> Human
    Human --> Aria
  end

  subgraph Core["Portable Pure Core (core/ + lang/)"]
    Compiler["#lang lsl Compiler & Formatter"]
    IR["Pure World IR (Kinds, Rooms, Relations, Rules)"]
    TAL["TAL/METAL Compiler & Renderer"]
    WAF["Positive-Security WAF & Search"]
    Tickets["Serializable ExecutionTicket IR"]
    Compiler --> IR
    IR --> TAL
    IR --> WAF
    IR --> Tickets
  end

  subgraph Packs["Template & Theme Packs (packs/)"]
    Shop["packs/shop/ (existing)"]
    Zen["packs/zengarden/ (Phase 1)"]
    More["packs/blog/, packs/docs/ (planned)"]
  end

  subgraph Targets["Delivery & State Adapters (adapters/)"]
    Static["AOT Static Output (--target web / --target game)"]
    Native["Native Racket CS + SQLite / Postgres / BYOK Supabase + Seaside Continuations"]
    Edge["Cloudflare Edge + D1 + R2 + Passkeys + Sandboxes"]
    Browser["Browser ES6 Studio / Game / CRT Terminal / Theme Browser / mesm-tts"]
    MCP["MCP & Remote REPL Repair Queue"]
  end

  Human --> Compiler
  TAL --> Packs
  IR --> Static
  IR --> Native
  IR --> Edge
  IR --> Browser
  Tickets --> Native
  Tickets --> Edge
  Tickets --> MCP
```

Portability invariant ([AGENTS.md](../AGENTS.md)): `core/` stays free of `ffi/unsafe`, threads, `racket/web-server`, `db`, and native continuations so native Racket CS and RacketScript ES6 JS execute identical semantics. Native delimited continuations live exclusively in `adapters/server/`.

### 3.2 Vision vs. Current Baseline (`main` `01ec47f`)

| Capability | Status on `main` | Existing Anchor | Gap to Close |
| :--- | :--- | :--- | :--- |
| 3–4 line blog with static deploy | Partial (~20 lines today) | [docs/tutorial/00-quickstart-wiki.md](tutorial/00-quickstart-wiki.md), `core/stdlib.rkt` | Default root room, `browse` mode, `all` scope, auto-slug, and `published true` inside `Include "blog".` (Phase 1 / ADR 0035). |
| CSS Zen Garden layout + theme import + online browser + footer attribution | Planned (Phase 1) | `core/design.rkt` (12 presets, no Zen Garden skeleton) | Add `packs/zengarden/` HTML5 TAL skeleton, 1–2 small Apache-2.0 example CSS files (no bundled third-party themes), `lsl theme import-zengarden`, online Studio theme browser, and mandatory footer credit (ADR 0035). |
| Multimodal voice/text -> small LLM -> `#lang lsl` | Partial | [ADR 0027](adr/0027-browser-wasm-intent-translation.md), [ADR 0028](adr/0028-on-device-mesm-tts-consolidation.md) | Extend intent translation to emit validated `#lang lsl` authoring patches (Phase 2 / ADR 0036). |
| ARIA authoring & auditing for vision-impaired users | Partial | Dual live regions, keyboard shortcuts, `mesm-tts` | Add automated SXML ARIA audit command returning structured spoken/text findings (Phase 2 / ADR 0036). |
| Anarki-style composable/replaceable concepts | Partial | `kind of content`, `Include "..."` fragments | Enable arbitrary kind refinement (`A WikiPage is a kind of Page.`), trait stacking, and pack overrides (Phase 1 / ADR 0035). |
| Open/closed wiki with revisions, moderation, partial locks | Partial | `Allow ...` policies, `site_revisions`, `moderation.js` | Add first-class **Talk Pages** (`talkable` trait -> `/p/<slug>/talk`) and route/section-level lock syntax (Phase 2 / ADR 0036). |
| Game mode for tutorials, education, and games | Implemented | `examples/leftys-crud-bar.lsl`, unified `examples/webapp-tutorial.lsl`, `--target game` | Surface Guest Taps community fork discovery cleanly inside World Browser. |
| Simple static or dynamic deploy | Implemented | `.github/workflows/lsl-pages.yml`, [ADR 0034](adr/0034-thin-edge-source-packs-and-aot-static-cli.md) | Optional progressive-enhancement API endpoint wiring for static write paths (Phase 3 / ADR 0037). |
| Shopping cart | Implemented | `packs/shop/`, `examples/nsfw-catalog.lsl`, `nsfw-lsl` (`72–73k req/s` in `e12e/open-letter-web-devs`) | Optional static-plus-API checkout bridge for GitHub Pages stores (Phase 3 / ADR 0037). |
| Passkey auth + email recovery | Implemented | `adapters/edge/cloudflare/src/edge/auth.js` | Align native Racket server passkey flow with Edge semantics. |
| SQLite, Postgres, or BYOK Supabase | Partial | SQLite FTS5 in `adapters/server/db.rkt`, D1 on Edge | Add native Postgres runtime adapter and BYOK Supabase migration/RLS compiler target (Phase 3 / ADR 0037). |
| Seaside resumable continuations + remote REPL + ticket queue + Git patch export | Planned (Phase 4) | Pure IR, MCP (`mcp.js`), ADR 0030 PR export | Add `core/tickets.rkt`, `adapters/server/seaside.rkt`, ticket queue UI/MCP tools, auth+authz-gated two-tier `eval_in_ticket`, and Git patch export (ADR 0038). |

---

## 4. Minimal Web Projects: The 4-Line Blog & CSS Zen Garden Pipeline

### 4.1 Target 4-Line Static Blog
```lsl
#lang lsl
Include "blog".
Design is "zengarden" using "theme/style.css".
Welcome is a Post with title "Hello World" and body "Four lines to a deployed static blog.".
```

Defaults supplied by `core/stdlib.rkt` and `core/lsl-compiler.rkt` ([ADR 0035](adr/0035-minimal-blog-composable-kinds-and-zengarden-themes.md)):
- `Include "blog".` supplies `Default mode is "browse".`, `Default scope is "all".`, a default root room `Blog Home is a room at "/".`, and `The player starts in Blog Home.` when no room is explicitly declared.
- Omitting `slug` derives a unique kebab-case slug from `title` at compile time.
- Omitting `published` defaults to `true` for starter content (explicit `published false` or a `/drafts` room keeps items private).
- Build and deploy statically with `lsl build --target web blog.lsl` (and reusable `.github/workflows/lsl-pages.yml`).

### 4.2 CSS Zen Garden Skeleton, On-Demand Import, and Online Theme Browser
CSS Zen Garden (`csszengarden.com`) separates content from presentation via a fixed, semantic, ARIA-annotated HTML5 skeleton (`<body id="css-zen-garden">`, `.page-wrapper`, `#zen-intro`, `#zen-supporting`, `.sidebar`, and `.extra1`–`.extra6` hooks with `role="presentation"`).

**Distribution & licensing policy:**
- LSL does **not** ship third-party CSS Zen Garden themes in the repository.
- Community stylesheets on `csszengarden.com` use **Creative Commons Attribution-NonCommercial-ShareAlike (`CC BY-NC-SA`)**, and designers retain copyright over original graphics/images.
- LSL ships only:
  1. The standard semantic Zen Garden HTML5 TAL/METAL skeleton (`packs/zengarden/`) so existing Zen Garden CSS and images render with minimal or zero adjustment.
  2. One or two small **original Apache-2.0 example stylesheets** under `packs/zengarden/examples/` to verify and demonstrate the skeleton offline.
  3. An **on-demand importer** (`lsl theme import-zengarden`) and an **online theme browser** in the Studio UI so users can browse, preview, and add existing themes into their own project or site storage.

**Minimal security & hygiene checks on imported themes:**
- Block unsafe schemes (`javascript:`, `data:text/html`), legacy IE `expression()`, and unsafe `@import` targets without altering valid CSS selectors, layout rules, or relative image `url(...)` paths.
- Record theme metadata (`design`, `author`, `sourceUrl`, `license`) in a compact `theme.json` manifest alongside the imported CSS and local images.
- Always render mandatory designer attribution, source design link, `csszengarden.com` credit, and license notice in the Zen Garden footer slot when a Zen Garden theme is active.

---

## 5. Multimodal & Accessible Authoring (Voice, Small LLM, ARIA)

Extending `whisper.cpp` STT, browser WASM / local Ollama intent translation ([ADR 0027](adr/0027-browser-wasm-intent-translation.md)), and bundled on-device `mesm-tts` (`Heart v3`, [ADR 0028](adr/0028-on-device-mesm-tts-consolidation.md)):

1. **Invariant preserved:** The LLM is strictly a translator, never a direct state mutator or SQL/JS emitter ([AGENTS.md](../AGENTS.md)).
2. **Voice/Text -> `#lang lsl` authoring loop:**
   - User speaks or types an intent (for example, *"Add a talk page to WikiPage and lock editing on Runbooks to editors"*).
   - Small LLM proposes a minimal `#lang lsl` diff.
   - Deterministic `core/lsl-compiler.rkt` + `core/format.rkt` compiles and type-checks the patch.
   - System returns a concise spoken (`mesm-tts`) and screen-reader-friendly summary of what changed before applying.
3. **Built-in SXML ARIA auditor (`lsl audit a11y` / CRT tab):**
   - Inspects compiled TAL/METAL SXML directly: landmark roles (`main`, `nav`, `complementary`, `contentinfo`), sequential heading hierarchy, form `<label>` associations, image `alt` text, accessible names, and `:target` lightbox focus semantics.
   - Outputs concise findings in text, JSON, and spoken summary so vision-impaired authors can both build and audit web applications.

---

## 6. Composable Vocabulary & Progressive Flexibility

Inspired by `arclanguage/anarki`, an application grows by adding or refining words rather than rewriting:

- **Kind refinement:** `A WikiPage is a kind of Page.` inherits routes, properties, traits, and default CRUD handlers while allowing child extensions and overrides. `A CartItem is a kind of Product.` extends catalog entries without duplicating schema.
- **Composable traits:** `publishable`, `versioned`, `archivable`, and planned `talkable` (auto-provisions `/p/<slug>/talk` discussion threads linked to each page).
- **Overridable packs:** Local `packs/<name>/` declarations shadow built-in `Include` fragments while staying statically compiled and validated.

### Flexibility Matrix

| Use Case | How a Developer Enables It | Primary Runtime |
| :--- | :--- | :--- |
| Static web pages & blogs | 4-line `.lsl` + `Include "blog".` + Zen Garden or preset theme | Static AOT (`--target web`, GitHub Pages / `lsl-pages.yml`) |
| Shareable CSS/HTML templates | TAL/METAL packs in `packs/`, `lsl theme import-zengarden`, online theme browser | Compiled AOT across all targets |
| Open or closed Wiki | `Include "wiki".`, `talkable`, `versioned`, `Allow anyone` or partial route locks (`Allow editors to update /ops/*`), moderation queue | Static read / Edge D1 / Native SQLite or Postgres |
| Interactive game / tutorial | `Default mode is "adventure".` or `--target game` (strips web/studio chrome) | Browser ES6 / standalone game bundle |
| Shopping cart | `Include "shop".` (`packs/shop/`), benchmarked on `nsfw-lsl` (`72–73k req/s`) | Native Racket CS or static + optional API bridge |
| Secure login | `Include "passkey-auth".` (WebAuthn passkeys + salted zero-plaintext email recovery) | Edge D1 / Native server |
| Stateful storage tiers | `--db sqlite` (default), `--db d1` (Edge), `--db postgres` (native VPS), or `--db supabase` (BYOK Postgres migrations + RLS policies) | Local, VPS, Cloudflare, or user-owned Supabase project |

---

## 7. Seaside-Style Resumable Debugging, Tickets, and Remote REPL

In Smalltalk's Seaside, an error pauses execution on a walkback instead of discarding the user's session. A developer inspects and repairs code/state, and the user resumes.

### 7.1 Clean Split Preserving `core/` Portability
1. **Portable core (`core/tickets.rkt` — pure IR, no continuations):**
   - Serializable `ExecutionTicket`: `ticket-id`, `site-id`, `session-id`, `route`, `action-tuple`, `world-state-snapshot`, `rule-trace`, `error-message`, `status` (`halted` | `inspecting` | `patched` | `resumed` | `closed`), and `created-at`.
   - Browser, Edge, and Native adapters can persist halted tickets even without live server continuations, enabling deterministic replay and offline debugging.
2. **Native Racket CS server (`adapters/server/seaside.rkt` — `racket/control`):**
   - When `--debug-tickets` is enabled, wraps each request in a delimited prompt.
   - On unhandled exception or explicit breakpoint: captures the delimited continuation in a bounded, TTL-expiring table (falling back to durable `ExecutionTicket` replay after TTL or restart) and returns a calm user page: *"This step paused for repair. Ticket `#LSL-042` — bookmark or return to resume."*

### 7.2 Mandatory Auth+Authz & Two-Tier `eval_in_ticket`
Every continuation, ticket, and remote REPL endpoint **strictly requires authentication and authorization**:
- Passkey session or revocable scoped MCP/admin token, authorized only for the owning tenant (`site-id`) or `super_admin`.
- Unauthenticated or cross-tenant requests are denied fail-closed (`401` / `403`).

Remote evaluation (`eval_in_ticket`) runs in two explicit tiers so multi-tenant hosted deployments stay both debuggable and safe:
1. **Tier 1 — Sandboxed `#lang lsl` / IR & TAL eval (enabled on all runtimes, including multi-tenant hosted Edge):** Evaluates declarative `#lang lsl` expressions, rule tests, and TAL context queries strictly inside the pure `core/` interpreter against the authorized tenant's `ExecutionTicket` snapshot. No arbitrary host JS/Racket/SQL/shell execution, compatible with Cloudflare Workers (`no-eval` V8 constraint), and isolated per tenant.
2. **Tier 2 — Host-language Racket REPL eval (single-tenant / self-hosted native server or isolated per-tenant container only):** Full Racket evaluation inside a live `racket/control` delimited continuation, gated behind owner/admin auth plus an explicit server flag. Not shared across untrusted multi-tenant host processes.

### 7.3 Ticket Queue, MCP Tools, and Git Patch Export
Authenticated owners/admins inspect halted tickets from the CRT Terminal `Tickets` tab, `lsl debug`, or MCP tools:
- `list_tickets` — filter halted/pending sessions by world, route, and age.
- `inspect_ticket` — read redacted state snapshot, rule trace, stack frames, and error.
- `eval_in_ticket` — Tier 1 declarative eval (all runtimes) or Tier 2 Racket eval (single-tenant native server).
- `hotfix_rule` — update a `#lang lsl` rule or TAL template, recompile, and test replay against the ticket snapshot before touching live traffic.
- `resume_ticket` — resume the suspended continuation (or replay from snapshot) so the end user reloads their ticket link and continues.
- `export_ticket_patch` — emit a Git patch (or PR via [ADR 0030](adr/0030-user-sandboxes-forks-and-secure-merges.md)) containing both the hotfix and a regression test generated from the captured ticket snapshot.

### 7.4 Operational Guardrails
- PII and secrets are redacted from ticket views and exported regression tests.
- Hard caps on retained continuation count, heap budget, and TTL prevent resource exhaustion via forced errors.

---

## 8. Phased Roadmap & ADRs

| Phase | ADR | Deliverables |
| :--- | :--- | :--- |
| **Doc Consolidation** | — | Establish `docs/DESIGN.md`, sync [GOALS.md](GOALS.md), [GAME_DESIGN.md](GAME_DESIGN.md), [PLAN.md](../PLAN.md), [README.md](../README.md), and [adr/README.md](adr/README.md). |
| **Phase 1 — Minimalism & Zen Garden** | [ADR 0035](adr/0035-minimal-blog-composable-kinds-and-zengarden-themes.md) | 4-line `Include "blog".` compiler defaults, auto-slug/published defaults, Anarki-style kind refinement (`A X is a kind of Y.`), `packs/zengarden/` HTML5 TAL skeleton + 1–2 small Apache-2.0 examples, `lsl theme import-zengarden`, online theme browser UI, and mandatory footer attribution. |
| **Phase 2 — Wiki Talk Pages, Locks & ARIA Audit** | ADR 0036 (planned) | `talkable` trait (`/p/<slug>/talk`), partial route/section locks, multimodal voice/text -> `#lang lsl` patch translator, and `lsl audit a11y` SXML ARIA auditor with spoken summary. |
| **Phase 3 — Postgres & BYOK Supabase Adapter** | ADR 0037 (planned) | Native Postgres adapter under `adapters/server/`, BYOK Supabase SQL migration + RLS policy compiler target, and optional static-site progressive-enhancement endpoint bridge. |
| **Phase 4 — Seaside Tickets & Remote REPL** | ADR 0038 (planned) | Pure `core/tickets.rkt` IR, `adapters/server/seaside.rkt` delimited continuation capture/resume, auth+authz-gated two-tier `eval_in_ticket`, CRT Terminal `Tickets` queue, MCP `*_ticket` tools, and Git patch + regression test export. |
