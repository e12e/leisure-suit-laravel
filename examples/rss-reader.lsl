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
The description of The Feed Index is "Reader routes: /inbox (Inbox Desk), /feeds (Subscriptions Shelf, east), and /saved (Saved Vault, north, Reader Pass required). Portal links: [Lefty's CRUD Bar](lsl://world/leftys-bar/bar), [Blog & Wiki](lsl://world/blog-wiki/site), [Tiny LinkedIn](lsl://world/tiny-linkedin/lobby), and [Chirper](lsl://world/chirper/chirps).".
The hotspot of The Feed Index is at 14, 52 size 14 by 14.

Lighter Fluid is a thing in Inbox Desk.
The description of Lighter Fluid is "A tin of Lefty's Lighter Fluid returning to [Lefty's CRUD Bar](lsl://world/leftys-bar/bar).".
The hotspot of Lighter Fluid is at 44, 74 size 10 by 12.

The Reader Pass is a thing in Inbox Desk.
The description of The Reader Pass is "A brass subscriber keycard unlocking feed subscriptions, article triage, and /saved vault access.".
The hotspot of The Reader Pass is at 68, 74 size 12 by 10.

Mina is a person in Inbox Desk.
The description of Mina is "The wire desk curator sorting incoming Atom and RSS dispatches by topic.".
The hotspot of Mina is at 44, 34 size 16 by 30.

Racket Release Dispatch is an Article in Inbox Desk with title "Racket Release Dispatch" and slug "racket-release-dispatch" and link "https://blog.racket-lang.org/2026/01/racket-release.html" and body "## Portable Dispatches\n\nNotes on compiling `#lang lsl` modules to native Racket CS and ES6 JavaScript.\n\n- Compare [[local-first-syndication|Local-First Syndication]]\n- Architecture: [[feed-architecture-notes|Feed Architecture Notes]]\n- Portals: [Lefty's CRUD Bar](lsl://world/leftys-bar/bar) | [Blog & Wiki](lsl://world/blog-wiki/site) | [Tiny LinkedIn](lsl://world/tiny-linkedin/lobby) | [Chirper](lsl://world/chirper/chirps)" and published-on "2026-01-15" and read false and starred false.
The description of Racket Release Dispatch is "Unread syndicated post summarizing portable compiler milestones.".
The hotspot of Racket Release Dispatch is at 16, 18 size 14 by 14.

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
The hotspot of OPML Import Guide is at 44, 70 size 14 by 14.

Feed Architecture Notes is an Article in Saved Vault with title "Feed Architecture Notes" and slug "feed-architecture-notes" and link "https://example.org/rss-architecture" and body "## Saved Clipping\n\nModel feeds as `Feed` records and dispatches as `Article` content nodes linked by `FeedItem`.\n\nCross-references: [[local-first-syndication|Local-First Syndication]] | [[opml-import-guide|OPML Import Guide]]." and published-on "2026-01-10" and read true and starred true.
The description of Feed Architecture Notes is "Starred clipping stored inside Saved Vault.".
The hotspot of Feed Architecture Notes is at 42, 48 size 18 by 16.

# Player Initial State
The player starts in Inbox Desk.
The player starts not authenticated.

# Rulebooks (Before / Check / Instead / Carry out / Report)
Before creating a Feed when the player is not authenticated: refuse 401 with "Reader Pass required to add feeds.".
Before updating a Feed when the player is not authenticated: refuse 401 with "Reader Pass required to update feeds.".
Before updating a Feed when the player is authenticated and the player is not owner and the player is not admin: refuse 403 with "Only the Feed owner can update this feed.".
Before deleting a Feed when the player is not authenticated: refuse 401 with "Reader Pass required to unsubscribe from feeds.".
Before deleting a Feed when the player is authenticated and the player is not owner and the player is not admin: refuse 403 with "Only the Feed owner can delete this feed.".
Before creating an Article when the player is not authenticated: refuse 401 with "Reader Pass required to ingest articles.".
Before updating an Article when the player is not authenticated: refuse 401 with "Reader Pass required to mark or edit articles.".
Before updating an Article when the player is authenticated and the player is not owner and the player is not admin: refuse 403 with "Only the Article owner can edit this article.".
Before deleting an Article when the player is not authenticated: refuse 401 with "Reader Pass required to archive or delete articles.".
Before deleting an Article when the player is authenticated and the player is not owner and the player is not admin: refuse 403 with "Only the Article owner can delete this article.".
Check entering Saved Vault when the player is not authenticated: refuse 401 with "Saved Vault is restricted to authenticated readers. Use The Reader Pass first.".
Instead of using The Reader Pass when the player is not authenticated: set authenticated to true and say "You tap The Reader Pass. Feed subscriptions, article triage, and /saved vault access are now unlocked.".
Instead of using The Reader Pass when the player is authenticated: say "Your Reader Pass is already active. Feed subscriptions, article triage, and /saved vault access are unlocked.".
Instead of using Lighter Fluid: teleport to world "leftys-bar" at "/bar" and say "You tip a splash of Lighter Fluid beside the ticker tape and step back into Lefty's Bar.".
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
