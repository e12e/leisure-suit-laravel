#lang lsl

Title is "NextStar For Workgroups 3.11".
Subtitle is "Enterprise Industrial Supply Catalog (NSFW)".
Intro is "Seeded browser showcase of the NextStar For Workgroups 3.11 zero-JS storefront, adapted from the 1,008,768-SKU Racket CS and SQLite WAL benchmark in e12e/open-letter-web-devs. Browse sample industrial SKUs, file a purchase requisition, inspect 4-store Docker telemetry, or switch between Web, Game, and Build modes.".
Default mode is "browse".
Default scope is "all".
Theme is "editorial".
Design is "corporate-swiss".
Map title is "Catalog Directory".
Soundtrack is "space-editorial".
Status shows Product and Requisition.

Include "auth".

# Domain Models & Properties
A Product is a kind of content.
A Product has a required text called title and a unique slug called slug and a text called category and a text called price and a text called summary and a markdown called body and a boolean called published.

A Requisition is a kind of content.
A Requisition has a required text called po-number and a text called cost-center and a text called status and a markdown called notes and a boolean called published.

A WorkgroupNotice is a kind of content.
A WorkgroupNotice has a required text called title and a unique slug called slug and a markdown called body and a boolean called published.

# Rooms & Routes
Catalog is a room at "/catalog".
The description of Catalog is "Main industrial supply storefront grid listing sample SKUs across Tool Storage, Hand Tools, Test & Measurement, and PPE & Safety, with exits east to Requisitions, north to Telemetry, and south to Architecture.".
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

Catalog Overview is a WorkgroupNotice in Catalog with title "NextStar For Workgroups 3.11 Showcase" and slug "catalog-overview" and body "## Seeded Browser Showcase vs. Native 1M-SKU Server\n\nThis interactive world runs directly inside Leisure Suit Laravel using a representative seeded sample of industrial SKUs persisted in browser IndexedDB (or Edge D1 when published).\n\nThe full 1,008,768-SKU standalone server with SQLite WAL, Phase-1 Zope TAL/METAL templates (`0 B` client JS), and HTTP/1.1 wire caching lives in [`e12e/open-letter-web-devs`](https://github.com/e12e/open-letter-web-devs) (`nsfw-lsl/`) and is documented in Chapter 11 of the tutorial.\n\n- Review [[benchmark-telemetry|1-vCPU Docker Benchmark Telemetry]]\n- Read [[zero-js-architecture|Five Production Tuning Patterns]]\n- Check [[requisition-policy|Workgroup Requisition Policy]] or return to [Lefty's CRUD Bar](lsl://world/leftys-bar/bar)." and published true.
The description of Catalog Overview is "Overview contrasting this seeded browser world with the standalone 1,008,768-SKU nsfw-lsl binary.".
The hotspot of Catalog Overview is at 12, 24 size 14 by 14.

Canvas Tool Bag is a Product in Catalog with title "Heavy-Duty Canvas Zipper Tool Bag" and slug "canvas-tool-bag" and category "Tool Storage" and price "$24.50" and summary "Reinforced 24-oz cotton canvas zipper pouch with brass hardware for hand tools and calibration probes." and body "## Heavy-Duty Canvas Zipper Tool Bag\n\n- **Category:** Tool Storage\n- **Unit Price:** \$24.50\n- **Material:** 24-oz water-repellent duck canvas with gusseted base\n- **Part Reference:** Exemplar seeded item from the 1,008,768-SKU NextStar catalog.\n\nReturn to [[catalog-overview|NextStar For Workgroups 3.11 Showcase]] or inspect [[benchmark-telemetry|1-vCPU Docker Benchmark Telemetry]]." and published true.
The description of Canvas Tool Bag is "Reinforced 24-oz cotton canvas zipper tool bag ($24.50, Tool Storage).".
The hotspot of Canvas Tool Bag is at 32, 28 size 14 by 14.

Precision Torque Wrench is a Product in Catalog with title "3/8-Inch Drive Precision Torque Wrench" and slug "precision-torque-wrench" and category "Hand Tools" and price "$89.00" and summary "Dual-scale micrometer click torque wrench calibrated to +/- 3% CW accuracy (10-100 ft-lbs)." and body "## 3/8-Inch Drive Precision Torque Wrench\n\n- **Category:** Hand Tools\n- **Unit Price:** \$89.00\n- **Calibration:** NIST-traceable +/- 3% clockwise accuracy\n- **Housing:** Chrome-vanadium alloy ratchet head with knurled locking collar.\n\nInspect related catalog overview in [[catalog-overview|NextStar For Workgroups 3.11 Showcase]]." and published true.
The description of Precision Torque Wrench is "Dual-scale 3/8-inch drive click torque wrench ($89.00, Hand Tools).".
The hotspot of Precision Torque Wrench is at 52, 28 size 14 by 14.

True-RMS Multimeter is a Product in Catalog with title "Industrial True-RMS Clamp Multimeter" and slug "true-rms-multimeter" and category "Test & Measurement" and price "$129.00" and summary "CAT IV 600V True-RMS digital clamp meter for AC/DC current, voltage, resistance, and continuity." and body "## Industrial True-RMS Clamp Multimeter\n\n- **Category:** Test & Measurement\n- **Unit Price:** \$129.00\n- **Safety Rating:** CAT IV 600V / CAT III 1000V\n- **Display:** Backlit 6000-count LCD with inrush capture.\n\nInspect full server architecture notes in [[zero-js-architecture|Five Production Tuning Patterns]]." and published true.
The description of True-RMS Multimeter is "CAT IV 600V True-RMS industrial clamp multimeter ($129.00, Test & Measurement).".
The hotspot of True-RMS Multimeter is at 32, 52 size 14 by 14.

