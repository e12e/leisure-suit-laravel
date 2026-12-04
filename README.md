# Leisure Suit Laravel

An Inform-7-inspired literal-fiction `#lang lsl` system built on Racket that compiles a single rule-based world/application specification into both a native Racket web application and a browser-deployable JavaScript adventure interface (Zork text parser, Sierra AGI/SCI room viewport, LucasArts SCUMM verb grid, and local voice I/O).

## Origin & Inspiration

Leisure Suit Laravel traces directly to the "Laravel Multiverse" wave of ports and parodies:

1. Official multi-language Laravel repositories:
   - Laravel for Rust: <https://github.com/laravel/rust-framework>
   - Laravel for Go: <https://github.com/laravel/go>
2. Community parody response:
   - Laravel for COBOL: <https://github.com/pihedy/laravel-cobol>
3. Hacker News discussion of `laravel-cobol` (<https://news.ycombinator.com/item?id=50753828>), where a comment remarked that *"Laravel on Inform 7 would be something bizarre."*

That remark suggested mapping Laravel's web primitives (schemas, relations, routes, middleware, controllers) onto Inform 7's natural-language world model (kinds, relations, rooms, rulebooks) and Sierra/LucasArts adventure conventions (*Leisure Suit Larry* / Lefty's Bar, SCUMM verb grid, Zork parser).

## Live Demo

- **GitHub Pages Demo:** <https://e12e.github.io/leisure-suit-laravel/>

The static demo compiles the `#lang lsl` world specification ([`examples/leftys-crud-bar.lsl`](examples/leftys-crud-bar.lsl)) and pure `core/` rulebooks via RacketScript into ES6 JavaScript (`dist/`), persisting world state in browser `IndexedDB` (`lsl-leftys-db`) alongside Sierra AGI/SCI room scenes, SCUMM verbs, Zork parser input, and optional Web Speech push-to-talk / read-aloud controls. When running locally alongside `mise run serve`, the UI automatically connects to the native Racket HTTP + SQLite server and supports bridging voice input to Ollama (`/api/intent`).

## Repository Documents

- [PLAN.md](PLAN.md) — Phased implementation plan (Phases 0–4) and 15-PR vertical roadmap
- [AGENTS.md](AGENTS.md) — Session handover instructions and local toolchain inventory
- [docs/adr/README.md](docs/adr/README.md) — Architecture Decision Records (ADRs 0001–0005)
- [LICENSE](LICENSE) and [NOTICE](NOTICE) — Licensing and copyright status disclosure

## Quickstart & Local Toolchain

- **Racket:** `/Applications/Racket v9.3/bin/racket` and `/Applications/Racket v9.3/bin/raco` (v9.3 CS)
- **Installed Racket packages:** `racketscript-compiler`, `brag`, `ollama`
- **Speech-to-text:** `whisper.cpp` 1.9.6 (`/opt/homebrew/bin/whisper-cli`, installed with `ggml` 1.1.1 and `llama.cpp` 1.1.0)
- **Local LLM runtime:** `ollama` (`/opt/homebrew/bin/ollama`)

Run checks, link the local `lsl` collection, run the test suite, inspect routes, or start the server and static build:

```bash
mise run check-tools
mise run setup-pkg
mise run test
mise run artisan -- routes
mise run serve
mise run build-browser
mise run smoke-browser
mise run download-whisper-model
mise run voice-smoke -- --text "order a gin fizz please" --no-llm
```

## License & Copyright Notice

Licensed under the **Apache License, Version 2.0** ([LICENSE](LICENSE)).

**Copyright uncertainty notice:** This project is heavily AI-assisted ("vibecoded"). Copyrightability and ownership of AI-generated portions may be doubtful or limited depending on jurisdiction. See [NOTICE](NOTICE) for the full disclosure; Apache 2.0 terms apply to whatever copyrightable expression exists.
