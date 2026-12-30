# 09. PHP Laravel Bootcamp Rebuild: Chirper

This tutorial re-creates the official PHP Laravel Bootcamp application (**Chirper**, a microblogging feed with user ownership policies and event notifications) in `#lang lsl` (`examples/chirper.lsl`).

Every fenced `lsl` block in this guide is a complete, standalone `#lang lsl` module verified by `scripts/check_tutorial_snippets.py` against both native Racket (`#lang lsl`) and `racketscript-compiler` (`racks`). Shell commands are shown in plain `text` blocks.

## Crosswalk: Official PHP Laravel Bootcamp vs. `#lang lsl`

| Bootcamp Stage | PHP Laravel Bootcamp (`laravel/bootcamp`) | Leisure Suit Laravel (`#lang lsl`) |
| --- | --- | --- |
| 01. Installation | `composer install`, `routes/web.php` -> `/chirps` | World metadata (`Default mode is "browse".`), `Chirp Feed is a room at "/chirps".` |
| 02. Creating Chirps | `php artisan make:model -mcr Chirp`, `$request->validate(...)`, `auth` middleware | `A Chirp is a kind of content.`, `required` / `unique slug`, `Before creating ... refuse 401`, `Carry out creating` |
| 03. Showing Chirps | `Chirp::with('user')`, `belongsTo(User::class)`, Blade feed loop | `An Author is a kind of person.`, `Authorship relates one Author to various Chirps.`, Browse feed cards + `[[wikilinks]]` |
| 04. Editing Chirps | `ChirpController@update`, `ChirpPolicy::update` (`403`), route model binding | `Before updating a Chirp when the player is not owner: refuse 403`, `Carry out updating ...: record revision` |
| 05. Deleting Chirps | `ChirpController@destroy`, `ChirpPolicy::delete` (`403`) | `Before deleting a Chirp when the player is not owner: refuse 403`, `Carry out deleting ...: delete target` |
| 06. Events & Notifications | `ChirpCreated` event + `SendChirpCreatedNotifications` listener | `Report creating a Chirp: say "Notification queued for followers of the timeline.".` |
| 07. Testing | Pest/PHPUnit feature tests (`RefreshDatabase`, `$this->actingAs`) | `tests/test-chirper.rkt` (`dispatch-http-intent`, `401`, `422`, `403` multi-user ownership checks, `search-world`) |

---

## Step 1: Installation and the Initial `/chirps` Route

Start with a minimal `#lang lsl` specification defining the `Chirp Feed` room at `"/chirps"`. Setting `Default mode is "browse".` and `Default scope is "all".` gives the microblog a feed-first layout while keeping Adventure and Wizard/Build modes active:

```lsl
#lang lsl

Title is "Chirper".
Subtitle is "Chirper — PHP Laravel Bootcamp Microblog in #lang lsl".
Intro is "Welcome to Chirper. Browse short posts in /chirps.".
Default mode is "browse".
Default scope is "all".
Theme is "editorial".
Map title is "Chirp Directory".
Soundtrack is "pina-colada-cove".

Chirp Feed is a room at "/chirps".
The description of Chirp Feed is "Live microblog timeline displaying short dispatches.".
The backdrop of Chirp Feed is "motif:lobby".

The player starts in Chirp Feed.
```

Inspect the compiled routes with `artisan`:

```text
mise run artisan -- --world examples/chirper.lsl route:list
```

---

## Step 2: Creating Chirps (Model, Validation, and Auth Guard)

In PHP Laravel Bootcamp, Step 2 introduces the `Chirp` model, database migration, validation (`required`, `string`, `max:255`), and `auth` middleware on `POST /chirps`. In `#lang lsl`:

- `A Chirp is a kind of content.` registers `Chirp` for Browse timeline cards, `[[wikilinks]]`, and revision tracking.
- `required` and `unique` enforce non-empty `title` / `message` and unique `slug` constraints in both core validation (`422`) and Edge D1 persistence (`409`).
- `Before creating a Chirp when the player is not authenticated: refuse 401 with "..."` blocks anonymous writes until the session is authenticated.

