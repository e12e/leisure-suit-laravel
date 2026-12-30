# 08. Step-by-Step Build: RSS Reader

This tutorial builds a complete RSS Reader application (`examples/rss-reader.lsl`, world ID `rss-reader`) from scratch in `#lang lsl`. By the end, the same specification runs as:

- A CLI inspector and SQLite + FTS5 database via `mise run artisan` and `mise run serve`
- A Browse-first browser application with Adventure and Wizard/Build modes via `adapters/browser/entry.rkt` and `dist/js-entry.js` (with zero world-specific JavaScript, per ADR 0017)
- A publishable multi-tenant Cloudflare Workers + D1 site via `/api/sites` and `/u/:handle/:slug`

Every `lsl` code block below is a complete, standalone module verified by `scripts/check_tutorial_snippets.py` against both native Racket (`#lang lsl`) and `racketscript-compiler` (`racks`).

## What You Will Build

| `#lang lsl` Feature | RSS Reader Role |
| --- | --- |
| `Default mode is "browse".` and `Default scope is "all".` | Opens directly into a cross-room Browse Reader instead of a single-room Adventure viewport |
| `A Feed is a kind of thing.` | Stores syndicated RSS/Atom sources with `required` `title` and `unique` `feed-url` |
| `An Article is a kind of content.` | Elevates articles in Browse Reader, Archive Shelf grouping, `[[wikilinks]]`, backlinks, and revision tracking |
| `FeedItem relates one Feed to various Articles.` | Typed one-to-many link from a `Feed` source to its ingested `Article` entries |
| Rooms `/inbox`, `/feeds`, `/saved` | Route endpoints with `exit ... at ... size ...`, procedural `motif:*` backdrops, and `visual prompt` metadata |
| `Before` / `Check` / `Instead` / `Carry out` / `Report` | Enforces `401` `Reader Pass` guards on writes and `/saved`, records revisions, and computes `unlockHint` dynamically |

---

## Step 1: World Metadata and the `/inbox` Route

Create the minimal `#lang lsl` world shell. Because the primary interface for an RSS reader is scanning dispatches across sections, set `Default mode is "browse".` and `Default scope is "all".`. Use `Status shows Feed and Article.` (declared in Step 2 once those kinds exist; in Step 1 start with the world header and initial room):

```lsl
#lang lsl

Title is "LSL Wire Reader".
Subtitle is "LSL Wire Reader — RSS Feeds, Reading Queue & Saved Vault".
Intro is "Welcome to LSL Wire Reader. Browse syndicated feeds across /inbox, /feeds, and /saved.".
Default mode is "browse".
Default scope is "all".
Theme is "editorial".
Map title is "Feed Index".
Soundtrack is "pina-colada-cove".

Inbox Desk is a room at "/inbox".
The description of Inbox Desk is "A quiet reading desk aggregating unread RSS dispatches and queued stories.".
The backdrop of Inbox Desk is "motif:office".

The player starts in Inbox Desk.
```

Inspect the compiled routes immediately using `artisan`:

```text
mise run artisan -- --world examples/rss-reader.lsl route:list
```

---

## Step 2: Defining `Feed`, `Article`, and `FeedItem`

Next, declare two domain models and a typed relation:

- `Feed` inherits from `thing`. Marking `feed-url` as `unique url` ensures `validate-unique-against-pool` rejects duplicate feed URLs on create or update (`422` in pure core validation / `409` on unique slug conflicts at the Edge layer), while `required text` guarantees every feed has a non-empty `title`.
- `Article` inherits from `content` instead of `thing`. Per core semantics (`world-kind-is-content?`), `content` records are separated from room fixture chips in Browse mode and rendered with safe Markdown + `[[wikilinks]]` + backlinks. Note also that `hotspot`, `exit ... at ...`, `backdrop`, and `visual prompt` declarations below are optional for Browse/HTTP/Edge apps and can be omitted if you do not need a Canvas 2D Adventure stage.
- `FeedItem` binds each `Feed` to its collection of `Articles`.