Safety Goggles is a Product in Catalog with title "Anti-Fog Indirect-Vent Safety Goggles" and slug "safety-goggles" and category "PPE & Safety" and price "$14.75" and summary "Polycarbonate wrap-around lens with indirect perimeter vents and adjustable elastic strap." and body "## Anti-Fog Indirect-Vent Safety Goggles\n\n- **Category:** PPE & Safety\n- **Unit Price:** \$14.75\n- **Standard:** ANSI Z87.1 high-impact chemical splash rating\n- **Coating:** Permanent interior anti-fog treatment.\n\nReview [[requisition-policy|Workgroup Requisition Policy]] to log unit orders." and published true.
The description of Safety Goggles is "ANSI Z87.1 anti-fog indirect-vent safety goggles ($14.75, PPE & Safety).".
The hotspot of Safety Goggles is at 52, 52 size 14 by 14.

Sample Purchase Order is a Requisition in Requisitions with po-number "PO-1995-0311" and cost-center "WORKGROUP-OPS" and status "Approved" and notes "## Requisition PO-1995-0311\n\n- **Cost Center:** WORKGROUP-OPS\n- **Status:** Approved\n- **Items:** 4x Heavy-Duty Canvas Zipper Tool Bag, 2x Industrial True-RMS Clamp Multimeter\n- **Commit Path:** In native `nsfw-lsl`, cart updates execute inside immediate SQLite WAL write transactions followed by POST/Redirect/GET with `0 B` client JS." and published true.
The description of Sample Purchase Order is "Approved sample workgroup requisition PO-1995-0311 for WORKGROUP-OPS.".
The hotspot of Sample Purchase Order is at 24, 34 size 18 by 18.

Requisition Policy is a WorkgroupNotice in Requisitions with title "Workgroup Requisition Policy" and slug "requisition-policy" and body "## Workgroup Requisition Policy\n\nAll purchase requisitions validate SKU availability, compute line-item totals server-side, and commit inside single SQLite WAL transactions.\n\nTap **Workgroup Badge** in Catalog (or sign in) before creating or editing `Product` or `Requisition` entries." and published true.
The description of Requisition Policy is "Server-side validation and SQLite WAL commit policy for purchase requisitions.".
The hotspot of Requisition Policy is at 56, 34 size 18 by 18.

Benchmark Telemetry is a WorkgroupNotice in Telemetry with title "1-vCPU Docker Benchmark Telemetry" and slug "benchmark-telemetry" and body "## 4-Store Apples-to-Apples Docker Comparison (1,008,768 SKUs)\n\nMeasured back-to-back on the same Colima ARM64 Linux host (`--cpuset-cpus=0 --memory=6g` store container, `oha v1.17.0` on `--cpuset-cpus=1`, `SECONDS_PER=10`, identical `data.zip` import and 5 upstream routes):\n\n| Store | Image Size | c=16 rps | c=64 rps | c=512 rps | c=64 p95 | Peak RSS | Max Err |\n|---|---:|---:|---:|---:|---:|---:|---:|\n| NSFW-LSL Parity (Racket CS) | 67.1 MB | 70,518 | 72,319 | 73,189 | 1.00 ms | 255 MB | 0.00% |\n| data-faster-go (Go 1.25 + templ) | 118.5 MB | 66,502 | 66,075 | 63,441 | 1.78 ms | 65 MB | 0.00% |\n| datastar-js (Bun + Hono) | 227.9 MB | 11,221 | 19,182 | 11,914 | 6.06 ms | 353 MB | 0.01% |\n| Remix 3 (Node 24) | 1,062.4 MB | 503 | 391 | 301 | 279.33 ms | 1,431 MB | 0.47% |\n\nNote: `nix/` and `flake.nix` in the fork remain upstream's untouched 3-store flake; the 4-store apples-to-apples harness is `docker/Dockerfile.*` + `bench/docker-ramp.sh`." and published true.
The description of Benchmark Telemetry is "1-vCPU ARM64 Docker parity numbers and harness methodology across all four stores.".
The hotspot of Benchmark Telemetry is at 38, 34 size 22 by 20.

Zero-JS Architecture is a WorkgroupNotice in Architecture with title "Five Production Tuning Patterns" and slug "zero-js-architecture" and body "## Scaling `#lang lsl` + TAL/METAL to 72k req/s\n\n1. **Multi-stage `raco exe` + `raco distribute`:** Strips compiler sources and static `.lsl`/`.html` files out of the runtime container (`232.1 MB` -> `67.1 MB`, `-43.4%` vs Go).\n2. **Phase-1 Zope TAL/METAL (`lsl/lang/tal`):** Parses `.html` templates into SXML literals at compile time.\n3. **Dual `kill-safe-connection` SQLite WAL + covering indexes:** Eliminates `virtual-connection` thread pinning and table lookups (`1.00 ms` p95 at `c=64`).\n4. **Direct `racket/tcp` HTTP/1.1 keep-alive + wire-byte cache:** Bypasses per-request `web-server` allocation on hot catalog routes.\n5. **Lock-free `box-cas!` telemetry + static `require`:** Eliminates mutex contention and runtime `dynamic-require` resolution.\n\nSee Chapter 11 (`docs/tutorial/11-nsfw-high-performance-catalog.md`) for full source listings." and published true.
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
