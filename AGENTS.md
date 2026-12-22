# AGENTS.md — Session Handover & Engineering Guidelines

This file orients a dedicated coding session working in `leisure-suit-laravel`.

## 1. Local Toolchain & Paths

Do not install duplicate Homebrew Racket binaries unless explicitly requested; use the existing macOS Racket installation:

- **Racket binary:** `"/Applications/Racket v9.3/bin/racket"` (Welcome to Racket v9.3 [cs])
- **Raco binary:** `"/Applications/Racket v9.3/bin/raco"`
- **Installed Racket user packages (`raco pkg show --user`):**
  - `racketscript-compiler`
  - `ollama` (`Bogdanp/racket-ollama`)
- **Speech-to-text:** `/opt/homebrew/bin/whisper-cli` (`whisper.cpp` 1.9.6 via Homebrew; note `ggml` 1.1.1 and `llama.cpp` 1.1.0 are also installed). GGML `.bin` model files must be downloaded into a git-ignored `models/` directory before running inference.
- **Audio preprocessing:** `/opt/homebrew/bin/ffmpeg`
- **TTS (bundled on-device):** `mesm-tts` `Heart v3` (`pdn v3` WASM, Apache-2.0) vendored under `adapters/browser/web/assets/tts/` (`weights/v3.pdn`, ADR 0028); human microphone voiceovers remain Tier 0 override.
- **Ollama:** `/opt/homebrew/bin/ollama` (start daemon with `ollama serve` when testing AI intent parsing; local manifests observed: `gemma4:e4b`, `qwen3:4b`, `llama3.2:latest`, `devstral:latest`).
- **Node / Python:** Managed via `mise` (`/Users/e12e/.local/share/mise/shims/node`, `/Users/e12e/.local/share/mise/shims/python3`).
- **Cloudflare CLI (`cf` 1.0):** Use `cf` (`adapters/edge/cloudflare/node_modules/.bin/cf` or global `cf`) for all Cloudflare operations (`cf auth login`, `cf dev`, `cf build`, `cf deploy`, `cf d1`, `cf r2`, `cf workers secrets`, `cf rulesets`, `cf billing spend-policies`, `cf cli search`, `cf schema`) rather than Wrangler or the Cloudflare web dashboard.

## 2. Architectural Invariants

1. **Keep `core/` strictly portable:** Code under `core/` and `lang/` runtime targets must compile on both native Racket v9.3 and `racketscript-compiler` (ES6 JS). Avoid `ffi/unsafe`, threads, `racket/web-server`, `db`, and full delimited/undelimited continuations inside `core/`.
2. **Isolate side effects in `adapters/`:** HTTP (`adapters/server/`), browser DOM/Canvas/IndexedDB (`adapters/browser/`), and `whisper.cpp`/Ollama/TTS (`adapters/ai/`) consume pure IR and state transitions from `core/`.
3. **LLM is translator-only:** Never allow an LLM to emit SQL, mutate state directly, or bypass `Before`/`Check` rulebooks. Every natural-language or voice input must resolve to a typed `(verb direct indirect)` action validated against the active room/world state.
4. **Record architectural changes:** Any change to compilation targets, grammar design, or AI/voice boundaries requires updating or adding an ADR in `docs/adr/`.

## 3. Licensing & Attribution

- This repo uses the **Apache License 2.0** (`LICENSE`) with an explicit **AI-assisted / doubtful-copyright** disclosure in `NOTICE` and `README.md`. Preserve `NOTICE` when adding templates or headers.

## 4. Communication & Command Hygiene

- **Voice:** Plain, concise, modest, strictly factual (no marketing language, exclamation marks, or emojis).
- **Commands:** Avoid chaining commands with `&&`, `;`, or `||`, avoid inline `python3 -c` / `node -e`, avoid `$()` command substitutions, and try sandboxed execution before requesting elevation.
- **Git-ignored artifacts:** Never commit `.bin`, `.gguf`, `.wav`, `models/`, `js-build/`, `dist/`, or `.agent_chat/`.

## 5. Provenance Transcript Parity

- Keep [`docs/provenance/TRANSCRIPT.md`](docs/provenance/TRANSCRIPT.md) in sync with merged PRs and major design or implementation waves.
- **When to refresh:** Regenerate the transcript after merging feature or fix PRs, or at the end of a wave or coding session.
- **Command:** Run `mise run export-transcript -- --transcript <appDataDir>/brain/<conversation-id>/.system_generated/logs/transcript.jsonl` (using a portable placeholder path; never commit local `/Users/...` or `/home/...` paths).
- **Verification gate:** `scripts/export-transcript.rkt` executes built-in sanitization and leak verification (`verify_output`). Also run `mise run check-hygiene` before committing or opening a PR so no secrets, tokens, emails, UUIDs, or local host paths are committed.