```lsl
#lang lsl

Title is "Chirper".
Subtitle is "Chirper — PHP Laravel Bootcamp Microblog in #lang lsl".
Intro is "Welcome to Chirper. Tap The Login Pass to post chirps to /chirps.".
Default mode is "browse".
Default scope is "all".
Theme is "editorial".
Map title is "Chirp Directory".
Soundtrack is "pina-colada-cove".
Status shows Chirp.

A Chirp is a kind of content.
A Chirp has a required text called title and a unique slug called slug and a required markdown called message and a date called posted-on.

Chirp Feed is a room at "/chirps".
The description of Chirp Feed is "Live microblog timeline displaying short dispatches.".
The backdrop of Chirp Feed is "motif:lobby".

The Login Pass is a thing in Chirp Feed.
The description of The Login Pass is "Session keycard unlocking chirp creation and author-owned edits or deletions.".

The player starts in Chirp Feed.
The player starts not authenticated.

Before creating a Chirp when the player is not authenticated: refuse 401 with "Login Pass required to post a chirp.".
Instead of using The Login Pass: set authenticated to true and say "You tap The Login Pass. You can now post chirps and manage records you own.".
Carry out creating a Chirp: create a Chirp and say "Posted new Chirp to the timeline.".
```

---

## Step 3: Showing Chirps (`Author` Relationship and Timeline)

Next, model users as `Author` (inheriting from `person`), relate authors to chirps (`Authorship relates one Author to various Chirps.`), add `/authors`, and seed initial `Author` and `Chirp` records with `[[wikilinks]]`:

```lsl
#lang lsl

Title is "Chirper".
Subtitle is "Chirper — PHP Laravel Bootcamp Microblog in #lang lsl".
Intro is "Welcome to Chirper. Browse short posts in /chirps, inspect member profiles in /authors, and tap The Login Pass to post.".
Default mode is "browse".
Default scope is "all".
Theme is "editorial".
Map title is "Chirp Directory".
Soundtrack is "pina-colada-cove".
Status shows Author and Chirp.

An Author is a kind of person.
An Author has a required text called name and a required email called email and a text called handle.

A Chirp is a kind of content.
A Chirp has a required text called title and a unique slug called slug and a required markdown called message and a date called posted-on.

Authorship relates one Author to various Chirps.

Chirp Feed is a room at "/chirps".
The description of Chirp Feed is "Live microblog timeline displaying short dispatches, author handles, and clickable post links.".
The backdrop of Chirp Feed is "motif:lobby".
The exit east of Chirp Feed is at 87, 34 size 11 by 40.

Authors Directory is a room at "/authors".
Authors Directory is east of Chirp Feed.
The description of Authors Directory is "Member directory listing verified handles and contact addresses.".
The backdrop of Authors Directory is "motif:office".
The exit west of Authors Directory is at 3, 34 size 11 by 40.

The Chirp Directory is a map in Chirp Feed.
The description of The Chirp Directory is "Chirper routes: /chirps (Chirp Feed) and /authors (Authors Directory, east).".
The hotspot of The Chirp Directory is at 14, 52 size 14 by 14.

The Login Pass is a thing in Chirp Feed.
The description of The Login Pass is "Session keycard unlocking chirp creation and author-owned edits or deletions.".
The hotspot of The Login Pass is at 74, 72 size 12 by 10.

Ada is an Author in Chirp Feed with name "Ada Lovelace" and email "ada@example.org" and handle "ada".
The description of Ada is "Founding member curating the public microblog feed.".
The hotspot of Ada is at 44, 34 size 16 by 30.

Taylor is an Author in Authors Directory with name "Taylor Otwell" and email "taylor@example.org" and handle "taylor".
The description of Taylor is "Framework author reviewing Chirper policies and Eloquent relations.".
The hotspot of Taylor is at 38, 36 size 16 by 30.

Hello Chirper is a Chirp in Chirp Feed with title "Hello Chirper" and slug "hello-chirper" and message "## First Chirp\n\nWelcome to Chirper built with `#lang lsl`.\n\nSee [[policy-guards-note|Policy Guards Note]]." and posted-on "2026-01-20".
The description of Hello Chirper is "Pinned welcome chirp introducing the timeline.".
The hotspot of Hello Chirper is at 18, 30 size 14 by 14.

Policy Guards Note is a Chirp in Chirp Feed with title "Policy Guards Note" and slug "policy-guards-note" and message "## Author Policies\n\nUsing `when the player is not owner` enforces Laravel-style `403` ownership checks alongside [[hello-chirper|Hello Chirper]]." and posted-on "2026-01-21".
The description of Policy Guards Note is "Short engineering note documenting 403 ownership rules.".
The hotspot of Policy Guards Note is at 66, 44 size 14 by 14.

The player starts in Chirp Feed.
The player starts not authenticated.

Before creating a Chirp when the player is not authenticated: refuse 401 with "Login Pass required to post a chirp.".
Instead of using The Login Pass: set authenticated to true and say "You tap The Login Pass. You can now post chirps and manage records you own.".
Instead of using The Chirp Directory: say "Chirper routes: /chirps (Chirp Feed) and /authors (Authors Directory, east).".
Carry out creating a Chirp: create a Chirp and say "Posted new Chirp to the timeline.".
```

---

## Step 4: Editing Chirps (`403` Ownership Policy and Revision History)

In PHP Laravel, `ChirpPolicy::update` checks `$chirp->user()->is($user)` so one signed-in user cannot edit another user's post. In `#lang lsl`, every newly created entity stamps `owner-id` from the active `session-user-id` flag when present, and `when the player is not owner` evaluates ownership dynamically (whereas `when target is [not] owned` checks whether an item has any `owner-id` at all; note that seeded records start with no `owner-id`, so users post a new `Chirp` to exercise author-owned edits and deletions):

