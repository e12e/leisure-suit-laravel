# Story & Game Design Document (`leisure-suit-laravel`)

- **Status:** Draft (grounded in `examples/leftys-crud-bar.lsl`)
- **Date:** 2026-12-30
- **Related:** [docs/GOALS.md](GOALS.md), [ADR 0022](adr/0022-generic-teleportation-ir-world-hub-and-guest-isolation.md), [ADR 0030](adr/0030-user-sandboxes-forks-and-secure-merges.md)

## 1. High-Concept Story & Setting

Midnight behind **Lefty's CRUD Bar**: a rain-slick 1990s retro-computing alley where every tavern room is a REST route, every prop is a typed database record, and every drink on tap is a portal into another live `#lang lsl` web application or mini-game.

The tone stays dry and grounded in 1990s enterprise and hobbyist computing humor—Sybase PowerBuilder 6.5, OS/2 Warp 3, Windows for Workgroups 3.11, Lotus Notes, Thinking Machines CM-1, the 1984 Acornsoft Order of Elite BBC Micro broadcast, and a disused *Floppies"R"us* duplication loft. Visuals render in switchable **SCI/VGA** and **90s LA Street-Noir** styles with ProTracker `.mod` soundtracks, optional human voiceovers, and bundled on-device `mesm-tts` narration.

## 2. Player Starting Point & Opening Loop

The player begins in **The Back Alley** (`/alley`), unauthenticated, with `$25` cash. Starting outside keeps onboarding physical and immediate rather than behind a modal tutorial wall:

1. **Orient in the alley (`/alley`).** Examine `The Dumpster`, `OS2 Warp Ad`, `Thinking Machines Ad`, `PowerBuilder Hawker`, and the flippable `PowerBuilder Sign` (which introduces the optional `$5` Hot Soup trade quest).
2. **Learn authentication.** Find and use `The ID Card` to set `authenticated` to `true`, teaching how `401` guards work inside the fiction.
3. **Read the map.** Consult `The Bar Map` to see the tavern routes and `lsl://world/...` teleport links.
4. **Choose one of two branches from `/alley`:**
   - **Go `up` to `Larrys Office` (`/office`, former *Floppies"R"us* attic) — Creative & Operator Mode.** Houses `Floppies R Us Sign`, `Self Host Desk` (publish and static/edge deploy), `Cloudflare Vault Safe` (BYOK API keys), `Admin Telemetry Console` (passkeys, MCP tokens, observability logs), `Voiceover Tape Deck` (in-app human voiceover recorder), and `Floppy Duplicator Tower`. Going `up` across the alley is the dedicated path into authoring, voiceover recording, self-hosting, and (planned) creative forking.
   - **Go `west` into `Leftys Bar` (`/bar`) — Guided Tour & Bar Drinks Hub.** Lefty acts as bartender and host, introducing the bar tab (`Drink` + `Tab` relation), side props (`Bar Terminal`, `Elite Status Radio`, `Lotus Seller`, `$5` `Hot Soup`), and the **Bar Drinks Menu** that launches players into the other applications and mini-games.
   - **Go `north` from `/bar` into `The VIP Lounge` (`/vip`, `401`-gated by `The ID Card`) — Client & Enterprise Showcase.** Demonstrates authenticated room access and holds `The Velvet Ledger`, `Reserve Bourbon`, `OS2 Neon Billboard`, and enterprise/client portal pours.

## 3. Room Topology

```mermaid
flowchart LR
  Alley["/alley — The Back Alley (Start, $25, ID Card)"]
  Office["/office — Larry's Office (Creative, Vault, Voiceover, Self-Host)"]
  Bar["/bar — Leftys Bar (Lefty's Guided Tour & Drinks Hub)"]
  VIP["/vip — The VIP Lounge (401 ID Card, Enterprise Showcase)"]
  Games["Adventures & Mini-Games (oregon-trail, where-is-larry)"]
  Apps["Web Apps & Tutorial (blog-wiki, tiny-linkedin, chirper, rss-reader, webapp-tutorial)"]
  Ent["Client & Enterprise (client-homepage, nsfw-catalog, corporate-wiki)"]

  Alley -- "up" --> Office
  Alley -- "west" --> Bar
  Bar -- "north (401)" --> VIP
  Bar -- "Flight 1 drinks" --> Games
  Bar -- "Flight 2 drinks" --> Apps
  VIP -- "Flight 3 drinks" --> Ent
  Games -- "Lighter Fluid" --> Bar
  Apps -- "Lighter Fluid" --> Bar
  Ent -- "Lighter Fluid" --> Bar
```

