# 10. Interactive Blog & Wiki with Comment Threads and Live RSS Feeds

This tutorial explains both ways to build a real wiki or blog in `#lang lsl` with threaded **Comments** and live **RSS 2.0 feeds (`/feed.xml`)** that plug directly into the **Wire Reader** (`examples/rss-reader.lsl`):

1. **Interactive In-Game Workshop:** Open `/?world=webapp-tutorial` (`LSL Web App Workshop`, `examples/webapp-tutorial.lsl`) in your browser and speak to **Grace** at **Workshop Desk** (`/blog`). She walks you step by step through tapping `Workshop Keycard`, publishing a `Post` or `WikiPage`, adding a `Comment` reply, and inspecting `/feed.xml` at **Syndication Press** (`/feed`) or jumping directly into `Wire Reader`.
2. **Authoring from Scratch in `#lang lsl`:** Follow the runnable `#lang lsl` snippets below. Every fenced `lsl` block compiles under native Racket v9.3 and RacketScript (`racks`).

## Step 1: Declare `Post`, `WikiPage`, `Comment`, and Design Preset

Set `Design is "dokuwiki".` (or `"wikipedia"` / `"c2wiki"` / `"vintage-crt"`) and declare a `Comment` kind with `author`, `target-slug`, `body`, and `published` alongside `Post` and `WikiPage`:

```lsl
#lang lsl

Title is "Workshop Blog & Wiki".
Default mode is "browse".
Design is "dokuwiki".

Include "auth".
Include "publishing".

A Comment is a kind of content.
A Comment has a text called author and a text called target-slug and a markdown called body and a boolean called published.

Allow anyone to read Post.
Allow anyone to read WikiPage.
Allow anyone to read Comment.
Allow anyone to create Comment.

Main Desk is a room at "/blog".
Welcome Post is a Post in Main Desk with title "Hello Blog" and slug "hello-blog" and body "## First Post\n\nLive comments and `/feed.xml`." and published true.
First Comment is a Comment in Main Desk with author "Ada" and target-slug "hello-blog" and body "Clean thread matching by slug." and published true.

Carry out creating a Comment: create a Comment and say "Posted Comment.".
The player starts in Main Desk.
```

## Step 2: How Comment Threads Bind Automatically

Browse mode, Cloudflare Edge SSR (`/u/<handle>/<slug>/p/<record-slug>`), and `POST /api/sites/public/<handle>/<slug>/comment` all inspect the compiled blueprint generically without hardcoded IDs:

- Any kind named `Comment` (or carrying `target-slug`, `post-slug`, or `parent-slug`) is excluded from top-level directory cards and automatically attached under the matching article's **Comments** section.
- Writing `Allow anyone to create Comment.` permits guest readers to reply anonymously on Edge-published sites (rate-limited at `30 requests/minute/IP` with same-origin enforcement and XSS escaping), while leaving `Post` and `WikiPage` protected behind `Allow users to create`.

## Step 3: Live RSS 2.0 (`/feed.xml`) and Cross-Testing with `rss-reader`

Every published site automatically serves a valid **RSS 2.0 XML** feed of public, non-comment `Post`/`WikiPage`/`Article` records (drafts and locked-room items are omitted):

- **Cloudflare Edge Hosted:** `GET https://<edge-origin>/u/<handle>/<slug>/feed.xml` (and `<link rel="alternate" type="application/rss+xml" ...>` in HTML `<head>`).
- **Local Self-Hosted Racket Server (`mise run serve`):** `GET /feed.xml` and `GET /rss.xml`.
- **Static Zip Export:** `feed.xml` included right alongside `index.html` and `p/*.html`.

Open `/?world=rss-reader` (`LSL Wire Reader`), switch to **Web** or click **Sync Feeds**, and subscribe to your published site's `/u/<handle>/<slug>/feed.xml` URL to pull new articles cleanly into the reader inbox.

## Full Workshop World Pattern

You can customize and compile this multi-room pattern (`Workshop Desk`, `Wiki Stack`, and `Syndication Press`) directly in **Build** mode or via `mise run serve -- --world examples/webapp-tutorial.lsl`:

```lsl
#lang lsl

Title is "Community Blog & RSS Starter".
Default mode is "browse".
Design is "wikipedia".

Include "auth".
Include "publishing".

A Comment is a kind of content.
A Comment has a text called author and a text called target-slug and a markdown called body and a boolean called published.

Workshop Desk is a room at "/blog".
Wiki Stack is a room at "/wiki".
Wiki Stack is east of Workshop Desk.
The exit east of Workshop Desk is at 87, 34 size 11 by 40.
The exit west of Wiki Stack is at 3, 34 size 11 by 40.

Workshop Keycard is a thing in Workshop Desk.
The hotspot of Workshop Keycard is at 68, 72 size 14 by 12.

Hello Workshop is a Post in Workshop Desk with title "Workshop Intro" and slug "hello-workshop" and body "## Architecture\n\nSee [[feed-guide|Feed Guide]]." and published true.
Feed Guide is a WikiPage in Wiki Stack with title "Feed Guide" and slug "feed-guide" and body "Subscribe via `/feed.xml` inside Wire Reader." and published true.
Starter Reply is a Comment in Workshop Desk with author "Grace" and target-slug "hello-workshop" and body "Replies render cleanly under their matching post." and published true.

Allow anyone to read Post.
Allow anyone to read WikiPage.
Allow anyone to read Comment.
Allow users to create Post.
Allow users to create WikiPage.
Allow anyone to create Comment.

Instead of using Workshop Keycard: set authenticated to true and set owner to true and say "Editorial publishing unlocked.".
Carry out creating a Post: create a Post and say "Published Post.".
Carry out creating a WikiPage: create a WikiPage and say "Published WikiPage.".
Carry out creating a Comment: create a Comment and say "Posted Comment.".

The player starts in Workshop Desk.
```