Add `Status shows Feed and Article.` once `Feed` and `Article` are defined:

```lsl
#lang lsl

Title is "LSL Wire Reader".
Subtitle is "LSL Wire Reader — RSS Feeds, Reading Queue & Saved Vault".
Intro is "Welcome to LSL Wire Reader. Browse syndicated feeds across /inbox, /feeds, and /saved.".
Default mode is "browse".
Default scope is "all".
Theme is "editorial".
Map title is "Feed Index".
Soundtrack is "pina-colada-cove".
Status shows Feed and Article.

A Feed is a kind of thing.
A Feed has a required text called title and a unique url called feed-url and a text called category and a boolean called subscribed.

An Article is a kind of content.
An Article has a required text called title and a unique slug called slug and a url called link and a markdown called body and a date called published-on and a boolean called read and a boolean called starred.

FeedItem relates one Feed to various Articles.

Inbox Desk is a room at "/inbox".
The description of Inbox Desk is "A quiet reading desk aggregating unread RSS dispatches and queued stories.".
The backdrop of Inbox Desk is "motif:office".

The player starts in Inbox Desk.
```

---

## Step 3: Multi-Room Routes (`/inbox`, `/feeds`, `/saved`), Exits, and Map

Split the reader into three navigable spaces matching RESTful resource routes:

- `Inbox Desk` (`/inbox`): landing queue for unread articles
- `Subscriptions Shelf` (`/feeds`, east of `Inbox Desk`): directory of `Feed` subscriptions and OPML notes
- `Saved Vault` (`/saved`, north of `Inbox Desk`): protected archive for starred clippings

Because ADR 0017 forbids world-specific coordinates or fallback maps in browser JavaScript, declare `exit ... at x, y size w by h`, procedural `backdrop` stems (`"motif:office"`, `"motif:archive"`, `"motif:studio"`), `visual prompt` descriptions (used by Canvas synthesis or BYOK Gemini plate generation), and `The Feed Index is a map` directly in `#lang lsl`:

```lsl
#lang lsl

Title is "LSL Wire Reader".
Subtitle is "LSL Wire Reader — RSS Feeds, Reading Queue & Saved Vault".
Intro is "Welcome to LSL Wire Reader. Browse syndicated feeds across /inbox, /feeds, and /saved.".
Default mode is "browse".
Default scope is "all".
Theme is "editorial".
Map title is "Feed Index".
Soundtrack is "pina-colada-cove".
Status shows Feed and Article.

A Feed is a kind of thing.
A Feed has a required text called title and a unique url called feed-url and a text called category and a boolean called subscribed.

An Article is a kind of content.
An Article has a required text called title and a unique slug called slug and a url called link and a markdown called body and a date called published-on and a boolean called read and a boolean called starred.

FeedItem relates one Feed to various Articles.

Inbox Desk is a room at "/inbox".
The description of Inbox Desk is "A quiet reading desk aggregating unread RSS dispatches, link notes, and queued stories.".
The backdrop of Inbox Desk is "motif:office".
The visual prompt of Inbox Desk is "Warm editorial reading desk with fountain pen, wire ticker tape, and neatly stacked article galleys, clean illustration.".
The exit east of Inbox Desk is at 87, 34 size 11 by 40.
The exit north of Inbox Desk is at 42, 12 size 16 by 16.

Subscriptions Shelf is a room at "/feeds".
Subscriptions Shelf is east of Inbox Desk.
The description of Subscriptions Shelf is "An indexed rack of Atom and RSS syndication sources, OPML outlines, and feed directories.".
The backdrop of Subscriptions Shelf is "motif:archive".
The visual prompt of Subscriptions Shelf is "Library index shelf filled with cataloged feed folios and brass periodical dividers, clean illustration.".
The exit west of Subscriptions Shelf is at 3, 34 size 11 by 40.

Saved Vault is a room at "/saved".
Saved Vault is north of Inbox Desk.
The description of Saved Vault is "A curated bookmark cabinet holding starred essays and evergreen reading notes, open to authenticated readers.".
The backdrop of Saved Vault is "motif:studio".
The visual prompt of Saved Vault is "Private reading archive alcove with amber desk lamp and leather-bound clipping binders, clean illustration.".
The exit south of Saved Vault is at 42, 84 size 16 by 14.

The Feed Index is a map in Inbox Desk.
The description of The Feed Index is "Reader routes: /inbox (Inbox Desk), /feeds (Subscriptions Shelf, east), and /saved (Saved Vault, north, Reader Pass required).".
The hotspot of The Feed Index is at 14, 52 size 14 by 14.

The player starts in Inbox Desk.
```

