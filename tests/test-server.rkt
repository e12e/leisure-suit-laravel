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
         (only-in "../examples/leftys-crud-bar.lsl" world-spec)
         (only-in "../examples/blog-wiki.lsl" [world-spec blog-world-spec])
         (only-in "../core/lsl-compiler.rkt" compile-lsl-source lsl-compile-result-ok? lsl-compile-result-spec)
         "../adapters/server/db.rkt"
         "../adapters/server/http.rkt"
         (only-in "../adapters/server/main.rkt" make-request-tts-handler))

(define-runtime-path repo-root "..")
(define-runtime-path real-web-dir "../adapters/browser/web")

(define (make-test-request method-str path-str [json-body #f] [extra-headers '()])
  (define body-bytes
    (cond
      [(not json-body) #f]
      [(bytes? json-body) json-body]
      [(string? json-body) (string->bytes/utf-8 json-body)]
      [else (jsexpr->bytes json-body)]))
  (define base-headers
    (if body-bytes
        (list (make-header #"Content-Type" #"application/json"))
        '()))
  (define headers (append base-headers extra-headers))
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

(define (find-header-val resp name-bytes)
  (define target (string-downcase (bytes->string/utf-8 name-bytes)))
  (let loop ([hs (response-headers resp)])
    (cond
      [(null? hs) #f]
      [(string=? (string-downcase (bytes->string/utf-8 (header-field (car hs)))) target)
       (bytes->string/utf-8 (header-value (car hs)))]
      [else (loop (cdr hs))])))

(define (find-created-id diffs)
  (let loop ([ds diffs])
    (cond
      [(null? ds) #f]
      [(equal? (hash-ref (car ds) 'type #f) "create")
       (hash-ref (car ds) 'id #f)]
      [else (loop (cdr ds))])))

(test-case "full Lefty's CRUD Bar HTTP API lifecycle (socketless + :memory: SQLite)"
  (define conn (open-world-db ":memory:" world-spec))
  (dynamic-wind
    void
    (lambda ()
      (define handler (make-lsl-handler world-spec conn))

      ;; 1. GET / -> JSON world summary when static-dir is #f
      (define r-root (handler (make-test-request "GET" "/")))
      (check-equal? (response-code r-root) 200)
      (define j-root (response-json r-root))
      (check-equal? (hash-ref j-root 'title) "Lefty's CRUD Bar")
      (check-equal? (hash-ref j-root 'route) "/alley")
      (check-true (hash? (hash-ref j-root 'scene)))
      (check-true (hash? (hash-ref j-root 'vocabulary)))

      ;; 2. GET /api/scene + CORS headers + OPTIONS
      (define r-scene (handler (make-test-request "GET" "/api/scene")))
      (check-equal? (response-code r-scene) 200)
      (check-equal? (find-header-val r-scene #"Access-Control-Allow-Origin") "*")
      (define j-scene (response-json r-scene))
      (check-equal? (hash-ref (hash-ref (hash-ref j-scene 'scene) 'room) 'id) "back-alley")
      (check-true (list? (hash-ref (hash-ref j-scene 'vocabulary) 'verbs)))

      (define r-opts (handler (make-test-request "OPTIONS" "/api/action")))
      (check-equal? (response-code r-opts) 204)
      (check-equal? (find-header-val r-opts #"Access-Control-Allow-Origin") "*")
      (check-equal? (find-header-val r-opts #"Access-Control-Allow-Headers") "Content-Type")

      ;; 3. GET /alley -> 200
      (define r-alley (handler (make-test-request "GET" "/alley")))
      (check-equal? (response-code r-alley) 200)
      (define j-alley (response-json r-alley))
      (check-true (hash-ref j-alley 'ok))
      (check-equal? (hash-ref (hash-ref (hash-ref j-alley 'scene) 'room) 'id) "back-alley")

      ;; 4. GET /vip while unauthenticated -> 401
      (define r-vip-unauth (handler (make-test-request "GET" "/vip")))
      (check-equal? (response-code r-vip-unauth) 401)
      (define j-vip-unauth (response-json r-vip-unauth))
      (check-false (hash-ref j-vip-unauth 'ok))
      (check-equal? (hash-ref j-vip-unauth 'status) 401)

      ;; 5. POST /bar/drinks while unauthenticated -> 401
      (define r-post-unauth
        (handler (make-test-request "POST" "/bar/drinks"
                                    (hasheq 'name "Scorpion Bowl" 'price 14))))
      (check-equal? (response-code r-post-unauth) 401)
      (define j-post-unauth (response-json r-post-unauth))
      (check-false (hash-ref j-post-unauth 'ok))
      (check-equal? (hash-ref j-post-unauth 'status) 401)
      (check-equal? (query-value conn "SELECT COUNT(*) FROM tab_relations") 0)

      ;; 6. POST /api/action take + use ID card -> 200
      (define r-take
        (handler (make-test-request "POST" "/api/action"
                                    (hasheq 'command "take id card"))))
      (check-equal? (response-code r-take) 200)
      (check-true (hash-ref (response-json r-take) 'ok))

      (define r-use
        (handler (make-test-request "POST" "/api/action"
                                    (hasheq 'command "use id card"))))
      (check-equal? (response-code r-use) 200)
      (define j-use (response-json r-use))
      (check-true (hash-ref j-use 'ok))
      (check-true (hash-ref (hash-ref (hash-ref j-use 'scene) 'flags) 'authenticated))

      ;; 7. POST /bar/drinks authenticated -> 201 + SQLite drinks & tab_relations rows
      (define r-post-auth
        (handler (make-test-request "POST" "/bar/drinks"
                                    (hasheq 'name "Scorpion Bowl"
                                            'price 14
                                            'description "A flaming tiki cocktail."))))
      (check-equal? (response-code r-post-auth) 201)
      (define j-post-auth (response-json r-post-auth))
      (check-true (hash-ref j-post-auth 'ok))
      (check-equal? (hash-ref j-post-auth 'status) 201)
      (define created-id (find-created-id (hash-ref j-post-auth 'diffs)))
      (check-not-false created-id)

      (check-equal?
       (query-rows conn "SELECT id, name, price FROM drinks WHERE id = ?" created-id)
       (list (vector created-id "Scorpion Bowl" 14.0)))
      (check-equal?
       (query-rows conn "SELECT from_id, to_id FROM tab_relations WHERE to_id = ?" created-id)
       (list (vector "larry" created-id)))

      ;; 8. GET /bar/drinks/<id> -> 200
      (define r-get-drink
        (handler (make-test-request "GET" (string-append "/bar/drinks/" created-id))))
      (check-equal? (response-code r-get-drink) 200)
      (define j-get-drink (response-json r-get-drink))
      (check-true (hash-ref j-get-drink 'ok))
      (check-equal? (hash-ref j-get-drink 'status) 200)

      ;; 9. DELETE /bar/drinks/<id> -> 200 + removed from drinks and tab_relations
      (define r-del-drink
        (handler (make-test-request "DELETE" (string-append "/bar/drinks/" created-id))))
      (check-equal? (response-code r-del-drink) 200)
      (define j-del-drink (response-json r-del-drink))
      (check-true (hash-ref j-del-drink 'ok))
      (check-equal? (query-value conn "SELECT COUNT(*) FROM drinks WHERE id = ?" created-id) 0)
      (check-equal? (query-value conn "SELECT COUNT(*) FROM tab_relations WHERE to_id = ?" created-id) 0)

      ;; 10. GET /vip authenticated -> 200
      (define r-vip-auth (handler (make-test-request "GET" "/vip")))
      (check-equal? (response-code r-vip-auth) 200)
      (define j-vip-auth (response-json r-vip-auth))
      (check-true (hash-ref j-vip-auth 'ok))
      (check-equal? (hash-ref (hash-ref (hash-ref j-vip-auth 'scene) 'room) 'id) "vip-lounge")

      ;; 11. POST /api/reset -> 200 restores initial state
      (define r-reset (handler (make-test-request "POST" "/api/reset" (hasheq))))
      (check-equal? (response-code r-reset) 200)
      (define j-reset (response-json r-reset))
      (check-true (hash-ref j-reset 'ok))
      (check-equal? (hash-ref (hash-ref (hash-ref j-reset 'scene) 'room) 'id) "back-alley")
      (check-false (hash-ref (hash-ref (hash-ref j-reset 'scene) 'flags) 'authenticated))
      (check-equal? (query-value conn "SELECT COUNT(*) FROM tab_relations") 0))
    (lambda ()
      (disconnect conn))))

(test-case "structured /api/action, /api/intent, and /api/voice endpoints"
  (define conn (open-world-db ":memory:" world-spec))
  (dynamic-wind
    void
    (lambda ()
      ;; Default voice returns 501; default intent falls back to parser
      (define h-default (make-lsl-handler world-spec conn))
      (define r-voice-501 (h-default (make-test-request "POST" "/api/voice")))
      (check-equal? (response-code r-voice-501) 501)
      (check-equal? (hash-ref (response-json r-voice-501) 'messages)
                    '("Voice pipeline not configured."))

      (define r-intent-fallback
        (h-default (make-test-request "POST" "/api/intent" (hasheq 'text "look"))))
      (check-equal? (response-code r-intent-fallback) 200)
      (check-true (hash-ref (response-json r-intent-fallback) 'ok))

      ;; Structured {verb, direct, indirect, payload}
      (define r-struct
        (h-default (make-test-request "POST" "/api/action"
                                      (hasheq 'verb "go" 'direct "west"))))
      (check-equal? (response-code r-struct) 200)
      (check-equal? (hash-ref (hash-ref (hash-ref (response-json r-struct) 'scene) 'room) 'id) "leftys-bar")

      ;; Custom ai-intent-fn and ai-voice-fn
      (define h-custom
        (make-lsl-handler world-spec conn
                          #:ai-intent-fn (lambda (_st text)
                                           (hasheq 'verb "examine" 'direct text))
                          #:ai-voice-fn (lambda (_req _st)
                                          (hasheq 'ok #t 'status 200 'transcript "look"))))
      (define r-custom-intent
        (h-custom (make-test-request "POST" "/api/intent" (hasheq 'text "House Ale"))))
      (check-equal? (response-code r-custom-intent) 200)
      (check-true (hash-ref (response-json r-custom-intent) 'ok))

      (define r-custom-voice
        (h-custom (make-test-request "POST" "/api/voice" #"RIFF")))
      (check-equal? (response-code r-custom-voice) 200)
      (check-equal? (hash-ref (response-json r-custom-voice) 'transcript) "look"))
    (lambda ()
      (disconnect conn))))

(test-case "static file serving, MIME types, and traversal protection"
  (define conn (open-world-db ":memory:" world-spec))
  (define tmp-dir (make-temporary-file "lsl-static-~a" 'directory))
  (dynamic-wind
    void
    (lambda ()
      (make-directory* (build-path tmp-dir "assets"))
      (display-to-file "<html><body>LSL</body></html>" (build-path tmp-dir "index.html"))
      (display-to-file "body { color: #fff; }" (build-path tmp-dir "style.css"))
      (display-to-file "console.log('lsl');" (build-path tmp-dir "app.js"))
      (display-to-file "<svg></svg>" (build-path tmp-dir "assets" "bar.svg"))
      (display-to-file "RIFFWEBPVP8 " (build-path tmp-dir "assets" "bar-plate.webp"))
      (display-to-file "RIFFWEBPVP8 " (build-path tmp-dir "root-plate.webp"))
      (display-to-file "{\"ok\":true}" (build-path tmp-dir "manifest.json"))

      (define handler (make-lsl-handler world-spec conn #:static-dir tmp-dir))

      (define r-idx (handler (make-test-request "GET" "/")))
      (check-equal? (response-code r-idx) 200)
      (check-equal? (response-mime r-idx) #"text/html; charset=utf-8")
      (check-equal? (response-body-bytes r-idx) #"<html><body>LSL</body></html>")

      (define r-css (handler (make-test-request "GET" "/style.css")))
      (check-equal? (response-code r-css) 200)
      (check-equal? (response-mime r-css) #"text/css; charset=utf-8")

      (define r-js (handler (make-test-request "GET" "/app.js")))
      (check-equal? (response-code r-js) 200)
      (check-equal? (response-mime r-js) #"application/javascript; charset=utf-8")

      (define r-svg (handler (make-test-request "GET" "/assets/bar.svg")))
      (check-equal? (response-code r-svg) 200)
      (check-equal? (response-mime r-svg) #"image/svg+xml")

      (define r-json (handler (make-test-request "GET" "/manifest.json")))
      (check-equal? (response-code r-json) 200)
      (check-equal? (response-mime r-json) #"application/json; charset=utf-8")

      (define r-webp-asset (handler (make-test-request "GET" "/assets/bar-plate.webp")))
      (check-equal? (response-code r-webp-asset) 200)
      (check-equal? (response-mime r-webp-asset) #"image/webp")

      (define r-webp-root (handler (make-test-request "GET" "/root-plate.webp")))
      (check-equal? (response-code r-webp-root) 200)
      (check-equal? (response-mime r-webp-root) #"image/webp")

      ;; Room routes still dispatch to world state even when static-dir is set
      (define r-room (handler (make-test-request "GET" "/alley")))
      (check-equal? (response-code r-room) 200)
      (check-true (hash-ref (response-json r-room) 'ok))

      ;; Path traversal is blocked
      (define r-trav (handler (make-test-request "GET" "/assets/../index.html")))
      (check-equal? (response-code r-trav) 403)

      (define r-trav-root (handler (make-test-request "GET" "/../index.html")))
      (check-equal? (response-code r-trav-root) 403)

      ;; Missing static file -> 404
      (define r-missing (handler (make-test-request "GET" "/missing.js")))
      (check-equal? (response-code r-missing) 404))
    (lambda ()
      (disconnect conn)
      (when (directory-exists? tmp-dir)
        (delete-directory/files tmp-dir)))))

(test-case "serves real adapters/browser/web static frontend bundle"
  (define conn (open-world-db ":memory:" world-spec))
  (dynamic-wind
    void
    (lambda ()
      (define handler (make-lsl-handler world-spec conn #:static-dir real-web-dir))

      (define r-root (handler (make-test-request "GET" "/")))
      (check-equal? (response-code r-root) 200)
      (check-equal? (response-mime r-root) #"text/html; charset=utf-8")

      (define r-css (handler (make-test-request "GET" "/style.css")))
      (check-equal? (response-code r-css) 200)
      (check-equal? (response-mime r-css) #"text/css; charset=utf-8")

      (for-each
       (lambda (js-path)
         (define r (handler (make-test-request "GET" js-path)))
         (check-equal? (response-code r) 200)
         (check-equal? (response-mime r) #"application/javascript; charset=utf-8"))
       '("/app.js" "/transport.js" "/storage.js" "/auth/vault.js" "/modes/browse.js" "/stage/renderer.js"))

      (define r-sub-css (handler (make-test-request "GET" "/styles/tokens.css")))
      (check-equal? (response-code r-sub-css) 200)
      (check-equal? (response-mime r-sub-css) #"text/css; charset=utf-8")

      (define r-webman (handler (make-test-request "GET" "/manifest.webmanifest")))
      (check-equal? (response-code r-webman) 200)
      (check-equal? (response-mime r-webman) #"application/manifest+json; charset=utf-8")

      (define r-worlds (handler (make-test-request "GET" "/api/worlds")))
      (check-equal? (response-code r-worlds) 200)
      (check-true (pair? (hash-ref (response-json r-worlds) 'worlds)))

      (define r-bp (handler (make-test-request "GET" "/api/blueprint")))
      (check-equal? (response-code r-bp) 200)
      (check-equal? (hash-ref (response-json r-bp) 'title) "Lefty's CRUD Bar")

      (for-each
       (lambda (svg-path)
         (define r (handler (make-test-request "GET" svg-path)))
         (check-equal? (response-code r) 200)
         (check-equal? (response-mime r) #"image/svg+xml"))
       '("/assets/alley.svg" "/assets/bar.svg" "/assets/vip.svg"))

      (for-each
       (lambda (webp-path)
         (define r (handler (make-test-request "GET" webp-path)))
         (check-equal? (response-code r) 200)
         (check-equal? (response-mime r) #"image/webp"))
       '("/assets/alley-plate.webp" "/assets/bar-plate.webp" "/assets/vip-plate.webp"))

      (define r-manifest (handler (make-test-request "GET" "/assets/manifest.json")))
      (check-equal? (response-code r-manifest) 200)
      (check-equal? (response-mime r-manifest) #"application/json; charset=utf-8")

      (define r-trav (handler (make-test-request "GET" "/assets/../app.js")))
      (check-equal? (response-code r-trav) 403))
    (lambda ()
      (disconnect conn))))

(test-case "GET /api/sitemap and GET /api/search reflect live state and FTS5 sync"
  (define conn (open-world-db ":memory:" world-spec))
  (dynamic-wind
    void
    (lambda ()
      (define handler (make-lsl-handler world-spec conn))

      ;; 1. Initial /api/sitemap shows back-alley as current and vip-lounge locked.
      (define r-map0 (handler (make-test-request "GET" "/api/sitemap")))
      (check-equal? (response-code r-map0) 200)
      (check-equal? (find-header-val r-map0 #"Access-Control-Allow-Origin") "*")
      (define j-map0 (response-json r-map0))
      (check-equal? (hash-ref j-map0 'title) "Lefty's CRUD Bar")
      (check-equal? (hash-ref j-map0 'currentRoom) "back-alley")
      (define rooms0 (hash-ref j-map0 'rooms))
      (define vip0 (for/first ([r (in-list rooms0)]
                               #:when (equal? (hash-ref r 'id) "vip-lounge"))
                     r))
      (check-not-false vip0)
      (check-true (hash-ref vip0 'locked))
      (check-true (string? (hash-ref vip0 'lockReason)))
      (check-true (integer? (hash-ref vip0 'x)))
      (check-true (integer? (hash-ref vip0 'y)))
      (check-true (pair? (hash-ref j-map0 'edges)))

      ;; 2. Missing q -> 400; blank q -> 200 empty.
      (define r-missing-q (handler (make-test-request "GET" "/api/search")))
      (check-equal? (response-code r-missing-q) 400)
      (define j-missing-q (response-json r-missing-q))
      (check-false (hash-ref j-missing-q 'ok))
      (check-equal? (hash-ref j-missing-q 'status) 400)
      (check-equal? (hash-ref j-missing-q 'count) 0)
      (check-equal? (hash-ref j-missing-q 'hits) '())

      (define r-blank-q (handler (make-test-request "GET" "/api/search?q=%20%20")))
      (check-equal? (response-code r-blank-q) 200)
      (define j-blank-q (response-json r-blank-q))
      (check-true (hash-ref j-blank-q 'ok))
      (check-equal? (hash-ref j-blank-q 'query) "")
      (check-equal? (hash-ref j-blank-q 'count) 0)
      (check-equal? (hash-ref j-blank-q 'hits) '())

      ;; 3. Ranked search hit + kind filtering + infix/route parity.
      ;; "ale" hits House Ale via FTS5 first, plus Dumpster ("stale"), Floppies R Us Sign ("wholesale"),
      ;; and Floppy Duplicator Tower ("wholesale") via core/search infix merge.
      (define r-ale (handler (make-test-request "GET" "/api/search?q=ale")))
      (check-equal? (response-code r-ale) 200)
      (check-equal? (find-header-val r-ale #"Access-Control-Allow-Origin") "*")
      (define j-ale (response-json r-ale))
      (check-true (hash-ref j-ale 'ok))
      (check-equal? (hash-ref j-ale 'query) "ale")
      (check-equal? (hash-ref j-ale 'count) 4)
      (define ale-hit (car (hash-ref j-ale 'hits)))
      (check-equal? (hash-ref ale-hit 'id) "house-ale")
      (check-equal? (hash-ref ale-hit 'kind) "drink")
      (check-equal? (hash-ref ale-hit 'title) "House Ale")
      (check-equal? (hash-ref ale-hit 'roomId) "leftys-bar")
      (check-true (> (hash-ref ale-hit 'score) 0))
      (check-true (string? (hash-ref ale-hit 'snippet)))

      (define r-ale-drink (handler (make-test-request "GET" "/api/search?q=ale&kind=drink")))
      (check-equal? (response-code r-ale-drink) 200)
      (check-equal? (hash-ref (response-json r-ale-drink) 'count) 1)

      (define r-person (handler (make-test-request "GET" "/api/search?q=larry&kind=person")))
      (check-equal? (response-code r-person) 200)
      (check-equal? (hash-ref (response-json r-person) 'count) 1)

      ;; Locked VIP Lounge items must not appear in guest /api/search
      (define r-vip-guest (handler (make-test-request "GET" "/api/search?q=Ledger")))
      (check-equal? (response-code r-vip-guest) 200)
      (check-equal? (hash-ref (response-json r-vip-guest) 'count) 0)

      ;; 4. Authenticate + travel + CRUD updates both /api/sitemap and /api/search.
      (handler (make-test-request "POST" "/api/action" (hasheq 'command "take id card")))
      (handler (make-test-request "POST" "/api/action" (hasheq 'command "use id card")))
      (handler (make-test-request "POST" "/api/action" (hasheq 'command "go west")))

      (define r-vip-auth (handler (make-test-request "GET" "/api/search?q=Ledger")))
      (check-equal? (response-code r-vip-auth) 200)
      (check-equal? (hash-ref (response-json r-vip-auth) 'count) 1)

      (define r-map1 (handler (make-test-request "GET" "/api/sitemap")))
      (define j-map1 (response-json r-map1))
      (check-equal? (hash-ref j-map1 'currentRoom) "leftys-bar")
      (define vip1 (for/first ([r (in-list (hash-ref j-map1 'rooms))]
                               #:when (equal? (hash-ref r 'id) "vip-lounge"))
                     r))
      (check-false (hash-ref vip1 'locked))
      (check-false (hash-ref vip1 'lockReason))

      (define r-create
        (handler (make-test-request "POST" "/bar/drinks"
                                    (hasheq 'name "Scorpion Bowl"
                                            'price 14
                                            'description "A flaming tiki cocktail."))))
      (check-equal? (response-code r-create) 201)
      (define created-id (find-created-id (hash-ref (response-json r-create) 'diffs)))

      (define r-search-new (handler (make-test-request "GET" "/api/search?q=Scorpion")))
      (check-equal? (response-code r-search-new) 200)
      (define j-search-new (response-json r-search-new))
      (check-equal? (hash-ref j-search-new 'count) 1)
      (check-equal? (hash-ref (car (hash-ref j-search-new 'hits)) 'id) created-id)

      ;; Delete removes from FTS5 as well.
      (handler (make-test-request "DELETE" (string-append "/bar/drinks/" created-id)))
      (define r-search-del (handler (make-test-request "GET" "/api/search?q=Scorpion")))
      (check-equal? (hash-ref (response-json r-search-del) 'count) 0)

      ;; 5. FTS5 prefix hits never mask core/search infix hits on GET /api/search.
      (define r-prefix-drink
        (handler (make-test-request "POST" "/bar/drinks"
                                    (hasheq 'name "Scriptorium Ale"
                                            'price 9
                                            'description "A cellar brew."))))
      (check-equal? (response-code r-prefix-drink) 201)
      (define prefix-id (find-created-id (hash-ref (response-json r-prefix-drink) 'diffs)))
      (define r-infix-drink
        (handler (make-test-request "POST" "/bar/drinks"
                                    (hasheq 'name "Typewriter Bitter"
                                            'price 10
                                            'description "Tasting notes mention JavaScript."))))
      (check-equal? (response-code r-infix-drink) 201)
      (define infix-id (find-created-id (hash-ref (response-json r-infix-drink) 'diffs)))
      (define r-merged (handler (make-test-request "GET" "/api/search?q=Script")))
      (check-equal? (response-code r-merged) 200)
      (define merged-ids
        (map (lambda (h) (hash-ref h 'id))
             (hash-ref (response-json r-merged) 'hits)))
      (check-not-false (member prefix-id merged-ids))
      (check-not-false (member infix-id merged-ids)))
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
          (error 'wait-for-http-ready "Live server did not respond on port ~a" port)
          (begin
            (sleep 0.05)
            (loop (- n 1)))))))

(test-case "live TCP serve/servlet serves relative static-dir, .webp/.json MIME, and API endpoints"
  (define port (pick-free-tcp-port))
  (define cust (make-custodian))
  (define srv-thread
    (parameterize ([current-directory repo-root]
                   [current-custodian cust]
                   [current-output-port (open-output-nowhere)]
                   [current-error-port (open-output-nowhere)])
      (thread
       (lambda ()
         (start-lsl-server world-spec
                           #:port port
                           #:db ":memory:"
                           #:static-dir "adapters/browser/web")))))
  (dynamic-wind
    void
    (lambda ()
      (wait-for-http-ready port)

      ;; GET / -> 200 text/html; charset=utf-8
      (define-values (st-root h-root p-root)
        (http-sendrecv "127.0.0.1" "/" #:port port #:method #"GET"))
      (define b-root (port->bytes p-root))
      (close-input-port p-root)
      (check-equal? (parse-http-status-code st-root) 200)
      (check-equal? (find-http-header h-root "content-type") "text/html; charset=utf-8")
      (check-true (> (bytes-length b-root) 0))

      ;; GET /assets/alley-plate.webp -> 200 image/webp
      (define-values (st-webp h-webp p-webp)
        (http-sendrecv "127.0.0.1" "/assets/alley-plate.webp" #:port port #:method #"GET"))
      (define b-webp (port->bytes p-webp))
      (close-input-port p-webp)
      (check-equal? (parse-http-status-code st-webp) 200)
      (check-equal? (find-http-header h-webp "content-type") "image/webp")
      (check-true (> (bytes-length b-webp) 0))

      ;; GET /assets/manifest.json -> 200 application/json; charset=utf-8
      (define-values (st-man h-man p-man)
        (http-sendrecv "127.0.0.1" "/assets/manifest.json" #:port port #:method #"GET"))
      (define b-man (port->bytes p-man))
      (close-input-port p-man)
      (check-equal? (parse-http-status-code st-man) 200)
      (check-equal? (find-http-header h-man "content-type") "application/json; charset=utf-8")
      (check-true (hash? (bytes->jsexpr b-man)))

      ;; GET /api/sitemap -> 200 JSON
      (define-values (st-map h-map p-map)
        (http-sendrecv "127.0.0.1" "/api/sitemap" #:port port #:method #"GET"))
      (define b-map (port->bytes p-map))
      (close-input-port p-map)
      (check-equal? (parse-http-status-code st-map) 200)
      (check-equal? (find-http-header h-map "content-type") "application/json; charset=utf-8")
      (check-equal? (hash-ref (bytes->jsexpr b-map) 'title) "Lefty's CRUD Bar")

      ;; GET /api/search?q=ale&kind=drink -> 200 JSON
      (define-values (st-srch h-srch p-srch)
        (http-sendrecv "127.0.0.1" "/api/search?q=ale&kind=drink" #:port port #:method #"GET"))
      (define b-srch (port->bytes p-srch))
      (close-input-port p-srch)
      (check-equal? (parse-http-status-code st-srch) 200)
      (check-equal? (find-http-header h-srch "content-type") "application/json; charset=utf-8")
      (define j-srch (bytes->jsexpr b-srch))
      (check-true (hash-ref j-srch 'ok))
      (check-equal? (hash-ref j-srch 'count) 1))
    (lambda ()
      (custodian-shutdown-all cust)
      (sync/timeout 2 srv-thread))))

(test-case "Native Racket server exposes GET/POST /api/mcp JSON-RPC 2.0"
  (define conn (open-world-db ":memory:" world-spec))
  (dynamic-wind
    void
    (lambda ()
      (define handler (make-lsl-handler world-spec conn))

      ;; GET /api/mcp discovery
      (define r-disc (handler (make-test-request "GET" "/api/mcp")))
      (check-equal? (response-code r-disc) 200)
      (define j-disc (response-json r-disc))
      (check-true (hash-ref j-disc 'ok))
      (check-equal? (hash-ref j-disc 'protocol) "mcp")
      (check-equal? (hash-ref j-disc 'protocolVersion) "2024-11-05")

      ;; POST /api/mcp initialize
      (define r-init
        (handler (make-test-request "POST" "/api/mcp"
                                    (hasheq 'jsonrpc "2.0" 'id 1 'method "initialize"
                                            'params (hasheq 'protocolVersion "2024-11-05")))))
      (check-equal? (response-code r-init) 200)
      (define j-init (response-json r-init))
      (check-equal? (hash-ref (hash-ref j-init 'result) 'protocolVersion) "2024-11-05")

      ;; POST /api/mcp tools/list
      (define r-list
        (handler (make-test-request "POST" "/api/mcp"
                                    (hasheq 'jsonrpc "2.0" 'id 2 'method "tools/list"))))
      (define tools (hash-ref (hash-ref (response-json r-list) 'result) 'tools))
      (check-true (and (memf (lambda (t) (equal? (hash-ref t 'name) "compile_lsl_spec")) tools) #t))

      ;; POST /api/mcp tools/call get_world_scene + compile_lsl_spec + run_world_command
      (define r-scene
        (handler (make-test-request "POST" "/api/mcp"
                                    (hasheq 'jsonrpc "2.0" 'id 3 'method "tools/call"
                                            'params (hasheq 'name "get_world_scene"
                                                            'arguments (hasheq))))))
      (define j-scene (hash-ref (hash-ref (response-json r-scene) 'result) 'structuredContent))
      (check-equal? (hash-ref (hash-ref (hash-ref j-scene 'scene) 'room) 'id) "back-alley")

      (define r-comp
        (handler (make-test-request "POST" "/api/mcp"
                                    (hasheq 'jsonrpc "2.0" 'id 4 'method "tools/call"
                                            'params (hasheq 'name "compile_lsl_spec"
                                                            'arguments (hasheq 'lslSource "Title is \"Native MCP\".\nR is a room.\n"))))))
      (define j-comp (hash-ref (hash-ref (response-json r-comp) 'result) 'structuredContent))
      (check-true (hash-ref j-comp 'ok))
      (check-equal? (hash-ref j-comp 'title) "Native MCP")

      (define r-cmd
        (handler (make-test-request "POST" "/api/mcp"
                                    (hasheq 'jsonrpc "2.0" 'id 5 'method "tools/call"
                                            'params (hasheq 'name "run_world_command"
                                                            'arguments (hasheq 'command "look"))))))
      (check-true (hash-ref (hash-ref (hash-ref (response-json r-cmd) 'result) 'structuredContent) 'ok))

      ;; POST /api/mcp tools/call search_world filters locked-room entities until unlocked
      (define r-search-ale
        (handler (make-test-request "POST" "/api/mcp"
                                    (hasheq 'jsonrpc "2.0" 'id 50 'method "tools/call"
                                            'params (hasheq 'name "search_world"
                                                            'arguments (hasheq 'query "ale"))))))
      (check-equal? (response-code r-search-ale) 200)
      (define j-search-ale (hash-ref (hash-ref (response-json r-search-ale) 'result) 'structuredContent))
      (check-equal? (hash-ref j-search-ale 'count) 4)

      (define r-search-locked
        (handler (make-test-request "POST" "/api/mcp"
                                    (hasheq 'jsonrpc "2.0" 'id 51 'method "tools/call"
                                            'params (hasheq 'name "search_world"
                                                            'arguments (hasheq 'query "Ledger"))))))
      (check-equal? (response-code r-search-locked) 200)
      (define j-search-locked (hash-ref (hash-ref (response-json r-search-locked) 'result) 'structuredContent))
      (check-equal? (hash-ref j-search-locked 'count) 0)
      (check-equal? (hash-ref j-search-locked 'hits) '())

      (define r-take-id
        (handler (make-test-request "POST" "/api/mcp"
                                    (hasheq 'jsonrpc "2.0" 'id 52 'method "tools/call"
                                            'params (hasheq 'name "run_world_command"
                                                            'arguments (hasheq 'command "take id card"))))))
      (check-true (hash-ref (hash-ref (hash-ref (response-json r-take-id) 'result) 'structuredContent) 'ok))

      (define r-use-id
        (handler (make-test-request "POST" "/api/mcp"
                                    (hasheq 'jsonrpc "2.0" 'id 53 'method "tools/call"
                                            'params (hasheq 'name "run_world_command"
                                                            'arguments (hasheq 'command "use id card"))))))
      (check-true (hash-ref (hash-ref (hash-ref (response-json r-use-id) 'result) 'structuredContent) 'ok))

      (define r-search-unlocked
        (handler (make-test-request "POST" "/api/mcp"
                                    (hasheq 'jsonrpc "2.0" 'id 54 'method "tools/call"
                                            'params (hasheq 'name "search_world"
                                                            'arguments (hasheq 'query "Ledger"))))))
      (check-equal? (response-code r-search-unlocked) 200)
      (define j-search-unlocked (hash-ref (hash-ref (response-json r-search-unlocked) 'result) 'structuredContent))
      (check-equal? (hash-ref j-search-unlocked 'count) 1)
      (check-equal? (hash-ref (car (hash-ref j-search-unlocked 'hits)) 'id) "velvet-ledger")

      ;; POST /api/mcp resources/read
      (define r-res
        (handler (make-test-request "POST" "/api/mcp"
                                    (hasheq 'jsonrpc "2.0" 'id 6 'method "resources/read"
                                            'params (hasheq 'uri "lsl://server/scene")))))
      (check-equal? (length (hash-ref (hash-ref (response-json r-res) 'result) 'contents)) 1))
    (lambda ()
      (disconnect conn))))

(test-case "Native Racket server enforces admin Bearer token on mutations and honors cors-origin"
  (define conn (open-world-db ":memory:" world-spec))
  (define admin-secret "secret-token-for-unit-test")
  (define auth-header
    (list (make-header #"Authorization"
                       (string->bytes/utf-8 (string-append "Bearer " admin-secret)))))
  (define bad-header
    (list (make-header #"Authorization" #"Bearer wrong")))
  (dynamic-wind
    void
    (lambda ()
      (define handler
        (make-lsl-handler world-spec conn
                          #:admin-token admin-secret
                          #:cors-origin "https://lsl.updraft.work"))

      ;; Read-only endpoints stay accessible and use exact cors-origin
      (define r-scene (handler (make-test-request "GET" "/api/scene")))
      (check-equal? (response-code r-scene) 200)
      (check-equal? (find-header-val r-scene #"Access-Control-Allow-Origin") "https://lsl.updraft.work")
      (check-equal? (find-header-val r-scene #"Access-Control-Allow-Headers") "Content-Type, Authorization")
      (check-false (hash-ref (hash-ref (hash-ref (response-json r-scene) 'scene) 'flags) 'authenticated #f))

      ;; Mutating endpoints reject missing or wrong Bearer token with 401
      (check-equal? (response-code (handler (make-test-request "POST" "/api/reset"))) 401)
      (check-equal? (response-code (handler (make-test-request "POST" "/api/reset" #f bad-header))) 401)
      (check-equal? (response-code (handler (make-test-request "POST" "/api/action" (hasheq 'command "look")))) 401)
      (check-equal? (response-code (handler (make-test-request "POST" "/api/intent" (hasheq 'text "look")))) 401)
      (check-equal? (response-code (handler (make-test-request "POST" "/api/voice"))) 401)

      ;; MCP allows read-only tools/list & get_world_scene but blocks run_world_command without token,
      ;; and filters locked-room hits in search_world for guest callers.
      (define r-mcp-ro
        (handler (make-test-request "POST" "/api/mcp"
                                    (hasheq 'jsonrpc "2.0" 'id 1 'method "tools/call"
                                            'params (hasheq 'name "get_world_scene" 'arguments (hasheq))))))
      (check-equal? (response-code r-mcp-ro) 200)
      (define r-mcp-search-guest
        (handler (make-test-request "POST" "/api/mcp"
                                    (hasheq 'jsonrpc "2.0" 'id 11 'method "tools/call"
                                            'params (hasheq 'name "search_world"
                                                            'arguments (hasheq 'query "Ledger"))))))
      (check-equal? (response-code r-mcp-search-guest) 200)
      (define j-mcp-search-guest
        (hash-ref (hash-ref (response-json r-mcp-search-guest) 'result) 'structuredContent))
      (check-equal? (hash-ref j-mcp-search-guest 'count) 0)
      (check-equal? (hash-ref j-mcp-search-guest 'hits) '())
      (define r-mcp-rw
        (handler (make-test-request "POST" "/api/mcp"
                                    (hasheq 'jsonrpc "2.0" 'id 2 'method "tools/call"
                                            'params (hasheq 'name "run_world_command"
                                                            'arguments (hasheq 'command "look"))))))
      (check-equal? (response-code r-mcp-rw) 401)

      ;; Valid Bearer token unlocks authenticated admin session on mutations and /api/mcp
      (define r-act-ok
        (handler (make-test-request "POST" "/api/action" (hasheq 'command "look") auth-header)))
      (check-equal? (response-code r-act-ok) 200)
      (define act-flags (hash-ref (hash-ref (response-json r-act-ok) 'scene) 'flags))
      (check-true (hash-ref act-flags 'authenticated))
      (check-equal? (hash-ref act-flags 'session-role) "admin")
      (check-true (hash-ref act-flags 'session-auth-enforced))

      (define r-mcp-rw-ok
        (handler (make-test-request "POST" "/api/mcp"
                                    (hasheq 'jsonrpc "2.0" 'id 3 'method "tools/call"
                                            'params (hasheq 'name "run_world_command"
                                                            'arguments (hasheq 'command "look")))
                                    auth-header)))
      (check-equal? (response-code r-mcp-rw-ok) 200)

      (define r-reset-ok
        (handler (make-test-request "POST" "/api/reset" #f auth-header)))
      (check-equal? (response-code r-reset-ok) 200))
    (lambda ()
      (disconnect conn)))

  (define conn-sa (open-world-db ":memory:" world-spec))
  (dynamic-wind
    void
    (lambda ()
      (define handler-sa
        (make-lsl-handler world-spec conn-sa
                          #:admin-token admin-secret
                          #:super-admin-emails "admin@example.com, second@example.com"))
      (define r-scene-sa (handler-sa (make-test-request "GET" "/api/scene" #f auth-header)))
      (check-equal? (response-code r-scene-sa) 200)
      (define scene-json (response-json r-scene-sa))
      (check-true (hash-ref scene-json 'superAdminConfigured #f))
      (check-equal? (hash-ref scene-json 'superAdminCount 0) 2)
      (define sa-flags (hash-ref (hash-ref scene-json 'scene) 'flags))
      (check-equal? (hash-ref sa-flags 'session-role) "super_admin")

      ;; MCP tools/call and resources/read honor super_admin and guest session-state parity
      (define r-mcp-sa-scene
        (handler-sa (make-test-request "POST" "/api/mcp"
                                       (hasheq 'jsonrpc "2.0" 'id 20 'method "tools/call"
                                               'params (hasheq 'name "get_world_scene" 'arguments (hasheq)))
                                       auth-header)))
      (check-equal? (response-code r-mcp-sa-scene) 200)
      (define mcp-sa-flags
        (hash-ref (hash-ref (hash-ref (hash-ref (response-json r-mcp-sa-scene) 'result) 'structuredContent) 'scene) 'flags))
      (check-true (hash-ref mcp-sa-flags 'authenticated))
      (check-equal? (hash-ref mcp-sa-flags 'session-role) "super_admin")
      (check-true (hash-ref mcp-sa-flags 'session-auth-enforced))

      (define r-mcp-sa-res
        (handler-sa (make-test-request "POST" "/api/mcp"
                                       (hasheq 'jsonrpc "2.0" 'id 21 'method "resources/read"
                                               'params (hasheq 'uri "lsl://server/scene"))
                                       auth-header)))
      (check-equal? (response-code r-mcp-sa-res) 200)
      (define mcp-sa-res-text
        (hash-ref (car (hash-ref (hash-ref (response-json r-mcp-sa-res) 'result) 'contents)) 'text))
      (define mcp-sa-res-flags (hash-ref (string->jsexpr mcp-sa-res-text) 'flags))
      (check-true (hash-ref mcp-sa-res-flags 'authenticated))
      (check-equal? (hash-ref mcp-sa-res-flags 'session-role) "super_admin")
      (check-true (hash-ref mcp-sa-res-flags 'session-auth-enforced))

      (define r-mcp-guest-res
        (handler-sa (make-test-request "POST" "/api/mcp"
                                       (hasheq 'jsonrpc "2.0" 'id 22 'method "resources/read"
                                               'params (hasheq 'uri "lsl://server/scene")))))
      (check-equal? (response-code r-mcp-guest-res) 200)
      (define mcp-guest-res-text
        (hash-ref (car (hash-ref (hash-ref (response-json r-mcp-guest-res) 'result) 'contents)) 'text))
      (define mcp-guest-res-flags (hash-ref (string->jsexpr mcp-guest-res-text) 'flags))
      (check-false (hash-ref mcp-guest-res-flags 'authenticated))
      (check-equal? (hash-ref mcp-guest-res-flags 'session-role) "guest")
      (check-true (hash-ref mcp-guest-res-flags 'session-auth-enforced))

      (define r-reset-sa
        (handler-sa (make-test-request "POST" "/api/reset" #f auth-header)))
      (check-equal? (response-code r-reset-sa) 200)
      (define reset-sa-flags (hash-ref (hash-ref (response-json r-reset-sa) 'scene) 'flags))
      (check-true (hash-ref reset-sa-flags 'authenticated))
      (check-equal? (hash-ref reset-sa-flags 'session-role) "super_admin")
      (check-true (hash-ref reset-sa-flags 'session-auth-enforced))

      ;; GAP-04: Unauthenticated GET /api/scene and MCP scene endpoints filter locked-room entities when #:admin-token is active
      (define r-guest-scene (handler-sa (make-test-request "GET" "/api/scene")))
      (check-equal? (response-code r-guest-scene) 200)
      (define guest-all-ids
        (map (lambda (t) (hash-ref t 'id))
             (hash-ref (hash-ref (response-json r-guest-scene) 'scene) 'allThings)))
      (check-false (member "velvet-ledger" guest-all-ids))
      (check-false (member "reserve-bourbon" guest-all-ids))
      (define r-authed-scene (handler-sa (make-test-request "GET" "/api/scene" #f auth-header)))
      (define authed-all-ids
        (map (lambda (t) (hash-ref t 'id))
             (hash-ref (hash-ref (response-json r-authed-scene) 'scene) 'allThings)))
      (check-not-false (member "velvet-ledger" authed-all-ids))

      (define r-mcp-guest-scene-tool
        (handler-sa (make-test-request "POST" "/api/mcp"
                                       (hasheq 'jsonrpc "2.0" 'id 23 'method "tools/call"
                                               'params (hasheq 'name "get_world_scene" 'arguments (hasheq))))))
      (define mcp-guest-tool-ids
        (map (lambda (t) (hash-ref t 'id))
             (hash-ref (hash-ref (hash-ref (hash-ref (response-json r-mcp-guest-scene-tool) 'result) 'structuredContent) 'scene) 'allThings)))
      (check-false (member "velvet-ledger" mcp-guest-tool-ids))
      (define mcp-guest-res-ids
        (map (lambda (t) (hash-ref t 'id))
             (hash-ref (string->jsexpr mcp-guest-res-text) 'allThings)))
      (check-false (member "velvet-ledger" mcp-guest-res-ids)))
    (lambda ()
      (disconnect conn-sa)))

  ;; GAP-04: Unauthenticated blog-wiki server with #:admin-token filters unpublished drafts from /api/scene and /api/mcp
  (define conn-blog (open-world-db ":memory:" blog-world-spec))
  (dynamic-wind
    void
    (lambda ()
      (define handler-blog
        (make-lsl-handler blog-world-spec conn-blog #:admin-token admin-secret))
      (define r-blog-guest (handler-blog (make-test-request "GET" "/api/scene")))
      (check-equal? (response-code r-blog-guest) 200)
      (define blog-guest-ids
        (map (lambda (t) (hash-ref t 'id))
             (hash-ref (hash-ref (response-json r-blog-guest) 'scene) 'allThings)))
      (check-false (member "wasm-roadmap-draft" blog-guest-ids))
      (check-not-false (member "compiler-notes" blog-guest-ids))

      (define r-blog-mcp-guest
        (handler-blog (make-test-request "POST" "/api/mcp"
                                         (hasheq 'jsonrpc "2.0" 'id 30 'method "tools/call"
                                                 'params (hasheq 'name "get_world_scene" 'arguments (hasheq))))))
      (define blog-mcp-guest-ids
        (map (lambda (t) (hash-ref t 'id))
             (hash-ref (hash-ref (hash-ref (hash-ref (response-json r-blog-mcp-guest) 'result) 'structuredContent) 'scene) 'allThings)))
      (check-false (member "wasm-roadmap-draft" blog-mcp-guest-ids))

      (define r-blog-authed (handler-blog (make-test-request "GET" "/api/scene" #f auth-header)))
      (define blog-authed-ids
        (map (lambda (t) (hash-ref t 'id))
             (hash-ref (hash-ref (response-json r-blog-authed) 'scene) 'allThings)))
      (check-not-false (member "wasm-roadmap-draft" blog-authed-ids))

      ;; GAP-11: Unpublished published:#f Post inside UNLOCKED Editorial Desk (/site) is hidden from guest GET /site, /site/posts, /site/posts/<id>, and /api/search
      (define r-create-unlocked-draft
        (handler-blog
         (make-test-request "POST" "/site/posts"
                            (hasheq 'id "desk-secret-draft"
                                    'title "Desk Secret Draft"
                                    'slug "desk-secret-draft"
                                    'body "Hidden unpublished draft in unlocked Editorial Desk."
                                    'published #f)
                            auth-header)))
      (check-equal? (response-code r-create-unlocked-draft) 201)

      (define r-guest-site (handler-blog (make-test-request "GET" "/site")))
      (check-equal? (response-code r-guest-site) 200)
      (define guest-site-msg (string-join (hash-ref (response-json r-guest-site) 'messages) " "))
      (check-false (string-contains? guest-site-msg "Desk Secret Draft"))

      (define r-guest-posts (handler-blog (make-test-request "GET" "/site/posts")))
      (check-equal? (response-code r-guest-posts) 200)
      (define guest-posts-msg (string-join (hash-ref (response-json r-guest-posts) 'messages) " "))
      (check-false (string-contains? guest-posts-msg "Desk Secret Draft"))
      (check-true (string-contains? guest-posts-msg "Racket Dispatch"))

      (define r-guest-draft-item (handler-blog (make-test-request "GET" "/site/posts/desk-secret-draft")))
      (check-equal? (response-code r-guest-draft-item) 404)

      (define r-guest-search (handler-blog (make-test-request "GET" "/api/search?q=Desk%20Secret")))
      (check-equal? (response-code r-guest-search) 200)
      (check-equal? (hash-ref (response-json r-guest-search) 'count) 0)

      ;; Authenticated bearer still sees the unpublished draft
      (define r-authed-posts (handler-blog (make-test-request "GET" "/site/posts" #f auth-header)))
      (check-equal? (response-code r-authed-posts) 200)
      (check-true (string-contains? (string-join (hash-ref (response-json r-authed-posts) 'messages) " ")
                                    "Desk Secret Draft"))

      ;; GAP-13 & GAP-14: Guest scene.log and vocabulary.visible-things omit unpublished drafts across /api/scene, /, /api/unknown, and MCP get_world_scene
      (define (vocab-has-id? vocab-hash target-id)
        (and (hash? vocab-hash)
             (pair? (memf (lambda (entry) (and (list? entry) (pair? entry) (equal? (car entry) target-id)))
                          (hash-ref vocab-hash 'visible-things '())))))

      (define r-gap13-scene (handler-blog (make-test-request "GET" "/api/scene")))
      (check-equal? (response-code r-gap13-scene) 200)
      (define j-gap13-scene (response-json r-gap13-scene))
      (check-equal? (hash-ref (hash-ref j-gap13-scene 'scene) 'log) '())
      (check-false (vocab-has-id? (hash-ref j-gap13-scene 'vocabulary) "desk-secret-draft"))
      (check-false (vocab-has-id? (hash-ref j-gap13-scene 'vocabulary) "wasm-roadmap-draft"))

      (define r-gap13-root (handler-blog (make-test-request "GET" "/")))
      (check-equal? (response-code r-gap13-root) 200)
      (define j-gap13-root (response-json r-gap13-root))
      (check-equal? (hash-ref (hash-ref j-gap13-root 'scene) 'log) '())
      (check-false (vocab-has-id? (hash-ref j-gap13-root 'vocabulary) "desk-secret-draft"))

      ;; Default enforce WAF blocks /api/unknown with 403 (zero scene/draft leak),
      ;; while shadow mode still reaches the 404 handler with empty log and filtered vocabulary.
      (define r-gap13-unk-waf (handler-blog (make-test-request "GET" "/api/unknown")))
      (check-equal? (response-code r-gap13-unk-waf) 403)
      (define j-gap13-unk-waf (response-json r-gap13-unk-waf))
      (check-equal? (hash-ref j-gap13-unk-waf 'ruleId) "waf-route-disallowed")
      (check-false (hash-has-key? j-gap13-unk-waf 'scene))

      (define handler-blog-shadow
        (make-lsl-handler blog-world-spec conn-blog #:admin-token admin-secret #:waf-mode "shadow"))
      (define r-gap13-unk (handler-blog-shadow (make-test-request "GET" "/api/unknown")))
      (check-equal? (response-code r-gap13-unk) 404)
      (define j-gap13-unk (response-json r-gap13-unk))
      (check-equal? (hash-ref (hash-ref j-gap13-unk 'scene) 'log) '())
      (check-false (vocab-has-id? (hash-ref j-gap13-unk 'vocabulary) "desk-secret-draft"))

      (define r-gap13-mcp
        (handler-blog (make-test-request "POST" "/api/mcp"
                                         (hasheq 'jsonrpc "2.0" 'id 31 'method "tools/call"
                                                 'params (hasheq 'name "get_world_scene" 'arguments (hasheq))))))
      (check-equal? (response-code r-gap13-mcp) 200)
      (define j-gap13-mcp
        (hash-ref (hash-ref (response-json r-gap13-mcp) 'result) 'structuredContent))
      (check-equal? (hash-ref (hash-ref j-gap13-mcp 'scene) 'log) '())
      (check-false (vocab-has-id? (hash-ref j-gap13-mcp 'vocabulary) "desk-secret-draft"))

      ;; Authenticated bearer still sees log and visible-things draft entry
      (define r-gap13-authed-scene (handler-blog (make-test-request "GET" "/api/scene" #f auth-header)))
      (define j-gap13-authed-scene (response-json r-gap13-authed-scene))
      (check-true (string-contains? (string-join (hash-ref (hash-ref j-gap13-authed-scene 'scene) 'log) " ")
                                    "Desk Secret Draft"))
      (check-true (vocab-has-id? (hash-ref j-gap13-authed-scene 'vocabulary) "desk-secret-draft")))
    (lambda ()
      (disconnect conn-blog))))

(test-case "POST /api/tts enforces auth, CORS, payload validation, and returns synthesized audio bytes"
  (define conn (open-world-db ":memory:" world-spec))
  (define admin-secret "tts-secret-token")
  (define auth-header
    (list (make-header #"Authorization"
                       (string->bytes/utf-8 (string-append "Bearer " admin-secret)))))
  (dynamic-wind
    void
    (lambda ()
      ;; 1. Unconfigured #:ai-tts-fn -> 501 + CORS
      (define h-unconf (make-lsl-handler world-spec conn #:cors-origin "https://lsl.updraft.work"))
      (define r-501 (h-unconf (make-test-request "POST" "/api/tts" (hasheq 'text "Hello"))))
      (check-equal? (response-code r-501) 501)
      (check-equal? (find-header-val r-501 #"Access-Control-Allow-Origin") "https://lsl.updraft.work")
      (check-equal? (hash-ref (response-json r-501) 'messages) '("TTS pipeline not configured."))

      ;; 2. Auth + validation + binary audio responses
      (define h-tts
        (make-lsl-handler
         world-spec
         conn
         #:admin-token admin-secret
         #:cors-origin "https://lsl.updraft.work"
         #:ai-tts-fn (lambda (params)
                       (define b (hash-ref params 'backend))
                       (cond
                         [(eq? b 'piper)
                          (hasheq 'ok #f
                                  'status 503
                                  'backend "piper"
                                  'messages (list "Piper model not found."))]
                         [(eq? b 'edge-tts)
                          (hasheq 'ok #t
                                  'status 200
                                  'backend "edge-tts"
                                  'mimeType "audio/mpeg"
                                  'audioBytes #"ID3-EDGE-BYTES")]
                         [else
                          (hasheq 'ok #t
                                  'status 200
                                  'backend "macos-say"
                                  'mimeType "audio/wav"
                                  'audioBytes #"RIFF-SAY-BYTES")]))))

      ;; Missing / bad Bearer token -> 401
      (check-equal? (response-code (h-tts (make-test-request "POST" "/api/tts" (hasheq 'text "Hi")))) 401)
      (check-equal? (response-code (h-tts (make-test-request "POST" "/api/tts"
                                                             (hasheq 'text "Hi")
                                                             (list (make-header #"Authorization" #"Bearer bad")))))
                    401)

      ;; Invalid text, backend, voice, rate -> 400
      (for ([bad-body (list (hasheq)
                            (hasheq 'text "   ")
                            (hasheq 'text (make-string 4097 #\a))
                            (hasheq 'text "Hi" 'backend "kokoro")
                            (hasheq 'text "Hi" 'voice "--evil")
                            (hasheq 'text "Hi" 'voice "bad/voice")
                            (hasheq 'text "Hi" 'backend "edge-tts" 'voice "Samantha (Enhanced)")
                            (hasheq 'text "Hi" 'voice "Kore\r")
                            (hasheq 'text "Hi" 'voice "Kore\n")
                            (hasheq 'text "Hi" 'voice "\r")
                            (hasheq 'text "Hi" 'voice "Kore\0")
                            (hasheq 'text "Hi" 'rate 9.5)
                            (hasheq 'text "Hi" 'rate "fast"))])
        (define r-bad (h-tts (make-test-request "POST" "/api/tts" bad-body auth-header)))
        (check-equal? (response-code r-bad) 400))

      ;; Non-UTF-8 raw body -> 400 Invalid JSON body. (no uncaught contract crash)
      (define r-bad-utf8
        (h-tts (make-test-request "POST" "/api/tts" #"\xff\xfe\xfd" auth-header)))
      (check-equal? (response-code r-bad-utf8) 400)
      (check-equal? (hash-ref (response-json r-bad-utf8) 'messages) '("Invalid JSON body."))

      ;; Missing Piper model file -> 503 Service Unavailable via make-request-tts-handler
      (define h-real-tts
        (make-lsl-handler world-spec
                          conn
                          #:admin-token admin-secret
                          #:ai-tts-fn (make-request-tts-handler)))
      (define env-copy (environment-variables-copy (current-environment-variables)))
      (environment-variables-set! env-copy #"LSL_PIPER_MODEL" #"/nonexistent/piper-missing-model.onnx")
      (define r-piper-missing
        (parameterize ([current-environment-variables env-copy])
          (h-real-tts (make-test-request "POST" "/api/tts"
                                         (hasheq 'text "Hi" 'backend "piper")
                                         auth-header))))
      (check-equal? (response-code r-piper-missing) 503)
      (check-false (hash-ref (response-json r-piper-missing) 'ok))

      ;; Oversized body (> 256 KB) -> 413
      (define big-body (string-append "{\"text\":\"" (make-string 262200 #\a) "\"}"))
      (define r-413 (h-tts (make-test-request "POST" "/api/tts" big-body auth-header)))
      (check-equal? (response-code r-413) 413)

      ;; Unavailable backend -> 503 JSON
      (define r-503
        (h-tts (make-test-request "POST" "/api/tts" (hasheq 'text "Hi" 'backend "piper") auth-header)))
      (check-equal? (response-code r-503) 503)
      (check-false (hash-ref (response-json r-503) 'ok))

      ;; Valid edge-tts -> 200 audio/mpeg + hardening headers + CORS
      (define r-mp3
        (h-tts (make-test-request "POST" "/api/tts"
                                  (hasheq 'text "Show some ID." 'backend "edge-tts" 'voice "en-GB-SoniaNeural" 'rate 1.1)
                                  auth-header)))
      (check-equal? (response-code r-mp3) 200)
      (check-equal? (response-mime r-mp3) #"audio/mpeg")
      (check-equal? (response-body-bytes r-mp3) #"ID3-EDGE-BYTES")
      (check-equal? (find-header-val r-mp3 #"Access-Control-Allow-Origin") "https://lsl.updraft.work")
      (check-equal? (find-header-val r-mp3 #"X-Content-Type-Options") "nosniff")
      (check-equal? (find-header-val r-mp3 #"Cache-Control") "no-store")
      (check-equal? (find-header-val r-mp3 #"X-LSL-TTS-Backend") "edge-tts")

      ;; Valid macos-say (including voice with spaces/parens) -> 200 audio/wav
      (define r-wav
        (h-tts (make-test-request "POST" "/api/tts"
                                  (hasheq 'text "Show some ID." 'backend "macos-say" 'voice "Samantha (Enhanced)")
                                  auth-header)))
      (check-equal? (response-code r-wav) 200)
      (check-equal? (response-mime r-wav) #"audio/wav")
      (check-equal? (response-body-bytes r-wav) #"RIFF-SAY-BYTES")
      (check-equal? (find-header-val r-wav #"X-LSL-TTS-Backend") "macos-say"))
    (lambda ()
      (disconnect conn))))

(test-case "GAP-19: guest-thing-hidden? omits examine-guarded published records in unlocked rooms from vocabulary and room/kind routes"
  (define src
    (string-append
     "Title is \"Examine Guard Parity\".\n"
     "Desk is a room at \"/desk\".\n"
     "A post is a kind of thing. A post has a boolean called published.\n"
     "Secret Note is a post in Desk with published true.\n"
     "The description of Secret Note is \"Classified.\".\n"
     "Public Note is a post in Desk with published true.\n"
     "The description of Public Note is \"Open.\".\n"
     "Before examining Secret Note when the player is not authenticated: refuse 401 with \"Authentication required.\".\n"))
  (define cres (compile-lsl-source src))
  (check-true (lsl-compile-result-ok? cres))
  (define custom-spec (lsl-compile-result-spec cres))
  (define admin-secret "gap19-admin-token")
  (define auth-header
    (list (make-header #"Authorization"
                       (string->bytes/utf-8 (string-append "Bearer " admin-secret)))))
  (define conn (open-world-db ":memory:" custom-spec))
  (dynamic-wind
    void
    (lambda ()
      (define handler (make-lsl-handler custom-spec conn #:admin-token admin-secret))
      (define (vocab-has-id? vocab-hash target-id)
        (and (hash? vocab-hash)
             (pair? (memf (lambda (entry) (and (list? entry) (pair? entry) (equal? (car entry) target-id)))
                          (hash-ref vocab-hash 'visible-things '())))))

      ;; Guest GET /api/scene omits Secret Note from both scene and vocabulary.visible-things
      (define r-guest-scene (handler (make-test-request "GET" "/api/scene")))
      (check-equal? (response-code r-guest-scene) 200)
      (define j-guest-scene (response-json r-guest-scene))
      (define guest-scene-ids
        (map (lambda (t) (hash-ref t 'id))
             (hash-ref (hash-ref j-guest-scene 'scene) 'things)))
      (check-false (member "secret-note" guest-scene-ids))
      (check-not-false (member "public-note" guest-scene-ids))
      (check-false (vocab-has-id? (hash-ref j-guest-scene 'vocabulary) "secret-note"))
      (check-true (vocab-has-id? (hash-ref j-guest-scene 'vocabulary) "public-note"))

      ;; Guest GET /desk and GET /desk/posts omit Secret Note from messages
      (define r-guest-desk (handler (make-test-request "GET" "/desk")))
      (check-equal? (response-code r-guest-desk) 200)
      (define guest-desk-msg (string-join (hash-ref (response-json r-guest-desk) 'messages) " "))
      (check-false (string-contains? guest-desk-msg "Secret Note"))
      (check-true (string-contains? guest-desk-msg "Public Note"))

      (define r-guest-posts (handler (make-test-request "GET" "/desk/posts")))
      (check-equal? (response-code r-guest-posts) 200)
      (define guest-posts-msg (string-join (hash-ref (response-json r-guest-posts) 'messages) " "))
      (check-false (string-contains? guest-posts-msg "Secret Note"))
      (check-true (string-contains? guest-posts-msg "Public Note"))

      ;; Direct item examine still refuses 401
      (define r-guest-item (handler (make-test-request "GET" "/desk/posts/secret-note")))
      (check-equal? (response-code r-guest-item) 401)

      ;; Authenticated bearer sees Secret Note in vocabulary, /desk, /desk/posts, and /desk/posts/secret-note
      (define r-authed-scene (handler (make-test-request "GET" "/api/scene" #f auth-header)))
      (check-equal? (response-code r-authed-scene) 200)
      (check-true (vocab-has-id? (hash-ref (response-json r-authed-scene) 'vocabulary) "secret-note"))

      (define r-authed-desk (handler (make-test-request "GET" "/desk" #f auth-header)))
      (check-true (string-contains? (string-join (hash-ref (response-json r-authed-desk) 'messages) " ") "Secret Note"))

      (define r-authed-posts (handler (make-test-request "GET" "/desk/posts" #f auth-header)))
      (check-true (string-contains? (string-join (hash-ref (response-json r-authed-posts) 'messages) " ") "Secret Note"))

      (define r-authed-item (handler (make-test-request "GET" "/desk/posts/secret-note" #f auth-header)))
      (check-equal? (response-code r-authed-item) 200))
    (lambda ()
      (disconnect conn))))

(test-case "GET /feed.xml serves RSS 2.0 XML omitting unpublished drafts and comment threads"
  (define src
    (string-append
     "Title is \"Server RSS Feed Test\".\n"
     "Desk is a room at \"/blog\".\n"
     "A Post is a kind of content.\n"
     "A Post has a text called title and a unique slug called slug and a markdown called body and a boolean called published.\n"
     "A Comment is a kind of content.\n"
     "A Comment has a text called author and a text called target-slug and a markdown called body and a boolean called published.\n"
     "Public Post is a Post in Desk with title \"Live & Escaped <Post>\" and slug \"public-post\" and body \"Hello feed.\" and published true.\n"
     "Hidden Draft is a Post in Desk with title \"Secret Draft Title\" and slug \"hidden-draft\" and body \"Private.\" and published false.\n"
     "Reply Comment is a Comment in Desk with author \"Bob\" and target-slug \"public-post\" and body \"Excluded from RSS.\" and published true.\n"))
  (define cres (compile-lsl-source src))
  (check-true (lsl-compile-result-ok? cres))
  (define rss-spec (lsl-compile-result-spec cres))
  (define conn (open-world-db ":memory:" rss-spec))
  (dynamic-wind
    void
    (lambda ()
      (define handler (make-lsl-handler rss-spec conn))
      (define r-feed (handler (make-test-request "GET" "/feed.xml")))
      (check-equal? (response-code r-feed) 200)
      (check-equal? (response-mime r-feed) #"application/rss+xml; charset=utf-8")
      (define xml (bytes->string/utf-8 (response-body-bytes r-feed)))
      (check-true (string-contains? xml "<rss version=\"2.0\">"))
      (check-true (string-contains? xml "Live &amp; Escaped &lt;Post&gt;"))
      (check-false (string-contains? xml "Secret Draft Title"))
      (check-false (string-contains? xml "Excluded from RSS.")))
    (lambda ()
      (disconnect conn))))

(test-case "Native Racket server WAF middleware, LSL_WAF_MODE/LSL_WAF_RECORD, and /api/admin/waf/* endpoints"
  (define conn (open-world-db ":memory:" world-spec))
  (define admin-secret "waf-adm-tok")
  (define auth-header
    (list (make-header #"Authorization"
                       (string->bytes/utf-8 (string-append "Bearer " admin-secret)))))
  (define tmp-record (make-temporary-file "lsl-waf-rec-~a.jsonl"))
  (dynamic-wind
    void
    (lambda ()
      (define handler
        (make-lsl-handler world-spec
                          conn
                          #:admin-token admin-secret
                          #:waf-record-path (path->string tmp-record)))

      ;; Unauthenticated /api/admin/waf/* returns 401
      (check-equal? (response-code (handler (make-test-request "GET" "/api/admin/waf/status"))) 401)
      (check-equal? (response-code (handler (make-test-request "POST" "/api/admin/waf/mode" (hasheq 'mode "shadow")))) 401)

      ;; Enforce mode blocks probes, unknown routes, and bad Unicode with redacted recording
      (define r-probe
        (handler (make-test-request "GET" "/.env" #f
                                    (list (make-header #"Cookie" #"sess=secret-cookie-123")))))
      (check-equal? (response-code r-probe) 403)
      (check-equal? (hash-ref (response-json r-probe) 'ruleId) "waf-probe-path")

      (define r-unknown
        (handler (make-test-request "GET" "/api/search?q=ale&extraKey=1")))
      (check-equal? (response-code r-unknown) 400)
      (check-equal? (hash-ref (response-json r-unknown) 'ruleId) "waf-query-key-disallowed")

      ;; Check JSONL recording never contains Cookie or Authorization values
      (define rec-text (file->string tmp-record))
      (check-true (string-contains? rec-text "waf-probe-path"))
      (check-false (string-contains? rec-text "secret-cookie-123"))

      ;; Admin status shows denied groups & counts
      (define r-status (handler (make-test-request "GET" "/api/admin/waf/status" #f auth-header)))
      (check-equal? (response-code r-status) 200)
      (define j-status (response-json r-status))
      (check-equal? (hash-ref j-status 'mode) "enforce")
      (check-true (>= (hash-ref (hash-ref j-status 'counts) 'denied) 2))
      (check-true (pair? (hash-ref j-status 'deniedGroups)))

      ;; 1-click approve narrow query key shape succeeds and unblocks /api/search?q=ale&extraKey=1
      (define q-group
        (for/first ([g (in-list (hash-ref j-status 'deniedGroups))]
                    #:when (equal? (hash-ref g 'ruleId) "waf-query-key-disallowed"))
          g))
      (check-not-false q-group)
      (define r-approve
        (handler (make-test-request "POST" "/api/admin/waf/approve"
                                    (hasheq 'fingerprint (hash-ref q-group 'fingerprint))
                                    auth-header)))
      (check-equal? (response-code r-approve) 200)
      (check-true (hash-ref (response-json r-approve) 'approved))
      (check-equal? (response-code (handler (make-test-request "GET" "/api/search?q=ale&extraKey=1"))) 200)

      ;; Approving non-promotable probe shape (/.env) is refused with 400
      (define probe-group
        (for/first ([g (in-list (hash-ref j-status 'deniedGroups))]
                    #:when (equal? (hash-ref g 'ruleId) "waf-probe-path"))
          g))
      (check-not-false probe-group)
      (check-equal?
       (response-code (handler (make-test-request "POST" "/api/admin/waf/approve"
                                                  (hasheq 'fingerprint (hash-ref probe-group 'fingerprint))
                                                  auth-header)))
       400)

      ;; Dismiss removes probe group
      (define r-dismiss
        (handler (make-test-request "POST" "/api/admin/waf/dismiss"
                                    (hasheq 'fingerprint (hash-ref probe-group 'fingerprint))
                                    auth-header)))
      (check-equal? (response-code r-dismiss) 200)

      ;; Switch mode to learn, capture traffic, and export json / caddy / cf
      (define r-mode
        (handler (make-test-request "POST" "/api/admin/waf/mode" (hasheq 'mode "learn") auth-header)))
      (check-equal? (response-code r-mode) 200)
      (check-equal? (hash-ref (response-json r-mode) 'mode) "learn")

      (check-equal? (response-code (handler (make-test-request "GET" "/api/scene"))) 200)
      (define j-learn (response-json (handler (make-test-request "GET" "/api/admin/waf/status" #f auth-header))))
      (check-true (pair? (hash-ref j-learn 'learnedShapes)))

      (define r-exp-json (handler (make-test-request "GET" "/api/admin/waf/export?format=json" #f auth-header)))
      (check-equal? (response-code r-exp-json) 200)
      (check-equal? (hash-ref (response-json r-exp-json) 'format) "json")

      (define r-exp-caddy (handler (make-test-request "GET" "/api/admin/waf/export?format=caddy" #f auth-header)))
      (check-equal? (response-code r-exp-caddy) 200)
      (check-true (string-contains? (hash-ref (response-json r-exp-caddy) 'snippet) "(lsl_waf) {"))

      (define r-exp-cf (handler (make-test-request "GET" "/api/admin/waf/export?format=cf" #f auth-header)))
      (check-equal? (response-code r-exp-cf) 200)
      (check-equal? (hash-ref (hash-ref (response-json r-exp-cf) 'ruleset) 'phase) "http_request_firewall_custom"))
    (lambda ()
      (disconnect conn)
      (when (file-exists? tmp-record)
        (delete-file tmp-record)))))
