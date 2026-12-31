#lang racket/base

(require rackunit
         (except-in "../core/world.rkt" world-spec)
         "../core/stdlib.rkt"
         "../core/lsl-compiler.rkt"
         "../core/actions.rkt"
         "../core/rulebooks.rkt"
         "../lang/reader.rkt"
         "../examples/leftys-crud-bar.lsl")

(define (find-rule rules phase verb target-spec [cond-check #f])
  (let loop ([rs rules])
    (cond
      [(null? rs) #f]
      [else
       (define r (car rs))
       (if (and (eq? (rule-def-phase r) phase)
                (eq? (rule-def-verb r) verb)
                (equal? (rule-def-target-spec r) target-spec)
                (or (not cond-check)
                    (equal? (rule-def-condition r) cond-check)))
           r
           (loop (cdr rs)))])))

(test-case "reader produces standalone racket/base module requiring lsl/core/world"
  (define src-text
    "#lang lsl\nTitle is \"Mini\".\nThe Hall is a room at \"/hall\".\n")
  (define stx (read-syntax 'mini (open-input-string src-text)))
  (define d (syntax->datum stx))
  (check-equal? (car d) 'module)
  (check-equal? (cadr d) 'lsl-world)
  (check-equal? (caddr d) 'racket/base)
  (check-equal? (cadddr d) '(require (rename-in lsl/core/world (world-spec make-world-spec))))

  (define d2 (read (open-input-string src-text)))
  (check-equal? (car d2) 'module)
  (check-equal? (caddr d2) 'racket/base))

(test-case "leftys-crud-bar world-spec metadata, kinds, and relations"
  (check-true (world-spec? world-spec))
  (check-equal? (world-spec-title world-spec) "Lefty's CRUD Bar")
  (check-true (> (string-length (world-spec-intro world-spec)) 0))

  ;; Built-in kinds + declared kinds
  (check-equal? (kind-def-parent (world-kind-def world-spec 'thing)) #f)
  (check-equal? (kind-def-parent (world-kind-def world-spec 'person)) 'thing)
  (check-equal? (kind-def-parent (world-kind-def world-spec 'scenery)) 'thing)
  (check-true (world-kind-is-a? world-spec 'drink 'thing))
  (check-true (world-kind-is-a? world-spec 'guest 'person))
  (check-true (world-kind-is-a? world-spec 'guest 'thing))

  (define drink-props (world-kind-properties world-spec 'drink))
  (check-equal? (map prop-def-name drink-props) '(name price))
  (check-equal? (map prop-def-type drink-props) '(text number))

  (define guest-props (world-kind-properties world-spec 'guest))
  (check-equal? (map prop-def-name guest-props) '(name vip))
  (check-equal? (map prop-def-type guest-props) '(text boolean))

  ;; Singularized relation kinds
  (define tab-rel (world-relation-def world-spec 'tab))
  (check-not-false tab-rel)
  (check-equal? (relation-def-from-kind tab-rel) 'guest)
  (check-equal? (relation-def-to-kind tab-rel) 'drink)
  (check-equal? (relation-def-cardinality tab-rel) 'one-to-many))

(test-case "leftys-crud-bar rooms, bidirectional exits, and hotspots"
  (define bar (world-room world-spec 'leftys-bar))
  (define alley (world-room world-spec 'back-alley))
  (define vip (world-room world-spec 'vip-lounge))
  (check-not-false bar)
  (check-not-false alley)
  (check-not-false vip)

  (check-equal? (room-def-route bar) "/bar")
  (check-equal? (room-def-backdrop bar) "bar.svg")
  (check-equal? (room-def-route alley) "/alley")
  (check-equal? (room-def-backdrop alley) "alley.svg")
  (check-equal? (room-def-route vip) "/vip")
  (check-equal? (room-def-backdrop vip) "vip.svg")

  (check-true (> (string-length (room-def-description bar)) 0))
  (check-true (> (string-length (room-def-description alley)) 0))
  (check-true (> (string-length (room-def-description vip)) 0))

  ;; Bidirectional exits
  (check-equal? (hash-ref (room-def-exits bar) 'east) 'back-alley)
  (check-equal? (hash-ref (room-def-exits alley) 'west) 'leftys-bar)
  (check-equal? (hash-ref (room-def-exits bar) 'north) 'vip-lounge)
  (check-equal? (hash-ref (room-def-exits vip) 'south) 'leftys-bar)

  ;; Hotspots attached to containing rooms
  (check-equal? (hash-ref (room-def-hotspots alley) 'id-card)
                (hotspot-def 72 78 14 12))
  (check-equal? (hash-ref (room-def-hotspots alley) 'dumpster)
                (hotspot-def 16 48 26 34))
  (check-equal? (hash-ref (room-def-hotspots bar) 'lefty)
                (hotspot-def 46 34 16 32))
  (check-equal? (hash-ref (room-def-hotspots bar) 'larry)
                (hotspot-def 20 44 12 30))
  (check-equal? (hash-ref (room-def-hotspots bar) 'house-ale)
                (hotspot-def 58 56 8 12))
  (check-equal? (hash-ref (room-def-hotspots bar) 'velvet-martini)
                (hotspot-def 68 55 8 12))
  (check-equal? (hash-ref (room-def-hotspots vip) 'velvet-ledger)
                (hotspot-def 52 54 18 16))
  (check-equal? (hash-ref (room-def-hotspots vip) 'reserve-bourbon)
                (hotspot-def 32 50 10 14)))

(test-case "leftys-crud-bar initial state, things, and flags"
  (define s0 (make-world-state))
  (check-true (world-state? s0))
  (check-equal? (world-state-current-room s0) 'back-alley)
  (check-false (world-flag s0 'authenticated #t))
  (check-equal? (world-flag s0 'cash #f) 25)

  (define id-card (world-get-thing s0 'id-card))
  (define dumpster (world-get-thing s0 'dumpster))
  (define lefty (world-get-thing s0 'lefty))
  (define larry (world-get-thing s0 'larry))
  (define ale (world-get-thing s0 'house-ale))
  (define martini (world-get-thing s0 'velvet-martini))
  (define ledger (world-get-thing s0 'velvet-ledger))
  (define bourbon (world-get-thing s0 'reserve-bourbon))

  (check-true (thing-inst-portable? id-card))
  (check-false (thing-inst-portable? dumpster))
  (check-false (thing-inst-portable? lefty))
  (check-false (thing-inst-portable? larry))
  (check-true (thing-inst-portable? ale))
  (check-true (thing-inst-portable? martini))
  (check-true (thing-inst-portable? ledger))
  (check-true (thing-inst-portable? bourbon))

  (check-equal? (hash-ref (thing-inst-properties larry) 'name) "Larry")
  (check-false (hash-ref (thing-inst-properties larry) 'vip))
  (check-equal? (hash-ref (thing-inst-properties ale) 'price) 6)
  (check-equal? (hash-ref (thing-inst-properties martini) 'price) 11)
  (check-equal? (hash-ref (thing-inst-properties bourbon) 'price) 18))

(test-case "leftys-crud-bar lowered 5-phase rules"
  (define rules (world-spec-rules world-spec))
  (check-equal? (length rules) 81)

  (define r-before-order
    (find-rule rules 'before 'order '(kind drink) '(flag-not authenticated)))
  (check-not-false r-before-order)
  (check-equal? (rule-def-effect r-before-order)
                '(refuse 401 "Show some ID."))

  (define r-before-del
    (find-rule rules 'before 'delete '(kind drink) '(flag-not authenticated)))
  (check-not-false r-before-del)
  (check-equal? (rule-def-effect r-before-del)
                '(refuse 401 "Show some ID before voiding a tab."))

  (define r-check-vip
    (find-rule rules 'check 'go '(id vip-lounge) '(flag-not authenticated)))
  (check-not-false r-check-vip)
  (check-equal? (rule-def-effect r-check-vip)
                '(refuse 401 "VIPs only. Flash your ID card first."))

  (define r-use-id
    (find-rule rules 'instead 'use '(id id-card) '(flag-not authenticated)))
  (check-not-false r-use-id)
  (check-equal? (rule-def-effect r-use-id)
                '(seq (set-flag authenticated #t)
                      (say "You flash your laminated ID card. Lefty nods from behind the bar and the VIP rope drops.")))

  (define r-use-id-auth
    (find-rule rules 'instead 'use '(id id-card) '(flag-is authenticated #t)))
  (check-not-false r-use-id-auth)
  (check-equal? (rule-def-effect r-use-id-auth)
                '(say "Your laminated ID card is already active. Lefty nods from behind the bar and the VIP rope stays open."))

  (define r-talk-noauth
    (find-rule rules 'instead 'talk '(id lefty) '(flag-not authenticated)))
  (check-not-false r-talk-noauth)
  (check-equal? (rule-def-effect r-talk-noauth)
                '(say "Lefty polishes a glass. No ID, no tab. Check The Back Alley east of here if you dropped yours — or climb the fire escape up across the alley to Larry's Office for creative authoring."))

  (define r-talk-auth
    (find-rule rules 'instead 'talk '(id lefty) '(flag-is authenticated #t)))
  (check-not-false r-talk-auth)
  (check-equal? (rule-def-effect r-talk-auth)
                '(say "Lefty grins. You are on the list. Order a Drink or void one off your tab. Ask about drinks or examine the Bar Menu for the three flights (Web & Editorial, Business & Enterprise, Adventure & Simulation) plus Guest Taps; Lighter Fluid brings you back from any world, and up across the alley opens Larry's Office."))

  (define r-carry-order
    (find-rule rules 'carry-out 'order '(kind drink) #t))
  (check-not-false r-carry-order)
  (check-equal? (rule-def-effect r-carry-order)
                '(seq (create-entity drink tab)
                      (say "Lefty slides a fresh pour across the bar and chalks it onto the Tab.")))

  (define r-report-exam
    (find-rule rules 'report 'examine '(kind drink) #t))
  (check-not-false r-report-exam)
  (check-equal? (rule-def-effect r-report-exam)
                '(say "The bar ledger confirms this drink belongs to the active schema.")))

(test-case "reader round-trips extended world-spec, room-def, and thing-inst fields"
  (define src-text
    (string-append
     "#lang lsl\n"
     "Title is \"Reader Ext\".\n"
     "Subtitle is \"Sub\".\n"
     "Default mode is \"browse\".\n"
     "Default scope is \"all\".\n"
     "Theme is \"parchment\".\n"
     "Map title is \"Atlas\".\n"
     "Soundtrack is \"pina-colada-cove\".\n"
     "Status shows Note.\n"
     "A Note is a kind of content.\n"
     "A Note has a text called title.\n"
     "Hall is a room at \"/hall\".\n"
     "Vault is a room at \"/vault\".\n"
     "Vault is north of Hall.\n"
     "The soundtrack of Hall is \"concorde-first-class\".\n"
     "The visual prompt of Hall is \"Candlelit hall\".\n"
     "The exit north of Hall is at 40, 10 size 20 by 15.\n"
     "The Atlas is a map in Hall with visual prompt \"Folded parchment map\".\n"))
  (define stx (read-syntax 'reader-ext (open-input-string src-text)))
  (define parent-ns (current-namespace))
  (define ns (make-base-namespace))
  (define spec
    (parameterize ([current-namespace ns])
      (namespace-attach-module parent-ns "../core/world.rkt")
      (eval stx)
      (dynamic-require ''lsl-world 'world-spec)))
  (check-equal? (world-spec-subtitle spec) "Sub")
  (check-equal? (world-spec-default-mode spec) "browse")
  (check-equal? (world-spec-default-scope spec) "all")
  (check-equal? (world-spec-theme spec) "parchment")
  (check-equal? (world-spec-map-title spec) "Atlas")
  (check-equal? (world-spec-soundtrack spec) "pina-colada-cove")
  (check-equal? (world-spec-status-kinds spec) '(note))
  (define hall (world-room spec 'hall))
  (check-equal? (room-def-soundtrack hall) "concorde-first-class")
  (check-equal? (room-def-visual-prompt hall) "Candlelit hall")
  (check-equal? (hash-ref (room-def-exit-hotspots hall) 'north) (hotspot-def 40 10 20 15))
  (define atlas (car (world-spec-initial-things spec)))
  (check-equal? (thing-inst-kind atlas) 'map)
  (check-equal? (thing-inst-visual-prompt atlas) "Folded parchment map"))

(test-case "reader round-trips understand-def rules on world-spec"
  (define src-text
    (string-append
     "#lang lsl\n"
     "Title is \"Understand Reader\".\n"
     "Hall is a room at \"/hall\".\n"
     "Brass Key is a thing in Hall.\n"
     "Understand \"key\" as Brass Key.\n"
     "Understand \"unlock [something] with [something]\" as unlocking.\n"))
  (define stx (read-syntax 'understand-reader (open-input-string src-text)))
  (define parent-ns (current-namespace))
  (define ns (make-base-namespace))
  (define spec
    (parameterize ([current-namespace ns])
      (namespace-attach-module parent-ns "../core/world.rkt")
      (eval stx)
      (dynamic-require ''lsl-world 'world-spec)))
  (check-equal? (world-spec-understand-rules spec)
                (list (understand-def "key" #f 'brass-key #f)
                      (understand-def "unlock [something] with [something]" 'use #f #f))))

(test-case "stdlib terminal include and open screen spec/template/shell tabs"
  (check-not-false (lookup-stdlib-fragment "terminal"))
  (check-not-false (member "terminal" (stdlib-fragment-names)))

  ;; Include "terminal". places Terminal in initial room while keeping user rid=#f offstage items offstage
  (define src
    (string-append
     "#lang lsl\n"
     "Title is \"Terminal Stdlib Test\".\n"
     "Include \"terminal\".\n"
     "Include \"terminal\".\n"
     "Studio is a room at \"/studio\".\n"
     "Hidden Relic is a thing.\n"
     "The player starts in Studio.\n"
     "Instead of using Hidden Relic: open screen \"spec\".\n"
     "Instead of examining Hidden Relic: open screen \"template\".\n"
     "Instead of talking to Hidden Relic: open screen \"shell\".\n"))
  (define res (compile-lsl-source src))
  (check-true (lsl-compile-result-ok? res)
              (format "Compile errors: ~s" (lsl-compile-result-errors res)))
  (define spec (lsl-compile-result-spec res))
  (define st (make-initial-state spec))
  (define term (world-get-thing st 'terminal))
  (define relic (world-get-thing st 'hidden-relic))
  (check-not-false term)
  (check-equal? (thing-inst-room-id term) 'studio)
  (check-false (thing-inst-portable? term))
  (check-not-false relic)
  (check-false (thing-inst-room-id relic))

  (define r-term (execute-action st (action 'use 'terminal #f (hasheq))))
  (check-true (action-result-ok? r-term))
  (check-equal? (action-result-diffs r-term)
                (list (hash "type" "open-screen" "tab" "form" "mode" "" "kind" "")))

  (for ([pair (in-list (list (cons 'use "spec")
                             (cons 'examine "template")
                             (cons 'talk "shell")))])
    (define r-open (execute-action st (action (car pair) 'hidden-relic #f (hasheq))))
    (check-true (action-result-ok? r-open))
    (check-equal? (action-result-diffs r-open)
                  (list (hash "type" "open-screen" "tab" (cdr pair) "mode" "" "kind" ""))))

  ;; Pre-declared / overridden Terminal merges idempotently without duplicate failure
  (define override-src
    (string-append
     "#lang lsl\n"
     "Title is \"Terminal Override Test\".\n"
     "Include \"terminal\".\n"
     "Lobby is a room at \"/lobby\".\n"
     "Lab is a room at \"/lab\".\n"
     "Lab is east of Lobby.\n"
     "The Terminal is a scenery in Lab.\n"
     "The player starts in Lobby.\n"
     "Instead of using Terminal: open screen \"shell\".\n"))
  (define ov-res (compile-lsl-source override-src))
  (check-true (lsl-compile-result-ok? ov-res)
              (format "Override compile errors: ~s" (lsl-compile-result-errors ov-res)))
  (define ov-st (make-initial-state (lsl-compile-result-spec ov-res)))
  (check-equal? (thing-inst-room-id (world-get-thing ov-st 'terminal)) 'lab)
  (define r-ov (execute-action ov-st (action 'use 'terminal #f (hasheq))))
  (check-equal? (action-result-diffs r-ov)
                (list (hash "type" "open-screen" "tab" "shell" "mode" "" "kind" ""))))
