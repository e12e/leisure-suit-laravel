#lang lsl

Title is "LSL Web App Workshop".
Subtitle is "Interactive Tutorial: Build a Blog & Wiki with Comment Threads and RSS Feeds".
Intro is "Welcome to the LSL Web App Workshop. Talk to Grace at Workshop Desk, unlock editing with your Workshop Keycard, publish a Post or WikiPage, add a Comment reply, and inspect your live /feed.xml inside Syndication Press or Wire Reader.".
Default mode is "adventure".
Default scope is "all".
Theme is "editorial".
Design is "dokuwiki".
Map title is "Workshop Map".
Soundtrack is "space-editorial".
Status shows Post and WikiPage.

Include "auth".

# Domain Models & Properties
A Post is a kind of content.
A Post is publishable and versioned.
A Post has a text called title and a unique slug called slug and a markdown called body.

A WikiPage is a kind of content.
A WikiPage is publishable and versioned.
A WikiPage has a text called title and a unique slug called slug and a markdown called body.

A Comment is a kind of content.
A Comment has a text called author and a text called target-slug and a markdown called body and a boolean called published.

# Rooms & Routes
Workshop Desk is a room at "/blog".
The description of Workshop Desk is "A sunlit workshop workbench with live blog dispatches, a comment ledger, and exits east to Wiki Stack and north to Syndication Press.".
The backdrop of Workshop Desk is "site.svg".
The exit east of Workshop Desk is at 87, 34 size 11 by 40.
The exit north of Workshop Desk is at 40, 10 size 16 by 16.

Wiki Stack is a room at "/wiki".
Wiki Stack is east of Workshop Desk.
The description of Wiki Stack is "Indexed DokuWiki-style documentation shelves cross-linked by [[wikilinks]].".
The backdrop of Wiki Stack is "wiki.svg".
The exit west of Wiki Stack is at 3, 34 size 11 by 40.

Syndication Press is a room at "/feed".
Syndication Press is north of Workshop Desk.
The description of Syndication Press is "A live RSS 2.0 syndication terminal emitting /feed.xml for feed readers such as LSL Wire Reader.".
The backdrop of Syndication Press is "drafts.svg".
The exit south of Syndication Press is at 42, 84 size 16 by 14.

# Initial Things & Hotspots
Workshop Map is a map in Workshop Desk.
The description of Workshop Map is "Workshop routes: /blog (Workshop Desk), /wiki (Wiki Stack, east), and /feed (Syndication Press, north). Portals: [Blog & Wiki](lsl://world/blog-wiki/site), [RSS Reader](lsl://world/rss-reader/inbox), and [Lefty's CRUD Bar](lsl://world/leftys-bar/bar).".
The hotspot of Workshop Map is at 14, 52 size 14 by 14.

Workshop Keycard is a thing in Workshop Desk.
The description of Workshop Keycard is "A workshop badge unlocking editorial publishing for Posts and WikiPages.".
The hotspot of Workshop Keycard is at 68, 72 size 14 by 12.

Grace is a person in Workshop Desk.
The description of Grace is "Your web architecture instructor guiding you through building a blog, wiki, comment thread, and live RSS 2.0 feed.".
The hotspot of Grace is at 44, 34 size 16 by 30.

Hello Workshop is a Post in Workshop Desk with title "Building a Blog, Wiki & RSS Feed" and slug "hello-workshop" and body "## Workshop Lesson\n\nEvery `#lang lsl` room maps to a REST route, every `Post` or `WikiPage` feeds `/feed.xml`, and `Comment` records attach by `target-slug`.\n\n- Start with the [[tutorial-index|Complete 12-Chapter LSL Tutorial Handbook]]\n- Review [[feed-architecture|RSS 2.0 Feed Architecture]]\n- Read [[comment-moderation|Comment Thread Policies]]\n- Test live syndication in [RSS Reader](lsl://world/rss-reader/inbox)." and published true.
The description of Hello Workshop is "Starter workshop blog dispatch explaining routes, comments, and /feed.xml.".
The hotspot of Hello Workshop is at 14, 22 size 14 by 14.

Starter Comment is a Comment in Workshop Desk with author "Grace" and target-slug "hello-workshop" and body "Welcome to the thread. Switch to Web mode, open this post, and post a reply below." and published true.
The description of Starter Comment is "A seeded sample reply on hello-workshop showing target-slug thread matching.".

