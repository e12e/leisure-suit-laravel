#lang racket/base

(require rackunit
         "../core/world.rkt"
         "../core/lsl-compiler.rkt"
         "../lang/reader.rkt")

(define (compile-ok! src)
  (define res (compile-lsl-source src))
  (unless (lsl-compile-result-ok? res)
    (fail (format "Expected valid LSL compilation, got errors: ~s"
                  (lsl-compile-result-errors res))))
  (lsl-compile-result-spec res))

(define (compile-fail! src)
  (define res (compile-lsl-source src))
  (check-false (lsl-compile-result-ok? res))
  (check-true (pair? (lsl-compile-result-errors res)))
  (car (lsl-compile-result-errors res)))

(test-case "compiler skips comments and whitespace and preserves error line/col"
  (define err
    (compile-fail! "#lang lsl\n# a comment\nTitle is @invalid.\n"))
  (check-equal? (lsl-compile-error-line err) 3)
  (check-equal? (lsl-compile-error-column err) 10))

(test-case "sentence family 1: title, intro, and player start declarations"
  (define spec
    (compile-ok!
     (string-append
      "Title is \"Lefty's CRUD Bar\".\n"
      "Intro is \"Welcome to Lefty's.\".\n"
      "The Back Alley is a room at \"/alley\".\n"
      "The player starts in The Back Alley.\n"
      "The player starts not authenticated.\n"
      "The player starts sober.\n")))
  (check-equal? (world-spec-title spec) "Lefty's CRUD Bar")
  (check-equal? (world-spec-intro spec) "Welcome to Lefty's.")
  (check-equal? (world-spec-initial-room spec) 'back-alley)
  (check-false (hash-ref (world-spec-initial-flags spec) 'authenticated))
  (check-true (hash-ref (world-spec-initial-flags spec) 'sober)))

(test-case "sentence family 2: kinds and typed/required/unique properties"
  (define spec
    (compile-ok!
     (string-append
      "A Drink is a kind of thing.\n"
      "A WikiPage is a kind of content.\n"
      "A Drink has a text called name and a number called price and a boolean called iced.\n"
      "A WikiPage has a required unique slug called slug and a markdown called body.\n"
      "The Hall is a room at \"/hall\".\n")))
  (define drink-k (findf (lambda (k) (eq? (kind-def-name k) 'drink))
                         (world-spec-kinds spec)))
  (define wiki-k (findf (lambda (k) (eq? (kind-def-name k) 'wikipage))
                        (world-spec-kinds spec)))
  (check-equal? (kind-def-parent drink-k) 'thing)
  (check-equal? (kind-def-parent wiki-k) 'content)
  (check-equal? (length (kind-def-properties drink-k)) 3)
  (define slug-prop (car (kind-def-properties wiki-k)))
  (check-equal? (prop-def-name slug-prop) 'slug)
  (check-true (prop-type-required? (prop-def-type slug-prop)))
  (check-true (prop-type-unique? (prop-def-type slug-prop)))
  (check-equal? (prop-base-type (prop-def-type slug-prop)) 'slug))

(test-case "sentence family 3: relations and cardinalities"
  (define spec
    (compile-ok!
     (string-append
      "A Drink is a kind of thing.\n"
      "A Guest is a kind of person.\n"
      "Tab relates one Guest to various Drinks.\n"
      "Seat relates one Guest to one thing.\n"
      "Tags relates various things to various things.\n"
      "The Hall is a room at \"/hall\".\n")))
  (define rels (world-spec-relations spec))
  (check-equal? (length rels) 3)
  (check-equal? (relation-def-cardinality (car rels)) 'one-to-many)
  (check-equal? (relation-def-cardinality (cadr rels)) 'one-to-one)
  (check-equal? (relation-def-cardinality (caddr rels)) 'many-to-many))

(test-case "sentence family 4: rooms, exits, things, properties, and hotspot coordinates"
  (define spec
    (compile-ok!
     (string-append
      "A Drink is a kind of thing.\n"
      "A Drink has a text called name and a number called price and a boolean called iced.\n"
      "The Back Alley is a room at \"/alley\".\n"
      "Leftys Bar is a room at \"/bar\".\n"
      "The Void is a room.\n"
      "Leftys Bar is west of The Back Alley.\n"
      "east of Leftys Bar is The Back Alley.\n"
      "The description of The Back Alley is \"A damp alley.\".\n"
      "The backdrop of The Back Alley is \"alley.svg\".\n"
      "The ID Card is a thing in The Back Alley.\n"
      "The hotspot of The ID Card is at 72, 78 size 14 by 12.\n"
      "House Ale is a Drink in Leftys Bar with name \"House Ale\" and price 6 and iced false.\n"
      "The price of House Ale is 7.\n")))
  (define alley (findf (lambda (r) (eq? (room-def-id r) 'back-alley))
                       (world-spec-rooms spec)))
  (define void-room (findf (lambda (r) (eq? (room-def-id r) 'void))
                           (world-spec-rooms spec)))
  (check-equal? (room-def-route alley) "/alley")
  (check-equal? (room-def-route void-room) "/void")
  (check-equal? (room-def-description alley) "A damp alley.")
  (check-equal? (room-def-backdrop alley) "alley.svg")
  (check-equal? (hash-ref (room-def-exits alley) 'west) 'leftys-bar)
  (check-equal? (hash-ref (room-def-hotspots alley) 'id-card)
                (hotspot-def 72 78 14 12))
  (define ale (findf (lambda (t) (eq? (thing-inst-id t) 'house-ale))
                     (world-spec-initial-things spec)))
  (check-equal? (hash-ref (thing-inst-properties ale) 'price) 7)
  (check-equal? (hash-ref (thing-inst-properties ale) 'iced) #f))

(test-case "sentence family 5: rulebooks, HTTP status refusals, conditions, and effects"
  (define spec
    (compile-ok!
     (string-append
      "A Drink is a kind of thing.\n"
      "A Drink has a number called price.\n"
      "A Guest is a kind of person.\n"
      "Tab relates one Guest to various Drinks.\n"
      "The Back Alley is a room at \"/alley\".\n"
      "Leftys Bar is a room at \"/bar\".\n"
      "The VIP Lounge is a room at \"/vip\".\n"
      "The VIP Lounge is north of Leftys Bar.\n"
      "The ID Card is a thing in The Back Alley.\n"
      "The Scanner is a thing in Leftys Bar.\n"
      "Lefty is a Guest in Leftys Bar.\n"
      "Larry is a Guest in Leftys Bar.\n"
      "Before ordering a Drink when the player is not authenticated: refuse 401 with \"Show some ID.\".\n"
      "Check entering The VIP Lounge when player is not carrying The ID Card: refuse 401 with \"Need ID.\".\n"
      "Instead of talking to Lefty when the player is in Leftys Bar: say \"Lefty polishes a glass.\".\n"
      "Before taking Lefty: refuse with \"Lefty refuses.\".\n"
      "Carry out using The ID Card: set authenticated to true and say \"You flash your ID card.\".\n"
      "Carry out ordering a Drink: create a Drink on Tab and say \"Fresh pour.\".\n"
      "Carry out deleting a Drink: delete target and say \"Cleared.\".\n"
      "Report looking when player is authenticated and player is in Leftys Bar: say \"All clear.\".\n"
      "Before going north: say \"Heading north.\".\n"
      "Carry out using The ID Card on The Scanner: set scanned to true.\n")))
  (define rules (world-spec-rules spec))
  (check-equal? (length rules) 10)
  (check-equal? (rule-def-effect (car rules)) '(refuse 401 "Show some ID.")))

(test-case "syntax and lex error detection on invalid inputs"
  ;; Missing trailing dot
  (compile-fail! "Title is \"Missing Dot\"")
  ;; Missing colon in rule
  (compile-fail! "Before ordering a Drink say \"Oops\".")
  ;; Invalid hotspot syntax (missing size)
  (compile-fail! "The ID Card is a thing.\nThe hotspot of The ID Card is at 72, 78.")
  ;; Invalid refuse without 'with'
  (compile-fail! "Before ordering a Drink: refuse 401 \"Bad\".")
  ;; Invalid condition
  (compile-fail! "Before ordering a Drink when the moon is full: say \"No\".")
  ;; Unrecognized token / punctuation via reader raises exn:fail:syntax
  (check-exn exn:fail:syntax?
             (lambda () (read-syntax 'bad (open-input-string "Title is @invalid.")))))
