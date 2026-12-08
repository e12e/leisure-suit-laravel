#lang racket/base

(require rackunit
         "../core/world.rkt"
         "../core/actions.rkt"
         "../core/rulebooks.rkt"
         "../core/search.rkt"
         (prefix-in blog: "../examples/blog-wiki.lsl"))

;; ---------------------------------------------------------------------------
;; Search Test World Fixture
;; ---------------------------------------------------------------------------

(define (make-search-test-state)
  (define thing-kd (kind-def 'thing #f '()))
  (define person-kd (kind-def 'person 'thing '()))
  (define contact-kd
    (kind-def 'contact 'person
              (list (prop-def 'name 'text "")
                    (prop-def 'headline 'text "")
                    (prop-def 'vip 'boolean #f))))
  (define post-kd
    (kind-def 'post 'thing
              (list (prop-def 'title 'text "")
                    (prop-def 'body 'text "")
                    (prop-def 'published 'boolean #f))))
  (define drink-kd
    (kind-def 'drink 'thing
              (list (prop-def 'name 'text "")
                    (prop-def 'price 'number 8)
                    (prop-def 'iced 'boolean #t))))
  (define badge-kd
    (kind-def 'badge 'thing
              (list (prop-def 'code 'text "000"))))

  (define lobby
    (room-def 'lobby "Networking Lobby" "/lobby" "A bright foyer with a rolodex terminal." "lobby.svg"
              (hasheq 'east 'posts-desk 'north 'bar)
              (hasheq)))
  (define posts-desk
    (room-def 'posts-desk "Posts Desk" "/posts" "Editorial desk for writing articles." "posts.svg"
              (hasheq 'west 'lobby)
              (hasheq)))
  (define bar
    (room-def 'bar "Leftys Bar" "/bar" "A dim mahogany bar." "bar.svg"
              (hasheq 'south 'lobby)
              (hasheq)))

  ;; Carried item (room-id = #f, owner-id = 'player)
  (define id-card
    (thing-inst 'id-card 'badge "ID Card" #f 'player
                (hasheq 'code "777") "Laminated press pass." #t))

  ;; Post using 'title prop fallback + long body for snippet testing
  (define post-welcome
    (thing-inst 'post-welcome 'post "Welcome Slug" 'posts-desk #f
                (hasheq 'title "Hello v2"
                        'body "This long engineering note explains how deterministic racket full-text search indexes properties across worlds without regex."
                        'published #t)
                "Editorial intro article."
                #f))
  (define post-racket-only
    (thing-inst 'post-racket-only 'post "Racket Notes" 'posts-desk #f
                (hasheq 'title "Racket Notes"
                        'body "Short guide to Racket modules."
                        'published #f)
                "Draft notes."
                #f))

  ;; Contacts (subkind of person)
  (define ada
    (thing-inst 'ada-vance 'contact "Ada Vance" 'lobby #f
                (hasheq 'name "Ada Vance"
                        'headline "Systems Architect at Paren Labs"
                        'vip #t)
                "Compiler hacker."
                #f))

  ;; Drinks for numeric / boolean prop & weight comparison
  (define house-ale
    (thing-inst 'house-ale 'drink "House Ale" 'bar #f
                (hasheq 'name "House Ale" 'price 42 'iced #f)
                "Copper ale with a compiler emblem coaster."
                #t))
  (define soda-a
    (thing-inst 'alpha-soda 'drink "Fizz Water" 'bar #f
                (hasheq 'name "Fizz Water" 'price 4 'iced #t)
                "Sparkling citrus beverage."
                #t))
  (define soda-b
    (thing-inst 'beta-soda 'drink "Spark Water" 'bar #f
                (hasheq 'name "Spark Water" 'price 4 'iced #t)
                "Sparkling citrus beverage."
                #t))

  (define spec
    (world-spec "Search Test World"
                "Welcome."
                (list thing-kd person-kd contact-kd post-kd drink-kd badge-kd)
                '()
                (list lobby posts-desk bar)
                (list id-card post-welcome post-racket-only ada house-ale soda-a soda-b)
                '()
                'lobby
                (hasheq)))
  (make-initial-state spec))

;; ---------------------------------------------------------------------------
;; Core Search Tests
;; ---------------------------------------------------------------------------

(test-case "search-world handles empty, whitespace, #f, and unmatched queries"
  (define s0 (make-search-test-state))
  (check-equal? (search-world s0 "") '())
  (check-equal? (search-world s0 "   \t\n  ") '())
  (check-equal? (search-world s0 #f) '())
  (check-equal? (search-world s0 "nonexistent-xyzzy") '()))

(test-case "search-world enforces AND matching, case insensitivity, and 'title prop fallback"
  (define s0 (make-search-test-state))

  (define hits (search-world s0 "racket full-text"))
  (check-equal? (length hits) 1)
  (define hit (car hits))
  (check-equal? (search-hit-id hit) 'post-welcome)
  (check-equal? (search-hit-kind hit) 'post)
  (check-equal? (search-hit-title hit) "Hello v2")
  (check-equal? (search-hit-room-id hit) 'posts-desk)
  (check-true (> (search-hit-score hit) 0.0))
  (check-true (str-contains? (str-downcase (search-hit-snippet hit)) "racket full-text"))
  (check-true (str-contains? (search-hit-snippet hit) "..."))

  ;; Case-insensitive match produces identical hit
  (define hits-upper (search-world s0 "RACKET FULL-TEXT"))
  (check-equal? hits-upper hits))

(test-case "search-world ranks title > id > kind > room > props > description"
  (define thing-kd (kind-def 'thing #f '()))
  (define alpha-kd
    (kind-def 'alpha 'thing (list (prop-def 'note 'text ""))))
  (define r-alpha (room-def 'alpha "Alpha Room" "/alpha" "A room." "a.svg" (hasheq) (hasheq)))
  (define r-other (room-def 'other "Other Room" "/other" "A room." "o.svg" (hasheq) (hasheq)))

  (define t-title (thing-inst 'z1 'thing "Signal" 'other #f (hasheq) "" #t))
  (define t-id (thing-inst 'signal 'thing "Unrelated" 'other #f (hasheq) "" #t))
  (define t-kind (thing-inst 'z2 'alpha "Unrelated" 'other #f (hasheq) "" #t))
  (define t-room (thing-inst 'z3 'thing "Unrelated" 'alpha #f (hasheq) "" #t))
  (define t-prop (thing-inst 'z4 'thing "Unrelated" 'other #f (hasheq 'note "signal") "" #t))
  (define t-desc (thing-inst 'z5 'thing "Unrelated" 'other #f (hasheq) "Contains signal." #t))

  ;; Exact title vs id vs prop vs desc for "signal"
  (define spec
    (world-spec "Weight Test" ""
                (list thing-kd alpha-kd) '()
                (list r-alpha r-other)
                (list t-desc t-prop t-title t-id)
                '() 'other (hasheq)))
  (define st (make-initial-state spec))
  (define res (search-world st "signal"))
  (check-equal? (map search-hit-id res) '(z1 signal z4 z5))

  ;; Exact kind vs room for "alpha"
  (define spec2
    (world-spec "Weight Test 2" ""
                (list thing-kd alpha-kd) '()
                (list r-alpha r-other)
                (list t-room t-kind)
                '() 'other (hasheq)))
  (define st2 (make-initial-state spec2))
  (define res2 (search-world st2 "alpha"))
  (check-equal? (map search-hit-id res2) '(z2 z3)))

(test-case "search-world searches numbers, booleans, room routes, and inventory (#f)"
  (define s0 (make-search-test-state))

  ;; Numeric property
  (define num-hits (search-world s0 "42"))
  (check-equal? (map search-hit-id num-hits) '(house-ale))

  ;; Boolean property ("true" matches #t on post-welcome, ada-vance, soda-a, soda-b)
  (define bool-hits (search-world s0 "true"))
  (check-not-false (member 'ada-vance (map search-hit-id bool-hits)))

  ;; Inventory items have room-id = #f and match "inventory"
  (define inv-hits (search-world s0 "inventory"))
  (check-equal? (length inv-hits) 1)
  (check-equal? (search-hit-id (car inv-hits)) 'id-card)
  (check-false (search-hit-room-id (car inv-hits)))

  ;; Room route match
  (define route-hits (search-world s0 "/posts"))
  (check-equal? (length route-hits) 2))

(test-case "search-world supports kind filtering, inheritance, and plural kind names"
  (define s0 (make-search-test-state))

  ;; "compiler" appears in ada-vance (description, contact -> person) and house-ale (description, drink)
  (define all-comp (search-world s0 "compiler"))
  (check-equal? (length all-comp) 2)

  (check-equal? (map search-hit-id (search-world s0 "compiler" 'contact)) '(ada-vance))
  (check-equal? (map search-hit-id (search-world s0 "compiler" 'person)) '(ada-vance))
  (check-equal? (map search-hit-id (search-world s0 "compiler" "contacts")) '(ada-vance))
  (check-equal? (map search-hit-id (search-world s0 "compiler" 'drink)) '(house-ale))
  (check-equal? (search-world s0 "compiler" 'post) '()))

(test-case "search-world breaks equal-score ties deterministically by id ascending"
  (define s0 (make-search-test-state))
  (define ties (search-world s0 "Sparkling citrus"))
  (check-equal? (map search-hit-id ties) '(alpha-soda beta-soda)))

(test-case "execute-action 'search returns 200 with formatted results or 400 on blank query"
  (define s0 (make-search-test-state))

  (define blank-res (execute-action s0 (action 'search "   " #f (hasheq))))
  (check-false (action-result-ok? blank-res))
  (check-equal? (action-result-status blank-res) 400)

  (define hit-res (execute-action s0 (action 'search "racket full-text" #f (hasheq))))
  (check-true (action-result-ok? hit-res))
  (check-equal? (action-result-status hit-res) 200)
  (check-equal? (action-result-diffs hit-res) '())
  (check-true (str-contains? (car (action-result-messages hit-res)) "Hello v2"))

  ;; Optional kind filter via payload
  (define filtered-res
    (execute-action s0 (action 'search "compiler" #f (hasheq 'kind 'drink))))
  (check-true (action-result-ok? filtered-res))
  (check-true (str-contains? (car (action-result-messages filtered-res)) "House Ale"))
  (check-false (str-contains? (car (action-result-messages filtered-res)) "Ada Vance"))

  ;; Structured results array on action-result
  (define res-list (action-result-results hit-res))
  (check-true (list? res-list))
  (check-equal? (length res-list) 1)
  (define r0 (car res-list))
  (check-equal? (hash-ref r0 "id") "post-welcome")
  (check-equal? (hash-ref r0 "kind") "post")
  (check-equal? (hash-ref r0 "title") "Hello v2")
  (check-equal? (hash-ref r0 "slug") "post-welcome")
  (check-equal? (hash-ref r0 "roomId") "posts-desk")
  (check-true (str-contains? (str-downcase (hash-ref r0 "snippet")) "racket full-text"))
  (check-false (hash-ref r0 "isContent"))

  ;; Inventory item returns roomId = #f in structured results
  (define inv-res (execute-action s0 (action 'search "inventory" #f (hasheq))))
  (check-true (action-result-ok? inv-res))
  (define inv-items (action-result-results inv-res))
  (check-equal? (length inv-items) 1)
  (check-equal? (hash-ref (car inv-items) "id") "id-card")
  (check-false (hash-ref (car inv-items) "roomId")))

(test-case "search-world scales cleanly to 5,000 things in a single room"
  (define thing-kd (kind-def 'thing #f '()))
  (define lobby (room-def 'lobby "Lobby" "/lobby" "Main room." "" (hasheq) (hasheq)))
  (define things
    (for/list ([i (in-range 1 5001)])
      (thing-inst (string->symbol (format "t~a" i))
                  'thing
                  (format "T~a" i)
                  'lobby
                  #f
                  (hasheq)
                  ""
                  #t)))
  (define spec
    (world-spec "Scale 5000" "" (list thing-kd) '() (list lobby) things '() 'lobby (hasheq)))
  (define st (make-initial-state spec))
  (define exact-hits (search-world st "T5000"))
  (check-equal? (length exact-hits) 1)
  (check-equal? (search-hit-id (car exact-hits)) 't5000)
  (define broad-hits (search-world st "T"))
  (check-equal? (length broad-hits) 5000))

(test-case "search-world strips markdown sigils in body snippets (blog-wiki packaging and >200-char body)"
  (define blog-state (blog:make-world-state))
  (define blog-hits (search-world blog-state "packaging"))
  (check-true (>= (length blog-hits) 1))
  (define blog-snip (search-hit-snippet (car blog-hits)))
  (check-true (str-contains? (str-downcase blog-snip) "packaging"))
  (for ([sigil (in-list '("**" "[[" "]]" "`" "##" "~~"))])
    (check-false (str-contains? blog-snip sigil)
                 (format "Blog snippet leaked sigil ~a: ~a" sigil blog-snip)))

  (define thing-kd (kind-def 'thing #f '()))
  (define page-kd
    (kind-def 'page 'thing
              (list (prop-def 'title 'text "")
                    (prop-def 'body 'text ""))))
  (define desk (room-def 'desk "Desk" "/desk" "Editorial desk." "" (hasheq) (hasheq)))
  (define padding (make-string 210 #\a))
  (define md-body
    (string-append
     "## Intro Heading\n\n"
     padding "\n\n"
     "> quote intro\n\n"
     "```racket\n(define hidden-fence-sigil **not-prose**)\n```\n\n"
     "See **bold packaging** and `inline code`, [[wasm-bundle-roadmap|WASM Bundle Roadmap]], "
     "![diagram alt](https://example.org/d.png), and ~~deprecated old~~."))
  (define md-page
    (thing-inst 'md-page 'page "Markdown Page" 'desk #f
                (hasheq 'title "Markdown Page" 'body md-body)
                "Markdown page." #f))
  (define spec
    (world-spec "Markdown Search" "" (list thing-kd page-kd) '() (list desk) (list md-page) '() 'desk (hasheq)))
  (define st (make-initial-state spec))
  (define hits (search-world st "packaging"))
  (check-equal? (length hits) 1)
  (define snip (search-hit-snippet (car hits)))
  (check-true (str-contains? (str-downcase snip) "bold packaging"))
  (check-false (str-contains? snip "hidden-fence-sigil"))
  (for ([sigil (in-list '("**" "[[" "]]" "`" "##" "~~"))])
    (check-false (str-contains? snip sigil)
                 (format "Body snippet leaked sigil ~a: ~a" sigil snip))))

(test-case "search-world prefers title > role > name > thing-inst-name for hit titles"
  (define thing-kd (kind-def 'thing #f '()))
  (define exp-kd
    (kind-def 'experience 'thing
              (list (prop-def 'role 'text "")
                    (prop-def 'skills 'text ""))))
  (define contact-kd
    (kind-def 'contact 'thing
              (list (prop-def 'name 'text "")
                    (prop-def 'role 'text "")
                    (prop-def 'title 'text ""))))
  (define desk (room-def 'desk "Desk" "/desk" "Desk." "" (hasheq) (hasheq)))
  (define exp1
    (thing-inst 'experience-2 'experience "experience-2" 'desk #f
                (hasheq 'role "Staff Compiler Engineer" 'skills "Racket")
                "Compiler work." #f))
  (define c-title
    (thing-inst 'c-title 'contact "Internal Slug" 'desk #f
                (hasheq 'title "Principal Architect" 'role "Architect" 'name "Ada")
                "Racket systems." #f))
  (define c-name
    (thing-inst 'c-name 'contact "Slug Name" 'desk #f
                (hasheq 'name "Grace Hopper" 'role "" 'title "")
                "Racket pioneer." #f))
  (define plain
    (thing-inst 'plain-1 'thing "Plain Display" 'desk #f
                (hasheq) "Racket plain." #t))
  (define spec
    (world-spec "Title Precedence" ""
                (list thing-kd exp-kd contact-kd) '()
                (list desk) (list exp1 c-title c-name plain) '() 'desk (hasheq)))
  (define st (make-initial-state spec))
  (define hits (search-world st "Racket"))
  (define by-id
    (for/hash ([h (in-list hits)])
      (values (search-hit-id h) (search-hit-title h))))
  (check-equal? (hash-ref by-id 'experience-2) "Staff Compiler Engineer")
  (check-equal? (hash-ref by-id 'c-title) "Principal Architect")
  (check-equal? (hash-ref by-id 'c-name) "Grace Hopper")
  (check-equal? (hash-ref by-id 'plain-1) "Plain Display"))
