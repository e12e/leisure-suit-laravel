#lang lsl

Title is "Lefty's CRUD Bar".
Subtitle is "Sierra AGI/SCI + RESTful CRUD Adventure".
Intro is "Welcome to Lefty's CRUD Bar, the Narnia-style Wood between the Worlds tavern hub. Find your ID card in the back alley, flash it to unlock the bar tab and VIP Lounge, or sip a themed portal drink to leap straight into another world.".
Splash is "welcome-splash" showing once.
Default mode is "adventure".
Default scope is "room".
Theme is "sci".
Map title is "Bar Map".
Soundtrack is "concorde-first-class".
Status shows Guest and Drink.

# Domain Models & Properties
A Drink is a kind of thing.
A Drink has a text called name and a number called price.

A Guest is a kind of person.
A Guest has a text called name and a boolean called vip.

A scenery has a text called poster.
A scenery has a text called poster-gallery.

A WelcomeNote is a kind of thing.
A WelcomeNote has a text called title and a unique slug called slug and a text called screenshots and a markdown called body.

# Relations
Tab relates one Guest to various Drinks.

# Rooms & Routes
Leftys Bar is a room at "/bar".
The description of Leftys Bar is "A dim mahogany bar lit by amber neon. Lefty polishes glasses behind the counter while Larry waits by the brass rail, and the chrome shortwave radio on the shelf crackles with a 1984 UK Acornsoft Order of Elite winner bulletin.".
The backdrop of Leftys Bar is "bar.svg".
The soundtrack of Leftys Bar is "concorde-first-class".
The visual prompt of Leftys Bar is "Dim mahogany 1980s lounge bar lit by warm amber neon and brass rails, pixel art adventure scene.".
The exit north of Leftys Bar is at 70, 1 size 14 by 12.
The exit east of Leftys Bar is at 86, 50 size 12 by 24.

The Back Alley is a room at "/alley".
The Back Alley is east of Leftys Bar.
The description of The Back Alley is "A damp brick alley behind Lefty's Bar. Rain glistens beside a dented dumpster and the glowing bar door to the west, while an iron fire escape across the alley leads up to Larry's second-floor attic office. Pick up your laminated ID card by the curb, then step west into Lefty's Bar or climb up to Larry's Office.".
The backdrop of The Back Alley is "alley.svg".
The soundtrack of The Back Alley is "mach2-midnight".
The visual prompt of The Back Alley is "Rain-slick brick alley behind a neon tavern at midnight with dumpster and glowing doorway, pixel art adventure scene.".
The exit west of The Back Alley is at 3, 32 size 11 by 46.
The exit up of The Back Alley is at 84, 4 size 13 by 22.

Larrys Office is a room at "/office".
Larrys Office is up of The Back Alley.
The description of Larrys Office is "Larry's second-floor attic office across the alley, carved out of a disused floppy-software distribution loft. A faded signboard reads 'Floppies\"R\"us — We will distribute it for you wholesale.' above crates of 3.5-inch diskettes and Larry's self-hosting, Cloudflare vault, admin telemetry, and voiceover desks.".
The backdrop of Larrys Office is "flopperus.svg".
The soundtrack of Larrys Office is "pina-colada-cove".
The visual prompt of Larrys Office is "Dusty 1990s second-floor attic office over a neon alley with Floppies\"R\"us floppy distribution signboard, duplicator tower, and glowing self-hosting and Cloudflare admin terminals, pixel art adventure scene.".
The exit down of Larrys Office is at 4, 68 size 13 by 22.

The VIP Lounge is a room at "/vip".
The VIP Lounge is north of Leftys Bar.
The description of The VIP Lounge is "A velvet-draped mezzanine overlooking the bar, reserved for authenticated patrons.".
The backdrop of The VIP Lounge is "vip.svg".
The soundtrack of The VIP Lounge is "mach2-midnight".
The visual prompt of The VIP Lounge is "Velvet-draped upstairs mezzanine lounge with brass lamps and leather ledger table, pixel art adventure scene.".
The exit south of The VIP Lounge is at 42, 84 size 16 by 14.

# Initial Things & Sierra Hotspots
The ID Card is a thing in The Back Alley.
The description of The ID Card is "A laminated patron badge with a scuffed barcode.".
The hotspot of The ID Card is at 72, 78 size 14 by 12.

The Dumpster is a scenery in The Back Alley.
The description of The Dumpster is "A rusted steel dumpster smelling faintly of stale hops and discarded OS/2 Warp install floppies.".
The hotspot of The Dumpster is at 16, 48 size 26 by 34.

The Bar Map is a map in The Back Alley.
The description of The Bar Map is "A hand-inked floorplan of Lefty's Narnia portal hub: /alley (The Back Alley, east), /office (Larry's Office — former Floppies\"R\"us attic, up across the alley), /bar (Leftys Bar, center hub), and /vip (The VIP Lounge, north upstairs behind the velvet rope). Web portals: [Oregon Trail](lsl://world/oregon-trail/independence), [Where is Larry — Paris](lsl://world/where-is-larry/paris), [Where is Larry — Prague](lsl://world/where-is-larry/prague), [Where is Larry — Oslo](lsl://world/where-is-larry/oslo), [Blog & Wiki](lsl://world/blog-wiki/site), [Web App Workshop](lsl://world/webapp-tutorial/blog), [Tiny LinkedIn](lsl://world/tiny-linkedin/lobby), [Chirper](lsl://world/chirper/chirps), [RSS Reader](lsl://world/rss-reader/inbox), [Client Homepage](lsl://world/client-homepage/studio), [NextStar For Workgroups](lsl://world/nsfw-catalog/catalog), and [Corporate Wiki](lsl://world/corporate-wiki/).".
The hotspot of The Bar Map is at 78, 38 size 12 by 16.