---

## Step 4: Seeding Feeds, Markdown Articles, `[[wikilinks]]`, and NPCs

Populate the rooms with initial entities, stage `hotspot` percentages, `The Reader Pass` token, and `Mina` the wire desk curator. Using `[[slug|Label]]` inside `Article` Markdown `body` strings automatically populates backlinks and cross-article navigation in Browse mode without extra code:

```lsl
#lang lsl

Title is "LSL Wire Reader".
Subtitle is "LSL Wire Reader — RSS Feeds, Reading Queue & Saved Vault".
Intro is "Welcome to LSL Wire Reader. Browse syndicated feeds across /inbox, /feeds, and /saved.".
Default mode is "browse".
Default scope is "all".
Theme is "editorial".
Map title is "Feed Index".
Soundtrack is "pina-colada-cove".
Status shows Feed and Article.

A Feed is a kind of thing.
A Feed has a required text called title and a unique url called feed-url and a text called category and a boolean called subscribed.

An Article is a kind of content.
An Article has a required text called title and a unique slug called slug and a url called link and a markdown called body and a date called published-on and a boolean called read and a boolean called starred.

FeedItem relates one Feed to various Articles.

Inbox Desk is a room at "/inbox".
The description of Inbox Desk is "A quiet reading desk aggregating unread RSS dispatches, link notes, and queued stories.".
The backdrop of Inbox Desk is "motif:office".
The visual prompt of Inbox Desk is "Warm editorial reading desk with fountain pen, wire ticker tape, and neatly stacked article galleys, clean illustration.".
The exit east of Inbox Desk is at 87, 34 size 11 by 40.
The exit north of Inbox Desk is at 42, 12 size 16 by 16.

Subscriptions Shelf is a room at "/feeds".
Subscriptions Shelf is east of Inbox Desk.
The description of Subscriptions Shelf is "An indexed rack of Atom and RSS syndication sources, OPML outlines, and feed directories.".
The backdrop of Subscriptions Shelf is "motif:archive".
The visual prompt of Subscriptions Shelf is "Library index shelf filled with cataloged feed folios and brass periodical dividers, clean illustration.".
The exit west of Subscriptions Shelf is at 3, 34 size 11 by 40.

Saved Vault is a room at "/saved".
Saved Vault is north of Inbox Desk.
The description of Saved Vault is "A curated bookmark cabinet holding starred essays and evergreen reading notes, open to authenticated readers.".
The backdrop of Saved Vault is "motif:studio".
The visual prompt of Saved Vault is "Private reading archive alcove with amber desk lamp and leather-bound clipping binders, clean illustration.".
The exit south of Saved Vault is at 42, 84 size 16 by 14.

The Feed Index is a map in Inbox Desk.
The description of The Feed Index is "Reader routes: /inbox (Inbox Desk), /feeds (Subscriptions Shelf, east), and /saved (Saved Vault, north, Reader Pass required).".
The hotspot of The Feed Index is at 14, 52 size 14 by 14.

The Reader Pass is a thing in Inbox Desk.
The description of The Reader Pass is "A brass subscriber keycard unlocking feed subscriptions, article triage, and /saved vault access.".
The hotspot of The Reader Pass is at 74, 72 size 12 by 10.

Mina is a person in Inbox Desk.
The description of Mina is "The wire desk curator sorting incoming Atom and RSS dispatches by topic.".
The hotspot of Mina is at 44, 34 size 16 by 30.

Racket Release Dispatch is an Article in Inbox Desk with title "Racket Release Dispatch" and slug "racket-release-dispatch" and link "https://blog.racket-lang.org/2026/01/racket-release.html" and body "## Portable Dispatches\n\nNotes on compiling `#lang lsl` modules to native Racket CS and ES6 JavaScript.\n\n- Compare [[local-first-syndication|Local-First Syndication]]\n- Architecture: [[feed-architecture-notes|Feed Architecture Notes]]" and published-on "2026-01-15" and read false and starred false.
The description of Racket Release Dispatch is "Unread syndicated post summarizing portable compiler milestones.".
The hotspot of Racket Release Dispatch is at 18, 30 size 14 by 14.

