#lang racket/base

(require rackunit
         racket/file
         racket/path
         racket/runtime-path
         "../core/world.rkt"
         "../core/actions.rkt"
         "../core/rulebooks.rkt"
         "../core/lsl-compiler.rkt"
         (prefix-in bar: "../examples/leftys-crud-bar.lsl")
         (prefix-in blog: "../examples/blog-wiki.lsl")
         (prefix-in linkedin: "../examples/tiny-linkedin.lsl")
         (prefix-in oregon: "../examples/oregon-trail.lsl")
         (prefix-in larryhunt: "../examples/where-in-the-world-is-larry.lsl"))

(define-runtime-path examples-dir "../examples")

(define (spec->comparable s)
  (list (world-spec-title s)
        (world-spec-intro s)
        (world-spec-subtitle s)
        (world-spec-default-mode s)
        (world-spec-default-scope s)
        (world-spec-theme s)
        (world-spec-map-title s)
        (world-spec-soundtrack s)
        (world-spec-status-kinds s)
        (map kind-def-name (world-spec-kinds s))
        (map relation-def-name (world-spec-relations s))
        (map room-def-id (world-spec-rooms s))
        (map room-def-route (world-spec-rooms s))
        (map room-def-soundtrack (world-spec-rooms s))
        (map room-def-visual-prompt (world-spec-rooms s))
        (map room-def-exit-hotspots (world-spec-rooms s))
        (map thing-inst-id (world-spec-initial-things s))
        (map thing-inst-kind (world-spec-initial-things s))
        (map thing-inst-visual-prompt (world-spec-initial-things s))
        (length (world-spec-rules s))
        (world-spec-initial-room s)
        (world-spec-initial-flags s)))

