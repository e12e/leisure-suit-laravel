#lang racket/base

(require rackunit
         racket/file
         racket/path
         racket/runtime-path
         racket/system
         setup/dirs
         "../core/world.rkt"
         "../core/actions.rkt"
         "../core/lsl-compiler.rkt"
         "../core/format.rkt"
         "../core/tal-context.rkt"
         (prefix-in lsl: "../lang/reader.rkt"))

(define-runtime-path world-rkt-path "../core/world.rkt")
(define-runtime-path entry-rkt-path "../adapters/browser/entry.rkt")

(define (find-racks-exe)
  (define user-bin (find-user-console-bin-dir))
  (define sys-bin (find-console-bin-dir))
  (or (and user-bin (file-exists? (build-path user-bin "racks")) (build-path user-bin "racks"))
      (and sys-bin (file-exists? (build-path sys-bin "racks")) (build-path sys-bin "racks"))
      (find-executable-path "racks")))

(test-case "World-level Splash syntax: default mode, Splash mode, inline showing, case-insensitivity, and empty target"
  ;; Default mode is "once"
  (define src-default
    (string-append
     "#lang lsl\n"
     "Title is \"Default Splash\".\n"
     "Splash is \"catalog-overview\".\n"
     "Lobby is a room at \"/lobby\".\n"))
  (define r-def (compile-lsl-source src-default))
  (check-true (lsl-compile-result-ok? r-def) (format "Errors: ~a" (lsl-compile-result-errors r-def)))
  (define s-def (lsl-compile-result-spec r-def))
  (check-equal? (world-spec-splash s-def) (hasheq 'target "catalog-overview" 'mode "once"))

  ;; Separate Splash mode before and after Splash is ...
  (define src-mode-after
    (string-append
     "#lang lsl\n"
     "Title is \"Mode After\".\n"
     "Splash is \"/about\".\n"
     "Splash mode is \"GUEST\".\n"
     "Lobby is a room at \"/lobby\".\n"))
  (define r-ma (compile-lsl-source src-mode-after))
  (check-true (lsl-compile-result-ok? r-ma) (format "Errors: ~a" (lsl-compile-result-errors r-ma)))
  (check-equal? (world-spec-splash (lsl-compile-result-spec r-ma))
                (hasheq 'target "/about" 'mode "guest"))

  (define src-mode-before
    (string-append
     "#lang lsl\n"
     "Title is \"Mode Before\".\n"
     "Splash mode is \"always\".\n"
     "Splash is \"welcome-splash\".\n"
     "Lobby is a room at \"/lobby\".\n"))
  (define r-mb (compile-lsl-source src-mode-before))
  (check-true (lsl-compile-result-ok? r-mb) (format "Errors: ~a" (lsl-compile-result-errors r-mb)))
  (check-equal? (world-spec-splash (lsl-compile-result-spec r-mb))
                (hasheq 'target "welcome-splash" 'mode "always"))

  ;; Inline showing (unquoted and quoted, mixed case)
  (for ([mode-pair (in-list '(("once" "once")
                              ("ALWAYS" "always")
                              ("Guest" "guest")
                              ("\"always\"" "always")
                              ("\"GUEST\"" "guest")))])
    (define raw-m (car mode-pair))
    (define exp-m (cadr mode-pair))
    (define src-in
      (string-append
       "#lang lsl\n"
       "Title is \"Inline\".\n"
       "Splash is \"welcome\" showing " raw-m ".\n"
       "Lobby is a room at \"/lobby\".\n"))
    (define r-in (compile-lsl-source src-in))
    (check-true (lsl-compile-result-ok? r-in) (format "Inline failed for ~a: ~a" raw-m (lsl-compile-result-errors r-in)))
    (check-equal? (world-spec-splash (lsl-compile-result-spec r-in))
                  (hasheq 'target "welcome" 'mode exp-m)))

  ;; Empty string normalizes splash to #f
  (define src-empty
    (string-append
     "#lang lsl\n"
     "Title is \"Empty Splash\".\n"
     "Splash is \"\" showing always.\n"
     "Lobby is a room at \"/lobby\".\n"))
  (define r-empty (compile-lsl-source src-empty))
  (check-true (lsl-compile-result-ok? r-empty))
  (check-false (world-spec-splash (lsl-compile-result-spec r-empty))))

