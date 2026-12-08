#lang lsl

Title is "The Oregon Trail (1848)".
Subtitle is "The Oregon Trail (1848) — Wagon Supplies, River Crossings & Historical Journal".
Intro is "Independence, Missouri, April 1848. Outfit your prairie schooner, ford the Kansas River, pass Chimney Rock and Fort Laramie, cross South Pass over the Continental Divide, and reach Willamette Valley in Oregon.".
Default mode is "adventure".
Default scope is "room".
Theme is "parchment".
Map title is "Trail Map".
Soundtrack is "la-midnight-rain".
Status shows Supply and JournalEntry.

# Domain Models & Properties
A Supply is a kind of thing.
A Supply has a required text called item and a text called category and a number called quantity and a number called cost.

A Traveler is a kind of person.
A Traveler has a required text called name and a text called role and a number called health and a text called condition.

A JournalEntry is a kind of thing.
A JournalEntry has a required text called milestone and a date called recorded and a markdown called notes.

# Relations
WagonCargo relates one Traveler to various Supplies.

# Rooms & Routes (East-to-West Historical Trail)
Independence Outpost is a room at "/independence".
The description of Independence Outpost is "April 1848 jumping-off town on the Missouri frontier. Wagons gather beside Matt's General Store before heading west onto the plains.".
The backdrop of Independence Outpost is "motif:frontier".
The visual prompt of Independence Outpost is "1848 Independence Missouri frontier outfitting outpost with prairie schooner wagons, parchment watercolor illustration.".
The exit west of Independence Outpost is at 2, 42 size 10 by 28.

Kansas River Crossing is a room at "/kansas-river".
Kansas River Crossing is west of Independence Outpost.
The description of Kansas River Crossing is "Mile 102: wide muddy waters of the Kansas River block the trail. Emigrants inspect wagon caulking or pay Ferryman Boone to cross safely.".
The backdrop of Kansas River Crossing is "motif:river".
The visual prompt of Kansas River Crossing is "Wide muddy Kansas River ferry crossing with timber flatboat and prairie bluffs in 1848, parchment watercolor illustration.".
The exit east of Kansas River Crossing is at 86, 42 size 11 by 30.
The exit west of Kansas River Crossing is at 2, 42 size 11 by 30.

Chimney Rock is a room at "/chimney-rock".
Chimney Rock is west of Kansas River Crossing.
The description of Chimney Rock is "Mile 554: a 325-foot clay and sandstone spire rising above the North Platte Valley in western Nebraska.".
The backdrop of Chimney Rock is "motif:prairie".
The visual prompt of Chimney Rock is "Towering clay and sandstone Chimney Rock spire above western Nebraska prairie at sunset, parchment watercolor illustration.".
The exit east of Chimney Rock is at 86, 42 size 11 by 30.
The exit west of Chimney Rock is at 2, 42 size 11 by 30.

Fort Laramie is a room at "/fort-laramie".
Fort Laramie is west of Chimney Rock.
The description of Fort Laramie is "Mile 640: timber palisade trading post at the confluence of the Laramie and North Platte Rivers before the mountain climb.".
The backdrop of Fort Laramie is "motif:fort".
The visual prompt of Fort Laramie is "Timber palisade trading post Fort Laramie beside the Laramie and North Platte Rivers, parchment watercolor illustration.".
The exit east of Fort Laramie is at 86, 42 size 11 by 30.
The exit west of Fort Laramie is at 2, 42 size 11 by 30.

South Pass is a room at "/south-pass".
South Pass is west of Fort Laramie.
The description of South Pass is "Mile 932: broad 7,550-foot saddle through the Wind River Range crossing the Continental Divide into Oregon watershed.".
The backdrop of South Pass is "motif:mountain".
The visual prompt of South Pass is "High alpine saddle South Pass across the Wind River Range Continental Divide with snow squalls, parchment watercolor illustration.".
The exit east of South Pass is at 86, 42 size 11 by 30.
The exit west of South Pass is at 2, 42 size 11 by 30.

