#lang racket/base

(require rackunit
         json
         racket/string
         "../core/tickets.rkt"
         "../core/world.rkt"
         "../core/lsl-compiler.rkt")

;; ---------------------------------------------------------------------------
;; Shared Minimal #lang lsl Fixture Worlds
;; ---------------------------------------------------------------------------

(define broken-lsl-source
  "#lang lsl
Title is \"Seaside Demo\".
Intro is \"A minimal room for ticket replay tests.\".

The Lobby is a room.
The route of Lobby is \"/lobby\".
The description of Lobby is \"A quiet tiled lobby.\".

The Vault is a room.
The route of Vault is \"/vault\".
The description of Vault is \"A sealed brass vault.\".

East of Lobby is Vault.

Check entering The Vault:
    refuse 403 with \"Door jammed in broken spec.\".
")

(define fixed-lsl-source
  "#lang lsl
Title is \"Seaside Demo\".
Intro is \"A minimal room for ticket replay tests.\".

The Lobby is a room.
The route of Lobby is \"/lobby\".
The description of Lobby is \"A quiet tiled lobby.\".

The Vault is a room.
The route of Vault is \"/vault\".
The description of Vault is \"A sealed brass vault.\".

East of Lobby is Vault.
")

(define syntax-broken-lsl-source
  "#lang lsl
Title is \"Broken Syntax\"
The Lobby is a room.
")

(define (compile-or-fail src)
  (define res (compile-lsl-source src))
  (check-true (lsl-compile-result-ok? res))
  (lsl-compile-result-spec res))

(define (make-sample-ticket #:snapshot [snap (hasheq 'currentRoom "lobby"
                                                     'flags (hasheq 'vip #t 'badge "gold"))]
                            #:action-tuple [act '("go" "east")]
                            #:error-message [err "Door jammed in broken spec."])
  (make-execution-ticket
   #:ticket-id "tkt-001"
   #:site-id "site-alpha"
   #:session-id "sess-42"
   #:route "/lobby"
   #:action-tuple act
   #:world-state-snapshot snap
   #:rule-trace '((before go) (check go 403))
   #:error-message err
   #:status "halted"
   #:created-at "2027-01-02T03:00:00Z"))

;; ---------------------------------------------------------------------------
;; 1. Constructor Validation & Status Guards
;; ---------------------------------------------------------------------------

(test-case "make-execution-ticket accepts valid statuses and rejects invalid ones"
  (for ([st valid-ticket-statuses])
    (define t
      (make-execution-ticket
       #:ticket-id "t1"
       #:site-id "s1"
       #:session-id "sess1"
       #:route "/r"
       #:action-tuple '("look")
       #:world-state-snapshot (hasheq)
       #:rule-trace '()
       #:error-message ""
       #:status st))
    (check-equal? (execution-ticket-status t) st))
  (check-exn
   exn:fail?
   (lambda ()
     (make-execution-ticket
      #:ticket-id "t1"
      #:site-id "s1"
      #:session-id "sess1"
      #:route "/r"
      #:action-tuple '("look")
      #:world-state-snapshot (hasheq)
      #:rule-trace '()
      #:error-message ""
      #:status "bogus-status"))))

;; ---------------------------------------------------------------------------
;; 2. PII/Secret Redaction
;; ---------------------------------------------------------------------------

(test-case "redact-ticket-value redacts sensitive hash keys recursively"
  (define raw
    (hasheq 'room "lobby"
            'password "hunter2"
            'token "tok-xyz"
            'secret "top-secret"
            'apikey "ak-123"
            'api-key "ak-456"
            'authorization (string-append "Bea" "rer eyJhbGciOiJIUzI1NiJ9.payload.sig")
            'cookie "session=abc123"
            'email "alice@example.com"
            'ssn "123-45-6789"
            'private-key (string-append "-----BEGIN " "PRIVATE KEY-----")
            'nested (hasheq 'safe "visible"
                            'user_email "bob@example.com"
                            'access_token "at-999")))
  (define out (redact-ticket-value raw))
  (check-equal? (hash-ref out 'room) "lobby")
  (check-equal? (hash-ref out 'password) "[REDACTED]")
  (check-equal? (hash-ref out 'token) "[REDACTED]")
  (check-equal? (hash-ref out 'secret) "[REDACTED]")
  (check-equal? (hash-ref out 'apikey) "[REDACTED]")
  (check-equal? (hash-ref out 'api-key) "[REDACTED]")
  (check-equal? (hash-ref out 'authorization) "[REDACTED]")
  (check-equal? (hash-ref out 'cookie) "[REDACTED]")
  (check-equal? (hash-ref out 'email) "[REDACTED]")
  (check-equal? (hash-ref out 'ssn) "[REDACTED]")
  (check-equal? (hash-ref out 'private-key) "[REDACTED]")
  (check-equal? (hash-ref (hash-ref out 'nested) 'safe) "visible")
  (check-equal? (hash-ref (hash-ref out 'nested) 'user_email) "[REDACTED]")
  (check-equal? (hash-ref (hash-ref out 'nested) 'access_token) "[REDACTED]"))

(test-case "redact-ticket-value strips bearer tokens and sk- keys in strings without harming normal words"
  (define s1 (string-append "Header Authorization: " "Bea" "rer eyJhbGciOiJIUzI1NiJ9.abc.def failed"))
  (define r1 (redact-ticket-value s1))
  (check-false (string-contains? r1 "eyJhbGciOiJIUzI1NiJ9"))
  (check-true (string-contains? r1 "Bearer [REDACTED]"))

  (define fake-proj-key (string-append "sk" "-proj-1234567890abcdef"))
  (define s2 (string-append "Used key=" fake-proj-key " and sk-live98765"))
  (define r2 (redact-ticket-value s2))
  (check-false (string-contains? r2 fake-proj-key))
  (check-false (string-contains? r2 "sk-live98765"))
  (check-true (string-contains? r2 "[REDACTED]"))

  (define safe-words "Complete task-101 on disk-0 and ask-help")
  (check-equal? (redact-ticket-value safe-words) safe-words))

;; ---------------------------------------------------------------------------
;; 3. JSON Round-Trip Serialization
;; ---------------------------------------------------------------------------

(test-case "execution-ticket->jsexpr produces valid JSON and round-trips losslessly"
  (define t (make-sample-ticket
             #:snapshot (hasheq 'currentRoom "lobby"
                                'flags (hasheq 'vip #t 'score 7)
                                'password "secret-value"
                                'note "Bearer mysecrettoken123")
             #:error-message "Failed with sk-test123456"))
  ;; Unredacted round-trip
  (define js-raw (execution-ticket->jsexpr t #:redact? #f))
  (define encoded-raw (jsexpr->string js-raw))
  (define decoded-raw (string->jsexpr encoded-raw))
  (define t2 (jsexpr->execution-ticket decoded-raw))
  (check-equal? (execution-ticket-ticket-id t2) "tkt-001")
  (check-equal? (execution-ticket-site-id t2) "site-alpha")
  (check-equal? (execution-ticket-session-id t2) "sess-42")
  (check-equal? (execution-ticket-route t2) "/lobby")
  (check-equal? (execution-ticket-action-tuple t2) '("go" "east"))
  (check-equal? (hash-ref (execution-ticket-world-state-snapshot t2) 'currentRoom) "lobby")
  (check-equal? (hash-ref (hash-ref (execution-ticket-world-state-snapshot t2) 'flags) 'vip) #t)
  (check-equal? (hash-ref (hash-ref (execution-ticket-world-state-snapshot t2) 'flags) 'score) 7)
  (check-equal? (hash-ref (execution-ticket-world-state-snapshot t2) 'password) "secret-value")
  (check-equal? (execution-ticket-error-message t2) "Failed with sk-test123456")
  (check-equal? (execution-ticket-status t2) "halted")
  (check-equal? (execution-ticket-created-at t2) "2027-01-02T03:00:00Z")

  ;; Default (redacted) serialization
  (define js-redacted (execution-ticket->jsexpr t))
  (define encoded-redacted (jsexpr->string js-redacted))
  (check-false (string-contains? encoded-redacted "secret-value"))
  (check-false (string-contains? encoded-redacted "mysecrettoken123"))
  (check-false (string-contains? encoded-redacted "sk-test123456"))
  (check-equal? (hash-ref (hash-ref js-redacted 'worldStateSnapshot) 'password) "[REDACTED]")

  ;; String-keyed hash input to jsexpr->execution-ticket (Edge/D1 parity)
  (define str-h
    (hash "ticketId" "tkt-str"
          "siteId" "site-b"
          "sessionId" "sess-b"
          "route" "/vault"
          "actionTuple" '("look")
          "worldStateSnapshot" (hash "currentRoom" "vault")
          "ruleTrace" '()
          "errorMessage" "oops"
          "status" "inspecting"
          "createdAt" "2027-01-02T04:00:00Z"))
  (define t3 (jsexpr->execution-ticket str-h))
  (check-equal? (execution-ticket-ticket-id t3) "tkt-str")
  (check-equal? (execution-ticket-status t3) "inspecting"))

;; ---------------------------------------------------------------------------
;; 4. Tier 1 Sandboxed eval-lsl-in-ticket
;; ---------------------------------------------------------------------------

(test-case "eval-lsl-in-ticket supports metadata reads (route, flags, room, inventory, error)"
  (define t (make-sample-ticket))
  (define r-route (eval-lsl-in-ticket t "route"))
  (check-true (hash-ref r-route 'ok))
  (check-equal? (hash-ref r-route 'tier) 1)
  (check-equal? (hash-ref r-route 'result) "/lobby")

  (define r-room (eval-lsl-in-ticket t "room"))
  (check-true (hash-ref r-room 'ok))
  (check-equal? (hash-ref r-room 'result) "lobby")

  (define r-flags (eval-lsl-in-ticket t "flags"))
  (check-true (hash-ref r-flags 'ok))
  (check-equal? (hash-ref (hash-ref r-flags 'result) 'vip) #t)
  (check-equal? (hash-ref (hash-ref r-flags 'result) 'badge) "gold")

  (define r-err (eval-lsl-in-ticket t "error"))
  (check-true (hash-ref r-err 'ok))
  (check-equal? (hash-ref r-err 'result) "Door jammed in broken spec."))

(test-case "eval-lsl-in-ticket simulates commands without mutating caller state"
  (define spec (compile-or-fail fixed-lsl-source))
  (define state0 (make-initial-state spec))
  (define t (make-sample-ticket))
  (define r-go (eval-lsl-in-ticket t "go east" #:spec spec #:state state0))
  (check-true (hash-ref r-go 'ok))
  (check-equal? (hash-ref r-go 'tier) 1)
  (check-equal? (hash-ref (hash-ref r-go 'result) 'room) "vault")
  ;; Original state must remain untouched
  (check-equal? (world-state-current-room state0) 'lobby)

  (define r-look (eval-lsl-in-ticket t "cmd: look" #:spec spec))
  (check-true (hash-ref r-look 'ok))
  (check-equal? (hash-ref (hash-ref r-look 'result) 'room) "lobby"))

(test-case "eval-lsl-in-ticket compiles LSL snippets and evaluates TAL expressions"
  (define t (make-sample-ticket))
  (define r-ok (eval-lsl-in-ticket t (string-append "compile: " fixed-lsl-source)))
  (check-true (hash-ref r-ok 'ok))
  (check-equal? (hash-ref r-ok 'tier) 1)
  (check-true (hash-ref (hash-ref r-ok 'result) 'compiled?))

  (define r-bad (eval-lsl-in-ticket t syntax-broken-lsl-source))
  (check-false (hash-ref r-bad 'ok))
  (check-equal? (hash-ref r-bad 'tier) 1)
  (check-true (string? (hash-ref r-bad 'error)))

  (define r-tal (eval-lsl-in-ticket t "string:Room=${room},vip=${flags/vip}"))
  (check-true (hash-ref r-tal 'ok))
  (check-equal? (hash-ref r-tal 'tier) 1)
  (check-equal? (hash-ref r-tal 'result) "Room=lobby,vip=true")

  (define r-path (eval-lsl-in-ticket t "flags/vip"))
  (check-true (hash-ref r-path 'ok))
  (check-equal? (hash-ref r-path 'result) #t)

  (define r-py (eval-lsl-in-ticket t "tal:python:1+1"))
  (check-false (hash-ref r-py 'ok)))

(test-case "eval-lsl-in-ticket rejects host-escape patterns"
  (define t (make-sample-ticket))
  (for ([bad (list "(require racket/system)"
                   "require \"fs\""
                   "ffi/unsafe"
                   "(system \"ls\")"
                   "system(\"whoami\")"
                   "(eval '(+ 1 2))"
                   "<script>alert(1)</script>"
                   "DROP TABLE users;")])
    (define res (eval-lsl-in-ticket t bad))
    (check-false (hash-ref res 'ok) bad)
    (check-equal? (hash-ref res 'tier) 1 bad)
    (check-true (string? (hash-ref res 'error)) bad)))

;; ---------------------------------------------------------------------------
;; 5. Deterministic Replay With Patched Source
;; ---------------------------------------------------------------------------

(test-case "replay-ticket-with-source fails on broken spec and passes on fixed spec"
  (define t (make-sample-ticket #:action-tuple '("go" "east")))

  (define bad-res (replay-ticket-with-source t broken-lsl-source))
  (check-true (hash-ref bad-res 'compiled?))
  (check-false (hash-ref bad-res 'actionOk?))
  (check-false (hash-ref bad-res 'ok))
  (check-true (pair? (hash-ref bad-res 'messages)))

  (define syntax-res (replay-ticket-with-source t syntax-broken-lsl-source))
  (check-false (hash-ref syntax-res 'compiled?))
  (check-false (hash-ref syntax-res 'actionOk?))
  (check-false (hash-ref syntax-res 'ok))
  (check-true (pair? (hash-ref syntax-res 'errors)))

  (define good-res (replay-ticket-with-source t fixed-lsl-source))
  (check-true (hash-ref good-res 'compiled?))
  (check-true (hash-ref good-res 'actionOk?))
  (check-true (hash-ref good-res 'ok))
  (check-equal? (hash-ref good-res 'errors) '()))

;; ---------------------------------------------------------------------------
;; 6. Git Unified Patch & Redacted rackunit Regression Test Export
;; ---------------------------------------------------------------------------

(test-case "generate-ticket-patch-and-test emits unified diff and redacted rackunit test"
  (define secret-ticket
    (make-sample-ticket
     #:snapshot (hasheq 'currentRoom "lobby"
                        'password "super-secret-password"
                        'api-key "sk-live99999999"
                        'email "private@example.com")
     #:error-message (string-append "Auth failed with " "Bea" "rer eyJhbGciOiJIUzI1NiJ9.foo.bar")))
  (define out
    (generate-ticket-patch-and-test secret-ticket
                                    broken-lsl-source
                                    fixed-lsl-source
                                    #:target-file "examples/demo.lsl"))
  (define patch (hash-ref out 'patch))
  (define rtest (hash-ref out 'regressionTest))

  ;; Unified diff structure checks
  (check-true (string-contains? patch "--- a/examples/demo.lsl\n"))
  (check-true (string-contains? patch "+++ b/examples/demo.lsl\n"))
  (check-true (string-contains? patch "@@ -"))
  (check-true (string-contains? patch "-Check entering The Vault:"))

  ;; Regression test structure + redaction + readable Racket syntax checks
  (check-true (string-contains? rtest "#lang racket/base"))
  (check-true (string-contains? rtest "(require rackunit"))
  (check-true (string-contains? rtest "make-execution-ticket"))
  (check-true (string-contains? rtest "replay-ticket-with-source"))
  (check-true (string-contains? rtest "[REDACTED]"))
  (check-false (string-contains? rtest "super-secret-password"))
  (check-false (string-contains? rtest "sk-live99999999"))
  (check-false (string-contains? rtest "private@example.com"))
  (check-false (string-contains? rtest "eyJhbGciOiJIUzI1NiJ9"))
  (check-not-exn
   (lambda ()
     (define in (open-input-string rtest))
     (read-line in)
     (let loop ()
       (define d (read in))
       (unless (eof-object? d) (loop))))))
