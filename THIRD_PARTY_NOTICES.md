# Third-Party Notices & License Compatibility Summary

**Project License:** Apache License, Version 2.0 ([`LICENSE`](LICENSE), [`NOTICE`](NOTICE))

## Apache-2.0 Compatibility Summary

- **Zero GPL or LGPL code in distributed artifacts:** All first-party source code in this repository, the compiled browser ES6 bundle (`dist/`), and the deployed Cloudflare Edge Worker bundle (`adapters/edge/cloudflare/`) are free of GPL and LGPL dependencies.
- **Racket CS runtime:** Leisure Suit Laravel targets Racket CS (`MIT OR Apache-2.0`; Chez Scheme is `Apache-2.0`). The unused `brag` parser package (and its `LGPL` transitive dependency `br-parser-tools-lib`) was removed in ADR 0012 (`core/lsl-compiler.rkt`) and excluded from CI package installs.
- **Dev-only image tooling:** In `adapters/edge/cloudflare/package-lock.json`, `@img/sharp-libvips-*` (`LGPL-3.0-or-later`) is an optional `devDependency` of `cf` / `@cloudflare/vite-plugin` tooling used strictly on developer/CI machines and never bundled or shipped in the Worker runtime.
- **Out-of-process local binaries:** `whisper.cpp` (MIT), `llama.cpp` / `ollama` (MIT), and `ffmpeg` (GPL/LGPL depending on build configuration) are optional local CLI tools invoked via external subprocesses or localhost HTTP (`adapters/ai/`, `scripts/`) and are not linked into or redistributed with this repository.
- **Bundled on-device TTS (`adapters/browser/web/assets/tts/`):** Vendored from `mesmertech/mesm-tts` `web/v3/` (Hugging Face commit `40a3b2aa25ac9f1eea64b7ecb1da39891590820e`, Apache License 2.0), including `pdn v3` WebAssembly engines (`pdn.wasm`, `pdn_r.wasm`), `Heart v3` weights (`weights/v3.pdn`), and the lossless US-English `plx2` frontend (`us.plx2`, `plx2_nn.wasm`, derived from `hexgrad/misaki` 0.9.4). The optional GPL-3.0 eSpeak NG fallback is excluded and not bundled. See [`adapters/browser/web/assets/tts/LICENSES.md`](adapters/browser/web/assets/tts/LICENSES.md).
- **Media & user-loaded files:** All bundled SVG, WebP, PNG artwork, and `adapters/browser/web/assets/leftys-theme.mod` are original or generated repository assets governed by [`LICENSE`](LICENSE) and [`NOTICE`](NOTICE). `adapters/browser/web/mod-browser.js` fetches third-party ProTracker `.mod` files directly in the user's browser and does not redistribute them in this repository.

---

## Bundled Browser ES6 Runtime (`dist/js/runtime/`)

Generated browser bundles include runtime modules from **RacketScript** and its upstream JavaScript libraries. The following permissive copyright notices and disclaimers apply:

### 1. RacketScript (`racketscript-compiler`)
- **License:** MIT License
- **Website:** <https://github.com/racketscript/racketscript>

### 2. HAMT+ (`dist/js/runtime/core/hamt.js`)
- **Copyright:** `Copyright (C) 2016-2021 Matt Bierner, RacketScript Authors`
- **Source reference:** <https://github.com/mattbierner/hamt_plus>
- **License:** MIT License

### 3. `js-numbers` (`dist/js/runtime/core/numbers/scheme-numbers.js`)
- **Copyright:** `Copyright (c) 2010 Danny Yoo` (All Rights Reserved)
- **Source reference:** <https://github.com/dyoo/js-numbers>
- **License Notice:**

```text
Copyright (c) 2010  Danny Yoo
All Rights Reserved.

Permission is hereby granted, free of charge, to any person obtaining
a copy of this software and associated documentation files (the
"Software"), to deal in the Software without restriction, including
without limitation the rights to use, copy, modify, merge, publish,
distribute, sublicense, and/or sell copies of the Software, and to
permit persons to whom the Software is furnished to do so, subject to
the following conditions:

The above copyright notice and this permission notice shall be
included in all copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS-IS" AND WITHOUT WARRANTY OF ANY KIND,
EXPRESS, IMPLIED OR OTHERWISE, INCLUDING WITHOUT LIMITATION, ANY
WARRANTY OF MERCHANTABILITY OR FITNESS FOR A PARTICULAR PURPOSE.

IN NO EVENT SHALL TOM WU BE LIABLE FOR ANY SPECIAL, INCIDENTAL,
INDIRECT OR CONSEQUENTIAL DAMAGES OF ANY KIND, OR ANY DAMAGES WHATSOEVER
RESULTING FROM LOSS OF USE, DATA OR PROFITS, WHETHER OR NOT ADVISED OF
THE POSSIBILITY OF DAMAGE, AND ON ANY THEORY OF LIABILITY, ARISING OUT
OF OR IN CONNECTION WITH THE USE OR PERFORMANCE OF THIS SOFTWARE.

In addition, the following condition applies:

All redistributions must retain an intact copy of this copyright notice
and disclaimer.
```

