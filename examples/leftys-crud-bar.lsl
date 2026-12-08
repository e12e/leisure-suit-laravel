#lang lsl

Title is "Lefty's CRUD Bar".
Subtitle is "Sierra AGI/SCI + RESTful CRUD Adventure".
Intro is "Welcome to Lefty's CRUD Bar, the Narnia-style Wood between the Worlds tavern hub. Find your ID card in the back alley, flash it to unlock the bar tab and VIP Lounge, or sip a themed portal drink to leap straight into another world.".
Default mode is "adventure".
Default scope is "room".
Theme is "sci".
Map title is "Bar Map".
Soundtrack is "leftys-lounge".
Status shows Guest and Drink.

# Domain Models & Properties
A Drink is a kind of thing.
A Drink has a text called name and a number called price.

A Guest is a kind of person.
A Guest has a text called name and a boolean called vip.

# Relations
Tab relates one Guest to various Drinks.

# Rooms & Routes
Leftys Bar is a room at "/bar".
The description of Leftys Bar is "A dim mahogany bar lit by amber neon. Lefty polishes glasses behind the counter while Larry waits by the brass rail.".
The backdrop of Leftys Bar is "bar.svg".
The soundtrack of Leftys Bar is "leftys-lounge".
The visual prompt of Leftys Bar is "Dim mahogany 1980s lounge bar lit by warm amber neon and brass rails, pixel art adventure scene.".
The exit north of Leftys Bar is at 68, 6 size 14 by 12.
The exit east of Leftys Bar is at 86, 38 size 12 by 36.

The Back Alley is a room at "/alley".
The Back Alley is east of Leftys Bar.
The description of The Back Alley is "A damp brick alley behind Lefty's Bar. Rain glistens beside a dented dumpster and the glowing bar door to the west.".
The backdrop of The Back Alley is "alley.svg".
The soundtrack of The Back Alley is "alley-vice".
The visual prompt of The Back Alley is "Rain-slick brick alley behind a neon tavern at midnight with dumpster and glowing doorway, pixel art adventure scene.".
The exit west of The Back Alley is at 3, 32 size 11 by 46.

The VIP Lounge is a room at "/vip".
The VIP Lounge is north of Leftys Bar.
The description of The VIP Lounge is "A velvet-draped mezzanine overlooking the bar, reserved for authenticated patrons.".
The backdrop of The VIP Lounge is "vip.svg".
The soundtrack of The VIP Lounge is "vip-velvet".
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
The description of The Bar Map is "A hand-inked floorplan of Lefty's Narnia portal hub: /alley (The Back Alley, east), /bar (Leftys Bar, center hub), and /vip (The VIP Lounge, north upstairs behind the velvet rope). Web portals: [Oregon Trail](lsl://world/oregon-trail/independence), [Where is Larry — Paris](lsl://world/where-is-larry/paris), [Where is Larry — Prague](lsl://world/where-is-larry/prague), [Where is Larry — Oslo](lsl://world/where-is-larry/oslo), [Blog & Wiki](lsl://world/blog-wiki/site), [Tiny LinkedIn](lsl://world/tiny-linkedin/lobby), [Chirper](lsl://world/chirper/chirps), and [RSS Reader](lsl://world/rss-reader/inbox).".
The hotspot of The Bar Map is at 78, 38 size 12 by 16.

PowerBuilder Hawker is a person in The Back Alley.
The description of PowerBuilder Hawker is "A shivering client-server veteran sitting beside the dumpster with boxed Sybase PowerBuilder 6.5 CDs, Windows for Workgroups 3.11 disks, and a hand-lettered sign.".
The hotspot of PowerBuilder Hawker is at 44, 46 size 12 by 30.

PowerBuilder Sign is a thing in The Back Alley.
The description of PowerBuilder Sign is "WILL TRADE GENUINE SYBASE POWERBUILDER 6.5 LICENSES FOR A WARM MEAL\n(No DataWindows were harmed in the making of this sign)\nPlease help: My legacy client-server app didn't survive Y2K, and SAP won't return my calls.".
The hotspot of PowerBuilder Sign is at 58, 58 size 12 by 14.

Lefty is a person in Leftys Bar.
The description of Lefty is "The sharp-eyed bartender guarding both the taps and the VIP rope beside an OS/2 Warp cash register and a Windows for Workgroups jukebox.".
The hotspot of Lefty is at 46, 34 size 16 by 32.

Larry is a Guest in Leftys Bar with name "Larry" and vip false.
The description of Larry is "A regular patron in a white polyester suit waiting to open a bar tab.".
The hotspot of Larry is at 20, 44 size 12 by 30.

