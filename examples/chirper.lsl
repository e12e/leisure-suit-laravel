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
The description of The Chirp Directory is "Chirper routes: /chirps (Chirp Feed) and /authors (Authors Directory, east). Portal links: [Lefty's CRUD Bar](lsl://world/leftys-bar/bar), [Blog & Wiki](lsl://world/blog-wiki/site), [Tiny LinkedIn](lsl://world/tiny-linkedin/lobby), and [RSS Reader](lsl://world/rss-reader/inbox).".
The hotspot of The Chirp Directory is at 14, 52 size 14 by 14.

Lighter Fluid is a thing in Chirp Feed.
The description of Lighter Fluid is "A brass flask of Lefty's Lighter Fluid returning to [Lefty's CRUD Bar](lsl://world/leftys-bar/bar).".
The hotspot of Lighter Fluid is at 44, 74 size 10 by 12.

The Login Pass is a thing in Chirp Feed.
The description of The Login Pass is "Session keycard unlocking chirp creation and author-owned edits or deletions.".
The hotspot of The Login Pass is at 68, 74 size 12 by 10.

Ada is an Author in Chirp Feed with name "Ada Lovelace" and email "ada@example.org" and handle "ada".
The description of Ada is "Founding member curating the public microblog feed.".
The hotspot of Ada is at 44, 34 size 16 by 30.

Taylor is an Author in Authors Directory with name "Taylor Otwell" and email "taylor@example.org" and handle "taylor".
The description of Taylor is "Framework author reviewing Chirper policies and Eloquent relations.".
The hotspot of Taylor is at 38, 36 size 16 by 30.

Hello Chirper is a Chirp in Chirp Feed with title "Hello Chirper" and slug "hello-chirper" and message "## First Chirp\n\nWelcome to Chirper built with `#lang lsl`.\n\nSee [[policy-guards-note|Policy Guards Note]] or jump to [Lefty's CRUD Bar](lsl://world/leftys-bar/bar), [Blog & Wiki](lsl://world/blog-wiki/site), [Tiny LinkedIn](lsl://world/tiny-linkedin/lobby), and [RSS Reader](lsl://world/rss-reader/inbox)." and posted-on "2026-01-20".
The description of Hello Chirper is "Pinned welcome chirp introducing the timeline. Portals: [Lefty's CRUD Bar](lsl://world/leftys-bar/bar), [Blog & Wiki](lsl://world/blog-wiki/site).".
The hotspot of Hello Chirper is at 16, 18 size 14 by 14.

Policy Guards Note is a Chirp in Chirp Feed with title "Policy Guards Note" and slug "policy-guards-note" and message "## Author Policies\n\nUsing `when the player is not owner` enforces Laravel-style `403` ownership checks alongside [[hello-chirper|Hello Chirper]]." and posted-on "2026-01-21".
The description of Policy Guards Note is "Short engineering note documenting 403 ownership rules.".
The hotspot of Policy Guards Note is at 66, 44 size 14 by 14.

# Player Initial State
The player starts in Chirp Feed.
The player starts not authenticated.

# Rulebooks (Before / Check / Instead / Carry out / Report)
Before creating an Author when the player is not authenticated: refuse 401 with "Login Pass required to create an author profile.".
Before updating an Author when the player is not authenticated: refuse 401 with "Login Pass required to edit an author profile.".
Before updating an Author when the player is authenticated and the player is not owner and the player is not admin: refuse 403 with "Only the Author owner can edit this profile.".
Before deleting an Author when the player is not authenticated: refuse 401 with "Login Pass required to delete an author profile.".
Before deleting an Author when the player is authenticated and the player is not owner and the player is not admin: refuse 403 with "Only the Author owner can delete this profile.".
Before creating a Chirp when the player is not authenticated: refuse 401 with "Login Pass required to post a chirp.".
Before updating a Chirp when the player is not authenticated: refuse 401 with "Login Pass required to edit a chirp.".
Before updating a Chirp when the player is authenticated and the player is not owner and the player is not admin: refuse 403 with "Only the Chirp author can edit this chirp.".
Before deleting a Chirp when the player is not authenticated: refuse 401 with "Login Pass required to delete a chirp.".
Before deleting a Chirp when the player is authenticated and the player is not owner and the player is not admin: refuse 403 with "Only the Chirp author can delete this chirp.".
Instead of using The Login Pass when the player is not authenticated: set authenticated to true and say "You tap The Login Pass. You can now post chirps and manage records you own.".
Instead of using The Login Pass when the player is authenticated: say "Your Login Pass is already active. You can post chirps and manage records you own.".
Instead of using Lighter Fluid: teleport to world "leftys-bar" at "/bar" and say "You flick a spark over Lighter Fluid and step back into Lefty's Bar.".
Instead of using The Chirp Directory: say "Chirper routes: /chirps (Chirp Feed) and /authors (Authors Directory, east).".
Instead of talking to Ada when the player is not authenticated: say "Ada looks up from the timeline. Take and use The Login Pass before posting a new chirp.".
Instead of talking to Ada when the player is authenticated: say "Ada reads the timeline. Post a new chirp in /chirps or visit /authors to inspect profiles.".
Carry out creating a Chirp: create a Chirp and say "Posted new Chirp to the timeline.".
Carry out updating a Chirp: record revision and say "Saved revision of [title of target].".
Carry out deleting a Chirp: delete target and say "Deleted Chirp from the timeline.".
Report creating a Chirp: say "Notification queued for followers of the timeline.".
Report examining a Chirp: say "Chirp verified (title, slug, message, posted-on).".