- `Before updating a Chirp when the player is not authenticated: refuse 401 with "..."` blocks anonymous edits.
- `Before updating a Chirp when the player is not owner: refuse 403 with "..."` enforces author ownership (`403`).
- `Carry out updating a Chirp: record revision` stores an immutable snapshot of prior text before applying edits.

```lsl
#lang lsl

Title is "Chirper".
Subtitle is "Chirper — PHP Laravel Bootcamp Microblog in #lang lsl".
Intro is "Welcome to Chirper. Browse short posts in /chirps, inspect member profiles in /authors, and tap The Login Pass to post or edit.".
Default mode is "browse".
Default scope is "all".
Theme is "editorial".
Map title is "Chirp Directory".
Soundtrack is "pina-colada-cove".
Status shows Author and Chirp.

An Author is a kind of person.
An Author has a required text called name and a required email called email and a text called handle.

A Chirp is a kind of content.
A Chirp has a required text called title and a unique slug called slug and a required markdown called message and a date called posted-on.

Authorship relates one Author to various Chirps.

Chirp Feed is a room at "/chirps".
The description of Chirp Feed is "Live microblog timeline displaying short dispatches.".
The backdrop of Chirp Feed is "motif:lobby".

Authors Directory is a room at "/authors".
Authors Directory is east of Chirp Feed.
The description of Authors Directory is "Member directory listing verified handles and contact addresses.".
The backdrop of Authors Directory is "motif:office".

The Login Pass is a thing in Chirp Feed.
Ada is an Author in Chirp Feed with name "Ada Lovelace" and email "ada@example.org" and handle "ada".
Hello Chirper is a Chirp in Chirp Feed with title "Hello Chirper" and slug "hello-chirper" and message "## First Chirp\n\nWelcome to Chirper built with `#lang lsl`." and posted-on "2026-01-20".

The player starts in Chirp Feed.
The player starts not authenticated.

Before creating a Chirp when the player is not authenticated: refuse 401 with "Login Pass required to post a chirp.".
Before updating a Chirp when the player is not authenticated: refuse 401 with "Login Pass required to edit a chirp.".
Before updating a Chirp when the player is not owner: refuse 403 with "Only the Chirp author can edit this chirp.".
Instead of using The Login Pass: set authenticated to true and say "You tap The Login Pass. You can now post chirps and manage records you own.".
Carry out creating a Chirp: create a Chirp and say "Posted new Chirp to the timeline.".
Carry out updating a Chirp: record revision and say "Saved revision of [title of target].".
```

---

## Step 5: Deleting Chirps and Post-Action Notifications (Complete `examples/chirper.lsl`)

Finish the application by adding `ChirpPolicy::delete` rules (`Before deleting a Chirp when the player is not owner: refuse 403`), `Carry out deleting`, `visual prompt` metadata, and a `Report creating a Chirp` hook mirroring Laravel's `ChirpCreated` notification listener. This complete file matches `examples/chirper.lsl`:

```lsl
#lang lsl

Title is "Chirper".
Subtitle is "Chirper — PHP Laravel Bootcamp Microblog in #lang lsl".
Intro is "Welcome to Chirper. Browse short posts in /chirps, inspect member profiles in /authors, and tap The Login Pass to post, edit, or delete your chirps.".
Default mode is "browse".
Default scope is "all".
Theme is "editorial".
Map title is "Chirp Directory".
Soundtrack is "pina-colada-cove".
Status shows Author and Chirp.

# Domain Models & Properties
An Author is a kind of person.
An Author has a required text called name and a required email called email and a text called handle.

A Chirp is a kind of content.
A Chirp has a required text called title and a unique slug called slug and a required markdown called message and a date called posted-on.

# Relations
Authorship relates one Author to various Chirps.

# Rooms & Routes
Chirp Feed is a room at "/chirps".
The description of Chirp Feed is "Live microblog timeline displaying short dispatches, author handles, and clickable post links.".
The backdrop of Chirp Feed is "motif:lobby".
The visual prompt of Chirp Feed is "Bright editorial newsroom lobby with scrolling message board and author desks, clean illustration.".
The exit east of Chirp Feed is at 87, 34 size 11 by 40.

