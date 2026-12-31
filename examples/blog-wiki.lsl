#lang lsl

Title is "LSL Blog & Wiki".
Subtitle is "LSL Blog & Wiki — Multi-Page Routes & Editorial Guards".
Intro is "Welcome to the LSL Blog & Wiki. Explore /site, /wiki, and /drafts, consult The Table-of-Contents, and tap The Author Badge to unlock publishing.".
Default mode is "browse".
Default scope is "all".
Theme is "editorial".
Design is "dokuwiki".
Map title is "Table of Contents".
Soundtrack is "pina-colada-cove".
Status shows Post and WikiPage.

Include "auth".
Include "publishing".
Include "terminal".

# Domain Models & Properties
A Post is a kind of content.
A Post is publishable and versioned.
A Post has a text called title and a unique slug called slug and a markdown called body.

A WikiPage is a kind of content.
A WikiPage is publishable and versioned.
A WikiPage has a text called title and a unique slug called slug and a markdown called body.

# Rooms & Routes
Editorial Desk is a room at "/site".
The description of Editorial Desk is "A sunlit publishing workbench hosting live blog dispatches, editorial proofs, and site navigation.".
The backdrop of Editorial Desk is "site.svg".
The visual prompt of Editorial Desk is "Sunlit editorial publishing desk with galley proofs, brass inkwell, and reference index, warm editorial illustration.".
The exit east of Editorial Desk is at 87, 34 size 11 by 40.
The exit north of Editorial Desk is at 42, 12 size 16 by 16.

Wiki Archive is a room at "/wiki".
Wiki Archive is east of Editorial Desk.
The description of Wiki Archive is "A neatly indexed reference shelf storing evergreen documentation and architecture notes.".
The backdrop of Wiki Archive is "wiki.svg".
The visual prompt of Wiki Archive is "Indexed evergreen library archive with wooden shelves and bound reference volumes, warm editorial illustration.".
The exit west of Wiki Archive is at 3, 34 size 11 by 40.

Drafts Archive is a room at "/drafts".
Drafts Archive is north of Editorial Desk.
The description of Drafts Archive is "A quiet staging vault for unpublished article drafts, open only to authenticated authors.".
The backdrop of Drafts Archive is "drafts.svg".
The visual prompt of Drafts Archive is "Quiet archival vault for unpublished manuscripts behind velvet cord, warm editorial illustration.".
The exit south of Drafts Archive is at 42, 84 size 16 by 14.

# Initial Things & Hotspots
The Table-of-Contents is a map in Editorial Desk.
The description of The Table-of-Contents is "Directory index: /site (Editorial Desk), /wiki (Wiki Archive, east), and /drafts (Drafts Archive, north, Author Badge required). Portals: [Lefty's CRUD Bar](lsl://world/leftys-bar/bar), [Web App Workshop](lsl://world/webapp-tutorial/blog), [Tiny LinkedIn](lsl://world/tiny-linkedin/lobby), [Chirper](lsl://world/chirper/chirps), [RSS Reader](lsl://world/rss-reader/inbox), [Oregon Trail](lsl://world/oregon-trail/independence), and [Where is Larry](lsl://world/where-is-larry/hq).".
The hotspot of The Table-of-Contents is at 14, 52 size 14 by 14.

Lighter Fluid is a thing in Editorial Desk.
The description of Lighter Fluid is "A tin of Lefty's Lighter Fluid for slipping back to [Lefty's CRUD Bar](lsl://world/leftys-bar/bar).".
The hotspot of Lighter Fluid is at 44, 74 size 10 by 12.

The Author Badge is a thing in Editorial Desk.
The description of The Author Badge is "A brass press badge granting editorial write access to posts, wiki pages, and unpublished drafts.".
The hotspot of The Author Badge is at 68, 74 size 12 by 10.

Ada is a person in Editorial Desk.
The description of Ada is "The managing editor reviewing galleys beside the press desk.".
The hotspot of Ada is at 44, 34 size 16 by 30.

Racket Dispatch is a Post in Editorial Desk with title "Hello Racket World" and slug "hello-racket-world" and body "## Portable Dispatches\n\nCompiling interactive worlds from `#lang lsl` into native Racket and browser JavaScript.\n\n- Explore [[rulebook-lifecycle|Rulebook Lifecycle Reference]]\n- Read [[portable-compiler-notes|Portable Compiler Notes]]\n- Open the bundled [12-Chapter LSL Tutorial Handbook](lsl://world/webapp-tutorial/wiki)\n- Cross-world portals: [Lefty's CRUD Bar](lsl://world/leftys-bar/bar) | [Tiny LinkedIn](lsl://world/tiny-linkedin/lobby) | [Chirper](lsl://world/chirper/chirps) | [RSS Reader](lsl://world/rss-reader/inbox) | [Oregon Trail](lsl://world/oregon-trail/independence) | [Where is Larry](lsl://world/where-is-larry/hq)" and published true.
The description of Racket Dispatch is "Lead blog post introducing the portable #lang lsl publishing pipeline.".
The hotspot of Racket Dispatch is at 16, 18 size 14 by 14.

Compiler Notes is a Post in Editorial Desk with title "Portable Compiler Notes" and slug "portable-compiler-notes" and body "## Unified AST to IR\n\nZero-dependency IR structs shared cleanly between Racket CS and RacketScript.\n\nSee [[rulebook-lifecycle|Rulebook Lifecycle Reference]] and [[Racket Dispatch|Dispatch Architecture]]." and published true.
The description of Compiler Notes is "Technical dispatch covering compiler portability and ES6 codegen.".
The hotspot of Compiler Notes is at 66, 44 size 14 by 14.

