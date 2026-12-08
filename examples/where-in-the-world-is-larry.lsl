#lang lsl

Title is "Where in the World Is Larry?".
Subtitle is "Where in the World Is Larry? — Global Geography Clues & Interpol Pursuit".
Intro is "Leisure Suit Larry skipped out on Lefty's bar tab and fled overseas. Follow geography clues from Detective HQ across Paris, Tokyo, and Cairo, obtain the Interpol Warrant, and track Larry to his hideout.".
Default mode is "adventure".
Default scope is "room".
Theme is "noir".
Map title is "World Atlas".
Soundtrack is "la-midnight-rain".
Status shows Clue and Sighting.

# Domain Models & Properties
A Clue is a kind of thing.
A Clue has a required text called city and a text called hint and a text called artifact and a boolean called verified.

A Sighting is a kind of thing.
A Sighting has a required text called city and a text called witness and a text called trait and a date called recorded.

A CaseNote is a kind of thing.
A CaseNote has a required text called title and a markdown called summary and a boolean called closed.

# Relations
CaseDossier relates one CaseNote to various Clues.

# Rooms & Routes (Global Chase Circuit)
Detective HQ is a room at "/hq".
The description of Detective HQ is "ACME Gumshoe Bureau in San Francisco. Teletype ribbons report Larry boarded an international flight east across the Atlantic.".
The backdrop of Detective HQ is "motif:detective".
The visual prompt of Detective HQ is "1990s noir detective bureau in San Francisco with glowing world map, venetian blinds, and teletype machine.".
The exit east of Detective HQ is at 86, 36 size 11 by 38.

Paris Cafe is a room at "/paris".
Paris Cafe is east of Detective HQ.
The description of Paris Cafe is "Left Bank sidewalk bistro in France beside the Seine River, within sight of the iron lattice Eiffel Tower.".
The backdrop of Paris Cafe is "motif:paris".
The visual prompt of Paris Cafe is "Rainy Paris Left Bank sidewalk cafe beside the Seine with Eiffel Tower silhouette at dusk, noir adventure scene.".
The exit west of Paris Cafe is at 4, 36 size 11 by 38.
The exit east of Paris Cafe is at 86, 36 size 11 by 38.

Tokyo Neon Alley is a room at "/tokyo".
Tokyo Neon Alley is east of Paris Cafe.
The description of Tokyo Neon Alley is "Glowing Shinjuku ramen alley in Japan beneath vertical kanji neon signs near Tokyo Station and Mount Fuji rail lines.".
The backdrop of Tokyo Neon Alley is "motif:tokyo".
The visual prompt of Tokyo Neon Alley is "Glowing Shinjuku ramen alley in Tokyo at midnight under vertical neon signs and rain reflections, noir adventure scene.".
The exit west of Tokyo Neon Alley is at 4, 36 size 11 by 38.
The exit south of Tokyo Neon Alley is at 42, 84 size 16 by 14.

Cairo Bazaar is a room at "/cairo".
Cairo Bazaar is south of Tokyo Neon Alley.
The description of Cairo Bazaar is "Spice-scented Khan el-Khalili market in Egypt beside the Nile River, with the Great Pyramids of Giza glowing against dusk.".
The backdrop of Cairo Bazaar is "motif:cairo".
The visual prompt of Cairo Bazaar is "Lantern-lit Cairo Khan el-Khalili bazaar beside the Nile with Giza Pyramids against twilight sky, noir adventure scene.".
The exit north of Cairo Bazaar is at 42, 2 size 14 by 10.
The exit west of Cairo Bazaar is at 4, 36 size 11 by 38.
The exit south of Cairo Bazaar is at 42, 84 size 14 by 12.

