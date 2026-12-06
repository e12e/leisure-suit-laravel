#lang lsl

Title is "Lefty's CRUD Bar".
Subtitle is "Sierra AGI/SCI + RESTful CRUD Adventure".
Intro is "Welcome to Lefty's CRUD Bar. Find your ID card in the back alley, flash it to unlock the bar tab, and step upstairs to the VIP Lounge.".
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
The exit north of Leftys Bar is at 76, 24 size 13 by 40.
The exit east of Leftys Bar is at 91, 28 size 8 by 48.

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
The description of The Dumpster is "A rusted steel dumpster smelling faintly of stale hops.".
The hotspot of The Dumpster is at 16, 48 size 26 by 34.

The Bar Map is a map in The Back Alley.
The description of The Bar Map is "A hand-inked floorplan of Lefty's: /alley (The Back Alley, east), /bar (Leftys Bar, center hub), and /vip (The VIP Lounge, north upstairs behind the velvet rope).".
The hotspot of The Bar Map is at 78, 38 size 12 by 16.

Lefty is a person in Leftys Bar.
The description of Lefty is "The sharp-eyed bartender guarding both the taps and the VIP rope.".
The hotspot of Lefty is at 46, 34 size 16 by 32.

Larry is a Guest in Leftys Bar with name "Larry" and vip false.
The description of Larry is "A regular patron waiting to open a bar tab.".
The hotspot of Larry is at 20, 44 size 12 by 30.

House Ale is a Drink in Leftys Bar with name "House Ale" and price 6.
The description of House Ale is "A crisp amber pint drawn from the brass tap.".
The hotspot of House Ale is at 58, 56 size 8 by 12.

Velvet Martini is a Drink in Leftys Bar with name "Velvet Martini" and price 11.
The description of Velvet Martini is "A chilled gin martini garnished with a single olive.".
The hotspot of Velvet Martini is at 68, 55 size 8 by 12.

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

# Rulebooks (Before / Check / Instead / Carry out / Report)
Before ordering a Drink when the player is not authenticated: refuse 401 with "Show some ID.".
Before deleting a Drink when the player is not authenticated: refuse 401 with "Show some ID before voiding a tab.".
Check entering The VIP Lounge when the player is not authenticated: refuse 401 with "VIPs only. Flash your ID card first.".
Instead of using The ID Card: set authenticated to true and say "You flash your laminated ID card. Lefty nods from behind the bar and the VIP rope drops.".
Instead of talking to Lefty when the player is not authenticated: say "Lefty polishes a glass. No ID, no tab. Check The Back Alley east of here if you dropped yours.".
Instead of talking to Lefty when the player is authenticated: say "Lefty grins. You are on the list. Order a Drink or void one off your tab.".
Carry out ordering a Drink: create a Drink on Tab and say "Lefty slides a fresh pour across the bar and chalks it onto the Tab.".
Report examining a Drink: say "The bar ledger confirms this drink belongs to the active schema.".