OS2 Warp Ad is a scenery in The Back Alley with poster "./assets/posters/os2-warp-ad.webp".
The description of OS2 Warp Ad is "A rain-streaked wheatpaste poster displaying IBM's genuine 1994 OS/2 Warp 3 box art designed by Paul Rand (OS/2 and IBM are trademarks/copyrights of International Business Machines Corporation; source: Wikimedia Commons File:OS-2_Warp_Version_3_box_art.svg, asset: ./assets/posters/os2-warp-ad.webp).".
The hotspot of OS2 Warp Ad is at 22, 14 size 20 by 16.

Thinking Machines Ad is a scenery in The Back Alley with poster "./assets/posters/thinking-machines-1.webp" and poster-gallery "./assets/posters/thinking-machines-1.webp,./assets/posters/thinking-machines-2.webp,./assets/posters/thinking-machines-3.webp".
The description of Thinking Machines Ad is "An AI-generated Connection Machine CM-1 tribute poster (not an original print): 'Some day we will build a thinking machine.' Archival brochure: https://www.computerhistory.org/brochures/doc-437295724ba41/ (asset: ./assets/posters/thinking-machines-1.webp).".
The hotspot of Thinking Machines Ad is at 60, 10 size 16 by 16.

PowerBuilder Hawker is a person in The Back Alley.
The description of PowerBuilder Hawker is "A shivering client-server veteran sitting beside the dumpster with boxed Sybase PowerBuilder 6.5 CDs, Windows for Workgroups 3.11 disks, and a hand-lettered sign.".
The hotspot of PowerBuilder Hawker is at 44, 46 size 12 by 30.

PowerBuilder Sign is a scenery in The Back Alley with poster "./assets/posters/powerbuilder-sign.webp" and poster-gallery "./assets/posters/powerbuilder-sign.webp,./assets/posters/powerbuilder-sign-back.webp".
The description of PowerBuilder Sign is "WILL TRADE GENUINE SYBASE POWERBUILDER 6.5 LICENSES FOR A WARM MEAL\n(No DataWindows were harmed in the making of this sign)\nPlease help: My legacy client-server app didn't survive Y2K, and SAP won't return my calls.".
The hotspot of PowerBuilder Sign is at 58, 58 size 12 by 14.

PowerBuilder License is a thing.
The description of PowerBuilder License is "A shrink-wrapped Sybase PowerBuilder 6.5 Enterprise certificate (Serial: PB65-DW95-1995-Y2K) with DataWindow runtime disks for OS/2 and Windows for Workgroups.".

Lefty is a person in Leftys Bar.
The description of Lefty is "The sharp-eyed bartender guarding both the taps and the VIP rope beside an OS/2 Warp cash register and a Windows for Workgroups jukebox.".
The hotspot of Lefty is at 46, 34 size 16 by 32.

Larry is a Guest in Leftys Bar with name "Larry" and vip false.
The description of Larry is "A regular patron in a white polyester suit waiting to open a bar tab.".
The hotspot of Larry is at 20, 44 size 12 by 30.

Lotus Seller is a person in Leftys Bar.
The description of Lotus Seller is "A trench-coated peddler hawking boxed Lotus 1-2-3 Release 5 and Lotus Notes licenses for OS/2 and Windows for Workgroups.".
The hotspot of Lotus Seller is at 4, 53 size 12 by 21.

Lotus License is a thing.
The description of Lotus License is "A boxed Lotus SmartSuite & Notes Release 4.5 multi-seat license (Serial: LOTUS-123R5-OS2-WFW) with 3.5-inch install floppies.".

Hot Soup is a thing.
The description of Hot Soup is "A steaming ceramic bowl of garlic-and-herb soup from Lefty's kitchen ($5).".

Lotus Notes Ad is a scenery in Leftys Bar with poster "./assets/posters/lotus-notes-ad.webp".
The description of Lotus Notes Ad is "A framed AI-generated Lotus Notes Release 4 tribute poster (not an original print): 'Client-Server Groupware for OS/2 Warp & Windows for Workgroups' (asset: ./assets/posters/lotus-notes-ad.webp).".
The hotspot of Lotus Notes Ad is at 71, 28 size 10 by 12.

Bar Terminal is a scenery in Leftys Bar.
The description of Bar Terminal is "A beige 1995 desktop workstation running OS/2 Warp Connect and a green-phosphor bar POS TTY.".
The hotspot of Bar Terminal is at 44, 80 size 10 by 12.

Bar Menu is a scenery in Leftys Bar.
The description of Bar Menu is "Chalkboard Flights — Web & Editorial: Editorial Espresso ($5 -> Blog & Wiki), Workshop Matcha ($6 -> Web App Workshop), Chirp Fizz ($8 -> Chirper), Syndication Stout ($10 -> RSS Reader), Client Cold Brew ($12 in VIP -> Client Homepage). Business & Enterprise: Rolodex Spritzer ($9 -> Tiny LinkedIn), Workgroup Coffee ($11 in VIP -> NextStar For Workgroups), Handbook Earl Grey ($8 in VIP -> Corporate Wiki). Adventure & Simulation: Frontier Whiskey ($7 -> Oregon Trail), Parisian Champagne ($17 -> Paris), Bohemian Absinthe ($15 -> Prague), Nordic Schnapps ($14 -> Oslo), Reserve Bourbon ($18 in VIP). Guest Taps: check the Guest Taps board for community-published worlds, and drink Lighter Fluid in any world to return.".
The hotspot of Bar Menu is at 4, 28 size 10 by 12.