Feed Architecture is a WikiPage in Wiki Stack with title "RSS 2.0 Feed Architecture" and slug "feed-architecture" and body "## How `/feed.xml` Works\n\nPublished `Post` and `WikiPage` items serialize cleanly into `<rss version=\"2.0\">` at `/feed.xml` (or `/u/<handle>/<slug>/feed.xml` on Edge).\n\nUnpublished drafts and `Comment` replies stay out of the main article feed.\n\nBack to [[hello-workshop|Building a Blog, Wiki & RSS Feed]]." and published true.
The description of Feed Architecture is "Evergreen wiki guide covering RSS 2.0 generation and draft filtering.".
The hotspot of Feed Architecture is at 26, 42 size 16 by 16.

Comment Moderation Note is a WikiPage in Wiki Stack with title "Comment Thread Policies" and slug "comment-moderation" and body "## Allowing Public Comments Safely\n\nDeclare `A Comment is a kind of content` with `author`, `target-slug`, `body`, and `published`, then set `Allow anyone to create Comment.` with rate-limited Edge POST `/api/sites/public/<handle>/<slug>/comment`.\n\nBack to [[tutorial-index|LSL Tutorial Handbook]]." and published true.
The description of Comment Moderation Note is "Wiki note explaining how LSL policy rules govern comment submissions.".
The hotspot of Comment Moderation Note is at 60, 42 size 16 by 16.

Tutorial Index is a WikiPage in Wiki Stack with title "Tutorial Handbook: PHP Laravel to Leisure Suit Laravel" and slug "tutorial-index" and body "## 12-Chapter `#lang lsl` Handbook\n\nThis wiki bundles the complete chapter-by-chapter handbook from `docs/tutorial/` so every wiki and showcase world links directly to live documentation.\n\n- [[chapter-00-quickstart-wiki|00. Quickstart: Minimal Blog and Wiki]]\n- [[chapter-01-installation|01. Installation, CLI, and Structure]]\n- [[chapter-02-lifecycle-rulebooks|02. Lifecycle and Rulebooks]]\n- [[chapter-03-routing-middleware|03. Routing and Middleware]]\n- [[chapter-04-models-db-search|04. Models, Database, and Search]]\n- [[chapter-05-frontend-modes-graphics|05. Frontend Modes and Graphics]]\n- [[chapter-06-auth-deployment|06. Authentication and Deployment]]\n- [[chapter-07-testing|07. Testing and Verification Gates]]\n- [[chapter-08-rss-reader|08. Step-by-Step Build: RSS Reader]]\n- [[chapter-09-chirper|09. PHP Laravel Bootcamp Rebuild: Chirper]]\n- [[chapter-10-blog-comments-rss|10. Interactive Blog, Wiki, Comments & RSS]]\n- [[chapter-11-nsfw-catalog|11. High-Performance Zero-JS Storefront (nsfw-lsl)]]\n\n### Live Showcase Worlds\n- [Blog & Wiki](lsl://world/blog-wiki/site) | [Corporate Wiki](lsl://world/corporate-wiki/) | [Tiny LinkedIn](lsl://world/tiny-linkedin/lobby) | [RSS Reader](lsl://world/rss-reader/inbox) | [Chirper](lsl://world/chirper/chirps) | [NextStar For Workgroups](lsl://world/nsfw-catalog/catalog)" and published true.
The description of Tutorial Index is "Master table of contents linking all 12 chapters of the Leisure Suit Laravel tutorial handbook.".

Quickstart Chapter is a WikiPage in Wiki Stack with title "00. Quickstart: Minimal Blog and Wiki" and slug "chapter-00-quickstart-wiki" and body "## 20-Line Browse-First Wiki\n\nUse `Include \"wiki\"` and `Default mode is \"browse\"` to author a blog or wiki with `[[wikilinks]]`, backlinks, and zero game boilerplate.\n\n- Open live examples: [Blog & Wiki](lsl://world/blog-wiki/site) and [Corporate Wiki](lsl://world/corporate-wiki/).\n- Next: [[chapter-01-installation|01. Installation, CLI, and Structure]] | Back to [[tutorial-index|Handbook Index]]." and published true.
The description of Quickstart Chapter is "Chapter 00: authoring a minimal Browse-first wiki using Include \"wiki\".".

