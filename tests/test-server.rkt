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
         "../adapters/server/db.rkt"
         "../adapters/server/http.rkt")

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
       '("/app.js" "/transport.js" "/storage.js"))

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
      ;; "ale" hits House Ale via FTS5 first, plus Dumpster ("stale") via core/search infix merge.
      (define r-ale (handler (make-test-request "GET" "/api/search?q=ale")))
      (check-equal? (response-code r-ale) 200)
      (check-equal? (find-header-val r-ale #"Access-Control-Allow-Origin") "*")
      (define j-ale (response-json r-ale))
      (check-true (hash-ref j-ale 'ok))
      (check-equal? (hash-ref j-ale 'query) "ale")
      (check-equal? (hash-ref j-ale 'count) 2)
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

      ;; 4. Authenticate + travel + CRUD updates both /api/sitemap and /api/search.
      (handler (make-test-request "POST" "/api/action" (hasheq 'command "take id card")))
      (handler (make-test-request "POST" "/api/action" (hasheq 'command "use id card")))
      (handler (make-test-request "POST" "/api/action" (hasheq 'command "go west")))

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

      ;; MCP allows read-only tools/list & get_world_scene but blocks run_world_command without token
      (define r-mcp-ro
        (handler (make-test-request "POST" "/api/mcp"
                                    (hasheq 'jsonrpc "2.0" 'id 1 'method "tools/call"
                                            'params (hasheq 'name "get_world_scene" 'arguments (hasheq))))))
      (check-equal? (response-code r-mcp-ro) 200)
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
      (check-equal? (hash-ref sa-flags 'session-role) "super_admin"))
    (lambda ()
      (disconnect conn-sa))))
