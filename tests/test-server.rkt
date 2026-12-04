#lang racket/base

(require rackunit
         db
         json
         net/url
         racket/file
         racket/path
         racket/promise
         racket/runtime-path
         web-server/http
         (only-in "../examples/leftys-crud-bar.lsl" world-spec)
         "../adapters/server/db.rkt"
         "../adapters/server/http.rkt")

(define-runtime-path real-web-dir "../adapters/browser/web")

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

      (define r-trav (handler (make-test-request "GET" "/assets/../app.js")))
      (check-equal? (response-code r-trav) 403))
    (lambda ()
      (disconnect conn))))