### 4. `jsbn` (via `scheme-numbers.js`)
- **Copyright:** `Copyright (c) 2003-2009 Tom Wu` (All Rights Reserved)
- **License Notice:**

```text
Copyright (c) 2003-2005  Tom Wu
Copyright (c) 2005-2009  Tom Wu
All Rights Reserved.

Permission is hereby granted, free of charge, to any person obtaining
a copy of this software and associated documentation files (the
"Software"), to deal in the Software without restriction, including
without limitation the rights to use, copy, modify, merge, publish,
distribute, sublicense, and/or sell copies of the Software, and to
permit persons to whom the Software is furnished to do so, subject to
the following conditions:

The above copyright notice and this permission notice shall be
included in all copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS-IS" AND WITHOUT WARRANTY OF ANY KIND,
EXPRESS, IMPLIED OR OTHERWISE, INCLUDING WITHOUT LIMITATION, ANY
WARRANTY OF MERCHANTABILITY OR FITNESS FOR A PARTICULAR PURPOSE.

IN NO EVENT SHALL TOM WU BE LIABLE FOR ANY SPECIAL, INCIDENTAL,
INDIRECT OR CONSEQUENTIAL DAMAGES OF ANY KIND, OR ANY DAMAGES WHATSOEVER
RESULTING FROM LOSS OF USE, DATA OR PROFITS, WHETHER OR NOT ADVISED OF
THE POSSIBILITY OF DAMAGE, AND ON ANY THEORY OF LIABILITY, ARISING OUT
OF OR IN CONNECTION WITH THE USE OR PERFORMANCE OF THIS SOFTWARE.

In addition, the following condition applies:

All redistributions must retain an intact copy of this copyright notice
and disclaimer.
```

---

## Cloudflare Edge Worker Production Dependencies (`adapters/edge/cloudflare/`)

| Package | Version | License | Role |
| --- | --- | --- | --- |
| `@simplewebauthn/server` | `14.1.0` | MIT | WebAuthn passkey verification |
| `@hexagon/base64` | `1.1.28` | MIT | Transitive dep of `@simplewebauthn/server` |
| `@levischuck/tiny-cbor` | `0.2.13` | MIT | Transitive dep of `@simplewebauthn/server` |
| `@peculiar/asn1-android`, `asn1-asym-key`, `asn1-cms`, `asn1-csr`, `asn1-ecc`, `asn1-pfx`, `asn1-pkcs8`, `asn1-pkcs9`, `asn1-rsa`, `asn1-schema`, `asn1-x509`, `asn1-x509-attr`, `asn1-x509-post-quantum`, `utils` | `2.11.1` / `2.0.3` | MIT | Transitive deps of `@simplewebauthn/server` |
| `@peculiar/x509` | `2.2.0` | MIT | Transitive dep of `@simplewebauthn/server` |
| `asn1js` | `3.1.0` | BSD-3-Clause | Transitive dep of `@peculiar/*` |
| `pvtsutils` | `1.3.6` | MIT | Transitive dep of `asn1js` |
| `pvutils` | `1.2.0` | MIT | Transitive dep of `asn1js` |
| `reflect-metadata` | `0.2.2` | Apache-2.0 | Transitive dep of `@simplewebauthn/server` |
| `tsyringe` | `4.10.0` | MIT | Transitive dep of `@peculiar/x509` |
| `tslib` | `2.9.1` / `1.14.1` | 0BSD | Transitive helper |

---

## Native Racket Runtime & Build Dependencies (`info.rkt`)

| Package | License | Copyright / Holder Notes | Role |
| --- | --- | --- | --- |
| Racket CS (`base`, `db-lib`, `web-server-lib`, `rackunit-lib`) | `MIT OR Apache-2.0` | PLT Design Inc. / Racket contributors (Chez Scheme: `Apache-2.0`) | Core runtime, SQLite FTS5, HTTP server |
| `ollama` / `ollama-lib` | BSD-3-Clause | Copyright 2025 Bogdan Popa | Optional local Ollama HTTP client (`adapters/ai/`) |
| `http-easy` / `http-easy-lib`, `actor-lib`, `resource-pool-lib`, `to-jsexpr` / `to-jsexpr-lib`, `monocle-lib` | BSD-3-Clause | Bogdan Popa (transitive deps of `ollama`) | HTTP client & JSON helpers |
| `racketscript-compiler` | MIT | Vishesh Yadav / RacketScript Authors | Compiles `core/` and `lang/` to browser ES6 |
| `graph-lib` | Apache-2.0 | Stephen Chang et al. | Transitive dep of `racketscript-compiler` |
| `threading-lib` | ISC | Alexis King | Transitive dep of `racketscript-compiler` |
| `anaphoric` | CC0-1.0 | Suzanne Soy | Transitive dep of `racketscript-compiler` |
| `struct-define` | `MIT OR Apache-2.0` | Copyright Jay McCarthy | Transitive dep of `ollama-lib` / `racketscript` |