Installation Chapter is a WikiPage in Wiki Stack with title "01. Installation, CLI, and Structure" and slug "chapter-01-installation" and body "## Toolchain and Repository Layout\n\nLeisure Suit Laravel runs on Racket v9.3 CS (`racket`, `raco`) plus `racketscript-compiler` for browser ES6 output.\n\n- `core/`: strictly portable `#lang racket/base` compiler, actions, rulebooks, parser, search, and WAF.\n- `lang/`: `#lang lsl` reader and module expander.\n- `adapters/`: side-effecting server, CLI (`artisan`), browser, AI, and Cloudflare Edge adapters.\n\nPrev: [[chapter-00-quickstart-wiki|00. Quickstart]] | Next: [[chapter-02-lifecycle-rulebooks|02. Lifecycle and Rulebooks]] | [[tutorial-index|Handbook Index]]." and published true.
The description of Installation Chapter is "Chapter 01: Racket toolchain, mise tasks, artisan CLI, and repository layout.".

Lifecycle Chapter is a WikiPage in Wiki Stack with title "02. Lifecycle and Rulebooks" and slug "chapter-02-lifecycle-rulebooks" and body "## Five-Phase Action Pipeline\n\nEvery parser command, SCUMM click, HTTP request, and AI intent compiles into a typed `(action verb direct indirect payload)` processed by five deterministic rulebook phases:\n\n1. `Before` — authentication and access pre-checks.\n2. `Check` — domain invariants and validation (`refuse 401|403|422`).\n3. `Instead` — custom overrides and interactive behaviors.\n4. `Carry out` — pure immutable state transition.\n5. `Report` — user-facing prose and state diffs.\n\nPrev: [[chapter-01-installation|01. Installation]] | Next: [[chapter-03-routing-middleware|03. Routing and Middleware]] | [[tutorial-index|Handbook Index]]." and published true.
The description of Lifecycle Chapter is "Chapter 02: five-phase Before/Check/Instead/Carry out/Report rulebook pipeline.".

Routing Chapter is a WikiPage in Wiki Stack with title "03. Routing and Middleware" and slug "chapter-03-routing-middleware" and body "## Rooms as REST Routes\n\nDeclaring `Wiki Stack is a room at \"/wiki\"` binds both spatial navigation and REST dispatch (`GET /wiki`, `POST /wiki/<kinds>`, `GET /api/sitemap`).\n\nAccess policies such as `Allow users to enter Drafts Archive.` enforce 401/403 middleware checks uniformly in native Racket, browser local mode, and Cloudflare Workers.\n\nPrev: [[chapter-02-lifecycle-rulebooks|02. Lifecycle]] | Next: [[chapter-04-models-db-search|04. Models, Database, and Search]] | [[tutorial-index|Handbook Index]]." and published true.
The description of Routing Chapter is "Chapter 03: room-to-route binding, dispatch-http-intent, and 401/403 guards.".

Models Chapter is a WikiPage in Wiki Stack with title "04. Models, Database, and Search" and slug "chapter-04-models-db-search" and body "## Declarative Kinds, Relations, and FTS5\n\nDeclare typed domain models with `A Post is a kind of content.` and `has required/unique` properties (`text`, `number`, `boolean`, `email`, `url`, `slug`, `date`, `markdown`).\n\n`(migrate-world-db! conn spec)` generates SQLite tables and FTS5 full-text search indexes (`lsl_search_fts`) mirrored by portable `core/search.rkt`.\n\nPrev: [[chapter-03-routing-middleware|03. Routing]] | Next: [[chapter-05-frontend-modes-graphics|05. Frontend Modes and Graphics]] | [[tutorial-index|Handbook Index]]." and published true.
The description of Models Chapter is "Chapter 04: domain kinds, relations, SQLite migrations, and FTS5 search.".

Frontend Chapter is a WikiPage in Wiki Stack with title "05. Frontend Modes and Graphics" and slug "chapter-05-frontend-modes-graphics" and body "## Unified Web, Game, and Build Views\n\nOne `#lang lsl` world renders simultaneously in **Web** (semantic HTML + wikilinks + search), **Game** (Canvas/SVG stage + command prompt + SCUMM drawer), and **Build** (live LSL editor + static ZIP export).\n\nPrev: [[chapter-04-models-db-search|04. Models & Search]] | Next: [[chapter-06-auth-deployment|06. Authentication and Deployment]] | [[tutorial-index|Handbook Index]]." and published true.
The description of Frontend Chapter is "Chapter 05: RacketScript ES6 bundle, Web/Game/Build modes, and stage graphics.".

