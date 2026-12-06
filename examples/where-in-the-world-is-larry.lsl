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
The exit north of Cairo Bazaar is at 42, 12 size 16 by 16.
The exit west of Cairo Bazaar is at 4, 36 size 11 by 38.

Oslo Fjord Lounge is a room at "/oslo".
Oslo Fjord Lounge is west of Cairo Bazaar.
The description of Oslo Fjord Lounge is "Scandinavian waterfront lounge in Norway beside the Oslofjord and sloping white marble roof of the Oslo Opera House.".
The backdrop of Oslo Fjord Lounge is "motif:oslo".
The visual prompt of Oslo Fjord Lounge is "Nordic waterfront lounge in Oslo overlooking misty Oslofjord and white marble Opera House roof at midnight, noir adventure scene.".
The exit east of Oslo Fjord Lounge is at 86, 36 size 11 by 38.

# Initial Things, Witnesses, Clues & Hotspots
The World Atlas is a map in Detective HQ.
The description of The World Atlas is "ACME global flight guide mapping /hq, /paris, /tokyo, /cairo, and /oslo.".
The hotspot of The World Atlas is at 14, 52 size 12 by 14.

Chief Gumshoe is a person in Detective HQ.
The description of Chief Gumshoe is "Desk chief squinting over passport stamps and unpaid tavern receipts from Lefty's Bar.".
The hotspot of Chief Gumshoe is at 44, 34 size 14 by 28.

Larry Dossier is a CaseNote in Detective HQ with title "Operation Polyester Pursuit" and summary "Track Leisure Suit Larry across global capitals using geography clues and secure an Interpol Warrant before arresting him." and closed false.
The description of Larry Dossier is "Manila case folder stamped URGENT: track the white polyester fugitive.".
The hotspot of Larry Dossier is at 68, 58 size 12 by 12.

Departure Teletype is a Clue in Detective HQ with city "San Francisco" and hint "Flew east to the City of Light beside the Seine River, carrying crisp Euros." and artifact "Airport Stub" and verified true.
The description of Departure Teletype is "Yellow ticker tape logging Larry's transatlantic departure toward the Seine River.".
The hotspot of Departure Teletype is at 28, 66 size 12 by 12.

Inspector Marcel is a person in Paris Cafe.
The description of Inspector Marcel is "Mustachioed French detective sipping espresso beside the Left Bank umbrella tables.".
The hotspot of Inspector Marcel is at 42, 34 size 14 by 28.

Bistro Receipt is a Clue in Paris Cafe with city "Paris" and hint "Exchanged Euros for Japanese Yen and asked for Shinkansen bullet train timetables." and artifact "Cafe Receipt" and verified false.
The description of Bistro Receipt is "Espresso bill with Yen currency-exchange scribblings on the back. Use to log lead.".
The hotspot of Bistro Receipt is at 68, 64 size 12 by 12.

Seine Sighting is a Sighting in Paris Cafe with city "Paris" and witness "Inspector Marcel" and trait "White polyester suit and gold medallion" and recorded "1991-09-12".
The description of Seine Sighting is "Witness sketch spotting Larry humming lounge jazz near the Eiffel Tower.".
The hotspot of Seine Sighting is at 20, 62 size 12 by 12.

Chef Kenji is a person in Tokyo Neon Alley.
The description of Chef Kenji is "Noodle counter chef tossing steaming bowls beneath buzzing Shinjuku neon.".
The hotspot of Chef Kenji is at 44, 34 size 14 by 28.

Shinkansen Stub is a Clue in Tokyo Neon Alley with city "Tokyo" and hint "Left a guidebook to the Nile River and Great Pyramids of Giza beside the soy bottle." and artifact "Bullet Train Ticket" and verified false.
The description of Shinkansen Stub is "Clipped rail pass stained with broth and Pyramid bookmarks. Use to verify lead.".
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

Nile Postcard is a Clue in Cairo Bazaar with city "Cairo" and hint "Booked a northbound flight to a Scandinavian capital on a fjord known for Viking ships and Kroner." and artifact "Bazaar Postcard" and verified true.
The description of Nile Postcard is "Stamped postcard naming Viking Ship Museum and Oslofjord ferries.".
The hotspot of Nile Postcard is at 20, 64 size 12 by 12.

