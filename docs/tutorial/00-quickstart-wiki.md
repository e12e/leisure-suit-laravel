# 00. Quickstart: Minimal Blog and Wiki in 10 Minutes

If you want to build an ordinary multi-page wiki or blog with `#lang lsl` rather than an adventure game, you can skip sprites, room hotspots, coordinate exits, and physical keycard items completely. Setting `Default mode is "browse".` and `Default scope is "all".` opens your application directly into a cross-section Browse Reader with Markdown rendering, `[[wikilinks]]`, backlinks, redlinks, revision history, full-text search, and REST/Edge publishing.

Every `lsl` code block below is a complete standalone module verified by `scripts/check-tutorial-snippets.rkt`.

---

## 0. Shortest Possible Static Blog (4 Lines + CSS Zen Garden)

With `Include "blog".` defaults (`ADR 0035`), a deployable zero-JS static blog compiles in four lines—automatically synthesizing `Blog Home` at `"/"`, `browse` mode, `all` scope, kebab-case `slug`, and `published true`:

```lsl
#lang lsl
Include "blog".
Design is "zengarden" using "paper-ink.css".
Welcome is a Post with title "Hello World" and body "Four lines to a deployed static blog.".
```

Build it into standalone HTML5 + CSS with mandatory footer attribution:

```text
lsl build blog.lsl --target web --out _site
```

To import your own CSS Zen Garden theme without bundling third-party assets, run `lsl theme import-zengarden style.css --out theme --design "Name" --author "Author" --url "https://..." --license "CC-BY-NC-SA-3.0"` or open **Zen Garden Themes** in **Build** view.

---

## 1. Shortest Possible Wiki (`Design is "wikipedia".` + `Include "wiki".`)

`core/lsl-compiler.rkt` provides built-in library packs (`"wiki"`, `"directory"`, `"adventure"`, `"auth"`, `"crud"`, `"publishing"`) and `core/design.rkt` provides design presets (`"wikipedia"`, `"dokuwiki"`, `"c2wiki"`, `"vintage-web-1996"`, `"vintage-crt"`, `"swiss-business"`, `"classic-editorial"`, `"warm-craft"`, `"minimal-studio"`). Writing `Include "wiki".` declares the `WikiPage` content model (`title`, `unique slug`, `markdown body`, `boolean published`) along with create, update (with `record revision`), and delete handlers automatically.

Save this 20-line module as `my-wiki.lsl`:

```lsl
#lang lsl
Title is "Field Notes Wiki".
Subtitle is "Plain Multi-Page Wiki in #lang lsl".
Default mode is "browse".
Default scope is "all".
Design is "wikipedia".
Include "wiki".
Allow anyone to create and update WikiPage.
Home Section is a room at "/wiki".
The description of Home Section is "Public reference articles.".
Notes Section is a room at "/notes".
Notes Section is east of Home Section.
The description of Notes Section is "Working engineering notes.".
Welcome Page is a WikiPage in Home Section with title "Welcome" and slug "welcome" and body "## Field Notes\n\nRead [[architecture-notes|Architecture Notes]] or draft [[roadmap-2026]]." and published true.
Architecture Notes is a WikiPage in Notes Section with title "Architecture Notes" and slug "architecture-notes" and body "## Architecture\n\nBack to [[welcome|Welcome]]." and published true.
The player starts in Home Section.
The player starts not authenticated.
```

### Switching Design Presets & Opt-In Anonymous Editing

- **Wiki designs (`Design is "..."` or `Include "design/..."`):**
  - `"wikipedia"` (`Include "design/wikipedia".`): Neutral paper, collapsible left index sidebar, sticky right TOC, `Read` / `Edit` / `History` tabs, structured infobox from entity properties, clickable `[[wikilinks]]`, and redlinks.
  - `"dokuwiki"` (`Include "design/dokuwiki".`): Breadcrumb trace, hierarchical namespace/room sidebar, right TOC, bordered headings, and revision diff links.
  - `"c2wiki"` (`Include "design/c2wiki".`): Minimalist Portland Pattern Repository layout with title-as-backlinks link, horizontal rules, and `EditText` / `RecentChanges` footer links.
