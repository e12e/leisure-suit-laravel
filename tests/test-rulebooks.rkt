#lang racket/base

(require rackunit
         "../core/world.rkt"
         "../core/actions.rkt"
         "../core/rulebooks.rkt"
         "../core/parser.rkt"
         "../lang/reader.rkt")

;; ---------------------------------------------------------------------------
;; Test Fixture: Lefty's-style 3-room CRUD Bar World
;; ---------------------------------------------------------------------------

(define (make-rulebook-test-spec [extra-rules '()])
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
    (room-def 'alley "The Back Alley" "/alley" "A damp alley behind Lefty's." "alley.svg"
              (hasheq 'west 'bar)
              (hasheq 'id-card (hotspot-def 72 78 14 12))))
  (define bar
    (room-def 'bar "Leftys Bar" "/bar" "A dim mahogany bar." "bar.svg"
              (hasheq 'east 'alley 'north 'vip)
              (hasheq 'house-ale (hotspot-def 30 50 8 10))))
  (define vip
    (room-def 'vip "The VIP Lounge" "/vip" "Velvet booths and brass lamps." "vip.svg"
              (hasheq 'south 'bar)
              (hasheq)))

  (define id-card
    (thing-inst 'id-card 'badge "ID Card" 'alley #f
                (hasheq 'code "777") "Larry's laminated ID card." #t))
  (define larry
    (thing-inst 'larry 'guest "Larry" 'bar #f
                (hasheq 'name "Larry" 'vip #f) "A hopeful patron." #f))
  (define lefty
    (thing-inst 'lefty 'person "Lefty" 'bar #f
                (hasheq 'dialogue "What'll it be, pal?") "The bartender." #f))
  (define ale
    (thing-inst 'house-ale 'drink "House Ale" 'bar #f
                (hasheq 'name "House Ale" 'price 6 'iced #f) "A cold mug of ale." #t))
  (define bar-counter
    (thing-inst 'bar-counter 'thing "Mahogany Counter" 'bar #f
                (hasheq) "Polished oak and brass." #f))

  (define base-rules
    (list
     ;; Before ordering drink without auth -> 401
     (rule-def 'auth-order-drink
               'before 'order '(kind drink)
               '(flag-not authenticated)
               '(refuse 401 "Show some ID.")
               10)
     ;; Check entering VIP without auth -> 401
     (rule-def 'vip-gate
               'check 'go '(id vip)
               '(not (flag-is authenticated #t))
               '(refuse 401 "VIP lounge requires ID.")
               10)
     ;; Instead of default use on id-card -> authenticate
     (rule-def 'use-id-card
               'instead 'use '(id id-card)
               #t
               '(seq (set-flag authenticated #t)
                     (say "You flash your ID card. Authenticated!"))
               10)
     ;; Carry out ordering a drink -> create drink & relate to active guest via tab
     (rule-def 'carry-order-drink
               'carry-out 'order '(kind drink)
               #t
               '(create-entity drink tab)
               10)
     ;; Report examining a drink -> append schema confirmation
     (rule-def 'report-examine-drink
               'report 'examine '(kind drink)
               #t
               '(say "Schema verified: Drink.")
               10)))

  (world-spec "Lefty's CRUD Bar"
              "Welcome to Lefty's."
              (list thing-kd person-kd drink-kd guest-kd badge-kd)
              (list tab-rel)
              (list alley bar vip)
              (list id-card larry lefty ale bar-counter)
              (append base-rules extra-rules)
              'alley
              (hasheq 'authenticated #f)))

;; ---------------------------------------------------------------------------
;; Scene Serialization & Helpers
;; ---------------------------------------------------------------------------

(test-case "build-scene-data serializes hotspots, exits, things, inventory, kinds, relations, flags, log"
  (define s0 (make-initial-state (make-rulebook-test-spec)))
  (define take-res (execute-action s0 (action 'take 'id-card #f (hasheq))))
  (check-true (action-result-ok? take-res))
  (define s1 (action-result-state take-res))
  (define scene (action-result-scene take-res))

  (check-equal? (hash-ref (hash-ref scene "room") "id") "alley")
  (check-equal? (hash-ref (hash-ref scene "room") "exits") (hash "west" "bar"))
  (check-equal? (hash-ref (hash-ref (hash-ref scene "room") "hotspots") "id-card")
                (hash "x" 72 "y" 78 "w" 14 "h" 12))
  (check-equal? (length (hash-ref scene "things")) 0)
  (check-equal? (length (hash-ref scene "inventory")) 1)
  (check-equal? (hash-ref (car (hash-ref scene "inventory")) "id") "id-card")
  (check-equal? (length (hash-ref scene "allThings")) 5)
  (check-true (hash-has-key? (hash-ref scene "kinds") "drink"))
  (check-true (hash-has-key? (hash-ref scene "relations") "tab"))
  (check-equal? (hash-ref (hash-ref scene "flags") "authenticated") #f)
  (check-equal? (length (hash-ref scene "log")) 1)
  (check-equal? (thing-inst-id (find-active-guest s1)) 'larry)
  (check-equal? (resolve-exit-target s1 'west) 'bar)
  (check-equal? (resolve-exit-target s1 'w) 'bar)
  (check-false (resolve-exit-target s1 'north)))

;; ---------------------------------------------------------------------------
;; Default Carry-Out Canonical Verbs & Status Codes
;; ---------------------------------------------------------------------------

(test-case "default-carry-out handles all canonical verbs deterministically"
  (define s0 (make-initial-state (make-rulebook-test-spec)))

  ;; help -> 200
  (define help-res (default-carry-out s0 (action 'help #f #f (hasheq))))
  (check-true (action-result-ok? help-res))
  (check-equal? (action-result-status help-res) 200)

  ;; look -> 200
  (define look-res (default-carry-out s0 (action 'look #f #f (hasheq))))
  (check-equal? (action-result-status look-res) 200)

  ;; examine missing -> 404
  (define ex-miss (default-carry-out s0 (action 'examine 'ghost #f (hasheq))))
  (check-false (action-result-ok? ex-miss))
  (check-equal? (action-result-status ex-miss) 404)

  ;; examine visible -> 200
  (define ex-hit (default-carry-out s0 (action 'examine 'id-card #f (hasheq))))
  (check-true (action-result-ok? ex-hit))
  (check-equal? (action-result-status ex-hit) 200)
  (check-true (str-contains? (car (action-result-messages ex-hit)) "ID Card"))

  ;; take & drop -> 200 / 404 / 409
  (define take-ok (default-carry-out s0 (action 'take 'id-card #f (hasheq))))
  (check-equal? (action-result-status take-ok) 200)
  (define s1 (action-result-state take-ok))

  (define take-dup (default-carry-out s1 (action 'take 'id-card #f (hasheq))))
  (check-equal? (action-result-status take-dup) 409)

  (define inv-res (default-carry-out s1 (action 'inventory #f #f (hasheq))))
  (check-equal? (action-result-status inv-res) 200)
  (check-true (str-contains? (car (action-result-messages inv-res)) "ID Card"))

  (define drop-miss (default-carry-out s1 (action 'drop 'house-ale #f (hasheq))))
  (check-equal? (action-result-status drop-miss) 404)

  (define drop-ok (default-carry-out s1 (action 'drop 'id-card #f (hasheq))))
  (check-equal? (action-result-status drop-ok) 200)

  ;; go -> 400 (missing direct / non-adjacent) / 404 (unknown) / 200 (valid exit)
  (check-equal? (action-result-status (default-carry-out s0 (action 'go #f #f (hasheq)))) 400)
  (check-equal? (action-result-status (default-carry-out s0 (action 'go 'vip #f (hasheq)))) 400)
  (check-equal? (action-result-status (default-carry-out s0 (action 'go 'mars #f (hasheq)))) 404)
  (define go-bar (default-carry-out s0 (action 'go 'west #f (hasheq))))
  (check-equal? (action-result-status go-bar) 200)
  (define s-bar (action-result-state go-bar))

  ;; take non-portable -> 409
  (define take-fixed (default-carry-out s-bar (action 'take 'bar-counter #f (hasheq))))
  (check-false (action-result-ok? take-fixed))
  (check-equal? (action-result-status take-fixed) 409)

  ;; talk -> 200 (person) / 404 (missing) / 422 (non-person or missing direct)
  (check-equal? (action-result-status (default-carry-out s-bar (action 'talk #f #f (hasheq)))) 422)
  (check-equal? (action-result-status (default-carry-out s-bar (action 'talk 'nobody #f (hasheq)))) 404)
  (check-equal? (action-result-status (default-carry-out s-bar (action 'talk 'house-ale #f (hasheq)))) 422)
  (define talk-lefty (default-carry-out s-bar (action 'talk 'lefty #f (hasheq))))
  (check-equal? (action-result-status talk-lefty) 200)
  (check-equal? (car (action-result-messages talk-lefty)) "What'll it be, pal?")

  ;; use -> 200 / 404
  (check-equal? (action-result-status (default-carry-out s-bar (action 'use 'ghost #f (hasheq)))) 404)
  (check-equal? (action-result-status (default-carry-out s-bar (action 'use 'house-ale #f (hasheq)))) 200)

  ;; create -> 201 / 422
  (check-equal? (action-result-status (default-carry-out s-bar (action 'create 'unknown-kind #f (hasheq)))) 422)
  (check-equal? (action-result-status (default-carry-out s-bar (action 'create 'drink #f (hasheq 'price "free")))) 422)
  (define cr-res (default-carry-out s-bar (action 'create 'drink #f (hasheq 'name "Soda" 'price 4))))
  (check-equal? (action-result-status cr-res) 201)
  (define s-created (action-result-state cr-res))

  ;; update -> 200 / 404 / 422
  (check-equal? (action-result-status (default-carry-out s-created (action 'update 'ghost #f (hasheq 'price 5)))) 404)
  (check-equal? (action-result-status (default-carry-out s-created (action 'update 'drink-1 #f (hasheq 'price "bad")))) 422)
  (define upd-res (default-carry-out s-created (action 'update 'drink-1 #f (hasheq 'price 7))))
  (check-equal? (action-result-status upd-res) 200)
  (check-equal? (hash-ref (thing-inst-properties (world-get-thing (action-result-state upd-res) 'drink-1)) 'price) 7)

  ;; delete -> 200 / 404
  (check-equal? (action-result-status (default-carry-out s-created (action 'delete 'ghost #f (hasheq)))) 404)
  (define del-res (default-carry-out (action-result-state upd-res) (action 'delete 'drink-1 #f (hasheq))))
  (check-equal? (action-result-status del-res) 200)
  (check-false (world-get-thing (action-result-state del-res) 'drink-1)))

;; ---------------------------------------------------------------------------
;; Conditions & Rule Matching
;; ---------------------------------------------------------------------------

(test-case "eval-condition and rule-matches-action? support all IR forms"
  (define s0 (make-initial-state (make-rulebook-test-spec)))
  (define act-go-vip (action 'go 'north #f (hasheq)))
  (define s-bar (world-set-current-room s0 'bar))
  (define s-inv (action-result-state (execute-action s0 (action 'take 'id-card #f (hasheq)))))

  (check-true (eval-condition s0 act-go-vip #t))
  (check-false (eval-condition s0 act-go-vip #f))
  (check-true (eval-condition s0 act-go-vip '(flag-is authenticated #f)))
  (check-true (eval-condition s0 act-go-vip '(flag-not authenticated)))
  (check-true (eval-condition s-bar act-go-vip '(in-room bar)))
  (check-true (eval-condition s-inv act-go-vip '(carrying id-card)))
  (check-true (eval-condition s-inv act-go-vip '(carrying badge)))
  (check-false (eval-condition s0 act-go-vip '(carrying id-card)))
  (check-true (eval-condition s-bar act-go-vip '(target-is vip)))
  (check-true (eval-condition s-bar (action 'examine 'house-ale #f (hasheq)) '(target-is-kind drink)))
  (check-true (eval-condition s-bar act-go-vip '(and (in-room bar) (or (flag-is authenticated #t) (not (flag-is authenticated #t))))))

  ;; rule-matches-action? for go uses resolve-exit-target and world-room
  (define vip-rule
    (rule-def 'vip-gate 'check 'go '(id vip) '(flag-not authenticated) '(refuse 401 "No.") 10))
  ;; From bar, 'north resolves to 'vip via exit
  (check-true (rule-matches-action? s-bar vip-rule (action 'go 'north #f (hasheq))))
  ;; Direct room id 'vip matches via (world-room spec 'vip)
  (check-true (rule-matches-action? s0 vip-rule (action 'go 'vip #f (hasheq))))
  ;; Once authenticated, condition is false so rule does not match
  (check-false (rule-matches-action? (world-set-flag s-bar 'authenticated #t)
                                     vip-rule
                                     (action 'go 'north #f (hasheq)))))

;; ---------------------------------------------------------------------------
;; 5-Phase Precedence & Zero Mutation on Refusal
;; ---------------------------------------------------------------------------

(test-case "5-phase pipeline respects descending priority and guarantees zero mutation on refusal"
  (define extra-rules
    (list
     ;; Priority 50 before rule mutates a flag (to verify rollback if check refuses)
     (rule-def 'before-trace 'before 'order '(kind drink)
               '(flag-is authenticated #f)
               '(set-flag pre-checked #t)
               50)
     ;; Priority 20 before rule overrides priority 10 before rule (401 -> 403)
     (rule-def 'strict-before 'before 'order '(kind drink)
               '(and (flag-not authenticated) (flag-is strict #t))
               '(refuse 403 "Strictly forbidden.")
               20)
     ;; Check rule that refuses if blocked flag is set
     (rule-def 'check-blocked 'check 'order '(kind drink)
               '(flag-is blocked #t)
               '(refuse 409 "Bar closed.")
               10)
     ;; Lower-priority instead rule (priority 1) should lose to priority 10
     (rule-def 'low-instead 'instead 'use '(id id-card)
               #t
               '(say "Low priority instead should not run.")
               1)
     ;; Report rule on use shouldn't run because Instead short-circuits
     (rule-def 'report-use-id 'report 'use '(id id-card)
               #t
               '(say "Report should be skipped by Instead.")
               10)))

  (define s0 (make-initial-state (make-rulebook-test-spec extra-rules)))

  ;; Refusal in Before guarantees zero mutation (even earlier before-trace flag is rolled back)
  (define ref1 (execute-action s0 (action 'order 'drink #f (hasheq 'name "Martini"))))
  (check-false (action-result-ok? ref1))
  (check-equal? (action-result-status ref1) 401)
  (check-equal? (action-result-messages ref1) '("Show some ID."))
  (check-equal? (action-result-state ref1) s0)
  (check-false (world-flag (action-result-state ref1) 'pre-checked))

  ;; Higher priority Before rule (20 > 10) fires first
  (define s-strict (world-set-flag s0 'strict #t))
  (define ref2 (execute-action s-strict (action 'order 'drink #f (hasheq 'name "Martini"))))
  (check-false (action-result-ok? ref2))
  (check-equal? (action-result-status ref2) 403)
  (check-equal? (action-result-messages ref2) '("Strictly forbidden."))
  (check-equal? (action-result-state ref2) s-strict)

  ;; Refusal in Check guarantees zero mutation
  (define s-blocked (world-set-flag (world-set-flag s0 'authenticated #t) 'blocked #t))
  (define ref3 (execute-action s-blocked (action 'order 'drink #f (hasheq 'name "Martini"))))
  (check-false (action-result-ok? ref3))
  (check-equal? (action-result-status ref3) 409)
  (check-equal? (action-result-state ref3) s-blocked)

  ;; Instead picks highest-priority matching rule and skips Carry out & Report
  (define use-res (execute-action s0 (action 'use 'id-card #f (hasheq))))
  (check-true (action-result-ok? use-res))
  (check-equal? (action-result-status use-res) 200)
  (check-true (world-flag (action-result-state use-res) 'authenticated))
  (check-equal? (action-result-messages use-res) '("You flash your ID card. Authenticated!"))

  ;; Carry out + Report both run when Instead does not match
  (define s-bar (world-set-current-room (action-result-state use-res) 'bar))
  (define ex-res (execute-action s-bar (action 'examine 'house-ale #f (hasheq))))
  (check-true (action-result-ok? ex-res))
  (check-equal? (length (action-result-messages ex-res)) 2)
  (check-equal? (cadr (action-result-messages ex-res)) "Schema verified: Drink."))

;; ---------------------------------------------------------------------------
;; create-entity + Tab Relation + Cascading Delete + HTTP Intent Dispatch
;; ---------------------------------------------------------------------------

(test-case "dispatch-http-intent enforces room-entry auth, CRUD, Tab relation, and cascade delete"
  (define s0 (make-initial-state (make-rulebook-test-spec)))

  ;; 1. Unauthenticated POST /bar/drinks -> Before rule refuses 401, zero mutation
  (define r-unauth (dispatch-http-intent s0 "POST" "/bar/drinks" (hasheq 'name "Gin Fizz")))
  (check-false (action-result-ok? r-unauth))
  (check-equal? (action-result-status r-unauth) 401)
  (check-equal? (action-result-messages r-unauth) '("Show some ID."))
  (check-equal? (action-result-state r-unauth) s0)

  ;; 2. Unauthenticated GET /vip -> Check rule on room-entry (http-route? #t) refuses 401
  (define r-vip-deny (dispatch-http-intent s0 "GET" "/vip"))
  (check-false (action-result-ok? r-vip-deny))
  (check-equal? (action-result-status r-vip-deny) 401)
  (check-equal? (action-result-state r-vip-deny) s0)

  ;; 3. Use ID card -> authenticated = #t
  (define s1 (action-result-state (execute-action s0 (action 'use 'id-card #f (hasheq)))))

  ;; 4. Authenticated GET /vip succeeds (200) and moves to vip
  (define r-vip-ok (dispatch-http-intent s1 "GET" "/vip"))
  (check-true (action-result-ok? r-vip-ok))
  (check-equal? (action-result-status r-vip-ok) 200)
  (check-equal? (world-state-current-room (action-result-state r-vip-ok)) 'vip)

  ;; 5. Authenticated POST /bar/drinks creates drink-1 & links Tab to Larry
  (define r-post (dispatch-http-intent s1 "POST" "/bar/drinks" (hasheq 'name "Gin Fizz" 'price 11)))
  (check-true (action-result-ok? r-post))
  (check-equal? (action-result-status r-post) 201)
  (define s2 (action-result-state r-post))
  (check-equal? (world-state-current-room s2) 'bar)
  (define created (world-get-thing s2 'drink-1))
  (check-not-false created)
  (check-equal? (thing-inst-name created) "Gin Fizz")
  (check-equal? (hash-ref (thing-inst-properties created) 'price) 11)
  (check-equal? (world-related-to s2 'tab 'larry) '(drink-1))
  ;; diffs include enter, create, and relate
  (check-equal? (map (lambda (d) (hash-ref d "type")) (action-result-diffs r-post))
                '("enter" "create" "relate"))

  ;; 6. GET /bar/drinks and GET /bar/drinks/drink-1
  (define r-list (dispatch-http-intent s2 "GET" "/bar/drinks"))
  (check-equal? (action-result-status r-list) 200)
  (check-true (str-contains? (car (action-result-messages r-list)) "Gin Fizz"))

  (define r-get1 (dispatch-http-intent s2 "GET" "/bar/drinks/drink-1"))
  (check-equal? (action-result-status r-get1) 200)
  (check-true (str-contains? (car (action-result-messages r-get1)) "Gin Fizz"))

  ;; 7. PUT & PATCH /bar/drinks/drink-1
  (define r-put (dispatch-http-intent s2 "PUT" "/bar/drinks/drink-1" (hasheq 'price 14)))
  (check-equal? (action-result-status r-put) 200)
  (define s3 (action-result-state r-put))
  (check-equal? (hash-ref (thing-inst-properties (world-get-thing s3 'drink-1)) 'price) 14)

  (define r-patch (dispatch-http-intent s3 "PATCH" "/bar/drinks/drink-1" (hasheq 'iced #f)))
  (check-equal? (action-result-status r-patch) 200)
  (define s4 (action-result-state r-patch))
  (check-equal? (hash-ref (thing-inst-properties (world-get-thing s4 'drink-1)) 'iced) #f)

  ;; 8. DELETE /bar/drinks/drink-1 deletes drink & cascades Tab relation
  (define r-del (dispatch-http-intent s4 "DELETE" "/bar/drinks/drink-1"))
  (check-true (action-result-ok? r-del))
  (check-equal? (action-result-status r-del) 200)
  (define s5 (action-result-state r-del))
  (check-false (world-get-thing s5 'drink-1))
  (check-equal? (world-related-to s5 'tab 'larry) '())

  ;; 9. Unknown room or wrong kind returns 404 with zero state mutation
  (define r-bad-room (dispatch-http-intent s5 "GET" "/nowhere"))
  (check-false (action-result-ok? r-bad-room))
  (check-equal? (action-result-status r-bad-room) 404)
  (check-equal? (action-result-state r-bad-room) s5)

  (define r-wrong-kind (dispatch-http-intent s5 "GET" "/bar/drinks/larry"))
  (check-false (action-result-ok? r-wrong-kind))
  (check-equal? (action-result-status r-wrong-kind) 404))

;; ---------------------------------------------------------------------------
;; PR 18: Sitemap Projection, Quick Travel, Update Validation & Search Rules
;; ---------------------------------------------------------------------------

(test-case "build-sitemap-data returns rooms, edges, entity counts, coordinates, and lock status"
  (define s0 (make-initial-state (make-rulebook-test-spec)))
  (define map0 (build-sitemap-data s0))

  (check-equal? (hash-ref map0 "title") "Lefty's CRUD Bar")
  (check-equal? (hash-ref map0 "currentRoom") "alley")
  (define rooms0 (hash-ref map0 "rooms"))
  (check-equal? (length rooms0) 3)

  (define (find-room-entry rs id-str)
    (let loop ([xs rs])
      (cond
        [(null? xs) #f]
        [(string=? (hash-ref (car xs) "id") id-str) (car xs)]
        [else (loop (cdr xs))])))

  (define r-alley (find-room-entry rooms0 "alley"))
  (define r-bar (find-room-entry rooms0 "bar"))
  (define r-vip (find-room-entry rooms0 "vip"))
  (check-not-false r-alley)
  (check-not-false r-bar)
  (check-not-false r-vip)

  (check-true (hash-ref r-alley "current"))
  (check-false (hash-ref r-bar "current"))
  (check-equal? (hash-ref r-alley "entityCount") 1)
  (check-equal? (hash-ref r-bar "entityCount") 4)
  (check-equal? (hash-ref r-vip "entityCount") 0)
  (check-false (hash-ref r-alley "locked"))
  (check-false (hash-ref r-alley "lockReason"))
  (check-true (hash-ref r-vip "locked"))
  (check-equal? (hash-ref r-vip "lockReason") "VIP lounge requires ID.")

  (for-each (lambda (r)
              (check-true (<= 20 (hash-ref r "x") 80))
              (check-true (<= 20 (hash-ref r "y") 80)))
            rooms0)
  (check-true (> (hash-ref r-alley "x") (hash-ref r-bar "x")))
  (check-true (< (hash-ref r-vip "y") (hash-ref r-bar "y")))

  (define edges0 (hash-ref map0 "edges"))
  (check-equal? (length edges0) 4)
  (check-true (and (member (hash "from" "bar" "to" "vip" "direction" "north") edges0) #t))

  ;; Once authenticated, VIP unlocks without mutating state
  (define s1 (world-set-flag s0 'authenticated #t))
  (define map1 (build-sitemap-data s1))
  (define r-vip1 (find-room-entry (hash-ref map1 "rooms") "vip"))
  (check-false (hash-ref r-vip1 "locked"))
  (check-false (hash-ref r-vip1 "lockReason")))

(test-case "travel enforces go Before/Check guards, supports bare sitemap, and avoids wildcard double-fire"
  (define wildcard-count 0)
  (define count-rule
    (rule-def 'count-any 'before '* 'any #t
              (lambda (st _act status msgs diffs)
                (set! wildcard-count (+ wildcard-count 1))
                (values #t status st msgs diffs))
              100))
  (define s0 (make-initial-state (make-rulebook-test-spec (list count-rule))))

  ;; Bare travel -> 200 sitemap summary, zero diffs (build-sitemap-data probes 3 rooms -> 1 + 3 = 4)
  (define bare-res (execute-action s0 (action 'travel #f #f (hasheq))))
  (check-true (action-result-ok? bare-res))
  (check-equal? (action-result-status bare-res) 200)
  (check-equal? (action-result-diffs bare-res) '())
  (check-true (str-contains? (car (action-result-messages bare-res)) "Leftys Bar (/bar)"))
  (check-equal? wildcard-count 4)

  ;; Unauthenticated travel to vip (by id and by route) -> 401 zero mutation
  (set! wildcard-count 0)
  (define deny-id (execute-action s0 (action 'travel 'vip #f (hasheq))))
  (check-false (action-result-ok? deny-id))
  (check-equal? (action-result-status deny-id) 401)
  (check-equal? (action-result-state deny-id) s0)
  (check-equal? wildcard-count 1)

  (define deny-route (execute-action s0 (action 'travel "/vip" #f (hasheq))))
  (check-false (action-result-ok? deny-route))
  (check-equal? (action-result-status deny-route) 401)

  ;; Authenticated travel directly from alley -> vip -> 200
  (define s1 (world-set-flag s0 'authenticated #t))
  (set! wildcard-count 0)
  (define ok-travel (execute-action s1 (action 'travel "/vip" #f (hasheq))))
  (check-true (action-result-ok? ok-travel))
  (check-equal? (action-result-status ok-travel) 200)
  (check-equal? (world-state-current-room (action-result-state ok-travel)) 'vip)
  (check-equal? (action-result-diffs ok-travel) (list (hash "type" "enter" "room" "vip")))
  (check-equal? wildcard-count 1)

  ;; Unknown destination -> 404
  (define miss-travel (execute-action s1 (action 'travel 'atlantis #f (hasheq))))
  (check-false (action-result-ok? miss-travel))
  (check-equal? (action-result-status miss-travel) 404))

(test-case "update supports off-room targets, name/desc/portable/roomId validation, and rejects unknown props"
  (define s0 (make-initial-state (make-rulebook-test-spec)))

  ;; Off-room update from 'alley targeting 'house-ale in 'bar succeeds
  (define off-res (execute-action s0 (action 'update 'house-ale #f (hasheq 'price 9))))
  (check-true (action-result-ok? off-res))
  (check-equal? (action-result-status off-res) 200)
  (check-equal? (hash-ref (thing-inst-properties (world-get-thing (action-result-state off-res) 'house-ale)) 'price) 9)

  ;; visible-only? #t blocks off-room update -> 404
  (define vis-only (execute-action s0 (action 'update 'house-ale #f (hasheq 'price 9 'visible-only? #t))))
  (check-false (action-result-ok? vis-only))
  (check-equal? (action-result-status vis-only) 404)

  ;; Empty or non-string 'name -> 422
  (check-equal? (action-result-status (execute-action s0 (action 'update 'house-ale #f (hasheq 'name "  ")))) 422)
  (check-equal? (action-result-status (execute-action s0 (action 'update 'house-ale #f (hasheq 'name 123)))) 422)

  ;; Name update on kind without 'name prop-def updates thing-inst-name without polluting properties
  (define badge-upd (execute-action s0 (action 'update 'id-card #f (hasheq 'name "Press Badge" 'description "Shiny pass." 'portable #f 'roomId "/bar"))))
  (check-true (action-result-ok? badge-upd))
  (define updated-card (world-get-thing (action-result-state badge-upd) 'id-card))
  (check-equal? (thing-inst-name updated-card) "Press Badge")
  (check-equal? (thing-inst-description updated-card) "Shiny pass.")
  (check-false (thing-inst-portable? updated-card))
  (check-equal? (thing-inst-room-id updated-card) 'bar)
  (check-false (hash-has-key? (thing-inst-properties updated-card) 'name))
  (check-equal? (action-result-diffs badge-upd)
                (list (hash "type" "update" "id" "id-card")
                      (hash "type" "move" "id" "id-card" "roomId" "bar")))

  ;; Invalid description / portable / roomId -> 422
  (check-equal? (action-result-status (execute-action s0 (action 'update 'id-card #f (hasheq 'description 42)))) 422)
  (check-equal? (action-result-status (execute-action s0 (action 'update 'id-card #f (hasheq 'portable "no")))) 422)
  (check-equal? (action-result-status (execute-action s0 (action 'update 'id-card #f (hasheq 'room-id 'nowhere)))) 422)

  ;; Unknown property rejected with 422, while existing undeclared prop on lefty does not block name update
  (define bad-prop (execute-action s0 (action 'update 'house-ale #f (hasheq 'bogus "x"))))
  (check-false (action-result-ok? bad-prop))
  (check-equal? (action-result-status bad-prop) 422)
  (check-true (str-contains? (car (action-result-messages bad-prop)) "Unknown property 'bogus'"))

  (define lefty-upd (execute-action s0 (action 'update 'lefty #f (hasheq 'name "Lefty Sr."))))
  (check-true (action-result-ok? lefty-upd))
  (check-equal? (thing-inst-name (world-get-thing (action-result-state lefty-upd) 'lefty)) "Lefty Sr."))

(test-case "unified reader compiles editing, searching, and traveling gerunds into working rulebooks"
  (define src
    (string-append
     "#lang lsl\n"
     "Title is \"Gerund Test\".\n"
     "A Post is a kind of thing.\n"
     "A Post has a text called title and a text called body.\n"
     "A Contact is a kind of thing.\n"
     "A Contact has a text called role.\n"
     "The Desk is a room at \"/desk\".\n"
     "The VIP Lounge is a room at \"/vip\".\n"
     "The VIP Lounge is east of The Desk.\n"
     "The Welcome Post is a Post in The Desk with title \"Hello\" and body \"Racket search\".\n"
     "Ada is a Contact in The Desk with role \"Architect\".\n"
     "The player starts in The Desk.\n"
     "Report editing a Post: say \"Post saved.\".\n"
     "Before searching a Contact: say \"Searching contacts.\".\n"
     "Check traveling to The VIP Lounge when the player is not authenticated: refuse 401 with \"VIP only.\".\n"))
  (define stx (read-syntax 'gerund-test (open-input-string src)))
  (define parent-ns (current-namespace))
  (define ns (make-base-namespace))
  (define spec
    (parameterize ([current-namespace ns])
      (namespace-attach-module parent-ns "../core/world.rkt")
      (eval stx)
      (dynamic-require ''lsl-world 'world-spec)))
  (define s0 (make-initial-state spec))

  (define rules (world-spec-rules spec))
  (check-equal? (map rule-def-verb rules) '(update search travel))

  (define upd-res (execute-action s0 (action 'update 'welcome-post #f (hasheq 'title "Hello v2"))))
  (check-true (action-result-ok? upd-res))
  (check-equal? (action-result-messages upd-res) '("Updated Welcome Post." "Post saved."))

  (define srch-res
    (execute-action (action-result-state upd-res)
                    (action 'search "Architect" #f (hasheq 'kind 'contact))))
  (check-true (action-result-ok? srch-res))
  (check-equal? (car (action-result-messages srch-res)) "Searching contacts.")
  (check-true (str-contains? (cadr (action-result-messages srch-res)) "Ada"))

  (define trav-deny (execute-action s0 (action 'travel 'vip-lounge #f (hasheq))))
  (check-false (action-result-ok? trav-deny))
  (check-equal? (action-result-status trav-deny) 401)
  (check-equal? (action-result-messages trav-deny) '("VIP only."))

  ;; build-sitemap-data reflects Check traveling to <Room> lock status
  (define gerund-map0 (build-sitemap-data s0))
  (define gerund-vip0
    (let loop ([rs (hash-ref gerund-map0 "rooms")])
      (cond
        [(null? rs) #f]
        [(string=? (hash-ref (car rs) "id") "vip-lounge") (car rs)]
        [else (loop (cdr rs))])))
  (check-not-false gerund-vip0)
  (check-true (hash-ref gerund-vip0 "locked"))
  (check-equal? (hash-ref gerund-vip0 "lockReason") "VIP only.")

  ;; "The VIP Lounge" string resolves on compiled #lang lsl spec where room-def-name is "VIP Lounge"
  (define trav-str-deny (execute-action s0 (action 'travel "The VIP Lounge" #f (hasheq))))
  (check-false (action-result-ok? trav-str-deny))
  (check-equal? (action-result-status trav-str-deny) 401)
  (check-equal? (action-result-messages trav-str-deny) '("VIP only."))

  (define s-auth (world-set-flag s0 'authenticated #t))
  (define gerund-map1 (build-sitemap-data s-auth))
  (define gerund-vip1
    (let loop ([rs (hash-ref gerund-map1 "rooms")])
      (cond
        [(null? rs) #f]
        [(string=? (hash-ref (car rs) "id") "vip-lounge") (car rs)]
        [else (loop (cdr rs))])))
  (check-false (hash-ref gerund-vip1 "locked"))
  (check-false (hash-ref gerund-vip1 "lockReason"))

  (define trav-str-ok (execute-action s-auth (action 'travel "The VIP Lounge" #f (hasheq))))
  (check-true (action-result-ok? trav-str-ok))
  (check-equal? (action-result-status trav-str-ok) 200)
  (check-equal? (world-state-current-room (action-result-state trav-str-ok)) 'vip-lounge))

(test-case "build-sitemap-data handles empty-rooms spec with current-room = #f"
  (define empty-spec (world-spec "Empty" "" '() '() '() '() '() #f (hasheq)))
  (define empty-map (build-sitemap-data (make-initial-state empty-spec)))
  (check-equal? (hash-ref empty-map "currentRoom") "")
  (check-equal? (hash-ref empty-map "rooms") '())
  (check-equal? (hash-ref empty-map "edges") '()))

(test-case "401 refusals automatically attach unlockHint and build-scene-data includes generic IR fields"
  (define spec (make-rulebook-test-spec))
  (define s0 (make-initial-state spec))
  (define scene (build-scene-data s0))
  (check-equal? (hash-ref scene "defaultMode") "adventure")
  (check-equal? (hash-ref scene "defaultScope") "room")
  (check-equal? (hash-ref scene "theme") "sci")
  (check-true (hash? (hash-ref scene "mapTheme")))
  (check-true (list? (hash-ref scene "ledgerSummary")))
  (check-true (list? (hash-ref scene "createKinds")))
  (define drink-ck
    (for/first ([ck (in-list (hash-ref scene "createKinds"))]
                #:when (equal? (hash-ref ck "kind") "drink"))
      ck))
  (check-not-false drink-ck)
  (check-equal? (hash-ref drink-ck "primaryVerb") "order")
  (check-equal? (hash-ref drink-ck "defaultRoomId") "bar")

  (define deny-order (execute-action s0 (action 'order 'drink #f (hasheq 'name "Gin Fizz"))))
  (check-false (action-result-ok? deny-order))
  (check-equal? (action-result-status deny-order) 401)
  (check-equal? (action-result-unlock-hint deny-order)
                (hash "thingId" "id-card" "name" "ID Card" "verb" "use"))

  (define deny-http (dispatch-http-intent s0 "GET" "/vip"))
  (check-false (action-result-ok? deny-http))
  (check-equal? (action-result-status deny-http) 401)
  (check-equal? (action-result-unlock-hint deny-http)
                (hash "thingId" "id-card" "name" "ID Card" "verb" "use")))

(test-case "build-sitemap-data and action/vocabulary scale cleanly to 1,500 rooms and 5,000 things"
  (define rooms-1500
    (for/list ([i (in-range 1 1501)])
      (room-def (string->symbol (format "r~a" i))
                (format "Room ~a" i)
                (format "/r-~a" i)
                ""
                ""
                (if (< i 1500)
                    (hasheq 'east (string->symbol (format "r~a" (+ i 1))))
                    (hasheq))
                (hasheq))))
  (define room-spec
    (world-spec "Rooms 1500" "" (list (kind-def 'thing #f '())) '() rooms-1500 '() '() 'r1 (hasheq)))
  (define smap (build-sitemap-data (make-initial-state room-spec)))
  (check-equal? (length (hash-ref smap "rooms")) 1500)
  (check-equal? (length (hash-ref smap "edges")) 1499)

  (define lobby (room-def 'lobby "Lobby" "/lobby" "" "" (hasheq) (hasheq)))
  (define things-5000
    (for/list ([i (in-range 1 5001)])
      (thing-inst (string->symbol (format "t~a" i))
                  'thing
                  (format "T~a" i)
                  'lobby
                  #f
                  (hasheq)
                  ""
                  #t)))
  (define thing-spec
    (world-spec "Things 5000" "" (list (kind-def 'thing #f '())) '() (list lobby) things-5000 '() 'lobby (hasheq)))
  (define st-5000 (make-initial-state thing-spec))
  (define vocab (valid-vocabulary st-5000))
  (check-equal? (length (hash-ref vocab 'visible-things)) 5000)
  (define parsed (parse-command st-5000 "examine T5000"))
  (check-true (parse-ok? parsed))
  (define look-res (execute-action st-5000 (action 'look #f #f (hasheq))))
  (check-true (action-result-ok? look-res))
  (check-equal? (length (hash-ref (action-result-scene look-res) "allThings")) 5000))