Guest Taps is a scenery in Leftys Bar.
The description of Guest Taps is "A chalkboard tap rail reserved for community-published worlds and forks (fetched from /api/sites/public when connected to Edge; offline mode serves the 11 house world pours across the three flights).".
The hotspot of Guest Taps is at 86, 26 size 10 by 12.

Elite Status Radio is a scenery in Leftys Bar.
The description of Elite Status Radio is "A 1984 chrome shortwave radio on the bar shelf, its amber dial tuned to a late-night British computing programme broadcasting the Acornsoft Order of Elite winner bulletin.".
The hotspot of Elite Status Radio is at 0, 1 size 10 by 12.

House Ale is a Drink in Leftys Bar with name "House Ale" and price 6.
The description of House Ale is "A crisp amber pint drawn from the brass tap.".
The hotspot of House Ale is at 58, 56 size 8 by 12.

Velvet Martini is a Drink in Leftys Bar with name "Velvet Martini" and price 11.
The description of Velvet Martini is "A chilled gin martini garnished with a single olive.".
The hotspot of Velvet Martini is at 68, 55 size 8 by 12.

Frontier Whiskey is a Drink in Leftys Bar with name "Frontier Whiskey" and price 7.
The description of Frontier Whiskey is "Smoky rye poured for 1848 wagon trail departures. Portal: [Oregon Trail](lsl://world/oregon-trail/independence).".
The hotspot of Frontier Whiskey is at 14, 1 size 10 by 12.

Parisian Champagne is a Drink in Leftys Bar with name "Parisian Champagne" and price 17.
The description of Parisian Champagne is "Sparkling vintage Champagne bound for the Left Bank. Portal: [Paris Cafe](lsl://world/where-is-larry/paris).".
The hotspot of Parisian Champagne is at 28, 1 size 10 by 12.

Bohemian Absinthe is a Drink in Leftys Bar with name "Bohemian Absinthe" and price 15.
The description of Bohemian Absinthe is "Emerald wormwood Absinthe distilled for Old Town Prague. Portal: [Prague Old Town](lsl://world/where-is-larry/prague).".
The hotspot of Bohemian Absinthe is at 42, 1 size 10 by 12.

Nordic Schnapps is a Drink in Leftys Bar with name "Nordic Schnapps" and price 14.
The description of Nordic Schnapps is "Chilled aquavit Schnapps served beside Oslofjord timetables. Portal: [Oslo Fjord Lounge](lsl://world/where-is-larry/oslo).".
The hotspot of Nordic Schnapps is at 56, 1 size 10 by 12.

Workshop Matcha is a Drink in Leftys Bar with name "Workshop Matcha" and price 6.
The description of Workshop Matcha is "Ceremonial green matcha poured beside the live 12-chapter workshop handbook. Portal: [Web App Workshop](lsl://world/webapp-tutorial/blog).".
The hotspot of Workshop Matcha is at 86, 1 size 10 by 12.

Editorial Espresso is a Drink in Leftys Bar with name "Editorial Espresso" and price 5.
The description of Editorial Espresso is "Double-shot ink-black espresso for late-night galley proofs. Portal: [Blog & Wiki](lsl://world/blog-wiki/site).".
The hotspot of Editorial Espresso is at 2, 86 size 9 by 12.

Rolodex Spritzer is a Drink in Leftys Bar with name "Rolodex Spritzer" and price 9.
The description of Rolodex Spritzer is "Effervescent atrium tonic served with embossed business cards. Portal: [Tiny LinkedIn](lsl://world/tiny-linkedin/lobby).".
The hotspot of Rolodex Spritzer is at 16, 86 size 9 by 12.

Chirp Fizz is a Drink in Leftys Bar with name "Chirp Fizz" and price 8.
The description of Chirp Fizz is "Cyan soda fizzing like an active microblog timeline. Portal: [Chirper](lsl://world/chirper/chirps).".
The hotspot of Chirp Fizz is at 30, 86 size 9 by 12.

Syndication Stout is a Drink in Leftys Bar with name "Syndication Stout" and price 10.
The description of Syndication Stout is "Dark barrel stout brewed for RSS feed curators. Portal: [RSS Reader](lsl://world/rss-reader/inbox).".
The hotspot of Syndication Stout is at 87, 86 size 9 by 12.

The Velvet Ledger is a thing in The VIP Lounge.
The description of The Velvet Ledger is "An embossed leather ledger recording every high-roller order.".
The hotspot of The Velvet Ledger is at 52, 54 size 18 by 16.

Reserve Bourbon is a Drink in The VIP Lounge with name "Reserve Bourbon" and price 18.
The description of Reserve Bourbon is "Small-batch barrel-proof bourbon poured over hand-carved ice.".
The hotspot of Reserve Bourbon is at 32, 50 size 10 by 14.

Client Cold Brew is a Drink in The VIP Lounge with name "Client Cold Brew" and price 12.
The description of Client Cold Brew is "Velvet-smooth nitro cold brew served beside Northwind Studio client briefs. Portal: [Client Homepage](lsl://world/client-homepage/studio).".
The hotspot of Client Cold Brew is at 16, 24 size 10 by 12.

Workgroup Coffee is a Drink in The VIP Lounge with name "Workgroup Coffee" and price 11.
The description of Workgroup Coffee is "Heavy-roast shop-floor coffee brewed beside 1,024 industrial supply SKUs. Portal: [NextStar For Workgroups](lsl://world/nsfw-catalog/catalog).".
The hotspot of Workgroup Coffee is at 12, 52 size 10 by 12.

Handbook Earl Grey is a Drink in The VIP Lounge with name "Handbook Earl Grey" and price 8.
The description of Handbook Earl Grey is "Bergamot-scented Earl Grey poured for architecture decisions and on-call runbooks. Portal: [Corporate Wiki](lsl://world/corporate-wiki/).".
The hotspot of Handbook Earl Grey is at 76, 52 size 10 by 12.

