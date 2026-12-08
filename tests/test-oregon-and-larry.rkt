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
  (check-equal? (soundtrack-for-room oregon:world-spec 'independence-outpost) "la-midnight-rain")
  (check-equal? (world-spec-theme oregon:world-spec) "parchment")
  (check-equal? (world-spec-map-title oregon:world-spec) "Trail Map")
  (check-equal? (thing-inst-kind (world-get-thing s0 'trail-map)) 'map)
  (check-equal? (world-flag s0 'cash #f) 120)
  (check-equal? (world-flag s0 'food #f) 80)
  (check-equal? (world-flag s0 'health #f) 100)
  (check-equal? (world-flag s0 'days #f) 0)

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

(define mobile-min-w (/ (* 44.0 100.0) 360.0))
(define mobile-min-h (/ (* 44.0 100.0) 202.5))

(define (effective-mobile-box r)
  (define x (exact->inexact (car r)))
  (define y (exact->inexact (cadr r)))
  (define w (exact->inexact (caddr r)))
  (define h (exact->inexact (cadddr r)))
  (define ew (min 100.0 (max w mobile-min-w)))
  (define eh (min 100.0 (max h mobile-min-h)))
  (define ex (min (max 0.0 x) (- 100.0 ew)))
  (define ey (min (max 0.0 y) (- 100.0 eh)))
  (list ex ey ew eh))

(define (box-center r)
  (cons (+ (car r) (/ (caddr r) 2.0))
        (+ (cadr r) (/ (cadddr r) 2.0))))

(define (boxes-overlap? a b)
  (define ax1 (car a))
  (define ay1 (cadr a))
  (define ax2 (+ ax1 (caddr a)))
  (define ay2 (+ ay1 (cadddr a)))
  (define bx1 (car b))
  (define by1 (cadr b))
  (define bx2 (+ bx1 (caddr b)))
  (define by2 (+ by1 (cadddr b)))
  (and (< ax1 bx2) (< bx1 ax2) (< ay1 by2) (< by1 ay2)))

(define (check-box-pairs room-id boxes)
  (for ([i (in-range (length boxes))])
    (for ([j (in-range (+ i 1) (length boxes))])
      (define a (list-ref boxes i))
      (define b (list-ref boxes j))
      (define ra (cdr a))
      (define rb (cdr b))
      (define ma (effective-mobile-box ra))
      (define mb (effective-mobile-box rb))
      (define ca (box-center ra))
      (define cb (box-center rb))
      (define mca (box-center ma))
      (define mcb (box-center mb))
      (define dx (abs (- (car ca) (car cb))))
      (define dy (abs (- (cdr ca) (cdr cb))))
      (define mdx (abs (- (car mca) (car mcb))))
      (define mdy (abs (- (cdr mca) (cdr mcb))))
      (check-false (boxes-overlap? ra rb)
                   (format "Desktop hotspot overlap in ~a: ~a ~a vs ~a ~a"
                           room-id (car a) ra (car b) rb))
      (check-false (boxes-overlap? ma mb)
                   (format "390x844 mobile min-44px hotspot overlap in ~a: ~a ~a vs ~a ~a"
                           room-id (car a) ma (car b) mb))
      (check-true (or (>= dx 14.0) (>= dy 24.0))
                  (format "Center separation < (14%, 24%) in ~a: ~a vs ~a (dx=~a dy=~a)"
                          room-id (car a) (car b) dx dy))
      (check-true (or (>= mdx 14.0) (>= mdy 24.0))
                  (format "390x844 mobile center separation < (14%, 24%) in ~a: ~a vs ~a (mdx=~a mdy=~a)"
                          room-id (car a) (car b) mdx mdy)))))

(define (check-no-room-hotspot-overlap spec)
  (for ([r (in-list (world-spec-rooms spec))])
    (define boxes
      (append
       (for/list ([(k hs) (in-hash (room-def-exit-hotspots r))])
         (cons (format "exit:~a" k)
               (list (hotspot-def-x hs) (hotspot-def-y hs) (hotspot-def-w hs) (hotspot-def-h hs))))
       (for/list ([(k hs) (in-hash (room-def-hotspots r))])
         (cons (format "thing:~a" k)
               (list (hotspot-def-x hs) (hotspot-def-y hs) (hotspot-def-w hs) (hotspot-def-h hs))))))
    (check-box-pairs (room-def-id r) boxes)))

(define (check-runtime-room-hotspot-overlap state)
  (define spec (world-state-spec state))
  (define rid (world-state-current-room state))
  (define r (world-room spec rid))
  (define room-hs (room-def-hotspots r))
  (define exit-boxes
    (for/list ([(k hs) (in-hash (room-def-exit-hotspots r))])
      (cons (format "exit:~a" k)
            (list (hotspot-def-x hs) (hotspot-def-y hs) (hotspot-def-w hs) (hotspot-def-h hs)))))
  (define fallback-idx 0)
  (define thing-boxes
    (for/list ([t (in-list (world-room-things state rid))])
      (define tid (thing-inst-id t))
      (define hs (hash-ref room-hs tid #f))
      (define rect
        (if hs
            (list (hotspot-def-x hs) (hotspot-def-y hs) (hotspot-def-w hs) (hotspot-def-h hs))
            (let ([col (modulo fallback-idx 4)]
                  [row (quotient fallback-idx 4)])
              (set! fallback-idx (+ fallback-idx 1))
              (list (+ 36 (* col 13))
                    (+ 56 (* (modulo row 2) 14))
                    11
                    12))))
      (cons (format "thing:~a" tid) rect)))
  (check-box-pairs rid (append exit-boxes thing-boxes)))

(test-case "Oregon Trail M4 expansion: Charter 403, hotspots, cash/food/health simulation, Lighter Fluid"
  (check-no-room-hotspot-overlap oregon:world-spec)
  (define s0 (oregon:make-world-state))

  ;; Lighter Fluid works in Independence Outpost
  (define r-fluid0 (run-cmd s0 "use Lighter Fluid"))
  (check-true (action-result-ok? r-fluid0))
  (check-true (for/or ([d (in-list (action-result-diffs r-fluid0))])
                (and (equal? (hash-ref d "type" #f) "teleport")
                     (equal? (hash-ref d "worldId" #f) "leftys-bar"))))

  ;; Outfit wagon and verify supply cash/food mechanics + 422 insufficient funds
  (define s1 (action-result-state (run-cmd s0 "use Oxen Yoke")))
  (define cash1 (world-flag s1 'cash 0))
  (define food1 (world-flag s1 'food 0))
  (define add1
    (execute-action s1 (action 'create 'supply #f
                               (hasheq 'item "Hardtack" 'category "Food" 'quantity 20 'cost 15))))
  (check-true (action-result-ok? add1))
  (define s1b (action-result-state add1))
  (check-equal? (world-flag s1b 'cash -1) (- cash1 15))
  (check-equal? (world-flag s1b 'food -1) (+ food1 20))

  ;; Exhaust cash to < 15 -> 422 refusal on Supply; < 10 -> 422 refusal on Ferry Ticket
  (define s-low (world-set-flag s1b 'cash 10))
  (define r-broke
    (execute-action s-low (action 'create 'supply #f
                                  (hasheq 'item "Salt" 'category "Food" 'quantity 5 'cost 15))))
  (check-false (action-result-ok? r-broke))
  (check-equal? (action-result-status r-broke) 422)

  (define s-river-broke (world-set-flag (action-result-state (run-cmd s1 "west")) 'cash 9))
  (define r-ferry-broke (run-cmd s-river-broke "use Ferry Ticket"))
  (check-false (action-result-ok? r-ferry-broke))
  (check-equal? (action-result-status r-ferry-broke) 422)
  (check-equal? (world-flag (action-result-state r-ferry-broke) 'cash -1) 9)
  (check-false (world-flag (action-result-state r-ferry-broke) 'ferry-paid #f))
  (check-equal? (action-result-status (run-cmd (action-result-state r-ferry-broke) "west")) 401)

  ;; Starvation drains health when food == 0
  (define s-starve (world-set-flag (world-set-flag s1 'food 0) 'health 100))
  (define r-starve (run-cmd s-starve "west"))
  (check-true (action-result-ok? r-starve))
  (define s-after-starve (action-result-state r-starve))
  (check-true (< (world-flag s-after-starve 'health 100) 100))
  (check-equal? (world-flag s-after-starve 'food -1) 0)

  ;; Walk to Willamette Valley -> Oregon Charter non-portable (403) + Lighter Fluid moves to finale
  (define s-kansas (action-result-state (run-cmd s1 "west")))
  (define r-ferry1 (run-cmd s-kansas "use Ferry Ticket"))
  (check-true (action-result-ok? r-ferry1))
  (define cash-after-ferry1 (world-flag (action-result-state r-ferry1) 'cash -1))
  (check-equal? cash-after-ferry1 (- (world-flag s-kansas 'cash -1) 10))
  ;; Repeated Ferry Ticket use when already ferry-paid must not deduct $10 a second time
  (define r-ferry2 (run-cmd (action-result-state r-ferry1) "use Ferry Ticket"))
  (check-true (action-result-ok? r-ferry2))
  (check-equal? (world-flag (action-result-state r-ferry2) 'cash -1) cash-after-ferry1)
  (define s-chimney (action-result-state (run-cmd (action-result-state r-ferry2) "west")))
  (define s-laramie (action-result-state (run-cmd (action-result-state (run-cmd s-chimney "use Medicine Kit")) "west")))
  (define s-south (action-result-state (run-cmd (action-result-state (run-cmd s-laramie "use Winter Coats")) "west")))
  (define s-valley (action-result-state (run-cmd s-south "west")))
  (check-equal? (world-state-current-room s-valley) 'willamette-valley)
  (check-false (thing-inst-portable? (world-get-thing s-valley 'oregon-charter)))
  (define r-charter (run-cmd s-valley "take Oregon Charter"))
  (check-false (action-result-ok? r-charter))
  (check-equal? (action-result-status r-charter) 403)

  (check-equal? (thing-inst-room-id (world-get-thing s-valley 'lighter-fluid)) 'willamette-valley)
  (check-runtime-room-hotspot-overlap s-valley)
  (define r-fluid-end (run-cmd s-valley "use Lighter Fluid"))
  (check-true (action-result-ok? r-fluid-end))
  (check-true (for/or ([d (in-list (action-result-diffs r-fluid-end))])
                (and (equal? (hash-ref d "type" #f) "teleport")
                     (equal? (hash-ref d "worldId" #f) "leftys-bar")))))

(test-case "Where in the World Is Larry M4 expansion: examine clues, Arrest Memo, Euro fix, Prague/Albuquerque/Redmond, Lighter Fluid"
  (check-no-room-hotspot-overlap larryhunt:world-spec)
  (define cairo-room (world-room larryhunt:world-spec 'cairo-bazaar))
  (check-equal? (hash-ref (room-def-exit-hotspots cairo-room) 'north)
                (hotspot-def 42 2 14 10))
  (check-true (>= (length (world-spec-rooms larryhunt:world-spec)) 8))

  (define s0 (larryhunt:make-world-state))
  ;; Arrest Memo starts open (closed #f) with distinct "memo" sprite vs "larry"
  (define memo0 (world-get-thing s0 'arrest-memo))
  (define larry0 (world-get-thing s0 'leisure-suit-larry))
  (check-false (hash-ref (thing-inst-properties memo0) 'closed #t))
  (check-equal? (hash-ref (thing-inst-properties memo0) 'sprite #f) "memo")
  (check-equal? (hash-ref (thing-inst-properties larry0) 'sprite #f) "larry")

  ;; Zero 1991 Euro anachronism
  (define full-corpus
    (string-join
     (for/list ([t (in-list (world-things-list s0))])
       (string-append (thing-inst-name t) " " (thing-inst-description t) " "
                      (string-join (for/list ([(_k v) (in-hash (thing-inst-properties t))])
                                     (format "~a" v))
                                   " ")))
     "\n"))
  (check-false (regexp-match? #rx"(?i:\\bEuros?\\b)" full-corpus))
  (check-true (string-contains? full-corpus "French Francs"))
  (check-true (string-contains? full-corpus "Saul Goodman"))
  (check-true (string-contains? full-corpus "Heisenberg"))
  (check-true (string-contains? full-corpus "OS/2"))
  (check-true (string-contains? full-corpus "Windows for Workgroups"))

  ;; Lighter Fluid works in Detective HQ
  (define r-fluid0 (run-cmd s0 "use Lighter Fluid"))
  (check-true (action-result-ok? r-fluid0))
  (check-true (for/or ([d (in-list (action-result-diffs r-fluid0))])
                (and (equal? (hash-ref d "type" #f) "teleport")
                     (equal? (hash-ref d "worldId" #f) "leftys-bar"))))

  ;; Paris: Seine Sighting does NOT unlock paris-clue; x Bistro Receipt DOES
  (define s-paris (action-result-state (run-cmd s0 "east")))
  (define s-sight (action-result-state (run-cmd s-paris "x Seine Sighting")))
  (check-false (world-flag s-sight 'paris-clue #t))
  (define s-paris-ok (action-result-state (run-cmd s-sight "x Bistro Receipt")))
  (check-true (world-flag s-paris-ok 'paris-clue #f))

  ;; Tokyo: Shinjuku Sighting does NOT unlock tokyo-clue; inspect Shinkansen Stub DOES
  (define s-tokyo (action-result-state (run-cmd s-paris-ok "east")))
  (define s-tsight (action-result-state (run-cmd s-tokyo "read Shinjuku Sighting")))
  (check-false (world-flag s-tsight 'tokyo-clue #t))
  (define s-tokyo-ok (action-result-state (run-cmd s-tsight "inspect Shinkansen Stub")))
  (check-true (world-flag s-tokyo-ok 'tokyo-clue #f))

  ;; Cairo -> Interpol Warrant -> Albuquerque -> Redmond -> Prague -> Oslo
  (define s-cairo (action-result-state (run-cmd s-tokyo-ok "south")))
  (check-equal? (action-result-status (run-cmd s-cairo "south")) 401)
  (define s-warrant (action-result-state (run-cmd s-cairo "use Interpol Warrant")))

  (define s-abq (action-result-state (run-cmd s-warrant "south")))
  (check-equal? (world-state-current-room s-abq) 'albuquerque-strip-mall)
  (check-equal? (action-result-status (run-cmd s-abq "east")) 401)
  (define r-saul (run-cmd s-abq "talk Saul Goodman"))
  (check-true (string-contains? (car (action-result-messages r-saul)) "Heisenberg"))
  (define s-abq-ok (action-result-state (run-cmd s-abq "x Burner Phone")))
  (check-true (world-flag s-abq-ok 'albuquerque-clue #f))

  (define s-redmond (action-result-state (run-cmd s-abq-ok "east")))
  (check-equal? (world-state-current-room s-redmond) 'redmond-workgroups-lab)
  (check-equal? (action-result-status (run-cmd s-redmond "north")) 401)
  (define s-redmond-ok (action-result-state (run-cmd s-redmond "x Workgroups Manual")))
  (check-true (world-flag s-redmond-ok 'redmond-clue #f))

  (define s-prague (action-result-state (run-cmd s-redmond-ok "north")))
  (check-equal? (world-state-current-room s-prague) 'prague-old-town)
  (define s-prague-ok (action-result-state (run-cmd s-prague "x Absinthe Tab")))
  (check-true (world-flag s-prague-ok 'prague-clue #f))

  (define s-oslo (action-result-state (run-cmd s-prague-ok "north")))
  (check-equal? (world-state-current-room s-oslo) 'oslo-fjord-lounge)
  (define r-bust (run-cmd s-oslo "talk Leisure Suit Larry"))
  (check-true (action-result-ok? r-bust))
  (define s-arrested (action-result-state r-bust))
  (check-true (hash-ref (thing-inst-properties (world-get-thing s-arrested 'arrest-memo)) 'closed #f))

  ;; Lighter Fluid moved to Oslo Fjord Lounge on arrival
  (check-equal? (thing-inst-room-id (world-get-thing s-arrested 'lighter-fluid)) 'oslo-fjord-lounge)
  (check-runtime-room-hotspot-overlap s-oslo)
  (check-runtime-room-hotspot-overlap s-arrested)
  (define r-fluid-end (run-cmd s-arrested "use Lighter Fluid"))
  (check-true (action-result-ok? r-fluid-end))
  (check-true (for/or ([d (in-list (action-result-diffs r-fluid-end))])
                (and (equal? (hash-ref d "type" #f) "teleport")
                     (equal? (hash-ref d "worldId" #f) "leftys-bar")))))
