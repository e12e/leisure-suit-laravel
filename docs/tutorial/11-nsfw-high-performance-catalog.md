# 11. High-Performance Zero-JS Storefront: NextStar For Workgroups 3.11

This chapter documents the **NextStar For Workgroups 3.11 (`nsfw-lsl`)** storefront built atop `#lang lsl` and Phase-1 compiled Zope TAL/METAL templates (`lsl/lang/tal`, `lsl/core/tal-metal`).

It is derived from the `nsfw-lsl/` benchmark showcase in [`e12e/open-letter-web-devs`](https://github.com/e12e/open-letter-web-devs) (a standalone comparison fork of [`delaneyj/open-letter-web-devs`](https://github.com/delaneyj/open-letter-web-devs), inspired by <https://open-letter-web-devs.stardustdb.com/>; currently kept private pending public release with no upstream PR intended).

For an offline interactive preview inside Leisure Suit Laravel itself, see [`examples/nsfw-catalog.lsl`](../../examples/nsfw-catalog.lsl) (run locally with `mise run shop`), live on Edge (<https://lsl.updraft.work/?world=nsfw-catalog>) and GitHub Pages (<https://e12e.github.io/leisure-suit-laravel/?world=nsfw-catalog>). It ships a bundled **1,024-SKU offline catalog pack** (`adapters/browser/web/assets/nsfw/catalog-pack.json`, `325.0 KB`) backed by **816 local `96x96` WebP thumbnails** (`1.64 MB` total), with optional R2 CDN override via `<meta name="lsl-catalog-cdn">` and automatic fallback to local WebP assets. The full 1,008,768-SKU native SQLite WAL Docker binary runs from `e12e/open-letter-web-devs` with all **2,587 unique catalog images** mirrored locally under `/data/nsfw-images` (`50 MB` across `48px` and `256px` WebP sizes) plus optional `--image-cdn` R2 override via `nsfw-lsl/scripts/sync-images-r2.rkt`.

Without the production patterns covered below, the naive Racket `web-server` + `connection-pool` build delivered ~12.3k req/s in a 232.1 MB container. Applying them scaled the full 1,008,768-SKU storefront (with offline mirrored WebP images and compiler-derived WAF enforcement) to **89,459 req/s** static cached (`c=64`), **2,450 req/s** authenticated (`0.00%` error rate), and **4,873 req/s** uncached-1m (`0.17%` error rate, 4/2,000 URLs containing literal `"` percent-encoded to `%22` by `oha`) inside a **67.5 MB** Docker image.

---

## Step 1: Declare the Storefront in `#lang lsl`

Start with a minimal `#lang lsl` specification defining sections, standard-library includes (`corporate-site`, `passkey-auth`), footer slot overrides, domain kinds, and authoring rulebooks. Note that `#lang lsl` compiles statically so production binaries (`raco exe`) do not need `dynamic-require` at runtime:

```lsl
#lang lsl

Title is "NextStar For Workgroups 3.11".
Subtitle is "Enterprise Industrial Supply Catalog (NSFW)".
Deploy as web only with design "corporate-swiss".
Template is "corporate-page".
Include "corporate-site".
Include "passkey-auth".

Slot "footer-extra" is "<p>NextStar For Workgroups 3.11 · Zero Client JS</p>".

Catalog is a section at "/" using directory-grid layout.
Requisitions is a section at "/order" using corporate-page layout.
Order Ledger is a section at "/order-history" using corporate-page layout.
Saved Lists is a section at "/wishlist" using corporate-page layout.
Operator Account is a section at "/account" using corporate-page layout.
Telemetry is a section at "/analytics" using sidebar-toc layout.

A Requisition is a kind of content.
A Requisition has a text called po-number and a text called cost-center and a text called status and a boolean called published.

A WorkgroupNotice is a kind of content.
A WorkgroupNotice has a text called title and a unique slug called slug and a markdown called body and a boolean called published.

Requisition Policy is a WorkgroupNotice in Catalog with title "Workgroup Requisition Policy" and slug "requisition-policy" and body "## Requisition Policy\n\nAll purchase orders commit atomically to SQLite in WAL mode." and published true.

Before rendering a WorkgroupNotice when target's published is false: say "Draft workgroup notice.".
After saving a Requisition: set published of target to true and say "Logged [po-number of target].".
```

Require the compiled module statically from your server instead of calling `(dynamic-require "app.lsl" 'world-spec)`:

```racket
(require (only-in "app.lsl" [world-spec default-app-spec]))
```

---

## Step 2: Compile Zope TAL/METAL Templates at Phase 1 (`0 B` JS)

Using `lsl/lang/tal`, each `.html` file parses once at compile time (`raco make` / `raco exe`) into pure SXML literals — zero runtime HTML parsing and zero template files required inside a runtime container image:

```racket
#lang racket/base

(require lsl/lang/tal
         lsl/core/tal-metal
         lsl/core/tal-html-parse)

(define-tal-template shell-tmpl "templates/shell.html")
(define-tal-template catalog-tmpl "templates/catalog.html")
```

To eliminate render-blocking external CSS round trips while preserving `0 B` JavaScript, inline the stylesheet inside `<head>` with plain `tal:content` (do **not** use `structure` inside `<style>`, because `sxml->html-string` emits raw text inside `<style>` automatically whereas `structure` triggers HTML tag sanitization):

```html
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title tal:content="string:${page/title} — NextStar For Workgroups 3.11">Catalog</title>
  <style tal:content="site/inlineCss">body{font-family:sans-serif;}</style>
</head>
```

Render full e-commerce cards, thumbnails (`48x48` lazy thumbnails and `256x256` eager hero photos), descriptions, `Related Parts`, and `-`/`+` cart forms purely with standard HTML `<form method="post">` elements — no client hydration scripts required. (Note: after modifying `.html` template files locally, clear stale `.zo` caches under `compiled/` or run `raco make` on `templates.rkt` so `define-tal-template` re-expands.)

---

## Step 3: Five Production Performance Patterns

An isolated ablation study on 1 ARM64 vCPU (`c=1..1024`, 1,008,768 SKUs in SQLite WAL) measured each optimization independently before merging.

### 1. Multi-Stage `raco exe` + `raco distribute` Docker Images

Single-stage Racket Dockerfiles retain `git`, `/opt/racket`, package sources, and build dependencies (`232.1 MB` compressed `.Size` / `923 MB` content). Scope runtime assets narrowly (`(define-runtime-path css-path "static/workgroups.css")`), compile standalone binaries with `raco exe` + `raco distribute`, and copy only `/dist` plus `libsqlite3-0` into `debian:bookworm-slim`:

```dockerfile
FROM debian:bookworm-slim AS builder
# ... install minimal Racket, packages, lsl link ...
RUN mkdir -p /build /dist \
 && raco exe -o /build/nsfw-server /app/nsfw-lsl/server.rkt \
 && raco exe -o /build/nsfw-seed /app/nsfw-lsl/seed.rkt \
 && raco distribute /dist /build/nsfw-server /build/nsfw-seed

FROM debian:bookworm-slim
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates curl libsqlite3-0 unzip \
 && rm -rf /var/lib/apt/lists/*
COPY --from=builder /dist /opt/nsfw
```

Measured effect: `.Size` fell from **232.1 MB** to **67.1 MB** (`285 MB` displayed content), 43.4% smaller than `data-faster-go` (`118.5 MB`).

### 2. Avoid `virtual-connection` Thread-Lease Pinning Under Keep-Alive

Racket's `(virtual-connection (connection-pool ...))` pins each leased connection to `(thread-dead-evt (current-thread))`. Under `web-server` (which creates short-lived request custodians/threads), small pools recycle quickly. Under a persistent HTTP/1.1 keep-alive thread pool, `#:max-connections 4` caused **69.74% pool-exhaustion errors** at `c=16` concurrent uncached queries.

Replace `connection-pool` / `virtual-connection` with dedicated `kill-safe-connection` read and write SQLite WAL connections (`PRAGMA cache_size = -8000`, `PRAGMA mmap_size = 67108864`) and serialize mutations with a write semaphore:

```racket
(define (make-sqlite-conn db-path)
  (define c (sqlite3-connect #:database db-path #:mode 'create #:busy-retry-limit 12))
  (query-exec c "PRAGMA journal_mode = WAL")
  (query-exec c "PRAGMA synchronous = NORMAL")
  (query-exec c "PRAGMA foreign_keys = ON")
  (query-exec c "PRAGMA temp_store = MEMORY")
  (query-exec c "PRAGMA cache_size = -8000")
  (query-rows c "PRAGMA mmap_size = 67108864")
  (kill-safe-connection c))
```

Result: uncached `c=16` `--no-cache` error rate dropped from **69.74%** (and baseline's **6.23%**) to **0.00%**, while steady-state Peak RSS stayed at **245–255 MB** across 1,024 connections.

### 3. SQLite Covering Indexes & Bounded In-Memory Search/Count Caches

Audit SQL plans with `EXPLAIN QUERY PLAN` against the real 1M-row dataset:
- Drop duplicate indexes (`idx_subcollections_cat`, `idx_subcategories_subcol`).
- Create covering indexes so catalog listings and next/previous lookups never touch table heap pages:
  - `idx_categories_col_cov2 ON categories(collection_id, name, slug, image)`
  - `idx_subcategories_subcol_cov2 ON subcategories(subcollection_id, name, slug, image)`
  - `idx_products_subcat_cov ON products(subcategory_slug, name, slug, cents)`
- Index high-churn user tables: `audit_log_by_user ON workgroup_audit_log(username, id DESC)` (removes full table scan) and `wishlist_by_user_order ON wishlist_items(username, position, id, slug)` (removes `USE TEMP B-TREE FOR ORDER BY`).
- Cache immutable subcategory counts and FTS5 `/api/search` results in bounded lock-free immutable `box` hashes (`box-cas!`), increasing `/api/search` throughput from **16–22 req/s** (`39.7–741.0 ms` p50) to **3,134–5,012 req/s** (`0.24–3.12 ms` p50).

### 4. Direct `racket/tcp` HTTP/1.1 Keep-Alive Wire-Byte Cache + Lock-Free Telemetry

Racket's default `web-server` allocates a custodian, timeout thread, request struct, header parser closures, and chunked output wrapper per request (`~12k req/s`). Lock-free `box` response caching + `response/full` (`opt3`) doubles `web-server` throughput to **21.8k req/s** and cuts peak RSS from `391 MB` to `265 MB`.

For static/public catalog routes, going one step further with a thin `racket/tcp` HTTP/1.1 keep-alive loop:
- Pre-formats complete raw HTTP/1.1 byte buffers (`status + headers + Content-Length + Connection: keep-alive + body`, both `identity` and `gzip`) on cache store.
- Matches anonymous cookie-free `GET` requests without `?` query bytes directly via `(hash-ref (unbox wire-cache-box) target-bs #f)` and sends one `(write-bytes ... out)` + `(flush-output out)`.
- Falls back to the standard handler for dynamic routes, searches, auth, cart mutations, cookies, and misses.
- Records counters atomically via `box-cas!`, sampling the latency ring buffer every 16th cache hit.

---

## Ablation & Parity Benchmark Summary

Measured on 1 ARM64 vCPU (`--cpuset-cpus=0`, `6g` RAM) against 1,008,768 SKUs across the 5 upstream catalog routes (`SECONDS_PER=6` for isolated `opt1`–`opt5`; `SECONDS_PER=10` for baseline, Go, Bun, Remix, and post-parity NSFW-LSL):

| Variant | `.Size` | Peak RSS | c=1 rps | c=16 rps | c=64 rps | c=512 rps | c=1024 rps | c=64 p95 | Max Err % |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| Baseline (`web-server`) | 232.1 MB | 391 MB | 7,358 | 12,536 | 12,303 | 9,706 | 9,395 | 6.51 ms | 0.01% |
| `opt1` (`raco exe` multi-stage) | 69.1 MB | 416 MB | 7,579 | 13,083 | 13,100 | 10,902 | 10,174 | 6.09 ms | 0.02% |
| `opt2` (static `app.lsl` + PRAGMAs) | 232.0 MB | 382 MB | 7,434 | 13,195 | 12,653 | 10,921 | 10,040 | 6.56 ms | 0.02% |
| `opt3` (`response/full` + `box-cas!`) | 232.0 MB | 265 MB | 11,097 | 21,764 | 21,225 | 20,452 | 19,858 | 4.95 ms | 0.01% |
| `opt4` (SQLite indexes + caches) | 232.0 MB | 552 MB | 7,436 | 13,014 | 12,471 | 10,560 | 9,786 | 6.68 ms | 0.02% |
| `opt5` (`racket/tcp` wire cache) | 232.0 MB | 327 MB | 17,271 | 28,279 | 71,087 | 80,376 | 75,377 | 1.61 ms | 0.00% |
| **Merged Pre-Parity** | **67.1 MB** | 245 MB | 16,927 | 84,577 | 86,541 | 82,621 | 76,129 | 0.85 ms | 0.00% |
| **Merged Parity (images + inline CSS)** | **67.1 MB** | 255 MB | 16,251 | **70,518** | **72,319** | **73,189** | **67,534** | **1.00 ms** | **0.00%** |
| `data-faster-go` (Go 1.25 + templ) | 118.5 MB | **65 MB** | **17,232** | 66,502 | 66,075 | 63,441 | 58,652 | 1.78 ms | 0.00% |
| `datastar-js` (Bun + Hono) | 227.9 MB | 353 MB | 10,412 | 11,221 | 19,182 | 11,914 | 10,514 | 6.06 ms | 0.01% |
| `Remix 3` (Node 24) | 1,062.4 MB | 1,431 MB | 616 | 503 | 391 | 301 | 274 | 279.33 ms | 0.47% |

See [`e12e/open-letter-web-devs`](https://github.com/e12e/open-letter-web-devs) (`nsfw-lsl/` and `results/dynamic-20261230-w1/` / `results/ablation-20261210/SUMMARY.md`) for the complete source, SQL `EXPLAIN QUERY PLAN` diffs, offline image mirror, and reproducible Docker harness.

## 2026-12-30 Post-Wave-1 Offline Images & WAF Benchmark

With `nsfw-lsl/images.rkt` serving all 2,587 mirrored WebP images offline from `/data/nsfw-images` (`0` external `vercel-storage.com` URLs in rendered HTML) and `core/waf.rkt` enforcing `:<param>~` catalog-slug rules:

| Workload | Metric | Value | Notes |
|---|---|---:|---|
| Static catalog (`docker-20261230-nsfw`) | `c=64` rps | **89,459** | `0.00%` error rate |
| Authenticated (`dynamic-20261230-w1`) | `c=64` rps | **2,450** | `58.82 ms` p95, `0.00%` error rate |
| Uncached 1M SKUs (`dynamic-20261230-w1`) | `c=64` 2xx rps | **4,873** | `17.04 ms` p95, `0.17%` error rate (4/2,000 `%22` slugs) |
| Docker image (`starmaster-nsfw:latest`) | `.Size` | **67.5 MB** | `67,523,391` bytes |
| Offline browser preview (`mise run shop`) | SKUs / WebPs | **1,024 / 816** | `325.0 KB` JSON + `1.64 MB` `96x96` WebP thumbnails |