(test-case "Runtime compiler matches compile-time expander on all 5 examples/*.lsl"
  (for ([pair (list (cons "leftys-crud-bar.lsl" bar:world-spec)
                    (cons "blog-wiki.lsl" blog:world-spec)
                    (cons "tiny-linkedin.lsl" linkedin:world-spec)
                    (cons "oregon-trail.lsl" oregon:world-spec)
                    (cons "where-in-the-world-is-larry.lsl" larryhunt:world-spec))])
    (define src (file->string (build-path examples-dir (car pair))))
    (define res (compile-lsl-source src))
    (check-true (lsl-compile-result-ok? res) (format "Compile failed for ~a: ~a" (car pair) (lsl-compile-result-errors res)))
    (check-equal? (lsl-compile-result-errors res) '())
    (check-equal? (spec->comparable (lsl-compile-result-spec res))
                  (spec->comparable (cdr pair))
                  (format "Structural mismatch for ~a" (car pair)))))

(test-case "Runtime compiler builds playable custom diner world with rules and exits"
  (define src
    (string-append
     "#lang lsl\n"
     "Title is \"Night Owl Diner\".\n"
     "Intro is \"Rain-slick neon booth.\".\n"
     "A Plate is a kind of thing.\n"
     "A Plate has a text called name and a number called price.\n"
     "The Diner is a room at \"/diner\".\n"
     "The Kitchen is a room at \"/kitchen\".\n"
     "The Kitchen is north of The Diner.\n"
     "The description of The Diner is \"Chrome stools and hot coffee.\".\n"
     "The backdrop of The Diner is \"motif:diner\".\n"
     "Pie is a Plate in The Diner with name \"Cherry Pie\" and price 4.\n"
     "The player starts in The Diner.\n"
     "The player starts not authenticated.\n"
     "Check entering The Kitchen when the player is not authenticated: refuse 401 with \"Employees only.\".\n"))
  (define res (compile-lsl-source src))
  (check-true (lsl-compile-result-ok? res))
  (define spec (lsl-compile-result-spec res))
  (check-equal? (world-spec-title spec) "Night Owl Diner")
  (define st (make-initial-state spec))
  (define denied (execute-action st (action 'travel 'kitchen #f (hasheq))))
  (check-false (action-result-ok? denied))
  (check-equal? (action-result-status denied) 401))

(test-case "Runtime compiler reports line and column on syntax/semantic errors"
  (define bad-syntax "Title is \"Okay\".\nMissingDot is a room at \"/x\"\n")
  (define r1 (compile-lsl-source bad-syntax))
  (check-false (lsl-compile-result-ok? r1))
  (check-true (pair? (lsl-compile-result-errors r1)))
  (check-equal? (lsl-compile-error-line (car (lsl-compile-result-errors r1))) 2)

  (define bad-sem "Title is \"Bad\".\nA Dog is a kind of wolf.\nR is a room.\n")
  (define r2 (compile-lsl-source bad-sem))
  (check-false (lsl-compile-result-ok? r2))
  (check-true (pair? (lsl-compile-result-errors r2)))
  (check-equal? (lsl-compile-error-line (car (lsl-compile-result-errors r2))) 2)

  (define unterminated "Title is \"Oops.\n")
  (define r3 (compile-lsl-source unterminated))
  (check-false (lsl-compile-result-ok? r3))
  (check-equal? (lsl-compile-error-line (car (lsl-compile-result-errors r3))) 1))

(test-case "Runtime compiler supports ADR 0017 declarations, map kind, exit hotspots, visual prompt, asset backdrop, and defaults"
  (define src
    (string-append
     "#lang lsl\n"
     "Title is \"Chronicle Wiki\".\n"
     "Subtitle is \"Field Notes & Atlas\".\n"
     "Default mode is \"browse\".\n"
     "Default scope is \"all\".\n"
     "Theme is \"editorial\".\n"
     "Map title is \"Field Atlas\".\n"
     "Soundtrack is \"space-editorial\".\n"
     "Status shows Article and AtlasCard.\n"
     "An Article is a kind of content.\n"
     "An Article has a text called title.\n"
     "An AtlasCard is a kind of map.\n"
     "Study is a room at \"/study\".\n"
     "Annex is a room at \"/annex\".\n"
     "Annex is east of Study.\n"
     "The soundtrack of Study is \"leftys-lounge\".\n"
     "The visual prompt of Study is \"Warm oak study with brass desk lamp\".\n"
     "The backdrop of Annex is \"asset:annex-plate-1\".\n"
     "The exit east of Study is at 86, 30 size 12 by 40.\n"
     "The Field Atlas is an AtlasCard in Study with visual prompt \"Illustrated foldout atlas\".\n"
     "The Note is an Article in Study with title \"First Note\".\n"
     "The visual prompt of Note is \"Archival index card\".\n"))
  (define res (compile-lsl-source src))
  (check-true (lsl-compile-result-ok? res) (format "Errors: ~a" (lsl-compile-result-errors res)))
  (define spec (lsl-compile-result-spec res))
  (check-equal? (world-spec-subtitle spec) "Field Notes & Atlas")
  (check-equal? (world-spec-default-mode spec) "browse")
  (check-equal? (world-spec-default-scope spec) "all")
  (check-equal? (world-spec-theme spec) "editorial")
  (check-equal? (world-spec-map-title spec) "Field Atlas")
  (check-equal? (world-spec-soundtrack spec) "space-editorial")
  (check-equal? (world-spec-status-kinds spec) '(article atlascard))
  (check-true (world-kind-is-a? spec 'atlascard 'map))
  (check-true (world-kind-is-a? spec 'atlascard 'thing))
  (define study (world-room spec 'study))
  (define annex (world-room spec 'annex))
  (check-equal? (room-def-soundtrack study) "leftys-lounge")
  (check-equal? (room-def-visual-prompt study) "Warm oak study with brass desk lamp")
  (check-equal? (room-def-backdrop annex) "asset:annex-plate-1")
  (check-equal? (hash-ref (room-def-exit-hotspots study) 'east) (hotspot-def 86 30 12 40))
  (check-false (hash-has-key? (room-def-hotspots study) 'east))
  (define atlas (car (filter (lambda (t) (eq? (thing-inst-id t) 'field-atlas))
                             (world-spec-initial-things spec))))
  (define note (car (filter (lambda (t) (eq? (thing-inst-id t) 'note))
                            (world-spec-initial-things spec))))
  (check-equal? (thing-inst-visual-prompt atlas) "Illustrated foldout atlas")
  (check-equal? (thing-inst-visual-prompt note) "Archival index card"))

(test-case "Runtime compiler infers default-scope and status-kinds when omitted"
  (define content-src
    (string-append
     "#lang lsl\n"
     "Title is \"Auto Wiki\".\n"
     "A Note is a kind of content.\n"
     "A Note has a text called title.\n"
     "A Tag is a kind of thing.\n"
     "A Extra is a kind of thing.\n"
     "Desk is a room at \"/desk\".\n"))
  (define r1 (compile-lsl-source content-src))
  (check-true (lsl-compile-result-ok? r1))
  (define s1 (lsl-compile-result-spec r1))
  (check-equal? (world-spec-default-mode s1) "adventure")
  (check-equal? (world-spec-default-scope s1) "all")
  (check-equal? (world-spec-status-kinds s1) '(note tag))

  (define room-src
    (string-append
     "#lang lsl\n"
     "Title is \"Room Only\".\n"
     "A Relic is a kind of thing.\n"
     "Hall is a room at \"/hall\".\n"))
  (define r2 (compile-lsl-source room-src))
  (check-true (lsl-compile-result-ok? r2))
  (define s2 (lsl-compile-result-spec r2))
  (check-equal? (world-spec-default-scope s2) "room")
  (check-equal? (world-spec-status-kinds s2) '(relic)))

(test-case "Compile-time Include stdlib supports wiki, directory, adventure, idempotency, and diagnostics"
  (define wiki-src
    (string-append
     "#lang lsl\n"
     "Title is \"Composed Wiki\".\n"
     "Include \"wiki\".\n"
     "Include \"wiki\".\n"
     "Home is a room at \"/home\".\n"
     "Start Guide is a WikiPage in Home with title \"Start\" and slug \"start\" and body \"Hello\" and published true.\n"))
  (define rw (compile-lsl-source wiki-src))
  (check-true (lsl-compile-result-ok? rw) (format "Wiki include errs: ~a" (lsl-compile-result-errors rw)))
  (define sw (lsl-compile-result-spec rw))
  (check-true (world-kind-is-content? sw 'wikipage))
  (check-equal? (world-spec-default-scope sw) "all")
  (define st-w (make-initial-state sw))
  (define upd-w (execute-action st-w (action 'update 'start-guide #f (hasheq 'body "Updated"))))
  (check-true (action-result-ok? upd-w))
  (check-equal? (length (world-entity-revisions (action-result-state upd-w) 'start-guide)) 1)

  (define dir-src
    (string-append
     "#lang lsl\n"
     "Title is \"Dir\".\n"
     "Include \"directory\".\n"
     "Lobby is a room at \"/lobby\".\n"))
  (define rd (compile-lsl-source dir-src))
  (check-true (lsl-compile-result-ok? rd))
  (check-true (world-kind-is-a? (lsl-compile-result-spec rd) 'contact 'person))
  (check-not-false (world-relation-def (lsl-compile-result-spec rd) 'connection))

  (define adv-src
    (string-append
     "#lang lsl\n"
     "Title is \"Adv\".\n"
     "Default mode is \"browse\".\n"
     "Include \"adventure\".\n"
     "Gate is a room at \"/gate\".\n"
     "Brass Key is a KeyItem in Gate with purpose \"Open gate\".\n"
     "The player starts not authenticated.\n"))
  (define ra (compile-lsl-source adv-src))
  (check-true (lsl-compile-result-ok? ra))
  (define sa (lsl-compile-result-spec ra))
  (check-equal? (world-spec-default-mode sa) "browse")
  (define use-key (execute-action (make-initial-state sa) (action 'use 'brass-key #f (hasheq))))
  (check-true (action-result-ok? use-key))
  (check-true (world-flag (action-result-state use-key) 'authenticated))

  ;; Error diagnostics with exact line numbers
  (define bad-inc (compile-lsl-source "Title is \"Bad\".\nInclude \"unknown-lib\".\nR is a room.\n"))
  (check-false (lsl-compile-result-ok? bad-inc))
  (check-equal? (lsl-compile-error-line (car (lsl-compile-result-errors bad-inc))) 2)

  (define bad-theme (compile-lsl-source "Title is \"Bad\".\nTheme is \"neon-99\".\nR is a room.\n"))
  (check-false (lsl-compile-result-ok? bad-theme))
  (check-equal? (lsl-compile-error-line (car (lsl-compile-result-errors bad-theme))) 2)

  (define bad-exit-hs
    (compile-lsl-source "Title is \"Bad\".\nR is a room at \"/r\".\nThe exit north of R is at 1, 2 size 3 by 4.\n"))
  (check-false (lsl-compile-result-ok? bad-exit-hs))
  (check-equal? (lsl-compile-error-line (car (lsl-compile-result-errors bad-exit-hs))) 3))

(test-case "User has property modifiers declared before Include take precedence over Include defaults"
  (define src
    (string-append
     "Title is \"Override Before\".\n"
     "A WikiPage is a kind of content.\n"
     "A WikiPage has a required text called title.\n"
     "Include \"wiki\".\n"
     "Lobby is a room at \"/lobby\".\n"
     "The player starts in Lobby.\n"))
  (define res (compile-lsl-source src))
  (check-true (lsl-compile-result-ok? res) (format "Errors: ~a" (lsl-compile-result-errors res)))
  (define spec (lsl-compile-result-spec res))
  (define wp-props (world-kind-properties spec 'wikipage))
  (define title-pd (findf (lambda (pd) (eq? (prop-def-name pd) 'title)) wp-props))
  (check-not-false title-pd)
  (check-true (prop-type-required? (prop-def-type title-pd)))
  (check-not-false (findf (lambda (pd) (eq? (prop-def-name pd) 'slug)) wp-props))
  (check-not-false (findf (lambda (pd) (eq? (prop-def-name pd) 'body)) wp-props)))

(test-case "Runtime compiler handles large 25KB+ LSL sources cleanly"
  (define items-src
    (apply string-append
           (for/list ([i (in-range 1 321)])
             (format "Item_~a is a thing in Lobby.\nThe description of Item_~a is \"Description for item ~a.\".\n" i i i))))
  (define large-src
    (string-append
     "Title is \"Large World\".\n"
     "Lobby is a room at \"/lobby\".\n"
     "The player starts in Lobby.\n"
     items-src))
  (check-true (> (string-length large-src) 25000))
  (define res (compile-lsl-source large-src))
  (check-true (lsl-compile-result-ok? res) (format "Errors: ~a" (lsl-compile-result-errors res)))
  (define spec (lsl-compile-result-spec res))
  (check-equal? (length (world-spec-initial-things spec)) 320))

(test-case "User rules override Include stdlib rules regardless of declaration order"
  (define src-before
    (string-append
     "Title is \"Rule Override Before\".\n"
     "Lobby is a room.\n"
     "Key1 is a KeyItem in Lobby.\n"
     "Instead of using a KeyItem: say \"Custom key handler.\".\n"
     "Include \"adventure\".\n"
     "The player starts in Lobby.\n"))
  (define r-before (compile-lsl-source src-before))
  (check-true (lsl-compile-result-ok? r-before) (format "Errors: ~a" (lsl-compile-result-errors r-before)))
  (define res-before (execute-action (make-initial-state (lsl-compile-result-spec r-before))
                                     (action 'use 'key1 #f (hasheq))))
  (check-true (action-result-ok? res-before))
  (check-equal? (action-result-messages res-before) '("Custom key handler."))
  (check-false (world-flag (action-result-state res-before) 'authenticated))

  (define src-after
    (string-append
     "Title is \"Rule Override After\".\n"
     "Include \"adventure\".\n"
     "Lobby is a room.\n"
     "Key1 is a KeyItem in Lobby.\n"
     "Instead of using a KeyItem: say \"Custom key handler after.\".\n"
     "The player starts in Lobby.\n"))
  (define r-after (compile-lsl-source src-after))
  (check-true (lsl-compile-result-ok? r-after) (format "Errors: ~a" (lsl-compile-result-errors r-after)))
  (define res-after (execute-action (make-initial-state (lsl-compile-result-spec r-after))
                                    (action 'use 'key1 #f (hasheq))))
  (check-true (action-result-ok? res-after))
  (check-equal? (action-result-messages res-after) '("Custom key handler after."))
  (check-false (world-flag (action-result-state res-after) 'authenticated)))

(test-case "Runtime compiler enforces hotspot and exit hotspot percentage bounds (0..100)"
  (define (compile-with-hotspot hs-line)
    (compile-lsl-source
     (string-append
      "Title is \"Bounds Test\".\n"
      "Hall is a room at \"/hall\".\n"
      "Courtyard is a room at \"/courtyard\".\n"
      "Courtyard is north of Hall.\n"
      "Lamp is a thing in Hall.\n"
      hs-line
      "\n")))

  (for ([bad-line
         (list
          ;; Invalid thing hotspot bounds
          "The hotspot of Lamp is at 42, 18 size 0 by 28."
          "The hotspot of Lamp is at 42, 18 size -5 by 28."
          "The hotspot of Lamp is at 42, 18 size 16 by 0."
          "The hotspot of Lamp is at 42, 18 size 16 by -2."
          "The hotspot of Lamp is at -1, 18 size 16 by 28."
          "The hotspot of Lamp is at 42, -1 size 16 by 28."
          "The hotspot of Lamp is at 90, 18 size 11 by 28."
          "The hotspot of Lamp is at 42, 90 size 16 by 11."
          ;; Invalid exit hotspot bounds
          "The exit north of Hall is at 42, 18 size 0 by 28."
          "The exit north of Hall is at 42, 18 size -5 by 28."
          "The exit north of Hall is at 42, 18 size 16 by 0."
          "The exit north of Hall is at 42, 18 size 16 by -2."
          "The exit north of Hall is at -1, 18 size 16 by 28."
          "The exit north of Hall is at 42, -1 size 16 by 28."
          "The exit north of Hall is at 90, 18 size 11 by 28."
          "The exit north of Hall is at 42, 90 size 16 by 11.")])
    (define res (compile-with-hotspot bad-line))
    (check-false (lsl-compile-result-ok? res)
                 (format "Expected bounds failure for: ~a" bad-line))
    (check-true (pair? (lsl-compile-result-errors res))
                (format "Expected error list for: ~a" bad-line))
    (define err (car (lsl-compile-result-errors res)))
    (check-equal? (lsl-compile-error-line err) 6
                  (format "Expected line 6 for: ~a" bad-line))
    (check-true (>= (lsl-compile-error-column err) 1)
                (format "Expected col >= 1 for: ~a" bad-line)))

  (define valid-thing-res
    (compile-with-hotspot "The hotspot of Lamp is at 0, 0 size 100 by 100."))
  (check-true (lsl-compile-result-ok? valid-thing-res)
              (format "Errors: ~a" (lsl-compile-result-errors valid-thing-res)))
  (define valid-exit-res
    (compile-with-hotspot "The exit north of Hall is at 0, 0 size 100 by 100."))
  (check-true (lsl-compile-result-ok? valid-exit-res)
              (format "Errors: ~a" (lsl-compile-result-errors valid-exit-res)))

  ;; Decimal bounds: valid boundaries
  (for ([good-coords
         (list
          "0.5, 0.5 size 99.5 by 99.5"
          "0.1, 0.2 size 99.9 by 99.8"
          "33.3, 14.23 size 66.7 by 85.77"
          "0, 0 size 0.1 by 0.1")])
    (define good-thing-res
      (compile-with-hotspot (format "The hotspot of Lamp is at ~a." good-coords)))
    (check-true (lsl-compile-result-ok? good-thing-res)
                (format "Expected valid decimal thing hotspot (~a), got: ~a"
                        good-coords
                        (lsl-compile-result-errors good-thing-res)))
    (define good-exit-res
      (compile-with-hotspot (format "The exit north of Hall is at ~a." good-coords)))
    (check-true (lsl-compile-result-ok? good-exit-res)
                (format "Expected valid decimal exit hotspot (~a), got: ~a"
                        good-coords
                        (lsl-compile-result-errors good-exit-res))))

  ;; Decimal bounds: invalid boundaries
  (for ([bad-coords
         (list
          "-0.1, 0 size 10 by 10"
          "99.5, 0 size 0.6 by 10"
          "0, 99.5 size 10 by 0.6"
          "0, 0 size 100.1 by 10"
          "0, 0 size 10 by 100.1")])
    (define bad-thing-res
      (compile-with-hotspot (format "The hotspot of Lamp is at ~a." bad-coords)))
    (check-false (lsl-compile-result-ok? bad-thing-res)
                 (format "Expected invalid decimal thing hotspot: ~a" bad-coords))
    (check-equal? (lsl-compile-error-line (car (lsl-compile-result-errors bad-thing-res))) 6)
    (define bad-exit-res
      (compile-with-hotspot (format "The exit north of Hall is at ~a." bad-coords)))
    (check-false (lsl-compile-result-ok? bad-exit-res)
                 (format "Expected invalid decimal exit hotspot: ~a" bad-coords))
    (check-equal? (lsl-compile-error-line (car (lsl-compile-result-errors bad-exit-res))) 6)))

(test-case "tokenize-lsl-source reconstructs source losslessly and classifies #lang lsl tokens"
  (define sample
    (string-append
     "#lang lsl\n"
     "# room comment\n"
     "Title is \"Test Bar\".\n"
     "A Drink has a number called price.\n"
     "East from Lobby is Lounge at \"/lounge\".\n"))
  (define toks (tokenize-lsl-source sample))
  (check-true (list? toks))
  (check-equal? (apply string-append (map (lambda (t) (hash-ref t 'text)) toks)) sample)
  (check-equal? (hash-ref (car toks) 'type) "directive")
  (check-true (ormap (lambda (t) (equal? (hash-ref t 'type) "comment")) toks))
  (check-true (ormap (lambda (t) (equal? (hash-ref t 'type) "string")) toks))
  (check-true (ormap (lambda (t) (equal? (hash-ref t 'type) "direction")) toks))
  (check-true (ormap (lambda (t) (equal? (hash-ref t 'type) "type")) toks)))