Local First Syndication is an Article in Inbox Desk with title "Local-First Syndication" and slug "local-first-syndication" and link "https://indieweb.org/syndication" and body "## Why RSS Persists\n\nChronological feeds keep reading calm, inspectable, and portable across local databases.\n\nSee [[racket-release-dispatch|Racket Release Dispatch]] and [[opml-import-guide|OPML Import Guide]]." and published-on "2026-01-18" and read false and starred false.
The description of Local First Syndication is "Unread essay on chronological feeds and offline-first reading queues.".
The hotspot of Local First Syndication is at 66, 44 size 14 by 14.

Racket News Feed is a Feed in Subscriptions Shelf with title "Racket News" and feed-url "https://blog.racket-lang.org/feeds/all.atom.xml" and category "languages" and subscribed true.
The description of Racket News Feed is "Official Atom feed covering Racket releases, libraries, and compiler updates.".
The hotspot of Racket News Feed is at 20, 44 size 14 by 14.

Lobsters Feed is a Feed in Subscriptions Shelf with title "Lobsters Engineering" and feed-url "https://lobste.rs/rss" and category "engineering" and subscribed true.
The description of Lobsters Feed is "Focused computing links syndicated over standard RSS.".
The hotspot of Lobsters Feed is at 44, 44 size 14 by 14.

IndieWeb Wire is a Feed in Subscriptions Shelf with title "IndieWeb Wire" and feed-url "https://indieweb.org/news.atom" and category "web" and subscribed true.
The description of IndieWeb Wire is "Community syndication stream for web standards, Atom, and OPML.".
The hotspot of IndieWeb Wire is at 68, 44 size 14 by 14.

OPML Import Guide is an Article in Subscriptions Shelf with title "OPML Import Guide" and slug "opml-import-guide" and link "https://indieweb.org/OPML" and body "## Backing Up Subscriptions\n\nStore unique feed URLs cleanly so duplicate outlines never pollute the reading queue.\n\nRelated: [[racket-release-dispatch|Racket Release Dispatch]] and [[feed-architecture-notes|Feed Architecture Notes]]." and published-on "2026-01-12" and read true and starred false.
The description of OPML Import Guide is "Reference note explaining unique feed URL checks during import.".
The hotspot of OPML Import Guide is at 56, 66 size 14 by 14.

Feed Architecture Notes is an Article in Saved Vault with title "Feed Architecture Notes" and slug "feed-architecture-notes" and link "https://example.org/rss-architecture" and body "## Saved Clipping\n\nModel feeds as `Feed` records and dispatches as `Article` content nodes linked by `FeedItem`.\n\nCross-references: [[local-first-syndication|Local-First Syndication]] | [[opml-import-guide|OPML Import Guide]]." and published-on "2026-01-10" and read true and starred true.
The description of Feed Architecture Notes is "Starred clipping stored inside Saved Vault.".
The hotspot of Feed Architecture Notes is at 42, 48 size 18 by 16.