- **Vintage designs:**
  - `"vintage-web-1996"` (`Include "design/vintage-web-1996".`): Classic grey/cream Netscape browser chrome, table-structured navigation, and underlined blue/purple links.
  - `"vintage-crt"` (`Include "design/vintage-crt".`): Green-phosphor split-pane document retrieval screen (`Top` / `+Page` / `-Page` / `+Half` / `-Half` / `Search`) modeled on Page 10 of the Thinking Machines Connection Machine brochure.
- **Opt-in anonymous wiki edits:** Adding `Allow anyone to create and update WikiPage.` permits unauthenticated guests to create and update `WikiPage` records (while keeping `delete` or private models protected unless explicitly opened). On Cloudflare Edge, anonymous writes are rate-limited and recorded in immutable `site_revisions` so owners can roll back any edit. Remove that `Allow anyone` line (or add `Before creating a WikiPage when the player is not authenticated: refuse 401 ...`) when you want passkey/token-gated authoring only.

What is intentionally omitted above (and optional for Browse/HTTP/Edge apps):
- No `backdrop`, `visual prompt`, `hotspot`, or `exit ... at x, y size w by h` coordinates.
- No `Badge` / `Pass` item when using `Allow anyone` or `The player starts authenticated.`.

---

## 2. Explicit Schema Alternative (Blog + Auth Gate)

When you want custom models (or a private section protected by HTTP `401`), replace `Include "wiki".` with explicit `kind of content`, `Before`/`Check` guards, and an unlock item:

```lsl
#lang lsl

Title is "Personal Blog & Wiki".
Subtitle is "Public Blog + Protected Drafts".
Intro is "Read posts in /site, reference notes in /wiki, or unlock authoring to edit /drafts.".
Default mode is "browse".
Default scope is "all".
Theme is "editorial".
Map title is "Site Index".
Status shows Post and WikiPage.

A Post is a kind of content.
A Post has a required text called title and a unique slug called slug and a markdown called body and a boolean called published.

A WikiPage is a kind of content.
A WikiPage has a required text called title and a unique slug called slug and a markdown called body and a boolean called published.

Blog Home is a room at "/site".
The description of Blog Home is "Published blog dispatches.".

Wiki Archive is a room at "/wiki".
Wiki Archive is east of Blog Home.
The description of Wiki Archive is "Evergreen documentation linked by [[wikilinks]].".

Drafts is a room at "/drafts".
Drafts is north of Blog Home.
The description of Drafts is "Unpublished manuscripts restricted to authors.".

Author Key is a thing in Blog Home.
The description of Author Key is "Unlocks creating, editing, and /drafts access.".

Launch Post is a Post in Blog Home with title "Hello #lang lsl" and slug "hello-lsl" and body "## First Post\n\nSee [[getting-started|Getting Started]]." and published true.
Guide Page is a WikiPage in Wiki Archive with title "Getting Started" and slug "getting-started" and body "## Getting Started\n\nBack to [[hello-lsl|Hello #lang lsl]]." and published true.
Pending Draft is a Post in Drafts with title "2026 Roadmap" and slug "roadmap-2026" and body "## Draft\n\nPending review." and published false.

The player starts in Blog Home.
The player starts not authenticated.

Before creating a Post when the player is not authenticated: refuse 401 with "Author Key required to publish posts.".
Before updating a Post when the player is not authenticated: refuse 401 with "Author Key required to edit posts.".
Check entering Drafts when the player is not authenticated: refuse 401 with "Drafts requires Author Key.".
Instead of using Author Key: set authenticated to true and say "Authoring unlocked.".
Carry out creating a Post: create a Post and say "Published post.".
Carry out creating a WikiPage: create a WikiPage and say "Created wiki page.".
Carry out updating a Post: record revision and say "Saved post revision.".
Carry out updating a WikiPage: record revision and say "Saved wiki revision.".
```

