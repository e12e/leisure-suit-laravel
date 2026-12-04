#lang racket/base

(require rackunit
         db
         racket/file
         "../core/world.rkt"
         "../adapters/server/db.rkt")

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
              (list (prop-def 'code 'text "000")
                    (prop-def 'room-id 'text "ignored"))))
  (define tab-rel (relation-def 'tab 'guest 'drink 'one-to-many))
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
              (list tab-rel tag-rel)
              (list alley bar)
              (list larry ale stool)
              '()
              'alley
              (hasheq 'authenticated #f)))

(test-case "table name sanitization and reserved keyword safety"
  (check-equal? (kind->sql-table-name 'drink) "drinks")
  (check-equal? (kind->sql-table-name 'guest) "guests")
  (check-equal? (kind->sql-table-name 'bar-stool) "bar_stools")
  (check-equal? (kind->sql-table-name 'group) "kind_groups")
  (check-equal? (relation->sql-table-name 'tab) "tab_relations")
  (check-equal? (relation->sql-table-name 'on-tab) "on_tab_relations")
  (check-equal? (relation->sql-table-name 'lsl) "rel_lsl_relations"))

(test-case ":memory: migration, typed per-kind queries, join tables, and round-trip"
  (define spec (make-test-spec))
  (define conn (open-world-db ":memory:" spec))
  (dynamic-wind
    void
    (lambda ()
      (check-equal? (query-value conn "PRAGMA foreign_keys") 1)

      ;; Seeded initial state is reflected in typed tables.
      (check-equal?
       (query-rows conn "SELECT id, entity_name, name, price, iced FROM drinks ORDER BY id")
       (list (vector "house-ale" "House Ale" "House Ale" 6.0 0)))
      (check-equal?
       (query-rows conn "SELECT id, entity_name, name, vip FROM guests ORDER BY id")
       (list (vector "larry" "Larry" "Larry" 0)))

      ;; Mutate state, relate entities, save transactionally.
      (define s0 (load-world-state conn spec))
      (define-values (s1 d1)
        (world-create-thing s0 #f 'drink "Gin Fizz" 'bar 'player
                            (hasheq 'name "Gin Fizz" 'price 8 'iced #t)
                            "A fizzy gin cocktail." #t))
      (check-not-false s1)
      (define-values (s2 err1) (world-relate s1 'tab 'larry 'house-ale))
      (check-false err1)
      (define-values (s3 err2) (world-relate s2 'tab 'larry (thing-inst-id d1)))
      (check-false err2)
      (define s4
        (world-append-log
         (world-set-flag
          (world-set-current-room s3 'bar)
          'authenticated #t)
         "Ordered Gin Fizz."))

      (save-world-state! conn s4)

      ;; Query typed rows directly in drinks and guests.
      (check-equal?
       (query-rows conn "SELECT id, name, price, iced, owner_id FROM drinks ORDER BY id")
       (list (vector "drink-1" "Gin Fizz" 8.0 1 "player")
             (vector "house-ale" "House Ale" 6.0 0 sql-null)))

      ;; Query tab_relations joined with guests and drinks.
      (check-equal?
       (query-rows conn
                   "SELECT g.name, d.id, d.name, d.price
                    FROM tab_relations t
                    JOIN guests g ON g.id = t.from_id
                    JOIN drinks d ON d.id = t.to_id
                    ORDER BY d.id")
       (list (vector "Larry" "drink-1" "Gin Fizz" 8.0)
             (vector "Larry" "house-ale" "House Ale" 6.0)))

      ;; Full load-world-state round-trip fidelity.
      (define restored (load-world-state conn spec))
      (check-equal? restored s4)
      (check-equal? (world-state-current-room restored) 'bar)
      (check-true (world-flag restored 'authenticated))
      (check-equal? (world-state-next-id restored) 2)
      (check-equal? (world-state-log restored) '("Ordered Gin Fizz."))
      (check-equal? (world-related-to restored 'tab 'larry) '(house-ale drink-1))
      (check-equal? (thing-inst-owner-id (world-get-thing restored 'drink-1)) 'player)

      ;; Cascading delete when deleting a drink from lsl_entities.
      (query-exec conn "DELETE FROM lsl_entities WHERE id = 'house-ale'")
      (check-equal?
       (query-rows conn "SELECT id FROM drinks ORDER BY id")
       (list (vector "drink-1")))
      (check-equal?
       (query-rows conn "SELECT from_id, to_id FROM tab_relations ORDER BY to_id")
       (list (vector "larry" "drink-1")))
      (define after-delete (load-world-state conn spec))
      (check-false (world-get-thing after-delete 'house-ale))
      (check-equal? (world-related-to after-delete 'tab 'larry) '(drink-1))

      ;; reset-world-state! restores initial spec state across core and generated tables.
      (reset-world-state! conn spec)
      (define after-reset (load-world-state conn spec))
      (check-equal? after-reset (make-initial-state spec))
      (check-equal? (query-value conn "SELECT COUNT(*) FROM tab_relations") 0)
      (check-equal? (query-rows conn "SELECT id FROM drinks")
                    (list (vector "house-ale")))

      ;; #:fresh? drops and rebuilds tables cleanly.
      (migrate-world-db! conn spec #:fresh? #t)
      (check-equal? (query-value conn "SELECT COUNT(*) FROM lsl_meta") 0))
    (lambda ()
      (disconnect conn))))

(test-case "file-backed SQLite persistence across reopen"
  (define spec (make-test-spec))
  (define tmp-db (make-temporary-file "lsl-test-~a.sqlite"))
  (dynamic-wind
    void
    (lambda ()
      (define c1 (open-world-db tmp-db spec))
      (define s0 (load-world-state c1 spec))
      (define s1 (world-set-flag (world-set-current-room s0 'bar) 'authenticated #t))
      (save-world-state! c1 s1)
      (disconnect c1)

      (define c2 (open-world-db tmp-db spec))
      (define reloaded (load-world-state c2 spec))
      (disconnect c2)
      (check-equal? (world-state-current-room reloaded) 'bar)
      (check-true (world-flag reloaded 'authenticated)))
    (lambda ()
      (when (file-exists? tmp-db)
        (delete-file tmp-db)))))