The player starts in Inbox Desk.
The player starts not authenticated.
```

---

## Step 5: Adding Rulebooks, `401` Auth Guards, and Revision Recording

Add the five-phase rulebook behavior matching Laravel middleware, policy checks, and controllers:

- `Before` rules reject `creating`, `updating`, and `deleting` on `Feed` and `Article` with HTTP `401` while the player is `not authenticated`.
- `Check entering Saved Vault` blocks unauthenticated entry into `/saved`.
- `Instead of using The Reader Pass` flips `authenticated` to `true`, which `core/rulebooks.rkt` exposes automatically via `unlockHint` so the UI offers a one-click unlock action on `401` without world-specific JS.
- `Carry out updating ...: record revision` preserves prior snapshots when editing an article or feed.

This complete module matches `examples/rss-reader.lsl`:

```lsl
#lang lsl

Title is "LSL Wire Reader".
Subtitle is "LSL Wire Reader — RSS Feeds, Reading Queue & Saved Vault".
Intro is "Welcome to LSL Wire Reader. Browse syndicated feeds across /inbox, /feeds, and /saved, consult The Feed Index, and tap The Reader Pass to manage subscriptions and saved bookmarks.".
Default mode is "browse".
Default scope is "all".
Theme is "editorial".
Map title is "Feed Index".
Soundtrack is "pina-colada-cove".
Status shows Feed and Article.

# Domain Models & Properties
A Feed is a kind of thing.
A Feed has a required text called title and a unique url called feed-url and a text called category and a boolean called subscribed.

An Article is a kind of content.
An Article has a required text called title and a unique slug called slug and a url called link and a markdown called body and a date called published-on and a boolean called read and a boolean called starred.

# Relations
FeedItem relates one Feed to various Articles.

# Rooms & Routes
Inbox Desk is a room at "/inbox".
The description of Inbox Desk is "A quiet reading desk aggregating unread RSS dispatches, link notes, and queued stories.".
The backdrop of Inbox Desk is "motif:office".
The visual prompt of Inbox Desk is "Warm editorial reading desk with fountain pen, wire ticker tape, and neatly stacked article galleys, clean illustration.".
The exit east of Inbox Desk is at 87, 34 size 11 by 40.
The exit north of Inbox Desk is at 42, 12 size 16 by 16.

Subscriptions Shelf is a room at "/feeds".
Subscriptions Shelf is east of Inbox Desk.
The description of Subscriptions Shelf is "An indexed rack of Atom and RSS syndication sources, OPML outlines, and feed directories.".
The backdrop of Subscriptions Shelf is "motif:archive".
The visual prompt of Subscriptions Shelf is "Library index shelf filled with cataloged feed folios and brass periodical dividers, clean illustration.".
The exit west of Subscriptions Shelf is at 3, 34 size 11 by 40.

Saved Vault is a room at "/saved".
Saved Vault is north of Inbox Desk.
The description of Saved Vault is "A curated bookmark cabinet holding starred essays and evergreen reading notes, open to authenticated readers.".
The backdrop of Saved Vault is "motif:studio".
The visual prompt of Saved Vault is "Private reading archive alcove with amber desk lamp and leather-bound clipping binders, clean illustration.".
The exit south of Saved Vault is at 42, 84 size 16 by 14.

# Initial Entities & Hotspots
The Feed Index is a map in Inbox Desk.
The description of The Feed Index is "Reader routes: /inbox (Inbox Desk), /feeds (Subscriptions Shelf, east), and /saved (Saved Vault, north, Reader Pass required).".
The hotspot of The Feed Index is at 14, 52 size 14 by 14.

The Reader Pass is a thing in Inbox Desk.
The description of The Reader Pass is "A brass subscriber keycard unlocking feed subscriptions, article triage, and /saved vault access.".
The hotspot of The Reader Pass is at 74, 72 size 12 by 10.

Mina is a person in Inbox Desk.
The description of Mina is "The wire desk curator sorting incoming Atom and RSS dispatches by topic.".
The hotspot of Mina is at 44, 34 size 16 by 30.

