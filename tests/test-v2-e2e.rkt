#lang racket/base

(require rackunit
         db
         json
         net/url
         racket/file
         racket/path
         racket/port
         racket/promise
         racket/runtime-path
         racket/string
         web-server/http
         "../core/world.rkt"
         "../core/actions.rkt"
         "../core/rulebooks.rkt"
         "../core/parser.rkt"
         "../core/search.rkt"
         "../adapters/server/db.rkt"
         "../adapters/server/http.rkt"
         "../adapters/server/main.rkt"
         "../adapters/cli/artisan.rkt")

(define-runtime-path repo-root "..")
(define-runtime-path real-web-dir "../adapters/browser/web")

(define (example-path filename)
  (path->string (build-path repo-root "examples" filename)))

(define (make-test-request method-str path-str [json-body #f])
  (define body-bytes
    (cond
      [(not json-body) #f]
      [(bytes? json-body) json-body]
      [(string? json-body) (string->bytes/utf-8 json-body)]
      [else (jsexpr->bytes json-body)]))
  (define headers
    (if body-bytes
        (list (make-header #"Content-Type" #"application/json"))
        '()))
  (make-request (string->bytes/utf-8 method-str)
                (string->url path-str)
                headers
                (delay '())
                body-bytes
                "127.0.0.1"
                8080
                "127.0.0.1"))

(define (response-body-bytes resp)
  (define out (open-output-bytes))
  ((response-output resp) out)
  (get-output-bytes out))

(define (response-json resp)
  (bytes->jsexpr (response-body-bytes resp)))

(define (find-created-id diffs)
  (for/first ([d (in-list diffs)]
              #:when (equal? (hash-ref d 'type #f) "create"))
    (hash-ref d 'id #f)))

(define (find-room-node sitemap-jsexpr room-id-str)
  (for/first ([r (in-list (hash-ref sitemap-jsexpr 'rooms '()))]
              #:when (equal? (hash-ref r 'id #f) room-id-str))
    r))

(define (with-temp-sqlite prefix proc)
  (define tmp-db (path->string (make-temporary-file (string-append prefix "~a.sqlite"))))
  (dynamic-wind
    void
    (lambda () (proc tmp-db))
    (lambda ()
      (when (file-exists? tmp-db)
        (delete-file tmp-db)))))

;; ---------------------------------------------------------------------------
;; 1. World 1: Lefty's CRUD Bar Cross-Stack Journey
;; ---------------------------------------------------------------------------

(test-case "E2E World 1 (leftys-crud-bar): CLI, FTS5, HTTP + static v2 assets, synonyms, travel guard, update, reset"
  (define bar-path (example-path "leftys-crud-bar.lsl"))
  (define bar-spec (load-world-spec bar-path))
  (check-true (world-spec? bar-spec))

  ;; Direct core/ rulebook + search + sitemap verification on initial state
  (define s0 (make-initial-state bar-spec))
  (define sitemap0 (build-sitemap-data s0))
  (check-equal? (hash-ref sitemap0 "currentRoom") "back-alley")
  (define denied-travel
    (execute-action s0 (action 'travel 'vip-lounge #f (hasheq 'http-route? #t))))
  (check-false (action-result-ok? denied-travel))
  (check-equal? (action-result-status denied-travel) 401)
  (check-true (>= (length (search-world s0 "bourbon" 'drink)) 1))

  ;; CLI route:list
  (define out-routes (open-output-string))
  (define err-routes (open-output-string))
  (check-equal? (run-artisan (list "--world" bar-path "route:list") #:out out-routes #:err err-routes) 0)
  (check-equal? (get-output-string err-routes) "")
  (check-true (string-contains? (get-output-string out-routes) "/vip"))

  (with-temp-sqlite
   "lsl-e2e-bar-"
   (lambda (tmp-db)
     ;; CLI migrate --fresh
     (define out-mig (open-output-string))
     (define err-mig (open-output-string))
     (check-equal?
      (run-artisan (list "--world" bar-path "migrate" "--db" tmp-db "--fresh")
                   #:out out-mig
                   #:err err-mig)
      0)
     (check-equal? (get-output-string err-mig) "")
     (check-true (string-contains? (get-output-string out-mig) "seeded initial state"))

     (define conn (open-world-db tmp-db bar-spec))
     (dynamic-wind
       void
       (lambda ()
         (check-true (fts5-available? conn))
         (define handler (make-lsl-handler bar-spec conn #:static-dir real-web-dir))

         ;; Static v2 assets & MIME types + path traversal guard
         (define r-idx (handler (make-test-request "GET" "/")))
         (check-equal? (response-code r-idx) 200)
         (check-equal? (response-mime r-idx) #"text/html; charset=utf-8")

         (define r-man (handler (make-test-request "GET" "/assets/manifest.json")))
         (check-equal? (response-code r-man) 200)
         (check-equal? (response-mime r-man) #"application/json; charset=utf-8")
         (check-true (hash? (response-json r-man)))

         (for ([webp-path (in-list '("/assets/alley-plate.webp"
                                     "/assets/bar-plate.webp"
                                     "/assets/vip-plate.webp"))])
           (define r (handler (make-test-request "GET" webp-path)))
           (check-equal? (response-code r) 200)
           (check-equal? (response-mime r) #"image/webp"))

         (for ([png-path (in-list '("/assets/bar-fg.png"
                                    "/assets/vip-fg.png"
                                    "/assets/larry-sheet.png"))])
           (define r (handler (make-test-request "GET" png-path)))
           (check-equal? (response-code r) 200)
           (check-equal? (response-mime r) #"image/png"))

         (define r-svg (handler (make-test-request "GET" "/assets/alley.svg")))
         (check-equal? (response-code r-svg) 200)
         (check-equal? (response-mime r-svg) #"image/svg+xml")

         (define r-trav (handler (make-test-request "GET" "/assets/../app.js")))
         (check-equal? (response-code r-trav) 403)

         ;; Initial sitemap
         (define r-map0 (handler (make-test-request "GET" "/api/sitemap")))
         (check-equal? (response-code r-map0) 200)
         (define j-map0 (response-json r-map0))
         (check-equal? (hash-ref j-map0 'currentRoom) "back-alley")
         (check-true (hash-ref (find-room-node j-map0 "vip-lounge") 'locked))
         (check-equal? (hash-ref (find-room-node j-map0 "back-alley") 'entityCount) 7)

         ;; Synonyms: grab bar map -> inventory (roomId null in JSON search hit)
         (define r-grab (handler (make-test-request "POST" "/api/action" (hasheq 'command "grab the bar map"))))
         (check-equal? (response-code r-grab) 200)
         (check-true (hash-ref (response-json r-grab) 'ok))

         (define r-srch-map (handler (make-test-request "GET" "/api/search?q=bar%20map")))
         (check-equal? (response-code r-srch-map) 200)
         (define map-hit (car (hash-ref (response-json r-srch-map) 'hits)))
         (check-equal? (hash-ref map-hit 'id) "bar-map")
         (check-equal? (hash-ref map-hit 'roomId) #f)

         ;; Unauthenticated quick-travel 401 guard cannot be bypassed
         (define r-fast-denied
           (handler (make-test-request "POST" "/api/action" (hasheq 'command "fast travel to /vip"))))
         (check-equal? (response-code r-fast-denied) 401)
         (check-equal? (hash-ref (hash-ref (hash-ref (response-json r-fast-denied) 'scene) 'room) 'id)
                       "back-alley")

         ;; Synonyms: get -> walk -> talk -> flash
         (check-equal?
          (response-code (handler (make-test-request "POST" "/api/action" (hasheq 'command "get id card"))))
          200)
         (check-equal?
          (response-code (handler (make-test-request "POST" "/api/action" (hasheq 'command "walk west"))))
          200)
         (define r-talk-unauth
           (handler (make-test-request "POST" "/api/action" (hasheq 'command "talk to lefty"))))
         (check-equal? (response-code r-talk-unauth) 200)
         (check-true (string-contains? (car (hash-ref (response-json r-talk-unauth) 'messages)) "No ID"))

         (define r-flash
           (handler (make-test-request "POST" "/api/action" (hasheq 'command "flash id card"))))
         (check-equal? (response-code r-flash) 200)
         (check-true (hash-ref (hash-ref (hash-ref (response-json r-flash) 'scene) 'flags) 'authenticated))

         ;; Sitemap now shows leftys-bar and unlocked vip-lounge
         (define r-map1 (handler (make-test-request "GET" "/api/sitemap")))
         (define j-map1 (response-json r-map1))
         (check-equal? (hash-ref j-map1 'currentRoom) "leftys-bar")
         (check-false (hash-ref (find-room-node j-map1 "vip-lounge") 'locked))

         ;; Order Drink -> SQLite typed + relation tables -> edit via NL -> FTS5 search
         (define r-order
           (handler (make-test-request "POST" "/bar/drinks"
                                       (hasheq 'name "Scorpion Bowl" 'price 14))))
         (check-equal? (response-code r-order) 201)
         (define drink-id (find-created-id (hash-ref (response-json r-order) 'diffs)))
         (check-not-false drink-id)
         (check-equal? (query-value conn "SELECT COUNT(*) FROM drinks WHERE id = ?" drink-id) 1)
         (check-equal? (query-value conn "SELECT COUNT(*) FROM tab_relations WHERE to_id = ?" drink-id) 1)

         (define r-edit
           (handler (make-test-request "POST" "/api/action"
                                       (hasheq 'command (format "edit ~a price 16" drink-id)))))
         (check-equal? (response-code r-edit) 200)

         (define r-srch-price (handler (make-test-request "GET" "/api/search?q=16&kind=drink")))
         (check-equal? (response-code r-srch-price) 200)
         (check-equal? (map (lambda (h) (hash-ref h 'id)) (hash-ref (response-json r-srch-price) 'hits))
                       (list drink-id))

         (define r-srch-name (handler (make-test-request "GET" "/api/search?q=Scorpion")))
         (check-equal? (hash-ref (response-json r-srch-name) 'count) 1)

         ;; Quick-travel warp /vip + FTS5 search
         (define r-warp (handler (make-test-request "POST" "/api/action" (hasheq 'command "warp /vip"))))
         (check-equal? (response-code r-warp) 200)
         (check-equal? (hash-ref (hash-ref (hash-ref (response-json r-warp) 'scene) 'room) 'id)
                       "vip-lounge")

         (define r-bourbon (handler (make-test-request "GET" "/api/search?q=bourbon&kind=drink")))
         (check-equal? (response-code r-bourbon) 200)
         (check-equal? (hash-ref (car (hash-ref (response-json r-bourbon) 'hits)) 'id)
                       "reserve-bourbon")

         ;; Delete cascades tab_relations + removes FTS5 hit
         (define r-del
           (handler (make-test-request "DELETE" (string-append "/bar/drinks/" drink-id))))
         (check-equal? (response-code r-del) 200)
         (check-equal? (query-value conn "SELECT COUNT(*) FROM tab_relations WHERE to_id = ?" drink-id) 0)
         (check-equal? (hash-ref (response-json (handler (make-test-request "GET" "/api/search?q=Scorpion")))
                                 'count)
                       0)

         ;; Reset restores initial world state
         (define r-reset (handler (make-test-request "POST" "/api/reset" (hasheq))))
         (check-equal? (response-code r-reset) 200)
         (define j-reset (response-json r-reset))
         (check-equal? (hash-ref (hash-ref (hash-ref j-reset 'scene) 'room) 'id) "back-alley")
         (check-false (hash-ref (hash-ref (hash-ref j-reset 'scene) 'flags) 'authenticated))
         (define r-map-reset (handler (make-test-request "GET" "/api/sitemap")))
         (check-equal? (hash-ref (find-room-node (response-json r-map-reset) "back-alley") 'entityCount) 7))
       (lambda ()
         (disconnect conn))))))

;; ---------------------------------------------------------------------------
;; 2. World 2: Blog & Wiki Editorial Lifecycle & Search
;; ---------------------------------------------------------------------------

(test-case "E2E World 2 (blog-wiki): auth 401 guards, Table-of-Contents, publish/update, FTS5 + infix search"
  (define blog-spec (load-world-spec (example-path "blog-wiki.lsl")))
  (define conn (open-world-db ":memory:" blog-spec))
  (dynamic-wind
    void
    (lambda ()
      (define handler (make-lsl-handler blog-spec conn #:static-dir real-web-dir))

      (define r-plate (handler (make-test-request "GET" "/assets/blog-plate.webp")))
      (check-equal? (response-code r-plate) 200)
      (check-equal? (response-mime r-plate) #"image/webp")

      (define initial-count (query-value conn "SELECT COUNT(*) FROM lsl_entities"))
      (check-equal? initial-count 10)

      ;; Unauthenticated 401 guards across NL, travel, and REST
      (check-equal?
       (response-code (handler (make-test-request "POST" "/api/action" (hasheq 'command "goto /drafts"))))
       401)
      (check-equal? (response-code (handler (make-test-request "GET" "/drafts"))) 401)
      (check-equal?
       (response-code (handler (make-test-request "POST" "/site/posts" (hasheq 'title "Denied"))))
       401)
      (check-equal?
       (response-code (handler (make-test-request "POST" "/wiki/wikipages" (hasheq 'title "Denied"))))
       401)
      (check-equal?
       (response-code (handler (make-test-request "DELETE" "/site/posts/racket-dispatch")))
       401)
      (check-equal? (query-value conn "SELECT COUNT(*) FROM lsl_entities") initial-count)

      ;; Sitemap locked state and The Table-of-Contents
      (define j-map0 (response-json (handler (make-test-request "GET" "/api/sitemap"))))
      (check-true (hash-ref (find-room-node j-map0 "drafts-archive") 'locked))

      (define r-toc
        (handler (make-test-request "POST" "/api/action" (hasheq 'command "use table of contents"))))
      (check-equal? (response-code r-toc) 200)
      (define toc-msg (car (hash-ref (response-json r-toc) 'messages)))
      (check-true (string-contains? toc-msg "/site"))
      (check-true (string-contains? toc-msg "/wiki"))
      (check-true (string-contains? toc-msg "/drafts"))

      ;; Authenticate via synonym commands (snag / activate)
      (check-equal?
       (response-code (handler (make-test-request "POST" "/api/action" (hasheq 'command "snag author badge"))))
       200)
      (check-equal?
       (response-code (handler (make-test-request "POST" "/api/action" (hasheq 'command "activate author badge"))))
       200)

      (define j-map1 (response-json (handler (make-test-request "GET" "/api/sitemap"))))
      (check-false (hash-ref (find-room-node j-map1 "drafts-archive") 'locked))

      ;; Create unpublished Post -> update published + title -> FTS5 + infix search
      (define r-create
        (handler (make-test-request "POST" "/site/posts"
                                    (hasheq 'title "Edge Worker Notes"
                                            'slug "edge-worker-notes"
                                            'body "Passkey auth on D1."
                                            'published #f))))
      (check-equal? (response-code r-create) 201)
      (define post-id (find-created-id (hash-ref (response-json r-create) 'diffs)))
      (check-not-false post-id)

      (define r-put
        (handler (make-test-request "PUT" (string-append "/site/posts/" post-id)
                                    (hasheq 'published #t))))
      (check-equal? (response-code r-put) 200)

      (define r-nl-edit
        (handler (make-test-request "POST" "/api/action"
                                    (hasheq 'command (format "edit ~a title \"Published Edge Notes\"" post-id)))))
      (check-equal? (response-code r-nl-edit) 200)

      (define r-srch-pub (handler (make-test-request "GET" "/api/search?q=Published%20Edge&kind=post")))
      (check-equal? (response-code r-srch-pub) 200)
      (define j-srch-pub (response-json r-srch-pub))
      (check-equal? (hash-ref j-srch-pub 'count) 1)
      (check-equal? (hash-ref (car (hash-ref j-srch-pub 'hits)) 'id) post-id)

      ;; Infix search ("Script" inside "RacketScript") merges via core/search
      (define r-infix (handler (make-test-request "GET" "/api/search?q=Script")))
      (check-equal? (response-code r-infix) 200)
      (check-true (>= (hash-ref (response-json r-infix) 'count) 1))

      ;; Quick travel to drafts-archive & inspect unpublished draft
      (define r-travel-drafts
        (handler (make-test-request "POST" "/api/action" (hasheq 'command "travel drafts archive"))))
      (check-equal? (response-code r-travel-drafts) 200)
      (check-equal? (hash-ref (hash-ref (hash-ref (response-json r-travel-drafts) 'scene) 'room) 'id)
                    "drafts-archive")

      (define r-exam-draft
        (handler (make-test-request "GET" "/drafts/posts/wasm-roadmap-draft")))
      (check-equal? (response-code r-exam-draft) 200)

      ;; WikiPage create + delete and Post delete + FTS5 cleanup
      (define r-create-wiki
        (handler (make-test-request "POST" "/wiki/wikipages"
                                    (hasheq 'title "Release Checklist"
                                            'slug "release-checklist"
                                            'body "Verify all worlds."
                                            'published #t))))
      (check-equal? (response-code r-create-wiki) 201)
      (define wiki-id (find-created-id (hash-ref (response-json r-create-wiki) 'diffs)))
      (check-equal?
       (response-code (handler (make-test-request "DELETE" (string-append "/wiki/wikipages/" wiki-id))))
       200)

      (check-equal?
       (response-code (handler (make-test-request "DELETE" (string-append "/site/posts/" post-id))))
       200)
      (check-equal?
       (hash-ref (response-json (handler (make-test-request "GET" "/api/search?q=Published%20Edge"))) 'count)
       0))
    (lambda ()
      (disconnect conn))))

;; ---------------------------------------------------------------------------
;; 3. World 3: Tiny LinkedIn Cross-Room CRUD, Relations, Inheritance & CLI Parity
;; ---------------------------------------------------------------------------

(test-case "E2E World 3 (tiny-linkedin): Rolodex/CV CRUD, relations, kind inheritance, off-room update, CLI/HTTP shared FTS5"
  (define li-path (example-path "tiny-linkedin.lsl"))
  (define li-spec (load-world-spec li-path))

  (with-temp-sqlite
   "lsl-e2e-li-"
   (lambda (tmp-db)
     ;; Migrate temp DB via artisan --world
     (define out-mig (open-output-string))
     (define err-mig (open-output-string))
     (check-equal?
      (run-artisan (list "--world" li-path "migrate" "--db" tmp-db "--fresh")
                   #:out out-mig
                   #:err err-mig)
      0)
     (check-equal? (get-output-string err-mig) "")

     (define conn (open-world-db tmp-db li-spec))
     (dynamic-wind
       void
       (lambda ()
         (define handler (make-lsl-handler li-spec conn #:static-dir real-web-dir))

         (define r-plate (handler (make-test-request "GET" "/assets/linkedin-plate.webp")))
         (check-equal? (response-code r-plate) 200)
         (check-equal? (response-mime r-plate) #"image/webp")

         ;; All 3 rooms unlocked
         (define j-map0 (response-json (handler (make-test-request "GET" "/api/sitemap"))))
         (check-equal? (hash-ref j-map0 'currentRoom) "networking-lobby")
         (for ([room-id (in-list '("networking-lobby" "contact-rolodex" "cv-studio"))])
           (check-false (hash-ref (find-room-node j-map0 room-id) 'locked)))

         ;; Use Yellow Pages
         (define r-yp (handler (make-test-request "POST" "/api/action" (hasheq 'command "use yellow pages"))))
         (check-equal? (response-code r-yp) 200)
         (check-true (string-contains? (car (hash-ref (response-json r-yp) 'messages)) "/rolodex"))

         ;; Create Contact + Experience and link connection + endorsement relations
         (define r-c
           (handler (make-test-request "POST" "/rolodex/contacts"
                                       (hasheq 'name "Ada Lovelace"
                                               'headline "Analytical Engine Architect"
                                               'company "Lovelace Studio"
                                               'website "https://ada.example.org"
                                               'email "ada@lovelace.example.org"))))
         (check-equal? (response-code r-c) 201)
         (define contact-id-str (find-created-id (hash-ref (response-json r-c) 'diffs)))
         (define contact-id (string->symbol contact-id-str))

         (define r-e
           (handler (make-test-request "POST" "/cv/experiences"
                                       (hasheq 'role "Compiler Architect"
                                               'company "Lovelace Studio"
                                               'years 8
                                               'skills "Racket, SQLite, FTS5"))))
         (check-equal? (response-code r-e) 201)
         (define exp-id-str (find-created-id (hash-ref (response-json r-e) 'diffs)))
         (define exp-id (string->symbol exp-id-str))

         (define st-loaded (load-world-state conn li-spec))
         (define-values (st-rel1 err1) (world-relate st-loaded 'connection 'grace-hopper contact-id))
         (check-false err1)
         (define-values (st-rel2 err2) (world-relate st-rel1 'endorsement contact-id exp-id))
         (check-false err2)
         (save-world-state! conn st-rel2)
         (check-equal? (query-value conn "SELECT COUNT(*) FROM connection_relations WHERE to_id = ?" contact-id-str) 1)
         (check-equal? (query-value conn "SELECT COUNT(*) FROM endorsement_relations WHERE from_id = ?" contact-id-str) 1)

         ;; Kind inheritance search: kind=person finds Contact
         (define r-inh (handler (make-test-request "GET" "/api/search?q=Lovelace&kind=person")))
         (check-equal? (response-code r-inh) 200)
         (define inh-ids (map (lambda (h) (hash-ref h 'id)) (hash-ref (response-json r-inh) 'hits)))
         (check-not-false (member contact-id-str inh-ids))

         ;; Off-room NL update from networking-lobby/cv-studio on elena-vance in contact-rolodex
         (define r-offroom
           (handler (make-test-request "POST" "/api/action"
                                       (hasheq 'command "edit elena-vance headline \"Principal SQLite Architect\""))))
         (check-equal? (response-code r-offroom) 200)

         (define r-elena (handler (make-test-request "GET" "/api/search?q=Principal&kind=contact")))
         (check-equal? (response-code r-elena) 200)
         (check-equal? (map (lambda (h) (hash-ref h 'id)) (hash-ref (response-json r-elena) 'hits))
                       '("elena-vance"))

         ;; artisan --world tinker --db <tmp-db> shares persisted FTS5 state
         (define out-tink (open-output-string))
         (define err-tink (open-output-string))
         (check-equal?
          (run-artisan (list "--world" li-path "tinker" "--db" tmp-db "--eval" "search SQLite")
                       #:out out-tink
                       #:err err-tink)
          0)
         (check-equal? (get-output-string err-tink) "")
         (define tink-out (get-output-string out-tink))
         (check-true (string-contains? tink-out "[200]"))
         (check-true (string-contains? tink-out "Elena Vance"))
         (check-true (string-contains? tink-out "Principal SQLite Architect"))
         (check-true (string-contains? tink-out "Core Storage Engineer"))

         ;; Delete Contact cascades relation rows + FTS5 cleanup, then fast travel to /cv
         (define r-del-c
           (handler (make-test-request "DELETE" (string-append "/rolodex/contacts/" contact-id-str))))
         (check-equal? (response-code r-del-c) 200)
         (check-equal? (query-value conn "SELECT COUNT(*) FROM connection_relations WHERE to_id = ?" contact-id-str) 0)
         (check-equal? (query-value conn "SELECT COUNT(*) FROM endorsement_relations WHERE from_id = ?" contact-id-str) 0)
         (check-equal?
          (hash-ref (response-json (handler (make-test-request "GET" "/api/search?q=Lovelace&kind=contact")))
                    'count)
          0)

         (define r-cv
           (handler (make-test-request "POST" "/api/action" (hasheq 'command "fast travel to /cv"))))
         (check-equal? (response-code r-cv) 200)
         (check-equal? (hash-ref (hash-ref (hash-ref (response-json r-cv) 'scene) 'room) 'id)
                       "cv-studio"))
       (lambda ()
         (disconnect conn))))))

;; ---------------------------------------------------------------------------
;; 4. Cross-World Manifest Alignment, Sitemap Geometry & Error Contracts
;; ---------------------------------------------------------------------------

(test-case "E2E Cross-World: manifest.json plates match all 3 .lsl specs, sitemap geometry valid, and 400/404/405/422 contracts hold"
  (define manifest-jsexpr
    (bytes->jsexpr (file->bytes (build-path real-web-dir "assets" "manifest.json"))))
  (define aliases (hash-ref manifest-jsexpr 'backdropAliases))
  (define rooms-manifest (hash-ref manifest-jsexpr 'rooms))

  (for ([fname (in-list '("leftys-crud-bar.lsl" "blog-wiki.lsl" "tiny-linkedin.lsl"))])
    (define spec (load-world-spec (example-path fname)))
    (define st (make-initial-state spec))
    (define sitemap (build-sitemap-data st))
    (define s-rooms (hash-ref sitemap "rooms"))
    (define s-edges (hash-ref sitemap "edges"))
    (define expected-rooms (if (string=? fname "leftys-crud-bar.lsl") 4 3))
    (define expected-edges (if (string=? fname "leftys-crud-bar.lsl") 6 4))
    (check-equal? (length s-rooms) expected-rooms)
    (check-equal? (length s-edges) expected-edges)
    (for ([rnode (in-list s-rooms)])
      (define x (hash-ref rnode "x"))
      (define y (hash-ref rnode "y"))
      (check-true (and (<= 20 x) (<= x 80)))
      (check-true (and (<= 20 y) (<= y 80))))

    ;; Every room backdrop in the .lsl world resolves through manifest.json to an existing .webp plate
    (for ([rdef (in-list (world-rooms-list spec))])
      (define backdrop (room-def-backdrop rdef))
      (define alias-key
        (hash-ref aliases (string->symbol backdrop) #f))
      (check-not-false alias-key (format "Missing backdropAlias for ~a in ~a" backdrop fname))
      (define room-entry (hash-ref rooms-manifest (string->symbol alias-key) #f))
      (check-not-false room-entry (format "Missing manifest rooms entry ~a" alias-key))
      (define webp-rel (hash-ref (hash-ref room-entry 'plate) 'webp))
      (define trimmed-rel (string-trim webp-rel "./" #:right? #f))
      (check-true (file-exists? (build-path real-web-dir trimmed-rel))
                  (format "Missing .webp asset on disk: ~a" trimmed-rel))))

  ;; Error contracts (400, 404, 405, 422) leave world state unchanged
  (define li-spec (load-world-spec (example-path "tiny-linkedin.lsl")))
  (define conn (open-world-db ":memory:" li-spec))
  (dynamic-wind
    void
    (lambda ()
      (define handler (make-lsl-handler li-spec conn))
      (define before-room (world-state-current-room (load-world-state conn li-spec)))
      (define before-years
        (hash-ref (thing-inst-properties (world-get-thing (load-world-state conn li-spec) 'compiler-lead))
                  'years))

      (check-equal? (response-code (handler (make-test-request "GET" "/api/search"))) 400)
      (check-equal?
       (response-code (handler (make-test-request "POST" "/api/action" (hasheq 'command "frobulate widget"))))
       400)
      ;; Default enforce WAF blocks unlisted routes with 403; shadow mode reaches router 404
      (check-equal? (response-code (handler (make-test-request "GET" "/nowhere"))) 403)
      (define shadow-handler (make-lsl-handler li-spec conn #:waf-mode "shadow"))
      (check-equal? (response-code (shadow-handler (make-test-request "GET" "/nowhere"))) 404)
      (check-equal? (response-code (handler (make-test-request "POST" "/lobby" (hasheq)))) 405)
      (check-equal?
       (response-code (handler (make-test-request "PUT" "/cv/experiences/compiler-lead"
                                                  (hasheq 'years "not-a-number"))))
       422)

      (define after-state (load-world-state conn li-spec))
      (check-equal? (world-state-current-room after-state) before-room)
      (check-equal? (hash-ref (thing-inst-properties (world-get-thing after-state 'compiler-lead)) 'years)
                    before-years))
    (lambda ()
      (disconnect conn))))