(test-case "Lookahead collision guards allow Splash as a room, thing, or directional exit"
  (define src
    (string-append
     "#lang lsl\n"
     "Title is \"Collision Guard\".\n"
     "Lobby is a room at \"/lobby\".\n"
     "Splash is a room at \"/splash\".\n"
     "Splash is east of Lobby.\n"
     "Annex is a room at \"/annex\".\n"
     "Splash is northeast of Annex.\n"
     "Splash mode is a room at \"/splash-mode\".\n"
     "A Relic is a kind of thing.\n"
     "Splash is an Relic in Lobby.\n"))
  (define res (compile-lsl-source src))
  (check-true (lsl-compile-result-ok? res) (format "Collision guard failed: ~a" (lsl-compile-result-errors res)))
  (define spec (lsl-compile-result-spec res))
  (check-false (world-spec-splash spec))
  (check-not-false (world-room spec 'splash))
  (check-not-false (world-room spec 'splash-mode))
  (check-equal? (hash-ref (room-def-exits (world-room spec 'lobby)) 'east) 'splash)
  (check-equal? (hash-ref (room-def-exits (world-room spec 'annex)) 'northeast) 'splash))

(test-case "Per-room splash: quoted, unquoted <Thing>, inline showing, and The splash mode of <Room>"
  (define src
    (string-append
     "#lang lsl\n"
     "Title is \"Room Splashes\".\n"
     "A Notice is a kind of content.\n"
     "A Notice has a text called title and a slug called slug and a markdown called body.\n"
     "Lobby is a room at \"/lobby\".\n"
     "Alley is a room at \"/alley\".\n"
     "Vault is a room at \"/vault\".\n"
     "Quiet is a room at \"/quiet\".\n"
     "Alley is east of Lobby.\n"
     "Vault is east of Alley.\n"
     "Quiet is south of Lobby.\n"
     "The Welcome Card is a Notice in Alley with title \"Welcome\" and slug \"welcome-card\" and body \"Hello.\".\n"
     "The splash of Lobby is \"/about\".\n"
     "The splash mode of Lobby is \"guest\".\n"
     "The splash of Alley is The Welcome Card.\n"
     "The splash of Vault is Welcome Card showing always.\n"
     "The splash of Quiet is \"\".\n"
     "The splash mode of Quiet is \"always\".\n"
     "The player starts in Lobby.\n"))
  (define res (compile-lsl-source src))
  (check-true (lsl-compile-result-ok? res) (format "Room splash compile failed: ~a" (lsl-compile-result-errors res)))
  (define spec (lsl-compile-result-spec res))
  (check-false (world-spec-splash spec))
  (check-equal? (room-def-splash (world-room spec 'lobby))
                (hasheq 'target "/about" 'mode "guest"))
  (check-equal? (room-def-splash (world-room spec 'alley))
                (hasheq 'target "welcome-card" 'mode "once"))
  (check-equal? (room-def-splash (world-room spec 'vault))
                (hasheq 'target "welcome-card" 'mode "always"))
  (check-false (room-def-splash (world-room spec 'quiet))))

(test-case "Invalid splash modes emit compile errors with exact line numbers"
  (define bad1
    (compile-lsl-source "Title is \"Bad\".\nSplash mode is \"bogus\".\nLobby is a room.\n"))
  (check-false (lsl-compile-result-ok? bad1))
  (check-equal? (lsl-compile-error-line (car (lsl-compile-result-errors bad1))) 2)

  (define bad2
    (compile-lsl-source "Title is \"Bad\".\nSplash is \"/about\" showing sometimes.\nLobby is a room.\n"))
  (check-false (lsl-compile-result-ok? bad2))
  (check-equal? (lsl-compile-error-line (car (lsl-compile-result-errors bad2))) 2)

  (define bad3
    (compile-lsl-source "Title is \"Bad\".\nLobby is a room.\nThe splash mode of Lobby is \"never\".\n"))
  (check-false (lsl-compile-result-ok? bad3))
  (check-equal? (lsl-compile-error-line (car (lsl-compile-result-errors bad3))) 3)

  (define bad4
    (compile-lsl-source "Title is \"Bad\".\nLobby is a room.\nThe splash of Lobby is \"/about\" showing hourly.\n"))
  (check-false (lsl-compile-result-ok? bad4))
  (check-equal? (lsl-compile-error-line (car (lsl-compile-result-errors bad4))) 3))

(test-case "IR defaults, lang/reader.rkt AOT round-trip, and build-scene-data serialization"
  ;; Positional backward compatibility for room-def and world-spec
  (define legacy-room (room-def 'r "R" "/r" "" "" (hasheq) (hasheq)))
  (check-false (room-def-splash legacy-room))
  (define legacy-spec (world-spec "T" "I" '() '() (list legacy-room) '() '() 'r (hasheq)))
  (check-false (world-spec-splash legacy-spec))

  (define src
    (string-append
     "#lang lsl\n"
     "Title is \"Splash IR\".\n"
     "Splash is \"catalog-overview\" showing guest.\n"
     "Lobby is a room at \"/lobby\".\n"
     "Alley is a room at \"/alley\".\n"
     "Alley is east of Lobby.\n"
     "The splash of Alley is \"alley-cue\" showing always.\n"
     "The player starts in Lobby.\n"))
  (define res (compile-lsl-source src))
  (check-true (lsl-compile-result-ok? res))
  (define spec (lsl-compile-result-spec res))

  ;; lang/reader.rkt AOT round-trip
  (define rt-stx (lsl:read-syntax 'splash-ir-test (open-input-string src)))
  (define parent-ns (current-namespace))
  (define ns (make-base-namespace))
  (define rt-spec
    (parameterize ([current-namespace ns])
      (namespace-attach-module parent-ns world-rkt-path)
      (eval rt-stx)
      (dynamic-require ''lsl-world 'world-spec)))
  (check-equal? (world-spec-splash rt-spec) (world-spec-splash spec))
  (check-equal? (room-def-splash (world-room rt-spec 'lobby)) #f)
  (check-equal? (room-def-splash (world-room rt-spec 'alley))
                (hasheq 'target "alley-cue" 'mode "always"))

  ;; build-scene-data serialization on world and room
  (define st0 (make-initial-state spec))
  (define scene0 (build-scene-data st0))
  (check-equal? (hash-ref scene0 "splash") (hash "target" "catalog-overview" "mode" "guest"))
  (check-false (hash-ref (hash-ref scene0 "room") "splash"))

  (define st1 (world-set-current-room st0 'alley))
  (define scene1 (build-scene-data st1))
  (check-equal? (hash-ref scene1 "splash") (hash "target" "catalog-overview" "mode" "guest"))
  (check-equal? (hash-ref (hash-ref scene1 "room") "splash")
                (hash "target" "alley-cue" "mode" "always")))

(test-case "Semantic highlighting and idempotent compile-preserving format-lsl-source for splash"
  (define messy
    (string-append
     "#lang   lsl\n"
     "splash   is   \"catalog-overview\"   SHOWING   GUEST .\n"
     "title   is   \"Format Splash\" .\n"
     "Lobby is a room at \"/lobby\" .\n"
     "Alley is a room at \"/alley\" .\n"
     "Alley is east of Lobby .\n"
     "Welcome Note is a thing in Alley .\n"
     "the splash of Lobby is \"/about\" .\n"
     "the splash mode of Lobby is \"ONCE\" .\n"
     "the splash of Alley is Welcome Note showing ALWAYS .\n"
     "Splash is a room at \"/splash\" .\n"))
  (define c-raw (compile-lsl-source messy))
  (check-true (lsl-compile-result-ok? c-raw) (format "Messy compile failed: ~a" (lsl-compile-result-errors c-raw)))

  (define f1 (format-lsl-source messy))
  (check-true (lsl-format-result-ok? f1) (format "Format failed: ~a" (lsl-format-result-errors f1)))
  (define f2 (format-lsl-source (lsl-format-result-text f1)))
  (check-true (lsl-format-result-ok? f2))
  (check-equal? (lsl-format-result-text f2) (lsl-format-result-text f1))

  (define formatted-txt (lsl-format-result-text f1))
  (check-true (regexp-match? #rx"Splash is \"catalog-overview\" showing guest\\." formatted-txt))
  (check-true (regexp-match? #rx"The splash of Lobby is \"/about\"\\." formatted-txt))
  (check-true (regexp-match? #rx"The splash mode of Lobby is \"ONCE\"\\." formatted-txt))
  (check-true (regexp-match? #rx"The splash of Alley is Welcome Note showing always\\." formatted-txt))
  (check-true (regexp-match? #rx"Splash is a room at \"/splash\"\\." formatted-txt))

  (define c-fmt (compile-lsl-source formatted-txt))
  (check-true (lsl-compile-result-ok? c-fmt) (format "Formatted compile failed: ~a" (lsl-compile-result-errors c-fmt)))
  (check-equal? (world-spec-splash (lsl-compile-result-spec c-fmt))
                (world-spec-splash (lsl-compile-result-spec c-raw)))
  (check-equal? (room-def-splash (world-room (lsl-compile-result-spec c-fmt) 'lobby))
                (room-def-splash (world-room (lsl-compile-result-spec c-raw) 'lobby)))
  (check-equal? (room-def-splash (world-room (lsl-compile-result-spec c-fmt) 'alley))
                (room-def-splash (world-room (lsl-compile-result-spec c-raw) 'alley)))

  ;; Highlighting tokens
  (define toks (tokenize-lsl-source formatted-txt))
  (define nonws (filter (lambda (t) (not (equal? (hash-ref t 'type) "whitespace"))) toks))
  (define line3 (filter (lambda (t) (= (hash-ref t 'line) 3)) nonws))
  (check-true (ormap (lambda (t) (and (equal? (hash-ref t 'text) "Splash")
                                      (equal? (hash-ref t 'type) "control")))
                     line3))
  (check-true (ormap (lambda (t) (and (equal? (hash-ref t 'text) "showing")
                                      (equal? (hash-ref t 'type) "control")))
                     line3))
  (check-true (ormap (lambda (t) (and (equal? (hash-ref t 'text) "guest")
                                      (equal? (hash-ref t 'type) "type")))
                     line3))
  (define line11 (filter (lambda (t) (= (hash-ref t 'line) 11)) nonws))
  (check-true (ormap (lambda (t) (and (equal? (hash-ref t 'text) "splash")
                                      (equal? (hash-ref t 'type) "subject")))
                     line11))
  (check-true (ormap (lambda (t) (and (equal? (hash-ref t 'text) "always")
                                      (equal? (hash-ref t 'type) "type")))
                     line11)))

(test-case "Markdown and TAL rewrite allow lsl://tutorial while keeping unsafe lsl:// hrefs neutralized"
  (define rendered (markdown->html "[Start Tutorial](lsl://tutorial) and [Bad](lsl://evil/../../etc)"))
  (check-true (regexp-match? #rx"href=\"lsl://tutorial\"" rendered))
  (check-false (regexp-match? #rx"lsl://evil" rendered))
  (check-equal? (rewrite-wiki-hrefs "<a href=\"lsl://tutorial\">Go</a>" "/u/alice/site" '())
                "<a href=\"/?mode=tutorial\">Go</a>")
  (check-equal? (rewrite-wiki-hrefs "<a href=\"lsl://tutorial\">Go</a>" "." '() 'home)
                "<a href=\"./?mode=tutorial\">Go</a>")
  (check-equal? (rewrite-wiki-hrefs "<a href=\"lsl://tutorial\">Go</a>" "." '() 'subpage)
                "<a href=\"../?mode=tutorial\">Go</a>"))

(test-case "RacketScript (racks) compiles adapters/browser/entry.rkt cleanly"
  (define racks-exe (find-racks-exe))
  (check-not-false racks-exe "Could not locate racks executable")
  (define tmp-dir (make-temporary-file "lsl-splash-racks-~a" 'directory))
  (dynamic-wind
    void
    (lambda ()
      (define out-port (open-output-string))
      (define err-port (open-output-string))
      (define ok?
        (parameterize ([current-output-port out-port]
                       [current-error-port err-port])
          (system* racks-exe "-t" "plain" "-n" "-d" (path->string tmp-dir)
                   (path->string entry-rkt-path))))
      (check-true ok?
                  (format "racks failed for adapters/browser/entry.rkt:\nstdout:\n~a\nstderr:\n~a"
                          (get-output-string out-port)
                          (get-output-string err-port)))
      (check-true (file-exists? (build-path tmp-dir "modules" "entry.rkt.js"))))
    (lambda ()
      (when (directory-exists? tmp-dir)
        (delete-directory/files tmp-dir)))))