Authors Directory is a room at "/authors".
Authors Directory is east of Chirp Feed.
The description of Authors Directory is "Member directory listing verified handles and contact addresses.".
The backdrop of Authors Directory is "motif:office".
The visual prompt of Authors Directory is "Organized writers office with handle plaques and typewriters, clean illustration.".
The exit west of Authors Directory is at 3, 34 size 11 by 40.

# Initial Entities & Hotspots
The Chirp Directory is a map in Chirp Feed.
The description of The Chirp Directory is "Chirper routes: /chirps (Chirp Feed) and /authors (Authors Directory, east).".
The hotspot of The Chirp Directory is at 14, 52 size 14 by 14.

The Login Pass is a thing in Chirp Feed.
The description of The Login Pass is "Session keycard unlocking chirp creation and author-owned edits or deletions.".
The hotspot of The Login Pass is at 74, 72 size 12 by 10.

Ada is an Author in Chirp Feed with name "Ada Lovelace" and email "ada@example.org" and handle "ada".
The description of Ada is "Founding member curating the public microblog feed.".
The hotspot of Ada is at 44, 34 size 16 by 30.

Taylor is an Author in Authors Directory with name "Taylor Otwell" and email "taylor@example.org" and handle "taylor".
The description of Taylor is "Framework author reviewing Chirper policies and Eloquent relations.".
The hotspot of Taylor is at 38, 36 size 16 by 30.

Hello Chirper is a Chirp in Chirp Feed with title "Hello Chirper" and slug "hello-chirper" and message "## First Chirp\n\nWelcome to Chirper built with `#lang lsl`.\n\nSee [[policy-guards-note|Policy Guards Note]]." and posted-on "2026-01-20".
The description of Hello Chirper is "Pinned welcome chirp introducing the timeline.".
The hotspot of Hello Chirper is at 18, 30 size 14 by 14.

Policy Guards Note is a Chirp in Chirp Feed with title "Policy Guards Note" and slug "policy-guards-note" and message "## Author Policies\n\nUsing `when the player is not owner` enforces Laravel-style `403` ownership checks alongside [[hello-chirper|Hello Chirper]]." and posted-on "2026-01-21".
The description of Policy Guards Note is "Short engineering note documenting 403 ownership rules.".
The hotspot of Policy Guards Note is at 66, 44 size 14 by 14.

# Player Initial State
The player starts in Chirp Feed.
The player starts not authenticated.

# Rulebooks (Before / Check / Instead / Carry out / Report)
Before creating a Chirp when the player is not authenticated: refuse 401 with "Login Pass required to post a chirp.".
Before updating a Chirp when the player is not authenticated: refuse 401 with "Login Pass required to edit a chirp.".
Before updating a Chirp when the player is not owner: refuse 403 with "Only the Chirp author can edit this chirp.".
Before deleting a Chirp when the player is not authenticated: refuse 401 with "Login Pass required to delete a chirp.".
Before deleting a Chirp when the player is not owner: refuse 403 with "Only the Chirp author can delete this chirp.".
Instead of using The Login Pass: set authenticated to true and say "You tap The Login Pass. You can now post chirps and manage records you own.".
Instead of using The Chirp Directory: say "Chirper routes: /chirps (Chirp Feed) and /authors (Authors Directory, east).".
Instead of talking to Ada when the player is not authenticated: say "Ada looks up from the timeline. Take and use The Login Pass before posting a new chirp.".
Instead of talking to Ada when the player is authenticated: say "Ada reads the timeline. Post a new chirp in /chirps or visit /authors to inspect profiles.".
Carry out creating a Chirp: create a Chirp and say "Posted new Chirp to the timeline.".
Carry out updating a Chirp: record revision and say "Saved revision of [title of target].".
Carry out deleting a Chirp: delete target and say "Deleted Chirp from the timeline.".
Report creating a Chirp: say "Notification queued for followers of the timeline.".
Report examining a Chirp: say "Chirp verified (title, slug, message, posted-on).".
```

---

## Step 6: Running, Testing, and Using Live Spec Studio

Run routes, SQLite migrations, native HTTP server, `tests/test-chirper.rkt`, and snippet verification from the repository root:

```text
mise run artisan -- --world examples/chirper.lsl route:list
mise run artisan -- --world examples/chirper.lsl migrate --db lsl-world.sqlite --fresh
mise run serve -- --world examples/chirper.lsl
"/Applications/Racket v9.3/bin/raco" test tests/test-chirper.rkt
python3 scripts/check_tutorial_snippets.py
```

In the hosted web app (GitHub Pages or Cloudflare Workers Edge), open **Wizard / Build Site** -> **Live Spec Studio**, paste `examples/chirper.lsl`, compile, and run or publish it directly without adding any custom JavaScript (ADR 0017).
