# 02. Lifecycle and Rulebooks

This chapter maps standard PHP Laravel (`laravel.com/docs/lifecycle` and `controllers`) to `#lang lsl`. In PHP Laravel, `public/index.php` boots the HTTP Kernel, passes an `Illuminate\Http\Request` through middleware and Form Request validation into a controller method, and returns a `Response`. In *Leisure Suit Laravel*, every interface (parser, HTTP router, SCUMM grid, and voice/AI translator) compiles to the same immutable `(action verb direct indirect payload)` struct processed by a deterministic five-phase rulebook pipeline.

## Crosswalk

| Aspect | PHP Laravel (`laravel.com/docs`) | Leisure Suit Laravel (`#lang lsl`) |
| --- | --- | --- |
| App Bootstrap | `bootstrap/app.php` (`Application::configure()->withRouting(...)->create()`) | `lang/reader.rkt` -> `core/lsl-compiler.rkt` emits `world-spec` + `(make-world-state)` |
| Request Container | `Illuminate\Http\Request`, route parameters, `FormRequest` | `(struct action (verb direct indirect payload))` |
| Handler Response | JSON, Blade/Inertia response, or redirect | `(struct action-result (ok? status state messages diffs scene))` |
| Execution Pipeline | Global middleware -> route match -> route middleware -> controller -> response | `Before` -> `Check` -> `Instead` -> `Carry out` -> `Report` |
| Short-Circuit / Abort | Middleware or `abort(401)` returns early | `Before` or `Check` `refuse <status> with "..."` returns unchanged `state` |

## Application Bootstrap

When Racket loads a `#lang lsl` module:

1. `lang/reader.rkt` reads the raw source text (up to 256 KB, NUL-rejected) and delegates to `compile-lsl-source` in `core/lsl-compiler.rkt`.
2. `core/lsl-compiler.rkt` resolves kinds, unique properties, relations, rooms, opposite exits, things, hotspots, player flags, and rules, emitting a `world-spec` struct and a zero-argument `(make-world-state)` constructor.
3. At runtime, compiled worlds depend only on `racket/base` and `core/world.rkt` so both AOT modules and live Wizard edits compile identically on native Racket and ES6 JavaScript via `racks`.

## Request and Command Dispatch

`core/actions.rkt` defines the canonical action contract shared by every adapter:

- `(action verb direct indirect payload)` where `verb` is one of `canonical-verbs`:
  `look`, `examine`, `go`, `travel`, `take`, `drop`, `use`, `talk`, `order`, `create`, `delete`, `update`, `search`, `inventory`, `help`.
- `payload` is an immutable hash (`hasheq`) carrying parsed properties (such as `name`, `headline`, `email`, or `years`).
- `(execute-action state act)` in `core/rulebooks.rkt` returns `(action-result ok? status state messages diffs scene)`.

Adapters map external inputs into `action` structs without bypassing rulebooks:

- Text parser (`core/parser.rkt`): `(parse-command state "get badge")` -> `(action 'take 'badge #f (hasheq))`.
- HTTP intent (`core/rulebooks.rkt`): `(dispatch-http-intent state 'POST "/rolodex/contacts" body)` -> `(action 'go 'contact-rolodex ...)` then `(action 'create 'contact #f body)`.
- Browser SCUMM / Wizard UI (`adapters/browser/entry.rkt`): `runAction(state, verb, direct, indirect, payload)`.
- Voice/AI (`adapters/ai/intent.rkt`): LLM translates speech text strictly into a typed `(action ...)` and never mutates state or emits SQL.

## The Five-Phase Rulebook Pipeline

`(execute-action state act)` in `core/rulebooks.rkt` evaluates five phases in fixed order. Rules within each phase are sorted by priority (`cond-specificity + target-specificity`) and declaration order.

1. **`Before`:** Runs before action validation. Any `refuse [status] with "..."` returns `(refuse-unchanged state status msgs)` immediately with zero state changes.
2. **`Check`:** Validates preconditions (room locks, permissions, item availability). Any refusal rolls back completely to the initial `state` passed into `execute-action`.
3. **`Instead`:** Matches at most one rule (the highest-priority match). If matched, it executes its effect and **short-circuits Phases 4 and 5**.
4. **`Carry out`:** Executes all matching `Carry out` rules. If none match, `core/rulebooks.rkt` falls back to `(default-carry-out state act)` in `core/actions.rkt` (covering built-in `look`, `examine`, `go`, `travel`, `take`, `drop`, `inventory`, `talk`, `use`, `order`, `create`, `update`, `delete`, `search`, `help`).
5. **`Report`:** Runs after a successful `Carry out` (custom or default) to append user-facing confirmation messages without duplicating side effects.

Every refusal returns `ok? = #f` and the original pre-action `state` (`refuse-unchanged`), providing automatic per-turn rollback.

## Handlers as Rules and Effects

A rulebook statement in `#lang lsl` follows:

```text
<Phase> <RuleAction> [when <CondExpr>]: <EffectList>.
```

Supported rule phases: `Before`, `Check`, `Instead` (or `Instead of`), `Carry out`, `Report`.

Supported condition atoms in `when` (joined by `and`):

- `[the] player is [not] <flag>` (for example, `when the player is not authenticated` or `when the player is not owner`)
- `[the] player is [not] carrying <RefName>`
- `[the] player is [not] in <RefName>`
- `target is [not] owned` (tests whether `owner-id` is set on `target`)
- Target property comparisons (`target's <prop> is [not] <literal>`, `greater than <n>`, `less than <n>`)

Supported effects in `<EffectList>` (joined by `and`, implemented in `core/effects.rkt`):

- `refuse [<status>] with "..."` (status defaults to `403` when omitted)
- `say "..."`
- `set <flag> to <literal>` / `set <prop> of target to <literal>`
- `create a/an <Kind> [on <Relation>]`
- `relate target to <Entity> via <Relation>` / `unrelate target from <Entity> via <Relation>`
- `record revision`
- `delete target`

Note on `Carry out` fallthrough: `core/actions.rkt` implements built-in handlers for `create`, `update`, and `delete` (`422` on validation failure, `404` on missing target). `Carry out creating` and `Carry out deleting` override the default handler and must explicitly include `create a/an <Kind>` or `delete target`; `Carry out updating` falls through to apply property updates automatically when no `"update"` diff was emitted (so `Carry out updating a <Kind>: record revision` saves revisions alongside the update).

## Step 2 (Build-Along): Adding Rulebook Handlers to Tiny LinkedIn

This complete `#lang lsl` module adds a `Contact` kind, an `authenticated` player flag, a `Before` guard returning HTTP `401`, a `Carry out` creation handler, and a `Report` handler for examination:

```lsl
#lang lsl

Title is "Tiny LinkedIn".
Intro is "Welcome to Tiny LinkedIn. Inspect /lobby or add a Contact.".

A Contact is a kind of person.
A Contact has a text called name and a text called headline.

Networking Lobby is a room at "/lobby".
The description of Networking Lobby is "A bright atrium with a directory board.".

Grace Hopper is a Contact in Networking Lobby with name "Grace Hopper" and headline "Compiler Pioneer".
The description of Grace Hopper is "A pioneering compiler architect.".

The player starts in Networking Lobby.
The player starts not authenticated.

Before creating a Contact when the player is not authenticated: refuse 401 with "Sign in before adding a Contact.".
Carry out creating a Contact: create a Contact and say "Added Contact to the directory.".
Report examining a Contact: say "Contact profile verified.".
```

All `Before` and `Check` refusals preserve the initial world state and return the refusal HTTP status code (`401` here) in `action-result-status`.