Rulebook Reference is a WikiPage in Wiki Archive with title "Rulebook Lifecycle Reference" and slug "rulebook-lifecycle" and body "## Five-Phase Pipeline\n\n- `Before` (authentication & pre-checks)\n- `Check` (domain invariants)\n- `Instead` (custom overrides)\n- `Carry out` (pure state transitions)\n- `Report` (post-action prose)\n\nRelated: [[portable-compiler-notes|Portable Compiler Notes]] | [[Racket Dispatch|Dispatch Intro]] | [LSL Tutorial Handbook](lsl://world/webapp-tutorial/wiki)." and published true.
The description of Rulebook Reference is "Evergreen wiki page documenting the five-phase rulebook pipeline.".
The hotspot of Rulebook Reference is at 22, 46 size 16 by 16.

Routing Guide is a WikiPage in Wiki Archive with title "Filesystem Routing Guide" and slug "routing-guide" and body "## Rooms as REST Routes\n\nEvery room binds a route such as `/site`, `/wiki`, or `/drafts` for REST dispatch.\n\nBack to [[rulebook-lifecycle|Rulebook Lifecycle Reference]] or [[portable-compiler-notes|Portable Compiler Notes]]." and published true.
The description of Routing Guide is "Evergreen wiki page explaining room routes and kind endpoints.".
The hotspot of Routing Guide is at 58, 46 size 16 by 16.

WASM Roadmap Draft is a Post in Drafts Archive with title "WASM Bundle Roadmap" and slug "wasm-bundle-roadmap" and body "## Unpublished Staging Draft\n\nUnpublished draft outlining future WebAssembly packaging targets alongside [[Portable Compiler Notes]].\n\n- Pending: [[WASM Target Notes]]" and published false.
The description of WASM Roadmap Draft is "An unpublished manuscript stored safely inside Drafts Archive.".
The hotspot of WASM Roadmap Draft is at 42, 48 size 18 by 16.

# Player Initial State
The player starts in Editorial Desk.
The player starts not authenticated.
The player starts not redlink-resolved.
The player starts not draft-published.

# Rulebooks (Before / Check / Instead / Carry out / Report)
Allow anyone to read Post.
Allow anyone to read WikiPage.
Allow users to create Post.
Allow users to create WikiPage.
Allow owners, editors, and admins to update and delete Post.
Allow owners, editors, and admins to update and delete WikiPage.
Allow users to enter Drafts Archive.
Instead of using The Author Badge when the player is not authenticated:
  set authenticated to true and
  set owner to true and
  say "You tap your Author Badge. Publishing, editing, and Drafts Archive access are now unlocked.".
Instead of using The Author Badge when the player is authenticated: say "Your Author Badge is active. Publishing, editing, and Drafts Archive access are already unlocked.".
Instead of using Lighter Fluid: teleport to world "leftys-bar" at "/bar" and say "You tip a splash of Lighter Fluid over the galley proofs and step back into Lefty's Bar.".
Instead of using The Table-of-Contents: say "Site map: /site (Editorial Desk), /wiki (Wiki Archive, east), /drafts (Drafts Archive, north, Author Badge required).".
Instead of talking to Ada when the player is not authenticated: say "Ada glances over the proofs. Grab and use The Author Badge before creating, editing, or deleting posts, or heading north to /drafts.".
Instead of talking to Ada when the player is authenticated and the player is not redlink-resolved and the player is not draft-published: say "Ada points north toward /drafts. Open the unpublished WASM Bundle Roadmap draft, fix its broken [[redlink]], review backlinks, and publish it live.".
Instead of talking to Ada when the player is authenticated and the player is redlink-resolved and the player is not draft-published: say "Ada checks the new page and its backlinks. Head back to WASM Bundle Roadmap in /drafts and mark it published to finish the edition.".
Instead of talking to Ada when the player is authenticated and the player is not redlink-resolved and the player is draft-published: say "Ada notes WASM Bundle Roadmap is live, though a [[redlink]] inside it still needs a matching page. Create that page to wire up backlinks.".
Instead of talking to Ada when the player is authenticated and the player is redlink-resolved and the player is draft-published: say "Ada nods in approval. The redlink is resolved, backlinks are wired, and WASM Bundle Roadmap is published live; create, edit, or delete Posts and WikiPages freely.".
Carry out creating a Post: create a Post and say "Published a new Post to the editorial desk.".
Carry out creating a WikiPage: create a WikiPage and say "Added a new WikiPage to the archive.".
Carry out updating a Post: record revision and say "Saved new revision of [title of target].".
Carry out updating a WikiPage: record revision and say "Saved new revision of [title of target].".
Carry out deleting a Post: delete target and say "Removed Post from the site.".
Carry out deleting a WikiPage: delete target and say "Removed WikiPage from the archive.".
Report examining a Post: say "Post schema verified (title, slug, body, published).".
Report creating a content when the player is authenticated and the player is not redlink-resolved: set redlink-resolved to true.
Report updating WASM Roadmap Draft when target's published is true and the player is not draft-published: set draft-published to true.
Report updating WASM Roadmap Draft when target's published is false and the player is draft-published: set draft-published to false.
