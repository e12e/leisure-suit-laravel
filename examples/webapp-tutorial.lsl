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

Hello Workshop is a Post in Workshop Desk with title "Building a Blog, Wiki & RSS Feed" and slug "hello-workshop" and body "## Workshop Lesson\n\nEvery `#lang lsl` room maps to a REST route, every `Post` or `WikiPage` feeds `/feed.xml`, and `Comment` records attach by `target-slug`.\n\n- Review [[feed-architecture|RSS 2.0 Feed Architecture]]\n- Read [[comment-moderation|Comment Thread Policies]]\n- Test live syndication in [RSS Reader](lsl://world/rss-reader/inbox)." and published true.
The description of Hello Workshop is "Starter workshop blog dispatch explaining routes, comments, and /feed.xml.".
The hotspot of Hello Workshop is at 14, 22 size 14 by 14.

Starter Comment is a Comment in Workshop Desk with author "Grace" and target-slug "hello-workshop" and body "Welcome to the thread. Switch to Web mode, open this post, and post a reply below." and published true.
The description of Starter Comment is "A seeded sample reply on hello-workshop showing target-slug thread matching.".

Feed Architecture is a WikiPage in Wiki Stack with title "RSS 2.0 Feed Architecture" and slug "feed-architecture" and body "## How `/feed.xml` Works\n\nPublished `Post` and `WikiPage` items serialize cleanly into `<rss version=\"2.0\">` at `/feed.xml` (or `/u/<handle>/<slug>/feed.xml` on Edge).\n\nUnpublished drafts and `Comment` replies stay out of the main article feed.\n\nBack to [[hello-workshop|Building a Blog, Wiki & RSS Feed]]." and published true.
The description of Feed Architecture is "Evergreen wiki guide covering RSS 2.0 generation and draft filtering.".
The hotspot of Feed Architecture is at 26, 42 size 16 by 16.

Comment Moderation Note is a WikiPage in Wiki Stack with title "Comment Thread Policies" and slug "comment-moderation" and body "## Allowing Public Comments Safely\n\nDeclare `A Comment is a kind of content` with `author`, `target-slug`, `body`, and `published`, then set `Allow anyone to create Comment.` with rate-limited Edge POST `/api/sites/public/<handle>/<slug>/comment`." and published true.
The description of Comment Moderation Note is "Wiki note explaining how LSL policy rules govern comment submissions.".
The hotspot of Comment Moderation Note is at 60, 42 size 16 by 16.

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
