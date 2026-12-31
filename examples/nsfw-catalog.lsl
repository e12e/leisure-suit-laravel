#lang lsl

Title is "NextStar For Workgroups 3.11".
Subtitle is "Enterprise Industrial Supply Catalog (NSFW)".
Intro is "1,024-SKU offline browser storefront for NextStar For Workgroups 3.11 with real local WebP product images (paired with the 1,008,768-SKU standalone Racket CS and SQLite WAL server in e12e/open-letter-web-devs). Filter categories, search SKUs, log a purchase requisition, inspect 4-store Docker telemetry, or switch between Web, Game, and Build modes.".
Default mode is "browse".
Default scope is "all".
Theme is "editorial".
Design is "catalog-store".
Map title is "Catalog Directory".
Soundtrack is "pina-colada-cove".
Status shows Product and Requisition.

Include "auth".
Include "terminal".

# Domain Models & Properties
A Product is a kind of content.
A Product has a required text called title and a unique slug called slug and a text called category and a text called price and a text called image and a text called summary and a markdown called body and a boolean called published.

A Requisition is a kind of content.
A Requisition has a required text called po-number and a text called cost-center and a text called status and a markdown called notes and a boolean called published.

A WorkgroupNotice is a kind of content.
A WorkgroupNotice has a required text called title and a unique slug called slug and a text called catalog-pack and a markdown called body and a boolean called published.

# Rooms & Routes
Catalog is a room at "/catalog".
The description of Catalog is "Main industrial supply storefront grid listing 12 curated SKUs across Tool Storage, Hand Tools, Test & Measurement, PPE & Safety, Fasteners & Hardware, Power Distribution, Material Handling, and Server Racks, with exits east to Requisitions, north to Telemetry, and south to Architecture.".
The backdrop of Catalog is "motif:office".
The visual prompt of Catalog is "Crisp modular steel shelving in an industrial distribution showroom with catalog binders and workgroup terminal, minimalist Swiss editorial illustration.".
The exit east of Catalog is at 87, 34 size 11 by 40.
The exit north of Catalog is at 40, 8 size 16 by 14.
The exit south of Catalog is at 40, 84 size 16 by 14.

Requisitions is a room at "/order".
Requisitions is east of Catalog.
The description of Requisitions is "Workgroup purchase order desk for reviewing and recording SQLite-style requisition records and PO approvals.".
The backdrop of Requisitions is "motif:studio".
The visual prompt of Requisitions is "Ordered procurement workstation with printed purchase requisitions, SKU manifests, and clean brass desk lamp, minimalist Swiss editorial illustration.".
The exit west of Requisitions is at 3, 34 size 11 by 40.

Telemetry is a room at "/analytics".
Telemetry is north of Catalog.
The description of Telemetry is "Performance ledger summarizing the 1-vCPU ARM64 Docker apples-to-apples comparison across nsfw-lsl, data-faster-go, datastar-js, and Remix 3.".
The backdrop of Telemetry is "motif:archive".
The visual prompt of Telemetry is "Technical operations wall displaying monochrome throughput tables, latency readouts, and printed benchmark sheets, minimalist Swiss editorial illustration.".
The exit south of Telemetry is at 42, 84 size 16 by 14.

Architecture is a room at "/architecture".
Architecture is south of Catalog.
The description of Architecture is "Engineering notes detailing multi-stage raco exe builds, Phase-1 Zope TAL/METAL templates, dual SQLite WAL connections, and wire-byte HTTP/1.1 caching.".
The backdrop of Architecture is "motif:archive".
The visual prompt of Architecture is "Quiet systems architecture desk with bound technical schematics, TAL template diagrams, and archival folios, minimalist Swiss editorial illustration.".
The exit north of Architecture is at 42, 10 size 16 by 14.

# Initial Entities & Hotspots
Catalog Directory is a map in Catalog.
The description of Catalog Directory is "NextStar For Workgroups 3.11 routes: /catalog (Catalog, center), /order (Requisitions, east), /analytics (Telemetry, north), and /architecture (Architecture, south). Portals: [Lefty's CRUD Bar](lsl://world/leftys-bar/bar), [Blog & Wiki](lsl://world/blog-wiki/site), and [Northwind Studio](lsl://world/client-homepage/studio).".
The hotspot of Catalog Directory is at 8, 50 size 14 by 14.