Leisure Suit Larry is a person in Oslo Fjord Lounge.
The description of Leisure Suit Larry is "The fugitive himself, nursing a sparkling cider while admiring the Oslo Opera House.".
The hotspot of Leisure Suit Larry is at 48, 36 size 14 by 28.

Arrest Memo is a CaseNote in Oslo Fjord Lounge with title "Larry Apprehended in Oslo" and summary "Located Leisure Suit Larry at Oslo Fjord Lounge after tracing geography clues through Paris, Tokyo, and Cairo." and closed true.
The description of Arrest Memo is "Signed Interpol custody form closing the international chase.".
The hotspot of Arrest Memo is at 72, 62 size 12 by 12.

Fjord Receipt is a Clue in Oslo Fjord Lounge with city "Oslo" and hint "Paid in Norwegian Kroner at the waterfront table overlooking Oslofjord." and artifact "Bar Coaster" and verified true.
The description of Fjord Receipt is "Coaster stamped Oslo Fjord Lounge matching Lefty's missing tab serial.".
The hotspot of Fjord Receipt is at 22, 64 size 12 by 12.

# Player Initial State
The player starts in Detective HQ.
The player starts not authenticated.
The player starts not paris-clue.
The player starts not tokyo-clue.

# Rulebooks (Before / Check / Instead / Carry out / Report)
Check entering Tokyo Neon Alley when the player is not paris-clue: refuse 401 with "No lead to Tokyo yet. Inspect and use Bistro Receipt in Paris Cafe first.".
Check entering Cairo Bazaar when the player is not tokyo-clue: refuse 401 with "No lead to Cairo yet. Inspect and use Shinkansen Stub in Tokyo Neon Alley first.".
Check entering Oslo Fjord Lounge when the player is not authenticated: refuse 401 with "Interpol Warrant required to apprehend Larry in Oslo. Use Interpol Warrant in Cairo Bazaar first.".
Before creating a Clue when the player is not authenticated: refuse 401 with "Obtain the Interpol Warrant in Cairo Bazaar before filing official new clues.".
Before deleting a Clue when the player is not authenticated: refuse 401 with "Interpol clearance required to purge evidence.".

Instead of using Bistro Receipt: set paris-clue to true and say "Clue verified: Larry exchanged Euros for Yen and headed east to Tokyo.".
Instead of using Shinkansen Stub: set tokyo-clue to true and say "Clue verified: Larry studied the Nile River and Giza Pyramids before flying south to Cairo.".
Instead of using Interpol Warrant: set authenticated to true and say "Interpol Warrant stamped for Oslo, Norway. Fly west from Cairo Bazaar or use The World Atlas to intercept Larry.".
Instead of using The World Atlas: say "Flight Network: /hq (Detective HQ) -> /paris (Paris Cafe) -> /tokyo (Tokyo Neon Alley) -> /cairo (Cairo Bazaar) -> /oslo (Oslo Fjord Lounge).".

Instead of talking to Chief Gumshoe: say "Chief Gumshoe taps the globe: Follow Euros and the Seine River east to Paris Cafe, then trace every currency and landmark clue.".
Instead of talking to Inspector Marcel: say "Marcel adjusts his beret: The man in polyester asked for Yen and the Shinkansen. Verify Bistro Receipt to unlock Tokyo.".
Instead of talking to Chef Kenji: say "Kenji grins: He dropped a Giza Pyramids brochure while slurping ramen. Use Shinkansen Stub to trace him south to Cairo.".
Instead of talking to Merchant Nadia: say "Nadia points north: He bought wool gloves for Oslofjord and Viking ships, paying in Kroner. Stamp your Interpol Warrant before flying west.".
Instead of talking to Leisure Suit Larry: say "Larry sighs: Alright, alright, gumshoe — you found me in Oslo! Put Lefty's tab on my Interpol voucher.".

Carry out creating a Clue: create a Clue on CaseDossier and say "Logged new Clue into the CaseDossier.".
Carry out creating a CaseNote: create a CaseNote and say "Filed new CaseNote at Detective HQ.".
Carry out deleting a Clue: delete target and say "Archived Clue from active evidence.".
Report examining a Clue: say "Evidence chain verified (city, hint, artifact, verified).".