Willamette Valley is a room at "/willamette-valley".
Willamette Valley is west of South Pass.
The description of Willamette Valley is "Mile 2,040: fertile green Oregon territory meadows awaiting your prairie schooner and homestead charter.".
The backdrop of Willamette Valley is "motif:valley".
The visual prompt of Willamette Valley is "Lush green Willamette Valley meadows and homestead cabins in Oregon Territory 1848, parchment watercolor illustration.".
The exit east of Willamette Valley is at 86, 42 size 11 by 30.

# Initial Things, Party, Landmarks & Hotspots
The Trail Map is a map in Independence Outpost.
The description of The Trail Map is "1848 emigrant guide showing /independence, /kansas-river, /chimney-rock, /fort-laramie, /south-pass, and /willamette-valley. Portals: [Lefty's CRUD Bar](lsl://world/leftys-bar/bar) | [Where in the World Is Larry](lsl://world/where-is-larry/hq).".
The hotspot of The Trail Map is at 18, 36 size 12 by 14.

Lighter Fluid is a thing in Independence Outpost.
The description of Lighter Fluid is "A brass flask of Lefty's Lighter Fluid returning straight to [Lefty's CRUD Bar](lsl://world/leftys-bar/bar).".
The hotspot of Lighter Fluid is at 58, 74 size 10 by 12.

Oxen Yoke is a thing in Independence Outpost.
The description of Oxen Yoke is "Seasoned oak yokes for six Missouri oxen. Use to hitch and outfit the prairie schooner.".
The hotspot of Oxen Yoke is at 34, 62 size 12 by 14.

Matt Outfitter is a person in Independence Outpost.
The description of Matt Outfitter is "Proprietor of Matt's General Store selling flour, salted pork, axles, and yokes.".
The hotspot of Matt Outfitter is at 48, 30 size 14 by 28.

Pioneer Party is a Traveler in Independence Outpost with name "Pioneer Party" and role "Wagon Leader" and health 100 and condition "Healthy".
The description of Pioneer Party is "Five emigrants aboard a spruce prairie schooner bound for Oregon Territory.".
The hotspot of Pioneer Party is at 72, 34 size 14 by 24.

Flour Sacks is a Supply in Independence Outpost with item "Flour Sacks" and category "Food" and quantity 200 and cost 40.
The description of Flour Sacks is "Two hundred pounds of stone-ground wheat flour packed in waxed canvas sacks.".
The hotspot of Flour Sacks is at 18, 72 size 12 by 12.

Spare Axle is a Supply in Independence Outpost with item "Hickory Axle" and category "Parts" and quantity 2 and cost 20.
The description of Spare Axle is "Two seasoned hickory spare axles lashed underneath the wagon bed.".
The hotspot of Spare Axle is at 82, 70 size 12 by 12.

Ferry Ticket is a thing in Kansas River Crossing.
The description of Ferry Ticket is "Brass token for Ferryman Boone's flatboat crossing across the four-foot current.".
The hotspot of Ferry Ticket is at 64, 66 size 12 by 12.

Ferryman Boone is a person in Kansas River Crossing.
The description of Ferryman Boone is "Grizzled river pilot gauging the floodwater stage on the Kansas River.".
The hotspot of Ferryman Boone is at 44, 34 size 14 by 28.

River Gauge is a scenery in Kansas River Crossing.
The description of River Gauge is "Painted timber post showing water depth at four feet two inches, too deep for uncaulked fording.".
The hotspot of River Gauge is at 24, 52 size 12 by 18.

Medicine Kit is a thing in Chimney Rock.
The description of Medicine Kit is "Satchel of quinine, bandages, and clean boiling kettle for treating trail dysentery.".
The hotspot of Medicine Kit is at 70, 68 size 12 by 12.

Scout Bridger is a person in Chimney Rock.
The description of Scout Bridger is "Frontier guide reading storm clouds and grazing grass along the North Platte.".
The hotspot of Scout Bridger is at 32, 36 size 14 by 28.

Chimney Log is a JournalEntry in Chimney Rock with milestone "Chimney Rock Sighted" and recorded "1848-06-14" and notes "Towering clay spire visible two days ahead. Party boiled river water and greased wagon hubs.".
The description of Chimney Log is "Emigrant trail journal entry dated June 14, 1848 near Chimney Rock.".
The hotspot of Chimney Log is at 52, 58 size 12 by 12.