Workgroup Badge is a thing in Catalog.
The description of Workgroup Badge is "An operator access card unlocking local catalog SKU and purchase requisition editing in browser IndexedDB.".
The hotspot of Workgroup Badge is at 64, 72 size 14 by 12.

Lighter Fluid is a thing in Catalog.
The description of Lighter Fluid is "A tarnished lighter-fluid flask emitting a direct return portal back to [Lefty's CRUD Bar](lsl://world/leftys-bar/bar).".
The hotspot of Lighter Fluid is at 8, 72 size 14 by 12.

Catalog Overview is a WorkgroupNotice in Catalog with title "NextStar For Workgroups 3.11 Showcase" and slug "catalog-overview" and catalog-pack "./assets/nsfw/catalog-pack.json" and body "## Offline 1,024-SKU Catalog vs. Native 1,008,768-SKU Server\n\nThis storefront ships 1,024 real NextStar SKUs with deduplicated local 96px WebP product images via `./assets/nsfw/catalog-pack.json` (plus 12 editable `#lang lsl` CRUD records in browser IndexedDB or Edge D1).\n\nThe full 1,008,768-SKU standalone server with SQLite WAL, Phase-1 compiled Zope TAL/METAL templates (`0 B` client JS), opt-in `:param~` WAF rules, and all 2,587 mirrored local/CDN WebP images (`50 MB`) lives in [`e12e/open-letter-web-devs`](https://github.com/e12e/open-letter-web-devs) (`nsfw-lsl/`, run locally via Docker or Racket CLI).\n\n- Review [[benchmark-telemetry|1-vCPU Docker Benchmark Telemetry]]\n- Read [[zero-js-architecture|Five Production Tuning Patterns]]\n- Check [[requisition-policy|Workgroup Requisition Policy]] or return to [Lefty's CRUD Bar](lsl://world/leftys-bar/bar)." and published true.
The description of Catalog Overview is "Overview contrasting this 12-SKU browser storefront with the standalone 1,008,768-SKU nsfw-lsl binary.".
The hotspot of Catalog Overview is at 12, 24 size 14 by 14.

Canvas Tool Bag is a Product in Catalog with title "Heavy-Duty Canvas Zipper Tool Bag" and slug "canvas-tool-bag" and category "Tool Storage" and price "$24.50" and image "./assets/nsfw/tool-storage.svg" and summary "Reinforced 24-oz cotton canvas zipper pouch with brass hardware for hand tools and calibration probes." and body "## Heavy-Duty Canvas Zipper Tool Bag\n\n- **Category:** Tool Storage\n- **Unit Price:** \$24.50\n- **Material:** 24-oz water-repellent duck canvas with gusseted base\n- **Part Reference:** Exemplar fixture item from the 1,008,768-SKU NextStar catalog.\n\nReturn to [[catalog-overview|NextStar For Workgroups 3.11 Showcase]] or inspect [[benchmark-telemetry|1-vCPU Docker Benchmark Telemetry]]." and published true.
The description of Canvas Tool Bag is "Reinforced 24-oz cotton canvas zipper tool bag ($24.50, Tool Storage).".
The hotspot of Canvas Tool Bag is at 32, 28 size 14 by 14.

Modular Drawer Cabinet is a Product in Catalog with title "12-Drawer Steel Modular Parts Cabinet" and slug "modular-drawer-cabinet" and category "Tool Storage" and price "$164.00" and image "./assets/nsfw/tool-storage.svg" and summary "Powder-coated cold-rolled steel parts organizer with full-extension ball-bearing slides and label frames." and body "## 12-Drawer Steel Modular Parts Cabinet\n\n- **Category:** Tool Storage\n- **Unit Price:** \$164.00\n- **Load Rating:** 45 lbs per drawer, interlocking stack pins\n- **Finish:** Workgroups Shop Teal powder coat over 18-gauge steel." and published true.
The description of Modular Drawer Cabinet is "12-drawer cold-rolled steel parts cabinet ($164.00, Tool Storage).".
The hotspot of Modular Drawer Cabinet is at 24, 52 size 12 by 12.