Racket Release Dispatch is an Article in Inbox Desk with title "Racket Release Dispatch" and slug "racket-release-dispatch" and link "https://blog.racket-lang.org/2026/01/racket-release.html" and body "## Portable Dispatches\n\nNotes on compiling `#lang lsl` modules to native Racket CS and ES6 JavaScript.\n\n- Compare [[local-first-syndication|Local-First Syndication]]\n- Architecture: [[feed-architecture-notes|Feed Architecture Notes]]" and published-on "2026-01-15" and read false and starred false.
The description of Racket Release Dispatch is "Unread syndicated post summarizing portable compiler milestones.".
The hotspot of Racket Release Dispatch is at 18, 30 size 14 by 14.

Local First Syndication is an Article in Inbox Desk with title "Local-First Syndication" and slug "local-first-syndication" and link "https://indieweb.org/syndication" and body "## Why RSS Persists\n\nChronological feeds keep reading calm, inspectable, and portable across local databases.\n\nSee [[racket-release-dispatch|Racket Release Dispatch]] and [[opml-import-guide|OPML Import Guide]]." and published-on "2026-01-18" and read false and starred false.
The description of Local First Syndication is "Unread essay on chronological feeds and offline-first reading queues.".
The hotspot of Local First Syndication is at 66, 44 size 14 by 14.

Racket News Feed is a Feed in Subscriptions Shelf with title "Racket News" and feed-url "https://blog.racket-lang.org/feeds/all.atom.xml" and category "languages" and subscribed true.
The description of Racket News Feed is "Official Atom feed covering Racket releases, libraries, and compiler updates.".
The hotspot of Racket News Feed is at 20, 44 size 14 by 14.

Lobsters Feed is a Feed in Subscriptions Shelf with title "Lobsters Engineering" and feed-url "https://lobste.rs/rss" and category "engineering" and subscribed true.
The description of Lobsters Feed is "Focused computing links syndicated over standard RSS.".
The hotspot of Lobsters Feed is at 44, 44 size 14 by 14.

IndieWeb Wire is a Feed in Subscriptions Shelf with title "IndieWeb Wire" and feed-url "https://indieweb.org/news.atom" and category "web" and subscribed true.
The description of IndieWeb Wire is "Community syndication stream for web standards, Atom, and OPML.".
The hotspot of IndieWeb Wire is at 68, 44 size 14 by 14.

OPML Import Guide is an Article in Subscriptions Shelf with title "OPML Import Guide" and slug "opml-import-guide" and link "https://indieweb.org/OPML" and body "## Backing Up Subscriptions\n\nStore unique feed URLs cleanly so duplicate outlines never pollute the reading queue.\n\nRelated: [[racket-release-dispatch|Racket Release Dispatch]] and [[feed-architecture-notes|Feed Architecture Notes]]." and published-on "2026-01-12" and read true and starred false.
The description of OPML Import Guide is "Reference note explaining unique feed URL checks during import.".
The hotspot of OPML Import Guide is at 56, 66 size 14 by 14.

Feed Architecture Notes is an Article in Saved Vault with title "Feed Architecture Notes" and slug "feed-architecture-notes" and link "https://example.org/rss-architecture" and body "## Saved Clipping\n\nModel feeds as `Feed` records and dispatches as `Article` content nodes linked by `FeedItem`.\n\nCross-references: [[local-first-syndication|Local-First Syndication]] | [[opml-import-guide|OPML Import Guide]]." and published-on "2026-01-10" and read true and starred true.
The description of Feed Architecture Notes is "Starred clipping stored inside Saved Vault.".
The hotspot of Feed Architecture Notes is at 42, 48 size 18 by 16.

# Player Initial State
The player starts in Inbox Desk.
The player starts not authenticated.