Winter Coats is a thing in Fort Laramie.
The description of Winter Coats is "Heavy wool greatcoats and oilskin tarps stocked for early Rockies snow squalls.".
The hotspot of Winter Coats is at 68, 66 size 14 by 12.

Fort Quartermaster is a person in Fort Laramie.
The description of Fort Quartermaster is "Trading post clerk logging iron tire repairs and high-altitude rations.".
The hotspot of Fort Quartermaster is at 42, 36 size 14 by 28.

Salted Pork is a Supply in Fort Laramie with item "Salted Pork" and category "Food" and quantity 150 and cost 35.
The description of Salted Pork is "Salt-cured pork barrels traded at Fort Laramie for the mountain crossing.".
The hotspot of Salted Pork is at 20, 64 size 12 by 12.

Divide Cairn is a scenery in South Pass.
The description of Divide Cairn is "Granite cairn marking 7,550 feet on the Continental Divide: rain west of here flows to the Columbia and Pacific Ocean.".
The hotspot of Divide Cairn is at 28, 56 size 14 by 18.

Mountain Guide is a person in South Pass.
The description of Mountain Guide is "Pathfinder pointing toward the Green River and the Snake River lava plains ahead.".
The hotspot of Mountain Guide is at 58, 36 size 14 by 28.

Homestead Clerk is a person in Willamette Valley.
The description of Homestead Clerk is "Oregon City land recorder registering 640-acre Donation Land Claim deeds.".
The hotspot of Homestead Clerk is at 16, 32 size 14 by 28.

Oregon Charter is a JournalEntry in Willamette Valley with milestone "Reached Willamette Valley" and recorded "1848-10-08" and notes "Completed 2,040-mile journey across the Kansas River, Chimney Rock, Fort Laramie, and South Pass. Return portal: [Lefty's CRUD Bar](lsl://world/leftys-bar/bar).".
The portable of Oregon Charter is false.
The description of Oregon Charter is "Final journal entry and homestead claim deed stamped October 8, 1848.".
The hotspot of Oregon Charter is at 68, 58 size 14 by 14.

# Player Initial State
The player starts in Independence Outpost.
The player starts not authenticated.
The player starts not supplied.
The player starts not ferry-paid.
The player starts not healthy.
The player starts not mountain-ready.
The cash of player is 120.
The food of player is 80.
The health of player is 100.
The days of player is 0.
The hazard-roll of player is 0.

# Rulebooks (Before / Check / Instead / Carry out / Report)
Check entering Kansas River Crossing when the player is not supplied: refuse 401 with "Outfit your wagon first: use Oxen Yoke in Independence Outpost before heading west.".
Check entering Chimney Rock when the player is not ferry-paid: refuse 401 with "The Kansas River runs four feet deep. Use Ferry Ticket to cross with Ferryman Boone.".
Check entering Fort Laramie when the player is not healthy: refuse 401 with "Dysentery strikes near Chimney Rock. Use Medicine Kit to treat your party before pushing on to Fort Laramie.".
Check entering South Pass when the player is not mountain-ready: refuse 401 with "Early snowstorms sweep the Rockies. Use Winter Coats at Fort Laramie before ascending South Pass.".
Check entering Willamette Valley when the player is not authenticated: refuse 401 with "Outfit your wagon in Independence Outpost before claiming a homestead in Oregon.".
Before taking Oregon Charter: refuse 403 with "The Oregon Charter is bolted inside the Willamette Homestead Registry and cannot be carried.".
Before creating a Supply when the player is not authenticated: refuse 401 with "Outfit your wagon with Oxen Yoke before loading new supplies.".
Before creating a Supply when the player is authenticated and player's cash is less than 15: refuse 422 with "Insufficient funds ($15 needed for wagon supplies).".
Before using Ferry Ticket when the player is not ferry-paid and player's cash is less than 10: refuse 422 with "Insufficient funds ($10 needed for Ferryman Boone's toll).".
Before deleting a Supply when the player is not authenticated: refuse 401 with "Only an outfitted wagon leader can jettison cargo.".

Instead of using Lighter Fluid: teleport to world "leftys-bar" at "/bar" and say "You spark a drop of Lighter Fluid and step out of 1848 back into Lefty's Bar.".
Instead of using Oxen Yoke when the player is not authenticated:
  set supplied to true and
  set authenticated to true and
  say "You hitch six oxen to the prairie schooner. Your wagon is outfitted for the 2,040-mile Oregon Trail.".