Precision Torque Wrench is a Product in Catalog with title "3/8-Inch Drive Precision Torque Wrench" and slug "precision-torque-wrench" and category "Hand Tools" and price "$89.00" and image "./assets/nsfw/hand-tools.svg" and summary "Dual-scale micrometer click torque wrench calibrated to +/- 3% CW accuracy (10-100 ft-lbs)." and body "## 3/8-Inch Drive Precision Torque Wrench\n\n- **Category:** Hand Tools\n- **Unit Price:** \$89.00\n- **Calibration:** NIST-traceable +/- 3% clockwise accuracy (ISO 6789)\n- **Housing:** Chrome-vanadium alloy ratchet head with knurled locking collar.\n\nInspect related catalog overview in [[catalog-overview|NextStar For Workgroups 3.11 Showcase]]." and published true.
The description of Precision Torque Wrench is "Dual-scale 3/8-inch drive click torque wrench ($89.00, Hand Tools).".
The hotspot of Precision Torque Wrench is at 52, 28 size 14 by 14.

Insulated Driver Set is a Product in Catalog with title "VDE 1000V Insulated Precision Driver Set" and slug "insulated-driver-set" and category "Hand Tools" and price "$54.25" and image "./assets/nsfw/hand-tools.svg" and summary "8-piece IEC 60900 rated slotted, Phillips, and Torx electrical screwdrivers with ergonomic cushion grips." and body "## VDE 1000V Insulated Precision Driver Set\n\n- **Category:** Hand Tools\n- **Unit Price:** \$54.25\n- **Rating:** Individually tested to 10,000V AC / rated 1,000V AC\n- **Tips:** Black-oxide hardened chrome-molybdenum shafts." and published true.
The description of Insulated Driver Set is "8-piece VDE 1000V insulated screwdriver set ($54.25, Hand Tools).".
The hotspot of Insulated Driver Set is at 68, 28 size 12 by 12.

True-RMS Multimeter is a Product in Catalog with title "Industrial True-RMS Clamp Multimeter" and slug "true-rms-multimeter" and category "Test & Measurement" and price "$129.00" and image "./assets/nsfw/test-measurement.svg" and summary "CAT IV 600V True-RMS digital clamp meter for AC/DC current, voltage, resistance, and continuity." and body "## Industrial True-RMS Clamp Multimeter\n\n- **Category:** Test & Measurement\n- **Unit Price:** \$129.00\n- **Safety Rating:** CAT IV 600V / CAT III 1000V\n- **Display:** Backlit 6000-count LCD with inrush capture.\n\nInspect full server architecture notes in [[zero-js-architecture|Five Production Tuning Patterns]]." and published true.
The description of True-RMS Multimeter is "CAT IV 600V True-RMS industrial clamp multimeter ($129.00, Test & Measurement).".
The hotspot of True-RMS Multimeter is at 38, 52 size 14 by 14.

Digital Vernier Caliper is a Product in Catalog with title "IP67 Stainless Digital Caliper (0-150 mm)" and slug "digital-vernier-caliper" and category "Test & Measurement" and price "$74.50" and image "./assets/nsfw/test-measurement.svg" and summary "Coolant-proof hardened stainless steel digital caliper with 0.01 mm resolution and absolute origin." and body "## IP67 Stainless Digital Caliper (0-150 mm)\n\n- **Category:** Test & Measurement\n- **Unit Price:** \$74.50\n- **Protection:** IP67 sealed against shop coolant and dust\n- **Accuracy:** +/- 0.02 mm across full 150 mm travel." and published true.
The description of Digital Vernier Caliper is "IP67 stainless 150 mm digital vernier caliper ($74.50, Test & Measurement).".
The hotspot of Digital Vernier Caliper is at 48, 66 size 12 by 12.

