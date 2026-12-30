#lang racket/base

(require rackunit
         db
         json
         net/url
         net/http-client
         racket/file
         racket/path
         racket/port
         racket/promise
         racket/runtime-path
         racket/string
         racket/tcp
         web-server/http
         "../core/world.rkt"
         "../core/search.rkt"
         "../adapters/server/db.rkt"
         "../adapters/server/http.rkt"
         "../adapters/server/main.rkt"
         "../adapters/cli/artisan.rkt")

(define-runtime-path repo-root "..")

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

(define (remove-duplicates-sym xs)
  (let loop ([rest xs] [seen '()] [acc '()])
    (cond
      [(null? rest) (reverse acc)]
      [(memq (car rest) seen) (loop (cdr rest) seen acc)]
      [else (loop (cdr rest) (cons (car rest) seen) (cons (car rest) acc))])))

(define (list->set-like xs)
  (sort (map symbol->string (remove-duplicates-sym xs)) string<=?))

(test-case "load-world-spec loads all three examples and rejects missing or invalid files"
  (define bar-spec (load-world-spec "examples/leftys-crud-bar.lsl"))
  (define blog-spec (load-world-spec "examples/blog-wiki.lsl"))
  (define li-spec (load-world-spec "examples/tiny-linkedin.lsl"))

  (check-true (world-spec? bar-spec))
  (check-equal? (world-spec-title bar-spec) "Lefty's CRUD Bar")
  (check-true (world-spec? blog-spec))
  (check-equal? (world-spec-title blog-spec) "LSL Blog & Wiki")
  (check-true (world-spec? li-spec))
  (check-equal? (world-spec-title li-spec) "Tiny LinkedIn")

  ;; Absolute path also works
  (define abs-blog
    (load-world-spec (path->string (build-path repo-root "examples" "blog-wiki.lsl"))))
  (check-equal? (world-spec-title abs-blog) "LSL Blog & Wiki")

  ;; Missing file, directory, and module without world-spec raise exn:fail:user
  (check-exn exn:fail:user?
             (lambda () (load-world-spec "examples/missing-world.lsl")))
  (check-exn exn:fail:user?
             (lambda () (load-world-spec "examples")))
  (check-exn exn:fail:user?
             (lambda () (load-world-spec "core/world.rkt")))

  ;; run-server accepts #:spec keyword without binding a socket
  (define-values (_req-kws opt-kws) (procedure-keywords run-server))
  (check-not-false (memq '#:spec opt-kws)))

(test-case "SQLite lsl_search_fts DDL, FTS5 MATCH, LIKE parity, and CRUD sync on blog-wiki.lsl"
  (define blog-spec (load-world-spec "examples/blog-wiki.lsl"))
  (define conn (open-world-db ":memory:" blog-spec))
  (dynamic-wind
    void
    (lambda ()
      (check-true (fts5-available? conn))
      (define ddl
        (query-value conn "SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'lsl_search_fts'"))
      (check-true (string-contains? (string-downcase ddl) "fts5"))
      (check-equal? (query-value conn "SELECT COUNT(*) FROM lsl_search_fts") 10)

      ;; Direct FTS5 query returns title from props['title] ("Hello Racket World")
      (define hello-hits (search-world-db conn blog-spec "Hello Racket"))
      (check-equal? (map search-hit-id hello-hits) '(racket-dispatch))
      (check-equal? (search-hit-title (car hello-hits)) "Hello Racket World")
      (check-equal? (search-hit-room-id (car hello-hits)) 'editorial-desk)

      ;; Kind filter on WikiPage vs Post
      (check-equal? (map search-hit-id (search-world-db conn blog-spec "routing" 'wikipage))
                    '(routing-guide))
      (check-equal? (search-world-db conn blog-spec "routing" 'post) '())

      ;; Direct FTS5 MATCH with punctuation / route queries and LIKE fallback parity
      (define site-fts (search-world-db conn blog-spec "/site"))
      (define site-like (search-world-db conn blog-spec "/site" #f #:force-like? #t))
      (check-true (> (length site-fts) 0))
      (check-equal? (list->set-like (map search-hit-id site-fts))
                    (list->set-like (map search-hit-id site-like)))

      ;; HTTP handler: /api/sitemap, auth, POST/PUT/DELETE syncing FTS5, and infix/route fallback
      (define handler (make-lsl-handler blog-spec conn))

      (define r-map0 (handler (make-test-request "GET" "/api/sitemap")))
      (check-equal? (response-code r-map0) 200)
      (define j-map0 (response-json r-map0))
      (check-equal? (hash-ref j-map0 'title) "LSL Blog & Wiki")
      (check-equal? (hash-ref j-map0 'currentRoom) "editorial-desk")
      (define drafts0 (for/first ([r (in-list (hash-ref j-map0 'rooms))]
                                  #:when (equal? (hash-ref r 'id) "drafts-archive"))
                        r))
      (check-true (hash-ref drafts0 'locked))

      ;; Unlock via author badge
      (handler (make-test-request "POST" "/api/action" (hasheq 'command "take author badge")))
      (handler (make-test-request "POST" "/api/action" (hasheq 'command "use author badge")))

      (define r-map1 (handler (make-test-request "GET" "/api/sitemap")))
      (define drafts1 (for/first ([r (in-list (hash-ref (response-json r-map1) 'rooms))]
                                  #:when (equal? (hash-ref r 'id) "drafts-archive"))
                        r))
      (check-false (hash-ref drafts1 'locked))

      ;; Create, update, search (including infix fallback), and delete a Post
      (define r-post
        (handler (make-test-request "POST" "/site/posts"
                                    (hasheq 'title "Full-Text Infix Guide"
                                            'slug "full-text-infix"
                                            'body "Portable RacketScript indexing guide."))))
      (check-equal? (response-code r-post) 201)
      (define post-id (find-created-id (hash-ref (response-json r-post) 'diffs)))
      (check-not-false post-id)

      (define r-search1 (handler (make-test-request "GET" "/api/search?q=Infix&kind=post")))
      (check-equal? (response-code r-search1) 200)
      (check-equal? (hash-ref (response-json r-search1) 'count) 1)

      ;; Update changes indexed title/body in FTS5
      (define r-put
        (handler (make-test-request "PUT" (string-append "/site/posts/" post-id)
                                    (hasheq 'title "Updated FTS5 Dispatch"
                                            'body "Now covering full-text SQLite FTS5 tokens."))))
      (check-equal? (response-code r-put) 200)

      (define r-search2 (handler (make-test-request "GET" "/api/search?q=full-text")))
      (check-equal? (response-code r-search2) 200)
      (define j-search2 (response-json r-search2))
      (check-equal? (hash-ref j-search2 'count) 1)
      (check-equal? (hash-ref (car (hash-ref j-search2 'hits)) 'title) "Updated FTS5 Dispatch")

      ;; Route query /drafts hits drafts-archive post via /api/search
      (define r-route (handler (make-test-request "GET" "/api/search?q=%2Fdrafts")))
      (check-equal? (response-code r-route) 200)
      (check-true (>= (hash-ref (response-json r-route) 'count) 1))

      ;; Infix fallback via core/search when FTS5 prefix does not match mid-word ("Script" in "RacketScript")
      (define r-infix (handler (make-test-request "GET" "/api/search?q=Script")))
      (check-equal? (response-code r-infix) 200)
      (check-true (>= (hash-ref (response-json r-infix) 'count) 1))

      ;; Delete removes from FTS5
      (define r-del (handler (make-test-request "DELETE" (string-append "/site/posts/" post-id))))
      (check-equal? (response-code r-del) 200)
      (define r-search3 (handler (make-test-request "GET" "/api/search?q=Updated%20FTS5")))
      (check-equal? (hash-ref (response-json r-search3) 'count) 0))
    (lambda ()
      (disconnect conn))))

(test-case "tiny-linkedin.lsl FTS5, /api/search, /api/sitemap, and artisan --world CLI lifecycle"
  (define li-spec (load-world-spec "examples/tiny-linkedin.lsl"))
  (define tmp-db (path->string (make-temporary-file "lsl-pr19-li-~a.sqlite")))
  (dynamic-wind
    void
    (lambda ()
      ;; artisan --world migrate --fresh + tinker --eval + route:list
      (define out-mig (open-output-string))
      (define err-mig (open-output-string))
      (check-equal?
       (run-artisan (list "--world" "examples/tiny-linkedin.lsl" "migrate" "--db" tmp-db "--fresh")
                    #:out out-mig
                    #:err err-mig)
       0)
      (check-equal? (get-output-string err-mig) "")
      (check-true (string-contains? (get-output-string out-mig) "seeded initial state"))

      ;; tinker --eval creates a new Experience in CV Studio and persists into FTS5
      (define out-tink (open-output-string))
      (define err-tink (open-output-string))
      (check-equal?
       (run-artisan (list "--world" "examples/tiny-linkedin.lsl" "tinker" "--db" tmp-db "--eval" "travel cv-studio")
                    #:out out-tink
                    #:err err-tink)
       0)
      (check-equal? (get-output-string err-tink) "")
      (check-true (string-contains? (get-output-string out-tink) "[200]"))

      (define conn (open-world-db tmp-db li-spec))
      (dynamic-wind
        void
        (lambda ()
          (define handler (make-lsl-handler li-spec conn))

          ;; Sitemap reflects tinker's persisted room transition (cv-studio)
          (define r-map (handler (make-test-request "GET" "/api/sitemap")))
          (check-equal? (response-code r-map) 200)
          (define j-map (response-json r-map))
          (check-equal? (hash-ref j-map 'title) "Tiny LinkedIn")
          (check-equal? (hash-ref j-map 'currentRoom) "cv-studio")

          ;; Ranked FTS5 search on compiler / email / URL
          (define r-comp (handler (make-test-request "GET" "/api/search?q=compiler")))
          (check-equal? (response-code r-comp) 200)
          (define j-comp (response-json r-comp))
          (check-true (>= (hash-ref j-comp 'count) 2))
          (define comp-lead-hit
            (for/first ([h (in-list (hash-ref j-comp 'hits))]
                        #:when (equal? (hash-ref h 'id) "compiler-lead"))
              h))
          (check-not-false comp-lead-hit)
          (check-equal? (hash-ref comp-lead-hit 'title) "Staff Compiler Engineer")

          ;; Creating an Experience without explicit name resolves props.role in /api/search
          (define r-create-exp
            (handler (make-test-request "POST" "/cv/experiences"
                                        (hasheq 'role "Principal Architect"
                                                'company "EdgeDB Studio"
                                                'years 9
                                                'skills "SQLite, FTS5"))))
          (check-equal? (response-code r-create-exp) 201)
          (define r-principal (handler (make-test-request "GET" "/api/search?q=Principal")))
          (check-equal? (response-code r-principal) 200)
          (define j-principal (response-json r-principal))
          (check-true (>= (hash-ref j-principal 'count) 1))
          (check-equal? (hash-ref (car (hash-ref j-principal 'hits)) 'title) "Principal Architect")

          ;; Kind inheritance: person matches Contact (Grace Hopper)
          (define r-email (handler (make-test-request "GET" "/api/search?q=grace@hopper.example.org&kind=person")))
          (check-equal? (response-code r-email) 200)
          (define j-email (response-json r-email))
          (check-equal? (hash-ref j-email 'count) 1)
          (check-equal? (hash-ref (car (hash-ref j-email 'hits)) 'id) "grace-hopper")

          ;; URL search
          (define r-url (handler (make-test-request "GET" "/api/search?q=https://racket-lang.org")))
          (check-equal? (response-code r-url) 200)
          (check-true (>= (hash-ref (response-json r-url) 'count) 1)))
        (lambda ()
          (disconnect conn))))
    (lambda ()
      (when (file-exists? tmp-db)
        (delete-file tmp-db)))))

(test-case "artisan --world works across all 3 examples without mutating default"
  (for ([pair (in-list '(("examples/leftys-crud-bar.lsl" "/bar" "Bar Map")
                         ("examples/blog-wiki.lsl" "/site" "Editorial Desk")
                         ("examples/tiny-linkedin.lsl" "/lobby" "Networking Lobby")))])
    (define path (car pair))
    (define expected-route (cadr pair))
    (define expected-check (caddr pair))

    (define out-r (open-output-string))
    (define err-r (open-output-string))
    (check-equal? (run-artisan (list "--world" path "route:list") #:out out-r #:err err-r) 0)
    (check-equal? (get-output-string err-r) "")
    (check-true (string-contains? (get-output-string out-r) expected-route))

    (define out-t (open-output-string))
    (define err-t (open-output-string))
    (check-equal? (run-artisan (list "--world" path "tinker" "--db" ":memory:" "--eval" "look")
                               #:out out-t
                               #:err err-t)
                  0)
    (check-equal? (get-output-string err-t) "")
    (check-true (string-contains? (get-output-string out-t) expected-check))))

(test-case "GET /api/search merges FTS5 prefix hits with core/search infix hits without masking"
  (define li-spec (load-world-spec "examples/tiny-linkedin.lsl"))
  (define conn (open-world-db ":memory:" li-spec))
  (dynamic-wind
    void
    (lambda ()
      (define handler (make-lsl-handler li-spec conn))
      ;; Add a WebPage whose title prefix-matches "Script" ("Scripting Guide")
      ;; alongside existing entities containing infix "RacketScript".
      (define r-create
        (handler (make-test-request "POST" "/lobby/webpages"
                                    (hasheq 'title "Scripting Guide"
                                            'url "https://example.org/scripting"
                                            'summary "Introductory notes."))))
      (check-equal? (response-code r-create) 201)
      (define created-id (find-created-id (hash-ref (response-json r-create) 'diffs)))
      (check-not-false created-id)

      (define r-search (handler (make-test-request "GET" "/api/search?q=Script")))
      (check-equal? (response-code r-search) 200)
      (define j-search (response-json r-search))
      (define hit-ids (map (lambda (h) (hash-ref h 'id)) (hash-ref j-search 'hits)))
      ;; Prefix hit is present first, and infix RacketScript hits are not masked.
      (check-equal? (car hit-ids) created-id)
      (check-not-false (member "marcus-cole" hit-ids))
      (check-not-false (member "compiler-lead" hit-ids))
      (check-not-false (member "wasm-notes" hit-ids))
      ;; No duplicate hit IDs
      (check-equal? (length hit-ids) (length (remove-duplicates-sym (map string->symbol hit-ids)))))
    (lambda ()
      (disconnect conn))))

(define (pick-free-tcp-port)
  (define listener (tcp-listen 0 1 #t "127.0.0.1"))
  (define-values (_lhost lport _rhost _rport) (tcp-addresses listener #t))
  (tcp-close listener)
  lport)

(define (parse-http-status-code status-bytes)
  (define m (regexp-match #rx#"^HTTP/[0-9.]+ ([0-9]+)" status-bytes))
  (and m (string->number (bytes->string/utf-8 (cadr m)))))

(define (find-http-header headers target-lower)
  (for/first ([h (in-list headers)]
              #:when (let* ([s (bytes->string/utf-8 h)]
                            [parts (regexp-match #rx"^([^:]+):[ \t]*(.*)$" s)])
                       (and parts (string=? (string-downcase (cadr parts)) target-lower))))
    (caddr (regexp-match #rx"^([^:]+):[ \t]*(.*)$" (bytes->string/utf-8 h)))))

(define (wait-for-http-ready port [attempts 60])
  (let loop ([n attempts])
    (define ok?
      (with-handlers ([exn:fail? (lambda (_e) #f)])
        (define-values (status _headers body-in)
          (http-sendrecv "127.0.0.1" "/api/sitemap" #:port port #:method #"GET"))
        (close-input-port body-in)
        (equal? (parse-http-status-code status) 200)))
    (unless ok?
      (if (<= n 0)
          (error 'wait-for-http-ready "Live run-server did not respond on port ~a" port)
          (begin
            (sleep 0.05)
            (loop (- n 1)))))))

(test-case "live TCP run-server serves default static-dir even when invoked outside repo root"
  (define li-spec (load-world-spec "examples/tiny-linkedin.lsl"))
  (define outside-dir (make-temporary-file "lsl-outside-cwd-~a" 'directory))
  (define port (pick-free-tcp-port))
  (define cust (make-custodian))
  (define srv-thread
    (parameterize ([current-directory outside-dir]
                   [current-custodian cust]
                   [current-output-port (open-output-nowhere)]
                   [current-error-port (open-output-nowhere)])
      (thread
       (lambda ()
         (run-server #:spec li-spec
                     #:port port
                     #:db ":memory:")))))
  (dynamic-wind
    void
    (lambda ()
      (wait-for-http-ready port)

      (define-values (st-root h-root p-root)
        (http-sendrecv "127.0.0.1" "/" #:port port #:method #"GET"))
      (define b-root (port->bytes p-root))
      (close-input-port p-root)
      (check-equal? (parse-http-status-code st-root) 200)
      (check-equal? (find-http-header h-root "content-type") "text/html; charset=utf-8")
      (check-true (> (bytes-length b-root) 0))

      (define-values (st-webp h-webp p-webp)
        (http-sendrecv "127.0.0.1" "/assets/alley-plate.webp" #:port port #:method #"GET"))
      (define b-webp (port->bytes p-webp))
      (close-input-port p-webp)
      (check-equal? (parse-http-status-code st-webp) 200)
      (check-equal? (find-http-header h-webp "content-type") "image/webp")
      (check-true (> (bytes-length b-webp) 0))

      (define-values (st-man h-man p-man)
        (http-sendrecv "127.0.0.1" "/assets/manifest.json" #:port port #:method #"GET"))
      (define b-man (port->bytes p-man))
      (close-input-port p-man)
      (check-equal? (parse-http-status-code st-man) 200)
      (check-equal? (find-http-header h-man "content-type") "application/json; charset=utf-8")
      (check-true (hash? (bytes->jsexpr b-man)))

      (define-values (st-map h-map p-map)
        (http-sendrecv "127.0.0.1" "/api/sitemap" #:port port #:method #"GET"))
      (define b-map (port->bytes p-map))
      (close-input-port p-map)
      (check-equal? (parse-http-status-code st-map) 200)
      (check-equal? (find-http-header h-map "content-type") "application/json; charset=utf-8")
      (check-equal? (hash-ref (bytes->jsexpr b-map) 'title) "Tiny LinkedIn")

      (define-values (st-srch h-srch p-srch)
        (http-sendrecv "127.0.0.1" "/api/search?q=compiler" #:port port #:method #"GET"))
      (define b-srch (port->bytes p-srch))
      (close-input-port p-srch)
      (check-equal? (parse-http-status-code st-srch) 200)
      (check-equal? (find-http-header h-srch "content-type") "application/json; charset=utf-8")
      (check-true (>= (hash-ref (bytes->jsexpr b-srch) 'count) 2)))
    (lambda ()
      (custodian-shutdown-all cust)
      (sync/timeout 2 srv-thread)
      (when (directory-exists? outside-dir)
        (delete-directory/files outside-dir)))))
