#lang racket/base

(require rackunit
         "../core/world.rkt")

(define (make-test-spec)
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
  (define seat-rel (relation-def 'seat 'guest 'thing 'one-to-one))
  (define fav-rel (relation-def 'favorite 'guest 'drink 'many-to-one))
  (define tag-rel (relation-def 'tags 'thing 'thing 'many-to-many))
  (define alley
    (room-def 'alley "The Back Alley" "/alley" "A damp alley." "alley.svg"
              (hasheq 'west 'bar)
              (hasheq 'id-card (hotspot-def 72 78 14 12))))
  (define bar
    (room-def 'bar "Leftys Bar" "/bar" "A dim mahogany bar." "bar.svg"
              (hasheq 'east 'alley)
              (hasheq)))
  (define larry
    (thing-inst 'larry 'guest "Larry" 'bar #f
                (hasheq 'name "Larry" 'vip #f) "A guest." #f))
  (define ale
    (thing-inst 'house-ale 'drink "House Ale" 'bar #f
                (hasheq 'name "House Ale" 'price 6 'iced #f) "Cold ale." #t))
  (define stool
    (thing-inst 'bar-stool 'thing "Bar Stool" 'bar #f
                (hasheq) "A tall stool." #t))
  (world-spec "Test World"
              "Welcome."
              (list thing-kd person-kd drink-kd guest-kd badge-kd)
              (list tab-rel seat-rel fav-rel tag-rel)
              (list alley bar)
              (list larry ale stool)
              '()
              'alley
              (hasheq 'authenticated #f)))

(test-case "kind inheritance and default portability"
  (define spec (make-test-spec))
  (check-true (world-kind-is-a? spec 'guest 'person))
  (check-true (world-kind-is-a? spec 'guest 'thing))
  (check-false (world-kind-is-a? spec 'drink 'person))
  (check-false (default-portable-for-kind? spec 'guest))
  (check-true (default-portable-for-kind? spec 'drink)))

(test-case "property validation and entity creation"
  (define s0 (make-initial-state (make-test-spec)))
  (define-values (bad err)
    (world-create-thing s0 #f 'drink "Bad Drink" 'bar #f (hasheq 'price "free") "" #t))
  (check-false bad)
  (check-equal? err "Property 'price' expects number.")

  (define-values (s1 d1)
    (world-create-thing s0 #f 'drink "Gin Fizz" 'bar #f (hasheq 'name "Gin Fizz") "" #t))
  (check-not-false s1)
  (check-equal? (thing-inst-id d1) 'drink-1)
  (check-equal? (hash-ref (thing-inst-properties d1) 'price) 8)
  (check-equal? (hash-ref (thing-inst-properties d1) 'iced) #t)

  (define-values (s2 d1-upd)
    (world-update-thing s1 'drink-1 (hasheq 'price 12) #f #f))
  (check-equal? (hash-ref (thing-inst-properties d1-upd) 'price) 12))

(test-case "relation cardinalities and cascading delete"
  (define s0 (make-initial-state (make-test-spec)))
  (define-values (s1 g2)
    (world-create-thing s0 'guest-2 'guest "Bob" 'bar #f (hasheq 'name "Bob") "" #f))
  (define-values (s2 d2)
    (world-create-thing s1 'drink-2 'drink "Cola" 'bar #f (hasheq 'name "Cola" 'price 3) "" #t))

  ;; one-to-many: larry -> house-ale ok; guest-2 -> house-ale rejected
  (define-values (s3 rerr1) (world-relate s2 'tab 'larry 'house-ale))
  (check-false rerr1)
  (define-values (bad-tab rerr2) (world-relate s3 'tab 'guest-2 'house-ale))
  (check-false bad-tab)
  (check-not-false rerr2)

  ;; one-to-one: larry -> bar-stool ok; larry -> house-ale? (wrong kind ok for thing, but source already used)
  (define-values (s4 _e1) (world-relate s3 'seat 'larry 'bar-stool))
  (define-values (bad-seat _e2) (world-relate s4 'seat 'larry 'drink-2))
  (check-false bad-seat)

  ;; many-to-one: larry -> house-ale ok; larry -> drink-2 rejected
  (define-values (s5 _e3) (world-relate s4 'favorite 'larry 'house-ale))
  (define-values (bad-fav _e4) (world-relate s5 'favorite 'larry 'drink-2))
  (check-false bad-fav)

  ;; many-to-many: multiple allowed
  (define-values (s6 _e5) (world-relate s5 'tags 'bar-stool 'house-ale))
  (define-values (s7 _e6) (world-relate s6 'tags 'bar-stool 'drink-2))
  (check-equal? (world-related-to s7 'tags 'bar-stool) '(house-ale drink-2))

  ;; cascade delete removes related pairs
  (define-values (s8 _del) (world-delete-thing s7 'house-ale))
  (check-false (world-get-thing s8 'house-ale))
  (check-equal? (world-related-to s8 'tab 'larry) '())
  (check-equal? (world-related-to s8 'tags 'bar-stool) '(drink-2)))

(test-case "portable serialization round-trip"
  (define spec (make-test-spec))
  (define s0 (make-initial-state spec))
  (define-values (s1 d1)
    (world-create-thing s0 #f 'drink "Martini" 'bar #f (hasheq 'name "Martini" 'price 11) "" #t))
  (define-values (s2 _err) (world-relate s1 'tab 'larry (thing-inst-id d1)))
  (define s3 (world-append-log (world-set-flag (world-set-current-room s2 'bar) 'authenticated #t) "ok"))
  (define data (world-state->data s3))
  (define restored (data->world-state spec data))
  (check-equal? (world-state-current-room restored) 'bar)
  (check-true (world-flag restored 'authenticated))
  (check-equal? (world-related-to restored 'tab 'larry) (list (thing-inst-id d1)))
  (check-equal? (world-state-log restored) '("ok")))

(test-case "world-spec, room-def, and thing-inst extended IR fields & compatibility"
  (define legacy-spec (make-test-spec))
  (check-equal? (world-spec-subtitle legacy-spec) "")
  (check-equal? (world-spec-default-mode legacy-spec) "adventure")
  (check-equal? (world-spec-default-scope legacy-spec) "room")
  (check-equal? (world-spec-theme legacy-spec) "sci")
  (check-equal? (world-spec-map-title legacy-spec) "")
  (check-equal? (world-spec-soundtrack legacy-spec) "")
  (check-equal? (world-spec-status-kinds legacy-spec) '())

  (define map-kd (kind-def 'map 'thing '()))
  (define ext-room
    (room-def 'alley "The Back Alley" "/alley" "A damp alley." "alley.svg"
              (hasheq 'west 'bar)
              (hasheq 'id-card (hotspot-def 72 78 14 12))
              "mach2-midnight"
              "Rain-slick brick alley in neon noir."
              (hasheq 'west (hotspot-def 3 32 11 46))))
  (check-equal? (room-def-soundtrack ext-room) "mach2-midnight")
  (check-equal? (room-def-visual-prompt ext-room) "Rain-slick brick alley in neon noir.")
  (check-equal? (hash-ref (room-def-exit-hotspots ext-room) 'west)
                (hotspot-def 3 32 11 46))

  (define ext-thing
    (thing-inst 'bar-map 'map "Bar Map" 'alley #f
                (hasheq) "Floorplan." #t "Hand-inked bar blueprint."))
  (check-equal? (thing-inst-visual-prompt ext-thing) "Hand-inked bar blueprint.")

  (define ext-spec
    (world-spec "Extended World"
                "Intro."
                (list (kind-def 'thing #f '()) map-kd)
                '()
                (list ext-room)
                (list ext-thing)
                '()
                'alley
                (hasheq 'authenticated #f)
                "Subtitle here"
                "browse"
                "all"
                "editorial"
                "Site Directory"
                "pina-colada-cove"
                '(thing map)))
  (check-equal? (world-spec-subtitle ext-spec) "Subtitle here")
  (check-equal? (world-spec-default-mode ext-spec) "browse")
  (check-equal? (world-spec-default-scope ext-spec) "all")
  (check-equal? (world-spec-theme ext-spec) "editorial")
  (check-equal? (world-spec-map-title ext-spec) "Site Directory")
  (check-equal? (world-spec-soundtrack ext-spec) "pina-colada-cove")
  (check-equal? (world-spec-status-kinds ext-spec) '(thing map))

  ;; visual-prompt preserved across update, move, and serialization round-trip
  (define s0 (make-initial-state ext-spec))
  (define-values (s1 _u) (world-update-thing s0 'bar-map (hasheq) "Updated Map" #f))
  (check-equal? (thing-inst-visual-prompt (world-get-thing s1 'bar-map))
                "Hand-inked bar blueprint.")
  (define s2 (world-move-thing s1 'bar-map #f 'player))
  (check-equal? (thing-inst-visual-prompt (world-get-thing s2 'bar-map))
                "Hand-inked bar blueprint.")
  (define restored (data->world-state ext-spec (world-state->data s2)))
  (check-equal? (thing-inst-visual-prompt (world-get-thing restored 'bar-map))
                "Hand-inked bar blueprint."))
