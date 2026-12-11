#lang racket/base

(require rackunit
         "../core/world.rkt"
         "../core/actions.rkt"
         "../core/parser.rkt")

;; ---------------------------------------------------------------------------
;; Test World Fixtures
;; ---------------------------------------------------------------------------

(define (make-parser-test-spec [extra-things '()] [extra-rooms '()] [extra-bar-exits #f])
  (define thing-kd (kind-def 'thing #f '()))
  (define person-kd (kind-def 'person 'thing '()))
  (define drink-kd
    (kind-def 'drink 'thing
              (list (prop-def 'name 'text "")
                    (prop-def 'price 'number 8)
                    (prop-def 'iced 'boolean #t))))
  (define guest-kd
    (kind-def 'guest 'person
              (list (prop-def 'name 'text "")
                    (prop-def 'vip 'boolean #f))))
  (define badge-kd
    (kind-def 'badge 'thing
              (list (prop-def 'code 'text "000"))))

  (define tab-rel (relation-def 'tab 'guest 'drink 'one-to-many))

  (define alley
    (room-def 'alley "The Back Alley" "/alley" "A damp alley." "alley.svg"
              (hasheq 'west 'bar)
              (hasheq)))
  (define bar
    (room-def 'bar "Leftys Bar" "/bar" "A dim mahogany bar." "bar.svg"
              (or extra-bar-exits (hasheq 'east 'alley 'north 'vip))
              (hasheq)))
  (define vip
    (room-def 'vip "The VIP Lounge" "/vip" "Velvet booths." "vip.svg"
              (hasheq 'south 'bar)
              (hasheq)))

  (define id-card
    (thing-inst 'id-card 'badge "ID Card" 'alley #f
                (hasheq 'code "777") "A laminated ID card." #t))
  (define larry
    (thing-inst 'larry 'guest "Larry" 'bar #f
                (hasheq 'name "Larry" 'vip #f) "A hopeful patron." #f))
  (define lefty
    (thing-inst 'lefty 'person "Lefty" 'bar #f
                (hasheq 'dialogue "What'll it be, pal?") "The bartender." #f))
  (define ale
    (thing-inst 'house-ale 'drink "House Ale" 'bar #f
                (hasheq 'name "House Ale" 'price 6 'iced #f) "A cold mug of ale." #t))
  (define counter
    (thing-inst 'bar-counter 'thing "Mahogany Counter" 'bar #f
                (hasheq) "Polished oak and brass." #f))

  (world-spec "Lefty's Parser Test World"
              "Welcome."
              (list thing-kd person-kd drink-kd guest-kd badge-kd)
              (list tab-rel)
              (append (list alley bar vip) extra-rooms)
              (append (list id-card larry lefty ale counter) extra-things)
              '()
              'alley
              (hasheq)))

;; ---------------------------------------------------------------------------
;; Bounded Vocabulary Tests
;; ---------------------------------------------------------------------------

(test-case "valid-vocabulary returns deterministic bounded snapshot"
  (define s0 (make-initial-state (make-parser-test-spec)))
  (define v0 (valid-vocabulary s0))
  (check-true (hash? v0))
  (check-true (immutable? v0))
  (check-true (hash-eq? v0))
  (check-equal? (hash-ref v0 'verbs) (map symbol->string canonical-verbs))
  (check-equal? (hash-ref v0 'visible-things)
                '(("id-card" "ID Card" "badge")))
  (check-equal? (hash-ref v0 'inventory) '())
  (check-equal? (hash-ref v0 'exits)
                '(("west" "bar" "Leftys Bar")))
  (check-equal? (hash-ref v0 'kinds)
                '("badge" "drink" "guest" "person" "thing"))

  ;; Moving to bar + taking id-card updates visible-things, inventory, and exits
  (define s1 (world-move-thing (world-set-current-room s0 'bar) 'id-card #f 'player))
  (define v1 (valid-vocabulary s1))
  (check-equal? (hash-ref v1 'inventory)
                '(("id-card" "ID Card" "badge")))
  (check-equal? (hash-ref v1 'visible-things)
                '(("bar-counter" "Mahogany Counter" "thing")
                  ("house-ale" "House Ale" "drink")
                  ("id-card" "ID Card" "badge")
                  ("larry" "Larry" "guest")
                  ("lefty" "Lefty" "person")))
  (check-equal? (hash-ref v1 'exits)
                '(("east" "alley" "The Back Alley")
                  ("north" "vip" "The VIP Lounge"))))

;; ---------------------------------------------------------------------------
;; Quoted Payloads
;; ---------------------------------------------------------------------------

(test-case "quoted payloads extract exact text into payload 'name"
  (define s-bar (world-set-current-room (make-initial-state (make-parser-test-spec)) 'bar))

  (check-equal? (parse-command s-bar "order drink \"Gin Fizz\"")
                (parse-ok (action 'order 'drink #f (hasheq 'name "Gin Fizz"))))

  (check-equal? (parse-command s-bar "order drink \"Velvet Martini\"")
                (parse-ok (action 'order 'drink #f (hasheq 'name "Velvet Martini"))))

  (check-equal? (parse-command s-bar "create drink \"Soda Pop\"")
                (parse-ok (action 'create 'drink #f (hasheq 'name "Soda Pop"))))

  (check-equal? (parse-command s-bar "update house-ale \"Reserve Ale\"")
                (parse-ok (action 'update 'house-ale #f (hasheq 'name "Reserve Ale"))))

  ;; Escaped quotes inside quoted string
  (check-equal? (parse-command s-bar "order drink \"House \\\"Special\\\"\"")
                (parse-ok (action 'order 'drink #f (hasheq 'name "House \"Special\""))))

  ;; Quoted existing noun for non-create verbs resolves target cleanly
  (check-equal? (parse-command s-bar "examine \"House Ale\"")
                (parse-ok (action 'examine 'house-ale #f (hasheq)))))

;; ---------------------------------------------------------------------------
;; Direction Shortcuts & Exit Resolution
;; ---------------------------------------------------------------------------

(test-case "direction shortcuts and exit name/route resolution"
  (define s0 (make-initial-state (make-parser-test-spec)))
  (define s-bar (world-set-current-room s0 'bar))

  (check-equal? (parse-command s0 "n") (parse-ok (action 'go 'north #f (hasheq))))
  (check-equal? (parse-command s0 "s") (parse-ok (action 'go 'south #f (hasheq))))
  (check-equal? (parse-command s0 "e") (parse-ok (action 'go 'east #f (hasheq))))
  (check-equal? (parse-command s0 "w") (parse-ok (action 'go 'west #f (hasheq))))
  (check-equal? (parse-command s0 "north") (parse-ok (action 'go 'north #f (hasheq))))
  (check-equal? (parse-command s0 "south") (parse-ok (action 'go 'south #f (hasheq))))
  (check-equal? (parse-command s0 "east") (parse-ok (action 'go 'east #f (hasheq))))
  (check-equal? (parse-command s0 "west") (parse-ok (action 'go 'west #f (hasheq))))
  (check-equal? (parse-command s0 "in") (parse-ok (action 'go 'in #f (hasheq))))
  (check-equal? (parse-command s0 "out") (parse-ok (action 'go 'out #f (hasheq))))

  ;; "go" with direction, room id, route, and room name
  (check-equal? (parse-command s0 "go west") (parse-ok (action 'go 'west #f (hasheq))))
  (check-equal? (parse-command s0 "go w") (parse-ok (action 'go 'west #f (hasheq))))
  (check-equal? (parse-command s0 "go in") (parse-ok (action 'go 'in #f (hasheq))))
  (check-equal? (parse-command s0 "go to bar") (parse-ok (action 'go 'bar #f (hasheq))))
  (check-equal? (parse-command s0 "go /bar") (parse-ok (action 'go 'bar #f (hasheq))))
  (check-equal? (parse-command s0 "go Leftys Bar") (parse-ok (action 'go 'bar #f (hasheq))))
  (check-equal? (parse-command s-bar "go to the back alley") (parse-ok (action 'go 'alley #f (hasheq))))

  ;; Non-adjacent room resolves to room id so carry-out/rulebooks can enforce gates
  (check-equal? (parse-command s0 "go /vip") (parse-ok (action 'go 'vip #f (hasheq)))))

;; ---------------------------------------------------------------------------
;; Multi-Word Verbs & Verb Synonyms
;; ---------------------------------------------------------------------------

(test-case "multi-word verb phrases and all verb aliases"
  (define s0 (make-initial-state (make-parser-test-spec)))
  (define s-bar (world-move-thing (world-set-current-room s0 'bar) 'id-card #f 'player))

  ;; Multi-word phrases
  (check-equal? (parse-command s0 "look at id card")
                (parse-ok (action 'examine 'id-card #f (hasheq))))
  (check-equal? (parse-command s0 "pick up id card")
                (parse-ok (action 'take 'id-card #f (hasheq))))
  (check-equal? (parse-command s-bar "talk to Lefty")
                (parse-ok (action 'talk 'lefty #f (hasheq))))
  (check-equal? (parse-command s-bar "speak to Lefty")
                (parse-ok (action 'talk 'lefty #f (hasheq))))
  (check-equal? (parse-command s0 "go to bar")
                (parse-ok (action 'go 'bar #f (hasheq))))

  ;; Look aliases & kind listing
  (check-equal? (parse-command s-bar "l") (parse-ok (action 'look #f #f (hasheq))))
  (check-equal? (parse-command s-bar "look around") (parse-ok (action 'look #f #f (hasheq))))
  (check-equal? (parse-command s-bar "look drinks") (parse-ok (action 'look 'drink #f (hasheq))))

  ;; Examine aliases: x, inspect, read, check
  (check-equal? (parse-command s-bar "x ale") (parse-ok (action 'examine 'house-ale #f (hasheq))))
  (check-equal? (parse-command s-bar "inspect ale") (parse-ok (action 'examine 'house-ale #f (hasheq))))
  (check-equal? (parse-command s-bar "read id-card") (parse-ok (action 'examine 'id-card #f (hasheq))))
  (check-equal? (parse-command s-bar "check house ale") (parse-ok (action 'examine 'house-ale #f (hasheq))))

  ;; Take alias: grab
  (check-equal? (parse-command s0 "grab card") (parse-ok (action 'take 'id-card #f (hasheq))))

  ;; Use aliases: flash, show, give
  (check-equal? (parse-command s-bar "flash my ID card") (parse-ok (action 'use 'id-card #f (hasheq))))
  (check-equal? (parse-command s-bar "show id card to Lefty") (parse-ok (action 'use 'id-card 'lefty (hasheq))))
  (check-equal? (parse-command s-bar "give house ale to Larry") (parse-ok (action 'use 'house-ale 'larry (hasheq))))

  ;; Order / Create aliases: buy, post, new, add
  (check-equal? (parse-command s-bar "buy drink \"Martini\"")
                (parse-ok (action 'order 'drink #f (hasheq 'name "Martini"))))
  (check-equal? (parse-command s-bar "post drink \"Cola\"")
                (parse-ok (action 'create 'drink #f (hasheq 'name "Cola"))))
  (check-equal? (parse-command s-bar "new drink \"Tonic\"")
                (parse-ok (action 'create 'drink #f (hasheq 'name "Tonic"))))
  (check-equal? (parse-command s-bar "add drink \"Seltzer\"")
                (parse-ok (action 'create 'drink #f (hasheq 'name "Seltzer"))))

  ;; Delete aliases: void, cancel, del
  (check-equal? (parse-command s-bar "void house ale") (parse-ok (action 'delete 'house-ale #f (hasheq))))
  (check-equal? (parse-command s-bar "cancel ale") (parse-ok (action 'delete 'house-ale #f (hasheq))))
  (check-equal? (parse-command s-bar "del house-ale") (parse-ok (action 'delete 'house-ale #f (hasheq))))

  ;; Inventory aliases: inv, i, tab, status
  (check-equal? (parse-command s-bar "inv") (parse-ok (action 'inventory #f #f (hasheq))))
  (check-equal? (parse-command s-bar "i") (parse-ok (action 'inventory #f #f (hasheq))))
  (check-equal? (parse-command s-bar "tab") (parse-ok (action 'inventory #f #f (hasheq))))
  (check-equal? (parse-command s-bar "status") (parse-ok (action 'inventory #f #f (hasheq))))

  ;; Help alias: ?
  (check-equal? (parse-command s-bar "?") (parse-ok (action 'help #f #f (hasheq))))
  (check-equal? (parse-command s-bar "help") (parse-ok (action 'help #f #f (hasheq)))))

;; ---------------------------------------------------------------------------
;; Articles, Fillers, and Preposition Splitting
;; ---------------------------------------------------------------------------

(test-case "strips articles/fillers and splits on prepositions"
  (define s-bar (world-move-thing (world-set-current-room (make-initial-state (make-parser-test-spec)) 'bar)
                                  'id-card #f 'player))

  (check-equal? (parse-command s-bar "please take the house ale")
                (parse-ok (action 'take 'house-ale #f (hasheq))))
  (check-equal? (parse-command s-bar "drop my id card please")
                (parse-ok (action 'drop 'id-card #f (hasheq))))
  (check-equal? (parse-command s-bar "order a drink \"Fizz\"")
                (parse-ok (action 'order 'drink #f (hasheq 'name "Fizz"))))
  (check-equal? (parse-command s-bar "order some drinks \"Lager\"")
                (parse-ok (action 'order 'drink #f (hasheq 'name "Lager"))))
  (check-equal? (parse-command s-bar "examine an id card")
                (parse-ok (action 'examine 'id-card #f (hasheq))))

  ;; All prepositions: on, to, with, at, from, in, about
  (check-equal? (parse-command s-bar "use id card on counter")
                (parse-ok (action 'use 'id-card 'bar-counter (hasheq))))
  (check-equal? (parse-command s-bar "give ale to Larry")
                (parse-ok (action 'use 'house-ale 'larry (hasheq))))
  (check-equal? (parse-command s-bar "use counter with ale")
                (parse-ok (action 'use 'bar-counter 'house-ale (hasheq))))
  (check-equal? (parse-command s-bar "flash id card at Lefty")
                (parse-ok (action 'use 'id-card 'lefty (hasheq))))
  (check-equal? (parse-command s-bar "take ale from counter")
                (parse-ok (action 'take 'house-ale 'bar-counter (hasheq))))
  (check-equal? (parse-command s-bar "use id card in counter")
                (parse-ok (action 'use 'id-card 'bar-counter (hasheq))))
  (check-equal? (parse-command s-bar "talk to Lefty about ale")
                (parse-ok (action 'talk 'lefty 'house-ale (hasheq)))))

;; ---------------------------------------------------------------------------
;; Exact vs Partial Resolution & Ambiguity Detection
;; ---------------------------------------------------------------------------

(test-case "exact match wins over partial; >1 partial match yields parse-ambiguous"
  (define bottle-1
    (thing-inst 'bottle-1 'drink "House Bottle" 'bar #f (hasheq) "House bottle." #t))
  (define bottle-2
    (thing-inst 'bottle-2 'drink "VIP Bottle" 'bar #f (hasheq) "VIP bottle." #t))
  (define exact-ale
    (thing-inst 'ale 'drink "Ale" 'bar #f (hasheq) "Plain ale." #t))
  (define s-ambig
    (world-set-current-room
     (make-initial-state (make-parser-test-spec (list bottle-1 bottle-2 exact-ale)))
     'bar))

  ;; Exact match "ale" beats partial match "House Ale"
  (check-equal? (parse-command s-ambig "examine ale")
                (parse-ok (action 'examine 'ale #f (hasheq))))

  ;; >1 partial matches -> parse-ambiguous with deterministic candidate order
  (check-equal? (parse-command s-ambig "take bottle")
                (parse-ambiguous '("bottle-1" "bottle-2")
                                 "Which did you mean: House Bottle or VIP Bottle?"))

  ;; Ambiguous indirect noun
  (check-equal? (parse-command s-ambig "use ale on bottle")
                (parse-ambiguous '("bottle-1" "bottle-2")
                                 "Which did you mean: House Bottle or VIP Bottle?"))

  ;; Exact exit match beats partial exit match; >1 partial exit matches -> parse-ambiguous
  (define vip-annex
    (room-def 'vip-annex "VIP Annex" "/vip-annex" "Annex." "vip.svg" (hasheq 'south 'bar) (hasheq)))
  (define vip-patio
    (room-def 'vip-patio "VIP Patio" "/vip-patio" "Patio." "vip.svg" (hasheq 'south 'bar) (hasheq)))
  (define s-ambig-exit
    (world-set-current-room
     (make-initial-state
      (make-parser-test-spec '()
                             (list vip-annex vip-patio)
                             (hasheq 'east 'alley
                                     'north 'vip
                                     'northwest 'vip-annex
                                     'northeast 'vip-patio)))
     'bar))
  ;; Exact id/route "vip" beats partial "VIP Annex" / "VIP Patio"
  (check-equal? (parse-command s-ambig-exit "go vip")
                (parse-ok (action 'go 'vip #f (hasheq))))
  ;; Ambiguous partial exit when two rooms match "lounge" or "annex/patio"
  (define patio-north
    (room-def 'patio-north "North Patio" "/patio-north" "North." "patio.svg" (hasheq 'south 'bar) (hasheq)))
  (define patio-south
    (room-def 'patio-south "South Patio" "/patio-south" "South." "patio.svg" (hasheq 'north 'bar) (hasheq)))
  (define s-ambig-patio
    (world-set-current-room
     (make-initial-state
      (make-parser-test-spec '()
                             (list patio-north patio-south)
                             (hasheq 'north 'patio-north 'south 'patio-south)))
     'bar))
  (check-equal? (parse-command s-ambig-patio "go patio")
                (parse-ambiguous '("patio-north" "patio-south")
                                 "Which did you mean: North Patio or South Patio?"))

  ;; Kind resolution preferred for order/create even when a thing named "Drink Special" exists
  (define drink-special
    (thing-inst 'drink-special 'thing "Drink Special" 'bar #f (hasheq) "Sign." #f))
  (define s-kind
    (world-set-current-room (make-initial-state (make-parser-test-spec (list drink-special))) 'bar))
  (check-equal? (parse-command s-kind "order drink \"Gin Fizz\"")
                (parse-ok (action 'order 'drink #f (hasheq 'name "Gin Fizz")))))

;; ---------------------------------------------------------------------------
;; Error Cases & Actions Integration
;; ---------------------------------------------------------------------------

(test-case "parse-error on invalid, empty, unclosed quotes, or missing targets"
  (define s0 (make-initial-state (make-parser-test-spec)))

  (check-pred parse-error? (parse-command s0 ""))
  (check-pred parse-error? (parse-command s0 "   \t  "))
  (check-pred parse-error? (parse-command s0 "order drink \"Gin Fizz"))
  (check-pred parse-error? (parse-command s0 "xyzzy"))
  (check-pred parse-error? (parse-command s0 "dance wildly"))
  (check-pred parse-error? (parse-command s0 "take"))
  (check-pred parse-error? (parse-command s0 "examine"))
  (check-pred parse-error? (parse-command s0 "look at"))
  (check-pred parse-error? (parse-command s0 "talk to"))
  (check-pred parse-error? (parse-command s0 "go"))
  (check-pred parse-error? (parse-command s0 "order"))
  (check-pred parse-error? (parse-command s0 "use id-card on"))
  (check-pred parse-error? (parse-command s0 "use on id-card"))

  (define err (parse-command s0 "xyzzy"))
  (check-equal? (parse-error-raw err) "xyzzy")
  (check-true (> (string-length (parse-error-message err)) 0)))

(test-case "parsed actions execute cleanly with default-carry-out"
  (define s0 (make-initial-state (make-parser-test-spec)))
  (define p1 (parse-command s0 "pick up the ID card"))
  (check-pred parse-ok? p1)
  (define r1 (default-carry-out s0 (parse-ok-action p1)))
  (check-true (action-result-ok? r1))
  (check-equal? (action-result-status r1) 200)

  (define p2 (parse-command (action-result-state r1) "w"))
  (check-pred parse-ok? p2)
  (define r2 (default-carry-out (action-result-state r1) (parse-ok-action p2)))
  (check-true (action-result-ok? r2))
  (check-equal? (world-state-current-room (action-result-state r2)) 'bar)

  (define p3 (parse-command (action-result-state r2) "order drink \"Gin Fizz\""))
  (check-pred parse-ok? p3)
  (define r3 (default-carry-out (action-result-state r2) (parse-ok-action p3)))
  (check-equal? (action-result-status r3) 201))

;; ---------------------------------------------------------------------------
;; PR 18: Expanded Synonyms, Search, Travel & Update Forms
;; ---------------------------------------------------------------------------

(test-case "expanded Infocom/Sierra/SCUMM verb and direction synonyms"
  (define s0 (make-initial-state (make-parser-test-spec)))
  (define s-bar (world-move-thing (world-set-current-room s0 'bar) 'id-card #f 'player))

  ;; Take synonyms
  (for-each (lambda (cmd)
              (check-equal? (parse-command s0 cmd)
                            (parse-ok (action 'take 'id-card #f (hasheq)))))
            '("get the card"
              "pickup id card"
              "collect id-card"
              "acquire id card"
              "snag card"
              "fetch id card"))

  ;; Drop synonyms
  (for-each (lambda (cmd)
              (check-equal? (parse-command s-bar cmd)
                            (parse-ok (action 'drop 'id-card #f (hasheq)))))
            '("put down id card"
              "discard id card"
              "toss id-card"
              "leave id card"))

  ;; Examine synonyms
  (for-each (lambda (cmd)
              (check-equal? (parse-command s-bar cmd)
                            (parse-ok (action 'examine 'house-ale #f (hasheq)))))
            '("view house ale"
              "study ale"
              "check out house ale"))

  ;; Go & direction synonyms
  (check-equal? (parse-command s0 "walk to bar") (parse-ok (action 'go 'bar #f (hasheq))))
  (check-equal? (parse-command s0 "head to bar") (parse-ok (action 'go 'bar #f (hasheq))))
  (check-equal? (parse-command s0 "head west") (parse-ok (action 'go 'west #f (hasheq))))
  (check-equal? (parse-command s0 "step west") (parse-ok (action 'go 'west #f (hasheq))))
  (check-equal? (parse-command s-bar "exit bar") (parse-ok (action 'go 'bar #f (hasheq))))
  (check-equal? (parse-command s0 "climb upstairs") (parse-ok (action 'go 'up #f (hasheq))))
  (check-equal? (parse-command s0 "get in") (parse-ok (action 'go 'in #f (hasheq))))
  (check-equal? (parse-command s0 "get out") (parse-ok (action 'go 'out #f (hasheq))))
  (check-equal? (parse-command s0 "get in the bar") (parse-ok (action 'go 'bar #f (hasheq))))
  (check-equal? (parse-command s0 "go in bar") (parse-ok (action 'go 'bar #f (hasheq))))
  (check-equal? (parse-command s0 "walk in bar") (parse-ok (action 'go 'bar #f (hasheq))))
  (check-equal? (parse-command s0 "enter in bar") (parse-ok (action 'go 'bar #f (hasheq))))
  (check-equal? (parse-command s0 "walk in") (parse-ok (action 'go 'in #f (hasheq))))
  (check-equal? (parse-command s0 "enter in") (parse-ok (action 'go 'in #f (hasheq))))
  (check-equal? (parse-command s0 "go out") (parse-ok (action 'go 'out #f (hasheq))))
  (check-equal? (parse-command s0 "inside") (parse-ok (action 'go 'in #f (hasheq))))
  (check-equal? (parse-command s0 "outside") (parse-ok (action 'go 'out #f (hasheq))))
  (check-equal? (parse-command s0 "upstairs") (parse-ok (action 'go 'up #f (hasheq))))
  (check-equal? (parse-command s0 "downstairs") (parse-ok (action 'go 'down #f (hasheq))))
  (check-equal? (parse-command s0 "go inside") (parse-ok (action 'go 'in #f (hasheq))))
  (check-equal? (parse-command s0 "go outside") (parse-ok (action 'go 'out #f (hasheq))))

  ;; Use synonyms
  (for-each (lambda (cmd)
              (check-equal? (parse-command s-bar cmd)
                            (parse-ok (action 'use 'id-card #f (hasheq)))))
            '("present id card"
              "open id card"
              "close id card"
              "push id card"
              "pull id card"
              "activate id card"
              "wear id card"))
  (check-equal? (parse-command s-bar "drink house ale")
                (parse-ok (action 'use 'house-ale #f (hasheq))))
  (check-equal? (parse-command s-bar "sip ale")
                (parse-ok (action 'use 'house-ale #f (hasheq))))

  ;; Talk synonyms
  (for-each (lambda (cmd)
              (check-equal? (parse-command s-bar cmd)
                            (parse-ok (action 'talk 'lefty #f (hasheq)))))
            '("ask Lefty"
              "chat Lefty"
              "chat with Lefty"
              "greet Lefty"
              "hello Lefty"
              "hail Lefty"))

  ;; Order / Delete / Help synonyms
  (check-equal? (parse-command s-bar "pour drink \"Stout\"")
                (parse-ok (action 'order 'drink #f (hasheq 'name "Stout"))))
  (check-equal? (parse-command s-bar "serve drink \"Porter\"")
                (parse-ok (action 'order 'drink #f (hasheq 'name "Porter"))))
  (check-equal? (parse-command s-bar "request drink \"Bitter\"")
                (parse-ok (action 'order 'drink #f (hasheq 'name "Bitter"))))
  (check-equal? (parse-command s-bar "erase house ale")
                (parse-ok (action 'delete 'house-ale #f (hasheq))))
  (check-equal? (parse-command s-bar "trash ale")
                (parse-ok (action 'delete 'house-ale #f (hasheq))))
  (check-equal? (parse-command s-bar "verbs")
                (parse-ok (action 'help #f #f (hasheq))))
  (check-equal? (parse-command s-bar "commands")
                (parse-ok (action 'help #f #f (hasheq)))))

(test-case "search, travel/map, and update/edit parser forms"
  (define s0 (make-initial-state (make-parser-test-spec)))
  (define s-bar (world-set-current-room s0 'bar))

  ;; Search preserves free-text query strings without entity matching or prep splitting
  (check-equal? (parse-command s0 "find compiler")
                (parse-ok (action 'search "compiler" #f (hasheq))))
  (check-equal? (parse-command s0 "search for notes on racket")
                (parse-ok (action 'search "notes on racket" #f (hasheq))))
  (check-equal? (parse-command s0 "look up the house ale")
                (parse-ok (action 'search "house ale" #f (hasheq))))
  (check-equal? (parse-command s0 "lookup velvet booths")
                (parse-ok (action 'search "velvet booths" #f (hasheq))))
  (check-equal? (parse-command s0 "query \"Hello v2\"")
                (parse-ok (action 'search "Hello v2" #f (hasheq))))
  (check-equal? (parse-command s0 "filter badge")
                (parse-ok (action 'search "badge" #f (hasheq))))
  (check-pred parse-error? (parse-command s0 "search"))
  (check-pred parse-error? (parse-command s0 "find"))
  (check-pred parse-error? (parse-command s0 "search for"))

  ;; Bare map / sitemap / travel / fast travel
  (check-equal? (parse-command s0 "map")
                (parse-ok (action 'travel #f #f (hasheq))))
  (check-equal? (parse-command s0 "sitemap")
                (parse-ok (action 'travel #f #f (hasheq))))
  (check-equal? (parse-command s0 "travel")
                (parse-ok (action 'travel #f #f (hasheq))))
  (check-equal? (parse-command s0 "fast travel")
                (parse-ok (action 'travel #f #f (hasheq))))

  ;; Targeted travel / goto / warp
  (check-equal? (parse-command s0 "travel vip")
                (parse-ok (action 'travel 'vip #f (hasheq))))
  (check-equal? (parse-command s0 "fast travel to /vip")
                (parse-ok (action 'travel 'vip #f (hasheq))))
  (check-equal? (parse-command s0 "goto /vip")
                (parse-ok (action 'travel 'vip #f (hasheq))))
  (check-equal? (parse-command s0 "warp bar")
                (parse-ok (action 'travel 'bar #f (hasheq))))
  (check-equal? (parse-command s0 "travel \"The VIP Lounge\"")
                (parse-ok (action 'travel 'vip #f (hasheq))))
  (check-equal? (parse-command s0 "fast travel to \"The VIP Lounge\"")
                (parse-ok (action 'travel 'vip #f (hasheq))))
  (check-pred parse-error? (parse-command s0 "fast travel to"))

  ;; Update / rename / modify / prop-value forms + off-room target
  (check-equal? (parse-command s-bar "rename house-ale to \"Reserve Ale\"")
                (parse-ok (action 'update 'house-ale #f (hasheq 'name "Reserve Ale"))))
  (check-equal? (parse-command s-bar "modify house-ale \"Craft Ale\"")
                (parse-ok (action 'update 'house-ale #f (hasheq 'name "Craft Ale"))))
  (check-equal? (parse-command s-bar "change house-ale price 12")
                (parse-ok (action 'update 'house-ale #f (hasheq 'price 12))))
  (check-equal? (parse-command s-bar "revise house-ale iced true")
                (parse-ok (action 'update 'house-ale #f (hasheq 'iced #t))))
  (check-equal? (parse-command s-bar "edit house-ale name \"Golden Ale\"")
                (parse-ok (action 'update 'house-ale #f (hasheq 'name "Golden Ale"))))
  ;; Off-room edit from alley targeting house-ale in bar
  (check-equal? (parse-command s0 "edit house-ale price 15")
                (parse-ok (action 'update 'house-ale #f (hasheq 'price 15))))
  (check-equal? (parse-command s0 "edit \"House Ale\" \"Reserve Ale\"")
                (parse-ok (action 'update 'house-ale #f (hasheq 'name "Reserve Ale")))))

(test-case "update numeric property coercion handles decimals, negatives, zero, and rejects non-numbers"
  (define s-bar (world-set-current-room (make-initial-state (make-parser-test-spec)) 'bar))

  (define p1 (parse-command s-bar "update house-ale price 4.99"))
  (check-equal? p1 (parse-ok (action 'update 'house-ale #f (hasheq 'price 4.99))))
  (define r1 (default-carry-out s-bar (parse-ok-action p1)))
  (check-true (action-result-ok? r1))
  (check-equal? (action-result-status r1) 200)
  (check-equal? (hash-ref (thing-inst-properties (world-get-thing (action-result-state r1) 'house-ale)) 'price)
                4.99)

  (define p2 (parse-command (action-result-state r1) "update house-ale price -0.25"))
  (check-equal? p2 (parse-ok (action 'update 'house-ale #f (hasheq 'price -0.25))))
  (define r2 (default-carry-out (action-result-state r1) (parse-ok-action p2)))
  (check-equal? (action-result-status r2) 200)
  (check-equal? (hash-ref (thing-inst-properties (world-get-thing (action-result-state r2) 'house-ale)) 'price)
                -0.25)

  (define p3 (parse-command (action-result-state r2) "update house-ale price 4"))
  (check-equal? p3 (parse-ok (action 'update 'house-ale #f (hasheq 'price 4))))
  (define r3 (default-carry-out (action-result-state r2) (parse-ok-action p3)))
  (check-equal? (action-result-status r3) 200)

  (define p4 (parse-command (action-result-state r3) "update house-ale price -0"))
  (check-equal? p4 (parse-ok (action 'update 'house-ale #f (hasheq 'price 0))))
  (define r4 (default-carry-out (action-result-state r3) (parse-ok-action p4)))
  (check-equal? (action-result-status r4) 200)

  (define p5 (parse-command (action-result-state r4) "update house-ale price 0.0"))
  (check-true (parse-ok? p5))
  (define v5 (hash-ref (action-payload (parse-ok-action p5)) 'price))
  (check-true (and (number? v5) (= v5 0)))
  (define r5 (default-carry-out (action-result-state r4) (parse-ok-action p5)))
  (check-equal? (action-result-status r5) 200)

  (define p-bad (parse-command (action-result-state r5) "update house-ale price notanumber"))
  (check-equal? p-bad (parse-ok (action 'update 'house-ale #f (hasheq 'price "notanumber"))))
  (define r-bad (default-carry-out (action-result-state r5) (parse-ok-action p-bad)))
  (check-false (action-result-ok? r-bad))
  (check-equal? (action-result-status r-bad) 422))

(test-case "Phase 2 Wave 1: diagonal directions, unlock/lock/tell aliases, and quoted prepositional nouns"
  (define s0 (make-initial-state (make-parser-test-spec)))
  (define s-bar (world-move-thing (world-set-current-room s0 'bar) 'id-card #f 'player))

  ;; Diagonal direction shortcuts & full names
  (check-equal? (parse-command s0 "ne") (parse-ok (action 'go 'northeast #f (hasheq))))
  (check-equal? (parse-command s0 "northeast") (parse-ok (action 'go 'northeast #f (hasheq))))
  (check-equal? (parse-command s0 "nw") (parse-ok (action 'go 'northwest #f (hasheq))))
  (check-equal? (parse-command s0 "northwest") (parse-ok (action 'go 'northwest #f (hasheq))))
  (check-equal? (parse-command s0 "se") (parse-ok (action 'go 'southeast #f (hasheq))))
  (check-equal? (parse-command s0 "southeast") (parse-ok (action 'go 'southeast #f (hasheq))))
  (check-equal? (parse-command s0 "sw") (parse-ok (action 'go 'southwest #f (hasheq))))
  (check-equal? (parse-command s0 "southwest") (parse-ok (action 'go 'southwest #f (hasheq))))

  ;; unlock / lock / tell / eat / quaff / press / flip aliases
  (check-equal? (parse-command s-bar "unlock counter with id card")
                (parse-ok (action 'use 'bar-counter 'id-card (hasheq))))
  (check-equal? (parse-command s-bar "lock counter with id card")
                (parse-ok (action 'use 'bar-counter 'id-card (hasheq))))
  (check-equal? (parse-command s-bar "tell Lefty about Paris")
                (parse-ok (action 'talk 'lefty 'paris (hasheq))))
  (check-equal? (parse-command s-bar "quaff house ale")
                (parse-ok (action 'use 'house-ale #f (hasheq))))
  (check-equal? (parse-command s-bar "press id card")
                (parse-ok (action 'use 'id-card #f (hasheq))))

  ;; Quoted nouns combined with prepositions
  (check-equal? (parse-command s-bar "use ID Card on \"Mahogany Counter\"")
                (parse-ok (action 'use 'id-card 'bar-counter (hasheq))))
  (check-equal? (parse-command s-bar "use \"ID Card\" on counter")
                (parse-ok (action 'use 'id-card 'bar-counter (hasheq))))
  (check-equal? (parse-command s-bar "use \"ID Card\" on \"Mahogany Counter\"")
                (parse-ok (action 'use 'id-card 'bar-counter (hasheq))))
  (check-equal? (parse-command s-bar "ask Lefty about \"House Ale\"")
                (parse-ok (action 'talk 'lefty 'house-ale (hasheq))))
  (check-equal? (parse-command s-bar "talk to \"Lefty\" about \"House Ale\"")
                (parse-ok (action 'talk 'lefty 'house-ale (hasheq)))))

(test-case "Phase 2 Wave 1: Understand rules (zero-slot, verb-alias, slotted, quoted slots, noun/room synonyms)"
  (define thing-kd (kind-def 'thing #f '()))
  (define person-kd (kind-def 'person 'thing '()))
  (define alley
    (room-def 'alley "The Back Alley" "/alley" "Alley." "alley.svg"
              (hasheq 'west 'bar) (hasheq)))
  (define bar
    (room-def 'bar "Leftys Bar" "/bar" "Bar." "bar.svg"
              (hasheq 'east 'alley 'northeast 'vip) (hasheq)))
  (define vip
    (room-def 'vip "The VIP Lounge" "/vip" "VIP." "vip.svg"
              (hasheq 'southwest 'bar) (hasheq)))
  (define id-card
    (thing-inst 'id-card 'thing "ID Card" 'bar #f (hasheq) "Card." #t))
  (define lefty
    (thing-inst 'lefty 'person "Lefty" 'bar #f (hasheq) "Bartender." #f))
  (define chest
    (thing-inst 'oak-chest 'thing "Oak Chest" 'bar #f (hasheq) "Heavy chest." #f))
  (define spec
    (world-spec "Understand Test" "Intro"
                (list thing-kd person-kd) '()
                (list alley bar vip)
                (list id-card lefty chest)
                '()
                'bar
                (hasheq)
                "" "adventure" "room" "sci" "" "" '()
                (list
                 (understand-def "badge" #f 'id-card #f)
                 (understand-def "vip room" #f 'vip #f)
                 (understand-def "z" 'look #f #f)
                 (understand-def "drink the special" 'use 'id-card #f)
                 (understand-def "consult" 'examine #f #f)
                 (understand-def "pry [something] with [something]" 'use #f #f)
                 (understand-def "interrogate [someone] about [text]" 'talk #f #f)
                 (understand-def "quiz lefty on [text]" 'talk 'lefty #f))))
  (define st (make-initial-state spec))

  ;; Zero-slot fixed actions
  (check-equal? (parse-command st "z") (parse-ok (action 'look #f #f (hasheq))))
  (check-equal? (parse-command st "drink the special") (parse-ok (action 'use 'id-card #f (hasheq))))

  ;; Verb alias
  (check-equal? (parse-command st "consult Oak Chest") (parse-ok (action 'examine 'oak-chest #f (hasheq))))

  ;; Noun & room synonyms
  (check-equal? (parse-command st "take badge") (parse-ok (action 'take 'id-card #f (hasheq))))
  (check-equal? (parse-command st "go to vip room") (parse-ok (action 'go 'vip #f (hasheq))))

  ;; Slotted patterns (including quoted slots & synonym inside slot)
  (check-equal? (parse-command st "pry Oak Chest with badge")
                (parse-ok (action 'use 'oak-chest 'id-card (hasheq))))
  (check-equal? (parse-command st "pry \"Oak Chest\" with \"ID Card\"")
                (parse-ok (action 'use 'oak-chest 'id-card (hasheq))))
  (check-equal? (parse-command st "interrogate Lefty about Paris")
                (parse-ok (action 'talk 'lefty 'paris (hasheq))))
  (check-equal? (parse-command st "quiz lefty on Oslo")
                (parse-ok (action 'talk 'lefty 'oslo (hasheq))))

  ;; Quoted single-filler-word noun names ("A", "The") must not be stripped to empty
  (define thing-a (thing-inst 'a 'thing "A" 'bar #f (hasheq) "Letter A." #t))
  (define thing-the (thing-inst 'the 'thing "The" 'bar #f (hasheq) "Article." #t))
  (define spec-fillers
    (world-spec "Quoted Filler Names" "Intro"
                (list thing-kd person-kd) '()
                (list bar)
                (list thing-a thing-the chest)
                '()
                'bar
                (hasheq)))
  (define st-fill (make-initial-state spec-fillers))
  (check-equal? (parse-command st-fill "x \"A\"")
                (parse-ok (action 'examine 'a #f (hasheq))))
  (check-equal? (parse-command st-fill "take \"The\"")
                (parse-ok (action 'take 'the #f (hasheq))))
  (check-equal? (parse-command st-fill "use \"A\" on \"The\"")
                (parse-ok (action 'use 'a 'the (hasheq))))
  (check-equal? (parse-command st-fill "edit \"A\" \"Alpha\"")
                (parse-ok (action 'update 'a #f (hasheq 'name "Alpha"))))
  (check-pred parse-error? (parse-command st-fill "x \"\"")))

(test-case "Tier-0 natural English conversational wrappers, multi-word phrases, and fuzzy typo resolution"
  (define s-alley (make-initial-state (make-parser-test-spec)))
  (define s-bar (world-set-current-room s-alley 'bar))

  ;; Conversational wrappers & multi-word phrases
  (check-equal? (parse-command s-alley "Can I pick up the ID card?")
                (parse-ok (action 'take 'id-card #f (hasheq))))
  (check-equal? (parse-command s-bar "I want to talk to Lefty")
                (parse-ok (action 'talk 'lefty #f (hasheq))))
  (check-equal? (parse-command s-bar "Could you please look around?")
                (parse-ok (action 'look #f #f (hasheq))))
  (check-equal? (parse-command s-bar "Let's check inventory")
                (parse-ok (action 'inventory #f #f (hasheq))))
  (check-equal? (parse-command s-bar "I would like to head north")
                (parse-ok (action 'go 'north #f (hasheq))))

  ;; Levenshtein fuzzy fallback for minor typos on visible things
  (check-equal? (parse-command s-bar "examine countr")
                (parse-ok (action 'examine 'bar-counter #f (hasheq))))
  (check-equal? (parse-command s-bar "talk to lefy")
                (parse-ok (action 'talk 'lefty #f (hasheq))))
  (check-equal? (parse-command s-bar "inspect mahogny")
                (parse-ok (action 'examine 'bar-counter #f (hasheq)))))