Albuquerque Strip Mall is a room at "/albuquerque".
Albuquerque Strip Mall is south of Cairo Bazaar.
The description of Albuquerque Strip Mall is "Sun-baked New Mexico strip mall outside Saul Goodman's law office, smelling faintly of Los Pollos Hermanos fryer oil and desert dust.".
The backdrop of Albuquerque Strip Mall is "motif:street".
The visual prompt of Albuquerque Strip Mall is "1990s Albuquerque New Mexico strip mall dusk neon law office sign beside desert highway, noir adventure scene.".
The exit north of Albuquerque Strip Mall is at 42, 2 size 14 by 10.
The exit east of Albuquerque Strip Mall is at 86, 36 size 11 by 38.

Redmond Workgroups Lab is a room at "/redmond".
Redmond Workgroups Lab is east of Albuquerque Strip Mall.
The description of Redmond Workgroups Lab is "Fluorescent Pacific Northwest systems lab stacked with Windows for Workgroups 3.11 manuals, Token Ring hubs, and OS/2 Warp dual-boot towers.".
The backdrop of Redmond Workgroups Lab is "motif:office".
The visual prompt of Redmond Workgroups Lab is "1990s Redmond computer engineering lab with CRT monitors, Windows for Workgroups boxes, and OS/2 diskettes, noir adventure scene.".
The exit west of Redmond Workgroups Lab is at 4, 36 size 11 by 38.
The exit north of Redmond Workgroups Lab is at 42, 2 size 14 by 10.

Prague Old Town is a room at "/prague".
Prague Old Town is north of Redmond Workgroups Lab.
The description of Prague Old Town is "Cobblestone square beneath Prague's Astronomical Clock, humming with velvet-era spy chatter, OS/2 boot floppies, and emerald Absinthe glasses.".
The backdrop of Prague Old Town is "motif:paris".
The visual prompt of Prague Old Town is "Foggy Prague Old Town cobblestone square at midnight under Astronomical Clock lanterns, noir adventure scene.".
The exit south of Prague Old Town is at 42, 84 size 14 by 12.
The exit north of Prague Old Town is at 42, 2 size 14 by 10.

Oslo Fjord Lounge is a room at "/oslo".
Oslo Fjord Lounge is west of Cairo Bazaar.
Oslo Fjord Lounge is north of Prague Old Town.
The description of Oslo Fjord Lounge is "Scandinavian waterfront lounge in Norway beside the Oslofjord and sloping white marble roof of the Oslo Opera House.".
The backdrop of Oslo Fjord Lounge is "motif:oslo".
The visual prompt of Oslo Fjord Lounge is "Nordic waterfront lounge in Oslo overlooking misty Oslofjord and white marble Opera House roof at midnight, noir adventure scene.".
The exit east of Oslo Fjord Lounge is at 86, 36 size 11 by 38.
The exit south of Oslo Fjord Lounge is at 51, 84 size 14 by 12.

# Initial Things, Witnesses, Clues & Hotspots
The World Atlas is a map in Detective HQ.
The description of The World Atlas is "ACME global flight guide mapping /hq, /paris, /tokyo, /cairo, /albuquerque, /redmond, /prague, and /oslo. Cross-world portal: [Lefty's CRUD Bar](lsl://world/leftys-bar/bar) | [Oregon Trail](lsl://world/oregon-trail/independence).".
The hotspot of The World Atlas is at 14, 48 size 12 by 14.

Lighter Fluid is a thing in Detective HQ.
The description of Lighter Fluid is "A pocket flask of Lefty's Lighter Fluid for jumping straight back to [Lefty's CRUD Bar](lsl://world/leftys-bar/bar).".
The hotspot of Lighter Fluid is at 6, 76 size 10 by 12.

Chief Gumshoe is a person in Detective HQ.
The description of Chief Gumshoe is "Desk chief squinting over passport stamps and unpaid tavern receipts from Lefty's Bar.".
The hotspot of Chief Gumshoe is at 44, 34 size 14 by 28.

Larry Dossier is a CaseNote in Detective HQ with title "Operation Polyester Pursuit" and summary "Track Leisure Suit Larry across global capitals using geography clues and secure an Interpol Warrant before arresting him. Return portal: [Lefty's CRUD Bar](lsl://world/leftys-bar/bar)." and closed false.
The description of Larry Dossier is "Manila case folder stamped URGENT: track the white polyester fugitive.".
The hotspot of Larry Dossier is at 68, 58 size 12 by 12.