OS2 Neon Billboard is a scenery in The VIP Lounge with poster "./assets/posters/os2-neon-billboard.webp".
The description of OS2 Neon Billboard is "A buzzing cobalt-blue neon sign above the mezzanine advertising IBM OS/2 Warp Connect and Lotus SmartSuite for networked workgroups (AI-generated tribute art, asset: ./assets/posters/os2-neon-billboard.webp).".
The hotspot of OS2 Neon Billboard is at 68, 24 size 16 by 14.

Floppies R Us Sign is a scenery in Larrys Office with poster "./assets/posters/flopperus-sign.webp".
The description of Floppies R Us Sign is "A faded wooden signboard from this attic's former life as a bulk floppy-diskette duplication house: 'Floppies\"R\"us — We will distribute it for you wholesale.'.".
The hotspot of Floppies R Us Sign is at 10, 8 size 24 by 22.

Self Host Desk is a scenery in Larrys Office.
The description of Self Host Desk is "Larry's self-hosting desk labeled 'I want to self-host.' Use it to open the Publish & Self-Hosting workbench (Cloudflare Pages, GitHub Pages, Neocities, or downloadable static ZIP).".
The hotspot of Self Host Desk is at 24, 52 size 16 by 24.

Cloudflare Vault Safe is a scenery in Larrys Office.
The description of Cloudflare Vault Safe is "A passkey-bound desktop key vault stenciled: 'Insert your secret key in order to set up your own self-hosting on Cloudflare.' Use it to store your Cloudflare Pages API token, Account ID, and Project Name.".
The hotspot of Cloudflare Vault Safe is at 48, 48 size 16 by 24.

Admin Telemetry Console is a scenery in Larrys Office.
The description of Admin Telemetry Console is "Larry's admin terminal wired to account passkeys, MCP API tokens, and edge observability metrics and request logs.".
The hotspot of Admin Telemetry Console is at 72, 48 size 16 by 24.

Voiceover Tape Deck is a scenery in Larrys Office.
The description of Voiceover Tape Deck is "A studio cassette and browser audio deck wired to a desk mic so you can record and save your own voiceovers directly inside the app.".
The hotspot of Voiceover Tape Deck is at 54, 12 size 16 by 22.

Floppy Duplicator Tower is a scenery in Larrys Office.
The description of Floppy Duplicator Tower is "A disused seven-bay 3.5-inch floppy diskette duplicator tower beside shrink-wrap rolls and teal mailer crates from Floppies\"R\"us's wholesale software distribution era.".
The hotspot of Floppy Duplicator Tower is at 80, 12 size 15 by 22.

Workbench Desk is a scenery in Larrys Office.
The description of Workbench Desk is "Larry's creative authoring workstation wired to the 5-tab Diegetic Terminal and Card Spec editor (use Workbench Desk for Card Spec, or ask it about publish, media, or self-host).".
The hotspot of Workbench Desk is at 37, 12 size 14 by 22.

# Player Initial State
The player starts in The Back Alley.
The player starts not authenticated.
The cash of Player is 25.

Welcome Splash is a WelcomeNote with title "Leisure Suit Laravel — #lang lsl Showcase" and slug "welcome-splash" and screenshots "./assets/alley-plate.webp|Back Alley (SCI)\n./assets/bar-plate.webp|Lefty's CRUD Bar\n./assets/vip-plate.webp|VIP Lounge\n./assets/flopperus-plate.webp|Floppies\"R\"us Attic\n./assets/alley-noir-plate.webp|90s LA Noir Mode" and body "## 1979 IBM Authoring Meets 1990s Sierra Adventure\n\nWrite one declarative `#lang lsl` specification and run it simultaneously as a point-and-click game, a multi-route web application, and a live schema/source studio.\n\n- **Play the Hub:** [Enter Lefty's Alley](/alley) (find your ID card, enter Lefty's Bar, or sip a portal drink)\n- **Interactive Tutorial:** [Start Interactive Tutorial](?mode=tutorial) (6 hands-on lessons compiling `#lang lsl` live in browser)\n- **Explore Live Web Apps:** [NextStar 1,024-SKU Webshop](lsl://world/nsfw-catalog/catalog) · [Northwind Engineering Wiki](lsl://world/corporate-wiki/) · [LSL Blog & Wiki](lsl://world/blog-wiki/site) · [Northwind Studio](lsl://world/client-homepage/studio)\n- **Zero-JS SSR Benchmark & Sample Webshop:** **NextStar For Workgroups 3.11** is both a live zero-JS sample webshop ([Open /shop SSR Storefront](/shop)) and a `#lang lsl` benchmark competing favourably against `data-faster-go`, `datastar-js`, and `Remix 3` ([Benchmark Telemetry](/shop/analytics) · [Offline PWA View](lsl://world/nsfw-catalog/catalog))\n- **Build & Remix:** [Open Build / Fork Studio](?mode=wizard)".