Safety Goggles is a Product in Catalog with title "Anti-Fog Indirect-Vent Safety Goggles" and slug "safety-goggles" and category "PPE & Safety" and price "$14.75" and image "./assets/nsfw/ppe-safety.svg" and summary "Polycarbonate wrap-around lens with indirect perimeter vents and adjustable elastic strap." and body "## Anti-Fog Indirect-Vent Safety Goggles\n\n- **Category:** PPE & Safety\n- **Unit Price:** \$14.75\n- **Standard:** ANSI Z87.1 high-impact chemical splash rating\n- **Coating:** Permanent interior anti-fog treatment.\n\nReview [[requisition-policy|Workgroup Requisition Policy]] to log unit orders." and published true.
The description of Safety Goggles is "ANSI Z87.1 anti-fog indirect-vent safety goggles ($14.75, PPE & Safety).".
The hotspot of Safety Goggles is at 54, 52 size 14 by 14.

Lockout Tagout Kit is a Product in Catalog with title "Electrical Lockout Tagout Station (24-Piece)" and slug "lockout-tagout-kit" and category "PPE & Safety" and price "$112.00" and image "./assets/nsfw/ppe-safety.svg" and summary "OSHA 1910.147 compliance wall station with keyed-different safety padlocks, hasps, and breaker clamps." and body "## Electrical Lockout Tagout Station (24-Piece)\n\n- **Category:** PPE & Safety\n- **Unit Price:** \$112.00\n- **Compliance:** OSHA 29 CFR 1910.147 energy control kit\n- **Contents:** 6 non-conductive padlocks, 2 steel hasps, 12 laminated tags, and universal circuit-breaker lockouts." and published true.
The description of Lockout Tagout Kit is "24-piece OSHA lockout tagout safety station ($112.00, PPE & Safety).".
The hotspot of Lockout Tagout Kit is at 72, 52 size 12 by 12.

Stainless Hex Cap Screws is a Product in Catalog with title "M8 x 30 mm 316 Stainless Hex Cap Screws (Box of 100)" and slug "stainless-hex-cap-screws" and category "Fasteners & Hardware" and price "$31.80" and image "./assets/nsfw/fasteners-hardware.svg" and summary "Marine-grade A4-70 316 stainless steel ISO 4017 full-thread hex bolts for corrosive environments." and body "## M8 x 30 mm 316 Stainless Hex Cap Screws (Box of 100)\n\n- **Category:** Fasteners & Hardware\n- **Unit Price:** \$31.80\n- **Alloy:** AISI 316 / A4-70 austenitic stainless steel\n- **Standard:** ISO 4017 / DIN 933 coarse metric 1.25 mm pitch." and published true.
The description of Stainless Hex Cap Screws is "Box of 100 M8x30 316 stainless hex cap screws ($31.80, Fasteners & Hardware).".
The hotspot of Stainless Hex Cap Screws is at 24, 68 size 12 by 12.

Metered Rack PDU is a Product in Catalog with title "1U Metered Horizontal Rack PDU (12-Outlet, 20A)" and slug "metered-rack-pdu" and category "Power Distribution" and price "$218.00" and image "./assets/nsfw/power-distribution.svg" and summary "19-inch rackmount NEMA 5-20R power distribution unit with digital RMS load meter and L5-20P twist-lock cord." and body "## 1U Metered Horizontal Rack PDU (12-Outlet, 20A)\n\n- **Category:** Power Distribution\n- **Unit Price:** \$218.00\n- **Input:** NEMA L5-20P locking plug, 10 ft 12 AWG cord\n- **Protection:** Dual-pole hydraulic-magnetic breaker with real-time LED ammeter." and published true.
The description of Metered Rack PDU is "1U 20A metered horizontal rack PDU ($218.00, Power Distribution).".
The hotspot of Metered Rack PDU is at 36, 68 size 12 by 12.