Instead of using Oxen Yoke when the player is authenticated: set supplied to true and say "You hitch six oxen to the prairie schooner. Your wagon is outfitted for the 2,040-mile Oregon Trail.".
Instead of using Ferry Ticket when the player is not ferry-paid:
  set ferry-paid to true and
  decrease cash by 10 and
  clamp cash between 0 and 9999 and
  say "Ferryman Boone poles your wagon safely across the Kansas River (-$10 toll). The Platte prairie opens to the west.".
Instead of using Ferry Ticket when the player is ferry-paid: say "Ferryman Boone already poled your wagon across the Kansas River; no second toll is due.".
Instead of using Medicine Kit:
  set healthy to true and
  increase health by 15 up to 100 and
  clamp health between 0 and 100 and
  say "Boiled water, rest, and quinine break the fever (+15 health). Your party recovers from dysentery and can continue to Fort Laramie.".
Instead of using Winter Coats:
  set mountain-ready to true and
  increase health by 5 up to 100 and
  clamp health between 0 and 100 and
  say "Heavy wool coats and extra blankets are stowed (+5 health). You are prepared to cross South Pass at 7,550 feet.".
Instead of using The Trail Map: say "Oregon Trail Route: /independence -> /kansas-river -> /chimney-rock -> /fort-laramie -> /south-pass -> /willamette-valley.".

Every turn:
  increase days by 1 and
  clamp cash between 0 and 9999 and
  clamp food between 0 and 300 and
  clamp health between 0 and 100.

Report going when player's food is at most 0:
  decrease health by 15 and
  clamp health between 0 and 100 and
  say "Rations are empty; starvation drains 15 health.".
Report going when player's hazard-roll is 6 and the player is not in Independence Outpost and the player is not in Willamette Valley:
  decrease health by 8 and
  clamp health between 0 and 100 and
  say "A prairie squall batters the wagon (-8 health).".
Report going when the player is in Willamette Valley: move Lighter Fluid to Willamette Valley.
Report going when the player is in Independence Outpost: move Lighter Fluid to Independence Outpost.
Report going:
  decrease food by 15 and
  clamp food between 0 and 300 and
  roll hazard-roll from 1 to 6.

Instead of talking to Matt Outfitter when the player is not supplied: say "Matt leans over the counter. First rule of 1848: hitch the Oxen Yoke here before heading west across Missouri.".
Instead of talking to Matt Outfitter when the player is supplied: say "Matt tips his hat. Wagon looks sturdy. Watch the Kansas River depth 102 miles west.".
Instead of talking to Ferryman Boone when the player is not ferry-paid: say "Boone eyes the swirling current. Four feet deep today. Use your Ferry Ticket unless you want soaked flour.".
Instead of talking to Ferryman Boone when the player is ferry-paid: say "Boone waves from the stern. Wagon crossed dry. Follow the North Platte west to Chimney Rock.".
Instead of talking to Scout Bridger: say "Bridger points to the sandstone needle. That landmark marks one-quarter of the trail. Keep water boiled against fever.".
Instead of talking to Fort Quartermaster: say "Quartermaster checks the barometer. Snow hits South Pass early; pack Winter Coats before climbing the Rockies.".
Instead of talking to Mountain Guide: say "Guide gestures west across South Pass. Downhill along the Snake and Columbia rivers leads straight into Willamette Valley.".
Instead of talking to Homestead Clerk: say "Clerk stamps your deed. Welcome to Willamette Valley, Oregon, after 2,040 miles on the trail.".

Carry out creating a Supply:
  create a Supply on WagonCargo and
  decrease cash by 15 and
  clamp cash between 0 and 9999 and
  increase food by 20 and
  clamp food between 0 and 300 and
  say "Loaded fresh Supply onto the covered wagon (-$15 cash, +20 food).".
Carry out creating a JournalEntry: create a JournalEntry and say "Recorded a new milestone in the trail journal.".
Carry out deleting a Supply: delete target and say "Jettisoned Supply to lighten the wagon.".
Report examining a Supply: say "Wagon manifest verified (item, category, quantity, cost).".
