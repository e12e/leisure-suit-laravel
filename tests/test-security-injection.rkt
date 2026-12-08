#lang racket/base

(require rackunit
         racket/string
         db
         "../core/world.rkt"
         "../core/actions.rkt"
         "../core/effects.rkt"
         "../core/rulebooks.rkt"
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
  (check-false (player-is-owner? st-enforced (action 'look 'house-ale #f (hasheq))))

  ;; protected-auth-flag? blocks in-world mutation of super-admin under session-auth-enforced
  (check-true (protected-auth-flag? 'super-admin))
  (define spoof-super-spec
    (lsl-compile-result-spec
     (compile-lsl-source
      (string-append
       "#lang lsl\n"
       "Title is \"Spoof Guard\".\n"
       "Lobby is a room.\n"
       "Badge is a thing in Lobby.\n"
       "Instead of using Badge: set super-admin to true.\n"))))
  (define st-spoof
    (world-set-flag (world-set-flag (make-initial-state spoof-super-spec)
                                    'session-role "guest")
                    'session-auth-enforced #t))
  (define spoof-res (execute-action st-spoof (action 'use 'badge #f (hasheq))))
  (check-false (action-result-ok? spoof-res))
  (check-equal? (action-result-status spoof-res) 403)
  (check-false (player-is-super-admin? (action-result-state spoof-res)))

  ;; M2.2 Fix 4 & Fix 6 security guarantees:
  ;; 1. Unauthenticated session with spoofed/stale admin role yields 401, not 403, and owner predicate is false
  ;; 2. Owner role still enforces owner-id match on entities owned by another user
  ;; 3. search action cannot bypass Allow ... read <Kind>
  (define sec-spec
    (lsl-compile-result-spec
     (compile-lsl-source
      (string-append
       "#lang lsl\n"
       "Title is \"Search & Auth Sec\".\n"
       "Include \"auth\".\n"
       "Include \"publishing\".\n"
       "Desk is a room at \"/desk\".\n"
       "SecretPost is a Post in Desk with title \"Top Secret\" and slug \"secret\" and body \"classified-xyz\" and published false.\n"
       "Allow users to create and read Post.\n"
       "Allow owners to update Post.\n"))))
  (define s-sec0 (make-initial-state sec-spec))
  (define s-unauth-admin
    (world-set-flag
     (world-set-flag
      (world-set-flag s-sec0 'session-auth-enforced #t)
      'authenticated #f)
     'session-role "admin"))
  (check-false (player-is-authenticated? s-unauth-admin))
  (check-false (player-is-owner? s-unauth-admin (action 'create 'post #f (hasheq))))
  (check-equal? (action-result-status (execute-action s-unauth-admin (action 'examine 'secretpost #f (hasheq)))) 401)
  (check-equal? (action-result-status (execute-action s-unauth-admin (action 'search "classified-xyz" #f (hasheq)))) 401)

  ;; User Alice creates a Post; Bob with session-role="owner" cannot update Alice's Post
  (define s-alice
    (world-set-flag
     (world-set-flag
      (world-set-flag
       (world-set-flag s-sec0 'session-auth-enforced #t)
       'authenticated #t)
      'session-user-id "u-alice")
     'session-role "user"))
  (define alice-cr (execute-action s-alice (action 'create 'post #f (hasheq 'id "alice-sec" 'title "Alice Sec" 'slug "alice-sec" 'body "b"))))
  (check-equal? (action-result-status alice-cr) 201)
  (define s-bob-owner
    (world-set-flag
     (world-set-flag
      (world-set-flag
       (world-set-flag (action-result-state alice-cr) 'session-auth-enforced #t)
       'authenticated #t)
      'session-user-id "u-bob")
     'session-role "owner"))
  (check-false (player-is-owner? s-bob-owner (action 'update 'alice-sec #f (hasheq))))
  (check-equal? (action-result-status (execute-action s-bob-owner (action 'update 'alice-sec #f (hasheq 'body "tamper")))) 403))
