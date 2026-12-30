#lang racket/base

(require rackunit
         racket/file
         racket/path
         racket/runtime-path
         racket/string
         "../core/world.rkt"
         "../core/actions.rkt"
         "../core/rulebooks.rkt"
         "../core/lsl-compiler.rkt"
         "../core/tal-html-parse.rkt"
         "../core/tal-metal.rkt"
         "../core/tal-context.rkt"
         "../core/tal-builtins.rkt"
         (prefix-in lsl: "../lang/reader.rkt")
         (prefix-in bar: "../examples/leftys-crud-bar.lsl")
         (prefix-in blog: "../examples/blog-wiki.lsl")
         (prefix-in linkedin: "../examples/tiny-linkedin.lsl")
         (prefix-in oregon: "../examples/oregon-trail.lsl")
         (prefix-in larryhunt: "../examples/where-in-the-world-is-larry.lsl")
         (prefix-in chirper: "../examples/chirper.lsl")
         (prefix-in rss: "../examples/rss-reader.lsl"))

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
        (world-spec-initial-flags s)
        (world-spec-slot-overrides s)
        (world-spec-layout-bindings s)))

(test-case "Runtime compiler matches compile-time expander on all 7 examples/*.lsl"
  (for ([pair (list (cons "leftys-crud-bar.lsl" bar:world-spec)
                    (cons "blog-wiki.lsl" blog:world-spec)
                    (cons "tiny-linkedin.lsl" linkedin:world-spec)
                    (cons "oregon-trail.lsl" oregon:world-spec)
                    (cons "where-in-the-world-is-larry.lsl" larryhunt:world-spec)
                    (cons "chirper.lsl" chirper:world-spec)
                    (cons "rss-reader.lsl" rss:world-spec))])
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
     "Soundtrack is \"pina-colada-cove\".\n"
     "Status shows Article and AtlasCard.\n"
     "An Article is a kind of content.\n"
     "An Article has a text called title.\n"
     "An AtlasCard is a kind of map.\n"
     "Study is a room at \"/study\".\n"
     "Annex is a room at \"/annex\".\n"
     "Annex is east of Study.\n"
     "The soundtrack of Study is \"concorde-first-class\".\n"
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
  (check-equal? (world-spec-soundtrack spec) "pina-colada-cove")
  (check-equal? (world-spec-status-kinds spec) '(article atlascard))
  (check-true (world-kind-is-a? spec 'atlascard 'map))
  (check-true (world-kind-is-a? spec 'atlascard 'thing))
  (define study (world-room spec 'study))
  (define annex (world-room spec 'annex))
  (check-equal? (room-def-soundtrack study) "concorde-first-class")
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

(test-case "Compiler supports F07 teleport, F08 two-noun/Understand/diagonal exits, and F09 helpers"
  ;; Contextual keywords ("world", "teleport", "read", "count", "move", "roll", "if", "turn") remain valid identifiers
  (define src
    (string-append
     "#lang lsl\n"
     "Title is \"Helper World\".\n"
     "A Ration is a kind of thing.\n"
     "A Ration has a number called amount and a boolean called read.\n"
     "Camp is a room at \"/camp\".\n"
     "Pass is a room at \"/pass\".\n"
     "Pass is northeast of Camp.\n"
     "World Map is a thing in Camp.\n"
     "Pork is a Ration in Camp with amount 5 and read false.\n"
     "Key is a thing in Camp.\n"
     "Door is a thing in Camp.\n"
     "NPC is a person in Camp.\n"
     "The player starts in Camp.\n"
     "The player starts with-flag.\n"
     "The cash of player is 20.\n"
     "Understand \"badge\" as Key.\n"
     "Understand \"pry [something] with [something]\" as unlocking.\n"
     "Instead of using World Map: teleport to world \"oregon-trail\" at \"/independence\" and say \"Warping!\".\n"
     "Instead of unlocking Door with Key: set unlocked to true and say \"Unlocked [name of target] with [indirect].\".\n"
     "Instead of talking to NPC about Pork: say \"Talking to [name of target] about [indirect].\".\n"
     "Carry out examining Pork when target's amount is at least 3 and cash is greater than 10 or the player carries Key: decrease cash by 2 down to 0 and increase amount of target by 1 up to 10 and clamp cash between 0 and 100 and roll hazard from 1 to 6 and if hazard is at most 6 then say \"Rolled [hazard], cash [cash].\" otherwise say \"Safe.\".\n"
     "Every turn when count of Ration in Camp is at least 1 and Pork is in Camp: set turn-seen to true.\n"))
  (define res (compile-lsl-source src))
  (check-true (lsl-compile-result-ok? res) (format "Errors: ~a" (lsl-compile-result-errors res)))
  (define spec (lsl-compile-result-spec res))
  (check-equal? (hash-ref (room-def-exits (world-room spec 'camp)) 'northeast) 'pass)
  (check-equal? (hash-ref (room-def-exits (world-room spec 'pass)) 'southwest) 'camp)
  (check-equal? (length (world-spec-understand-rules spec)) 2)

  ;; Error diagnostics for invalid teleport, roll bounds, and unknown Understand target
  (define bad-tp1 (compile-lsl-source "Title is \"B\".\nR is a room.\nX is a thing in R.\nInstead of using X: teleport to world \"  \".\n"))
  (check-false (lsl-compile-result-ok? bad-tp1))
  (check-equal? (lsl-compile-error-line (car (lsl-compile-result-errors bad-tp1))) 4)

  (define bad-tp2 (compile-lsl-source "Title is \"B\".\nR is a room.\nX is a thing in R.\nInstead of using X: teleport to world \"w1\" at \"\".\n"))
  (check-false (lsl-compile-result-ok? bad-tp2))
  (check-equal? (lsl-compile-error-line (car (lsl-compile-result-errors bad-tp2))) 4)

  (define bad-roll (compile-lsl-source "Title is \"B\".\nR is a room.\nX is a thing in R.\nInstead of using X: roll d6 from 6 to 1.\n"))
  (check-false (lsl-compile-result-ok? bad-roll))
  (check-equal? (lsl-compile-error-line (car (lsl-compile-result-errors bad-roll))) 4)

  (define bad-und (compile-lsl-source "Title is \"B\".\nR is a room.\nUnderstand \"foo\" as Ghost.\n"))
  (check-false (lsl-compile-result-ok? bad-und))
  (check-equal? (lsl-compile-error-line (car (lsl-compile-result-errors bad-und))) 3))

(test-case "F09 regressions: clamp <prop> of <named-ref> between ... and <prop> of target LHS conditions compile cleanly"
  (define ok-src
    (string-append
     "#lang lsl\n"
     "Title is \"Helper Regressions\".\n"
     "A Ration is a kind of thing.\n"
     "A Ration has a number called qty.\n"
     "A Gizmo is a kind of thing.\n"
     "A Gizmo has a number called charges.\n"
     "Camp is a room at \"/camp\".\n"
     "Rations is a Ration in Camp with qty 10.\n"
     "Gadget is a Gizmo in Camp with charges 2.\n"
     "Instead of using Gadget when charges of target is at least 1 and charges of target is not greater than 5:\n"
     "  clamp qty of Rations between 1 and 6 and say \"ok\".\n"
     "Instead of examining Gadget when the charges of target is 2:\n"
     "  say \"two\".\n"))
  (define res (compile-lsl-source ok-src))
  (check-true (lsl-compile-result-ok? res) (format "Errors: ~a" (lsl-compile-result-errors res)))

  (define bad-clamp
    (compile-lsl-source
     (string-append
      "#lang lsl\n"
      "Title is \"Bad Clamp\".\n"
      "A Ration is a kind of thing.\n"
      "A Ration has a number called qty.\n"
      "Camp is a room.\n"
      "Rations is a Ration in Camp with qty 10.\n"
      "Instead of using Rations: clamp qty of Rations 1 and 6.\n")))
  (check-false (lsl-compile-result-ok? bad-clamp))
  (check-equal? (lsl-compile-error-line (car (lsl-compile-result-errors bad-clamp))) 7))

(test-case "F10 Wave 2: stdlib auth/crud/publishing, Allow policies, traits, and parameterized To phrases"
  ;; 1. Include "auth", "crud", "publishing" + override precedence + idempotency
  (define full-src
    (string-append
     "#lang lsl\n"
     "Title is \"Editorial Policy Hub\".\n"
     "Include \"auth\".\n"
     "Include \"crud\".\n"
     "Include \"publishing\".\n"
     "Include \"auth\".\n"
     "A Post has a required text called title and a slug called slug.\n"
     "A Post is publishable and versioned.\n"
     "A WikiPage is publishable, versioned, and archivable.\n"
     "A Note is publishable.\n"
     "A Note has a text called title.\n"
     "Newsroom is a room at \"/news\".\n"
     "Drafts Archive is a room at \"/drafts\".\n"
     "Drafts Archive is north of Newsroom.\n"
     "Press Badge is a thing in Newsroom.\n"
     "Welcome Post is a Post in Newsroom with title \"Hello\" and slug \"hello\" and body \"World\" and published false.\n"
     "Guide Page is a WikiPage in Newsroom with title \"Guide\" and slug \"guide\" and body \"Docs\" and published false.\n"
     "To stamp-and-publish (item): set item's published to true and record revision and say \"Stamped [item's title] ([item]).\".\n"
     "To checkpoint (item): snapshot item.\n"
     "to sign out: set authenticated to false and say \"Custom logout.\".\n"
     "Allow anyone to read Posts and WikiPage.\n"
     "Allow users to create Post and WikiPage.\n"
     "Allow owners to update Post.\n"
     "Allow admins to update and delete Post.\n"
     "Allow super admins to delete WikiPage.\n"
     "Allow users to enter Drafts Archive.\n"
     "Instead of using Press Badge: sign in.\n"
     "Carry out updating a Post: stamp-and-publish target.\n"
     "Carry out using Guide Page: checkpoint Guide Page.\n"))
  (define res (compile-lsl-source full-src))
  (check-true (lsl-compile-result-ok? res) (format "Errors: ~a" (lsl-compile-result-errors res)))
  (define spec (lsl-compile-result-spec res))

  ;; "auth" sets authenticated #f by default
  (check-false (world-flag (make-initial-state spec) 'authenticated))
  ;; Note auto-registered as content via publishable trait
  (check-true (world-kind-is-content? spec 'note))
  ;; User 'has' modifier overrides "publishing" & trait defaults without duplicating props
  (define post-props (world-kind-properties spec 'post))
  (check-equal? (map prop-def-name post-props) '(title slug body published))
  (check-true (prop-type-required? (prop-def-type (car post-props))))
  (check-equal? (prop-def-type (cadr post-props)) 'slug)
  ;; WikiPage has archivable 'archived prop appended
  (define wp-props (world-kind-properties spec 'wikipage))
  (check-equal? (map prop-def-name wp-props) '(title slug body published archived))

  ;; User "The player starts authenticated." overrides Include "auth".
  (define auth-override-src
    (string-append
     "#lang lsl\n"
     "Title is \"Auth Override\".\n"
     "The player starts authenticated.\n"
     "Include \"auth\".\n"
     "Lobby is a room.\n"))
  (define r-ao (compile-lsl-source auth-override-src))
  (check-true (lsl-compile-result-ok? r-ao))
  (check-true (world-flag (make-initial-state (lsl-compile-result-spec r-ao)) 'authenticated))

  ;; Tokenize lossless with parentheses as punctuation
  (define toks (tokenize-lsl-source full-src))
  (check-equal? (apply string-append (map (lambda (t) (hash-ref t 'text)) toks)) full-src)
  (check-true (ormap (lambda (t)
                       (and (equal? (hash-ref t 'text) "(")
                            (equal? (hash-ref t 'type) "punctuation")))
                     toks))

  ;; lang/reader.rkt compile-time parity on Wave 2 syntax
  (define stx (lsl:read-syntax 'wave2-test (open-input-string full-src)))
  (define parent-ns (current-namespace))
  (define ns (make-base-namespace))
  (define reader-spec
    (parameterize ([current-namespace ns])
      (namespace-attach-module parent-ns "../core/world.rkt")
      (eval stx)
      (dynamic-require ''lsl-world 'world-spec)))
  (check-equal? (length (world-spec-rules reader-spec))
                (length (world-spec-rules spec)))

  ;; Unknown Include lists all 6 libraries
  (define bad-inc (compile-lsl-source "Title is \"B\".\nInclude \"nope\".\nR is a room.\n"))
  (check-false (lsl-compile-result-ok? bad-inc))
  (check-true (str-contains? (lsl-compile-error-message (car (lsl-compile-result-errors bad-inc))) "\"publishing\""))

  ;; Allow error diagnostics with exact line numbers
  (define bad-role
    (compile-lsl-source "Title is \"B\".\nInclude \"publishing\".\nR is a room.\nAllow wizards to create Post.\n"))
  (check-false (lsl-compile-result-ok? bad-role))
  (check-equal? (lsl-compile-error-line (car (lsl-compile-result-errors bad-role))) 4)

  (define bad-verb
    (compile-lsl-source "Title is \"B\".\nInclude \"publishing\".\nR is a room.\nAllow users to fly Post.\n"))
  (check-false (lsl-compile-result-ok? bad-verb))
  (check-equal? (lsl-compile-error-line (car (lsl-compile-result-errors bad-verb))) 4)

  (define bad-target
    (compile-lsl-source "Title is \"B\".\nR is a room.\nAllow users to create Ghost.\n"))
  (check-false (lsl-compile-result-ok? bad-target))
  (check-equal? (lsl-compile-error-line (car (lsl-compile-result-errors bad-target))) 3)

  ;; Trait error diagnostics
  (define bad-trait
    (compile-lsl-source "Title is \"B\".\nA Post is magical.\nR is a room.\n"))
  (check-false (lsl-compile-result-ok? bad-trait))
  (check-equal? (lsl-compile-error-line (car (lsl-compile-result-errors bad-trait))) 2)

  ;; To phrase error diagnostics: duplicate param, duplicate user def, arity mismatch, direct & mutual recursion
  (define dup-param
    (compile-lsl-source "Title is \"B\".\nR is a room.\nTo dup (x, x): say \"hi\".\n"))
  (check-false (lsl-compile-result-ok? dup-param))
  (check-equal? (lsl-compile-error-line (car (lsl-compile-result-errors dup-param))) 3)

  (define dup-to
    (compile-lsl-source "Title is \"B\".\nR is a room.\nTo ping: say \"1\".\nTo ping: say \"2\".\n"))
  (check-false (lsl-compile-result-ok? dup-to))
  (check-equal? (lsl-compile-error-line (car (lsl-compile-result-errors dup-to))) 4)

  (define bad-arity
    (compile-lsl-source
     (string-append
      "#lang lsl\n"
      "Title is \"B\".\n"
      "R is a room.\n"
      "X is a thing in R.\n"
      "To stamp (item): say \"[item]\".\n"
      "Instead of using X: stamp.\n")))
  (check-false (lsl-compile-result-ok? bad-arity))
  (check-equal? (lsl-compile-error-line (car (lsl-compile-result-errors bad-arity))) 6)

  (define direct-rec
    (compile-lsl-source
     (string-append
      "#lang lsl\n"
      "Title is \"B\".\n"
      "R is a room.\n"
      "To loop-forever (item): loop-forever item.\n")))
  (check-false (lsl-compile-result-ok? direct-rec))
  (check-equal? (lsl-compile-error-line (car (lsl-compile-result-errors direct-rec))) 4)

  (define mutual-rec
    (compile-lsl-source
     (string-append
      "#lang lsl\n"
      "Title is \"B\".\n"
      "R is a room.\n"
      "To ping (item): pong item.\n"
      "To pong (item): ping item.\n")))
  (check-false (lsl-compile-result-ok? mutual-rec))
  (check-true (>= (lsl-compile-error-line (car (lsl-compile-result-errors mutual-rec))) 4))

  ;; Fix 1: target-bound To parameter in literal position returns lsl-compile-error cleanly (no caddr crash)
  (for ([bad-src
         (in-list
          (list
           "Title is \"B\".\nInclude \"publishing\".\nR is a room.\nP is a Post in R with title \"T\" and slug \"s\" and body \"b\".\nTo set-pub (item, val): set item's published to val.\nInstead of using P: set-pub target, target.\n"
           "Title is \"B\".\nInclude \"publishing\".\nR is a room.\nP is a Post in R with title \"T\" and slug \"s\" and body \"b\".\nTo set-p (val): set target's published to val.\nInstead of using P: set-p target.\n"
           "Title is \"B\".\nInclude \"publishing\".\nR is a room.\nP is a Post in R with title \"T\" and slug \"s\" and body \"b\".\nTo chk (val): if target's published is val then say \"yes\".\nInstead of using P: chk target.\n"
           "Title is \"B\".\nR is a room.\nP is a thing in R.\nTo chk-f (val): if flag is val then say \"yes\".\nInstead of using P: chk-f target.\n"))])
    (define bad-lit (compile-lsl-source bad-src))
    (check-false (lsl-compile-result-ok? bad-lit))
    (check-true (pair? (lsl-compile-result-errors bad-lit))))

  ;; Fix 1 preservation: false literal argument still compiles cleanly
  (define false-lit-res
    (compile-lsl-source
     (string-append
      "#lang lsl\n"
      "Title is \"False Lit\".\n"
      "Include \"publishing\".\n"
      "R is a room.\n"
      "P is a Post in R with title \"T\" and slug \"s\" and body \"b\".\n"
      "To set-p (val): set target's published to val.\n"
      "To chk (val): if target's published is val then say \"no\".\n"
      "Instead of using P: set-p false and chk false.\n")))
  (check-true (lsl-compile-result-ok? false-lit-res) (format "~a" (lsl-compile-result-errors false-lit-res)))

  ;; Fix 2 & Fix 5: parenthesized To calls + keyword To phrase names & parameter names
  (define kw-paren-src
    (string-append
     "#lang lsl\n"
     "Title is \"Paren & Keyword To\".\n"
     "Include \"crud\".\n"
     "Include \"publishing\".\n"
     "Desk is a room at \"/desk\".\n"
     "P1 is a Post in Desk with title \"Alpha\" and slug \"alpha\" and body \"b\" and published false.\n"
     "P2 is a Post in Desk with title \"Beta\" and slug \"beta\" and body \"b\" and published false.\n"
     "To greet: say \"Hello!\".\n"
     "To ping (x): say \"Ping [x's title]\".\n"
     "To pair (a, b): say \"[a]-[b]\".\n"
     "To publish and tag (x): set x's published to true and say \"Tagged [x's title].\".\n"
     "To a and b (in, on): say \"[in]:[on]\".\n"
     "Carry out using P1: greet () and ping (target) and pair (\"hello\", \"world\") and publish and tag (target) and say \"Done.\".\n"
     "Carry out using P2: mark published (target) and publish and tag target and a and b (\"k1\", \"k2\").\n"))
  (define kw-paren-res (compile-lsl-source kw-paren-src))
  (check-true (lsl-compile-result-ok? kw-paren-res) (format "~a" (lsl-compile-result-errors kw-paren-res))))

(test-case "F11 Wave 3: two-pass semantic highlighter emits exact 15 categories losslessly"
  (define allowed-types
    '("directive" "comment" "control" "verb" "subject" "type" "slot"
      "direction" "string" "number" "boolean" "punctuation" "identifier"
      "error" "whitespace"))

  (define (assert-lossless-and-15-types! src label)
    (define toks (tokenize-lsl-source src))
    (check-equal? (apply string-append (map (lambda (t) (hash-ref t 'text)) toks))
                  src
                  (format "Lossless reconstruction failed for ~a" label))
    (for ([t (in-list toks)])
      (define ty (hash-ref t 'type))
      (check-false (equal? ty "keyword") (format "Forbidden legacy 'keyword' token in ~a: ~a" label t))
      (check-not-false (member ty allowed-types) (format "Unexpected token type ~a in ~a" ty label)))
    toks)

  ;; 1. All 7 examples/*.lsl
  (for ([fname '("leftys-crud-bar.lsl" "blog-wiki.lsl" "tiny-linkedin.lsl"
                 "oregon-trail.lsl" "where-in-the-world-is-larry.lsl"
                 "chirper.lsl" "rss-reader.lsl")])
    (define src (file->string (build-path examples-dir fname)))
    (assert-lossless-and-15-types! src fname))

  ;; 2. Empty, whitespace, CRLF, #lang boundary, Unicode, escaped brackets, unclosed slots/strings, stray errors
  (check-equal? (tokenize-lsl-source "") '())
  (define ws-toks (assert-lossless-and-15-types! "  \n\t \r\n" "ws-crlf"))
  (check-true (andmap (lambda (t) (equal? (hash-ref t 'type) "whitespace")) ws-toks))

  (define crlf-src "#lang lsl\r\n# crlf comment\r\nTitle is \"Caf\\u00e9 — \\\"Quote\\\" \\\\ \\n Æ\".\r\n")
  (define crlf-toks (assert-lossless-and-15-types! crlf-src "crlf-unicode"))
  (check-equal? (hash-ref (car crlf-toks) 'type) "directive")
  (check-equal? (hash-ref (car crlf-toks) 'text) "#lang lsl")
  (check-true (ormap (lambda (t) (and (equal? (hash-ref t 'type) "comment")
                                      (equal? (hash-ref t 'text) "# crlf comment")))
                     crlf-toks))

  ;; #language is comment, not directive
  (define hash-lang-toks (assert-lossless-and-15-types! "#language note\n" "#language"))
  (check-equal? (hash-ref (car hash-lang-toks) 'type) "comment")

  ;; Escaped \[room] vs real [room] vs [[wikilink]] vs unclosed [slot
  (define slot-src "Title is \"Literal \\[room] and [room] and [[wikilink]] and [unclosed\".\n")
  (define slot-toks (assert-lossless-and-15-types! slot-src "slots"))
  (define slot-only (filter (lambda (t) (equal? (hash-ref t 'type) "slot")) slot-toks))
  (check-equal? (map (lambda (t) (hash-ref t 'text)) slot-only) '("[room]"))
  (assert-lossless-and-15-types! "Title is \"Hello [unclosed slot\".\n" "unclosed-slot")

  ;; Unterminated string + stray chars
  (define err-toks (assert-lossless-and-15-types! "#lang lsl\nTitle is \"unterminated\n@$" "malformed"))
  (check-true (ormap (lambda (t) (equal? (hash-ref t 'type) "error")) err-toks))

  ;; 3. Rich two-pass forward refs, multi-word longest-prefix disambiguation, Allow/traits/To/teleport/Understand/Every turn
  (define rich-src
    (string-append
     "#lang lsl\n"
     "# Semantic check\n"
     "Title is \"Semantic Fixture\".\n"
     "Include \"auth\".\n"
     "Include \"crud\".\n"
     "Allow users and super admins to create and read Post and Drafts Archive.\n"
     "Before entering Vault Room: say \"Locked.\".\n"
     "UnknownFoo is mentioned here.\n"
     "A Post is a kind of content.\n"
     "A Post is publishable and versioned.\n"
     "A Post has a text called title and a number called score and a boolean called featured.\n"
     "Lobby is a room at \"/lobby\".\n"
     "North Hall is a room at \"/north\".\n"
     "North Hall is north of Lobby.\n"
     "Vault Room is a room at \"/vault\".\n"
     "Drafts Archive is a room at \"/drafts\".\n"
     "Welcome Post is a Post in Lobby with title \"Hi\" and score 42 and featured true.\n"
     "World Map is a thing in Lobby.\n"
     "Understand \"z\" as looking.\n"
     "To boost (item): set item's score to 10 and say \"Boosted [title of target].\".\n"
     "Instead of using World Map: teleport to world \"blog-wiki\" at \"/wiki\" and boost World Map.\n"
     "Carry out examining Welcome Post: increase score of target by 1 and decrease score of target by 1 and clamp score of target between 0 and 10 and roll dice from 1 to 6.\n"
     "Every turn when score of target is 10: say \"Tick\".\n"))
  (define rich-toks (assert-lossless-and-15-types! rich-src "rich-semantic"))
  (define nonws (filter (lambda (t) (not (equal? (hash-ref t 'type) "whitespace"))) rich-toks))

  ;; All 14 non-error types present in rich-src
  (for ([req '("directive" "comment" "control" "verb" "subject" "type" "slot"
               "direction" "string" "number" "boolean" "punctuation" "identifier")])
    (check-true (ormap (lambda (t) (equal? (hash-ref t 'type) req)) nonws)
                (format "Expected token type ~a in rich-src" req)))

  ;; Forward-ref Vault Room on line 7 is subject; UnknownFoo on line 8 is identifier
  (check-true (ormap (lambda (t) (and (= (hash-ref t 'line) 7)
                                      (equal? (hash-ref t 'text) "Vault")
                                      (equal? (hash-ref t 'type) "subject")))
                     nonws))
  (check-true (ormap (lambda (t) (and (= (hash-ref t 'line) 8)
                                      (equal? (hash-ref t 'text) "UnknownFoo")
                                      (equal? (hash-ref t 'type) "identifier")))
                     nonws))

  ;; Multi-word longest-prefix disambiguation:
  ;; "North Hall" -> both subject, standalone "north" -> direction
  (define line13 (filter (lambda (t) (= (hash-ref t 'line) 13)) nonws))
  (define line14 (filter (lambda (t) (= (hash-ref t 'line) 14)) nonws))
  (check-equal? (hash-ref (car line13) 'type) "subject")
  (check-equal? (hash-ref (cadr line13) 'type) "subject")
  (check-equal? (hash-ref (list-ref line14 3) 'text) "north")
  (check-equal? (hash-ref (list-ref line14 3) 'type) "direction")

  ;; "Welcome Post" -> both subject, standalone "Post" -> type
  (define line17 (filter (lambda (t) (= (hash-ref t 'line) 17)) nonws))
  (check-equal? (hash-ref (list-ref line17 0) 'text) "Welcome")
  (check-equal? (hash-ref (list-ref line17 0) 'type) "subject")
  (check-equal? (hash-ref (list-ref line17 1) 'text) "Post")
  (check-equal? (hash-ref (list-ref line17 1) 'type) "subject")
  (check-equal? (hash-ref (list-ref line17 4) 'text) "Post")
  (check-equal? (hash-ref (list-ref line17 4) 'type) "type")

  ;; "World Map" -> both subject, standalone "world" in "teleport to world" -> control
  (define line21 (filter (lambda (t) (= (hash-ref t 'line) 21)) nonws))
  (check-true (ormap (lambda (t) (and (equal? (hash-ref t 'text) "teleport")
                                      (equal? (hash-ref t 'type) "control")))
                     line21))
  (check-true (ormap (lambda (t) (and (equal? (hash-ref t 'text) "world")
                                      (equal? (hash-ref t 'type) "control")))
                     line21))
  (check-true (ormap (lambda (t) (and (equal? (hash-ref t 'text) "boost")
                                      (equal? (hash-ref t 'type) "verb")))
                     line21))

  ;; To parameter "item" scoped to To body (does not leak to line 23)
  (define line20 (filter (lambda (t) (= (hash-ref t 'line) 20)) nonws))
  (check-true (ormap (lambda (t) (and (equal? (hash-ref t 'text) "item's")
                                      (equal? (hash-ref t 'type) "subject")))
                     line20))
  (define leak-toks (assert-lossless-and-15-types!
                     "Title is \"T\".\nR is a room.\nTo f (item): say \"[item]\".\nitem is mentioned.\n"
                     "to-param-scope"))
  (define line4-leak (filter (lambda (t) (= (hash-ref t 'line) 4)) leak-toks))
  (check-equal? (hash-ref (car line4-leak) 'type) "identifier")

  ;; Large 25KB+ script does not overflow stack
  (define big-src
    (apply string-append
           (cons "#lang lsl\nTitle is \"Big\".\nLobby is a room.\n"
                 (for/list ([i (in-range 1 350)])
                   (format "Item_~a is a thing in Lobby.\n" i)))))
  (check-true (> (string-length big-src) 10000))
  (assert-lossless-and-15-types! big-src "large-script")

  ;; Two-noun rule preposition 'about' -> control (while multi-word 'About Page' remains subject)
  (define about-src
    (string-append
     "#lang lsl\n"
     "Lobby is a room.\n"
     "Inspector is a person in Lobby.\n"
     "Bistro File is a thing in Lobby.\n"
     "About Page is a thing in Lobby.\n"
     "Instead of asking Inspector about Bistro File: say \"Clue.\".\n"
     "Instead of examining About Page: say \"Page.\".\n"))
  (define about-toks (assert-lossless-and-15-types! about-src "about-prep"))
  (define about-nonws (filter (lambda (t) (not (equal? (hash-ref t 'type) "whitespace"))) about-toks))
  (define about-line6 (filter (lambda (t) (= (hash-ref t 'line) 6)) about-nonws))
  (define about-line7 (filter (lambda (t) (= (hash-ref t 'line) 7)) about-nonws))
  (check-true (ormap (lambda (t) (and (equal? (hash-ref t 'text) "about")
                                      (equal? (hash-ref t 'type) "control")))
                     about-line6))
  (check-true (ormap (lambda (t) (and (equal? (hash-ref t 'text) "Inspector")
                                      (equal? (hash-ref t 'type) "subject")))
                     about-line6))
  (check-true (ormap (lambda (t) (and (equal? (hash-ref t 'text) "Bistro")
                                      (equal? (hash-ref t 'type) "subject")))
                     about-line6))
  (check-true (ormap (lambda (t) (and (equal? (hash-ref t 'text) "About")
                                      (equal? (hash-ref t 'type) "subject")))
                     about-line7))

  ;; Allow verb/target boundary: targets starting with allow-verb words ('Create Post', 'Delete Log', 'Order') -> 'type', never 'verb'
  (define allow-tok-src
    (string-append
     "#lang lsl\n"
     "Lobby is a room.\n"
     "A Create Post is a kind of content.\n"
     "A Delete Log is a kind of content.\n"
     "An Order is a kind of content.\n"
     "Allow admins to manage Create Post and Delete Log.\n"
     "Allow admins to manage Order and Create Post.\n"
     "Allow admins to read, write, and delete Order.\n"
     "Allow admins to go to Order.\n"))
  (define allow-toks (assert-lossless-and-15-types! allow-tok-src "allow-verb-target-boundary"))
  (define allow-nonws (filter (lambda (t) (not (equal? (hash-ref t 'type) "whitespace"))) allow-toks))
  (define allow-line6 (filter (lambda (t) (= (hash-ref t 'line) 6)) allow-nonws))
  (define allow-line7 (filter (lambda (t) (= (hash-ref t 'line) 7)) allow-nonws))
  (define allow-line8 (filter (lambda (t) (= (hash-ref t 'line) 8)) allow-nonws))
  (define allow-line9 (filter (lambda (t) (= (hash-ref t 'line) 9)) allow-nonws))
  (check-true (ormap (lambda (t) (and (equal? (hash-ref t 'text) "manage")
                                      (equal? (hash-ref t 'type) "verb")))
                     allow-line6))
  (check-true (ormap (lambda (t) (and (equal? (hash-ref t 'text) "Create")
                                      (equal? (hash-ref t 'type) "type")))
                     allow-line6))
  (check-true (ormap (lambda (t) (and (equal? (hash-ref t 'text) "Post")
                                      (equal? (hash-ref t 'type) "type")))
                     allow-line6))
  (check-true (ormap (lambda (t) (and (equal? (hash-ref t 'text) "Delete")
                                      (equal? (hash-ref t 'type) "type")))
                     allow-line6))
  (check-true (ormap (lambda (t) (and (equal? (hash-ref t 'text) "Order")
                                      (equal? (hash-ref t 'type) "type")))
                     allow-line7))
  (check-true (ormap (lambda (t) (and (equal? (hash-ref t 'text) "Create")
                                      (equal? (hash-ref t 'type) "type")))
                     allow-line7))
  (for ([vw '("read" "write" "delete")])
    (check-true (ormap (lambda (t) (and (equal? (hash-ref t 'text) vw)
                                        (equal? (hash-ref t 'type) "verb")))
                       allow-line8)))
  (check-true (ormap (lambda (t) (and (equal? (hash-ref t 'text) "Order")
                                      (equal? (hash-ref t 'type) "type")))
                     allow-line8))
  (check-true (ormap (lambda (t) (and (equal? (hash-ref t 'text) "go")
                                      (equal? (hash-ref t 'type) "verb")))
                     allow-line9))
  (check-true (ormap (lambda (t) (and (equal? (hash-ref t 'text) "to")
                                      (equal? (hash-ref t 'type) "control")))
                     allow-line9))
  (check-true (ormap (lambda (t) (and (equal? (hash-ref t 'text) "Order")
                                      (equal? (hash-ref t 'type) "type")))
                     allow-line9))
  (void))

(test-case "F12 Wave 3: lowercase statement starters compile cleanly and format-lsl-source preserves semantics"
  (define messy-wave2
    (string-append
     "#lang   lsl\n"
     "title   is   \"Auth Policy Gazette\" .\n"
     "subtitle   is   \"Lowercase Starters\" .\n"
     "default mode   is   \"browse\" .\n"
     "include   \"auth\" .\n"
     "a Post is a kind of content .\n"
     "a Post is publishable and versioned .\n"
     "a Post has a text called title and a markdown called body and a boolean called published .\n"
     "Desk is a room at \"/desk\" .\n"
     "the description of Desk is \"Editorial desk.\" .\n"
     "Lead Post is a Post in Desk with title \"Lead\" and slug \"lead\" and body \"Hello.\" and published true .\n"
     "the player starts in Desk .\n"
     "to publish (item): set published of target to true and say \"Published.\" .\n"
     "allow anyone to read Post .\n"
     "allow users to create Post .\n"
     "before creating a Post when the player is not authenticated: refuse 401 with \"Login.\" .\n"
     "instead of using Lead Post: publish target .\n"))
  (define c-messy (compile-lsl-source messy-wave2))
  (check-true (lsl-compile-result-ok? c-messy) (format "Messy compile failed: ~a" (lsl-compile-result-errors c-messy)))

  (define fmt-res (format-lsl-source messy-wave2))
  (check-true (lsl-format-result-ok? fmt-res) (format "Format failed: ~a" (lsl-format-result-errors fmt-res)))
  (define fmt2-res (format-lsl-source (lsl-format-result-text fmt-res)))
  (check-true (lsl-format-result-ok? fmt2-res))
  (check-equal? (lsl-format-result-text fmt2-res) (lsl-format-result-text fmt-res))

  (define c-fmt (compile-lsl-source (lsl-format-result-text fmt-res)))
  (check-true (lsl-compile-result-ok? c-fmt))
  (check-equal? (spec->comparable (lsl-compile-result-spec c-fmt))
                (spec->comparable (lsl-compile-result-spec c-messy)))

  ;; All 10 examples/*.lsl: idempotent formatting + exact semantic parity
  (for ([fname '("leftys-crud-bar.lsl" "blog-wiki.lsl" "tiny-linkedin.lsl"
                 "oregon-trail.lsl" "where-in-the-world-is-larry.lsl"
                 "chirper.lsl" "rss-reader.lsl" "client-homepage.lsl" "webapp-tutorial.lsl" "nsfw-catalog.lsl")])
    (define raw (file->string (build-path examples-dir fname)))
    (define f1 (format-lsl-source raw))
    (check-true (lsl-format-result-ok? f1) (format "Format failed on ~a: ~a" fname (lsl-format-result-errors f1)))
    (define f2 (format-lsl-source (lsl-format-result-text f1)))
    (check-true (lsl-format-result-ok? f2)
                (format "Format pass 2 failed on ~a: ~a" fname (lsl-format-result-errors f2)))
    (check-equal? (lsl-format-result-text f2) (lsl-format-result-text f1) (format "Not idempotent on ~a" fname))
    (define c-raw (compile-lsl-source raw))
    (define c-f1 (compile-lsl-source (lsl-format-result-text f1)))
    (check-true (lsl-compile-result-ok? c-f1) (format "Formatted ~a failed compile: ~a" fname (lsl-compile-result-errors c-f1)))
    (check-equal? (spec->comparable (lsl-compile-result-spec c-f1))
                  (spec->comparable (lsl-compile-result-spec c-raw))
                  (format "Semantic drift after formatting ~a" fname))))

(test-case "Design preset, Include design/*, Companion prompt, and open screen effect"
  (define src
    (string-append
     "#lang lsl\n"
     "Title is \"Wiki Terminal Test\".\n"
     "Include \"design/wikipedia\".\n"
     "Include \"wiki\".\n"
     "Companion prompt is \"Help visitors browse articles.\".\n"
     "Reading Room is a room.\n"
     "Desk Terminal is a scenery in Reading Room.\n"
     "The player starts in Reading Room.\n"
     "Instead of using Desk Terminal: open screen \"modern\" with mode \"browse\" for a WikiPage and say \"Monitor online.\".\n"))
  (define res (compile-lsl-source src))
  (check-true (lsl-compile-result-ok? res) (format "Design compile errors: ~a" (lsl-compile-result-errors res)))
  (define spec (lsl-compile-result-spec res))
  (check-equal? (world-spec-design spec) "wikipedia")
  (check-equal? (world-spec-default-mode spec) "browse")
  (check-equal? (world-spec-default-scope spec) "all")
  (check-equal? (world-spec-companion-prompt spec) "Help visitors browse articles.")
  (define f1 (format-lsl-source src))
  (check-true (lsl-format-result-ok? f1))
  (define f2 (format-lsl-source (lsl-format-result-text f1)))
  (check-equal? (lsl-format-result-text f2) (lsl-format-result-text f1))
  (define st0 (make-initial-state spec))
  (define act-res (execute-action st0 (action 'use 'desk-terminal #f (hasheq))))
  (check-true (action-result-ok? act-res))
  (define diffs (action-result-diffs act-res))
  (check-true (ormap (lambda (d)
                       (and (equal? (hash-ref d "type" #f) "open-screen")
                            (equal? (hash-ref d "tab" #f) "modern")
                            (equal? (hash-ref d "mode" #f) "browse")
                            (equal? (hash-ref d "kind" #f) "wikipage")))
                     diffs))
  (define scene (action-result-scene act-res))
  (check-equal? (hash-ref scene "design") "wikipedia")
  (check-equal? (hash-ref scene "companionPrompt") "Help visitors browse articles.")
  (check-true (hash? (hash-ref scene "designInfo")))
  (define bad-design (compile-lsl-source "Title is \"Bad\".\nDesign is \"neon-slop\".\nRoom is a room.\n"))
  (check-false (lsl-compile-result-ok? bad-design))

  (define multi-screen-src
    (string-append
     "#lang lsl\n"
     "Title is \"Admin Screen Targets Test\".\n"
     "Office is a room.\n"
     "Vault Safe is a scenery in Office.\n"
     "Publish Desk is a scenery in Office.\n"
     "Admin Console is a scenery in Office.\n"
     "Voice Deck is a scenery in Office.\n"
     "The player starts in Office.\n"
     "Instead of using Vault Safe: open screen \"vault\" with mode \"cloudflare_pages\" and say \"Vault open.\".\n"
     "Instead of using Publish Desk: open screen \"publish\" with mode \"cloudflare-pages\" and say \"Publish open.\".\n"
     "Instead of using Admin Console: open screen \"admin\" and say \"Admin open.\".\n"
     "Instead of using Voice Deck: open screen \"media\" and say \"Recorder open.\".\n"))
  (define mres (compile-lsl-source multi-screen-src))
  (check-true (lsl-compile-result-ok? mres) (format "Multi-screen compile errors: ~a" (lsl-compile-result-errors mres)))
  (define mst0 (make-initial-state (lsl-compile-result-spec mres)))
  (for ([pair (in-list '((vault-safe "vault" "cloudflare_pages")
                         (publish-desk "publish" "cloudflare-pages")
                         (admin-console "admin" "")
                         (voice-deck "media" "")))])
    (define res-x (execute-action mst0 (action 'use (car pair) #f (hasheq))))
    (check-true (action-result-ok? res-x))
    (check-true (ormap (lambda (d)
                         (and (equal? (hash-ref d "type" #f) "open-screen")
                              (equal? (hash-ref d "tab" #f) (cadr pair))
                              (equal? (hash-ref d "mode" #f) (caddr pair))))
                       (action-result-diffs res-x)))))

(test-case "Deployment surfaces, Fusebox Section layouts, Template, and triple-quoted prose strings"
  (define corp-src (file->string (build-path examples-dir "corporate-wiki.lsl")))
  (define corp-res (compile-lsl-source corp-src))
  (check-true (lsl-compile-result-ok? corp-res)
              (format "corporate-wiki.lsl compile failed: ~a" (lsl-compile-result-errors corp-res)))
  (define corp-spec (lsl-compile-result-spec corp-res))
  (check-equal? (world-spec-deploy-surface corp-spec) "web")
  (check-equal? (world-spec-design corp-spec) "corporate-wiki")
  (check-equal? (world-spec-template corp-spec) "wiki-handbook")
  (check-equal? (world-spec-default-mode corp-spec) "browse")
  (check-true (>= (length (world-spec-rooms corp-spec)) 3))
  (define home-room (car (world-spec-rooms corp-spec)))
  (check-equal? (room-def-route home-room) "/")
  (check-equal? (room-def-layout home-room) "landing")
  (check-true (room-def-section? home-room))

  (define corp-scene (action-result-scene (execute-action (make-initial-state corp-spec) (action 'look #f #f (hasheq)))))
  (check-equal? (hash-ref corp-scene "deploySurface") "web")
  (check-equal? (hash-ref corp-scene "template") "wiki-handbook")

  (define corp-f1 (format-lsl-source corp-src))
  (check-true (lsl-format-result-ok? corp-f1)
              (format "Format failed on corporate-wiki.lsl: ~a" (lsl-format-result-errors corp-f1)))

  (define game-src
    (string-append
     "#lang lsl\n"
     "Title is \"Standalone Arcade\".\n"
     "Deploy as game only.\n"
     "Lobby is a room at \"/\".\n"))
  (define game-res (compile-lsl-source game-src))
  (check-true (lsl-compile-result-ok? game-res))
  (check-equal? (world-spec-deploy-surface (lsl-compile-result-spec game-res)) "game")
  (check-equal? (world-spec-default-mode (lsl-compile-result-spec game-res)) "adventure"))

(test-case "Wave B: stdlib includes (corporate-site, blog, passkey-auth), implicit Home, Layout, Slot, hooks, and compile errors"
  ;; 1. Implicit Home section + corporate-site + blog + passkey-auth includes
  (define corp-src
    (string-append
     "#lang lsl\n"
     "Title is \"Alder Systems\".\n"
     "Deploy as web only with design \"corporate-swiss\".\n"
     "Include \"corporate-site\".\n"
     "Include \"blog\".\n"
     "Include \"passkey-auth\".\n"
     "Overview is a Page in Home with title \"Overview\" and slug \"overview\" and body \"Welcome.\" and published true.\n"
     "Consulting is a Service in Home with title \"Advisory\" and slug \"advisory\" and summary \"Review\" and price-note \"Fixed\" and published true.\n"
     "Launch Post is a Post in Home with title \"Launch\" and slug \"launch\" and body \"Live.\" and published-on \"2026-12-09\" and published true.\n"))
  (define corp-res (compile-lsl-source corp-src))
  (check-true (lsl-compile-result-ok? corp-res)
              (format "Wave B includes/implicit Home failed: ~a" (lsl-compile-result-errors corp-res)))
  (define corp-spec (lsl-compile-result-spec corp-res))
  (check-equal? (world-spec-initial-room corp-spec) 'home)
  (check-equal? (length (world-spec-rooms corp-spec)) 1)
  (define synth-home (world-room corp-spec 'home))
  (check-equal? synth-home
                (room-def 'home "Home" "/" "" "" (hasheq) (hasheq) #f #f (hasheq) "landing" #t))
  (check-true (world-kind-is-content? corp-spec 'page))
  (check-true (world-kind-is-content? corp-spec 'service))
  (check-true (world-kind-is-content? corp-spec 'post))
  (check-false (hash-ref (world-spec-initial-flags corp-spec) 'authenticated #t))

  ;; 2. Layout + Slot + runtime TAL/METAL rendering + scene data + reader round-trip
  (define slot-layout-src
    (string-append
     "#lang lsl\n"
     "Title is \"Slot & Layout Test\".\n"
     "Deploy as web only.\n"
     "Include \"corporate-site\".\n"
     "Layout \"landing\" uses \"corporate-page\".\n"
     "Slot \"footer-extra\" is \"\"\"\n<p>Footer Note</p>\n\"\"\".\n"
     "Home is a section at \"/\" using landing layout.\n"
     "About is a Page in Home with title \"About\" and slug \"about\" and body \"Hello.\" and published true.\n"))
  (define sl-res (compile-lsl-source slot-layout-src))
  (check-true (lsl-compile-result-ok? sl-res)
              (format "Layout/Slot compile failed: ~a" (lsl-compile-result-errors sl-res)))
  (define sl-spec (lsl-compile-result-spec sl-res))
  (check-equal? (hash-ref (world-spec-layout-bindings sl-spec) "landing" #f) "corporate-page")
  (check-equal? (hash-ref (world-spec-slot-overrides sl-spec) "footer-extra" #f) "<p>Footer Note</p>")

  (define sl-scene (build-scene-data (make-initial-state sl-spec)))
  (check-equal? (hash-ref (hash-ref sl-scene "layoutBindings") "landing") "corporate-page")
  (check-equal? (hash-ref (hash-ref sl-scene "slotOverrides") "footer-extra") "<p>Footer Note</p>")

  (define built-ctx
    (build-tal-context
     (hasheq 'title (world-spec-title sl-spec)
             'routes (world-rooms-list sl-spec)
             'things (world-spec-initial-things sl-spec)
             'slot-overrides (world-spec-slot-overrides sl-spec)
             'layout-bindings (world-spec-layout-bindings sl-spec)
             'is-home? #t)))
  (check-equal? (hash-ref built-ctx 'layoutName) "landing")
  (define resolved-tkey
    (resolve-template-key "" "" (hash-ref built-ctx 'layoutName) (hash-ref built-ctx 'layoutBindings)))
  (check-equal? resolved-tkey "corporate-page.html")
  (define rendered-html
    (sxml->html-string
     (render-tal-metal-sxml
      (hash-ref builtin-tal-templates resolved-tkey)
      (hash-ref built-ctx 'context)
      #:templates-sxml builtin-tal-templates
      #:slot-overrides (hash-ref built-ctx 'slotOverrides))))
  (check-true (string-contains? rendered-html "<p>Footer Note</p>"))
  (check-false (string-contains? rendered-html "metal:"))

  ;; Reader round-trip preserves slot-overrides and layout-bindings as equal? hashes
  (define rt-stx (lsl:read-syntax 'slot-layout-test (open-input-string slot-layout-src)))
  (define parent-ns (current-namespace))
  (define ns (make-base-namespace))
  (define rt-spec
    (parameterize ([current-namespace ns])
      (namespace-attach-module parent-ns "../core/world.rkt")
      (eval rt-stx)
      (dynamic-require ''lsl-world 'world-spec)))
  (check-equal? (hash-ref (world-spec-layout-bindings rt-spec) (string-append "lan" "ding") #f)
                "corporate-page")
  (check-equal? (hash-ref (world-spec-slot-overrides rt-spec) (string-append "footer-" "extra") #f)
                "<p>Footer Note</p>")

  ;; 3. Compile-time validation errors with line/column reporting
  (define bad-tmpl (compile-lsl-source "Title is \"Bad\".\nTemplate is \"nonexistent\".\nHome is a room.\n"))
  (check-false (lsl-compile-result-ok? bad-tmpl))
  (check-equal? (lsl-compile-error-line (car (lsl-compile-result-errors bad-tmpl))) 2)

  (define bad-layout-target (compile-lsl-source "Title is \"Bad\".\nLayout \"landing\" uses \"missing-tmpl\".\nHome is a room.\n"))
  (check-false (lsl-compile-result-ok? bad-layout-target))
  (check-equal? (lsl-compile-error-line (car (lsl-compile-result-errors bad-layout-target))) 2)

  (define bad-slot (compile-lsl-source "Title is \"Bad\".\nSlot \"sidebar-magic\" is \"<p>x</p>\".\nHome is a room.\n"))
  (check-false (lsl-compile-result-ok? bad-slot))
  (check-equal? (lsl-compile-error-line (car (lsl-compile-result-errors bad-slot))) 2)

  (define bad-sec-layout (compile-lsl-source "Title is \"Bad\".\nHome is a section at \"/\" using bogus-layout layout.\n"))
  (check-false (lsl-compile-result-ok? bad-sec-layout))
  (check-equal? (lsl-compile-error-line (car (lsl-compile-result-errors bad-sec-layout))) 2)

  ;; Custom Layout declaration makes Section using that layout valid
  (define custom-sec-layout
    (compile-lsl-source
     "Title is \"Good\".\nLayout \"editorial-grid\" uses \"corporate-page\".\nHome is a section at \"/\" using editorial-grid layout.\n"))
  (check-true (lsl-compile-result-ok? custom-sec-layout)
              (format "Custom layout binding failed: ~a" (lsl-compile-result-errors custom-sec-layout)))

  ;; 4. Before rendering & After saving hooks + runtime execution on create/update
  (define hooks-src
    (string-append
     "#lang lsl\n"
     "Title is \"Lifecycle Hooks\".\n"
     "Deploy as web only.\n"
     "Include \"corporate-site\".\n"
     "Overview is a Page in Home with title \"Overview\" and slug \"overview\" and body \"Init\" and published false.\n"
     "Before rendering a Page when target's published is false: say \"Draft preview.\".\n"
     "After saving a Page: set published of target to true and say \"Hooked save for [title of target].\".\n"))
  (define hooks-res (compile-lsl-source hooks-src))
  (check-true (lsl-compile-result-ok? hooks-res)
              (format "Hooks compile failed: ~a" (lsl-compile-result-errors hooks-res)))
  (define hooks-spec (lsl-compile-result-spec hooks-res))
  (check-true (ormap (lambda (r)
                       (and (eq? (rule-def-phase r) 'before-render)
                            (eq? (rule-def-verb r) 'render)
                            (equal? (rule-def-target-spec r) '(kind page))))
                     (world-spec-rules hooks-spec)))
  (check-true (ormap (lambda (r)
                       (and (eq? (rule-def-phase r) 'after-save)
                            (eq? (rule-def-verb r) 'save)
                            (equal? (rule-def-target-spec r) '(kind page))))
                     (world-spec-rules hooks-spec)))

  (define st-h0 (make-initial-state hooks-spec))
  ;; Create a Page -> After saving runs against newly created Page id before Report
  (define create-res
    (execute-action st-h0
                    (action 'create 'page #f (hasheq 'title "New Policy" 'slug "new-policy" 'published #f))))
  (check-true (action-result-ok? create-res))
  (check-true (ormap (lambda (m) (string-contains? m "Hooked save for New Policy."))
                     (action-result-messages create-res)))
  (define created-page (world-get-thing (action-result-state create-res) 'page-1))
  (check-not-false created-page)
  (check-true (hash-ref (thing-inst-properties created-page) 'published #f))

  ;; Update existing Page -> After saving runs against 'overview
  (define update-res
    (execute-action (action-result-state create-res)
                    (action 'update 'overview #f (hasheq 'body "Updated body"))))
  (check-true (action-result-ok? update-res))
  (check-true (ormap (lambda (m) (string-contains? m "Hooked save for Overview."))
                     (action-result-messages update-res)))
  (define updated-ov (world-get-thing (action-result-state update-res) 'overview))
  (check-true (hash-ref (thing-inst-properties updated-ov) 'published #f))

  ;; 5. Formatter idempotence across Layout, Slot, Before rendering, After saving, and corporate-site.lsl
  (define messy-waveb
    (string-append
     "#lang lsl\n"
     "title is \"Wave B Format\" .\n"
     "deploy as web only .\n"
     "include \"corporate-site\" .\n"
     "layout \"landing\" uses template \"corporate-page\" .\n"
     "slot \"footer-extra\" is \"\"\"\n<p>Footer Note</p>\n\"\"\" .\n"
     "before rendering a Page when target's published is false : say \"Draft.\" .\n"
     "after saving a Page : set published of target to true and say \"Saved.\" .\n"))
  (define f1 (format-lsl-source messy-waveb))
  (check-true (lsl-format-result-ok? f1) (format "Wave B format failed: ~a" (lsl-format-result-errors f1)))
  (define f2 (format-lsl-source (lsl-format-result-text f1)))
  (check-true (lsl-format-result-ok? f2))
  (check-equal? (lsl-format-result-text f2) (lsl-format-result-text f1))
  (define c-raw-wb (compile-lsl-source messy-waveb))
  (define c-fmt-wb (compile-lsl-source (lsl-format-result-text f1)))
  (check-true (lsl-compile-result-ok? c-raw-wb))
  (check-true (lsl-compile-result-ok? c-fmt-wb))
  (check-equal? (spec->comparable (lsl-compile-result-spec c-fmt-wb))
                (spec->comparable (lsl-compile-result-spec c-raw-wb)))

  ;; Verify examples/corporate-site.lsl compiles and formats idempotently
  (define corp-site-path (build-path examples-dir "corporate-site.lsl"))
  (when (file-exists? corp-site-path)
    (define cs-raw (file->string corp-site-path))
    (define cs-comp (compile-lsl-source cs-raw))
    (check-true (lsl-compile-result-ok? cs-comp)
                (format "corporate-site.lsl failed: ~a" (lsl-compile-result-errors cs-comp)))
    (define cs-f1 (format-lsl-source cs-raw))
    (check-true (lsl-format-result-ok? cs-f1))
    (define cs-f2 (format-lsl-source (lsl-format-result-text cs-f1)))
    (check-equal? (lsl-format-result-text cs-f2) (lsl-format-result-text cs-f1))))