Departure Teletype is a Clue in Detective HQ with city "San Francisco" and hint "Flew east to the City of Light beside the Seine River, carrying crisp French Francs." and artifact "Airport Stub" and verified true.
The description of Departure Teletype is "Yellow ticker tape logging Larry's transatlantic departure toward the Seine River.".
The hotspot of Departure Teletype is at 28, 66 size 12 by 12.

Inspector Marcel is a person in Paris Cafe.
The description of Inspector Marcel is "Mustachioed French detective sipping espresso beside the Left Bank umbrella tables.".
The hotspot of Inspector Marcel is at 42, 34 size 14 by 28.

Bistro Receipt is a Clue in Paris Cafe with city "Paris" and hint "Exchanged French Francs for Japanese Yen and asked for Shinkansen bullet train timetables." and artifact "Cafe Receipt" and verified false.
The description of Bistro Receipt is "Espresso bill with Yen currency-exchange scribblings on the back. Examine or use to log lead.".
The hotspot of Bistro Receipt is at 68, 64 size 12 by 12.

Seine Sighting is a Sighting in Paris Cafe with city "Paris" and witness "Inspector Marcel" and trait "White polyester suit and gold medallion" and recorded "1991-09-12".
The description of Seine Sighting is "Witness sketch spotting Larry humming lounge jazz near the Eiffel Tower.".
The hotspot of Seine Sighting is at 20, 62 size 12 by 12.

Chef Kenji is a person in Tokyo Neon Alley.
The description of Chef Kenji is "Noodle counter chef tossing steaming bowls beneath buzzing Shinjuku neon.".
The hotspot of Chef Kenji is at 44, 34 size 14 by 28.

Shinkansen Stub is a Clue in Tokyo Neon Alley with city "Tokyo" and hint "Left a guidebook to the Nile River and Great Pyramids of Giza beside the soy bottle." and artifact "Bullet Train Ticket" and verified false.
The description of Shinkansen Stub is "Clipped rail pass stained with broth and Pyramid bookmarks. Examine or use to verify lead.".
The hotspot of Shinkansen Stub is at 70, 66 size 12 by 12.

Shinjuku Sighting is a Sighting in Tokyo Neon Alley with city "Tokyo" and witness "Chef Kenji" and trait "Sunglasses indoors and borrowed lounge kazoo" and recorded "1991-09-14".
The description of Shinjuku Sighting is "Sighting report filed after Larry asked about Sphinx souvenir discounts.".
The hotspot of Shinjuku Sighting is at 20, 64 size 12 by 12.

Merchant Nadia is a person in Cairo Bazaar.
The description of Merchant Nadia is "Curio merchant displaying brass astrolabes and airline schedules at Khan el-Khalili.".
The hotspot of Merchant Nadia is at 40, 34 size 14 by 28.

Interpol Warrant is a thing in Cairo Bazaar.
The description of Interpol Warrant is "Telexed international arrest warrant authorizing apprehension in Oslo, Norway. Use to stamp clearance.".
The hotspot of Interpol Warrant is at 72, 64 size 12 by 12.

Nile Postcard is a Clue in Cairo Bazaar with city "Cairo" and hint "Booked a detour south to Albuquerque before heading east toward Redmond, Prague, and Oslo." and artifact "Bazaar Postcard" and verified true.
The description of Nile Postcard is "Stamped postcard naming Albuquerque legal offices, Redmond networking labs, Prague Old Town, and Oslofjord ferries.".
The hotspot of Nile Postcard is at 20, 64 size 12 by 12.

Saul Goodman is a person in Albuquerque Strip Mall.
The description of Saul Goodman is "Fast-talking strip-mall attorney wearing a burgundy tie and Los Pollos Hermanos napkin tucked in his lapel.".
The hotspot of Saul Goodman is at 42, 34 size 14 by 28.