---

## 3. One-Page Corporate Handbook & TAL/METAL Templates

For documentation portals and corporate sites that never need an interactive game canvas, `#lang lsl` provides compact section, layout, and TAL/METAL template declarations:

| `#lang lsl` Declaration | Laravel / Fusebox Equivalent | Role |
|---|---|---|
| `Deploy as web only with design "corporate-wiki".` | Web-only route group + theme | Omits the adventure stage/canvas and compiles directly for Edge SSR and static web bundles. |
| `Architecture is a section at "/architecture" using sidebar-toc layout.` | Fusebox circuit / Laravel route group + layout | Binds a URL prefix and layout (`landing`, `sidebar-toc`) without separate router or controller files. |
| `Template is "wiki-handbook".` | Blade view / Zope Page Template (TAL/METAL) | Selects a standalone HTML5 template using `tal:*` and `metal:*` attributes. |
| `body """..."""` | Inline Markdown view fixture | Embeds multi-line Markdown prose verbatim without `\n` escape sequences. |

Save the following module (also in `examples/corporate-wiki.lsl`):

```lsl
#lang lsl

Title is "Northwind Engineering Handbook".
Subtitle is "Architecture decisions, platform standards, and operational runbooks".
Deploy as web only with design "corporate-wiki".
Template is "wiki-handbook".
Include "wiki".

Home is a section at "/" using landing layout.
Architecture is a section at "/architecture" using sidebar-toc layout.
Runbooks is a section at "/runbooks" using sidebar-toc layout.

Overview is a WikiPage in Home with slug "overview" and title "Overview" and body """
# Engineering Handbook

Welcome to the Northwind engineering handbook.

- Read [[Runtime Topology]] for edge and static deployment targets.
- Follow [[Incident Response]] during production on-call rotations.
""" and published true.

Runtime Topology is a WikiPage in Architecture with slug "runtime-topology" and title "Runtime Topology" and body """
# Runtime Topology

All public handbooks compile from pure `#lang lsl` specifications into deterministic IR.
Edge SSR renders versioned HTML5 pages bound with [[Overview]] navigation.
""" and published true.

Incident Response is a WikiPage in Runbooks with slug "incident-response" and title "Incident Response" and body """
# Incident Response

1. Verify edge health metrics before mutating routing rules.
2. Link postmortems back to [[Runtime Topology]].
""" and published true.
```

Built-in templates live as plain, browser-previewable HTML5 documents with sample placeholder content:
- `adapters/browser/web/templates/corporate-shell.html` — shared header, navigation, and footer macro (`metal:define-macro="shell"`).
- `adapters/browser/web/templates/corporate-page.html` — corporate overview/page template filling the `main` slot.
- `adapters/browser/web/templates/wiki-handbook.html` — handbook layout with section sidebar, search input, article body, and right-hand TOC.

To supply your own markup without modifying `core/`, open **Website Presentation & Branding -> Custom HTML5 TAL/METAL Template** in the Publish UI and upload or paste a standalone `<!doctype html>` TAL/METAL file.

---

## 4. Running Locally or in Live Spec Studio

Run your `.lsl` file directly with the CLI or native server without editing `adapters/browser/entry.rkt`:

```text
mise run artisan -- --world my-wiki.lsl route:list
mise run artisan -- --world my-wiki.lsl migrate --db lsl-world.sqlite --fresh
mise run serve -- --world my-wiki.lsl
```

Or open the hosted app (**Wizard / Build Site -> Live Spec Studio**), paste the `#lang lsl` source, compile, switch to **Browse Site**, and optionally publish to a live `/u/<handle>/<slug>` URL on Cloudflare Workers Edge.