Steel Drum Cart is a Product in Catalog with title "55-Gallon Welded Steel Drum Dolly & Cart" and slug "steel-drum-cart" and category "Material Handling" and price "$245.00" and image "./assets/nsfw/material-handling.svg" and summary "1,000-lb capacity powder-coated tubular steel drum truck with dual 10-inch polyolefin wheels and kickstands." and body "## 55-Gallon Welded Steel Drum Dolly & Cart\n\n- **Category:** Material Handling\n- **Unit Price:** \$245.00\n- **Capacity:** 1,000 lbs static and rolling load\n- **Frame:** 1.25-inch Schedule 40 welded steel with spring-loaded chime hook." and published true.
The description of Steel Drum Cart is "1,000-lb welded steel 55-gallon drum cart ($245.00, Material Handling).".
The hotspot of Steel Drum Cart is at 48, 28 size 12 by 12.

Open Frame Server Rack is a Product in Catalog with title "42U 4-Post EIA-310 Open-Frame Server Rack" and slug "open-frame-server-rack" and category "Server Racks & Enclosures" and price "$489.00" and image "./assets/nsfw/server-racks.svg" and summary "Adjustable-depth 22 to 36 inch 4-post equipment rack with numbered square cage-nut rails and grounding lugs." and body "## 42U 4-Post EIA-310 Open-Frame Server Rack\n\n- **Category:** Server Racks & Enclosures\n- **Unit Price:** \$489.00\n- **Load Capacity:** 2,200 lbs stationary on leveling feet\n- **Hardware:** Includes 50 M6 cage nuts, screws, and vertical cable management rings." and published true.
The description of Open Frame Server Rack is "42U 4-post EIA-310 open-frame server rack ($489.00, Server Racks & Enclosures).".
The hotspot of Open Frame Server Rack is at 76, 68 size 12 by 12.

Sample Purchase Order is a Requisition in Requisitions with po-number "PO-1995-0311" and cost-center "WORKGROUP-OPS" and status "Approved" and notes "## Requisition PO-1995-0311\n\n- **Cost Center:** WORKGROUP-OPS\n- **Status:** Approved\n- **Items:** 4x Heavy-Duty Canvas Zipper Tool Bag, 2x Industrial True-RMS Clamp Multimeter\n- **Commit Path:** In native `nsfw-lsl`, cart updates execute inside immediate SQLite WAL write transactions followed by POST/Redirect/GET with `0 B` client JS." and published true.
The description of Sample Purchase Order is "Approved sample workgroup requisition PO-1995-0311 for WORKGROUP-OPS.".
The hotspot of Sample Purchase Order is at 24, 34 size 18 by 18.

Requisition Policy is a WorkgroupNotice in Requisitions with title "Workgroup Requisition Policy" and slug "requisition-policy" and body "## Workgroup Requisition Policy\n\nAll purchase requisitions validate SKU availability, compute line-item totals server-side, and commit inside single SQLite WAL transactions.\n\nTap **Workgroup Badge** in Catalog (or sign in) before creating or editing `Product` or `Requisition` entries." and published true.
The description of Requisition Policy is "Server-side validation and SQLite WAL commit policy for purchase requisitions.".
The hotspot of Requisition Policy is at 56, 34 size 18 by 18.

