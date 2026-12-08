# Beta Tester Onboarding Guide

This guide walks through account setup, following real blogs in the RSS Reader, building and exporting a white-label client homepage, and checking the interactive bar hub.

---

## 1. Account Sign-Up & Passkey

1. Open [lsl.updraft.work](https://lsl.updraft.work/) (or your self-hosted Edge URL).
2. Open the **⋯** menu in the top-right header and select **Sign In / Register Passkey**.
3. Enter a lowercase handle, display name, and email address, then click **Register Passkey**.
4. Enter the 6-digit verification code from your email (or click the magic link) to finish passkey registration and save your recovery codes.

---

## 2. Following Blogs in the RSS Reader

1. Open the **⋯** menu -> **World** -> **LSL Wire Reader** (or visit `/?world=rss-reader`, or drink **Syndication Stout** at Lefty's Bar).
2. Sign in with your passkey (or tap **Use The Reader Pass** for local sandbox testing).
3. In Web mode:
   - Paste any blog homepage URL (for example `https://blog.racket-lang.org/`) or direct RSS/Atom/JSON Feed URL into **Follow Blog or Feed URL** and click **Follow Blog**. The Edge proxy auto-discovers the feed and imports unread articles.
   - Click **Refresh Feeds** to check all subscribed feeds for new posts.
   - Use **All Posts**, **Unread**, and **Starred** filter buttons alongside **Mark Read** / **Star** on individual cards.
   - Use **Import OPML** / **Export OPML** for backup or bulk subscription transfer, and **Clear Samples** to remove seeded demo items.

---

## 3. Creating & Delivering a Client Homepage

1. Open the **⋯** menu -> **World** -> **Northwind Studio** (`/?world=client-homepage`, or drink **Client Cold Brew** in Lefty's VIP Lounge).
2. Edit the **Home**, **Services**, **About**, and **Contact** records in **Web** or **Build** mode (`title`, `nav-label`, `nav-order`, `summary`, Markdown `body`, and `price-note` on services).
3. In **Build** mode under **Website Presentation & Branding**:
   - Keep **Site Presentation** set to **Auto (Match Starter)** or **Standard Client Website**.
   - Choose a **Theme Preset** (`Clean Business`, `Editorial`, or `Minimal Studio`), **Brand Accent Color**, **Hero CTA Button Label & Link**, **Footer Contact Email**, and optional **Export Custom Domain (CNAME only)**.
4. Choose a delivery format:
   - **Edge preview URL:** Click **Publish Site** to share `/u/<handle>/<slug>` in the clean white-label layout (no game controls, internal badges, or developer footer chrome).
   - **Static deliverable:** Click **Download Clean Website ZIP** (no hosting keys needed) or **Deploy Permanently** (GitHub Pages / Cloudflare Pages / Neocities) to export root-level HTML pages, a custom SVG monogram favicon, `robots.txt`, `sitemap.xml`, and optional `CNAME`.

---

## 4. Interactive Bar Hub Notes

- **The Back Alley (`/alley`):** Inspect the **PowerBuilder Hawker** (`PowerBuilder Sign` transfers `PowerBuilder 6.5 License`) and **OS/2 Warp Ad** poster.
- **Lefty's Bar (`/bar`):** Flash **The ID Card** (`take` -> `use`), talk to **Lotus Seller** (`Lotus 1-2-3 OS/2 License`), or tap any themed drink (**Drink / Travel**) to jump directly across worlds.
- **The VIP Lounge (`/vip`):** Requires authentication; contains **OS/2 Neon Billboard** and **Client Cold Brew** (`lsl://world/client-homepage/studio`).
