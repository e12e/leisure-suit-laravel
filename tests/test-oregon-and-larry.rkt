#lang racket/base

(require rackunit
         racket/file
         racket/runtime-path
         racket/string
         "../core/world.rkt"
         "../core/actions.rkt"
         "../core/rulebooks.rkt"
         "../core/parser.rkt"
         "../core/search.rkt"
         "../core/tracker.rkt"
         "../core/lsl-compiler.rkt"
         (prefix-in oregon: "../examples/oregon-trail.lsl")
         (prefix-in larryhunt: "../examples/where-in-the-world-is-larry.lsl"))

(define-runtime-path oregon-lsl-path "../examples/oregon-trail.lsl")
(define-runtime-path larryhunt-lsl-path "../examples/where-in-the-world-is-larry.lsl")

(define (run-cmd state text)
  (define parsed (parse-command state text))
  (check-pred parse-ok? parsed (format "Expected parse-ok for ~s, got ~s" text parsed))
  (execute-action state (parse-ok-action parsed)))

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
        (length (world-spec-rules s))
        (world-spec-initial-room s)
        (world-spec-initial-flags s)))

(test-case "Runtime compiler parity on Oregon Trail and Where in the World Is Larry"
  (for ([pair (list (cons oregon-lsl-path oregon:world-spec)
                    (cons larryhunt-lsl-path larryhunt:world-spec))])
    (define src (file->string (car pair)))
    (define res (compile-lsl-source src))
    (check-true (lsl-compile-result-ok? res)
                (format "Compile errors: ~a" (lsl-compile-result-errors res)))
    (check-equal? (spec->comparable (lsl-compile-result-spec res))
                  (spec->comparable (cdr pair)))))

