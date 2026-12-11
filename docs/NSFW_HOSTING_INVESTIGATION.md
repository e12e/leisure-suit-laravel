# NextStar For Workgroups 3.11 (`nsfw-lsl`) — 1M-SKU Docker Hosting Investigation

**Decision (Current):** Keep the full 1,008,768-SKU `nsfw-lsl` server **local / Docker-reproducible only** for now, while keeping [`examples/nsfw-catalog.lsl`](../examples/nsfw-catalog.lsl) as a curated 12-SKU storefront with offline SVG product illustrations inside the browser SPA and Edge deployment.

This note records the footprint, trade-offs, and candidate hosts evaluated for eventually publishing the standalone `nsfw-lsl` container from `e12e/open-letter-web-devs`.

---

## 1. Runtime & Storage Footprint (`docker/Dockerfile.nsfw`)

Measured from the parity benchmark (`e12e/open-letter-web-devs`, ARM64 `debian:bookworm-slim` multi-stage `raco exe` + `raco distribute` build):

- **Container image `.Size`:** `67.1 MB` (`285 MB` unpacked filesystem)
- **Peak RSS under `c=1024` load:** `255 MB` (steady idle RSS ~`45–70 MB`; comfortable on a `512 MB`–`1 GB` RAM instance)
- **Dataset download (`data/data.zip`):** `~70 MB` compressed Postgres `COPY` dump (1,008,768 SKUs)
- **Imported SQLite WAL + covering indexes + FTS5 index:** `~450–550 MB` on disk (`1–2 GB` persistent volume recommended for WAL headroom)
- **Client JavaScript:** `0 B` (pure HTML5 + inlined CSS + HTTP/1.1 gzip wire-byte cache)
- **External product images (`--from-zip`):** The upstream NextFaster dump stores external `https://...` image URLs; synthetic mode (`--products 12000`) serves local `/static/img/*.svg` assets directly from the container with `Cache-Control: public, max-age=86400, immutable`.

---

## 2. Hosting Options Compared

| Option | Fit for 1M SQLite WAL + FTS5 | Est. Monthly Cost | Operational Notes |
| --- | --- | --- | --- |
| **A. Small EU VPS + Docker (Hetzner `CAX11` ARM64 or Scaleway `DEV1-S`)** | Excellent (native local NVMe, `mmap_size = 64 MB`, zero cold starts) | ~EUR 4–6/mo | Single `docker compose` with Caddy automatic TLS in front of `nsfw-server:3348`. Full 72k req/s wire-cache behavior preserved. Requires minimal OS patching / Caddy config. |
| **B. Fly.io (`shared-cpu-1x`, 512 MB RAM + 1 GB Volume)** | Good (persistent volume + `Dockerfile.nsfw`, regional routing) | ~USD 3–5/mo | Zero-config TLS and `fly deploy` directly from `Dockerfile.nsfw`. Seed SQLite once onto the mounted `/data` volume (`--from-zip`) so container restarts boot in `<1 s`. |
| **C. Cloudflare Workers + D1 / R2** | Poor fit for unmodified `nsfw-lsl` | Variable (row-read pricing) | D1 enforces per-database size/query budgets and does not run the native Racket CS `racket/tcp` binary or local SQLite WAL `mmap`. Re-implementing 1M-row FTS5 in D1 loses both benchmark authenticity and zero-latency local reads. |
| **D. Static Browser Bundle / IndexedDB (GitHub Pages)** | Not feasible for 1M rows | USD 0/mo | Shipping >300 MB of catalog data into browser IndexedDB is impractical. Best kept as the curated 12-SKU showcase in `examples/nsfw-catalog.lsl`. |

---

## 3. Recommended Path When Ready to Go Live

When we decide to host the 1,008,768-SKU server publicly:

1. Deploy `docker/Dockerfile.nsfw` on a single `512 MB`–`2 GB` ARM64 container (Option A or B) behind HTTPS (for example `nsfw.updraft.work`).
2. Pre-seed `/data/nsfw.db` once using `nsfw-seed --db /data/nsfw.db --from-zip /data/data.zip` and mount `/data` read-write for anonymous cart sessions and requisitions (with a nightly cron pruning stale guest carts).
3. Add a single non-intrusive banner link in `examples/nsfw-catalog.lsl` pointing to the hosted 1M-SKU instance.

---

## 4. Local Reproduction Commands (Current Workflow)

Inside `e12e/open-letter-web-devs`:

```bash
# Synthetic 12,000-SKU local run (with local /static/img/*.svg product art)
racket nsfw-lsl/seed.rkt --db nsfw-lsl/data/nsfw-demo.db --products 12000
racket nsfw-lsl/server.rkt --db nsfw-lsl/data/nsfw-demo.db --port 3348

# Full 1,008,768-SKU run (requires data/data.zip)
racket nsfw-lsl/seed.rkt --db nsfw-lsl/data/nsfw-1m.db --from-zip data/data.zip
racket nsfw-lsl/server.rkt --db nsfw-lsl/data/nsfw-1m.db --port 3348
```