# Rulebooks (Before / Check / Instead / Carry out / Report)
Before creating a Feed when the player is not authenticated: refuse 401 with "Reader Pass required to add feeds.".
Before updating a Feed when the player is not authenticated: refuse 401 with "Reader Pass required to update feeds.".
Before deleting a Feed when the player is not authenticated: refuse 401 with "Reader Pass required to unsubscribe from feeds.".
Before creating an Article when the player is not authenticated: refuse 401 with "Reader Pass required to ingest articles.".
Before updating an Article when the player is not authenticated: refuse 401 with "Reader Pass required to mark or edit articles.".
Before deleting an Article when the player is not authenticated: refuse 401 with "Reader Pass required to archive or delete articles.".
Check entering Saved Vault when the player is not authenticated: refuse 401 with "Saved Vault is restricted to authenticated readers. Use The Reader Pass first.".
Instead of using The Reader Pass: set authenticated to true and say "You tap The Reader Pass. Feed subscriptions, article triage, and /saved vault access are now unlocked.".
Instead of using The Feed Index: say "Reader routes: /inbox (Inbox Desk), /feeds (Subscriptions Shelf, east), and /saved (Saved Vault, north, Reader Pass required).".
Instead of talking to Mina when the player is not authenticated: say "Mina stacks the morning dispatches. Take and use The Reader Pass to subscribe to new feeds, mark articles read, or enter /saved.".
Instead of talking to Mina when the player is authenticated: say "Mina points to the inbox queue. Add feeds in /feeds, mark dispatches read or starred, and browse clippings in /saved.".
Carry out creating a Feed: create a Feed and say "Subscribed to new RSS Feed.".
Carry out creating an Article: create an Article and say "Added Article to reading inbox.".
Carry out updating a Feed: record revision and say "Updated Feed subscription [title of target].".
Carry out updating an Article: record revision and say "Saved revision of [title of target].".
Carry out deleting a Feed: delete target and say "Unsubscribed and removed Feed.".
Carry out deleting an Article: delete target and say "Removed Article from reader.".
Report examining a Feed: say "Feed schema verified (title, feed-url, category, subscribed).".
Report examining an Article: say "Article schema verified (title, slug, link, body, published-on, read, starred).".
```

---

## Step 6: Running, Testing, Registering, and Deploying

1. **Inspect SQLite migrations and search via CLI:**

```text
mise run artisan -- --world examples/rss-reader.lsl route:list
mise run artisan -- --world examples/rss-reader.lsl migrate --db lsl-world.sqlite --fresh
mise run artisan -- --world examples/rss-reader.lsl tinker --db lsl-world.sqlite --eval "search OPML"
mise run serve -- --world examples/rss-reader.lsl
```

2. **Register in the portable browser entry (`adapters/browser/entry.rkt`):**

   - Require `(prefix-in rss: "../../examples/rss-reader.lsl")`
   - Embed `(define rss-lsl-source (include-lsl-source "rss-reader.lsl"))`
   - Append `(world-entry "rss-reader" rss:world-spec rss:make-world-state rss-lsl-source)` to `world-entries`

   No changes to `adapters/browser/web/*.js`, `adapters/browser/web/index.html`, or `adapters/edge/cloudflare/src/` are needed; the UI derives modes (`browse`), verbs (`create`, `update`, `delete`, `search`), map title (`Feed Index`), unlock action (`use reader pass`), and rooms (`/inbox`, `/feeds`, `/saved`) directly from the compiled IR.

3. **Run Racket tests, RacketScript portability checks, tutorial snippet verification, and the browser build:**

```text
"/Applications/Racket v9.3/bin/raco" test tests/test-rss-reader.rkt
python3 scripts/check_tutorial_snippets.py
mise run build-browser
mise run test-unit
mise x -- node scripts/smoke_v2_worlds.mjs
```

Once built, serve `dist/` locally (for example via `mise run serve`) and open `?world=rss-reader` to launch directly into Browse mode with `Inbox Desk`, `Subscriptions Shelf`, and `Saved Vault` ready, or publish the `rss-reader` template to a live URL from Wizard / Build mode on the Cloudflare Workers Edge deployment.