Burner Phone is a Clue in Albuquerque Strip Mall with city "Albuquerque" and hint "Heisenberg associate pager message ordering Windows for Workgroups and OS/2 gear east in Redmond." and artifact "Prepaid Flip Phone" and verified false.
The description of Burner Phone is "Cracked prepaid flip phone with voicemails mentioning Saul Goodman, Breaking Bad chemistry errands, and a Redmond server lab. Examine or use to log lead.".
The hotspot of Burner Phone is at 20, 64 size 12 by 12.

Pollos Cup is a Sighting in Albuquerque Strip Mall with city "Albuquerque" and witness "Saul Goodman" and trait "White polyester jacket beside a blue-sky cooler" and recorded "1991-09-16".
The description of Pollos Cup is "Yellow Los Pollos Hermanos soda cup scribbled with Heisenberg chemistry jokes and a 1990s BBS number.".
The hotspot of Pollos Cup is at 68, 64 size 12 by 12.

Lab Sysop is a person in Redmond Workgroups Lab.
The description of Lab Sysop is "Caffeine-powered systems operator wiring Windows for Workgroups 3.11 nodes next to an OS/2 Warp tower.".
The hotspot of Lab Sysop is at 42, 34 size 14 by 28.

Workgroups Manual is a Clue in Redmond Workgroups Lab with city "Redmond" and hint "Routing slip shipping Windows for Workgroups 3.11 and OS/2 Warp 3 floppies north to Prague." and artifact "Network Binder" and verified false.
The description of Workgroups Manual is "Dog-eared Windows for Workgroups 3.11 manual stuffed with OS/2 Warp install diskettes and a Prague customs tag. Examine or use to verify lead.".
The hotspot of Workgroups Manual is at 22, 64 size 12 by 12.

Warp Diskette is a Sighting in Redmond Workgroups Lab with city "Redmond" and witness "Lab Sysop" and trait "Asked for OS/2 Warp NetBIOS patches and Leisure Suit Larry cheat codes" and recorded "1991-09-18".
The description of Warp Diskette is "High-density 3.5-inch OS/2 Warp boot floppy labeled PRAGUE TELEPORT RELAY.".
The hotspot of Warp Diskette is at 68, 64 size 12 by 12.

Vltava Barkeep is a person in Prague Old Town.
The description of Vltava Barkeep is "Velvet-era barkeep pouring emerald Absinthe beneath a glowing Windows for Workgroups terminal.".
The hotspot of Vltava Barkeep is at 42, 34 size 14 by 28.

Absinthe Tab is a Clue in Prague Old Town with city "Prague" and hint "Paid in Czech Crowns for Absinthe and booked a north sleeper car to Oslo Fjord Lounge." and artifact "Absinthe Bar Tab" and verified false.
The description of Absinthe Tab is "Unpaid Prague Absinthe tab signed Larry, tucked inside an OS/2 Warp sleeve bound north for Oslo. Examine or use to verify lead.".
The hotspot of Absinthe Tab is at 22, 64 size 12 by 12.

Clocktower Snapshot is a Sighting in Prague Old Town with city "Prague" and witness "Vltava Barkeep" and trait "Bragged about beating Leisure Suit Larry on a 386SX running OS/2" and recorded "1991-09-20".
The description of Clocktower Snapshot is "Polaroid snapshot beneath the Astronomical Clock showing Larry holding an Absinthe glass.".
The hotspot of Clocktower Snapshot is at 68, 64 size 12 by 12.

Leisure Suit Larry is a person in Oslo Fjord Lounge.
The sprite of Leisure Suit Larry is "larry".
The description of Leisure Suit Larry is "The fugitive himself, nursing a sparkling cider while admiring the Oslo Opera House.".
The hotspot of Leisure Suit Larry is at 54, 34 size 14 by 28.

