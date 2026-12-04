# Leisure Suit Laravel

An Inform-7-inspired literal-fiction `#lang lsl` system built on Racket that compiles a single rule-based world/application specification into both a native Racket web application and a browser-deployable JavaScript adventure interface (Zork text parser, Sierra AGI/SCI room viewport, LucasArts SCUMM verb grid, and local voice I/O).

Origin: sparked by the "Laravel on Inform 7" joke in Hacker News thread <https://news.ycombinator.com/item?id=50753828>.

## Repository Documents

- [PLAN.md](PLAN.md) — Phased implementation plan (Phases 0–4)
- [AGENTS.md](AGENTS.md) — Session handover instructions and local toolchain inventory
- [docs/adr/README.md](docs/adr/README.md) — Architecture Decision Records (ADRs 0001–0004)
- [LICENSE](LICENSE) and [NOTICE](NOTICE) — Licensing and copyright status disclosure

## Local Toolchain

- **Racket:** `/Applications/Racket v9.3/bin/racket` and `/Applications/Racket v9.3/bin/raco` (v9.3 CS)
- **Installed Racket packages:** `racketscript-compiler`, `brag`, `ollama`
- **Speech-to-text:** `whisper.cpp` 1.9.6 (`/opt/homebrew/bin/whisper-cli`, installed with `ggml` 1.1.1 and `llama.cpp` 1.1.0)
- **Local LLM runtime:** `ollama` (`/opt/homebrew/bin/ollama`)

Run tool checks via:

```bash
mise run check-tools
```

## License & Copyright Notice

Licensed under the **Apache License, Version 2.0** ([LICENSE](LICENSE)).

**Copyright uncertainty notice:** This project is heavily AI-assisted ("vibecoded"). Copyrightability and ownership of AI-generated portions may be doubtful or limited depending on jurisdiction. See [NOTICE](NOTICE) for the full disclosure; Apache 2.0 terms apply to whatever copyrightable expression exists.
