# 00. Quickstart: Minimal Blog and Wiki in 10 Minutes

If you want to build an ordinary multi-page wiki or blog with `#lang lsl` rather than an adventure game, you can skip sprites, room hotspots, coordinate exits, and physical keycard items completely. Setting `Default mode is "browse".` and `Default scope is "all".` opens your application directly into a cross-section Browse Reader with Markdown rendering, `[[wikilinks]]`, backlinks, redlinks, revision history, full-text search, and REST/Edge publishing.

Every `lsl` code block below is a complete standalone module verified by `scripts/check_tutorial_snippets.py`.

---

## 1. Shortest Possible Wiki (`Include "wiki".`)

`core/lsl-compiler.rkt` provides three built-in library packs (`"wiki"`, `"directory"`, and `"adventure"`). Writing `Include "wiki".` declares the `WikiPage` content model (`title`, `unique slug`, `markdown body`, `boolean published`) along with create, update (with `record revision`), and delete handlers automatically.

Save this as `my-wiki.lsl`:

```lsl
#lang lsl

Title is "Field Notes Wiki".
Subtitle is "Plain Multi-Page Wiki in #lang lsl".
Intro is "Engineering notes organized by section, [[wikilinks]], and full-text search.".
Default mode is "browse".
Default scope is "all".
Theme is "editorial".
Map title is "Wiki Index".

Include "wiki".

Home Section is a room at "/wiki".
The description of Home Section is "Public reference articles and architecture notes.".

Notes Section is a room at "/notes".
Notes Section is east of Home Section.
The description of Notes Section is "Working engineering notes and changelogs.".

Welcome Page is a WikiPage in Home Section with title "Welcome" and slug "welcome" and body "## Field Notes\n\nThis wiki compiles from one `#lang lsl` file into native SQLite + FTS5 and browser JS.\n\n- Read [[architecture-notes|Architecture Notes]]\n- Draft a missing topic via [[roadmap-2026]]" and published true.

Architecture Notes is a WikiPage in Notes Section with title "Architecture Notes" and slug "architecture-notes" and body "## Architecture Notes\n\nAll rooms share one live world state when `Default scope is \"all\"` is enabled.\n\nBack to [[welcome|Welcome]]." and published true.

The player starts in Home Section.
The player starts authenticated.
```

What is intentionally omitted above (and optional for Browse/HTTP/Edge apps):
- No `backdrop`, `visual prompt`, `hotspot`, or `exit ... at x, y size w by h` coordinates.
- No `Badge` / `Pass` item when starting open (`The player starts authenticated.`).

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

## 3. Running Locally or in Live Spec Studio

Run your `.lsl` file directly with the CLI or native server without editing `adapters/browser/entry.rkt`:

```text
mise run artisan -- --world my-wiki.lsl route:list
mise run artisan -- --world my-wiki.lsl migrate --db lsl-world.sqlite --fresh
mise run serve -- --world my-wiki.lsl
```

Or open the hosted app (**Wizard / Build Site -> Live Spec Studio**), paste the `#lang lsl` source, compile, switch to **Browse Site**, and optionally publish to a live `/u/<handle>/<slug>` URL on Cloudflare Workers Edge.