Auth Chapter is a WikiPage in Wiki Stack with title "06. Authentication and Deployment" and slug "chapter-06-auth-deployment" and body "## Passkeys, Positive-Security WAF, and Deployment\n\nUse `Include \"auth\"` for world authentication flags, paired with Cloudflare Workers + D1 WebAuthn Passkeys (`@simplewebauthn/server`) and compiler-derived positive-security WAF (`core/waf.rkt`, ADR 0029).\n\nDeploy statically to GitHub Pages (IndexedDB draft storage) or dynamically via Cloudflare CLI (`cf deploy`) and native Racket HTTP (`adapters/server/main.rkt`).\n\nPrev: [[chapter-05-frontend-modes-graphics|05. Frontend Modes]] | Next: [[chapter-07-testing|07. Testing and Verification Gates]] | [[tutorial-index|Handbook Index]]." and published true.
The description of Auth Chapter is "Chapter 06: passkey auth, positive-security WAF, and GitHub Pages or Edge deployment.".

Testing Chapter is a WikiPage in Wiki Stack with title "07. Testing and Verification Gates" and slug "chapter-07-testing" and body "## End-to-End Verification Gates\n\n- `raco test tests/` — RackUnit unit and HTTP integration suites.\n- `racket scripts/check_racks.rkt` — RacketScript ES6 portability verification.\n- `node --test tests/unit/*.test.mjs` — Browser UI, Edge WAF, and telemetry unit suites.\n- `racket scripts/check-tutorial-snippets.rkt` and `check-hygiene.rkt` — snippet and secret hygiene gates.\n\nExplore the Tiny LinkedIn build-along live in [Tiny LinkedIn](lsl://world/tiny-linkedin/lobby).\n\nPrev: [[chapter-06-auth-deployment|06. Auth & Deployment]] | Next: [[chapter-08-rss-reader|08. RSS Reader]] | [[tutorial-index|Handbook Index]]." and published true.
The description of Testing Chapter is "Chapter 07: RackUnit, RacketScript, Node unit tests, and hygiene verification gates.".

RSS Reader Chapter is a WikiPage in Wiki Stack with title "08. Step-by-Step Build: RSS Reader" and slug "chapter-08-rss-reader" and body "## Building LSL Wire Reader\n\nWalks through `examples/rss-reader.lsl` using `Feed`, `Article`, `FeedItem` relations, `/inbox`, `/feeds`, and `/saved` routes with `401` Reader Pass guards.\n\n- Launch the live app: [RSS Reader](lsl://world/rss-reader/inbox)\n- Prev: [[chapter-07-testing|07. Testing]] | Next: [[chapter-09-chirper|09. Chirper]] | [[tutorial-index|Handbook Index]]." and published true.
The description of RSS Reader Chapter is "Chapter 08: progressive build of the RSS Reader showcase application.".

Chirper Chapter is a WikiPage in Wiki Stack with title "09. PHP Laravel Bootcamp Rebuild: Chirper" and slug "chapter-09-chirper" and body "## Rebuilding Laravel Bootcamp Chirper in `#lang lsl`\n\nPorts PHP Laravel's official *Chirper* tutorial into `examples/chirper.lsl` with `Author`, `Chirp`, `Authorship` relations, `403` owner-only edit/delete guards, and `Report` notification hooks.\n\n- Launch the live app: [Chirper](lsl://world/chirper/chirps)\n- Prev: [[chapter-08-rss-reader|08. RSS Reader]] | Next: [[chapter-10-blog-comments-rss|10. Blog, Comments & RSS]] | [[tutorial-index|Handbook Index]]." and published true.
The description of Chirper Chapter is "Chapter 09: porting PHP Laravel Bootcamp Chirper into #lang lsl.".

Workshop Chapter is a WikiPage in Wiki Stack with title "10. Interactive Blog, Wiki, Comments & RSS" and slug "chapter-10-blog-comments-rss" and body "## Interactive Workshop Reference\n\nThis very world (`examples/webapp-tutorial.lsl`) is Chapter 10 in live form: unlock authoring with `Workshop Keycard`, publish a `Post` or `WikiPage`, add a `Comment` linked by `target-slug`, and inspect `/feed.xml` in Syndication Press.\n\n- Related: [[hello-workshop|Hello Workshop]], [[feed-architecture|RSS 2.0 Feed Architecture]], [[comment-moderation|Comment Thread Policies]]\n- Prev: [[chapter-09-chirper|09. Chirper]] | Next: [[chapter-11-nsfw-catalog|11. NSFW Storefront]] | [[tutorial-index|Handbook Index]]." and published true.
The description of Workshop Chapter is "Chapter 10: live guide to this workshop's blog, wiki, comments, and /feed.xml.".

