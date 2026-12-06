# Audio Review Script: Mobile UX and Wiki Workflows

Here is a direct, critical review of how Leisure Suit Laravel feels on a mobile phone right now, whether left and right horizontal scrolling makes sense, and why both Browse Site and Adventure mode currently fall short when used as a wiki.

## The Big Picture

Underneath the surface, the architecture is solid. One unified world specification drives the interactive game, the site browser, the live studio, and the offline Progressive Web App sync engine. However, actually opening the app on a phone reveals two major problems. First, the user interface spends roughly half of the screen on header controls before any content begins. Second, the wiki experience feels bolted on rather than designed for reading, searching, writing, or linking ideas.

## One: What Happens on a Phone Screen

Picture opening the app on a typical phone at 390 by 844 pixels. Even after collapsing the audio bar and secondary details drawer behind toggle buttons, the top of the page still stacks five or six rows of interface elements. You get the audio bar toggle, the app title and subtitle, the world dropdown with a line of helper text beneath it, the graphics mode dropdown, three wrapped mode buttons that split across two lines, the map button, the passkey notice, the online sync badge, and the details button.

Together, those bars consume about 460 pixels, or more than half of the vertical screen, before the stage or article even starts. Meanwhile, on the canvas itself, mobile CSS hides non-exit hotspot labels until you tap or focus them, leaving unlabeled dashed boxes sitting over dark artwork. On published sites served by the Edge worker, visitors face a six-control audio strip and five developer-heavy links, including JSON snapshots and MCP endpoints, sitting directly on top of the wiki articles.

## Two: Should You Be Able to Scroll Left and Right Between Modes

Yes, moving between views by swiping left and right directly addresses this clutter, provided you separate two kinds of horizontal movement.

First, switching between the three top-level peer modes—Wiki, Adventure, and Build Studio—should move out of the wrapped top header into a single-row bottom tab bar, backed by a full-width horizontal scroll-snap track. Swiping left or right moves smoothly between the stage, the wiki, and the studio while keeping non-visible panes inert so screen readers and keyboard focus never wander off-screen. With the world switcher, graphics selector, audio bar, and tracker tucked into a compact top overflow menu, the top bar shrinks to roughly 52 pixels. That frees up nearly 87 percent of the phone screen for actual content.

Second, do not put a second horizontal swipe carousel inside the wiki itself, or nested swipe gestures will fight each other. Inside the wiki, opening an article from an index or following a double-bracket link should push a real browser history entry so both an explicit Back button and standard navigation work naturally. Any horizontal code blocks or volume sliders must isolate their touch gestures so scrolling code never flips the whole app to another mode.

## Three: Why Browse Site Does Not Feel Like a Wiki

Right now, Browse Site feels like a dark database inspection tool rather than a wiki.

First, every entry in the directory dumps raw, unrendered Markdown directly onto the card. Users immediately see literal hash signs for headings and raw double-bracket link syntax rendered as plain text. Each card also carries monospace slug lines, raw internal entity IDs, and cross-mode buttons labeled Inspect in Adventure and Edit in Wizard.

Second, Browse Site defaults to showing only the records in your current adventure room. In the LSL Blog and Wiki world, you start in Editorial Desk, which holds two blog posts and zero wiki pages, because the wiki pages live east in Wiki Archive. A visitor opening Browse Site sees no wiki pages at all unless they switch to All site records or scroll past every card to find the sitemap at the bottom of a phone screen.

Third, there is no New Page button anywhere in Browse Site. If a route has no articles, a message tells you to leave and open Wizard. If you click an unresolved red wiki link inside an article, the app immediately ejects you out of Browse Site into the developer Wizard, dropping you at the top of starter templates, passkey settings, and a raw code editor more than a thousand pixels above the create form. Opening an article also leaves the full search panel sitting at the top and never updates browser history, so hitting Back on your phone exits the site instead of returning to the previous article.

## Four: Why Adventure Mode Feels Pointless for a Wiki

Trying to read, add, edit, or search a wiki inside Adventure mode creates friction at every step.

First, look at adding text. Tapping the Create button in the verb grid does not let you create anything inside the adventure; it silently ejects you to the Wizard tab. Typing create in the text parser requires undocumented quote syntax and fails unless you already unlocked the Author Badge.

Second, look at editing text. If you tap Edit on a post before unlocking the Author Badge, the reader modal opens the full edit form anyway, lets you finish typing a revision, and then rejects the save with an HTTP 401 unauthorized error—without offering any button inside the dialog to unlock the badge. Clicking a red wiki link inside the modal just tells you to go to the Wizard.

Third, look at searching. On the Blog and Wiki world, the Search verb does not even appear in the verb grid because the world rules do not declare a search handler. Typing search into the text parser prints plain text lines into the transcript panel, which sits below the controls on a phone and offers zero clickable links to open the pages it finds. And once a room has more than six articles, the stage sweeps the rest into an unsearchable Archive Shelf popup list.

At a deeper level, the adventure metaphor for a wiki currently lacks a real game loop: unlocking one badge and walking across three empty rooms adds friction to writing without giving the player a meaningful story or puzzle.

## Five: What to Fix Next

A clean path forward breaks into three straightforward priorities.

Priority zero is making the wiki genuinely usable today. Strip raw Markdown and internal IDs from Browse directory cards and show clean plain-text excerpts. Default Blog and Wiki to an All Pages directory with category pills. Put a prominent New Page button and an inline red-link creation sheet directly inside Browse so users never get kicked into the Wizard. Turn on the Search verb across content worlds with a clickable in-world catalog dialog, add a one-tap Unlock Author Badge button inside unauthorized edit dialogs so edits are never lost, and push browser history entries when opening wiki articles.

Priority one is the mobile shell. Shrink the top header to one compact row with the title, quick search, and an overflow menu, then move mode switching to a pinned bottom tab bar synchronized with horizontal scroll-snap swiping.

Priority two is cohesion. Default knowledge worlds like the Blog and Wiki to Wiki mode when opened while keeping one-swipe access to Adventure, add live filtering to Edge published pages, and turn the Adventure side of a wiki into an optional guided contributor tour led by Ada rather than an obstacle course.