Lotus Seller is a person in Leftys Bar.
The description of Lotus Seller is "A trench-coated peddler hawking boxed Lotus 1-2-3 Release 5 and Lotus Notes licenses for OS/2 and Windows for Workgroups.".
The hotspot of Lotus Seller is at 4, 42 size 12 by 30.

Elite Status Radio is a thing in Leftys Bar.
The description of Elite Status Radio is "A chrome shortwave radio tuned to Lave Station beacons announcing commanders who reached Elite status over a Windows for Workgroups TCP/IP-32 and OS/2 relay.".
The hotspot of Elite Status Radio is at 4, 6 size 10 by 12.

House Ale is a Drink in Leftys Bar with name "House Ale" and price 6.
The description of House Ale is "A crisp amber pint drawn from the brass tap.".
The hotspot of House Ale is at 58, 56 size 8 by 12.

Velvet Martini is a Drink in Leftys Bar with name "Velvet Martini" and price 11.
The description of Velvet Martini is "A chilled gin martini garnished with a single olive.".
The hotspot of Velvet Martini is at 68, 55 size 8 by 12.

Frontier Whiskey is a Drink in Leftys Bar with name "Frontier Whiskey" and price 7.
The description of Frontier Whiskey is "Smoky rye poured for 1848 wagon trail departures. Portal: [Oregon Trail](lsl://world/oregon-trail/independence).".
The hotspot of Frontier Whiskey is at 20, 6 size 10 by 12.

Parisian Champagne is a Drink in Leftys Bar with name "Parisian Champagne" and price 17.
The description of Parisian Champagne is "Sparkling vintage Champagne bound for the Left Bank. Portal: [Paris Cafe](lsl://world/where-is-larry/paris).".
The hotspot of Parisian Champagne is at 36, 6 size 10 by 12.

Bohemian Absinthe is a Drink in Leftys Bar with name "Bohemian Absinthe" and price 15.
The description of Bohemian Absinthe is "Emerald wormwood Absinthe distilled for Old Town Prague. Portal: [Prague Old Town](lsl://world/where-is-larry/prague).".
The hotspot of Bohemian Absinthe is at 52, 6 size 10 by 12.

Nordic Schnapps is a Drink in Leftys Bar with name "Nordic Schnapps" and price 14.
The description of Nordic Schnapps is "Chilled aquavit Schnapps served beside Oslofjord timetables. Portal: [Oslo Fjord Lounge](lsl://world/where-is-larry/oslo).".
The hotspot of Nordic Schnapps is at 85, 6 size 10 by 12.

Editorial Espresso is a Drink in Leftys Bar with name "Editorial Espresso" and price 5.
The description of Editorial Espresso is "Double-shot ink-black espresso for late-night galley proofs. Portal: [Blog & Wiki](lsl://world/blog-wiki/site).".
The hotspot of Editorial Espresso is at 4, 78 size 9 by 12.

Rolodex Spritzer is a Drink in Leftys Bar with name "Rolodex Spritzer" and price 9.
The description of Rolodex Spritzer is "Effervescent atrium tonic served with embossed business cards. Portal: [Tiny LinkedIn](lsl://world/tiny-linkedin/lobby).".
The hotspot of Rolodex Spritzer is at 20, 78 size 9 by 12.

Chirp Fizz is a Drink in Leftys Bar with name "Chirp Fizz" and price 8.
The description of Chirp Fizz is "Cyan soda fizzing like an active microblog timeline. Portal: [Chirper](lsl://world/chirper/chirps).".
The hotspot of Chirp Fizz is at 36, 78 size 9 by 12.

Syndication Stout is a Drink in Leftys Bar with name "Syndication Stout" and price 10.
The description of Syndication Stout is "Dark barrel stout brewed for RSS feed curators. Portal: [RSS Reader](lsl://world/rss-reader/inbox).".
The hotspot of Syndication Stout is at 87, 78 size 9 by 12.

The Velvet Ledger is a thing in The VIP Lounge.
The description of The Velvet Ledger is "An embossed leather ledger recording every high-roller order.".
The hotspot of The Velvet Ledger is at 52, 54 size 18 by 16.

Reserve Bourbon is a Drink in The VIP Lounge with name "Reserve Bourbon" and price 18.
The description of Reserve Bourbon is "Small-batch barrel-proof bourbon poured over hand-carved ice.".
The hotspot of Reserve Bourbon is at 32, 50 size 10 by 14.

# Player Initial State
The player starts in The Back Alley.
The player starts not authenticated.
The cash of Player is 25.