NSFW Storefront Chapter is a WikiPage in Wiki Stack with title "11. High-Performance Zero-JS Storefront (nsfw-lsl)" and slug "chapter-11-nsfw-catalog" and body "## Scaling `#lang lsl` + Zope TAL/METAL to 1,008,768 SKUs\n\nDocuments `nsfw-lsl` (derived from `e12e/open-letter-web-devs`): compile-time Phase-1 TAL/METAL SXML templates, SQLite WAL covering indexes, direct `racket/tcp` HTTP/1.1 keep-alive wire cache, optional `libbrotlienc` FFI, and multi-stage `raco exe` containers.\n\n- Launch the showcase storefront: [NextStar For Workgroups](lsl://world/nsfw-catalog/catalog)\n- Prev: [[chapter-10-blog-comments-rss|10. Blog, Comments & RSS]] | [[tutorial-index|Handbook Index]]." and published true.
The description of NSFW Storefront Chapter is "Chapter 11: high-performance zero-JS 1M-SKU catalog storefront architecture.".

RSS Press Terminal is a scenery in Syndication Press.
The description of RSS Press Terminal is "A live preview workstation inspecting /feed.xml output and styled web pages.".
The hotspot of RSS Press Terminal is at 26, 40 size 18 by 18.

Wire Reader Portal is a thing in Syndication Press.
The description of Wire Reader Portal is "Subscribe directly to your workshop feed inside [RSS Reader](lsl://world/rss-reader/inbox).".
The hotspot of Wire Reader Portal is at 60, 40 size 16 by 16.

# Player Initial State
The player starts in Workshop Desk.
The player starts not post-created.
The player starts not comment-posted.
The player starts not feed-checked.

# Rulebooks & Policies
Allow anyone to read Post.
Allow anyone to read WikiPage.
Allow anyone to read Comment.
Allow users to create Post.
Allow users to create WikiPage.
Allow owners, editors, and admins to update and delete Post.
Allow owners, editors, and admins to update and delete WikiPage.
Allow anyone to create Comment.
Allow users to enter Syndication Press.

Instead of using Workshop Keycard when the player is not authenticated:
  set authenticated to true and
  set owner to true and
  say "You tap Workshop Keycard. Step 1 complete: Post and WikiPage publishing unlocked — switch to Web mode or run Build to publish your first article.".
Instead of using Workshop Keycard when the player is authenticated:
  say "Your Workshop Keycard is already active for publishing Posts, WikiPages, and visiting Syndication Press.".
Instead of using Workshop Map:
  say "Workshop Map: /blog (Workshop Desk), /wiki (Wiki Stack, east), /feed (Syndication Press, north).".
Instead of using RSS Press Terminal:
  set feed-checked to true and
  open screen "modern" and
  say "Step 4 complete: Syndication Press opens the live modern web preview and /feed.xml schema inspector.".
Instead of using Wire Reader Portal:
  set feed-checked to true and
  teleport to world "rss-reader" at "/inbox" and
  say "You open LSL Wire Reader to test your live RSS 2.0 feed.".

Instead of talking to Grace when the player is not authenticated:
  say "Step 1 of 4: Examine Hello Workshop or click Workshop Keycard to unlock Post and WikiPage authoring.".
Instead of talking to Grace when the player is authenticated and the player is not post-created:
  say "Step 2 of 4: Open Web mode (or + New) and publish a new Post or WikiPage referencing [[feed-architecture]].".
Instead of talking to Grace when the player is authenticated and the player is post-created and the player is not comment-posted:
  say "Step 3 of 4: Open Hello Workshop in Web mode and post a reply in its Comments section (or create a Comment targeting hello-workshop).".
Instead of talking to Grace when the player is authenticated and the player is post-created and the player is comment-posted and the player is not feed-checked:
  say "Step 4 of 4: Head north to Syndication Press (/feed) and use RSS Press Terminal or Wire Reader Portal to verify /feed.xml.".
Instead of talking to Grace:
  say "Workshop complete: you unlocked authoring, published an article, posted a threaded comment, and inspected live /feed.xml syndication.".

Carry out creating a Post: create a Post and say "Published Post to Workshop Desk.".
Carry out creating a WikiPage: create a WikiPage and say "Added WikiPage to Wiki Stack.".
Carry out creating a Comment: create a Comment and say "Posted Comment to thread.".
Carry out updating a Post: record revision and say "Saved revision of [title of target].".
Carry out updating a WikiPage: record revision and say "Saved revision of [title of target].".
Carry out deleting a Post: delete target and say "Deleted Post.".
Carry out deleting a WikiPage: delete target and say "Deleted WikiPage.".

Report creating a Post when the player is authenticated and the player is not post-created: set post-created to true.
Report creating a WikiPage when the player is authenticated and the player is not post-created: set post-created to true.
Report creating a Comment when the player is not comment-posted: set comment-posted to true.