(test-case "Oregon Trail (1848): checkpoints, WagonCargo relation, and Willamette Valley arrival"
  (define s0 (oregon:make-world-state))
  (check-equal? (world-state-current-room s0) 'independence-outpost)
  (check-equal? (soundtrack-for-room oregon:world-spec 'independence-outpost) "space-editorial")
  (check-equal? (world-spec-theme oregon:world-spec) "parchment")
  (check-equal? (world-spec-map-title oregon:world-spec) "Trail Map")
  (check-equal? (thing-inst-kind (world-get-thing s0 'trail-map)) 'map)

  ;; Blocked west exit & supply creation before outfitting wagon
  (define block-kansas (run-cmd s0 "west"))
  (check-false (action-result-ok? block-kansas))
  (check-equal? (action-result-status block-kansas) 401)
  (check-equal? (action-result-unlock-hint block-kansas)
                (hash "thingId" "oxen-yoke" "name" "Oxen Yoke" "verb" "use"))

  (define block-supply
    (execute-action s0 (action 'create 'supply #f
                               (hasheq 'item "Bacon" 'category "Food" 'quantity 50 'cost 12))))
  (check-false (action-result-ok? block-supply))
  (check-equal? (action-result-status block-supply) 401)

  ;; 1. Use Oxen Yoke -> Kansas River Crossing
  (define use-yoke (run-cmd s0 "use Oxen Yoke"))
  (check-true (action-result-ok? use-yoke))
  (define s1 (action-result-state use-yoke))

  ;; Create a Supply related to Traveler via generalized WagonCargo lookup
  (define add-supply
    (execute-action s1 (action 'create 'supply #f
                               (hasheq 'item "Dried Apples" 'category "Food" 'quantity 40 'cost 10))))
  (check-true (action-result-ok? add-supply))
  (check-equal? (action-result-status add-supply) 201)
  (define s1b (action-result-state add-supply))
  (check-true (pair? (world-related-to s1b 'wagoncargo 'pioneer-party)))

  (define go-river (run-cmd s1b "west"))
  (check-true (action-result-ok? go-river))
  (define s2 (action-result-state go-river))
  (check-equal? (world-state-current-room s2) 'kansas-river-crossing)

  ;; 2. Ferry guard -> Chimney Rock
  (check-equal? (action-result-status (run-cmd s2 "west")) 401)
  (define s3 (action-result-state (run-cmd (action-result-state (run-cmd s2 "use Ferry Ticket")) "west")))
  (check-equal? (world-state-current-room s3) 'chimney-rock)

  ;; 3. Dysentery guard -> Fort Laramie
  (check-equal? (action-result-status (run-cmd s3 "west")) 401)
  (define s4 (action-result-state (run-cmd (action-result-state (run-cmd s3 "use Medicine Kit")) "west")))
  (check-equal? (world-state-current-room s4) 'fort-laramie)

  ;; 4. Rockies winter coats guard -> South Pass -> Willamette Valley
  (check-equal? (action-result-status (run-cmd s4 "west")) 401)
  (define s5 (action-result-state (run-cmd (action-result-state (run-cmd s4 "use Winter Coats")) "west")))
  (check-equal? (world-state-current-room s5) 'south-pass)

  (define s6 (action-result-state (run-cmd s5 "west")))
  (check-equal? (world-state-current-room s6) 'willamette-valley)
  (define clerk (run-cmd s6 "talk Homestead Clerk"))
  (check-true (action-result-ok? clerk))
  (check-true (string-contains? (car (action-result-messages clerk)) "2,040 miles"))

  (define hits (search-world s6 "Continental Divide"))
  (check-true (pair? hits)))

(test-case "Where in the World Is Larry?: geography chain, CaseDossier relation, and Oslo capture"
  (define s0 (larryhunt:make-world-state))
  (check-equal? (world-state-current-room s0) 'detective-hq)
  (check-equal? (soundtrack-for-room larryhunt:world-spec 'paris-cafe) "la-midnight-rain")
  (check-equal? (world-spec-theme larryhunt:world-spec) "noir")
  (check-equal? (world-spec-map-title larryhunt:world-spec) "World Atlas")
  (check-equal? (thing-inst-kind (world-get-thing s0 'world-atlas)) 'map)

  (define block-clue
    (execute-action s0 (action 'create 'clue #f
                               (hasheq 'city "Oslo" 'hint "Operahuset" 'artifact "Ticket" 'verified #t))))
  (check-false (action-result-ok? block-clue))
  (check-equal? (action-result-status block-clue) 401)

  (define chief (run-cmd s0 "talk Chief Gumshoe"))
  (check-true (action-result-ok? chief))
  (check-true (string-contains? (car (action-result-messages chief)) "Seine River"))

  ;; Detective HQ -> Paris Cafe
  (define s1 (action-result-state (run-cmd s0 "east")))
  (check-equal? (world-state-current-room s1) 'paris-cafe)
  (check-equal? (action-result-status (run-cmd s1 "east")) 401)
  (define s2 (action-result-state (run-cmd (action-result-state (run-cmd s1 "use Bistro Receipt")) "east")))
  (check-equal? (world-state-current-room s2) 'tokyo-neon-alley)

  ;; Tokyo Neon Alley -> Cairo Bazaar
  (check-equal? (action-result-status (run-cmd s2 "south")) 401)
  (define s3 (action-result-state (run-cmd (action-result-state (run-cmd s2 "use Shinkansen Stub")) "south")))
  (check-equal? (world-state-current-room s3) 'cairo-bazaar)

  ;; Cairo Bazaar -> Interpol Warrant -> Oslo Fjord Lounge
  (check-equal? (action-result-status (run-cmd s3 "west")) 401)
  (define s3w (action-result-state (run-cmd s3 "use Interpol Warrant")))
  (define add-clue
    (execute-action s3w (action 'create 'clue #f
                                (hasheq 'city "Cairo" 'hint "Kroner" 'artifact "Telex" 'verified #t))))
  (check-true (action-result-ok? add-clue))
  (check-equal? (action-result-status add-clue) 201)
  (define s3c (action-result-state add-clue))
  (check-true (or (pair? (world-related-to s3c 'casedossier 'arrest-memo))
                  (pair? (world-related-to s3c 'casedossier 'larry-dossier))))

  (define s4 (action-result-state (run-cmd s3c "west")))
  (check-equal? (world-state-current-room s4) 'oslo-fjord-lounge)
  (define bust (run-cmd s4 "talk Leisure Suit Larry"))
  (check-true (action-result-ok? bust))
  (check-true (string-contains? (car (action-result-messages bust)) "found me in Oslo")))