## 4. The Bar Drinks Guided Tour

Every bundled world maps to a themed drink across three flights. Players return to `/bar` from any destination world via `Lighter Fluid` (or `lsl://world/...` teleport links in Web mode).

| Flight | Drink | Price | Room | Destination World | Target Route | Status |
| --- | --- | --- | --- | --- | --- | --- |
| 1. Adventures & Mini-Games | `Frontier Whiskey` | `$7` | `/bar` | `oregon-trail` | `/independence` | Implemented |
| 1. Adventures & Mini-Games | `Parisian Champagne` | `$17` | `/bar` | `where-is-larry` | `/paris` | Implemented |
| 1. Adventures & Mini-Games | `Bohemian Absinthe` | `$15` | `/bar` | `where-is-larry` | `/prague` | Implemented |
| 1. Adventures & Mini-Games | `Nordic Schnapps` | `$14` | `/bar` | `where-is-larry` | `/oslo` | Implemented |
| 2. Web Apps & Tutorial | `Editorial Espresso` | `$5` | `/bar` | `blog-wiki` | `/site` | Implemented |
| 2. Web Apps & Tutorial | `Rolodex Spritzer` | `$9` | `/bar` | `tiny-linkedin` | `/lobby` | Implemented |
| 2. Web Apps & Tutorial | `Chirp Fizz` | `$8` | `/bar` | `chirper` | `/chirps` | Implemented |
| 2. Web Apps & Tutorial | `Syndication Stout` | `$10` | `/bar` | `rss-reader` | `/inbox` | Implemented |
| 2. Web Apps & Tutorial | `Workshop Matcha` (proposed) | `$6` | `/bar` | `webapp-tutorial` | `/blog` | Planned |
| 3. Client & Enterprise | `Client Cold Brew` | `$12` | `/vip` | `client-homepage` | `/studio` | Implemented |
| 3. Client & Enterprise | `Workgroup Coffee` (proposed) | `$11` | `/vip` | `nsfw-catalog` | `/catalog` | Planned |
| 3. Client & Enterprise | `Handbook Earl Grey` (proposed) | `$8` | `/vip` | `corporate-wiki` | `/` | Planned |

### Lefty's Guided Tour Script (Target Flow)

1. **Before `The ID Card`:** Lefty refuses a bar tab (`401`) and points east to `The Back Alley` to recover the dropped ID card—and notes that the fire escape `up` across the alley opens Larry's Creative/Self-Hosting loft.
2. **After `The ID Card`:** Lefty introduces the three flights:
   - Flight 1 (adventures and mini-games) on the back shelf.
   - Flight 2 (blogs, wikis, directories, feeds, and the interactive workshop) along the front rail.
   - Flight 3 (client, storefront, and engineering handbook showcases) upstairs in `The VIP Lounge`.
3. **Return loop:** Lefty reminds the player that `Lighter Fluid` brings them back to `/bar` from any world, and climbing `up` across the alley leads to authoring, voiceover recording, and publishing tools.

## 5. Diegetic In-Game Terminal & Project-Room UX

### Two-Level Mental Model (Project -> Rooms as Pages)