# Vocabulary Synonyms
Understand "Whiskey" as Frontier Whiskey.
Understand "Champagne" as Parisian Champagne.
Understand "Absinthe" as Bohemian Absinthe.
Understand "Schnapps" as Nordic Schnapps.
Understand "Espresso" as Editorial Espresso.
Understand "Spritzer" as Rolodex Spritzer.
Understand "Fizz" as Chirp Fizz.
Understand "Stout" as Syndication Stout.
Understand "Matcha" as Workshop Matcha.
Understand "Cold Brew" as Client Cold Brew.
Understand "Coffee" as Workgroup Coffee.
Understand "Earl Grey" as Handbook Earl Grey.
Understand "Tea" as Handbook Earl Grey.
Understand "menu" as Bar Menu.
Understand "drinks menu" as Bar Menu.
Understand "taps" as Guest Taps.
Understand "community taps" as Guest Taps.
Understand "OS/2 Warp Ad" as OS2 Warp Ad.
Understand "OS/2 Ad" as OS2 Warp Ad.
Understand "Warp Ad" as OS2 Warp Ad.
Understand "OS/2 Neon Billboard" as OS2 Neon Billboard.
Understand "OS/2 Billboard" as OS2 Neon Billboard.
Understand "Neon Billboard" as OS2 Neon Billboard.
Understand "Connection Machine Ad" as Thinking Machines Ad.
Understand "CM-1 Poster" as Thinking Machines Ad.
Understand "CM-2 Poster" as Thinking Machines Ad.
Understand "Lotus Poster" as Lotus Notes Ad.
Understand "Notes Ad" as Lotus Notes Ad.
Understand "Terminal" as Bar Terminal.
Understand "Computer" as Bar Terminal.
Understand "Workstation" as Bar Terminal.
Understand "soup" as Hot Soup.
Understand "order soup" as ordering Hot Soup.
Understand "buy soup" as ordering Hot Soup.
Understand "buy Hot Soup" as ordering Hot Soup.
Understand "hawker" as PowerBuilder Hawker.
Understand "seller" as PowerBuilder Hawker.
Understand "license seller" as PowerBuilder Hawker.
Understand "powerbuilder seller" as PowerBuilder Hawker.
Understand "veteran" as PowerBuilder Hawker.
Understand "cardboard sign" as PowerBuilder Sign.
Understand "sign" as PowerBuilder Sign.
Understand "flip sign" as using PowerBuilder Sign.
Understand "flip cardboard sign" as using PowerBuilder Sign.
Understand "flip PowerBuilder Sign" as using PowerBuilder Sign.
Understand "powerbuilder license" as PowerBuilder License.
Understand "lotus" as Lotus Seller.
Understand "radio" as Elite Status Radio.
Understand "shortwave" as Elite Status Radio.
Understand "elite radio" as Elite Status Radio.
Understand "listen to radio" as using Elite Status Radio.
Understand "listen radio" as using Elite Status Radio.
Understand "tune radio" as using Elite Status Radio.
Understand "tune Elite Status Radio" as using Elite Status Radio.
Understand "Floppies R Us" as Floppies R Us Sign.
Understand "Floppies" as Floppies R Us Sign.
Understand "Flopperus" as Floppies R Us Sign.
Understand "Flopperus poster" as Floppies R Us Sign.
Understand "wholesale sign" as Floppies R Us Sign.
Understand "self-host" as Self Host Desk.
Understand "self host" as Self Host Desk.
Understand "self-hosting" as Self Host Desk.
Understand "publish desk" as Self Host Desk.
Understand "deploy desk" as Self Host Desk.
Understand "I want to self-host" as using Self Host Desk.
Understand "Cloudflare" as Cloudflare Vault Safe.
Understand "Cloudflare key" as Cloudflare Vault Safe.
Understand "secret key" as Cloudflare Vault Safe.
Understand "key vault" as Cloudflare Vault Safe.
Understand "vault" as Cloudflare Vault Safe.
Understand "safe" as Cloudflare Vault Safe.
Understand "insert secret key" as using Cloudflare Vault Safe.
Understand "setup cloudflare" as using Cloudflare Vault Safe.
Understand "admin" as Admin Telemetry Console.
Understand "admin console" as Admin Telemetry Console.
Understand "telemetry" as Admin Telemetry Console.
Understand "metrics" as Admin Telemetry Console.
Understand "logs" as Admin Telemetry Console.
Understand "account" as Admin Telemetry Console.
Understand "tape deck" as Voiceover Tape Deck.
Understand "voiceover" as Voiceover Tape Deck.
Understand "recorder" as Voiceover Tape Deck.
Understand "microphone" as Voiceover Tape Deck.
Understand "duplicator" as Floppy Duplicator Tower.
Understand "floppy duplicator" as Floppy Duplicator Tower.
Understand "floppies" as Floppy Duplicator Tower.
Understand "diskettes" as Floppy Duplicator Tower.
Understand "Studio Terminal" as Workbench Desk.
Understand "workbench" as Workbench Desk.
Understand "open spec" as talking to Workbench Desk about spec.
Understand "open publish" as talking to Workbench Desk about publish.
Understand "open media" as talking to Workbench Desk about media.
Understand "open self-host" as talking to Workbench Desk about self-host.