Arrest Memo is a CaseNote in Oslo Fjord Lounge with title "Larry Apprehended in Oslo" and summary "Located Leisure Suit Larry at Oslo Fjord Lounge after tracing geography clues through Paris, Tokyo, Cairo, Albuquerque, Redmond, and Prague. Return portal: [Lefty's CRUD Bar](lsl://world/leftys-bar/bar)." and closed false.
The sprite of Arrest Memo is "memo".
The description of Arrest Memo is "Signed Interpol custody form awaiting arrest confirmation in Oslo.".
The hotspot of Arrest Memo is at 70, 62 size 12 by 12.

Fjord Receipt is a Clue in Oslo Fjord Lounge with city "Oslo" and hint "Paid in Norwegian Kroner at the waterfront table overlooking Oslofjord." and artifact "Bar Coaster" and verified true.
The description of Fjord Receipt is "Coaster stamped Oslo Fjord Lounge matching Lefty's missing tab serial.".
The hotspot of Fjord Receipt is at 16, 58 size 12 by 12.

# Player Initial State
The player starts in Detective HQ.
The player starts not authenticated.
The player starts not paris-clue.
The player starts not tokyo-clue.
The player starts not albuquerque-clue.
The player starts not redmond-clue.
The player starts not prague-clue.

# Rulebooks (Before / Check / Instead / Carry out / Report)
Check entering Tokyo Neon Alley when the player is not paris-clue: refuse 401 with "No lead to Tokyo yet. Examine or use Bistro Receipt in Paris Cafe first.".
Check entering Cairo Bazaar when the player is not tokyo-clue: refuse 401 with "No lead to Cairo yet. Examine or use Shinkansen Stub in Tokyo Neon Alley first.".
Check entering Albuquerque Strip Mall when the player is not authenticated: refuse 401 with "Interpol Warrant required to pursue Larry south to Albuquerque. Use Interpol Warrant in Cairo Bazaar first.".
Check entering Redmond Workgroups Lab when the player is not albuquerque-clue: refuse 401 with "No lead to Redmond yet. Examine or use Burner Phone in Albuquerque Strip Mall first.".
Check entering Prague Old Town when the player is not redmond-clue: refuse 401 with "No lead to Prague yet. Examine or use Workgroups Manual in Redmond Workgroups Lab first.".
Check entering Oslo Fjord Lounge when the player is not authenticated: refuse 401 with "Interpol Warrant required to apprehend Larry in Oslo. Use Interpol Warrant in Cairo Bazaar first.".
Before creating a Clue when the player is not authenticated: refuse 401 with "Obtain the Interpol Warrant in Cairo Bazaar before filing official new clues.".
Before deleting a Clue when the player is not authenticated: refuse 401 with "Interpol clearance required to purge evidence.".

Instead of using Lighter Fluid: teleport to world "leftys-bar" at "/bar" and say "You spark a drop of Lighter Fluid and step out of the chase back into Lefty's Bar.".
Instead of using Bistro Receipt:
  set paris-clue to true and
  set verified of Bistro Receipt to true and
  say "Clue verified: Larry exchanged French Francs for Yen and headed east to Tokyo.".
Instead of using Shinkansen Stub:
  set tokyo-clue to true and
  set verified of Shinkansen Stub to true and
  say "Clue verified: Larry studied the Nile River and Giza Pyramids before flying south to Cairo.".
Instead of using Burner Phone:
  set albuquerque-clue to true and
  set verified of Burner Phone to true and
  say "Clue verified: Saul Goodman's burner phone logs point east to Redmond Workgroups Lab.".
Instead of using Workgroups Manual:
  set redmond-clue to true and
  set verified of Workgroups Manual to true and
  say "Clue verified: Windows for Workgroups and OS/2 Warp shipping labels trace Larry north to Prague.".
Instead of using Absinthe Tab:
  set prague-clue to true and
  set verified of Absinthe Tab to true and
  say "Clue verified: Prague Absinthe receipt confirms Larry hopped a sleeper north to Oslo Fjord Lounge.".