- **Application / project level:** Each named application (`corporate-wiki`, `blog-wiki`, `nsfw-catalog`, or a user's forked sandbox) is a world.
- **Page / section level:** Each room inside that world corresponds to a route/page/section (for example `/`, `/architecture`, and `/runbooks`).
- Walking between rooms navigates the application; interacting with a room's **Terminal / Workstation** is how the player inspects or edits that page and system from inside Game mode.

### What Already Exists

- `core/compiler/rules.rkt` (`open screen "<tab>"`) already parses 9 targets: `form`, `datasheet`, `modern`, `vintage`, `vault`, `publish`, `self-host`, `admin`, and `media`.
- `adapters/browser/web/computer-ui.js` (`<dialog id="computer-dialog">`) already renders 4 schema-driven screens with zero hardcoded world IDs: `Form View` (`Browse` / `Find` / `Layout`), `Datasheet View`, `Modern Web`, and `Vintage CRT / 1996`.
- Only 2 of the 11 bundled worlds currently wire `open screen` props (`examples/leftys-crud-bar.lsl` via `Bar Terminal` and `/office` desks, and 1 rule in `examples/webapp-tutorial.lsl`). The remaining 9 worlds have no in-room terminal prop yet.

### Target Diegetic Terminal Experience

1. **Clean room stage outside the terminal.** In Game mode, keep the room backdrop, hotspots, and compact response/prompt uncluttered rather than stacking layered builder panels, forms, and text drawers around the viewport.
2. **Step-up terminal takeover.** Using an in-room Terminal or Workstation opens a full-frame diegetic terminal overlay with a bezel, a status line showing the active project and current room/route, keyboard-first navigation, and `Esc` / `Log Out` returning directly to the room.
3. **Unified terminal views for working on the system:**
   - **Page / Record Editor (`Form` / `Datasheet`):** Create, edit, search, and version records or pages for the active room or whole project.
   - **CRT / CLI Shell (`Vintage CRT` / command shell):** Run `artisan`-style commands (`route:list`, `search`, `edit`, `publish`, `diff`, `fork`) inside a green-phosphor or clean monospace terminal UI.
   - **Live Web Preview (`Modern Web`):** Preview the room or project as its standalone website without leaving the terminal.
   - **Spec & Studio (proposed `open screen "spec"` / `"build"` target):** Edit the `#lang lsl` source, format, compile, or submit a fork patch ([ADR 0030](adr/0030-user-sandboxes-forks-and-secure-merges.md)) directly from the terminal rather than leaving for a separate top-level workbench tab.
4. **Standard terminal convention across worlds.** Web-app worlds (`corporate-wiki`, `blog-wiki`, `tiny-linkedin`, `nsfw-catalog`, `chirper`, `rss-reader`) can expose an optional diegetic Terminal/Desk hotspot per room (or via a reusable `Include "terminal".` stdlib pack) so Game mode consistently provides a direct terminal interface to the live application.

## 6. Side Quests & Dual-Lens Mechanics

- **PowerBuilder Trade Quest:** Order `$5` `Hot Soup` from Lefty inside `/bar`, carry it east to `/alley`, and trade it to `PowerBuilder Hawker` for `PowerBuilder License`.
- **Lotus Peddler Trade:** Pay `$8` cash to `Lotus Seller` inside `/bar` for `Lotus License`.
- **Retro Props:** `Bar Terminal` opens the OS/2 Warp Connect POS form view; `Elite Status Radio` plays the 1984 BBC Micro Order of Elite bulletin.
- **Game / Web / Build Lenses:** Every object and drink in `/bar`, `/alley`, `/office`, and `/vip` corresponds to a live record and route accessible in Web mode and inspectable in Build mode.

## 7. Community Mini-Games & Guest Taps

Aligned with [docs/GOALS.md](GOALS.md) and [ADR 0030](adr/0030-user-sandboxes-forks-and-secure-merges.md), community forks, custom mini-games, and alternate voiceover packs fit the fiction as **Guest Taps** on Lefty's chalkboard:

- Canonical pours in `/bar` and `/vip` remain read-only templates.
- Community-published forks and mini-games appear under `/u/@handle/<slug>` without altering the main system.
- Approved patches submitted through `site_patches` can promote popular community rooms, mini-games, or voiceover packs into the canonical tap list after automated security gates and maintainer review.

## 8. Current Implementation Gaps (Planned Follow-Up)

1. **Missing portal drinks & map entry:** Add `Workshop Matcha` (`webapp-tutorial`), `Workgroup Coffee` (`nsfw-catalog`), and `Handbook Earl Grey` (`corporate-wiki`), and add the `corporate-wiki` link to `The Bar Map` in `examples/leftys-crud-bar.lsl`.
2. **Guided tour dialogue:** Expand Lefty's `talk`/`examine` rules in `examples/leftys-crud-bar.lsl` to walk players through the three drink flights and point `up` across the alley to Creative/Operator mode.
3. **Creative mode trigger in `/office`:** Add a dedicated drafting/workbench desk in `Larrys Office` (`/office`) that switches directly to Build mode, New World creation, or Fork Sandbox once ADR 0030 lands.
4. **Standard diegetic terminal pack:** Add `open screen "spec"` (or `"terminal"`) in `core/compiler/rules.rkt` and `adapters/browser/web/computer-ui.js` (adding a Spec/CLI tab and full-frame terminal presentation), and wire an optional `Include "terminal".` / in-room terminal prop across application worlds (`blog-wiki`, `tiny-linkedin`, `chirper`, `rss-reader`, `nsfw-catalog`, `corporate-wiki`).
5. **Standalone game-mode chrome:** Strip remaining workbench layers when viewing a world in dedicated Game mode so the room stage and its diegetic terminal are the entire interface.