# Rulebooks (Before / Check / Instead / Carry out / Report)
Before ordering a Drink when the player is not authenticated: refuse 401 with "Show some ID.".
Before deleting a Drink when the player is not authenticated: refuse 401 with "Show some ID before voiding a tab.".
Check entering The VIP Lounge when the player is not authenticated: refuse 401 with "VIPs only. Flash your ID card first.".
Instead of using The ID Card when the player is not authenticated: set authenticated to true and say "You flash your laminated ID card. Lefty nods from behind the bar and the VIP rope drops.".
Instead of using The ID Card when the player is authenticated: say "Your laminated ID card is already active. Lefty nods from behind the bar and the VIP rope stays open.".
Instead of using The Bar Map: say "Portal floorplan: /alley (Back Alley), /office (Larry's Office — former Floppies\"R\"us attic, up across the alley), /bar (Leftys Bar), /vip (VIP Lounge), plus Narnia drinks for Oregon Trail, Larry (Paris, Prague, Oslo), Blog & Wiki, Web App Workshop, Tiny LinkedIn, Chirper, RSS Reader, Client Homepage, NextStar For Workgroups, and Corporate Wiki.".
Instead of using Floppies R Us Sign: say "Floppies\"R\"us — We will distribute it for you wholesale. Printed in flaking gold leaf beneath a stack of blank 3.5-inch HD mailer sleeves.".
Report examining Floppies R Us Sign: say "An attic relic reading: 'Floppies\"R\"us — We will distribute it for you wholesale.' Check the Self Host Desk and Cloudflare Vault Safe below for Larry's modern static and edge distribution tools.".
Instead of using Self Host Desk: open screen "publish" with mode "cloudflare-pages" and say "Opening the Self-Host & Publish workbench (Cloudflare Pages, GitHub Pages, Neocities, and static ZIP export).".
Instead of using Cloudflare Vault Safe: open screen "vault" with mode "cloudflare_pages" and say "Opening the encrypted BYOK Vault for Cloudflare Pages. Insert your secret key in order to set up your own self-hosting on Cloudflare.".
Instead of using Admin Telemetry Console: open screen "admin" and say "Opening the Account & Admin Telemetry Console (passkeys, API tokens, and observability logs).".
Instead of using Voiceover Tape Deck: open screen "media" and say "Opening the in-app Human Voiceover Recorder.".
Instead of using Floppy Duplicator Tower: say "The seven-bay 3.5-inch duplicator whirs briefly on an empty spindle labeled SELF-HOST.ZIP before falling quiet; Cloudflare Pages is faster anyway.".
Instead of using Workbench Desk: open screen "spec" and say "Opening the Card Spec & Creative Authoring terminal.".
Instead of talking to Workbench Desk about spec: open screen "spec" and say "Opening the Card Spec editor.".
Instead of talking to Workbench Desk about publish: open screen "publish" and say "Opening the Publish workbench.".
Instead of talking to Workbench Desk about media: open screen "media" and say "Opening the Media & Voiceover recorder.".
Instead of talking to Workbench Desk about self-host: open screen "self-host" and say "Opening the Self-Host deployment workbench.".
Report examining Workbench Desk: say "Workbench Desk (Studio Terminal) opens Card Spec, Publish, Media, and Self-Host authoring screens in Game mode.".
Instead of using OS2 Warp Ad: say "You peel back a corner of the OS/2 Warp 3 poster; behind it is a faded IBM red-book coupon promising seamless DOS and Windows 3.1 compatibility.".
Report examining OS2 Warp Ad: say "A glossy 1994 OS/2 Warp 3 sticker beneath the poster boasts: 'Information Superhighway Ready — includes WebExplorer!'.".
Instead of using Thinking Machines Ad: say "AI-generated Connection Machine CM-1 tribute poster (./assets/posters/thinking-machines-1.webp) — archival Thinking Machines brochure: https://www.computerhistory.org/brochures/doc-437295724ba41/.".
Report examining Thinking Machines Ad: say "Thinking Machines CM-1 tribute poster (AI-generated tribute art, not an original print). See https://www.computerhistory.org/brochures/doc-437295724ba41/ for the archival Computer History Museum brochure.".
Instead of using Lotus Notes Ad: say "You admire the framed AI-generated Lotus Notes Release 4 tribute poster (./assets/posters/lotus-notes-ad.webp) — Groupware for OS/2 Warp & Windows for Workgroups.".
Report examining Lotus Notes Ad: say "Lotus Notes Release 4 tribute poster (AI-generated tribute art, not an original print).".
Instead of using Bar Terminal: open screen "form" and say "You tap the Model M keyboard on the Bar Terminal. Green phosphor flickers across an OS/2 Warp Connect bar POS TTY: [TAB READY — CASH ON HAND TRACKED LIVE].".
Report examining Bar Terminal: say "An IBM-compatible desktop terminal running OS/2 Warp Connect and a green-phosphor bar POS console.".
Instead of using Bar Menu: say "Chalkboard Flights — Web & Editorial (Editorial Espresso, Workshop Matcha, Chirp Fizz, Syndication Stout, Client Cold Brew in VIP), Business & Enterprise (Rolodex Spritzer, Workgroup Coffee in VIP, Handbook Earl Grey in VIP), Adventure & Simulation (Frontier Whiskey, Parisian Champagne, Bohemian Absinthe, Nordic Schnapps, Reserve Bourbon in VIP), plus Guest Taps.".
Instead of using Guest Taps: say "Guest Taps lists community-published worlds from /api/sites/public when online. In offline mode, explore the 11 house portals across the three flights or climb up across The Back Alley to Larry's Office to author and fork worlds.".
Instead of using OS2 Neon Billboard: say "You flick the brass toggle on the OS/2 Neon Billboard; it hums to life, flashing 'OS/2 Warp Connect + Lotus SmartSuite: Peer-to-Peer Without Tears!'.".
Report examining OS2 Neon Billboard: say "Cobalt neon tubes spell out OS/2 Warp Connect and Lotus SmartSuite over an embossed Token-Ring emblem.".
Instead of ordering Hot Soup when the player is not in Leftys Bar: refuse 404 with "Order Hot Soup from Lefty inside Leftys Bar.".
Instead of ordering Hot Soup when the player is carrying Hot Soup: say "You are already carrying a steaming bowl of Hot Soup.".
Instead of ordering Hot Soup when player's cash is less than 5: refuse 422 with "Hot Soup costs $5 and you don't have enough cash.".
Instead of ordering Hot Soup: decrease cash by 5 and clamp cash between 0 and 9999 and move Hot Soup to player and say "Lefty ladles out a steaming bowl of Hot Soup (-$5 cash).".
Instead of using Hot Soup when the player is in The Back Alley and the player is not carrying PowerBuilder License: remove Hot Soup and move PowerBuilder License to player and say "You hand the steaming Hot Soup to the shivering veteran; he beams and trades you a genuine Sybase PowerBuilder 6.5 license!".
Instead of using Hot Soup: say "The steaming Hot Soup smells savory and warm — the shivering PowerBuilder Hawker in The Back Alley would gladly trade for a warm meal.".
Instead of talking to PowerBuilder Hawker when the player is carrying PowerBuilder License: say "The hawker tips his thermos beside the dumpster: Your Sybase PowerBuilder 6.5 license is already registered — go build a DataWindow!".
Instead of talking to PowerBuilder Hawker when the player is carrying Hot Soup: remove Hot Soup and move PowerBuilder License to player and say "The hawker's eyes light up at the steaming Hot Soup: Thank you! Take this genuine Sybase PowerBuilder 6.5 license, OS/2 Warp floppies, and Windows for Workgroups 3.11 disks!".
Instead of talking to PowerBuilder Hawker: say "The hawker shivers beside the dumpster: Got any hot soup? Grab a bowl of Hot Soup from Lefty inside Leftys Bar ($5) and I'll trade you this genuine Sybase PowerBuilder 6.5 license!".
Instead of using PowerBuilder Hawker when the player is carrying PowerBuilder License: say "The hawker nods: You already hold a genuine Sybase PowerBuilder 6.5 license.".
Instead of using PowerBuilder Hawker when the player is carrying Hot Soup: remove Hot Soup and move PowerBuilder License to player and say "You trade the steaming Hot Soup for a genuine Sybase PowerBuilder 6.5 license and OS/2 Warp install disks.".
Instead of using PowerBuilder Hawker: say "The hawker rubs his freezing hands: Bring me a $5 bowl of Hot Soup from Lefty inside Leftys Bar and this Sybase PowerBuilder 6.5 license is yours.".
Instead of using PowerBuilder Sign when the player is carrying PowerBuilder License: say "The cardboard sign rattles in the alley breeze. You already hold the PowerBuilder 6.5 license.".
Instead of using PowerBuilder Sign when the player is carrying Hot Soup: remove Hot Soup and move PowerBuilder License to player and say "You tap the cardboard sign and hand over the Hot Soup; the hawker gratefully hands over a boxed Sybase PowerBuilder 6.5 license.".
Instead of using PowerBuilder Sign: say "You flip the corrugated cardboard sign over. Scrawled on the back in thick black Sharpie: WILL DEBUG YOUR UNDOCUMENTED PBL FILES FOR SOUP. (That's where the real ransom money is.) Lefty inside Leftys Bar sells Hot Soup for $5.".
Report examining PowerBuilder Hawker: say "Talk to or use the PowerBuilder Hawker with $5 Hot Soup from Lefty inside Leftys Bar to trade for a Sybase PowerBuilder 6.5 license.".
Report examining PowerBuilder Sign: say "Taped across a wooden crate in duct tape, the corrugated cardboard includes 3.5-inch DataWindow runtime floppies for OS/2 Warp and Windows for Workgroups 3.11 — trade $5 Hot Soup from Lefty inside, or flip the sign over (Next in Poster View) for his backup pitch: WILL DEBUG YOUR UNDOCUMENTED PBL FILES FOR SOUP.".
Instead of using PowerBuilder License: say "Certificate PB65-DW95-1995-Y2K verified! Sybase PowerBuilder 6.5 boots cleanly on Windows for Workgroups 3.11: No DataWindows were harmed, and Y2K patches remain pending.".
Instead of talking to Lotus Seller when the player is carrying Lotus License: say "The trench-coated peddler taps his briefcase: Keep that Lotus license safe — OS/2 Warp and Windows for Workgroups users swear by 1-2-3 macros.".
Instead of talking to Lotus Seller when player's cash is less than 8: refuse 422 with "The trench-coated peddler snaps his briefcase shut: Genuine Lotus 1-2-3 Release 5 & Notes runs $8 cash.".
Instead of talking to Lotus Seller: decrease cash by 8 and clamp cash between 0 and 9999 and move Lotus License to player and say "You hand over $8 cash; the trench-coated peddler opens a briefcase and slips you a genuine Lotus 1-2-3 Release 5 and Lotus Notes license! Runs great on OS/2 Warp or Windows for Workgroups 3.11.".
Instead of using Lotus Seller when the player is carrying Lotus License: say "The peddler winks: You already have your Lotus license tucked inside your coat.".
Instead of using Lotus Seller when player's cash is less than 8: refuse 422 with "The peddler taps his briefcase: Come back with $8 cash for a genuine Lotus 1-2-3 Release 5 & Lotus Notes license.".
Instead of using Lotus Seller: decrease cash by 8 and clamp cash between 0 and 9999 and move Lotus License to player and say "You pay $8 cash, shake hands with the peddler, and pocket a genuine Lotus 1-2-3 Release 5 & Lotus Notes license.".
Instead of using Lotus License: say "License LOTUS-123R5-OS2-WFW validated! Lotus 1-2-3 Release 5 and Lotus SmartSuite chime over OS/2 Warp Connect — AutoExec macro @SUM(BAR_TAB) returns 1995.".
Instead of using Elite Status Radio: say "Through warm medium-wave static and the faint warble of a BBC Micro cassette loader, a clipped 1984 British radio presenter breaks in: Acornsoft Order of Elite Winner Bulletin! Hal Bertram's BBC Micro Model B cryptographic competition code has been verified in Cambridge — the first commander in Britain to log 6,400 kills and reach Elite status on Saturday, 3 November 1984 at 11:39 GMT. He receives the enameled Order of Elite badge, £100 in Acornsoft software, and a seat at the May 1985 Westminster 6502 Second Processor finals. Right on, Commander!".
Instead of talking to Elite Status Radio: say "The chrome radio chimes with Cobra Mk III docking tones as the 1984 British announcer reads the roll of honour: Attention Lave sector — Commander Hal Bertram has been inducted into the Acornsoft Order of Elite on the BBC Micro, outranking every Mostly Harmless trader from Cambridge to Westminster. Post your official sepia verification card before March 1985!".
Report examining Elite Status Radio: say "The amber tuning dial locks onto a crackly 1984 UK BBC Micro frequency as a British radio announcer reads the Acornsoft Order of Elite bulletin: Right on, Commander! Congratulations to Hal Bertram, verified on 3 November 1984 as Britain's first Elite commander — ahead of the May 1985 London championship on 6502 Second Processors.".
Instead of talking to Lefty about drinks: say "Lefty taps the chalkboard flights — Web & Editorial: Editorial Espresso ($5), Workshop Matcha ($6), Chirp Fizz ($8), Syndication Stout ($10), and Client Cold Brew ($12 in VIP); Business & Enterprise: Rolodex Spritzer ($9), Workgroup Coffee ($11 in VIP), and Handbook Earl Grey ($8 in VIP); Adventure & Simulation: Frontier Whiskey ($7), Parisian Champagne ($17), Bohemian Absinthe ($15), Nordic Schnapps ($14), and Reserve Bourbon ($18 in VIP); plus Guest Taps for community worlds. Lighter Fluid returns you here from any world.".
Instead of talking to Lefty about a Drink: say "Lefty taps the chalkboard flights — Web & Editorial: Editorial Espresso ($5), Workshop Matcha ($6), Chirp Fizz ($8), Syndication Stout ($10), and Client Cold Brew ($12 in VIP); Business & Enterprise: Rolodex Spritzer ($9), Workgroup Coffee ($11 in VIP), and Handbook Earl Grey ($8 in VIP); Adventure & Simulation: Frontier Whiskey ($7), Parisian Champagne ($17), Bohemian Absinthe ($15), Nordic Schnapps ($14), and Reserve Bourbon ($18 in VIP); plus Guest Taps for community worlds. Lighter Fluid returns you here from any world.".
Instead of talking to Lefty when the player is not authenticated: say "Lefty polishes a glass. No ID, no tab. Check The Back Alley east of here if you dropped yours — or climb the fire escape up across the alley to Larry's Office for creative authoring.".
Instead of talking to Lefty when the player is authenticated: say "Lefty grins. You are on the list. Order a Drink or void one off your tab. Ask about drinks or examine the Bar Menu for the three flights (Web & Editorial, Business & Enterprise, Adventure & Simulation) plus Guest Taps; Lighter Fluid brings you back from any world, and up across the alley opens Larry's Office.".
Instead of using Lefty when the player is carrying Hot Soup: say "Lefty nods toward the steaming bowl in your hands: Better take that Hot Soup out to the alley before it cools.".
Instead of using Lefty when the player is not carrying PowerBuilder License and player's cash is less than 5: refuse 422 with "Lefty shakes his head: Hot Soup costs $5 a bowl, and your pockets look light.".
Instead of using Lefty when the player is not carrying PowerBuilder License: decrease cash by 5 and clamp cash between 0 and 9999 and move Hot Soup to player and say "Lefty ladles out a steaming bowl of Hot Soup (-$5 cash) for the veteran out back.".
Instead of using Lefty: say "Lefty polishes a pint glass behind the mahogany counter.".
Instead of using Frontier Whiskey: teleport to world "oregon-trail" at "/independence" and say "You knock back the Frontier Whiskey and step out of Lefty's onto the 1848 Independence wagon trail.".
Instead of using Parisian Champagne: teleport to world "where-is-larry" at "/paris" and say "You raise the Parisian Champagne and step onto a rainy Left Bank sidewalk in Paris.".
Instead of using Bohemian Absinthe: teleport to world "where-is-larry" at "/prague" and say "You sip the Bohemian Absinthe and step onto Prague's cobblestone Old Town Square.".
Instead of using Nordic Schnapps: teleport to world "where-is-larry" at "/oslo" and say "You down the Nordic Schnapps and materialize beside the misty Oslofjord waterfront.".
Instead of using Editorial Espresso: teleport to world "blog-wiki" at "/site" and say "You down the Editorial Espresso and land at the sunlit Blog & Wiki workbench.".
Instead of using Rolodex Spritzer: teleport to world "tiny-linkedin" at "/lobby" and say "You sip the Rolodex Spritzer and step into the neon Tiny LinkedIn atrium.".
Instead of using Chirp Fizz: teleport to world "chirper" at "/chirps" and say "You drink the Chirp Fizz and pop straight into the live Chirper timeline.".
Instead of using Syndication Stout: teleport to world "rss-reader" at "/inbox" and say "You finish the Syndication Stout and arrive at the LSL Wire Reader inbox desk.".
Instead of using Workshop Matcha: teleport to world "webapp-tutorial" at "/blog" and say "You whisk the Workshop Matcha and arrive at the LSL Web App Workshop.".
Instead of using Client Cold Brew: teleport to world "client-homepage" at "/studio" and say "You sip the Client Cold Brew and step into the clean Northwind Studio client homepage.".
Instead of using Workgroup Coffee: teleport to world "nsfw-catalog" at "/catalog" and say "You sip the Workgroup Coffee and step onto the NextStar For Workgroups 3.11 catalog floor.".
Instead of using Handbook Earl Grey: teleport to world "corporate-wiki" at "/" and say "You sip the Handbook Earl Grey and open the Northwind Engineering Handbook.".
Carry out ordering a Drink: create a Drink on Tab and say "Lefty slides a fresh pour across the bar and chalks it onto the Tab.".
Report examining a Drink: say "The bar ledger confirms this drink belongs to the active schema.".
