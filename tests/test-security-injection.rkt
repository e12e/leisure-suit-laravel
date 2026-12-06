#lang racket/base

(require rackunit
         racket/string
         db
         "../core/world.rkt"
         "../core/actions.rkt"
         "../core/effects.rkt"
         "../core/search.rkt"
         "../core/lsl-compiler.rkt"
         "../lang/reader.rkt"
         "../adapters/server/db.rkt"
         (prefix-in bar: "../examples/leftys-crud-bar.lsl"))

(test-case "LSL reader and compiler neutralize Racket code injection and malformed payloads"
  ;; Attempted Racket reader/unquote injection inside strings stays literal data
  (define tricky-src
    (string-append
     "#lang lsl\n"
     "Title is \",(error 'rce)\".\n"
     "Intro is \"#reader racket/base (exit 1)\".\n"
     "Lobby is a room at \"/lobby\".\n"
     "The player starts in Lobby.\n"))
  (define cr (compile-lsl-source tricky-src))
  (check-true (lsl-compile-result-ok? cr))
  (check-equal? (world-spec-title (lsl-compile-result-spec cr)) ",(error 'rce)")

  ;; Read-syntax evaluates cleanly with literal string intact and zero code execution
  (define stx (read-syntax 'inj-test (open-input-string tricky-src)))
  (define parent-ns (current-namespace))
  (define ns (make-base-namespace))
  (define spec
    (parameterize ([current-namespace ns])
      (namespace-attach-module parent-ns "../core/world.rkt")
      (eval stx)
      (dynamic-require ''lsl-world 'world-spec)))
  (check-equal? (world-spec-intro spec) "#reader racket/base (exit 1)")

  ;; Unquoted Racket S-expression rejected at lexer/parser boundary
  (define unquoted-cr (compile-lsl-source "Title is ,(system \"whoami\").\nLobby is a room.\n"))
  (check-false (lsl-compile-result-ok? unquoted-cr))

  ;; NUL byte and oversized payloads rejected cleanly
  (define nul-cr (compile-lsl-source "Title is \"Bad\0\".\nLobby is a room.\n"))
  (check-false (lsl-compile-result-ok? nul-cr))

  (define huge-cr (compile-lsl-source (make-string (+ 262144 10) #\a)))
  (check-false (lsl-compile-result-ok? huge-cr)))

(test-case "SQLite DB and FTS5 search sanitize SQL injection and FTS operator payloads"
  (define conn (open-world-db ":memory:" bar:world-spec))

  (for ([payload (in-list
                  '("Ale'; DROP TABLE lsl_entities; --"
                    "\" OR 1=1*"
                    "NEAR(name, price)"
                    "title:House OR NOT"
                    "House\" \"Ale"
                    "a\0b"))])
    (define hits (search-world-db conn bar:world-spec payload #f))
    (check-pred list? hits (format "Search crashed for payload ~s" payload)))

  ;; Ensure table still intact after SQLi attempts
  (define s-after (load-world-state conn bar:world-spec))
  (check-not-false (world-get-thing s-after 'house-ale))
  (disconnect conn))

(test-case "Compiler rejects circular kind inheritance and enforces strict owner under session-auth-enforced"
  ;; Self-parent cycle
  (define self-cycle
    (compile-lsl-source
     (string-append
      "Title is \"Cycle\".\n"
      "A Widget is a kind of Widget.\n"
      "Lobby is a room.\n")))
  (check-false (lsl-compile-result-ok? self-cycle))

  ;; 2-node inheritance cycle + instance
  (define pair-cycle
    (compile-lsl-source
     (string-append
      "Title is \"Cycle 2\".\n"
      "A Alpha is a kind of Beta.\n"
      "A Beta is a kind of Alpha.\n"
      "The item1 is an Alpha in Lobby.\n"
      "Lobby is a room.\n")))
  (check-false (lsl-compile-result-ok? pair-cycle))

  ;; world-kind-properties terminates safely even on synthetic cyclic spec
  (define synthetic-cyclic-spec
    (world-spec "cyc" "Cyc" "" 'lobby '()
                (list (kind-def 'alpha 'beta (list (prop-def 'tag 'text #f)))
                      (kind-def 'beta 'alpha '()))
                '() '() '() (hasheq) #f))
  (check-true (<= (length (world-kind-properties synthetic-cyclic-spec 'alpha)) 2))

  ;; Long query string in search-world is bounded cleanly without throwing
  (define big-q (string-join (for/list ([i (in-range 100)]) "ale") " "))
  (define hits (search-world (make-initial-state bar:world-spec) big-q))
  (check-pred list? hits)

  ;; player-is-owner? under session-auth-enforced refuses bare 'owner flag or 'player owner-id
  (define st0 (make-initial-state bar:world-spec))
  (define st-enforced
    (world-set-flag (world-set-flag st0 'owner #t) 'session-auth-enforced #t))
  (check-false (player-is-owner? st-enforced (action 'look 'house-ale #f (hasheq)))))
