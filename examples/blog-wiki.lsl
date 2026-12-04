#lang lsl

Title is "LSL Blog & Wiki".
Intro is "Welcome to the LSL Blog & Wiki. Explore /site, /wiki, and /drafts, consult The Table-of-Contents, and tap The Author Badge to unlock publishing.".

# Domain Models & Properties
A Post is a kind of thing.
A Post has a text called title and a text called slug and a text called body and a boolean called published.

A WikiPage is a kind of thing.
A WikiPage has a text called title and a text called slug and a text called body and a boolean called published.

# Rooms & Routes
Editorial Desk is a room at "/site".
The description of Editorial Desk is "A sunlit publishing workbench hosting live blog dispatches, editorial proofs, and site navigation.".
The backdrop of Editorial Desk is "site.svg".

Wiki Archive is a room at "/wiki".
Wiki Archive is east of Editorial Desk.
The description of Wiki Archive is "A neatly indexed reference shelf storing evergreen documentation and architecture notes.".
The backdrop of Wiki Archive is "wiki.svg".

Drafts Archive is a room at "/drafts".
Drafts Archive is north of Editorial Desk.
The description of Drafts Archive is "A quiet staging vault for unpublished article drafts, open only to authenticated authors.".
The backdrop of Drafts Archive is "drafts.svg".

# Initial Things & Hotspots
The Table-of-Contents is a thing in Editorial Desk.
The description of The Table-of-Contents is "Directory index: /site (Editorial Desk), /wiki (Wiki Archive, east), and /drafts (Drafts Archive, north, Author Badge required).".
The hotspot of The Table-of-Contents is at 14, 52 size 14 by 14.

The Author Badge is a thing in Editorial Desk.
The description of The Author Badge is "A brass press badge granting editorial write access to posts, wiki pages, and unpublished drafts.".
The hotspot of The Author Badge is at 74, 72 size 12 by 10.

Ada is a person in Editorial Desk.
The description of Ada is "The managing editor reviewing galleys beside the press desk.".
The hotspot of Ada is at 44, 34 size 16 by 30.

Racket Dispatch is a Post in Editorial Desk with title "Hello Racket World" and slug "hello-racket-world" and body "Compiling interactive worlds from #lang lsl into native Racket and browser JavaScript." and published true.
The description of Racket Dispatch is "Lead blog post introducing the portable #lang lsl publishing pipeline.".
The hotspot of Racket Dispatch is at 18, 30 size 14 by 14.

Compiler Notes is a Post in Editorial Desk with title "Portable Compiler Notes" and slug "portable-compiler-notes" and body "Zero-dependency IR structs shared cleanly between Racket CS and RacketScript." and published true.
The description of Compiler Notes is "Technical dispatch covering compiler portability and ES6 codegen.".
The hotspot of Compiler Notes is at 66, 44 size 14 by 14.

Rulebook Reference is a WikiPage in Wiki Archive with title "Rulebook Lifecycle Reference" and slug "rulebook-lifecycle" and body "Five ordered phases: Before, Check, Instead, Carry out, and Report." and published true.
The description of Rulebook Reference is "Evergreen wiki page documenting the five-phase rulebook pipeline.".
The hotspot of Rulebook Reference is at 22, 46 size 16 by 16.

Routing Guide is a WikiPage in Wiki Archive with title "Filesystem Routing Guide" and slug "routing-guide" and body "Every room binds a route such as /site, /wiki, or /drafts for REST dispatch." and published true.
The description of Routing Guide is "Evergreen wiki page explaining room routes and kind endpoints.".
The hotspot of Routing Guide is at 58, 46 size 16 by 16.

WASM Roadmap Draft is a Post in Drafts Archive with title "WASM Bundle Roadmap" and slug "wasm-bundle-roadmap" and body "Unpublished draft outlining future WebAssembly packaging targets." and published false.
The description of WASM Roadmap Draft is "An unpublished manuscript stored safely inside Drafts Archive.".
The hotspot of WASM Roadmap Draft is at 42, 48 size 18 by 16.

# Player Initial State
The player starts in Editorial Desk.
The player starts not authenticated.

# Rulebooks (Before / Check / Instead / Carry out / Report)
Before creating a Post when the player is not authenticated: refuse 401 with "Author badge required to publish posts.".
Before deleting a Post when the player is not authenticated: refuse 401 with "Author badge required to delete posts.".
Before creating a WikiPage when the player is not authenticated: refuse 401 with "Author badge required to create wiki pages.".
Before deleting a WikiPage when the player is not authenticated: refuse 401 with "Author badge required to delete wiki pages.".
Check entering Drafts Archive when the player is not authenticated: refuse 401 with "Drafts archive is restricted to authenticated authors.".
Instead of using The Author Badge: set authenticated to true and say "You tap your Author Badge. Publishing, editing, and Drafts Archive access are now unlocked.".
Instead of using The Table-of-Contents: say "Site map: /site (Editorial Desk), /wiki (Wiki Archive, east), /drafts (Drafts Archive, north, Author Badge required).".
Instead of talking to Ada when the player is not authenticated: say "Ada glances over the proofs. Grab and use The Author Badge before creating or deleting posts.".
Instead of talking to Ada when the player is authenticated: say "Ada nods. Your Author Badge is active; create or delete Posts and WikiPages freely.".
Carry out creating a Post: create a Post and say "Published a new Post to the editorial desk.".
Carry out creating a WikiPage: create a WikiPage and say "Added a new WikiPage to the archive.".
Carry out deleting a Post: delete target and say "Removed Post from the site.".
Carry out deleting a WikiPage: delete target and say "Removed WikiPage from the archive.".
Report examining a Post: say "Post schema verified (title, slug, body, published).".