Benchmark Telemetry is a WorkgroupNotice in Telemetry with title "1-vCPU Docker Benchmark Telemetry" and slug "benchmark-telemetry" and body "## 4-Store Apples-to-Apples Docker Comparison (1,008,768 SKUs, 2026-12-30)\n\nMeasured back-to-back on the same Colima ARM64 Linux host (`--cpuset-cpus=0 --memory=6g` store container, `oha` on `--cpuset-cpus=1`, `SECONDS_PER=10`, identical `data.zip` import and local `/img/{48,256}` WebP mirror):\n\n| Store | Image Size | Static c=64 | Static c=512 | Auth c=64 | Uncached-1M c=64 | Peak RSS (Auth) |\n|---|---:|---:|---:|---:|---:|---:|\n| NSFW-LSL (`d457e73`, `br`) | 67.5 MB | 89,459 rps | 90,093 rps | 2,450 rps | 4,873 rps* | 261 MB |\n| `datastar-js` (Bun + Hono) | 258.4 MB | 136,481 rps | 39,035 rps | 2,288 rps | 2,661 rps | 136 MB |\n| `data-faster-go` (Go 1.25 + templ) | 113.3 MB | 68,936 rps | 65,635 rps | 1,983 rps | 1,787 rps | 33 MB |\n| `Remix 3` (Node 24, `PAGE_CACHE=0`) | 157.3 MB | 409 rps | 170 rps | 536 rps | 744 rps | 400 MB |\n\n*Caddy 2.11 TLS (`0.00%` err, `c=64`): `nsfw` `h1` `15,555 rps` (`p95` `7.63 ms`), `h2` `10,660 rps` (`p95` `12.74 ms`). Dynamic `uncached-1m` `nsfw` error rate dropped from `4.13%` to `0.17%` (`4/2,000` URLs containing literal quotes encoded to `%22` by `oha`); `auth` and static runs are `0.00%` errors." and published true.
The description of Benchmark Telemetry is "1-vCPU ARM64 Docker parity numbers and harness methodology across all four stores.".
The hotspot of Benchmark Telemetry is at 38, 34 size 22 by 20.

Zero-JS Architecture is a WorkgroupNotice in Architecture with title "Five Production Tuning Patterns" and slug "zero-js-architecture" and body "## Scaling `#lang lsl` + TAL/METAL to 72k req/s\n\n1. **Multi-stage `raco exe` + `raco distribute`:** Strips compiler sources and static `.lsl`/`.html` files out of the runtime container (`232.1 MB` -> `67.1 MB`, `-43.4%` vs Go).\n2. **Phase-1 Zope TAL/METAL (`lsl/lang/tal`):** Parses `.html` templates into SXML literals at compile time.\n3. **Dual `kill-safe-connection` SQLite WAL + covering indexes:** Eliminates `virtual-connection` thread pinning and table lookups (`1.00 ms` p95 at `c=64`).\n4. **Direct `racket/tcp` HTTP/1.1 keep-alive + wire-byte cache:** Bypasses per-request `web-server` allocation on hot catalog routes.\n5. **Lock-free `box-cas!` telemetry + static `require`:** Eliminates mutex contention and runtime `dynamic-require` resolution.\n\nSee [Chapter 11 in the LSL Tutorial Wiki](lsl://world/webapp-tutorial/wiki) (`docs/tutorial/11-nsfw-high-performance-catalog.md`) for full source listings." and published true.
The description of Zero-JS Architecture is "Summary of the five production optimization patterns from Chapter 11.".
The hotspot of Zero-JS Architecture is at 38, 36 size 22 by 20.

# Player Initial State
The player starts in Catalog.
The player starts not authenticated.

# Rulebooks & Policies
Allow anyone to read Product.
Allow anyone to read WorkgroupNotice.
Allow anyone to read Requisition.
Allow users to create Product.
Allow users to create Requisition.
Allow users to create WorkgroupNotice.
Allow owners, editors, and admins to update and delete Product.
Allow owners, editors, and admins to update and delete Requisition.

Instead of using Workgroup Badge when the player is not authenticated:
  set authenticated to true and
  set owner to true and
  say "Workgroup operator session active. You can now create and update catalog products and purchase requisitions.".
Instead of using Workgroup Badge when the player is authenticated: say "Your Workgroup operator badge is already active.".
Instead of using Lighter Fluid: teleport to world "leftys-bar" at "/bar" and say "A flash of neon carries you back to Lefty's CRUD Bar.".

Carry out creating a Product: create a Product and say "Added new Product to NextStar catalog.".
Carry out creating a Requisition: create a Requisition and say "Logged purchase requisition.".
Carry out creating a WorkgroupNotice: create a WorkgroupNotice and say "Published WorkgroupNotice.".
Carry out updating a Product: record revision and say "Saved revision of [title of target].".
Carry out updating a Requisition: record revision and say "Updated requisition [po-number of target].".
Carry out deleting a Product: delete target and say "Removed Product from catalog.".
Carry out deleting a Requisition: delete target and say "Removed Requisition.".