# Vocabulary Synonyms
Understand "Whiskey" as Frontier Whiskey.
Understand "Champagne" as Parisian Champagne.
Understand "Absinthe" as Bohemian Absinthe.
Understand "Schnapps" as Nordic Schnapps.
Understand "Espresso" as Editorial Espresso.
Understand "Spritzer" as Rolodex Spritzer.
Understand "Fizz" as Chirp Fizz.
Understand "Stout" as Syndication Stout.

# Rulebooks (Before / Check / Instead / Carry out / Report)
Before ordering a Drink when the player is not authenticated: refuse 401 with "Show some ID.".
Before deleting a Drink when the player is not authenticated: refuse 401 with "Show some ID before voiding a tab.".
Check entering The VIP Lounge when the player is not authenticated: refuse 401 with "VIPs only. Flash your ID card first.".
Instead of using The ID Card when the player is not authenticated: set authenticated to true and say "You flash your laminated ID card. Lefty nods from behind the bar and the VIP rope drops.".
Instead of using The ID Card when the player is authenticated: say "Your laminated ID card is already active. Lefty nods from behind the bar and the VIP rope stays open.".
Instead of using The Bar Map: say "Portal floorplan: /alley (Back Alley), /bar (Leftys Bar), /vip (VIP Lounge), plus Narnia drinks for Oregon Trail, Larry (Paris, Prague, Oslo), Blog & Wiki, Tiny LinkedIn, Chirper, and RSS Reader.".
Instead of talking to PowerBuilder Hawker: say "The hawker shivers beside the dumpster: Got any hot soup? I still have Sybase PowerBuilder 6.5 boxes, OS/2 Warp floppies, and Windows for Workgroups 3.11 disks — read my sign!".
Instead of talking to Lotus Seller: say "The trench-coated peddler opens a briefcase: Genuine Lotus 1-2-3 Release 5 and Lotus Notes licenses! Runs great on OS/2 Warp or Windows for Workgroups 3.11.".
Instead of using Elite Status Radio: say "Crackling over Lave Station beacons, the Elite Status Radio announces: Commander Jameson has achieved Elite status! Signal relayed via Windows for Workgroups TCP/IP-32 and OS/2.".
Instead of talking to Elite Status Radio: say "The Elite Status Radio chimes with Cobra Mk III docking tones: Commander Jameson has reached Elite status, outranking every Mostly Harmless trader in the sector.".
Report examining Elite Status Radio: say "The dial glows amber on 1984 Lave frequency, announcing Elite status across OS/2 and Windows for Workgroups relays.".
Instead of talking to Lefty when the player is not authenticated: say "Lefty polishes a glass. No ID, no tab. Check The Back Alley east of here if you dropped yours.".
Instead of talking to Lefty when the player is authenticated: say "Lefty grins. You are on the list. Order a Drink or void one off your tab.".
Instead of using Frontier Whiskey: teleport to world "oregon-trail" at "/independence" and say "You knock back the Frontier Whiskey and step out of Lefty's onto the 1848 Independence wagon trail.".
Instead of using Parisian Champagne: teleport to world "where-is-larry" at "/paris" and say "You raise the Parisian Champagne and step onto a rainy Left Bank sidewalk in Paris.".
Instead of using Bohemian Absinthe: teleport to world "where-is-larry" at "/prague" and say "You sip the Bohemian Absinthe and step onto Prague's cobblestone Old Town Square.".
Instead of using Nordic Schnapps: teleport to world "where-is-larry" at "/oslo" and say "You down the Nordic Schnapps and materialize beside the misty Oslofjord waterfront.".
Instead of using Editorial Espresso: teleport to world "blog-wiki" at "/site" and say "You down the Editorial Espresso and land at the sunlit Blog & Wiki workbench.".
Instead of using Rolodex Spritzer: teleport to world "tiny-linkedin" at "/lobby" and say "You sip the Rolodex Spritzer and step into the neon Tiny LinkedIn atrium.".
Instead of using Chirp Fizz: teleport to world "chirper" at "/chirps" and say "You drink the Chirp Fizz and pop straight into the live Chirper timeline.".
Instead of using Syndication Stout: teleport to world "rss-reader" at "/inbox" and say "You finish the Syndication Stout and arrive at the LSL Wire Reader inbox desk.".
Carry out ordering a Drink: create a Drink on Tab and say "Lefty slides a fresh pour across the bar and chalks it onto the Tab.".
Report examining a Drink: say "The bar ledger confirms this drink belongs to the active schema.".