Instead of using Interpol Warrant when the player is not authenticated: set authenticated to true and say "Interpol Warrant stamped for global pursuit. Head south to Albuquerque or west to Oslo Fjord Lounge to intercept Larry.".
Instead of using Interpol Warrant when the player is authenticated: say "Interpol Warrant is already stamped for global pursuit. Head south to Albuquerque or west to Oslo Fjord Lounge to intercept Larry.".
Instead of using Arrest Memo: set closed of Arrest Memo to true and say "You stamp the Arrest Memo closed and cuff Leisure Suit Larry for extradition to Lefty's Bar.".
Instead of using The World Atlas: say "Flight Network: /hq (Detective HQ) -> /paris (Paris Cafe) -> /tokyo (Tokyo Neon Alley) -> /cairo (Cairo Bazaar) -> /albuquerque (Albuquerque Strip Mall) -> /redmond (Redmond Workgroups Lab) -> /prague (Prague Old Town) -> /oslo (Oslo Fjord Lounge).".

Report examining Bistro Receipt:
  set paris-clue to true and
  set verified of Bistro Receipt to true and
  say "Clue verified: Larry exchanged French Francs for Yen and headed east to Tokyo.".
Report examining Shinkansen Stub:
  set tokyo-clue to true and
  set verified of Shinkansen Stub to true and
  say "Clue verified: Larry studied the Nile River and Giza Pyramids before flying south to Cairo.".
Report examining Burner Phone:
  set albuquerque-clue to true and
  set verified of Burner Phone to true and
  say "Clue verified: Saul Goodman's burner phone logs point east to Redmond Workgroups Lab.".
Report examining Workgroups Manual:
  set redmond-clue to true and
  set verified of Workgroups Manual to true and
  say "Clue verified: Windows for Workgroups and OS/2 Warp shipping labels point north to Prague.".
Report examining Absinthe Tab:
  set prague-clue to true and
  set verified of Absinthe Tab to true and
  say "Clue verified: Prague Absinthe receipt confirms Larry hopped a sleeper north to Oslo Fjord Lounge.".
Report going when the player is in Oslo Fjord Lounge: move Lighter Fluid to Oslo Fjord Lounge.
Report going when the player is in Detective HQ: move Lighter Fluid to Detective HQ.

Instead of talking to Chief Gumshoe: say "Chief Gumshoe taps the globe: Follow French Francs and the Seine River east to Paris Cafe, then trace every currency and landmark clue.".
Instead of talking to Inspector Marcel: say "Marcel adjusts his beret: The man in polyester asked for Yen and the Shinkansen. Examine or use Bistro Receipt to unlock Tokyo.".
Instead of talking to Chef Kenji: say "Kenji grins: He dropped a Giza Pyramids brochure while slurping ramen. Examine or use Shinkansen Stub to trace him south to Cairo.".
Instead of talking to Merchant Nadia: say "Nadia points south and west: Stamp your Interpol Warrant first, then either fly straight west to Oslo or chase his detour south to Albuquerque.".
Instead of talking to Saul Goodman: say "Saul Goodman adjusts his lapel: Better Call Saul? Sure, pal, even Heisenberg and Los Pollos Hermanos couldn't hide that polyester suit. Examine or use Burner Phone for Redmond.".
Instead of talking to Lab Sysop: say "The Sysop reboots an OS/2 Warp box: Larry grabbed Windows for Workgroups 3.11 manuals and fled north to Prague. Examine or use Workgroups Manual.".
Instead of talking to Vltava Barkeep: say "The barkeep wipes an Absinthe glass: He boasted about running OS/2 and Windows for Workgroups before boarding north for Oslo. Examine or use Absinthe Tab.".
Instead of talking to Leisure Suit Larry: set closed of Arrest Memo to true and say "Larry sighs: Alright, alright, gumshoe — you found me in Oslo! Put Lefty's tab on my Interpol voucher.".

Carry out creating a Clue: create a Clue on CaseDossier and say "Logged new Clue into the CaseDossier.".
Carry out creating a CaseNote: create a CaseNote and say "Filed new CaseNote at Detective HQ.".
Carry out deleting a Clue: delete target and say "Archived Clue from active evidence.".
Report examining a Clue: say "Evidence chain verified (city, hint, artifact, verified).".
