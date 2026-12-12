#lang racket/base

(require db
         json
         racket/port
         racket/string
         racket/path
         racket/file
         web-server/http
         web-server/servlet-env
         net/url
         "../../core/world.rkt"
         "../../core/actions.rkt"
         "../../core/rulebooks.rkt"
         "../../core/parser.rkt"
         "../../core/search.rkt"
         "../../core/lsl-compiler.rkt"
         "../../core/tal-html-parse.rkt"
         "../../core/tal-metal.rkt"
         "../../core/tal-context.rkt"
         "../../core/tal-builtins.rkt"
         "../../core/waf.rkt"
         "db.rkt"
         "telemetry.rkt"
         "waf-store.rkt")

(provide
 make-lsl-handler
 start-lsl-server)

;; ---------------------------------------------------------------------------
;; JSON & Payload Normalization Helpers
;; ---------------------------------------------------------------------------

(define (->jsexpr v)
  (cond
    [(hash? v)
     (for/fold ([acc (hasheq)])
               ([(k val) (in-hash v)])
       (define sym-k
         (cond
           [(symbol? k) k]
           [(string? k) (string->symbol k)]
           [else (string->symbol (format "~a" k))]))
       (hash-set acc sym-k (->jsexpr val)))]
    [(list? v) (map ->jsexpr v)]
    [(eq? v 'null) 'null]
    [(symbol? v) (symbol->string v)]
    [(or (string? v) (number? v) (boolean? v)) v]
    [else (format "~a" v)]))

(define (json-val->scheme v)
  (cond
    [(eq? v 'null) #f]
    [(hash? v)
     (for/fold ([acc (hasheq)])
               ([(k val) (in-hash v)])
       (define sym-k
         (cond
           [(symbol? k) k]
           [(string? k) (string->symbol k)]
           [else (string->symbol (format "~a" k))]))
       (hash-set acc sym-k (json-val->scheme val)))]
    [(list? v) (map json-val->scheme v)]
    [else v]))

(define (json-payload->hasheq v)
  (define normalized (json-val->scheme v))
  (if (hash? normalized) normalized (hasheq)))

(define max-json-body-bytes 262144)
(define max-voice-body-bytes (* 10 1024 1024))
(define current-db-sema (make-parameter #f))

(define (call-with-db-lock thunk)
  (define sema (current-db-sema))
  (if sema
      (call-with-semaphore sema thunk)
      (thunk)))

(define (read-json-body req)
  (define raw (request-post-data/raw req))
  (cond
    [(or (not raw) (= (bytes-length raw) 0))
     (values (hasheq) #f)]
    [(> (bytes-length raw) max-json-body-bytes)
     (values #f 'too-large)]
    [else
     (with-handlers ([exn:fail?
                      (lambda (_e)
                        (values #f "Invalid JSON body."))])
       (define trimmed (str-trim (bytes->string/utf-8 raw)))
       (if (string=? trimmed "")
           (values (hasheq) #f)
           (let ([parsed (bytes->jsexpr raw)])
             (cond
               [(eq? parsed 'null) (values (hasheq) #f)]
               [(hash? parsed) (values (json-payload->hasheq parsed) #f)]
               [else (values #f "JSON body must be an object.")]))))]))

(define (json-body-err-status err)
  (if (eq? err 'too-large) 413 400))

(define (json-body-err-message err)
  (if (eq? err 'too-large) "JSON body exceeds 256 KB limit." err))

;; ---------------------------------------------------------------------------
;; HTTP Request, Auth & CORS Helpers
;; ---------------------------------------------------------------------------

(define (normalize-optional-string val)
  (cond
    [(not val) #f]
    [(string? val)
     (let ([trimmed (str-trim val)])
       (if (string=? trimmed "") #f trimmed))]
    [else #f]))

(define (make-cors-headers cors-origin admin-token)
  (define origin-bytes
    (if cors-origin
        (string->bytes/utf-8 cors-origin)
        #"*"))
  (define allow-headers-bytes
    (if (or cors-origin admin-token)
        #"Content-Type, Authorization"
        #"Content-Type"))
  (define base
    (list (make-header #"Access-Control-Allow-Origin" origin-bytes)
          (make-header #"Access-Control-Allow-Methods" #"GET, POST, PUT, PATCH, DELETE, OPTIONS")
          (make-header #"Access-Control-Allow-Headers" allow-headers-bytes)))
  (if cors-origin
      (append base (list (make-header #"Vary" #"Origin")))
      base))

(define (constant-time-bytes=? a b)
  (define len-a (bytes-length a))
  (define len-b (bytes-length b))
  (define max-len (max len-a len-b))
  (let loop ([i 0] [diff (if (= len-a len-b) 0 1)])
    (if (= i max-len)
        (= diff 0)
        (let ([ba (if (< i len-a) (bytes-ref a i) 0)]
              [bb (if (< i len-b) (bytes-ref b i) 0)])
          (loop (+ i 1) (bitwise-ior diff (bitwise-xor ba bb)))))))

(define (extract-bearer-token req)
  (let loop ([hs (request-headers/raw req)])
    (cond
      [(null? hs) #f]
      [(string=? (string-downcase (bytes->string/utf-8 (header-field (car hs))))
                 "authorization")
       (define raw (str-trim (bytes->string/utf-8 (header-value (car hs)))))
       (define m (regexp-match #px"(?i:^Bearer\\s+(.+)$)" raw))
       (and m (str-trim (cadr m)))]
      [else (loop (cdr hs))])))

(define (authorized-bearer? req expected-token)
  (and expected-token
       (let ([provided (extract-bearer-token req)])
         (and provided
              (constant-time-bytes=? (string->bytes/utf-8 provided)
                                     (string->bytes/utf-8 expected-token))))))

(define (strip-transient-session-flags state #:strip-authenticated? [strip-auth? #f])
  (define flags (world-state-flags state))
  (define clean0
    (hash-remove
     (hash-remove
      (hash-remove
       (hash-remove flags 'session-user-id)
       'session-handle)
      'session-role)
     'session-auth-enforced))
  (define clean
    (if strip-auth?
        (hash-remove clean0 'authenticated)
        clean0))
  (world-state (world-state-spec state)
               (world-state-current-room state)
               (world-state-things state)
               (world-state-relations state)
               clean
               (world-state-next-id state)
               (world-state-log state)))

(define (normalize-super-admin-emails v)
  (cond
    [(list? v)
     (filter (lambda (s) (and (string? s) (not (string=? (str-trim s) ""))))
             (map (lambda (s) (string-downcase (str-trim (format "~a" s)))) v))]
    [(string? v)
     (filter (lambda (s) (not (string=? s "")))
             (map (lambda (p) (string-downcase (str-trim p)))
                  (string-split v ",")))]
    [else '()]))

(define (apply-server-session-flags state admin-token? bearer-ok? [super-admin-configured? #f])
  (if (not admin-token?)
      state
      (let* ([f0 (world-state-flags state)]
             [f1 (hash-set f0 'authenticated (if bearer-ok? #t #f))]
             [f2 (hash-set f1 'session-role
                           (if bearer-ok?
                               (if super-admin-configured? "super_admin" "admin")
                               "guest"))]
             [f3 (hash-set f2 'session-auth-enforced #t)])
        (world-state (world-state-spec state)
                     (world-state-current-room state)
                     (world-state-things state)
                     (world-state-relations state)
                     f3
                     (world-state-next-id state)
                     (world-state-log state)))))

(define (status->reason-bytes status)
  (case status
    [(200) #"OK"]
    [(201) #"Created"]
    [(204) #"No Content"]
    [(400) #"Bad Request"]
    [(401) #"Unauthorized"]
    [(403) #"Forbidden"]
    [(404) #"Not Found"]
    [(405) #"Method Not Allowed"]
    [(409) #"Conflict"]
    [(413) #"Payload Too Large"]
    [(414) #"URI Too Long"]
    [(422) #"Unprocessable Entity"]
    [(431) #"Request Header Fields Too Large"]
    [(500) #"Internal Server Error"]
    [(501) #"Not Implemented"]
    [(502) #"Bad Gateway"]
    [(503) #"Service Unavailable"]
    [else (if (< status 400) #"OK" #"Error")]))

(define (json-response status data [extra-headers '()])
  (response/full status
                 (status->reason-bytes status)
                 (current-seconds)
                 #"application/json; charset=utf-8"
                 extra-headers
                 (list (jsexpr->bytes (->jsexpr data)))))

(define (xml-escape s)
  (define raw (if (string? s) s (format "~a" s)))
  (let* ([s1 (string-replace raw "&" "&amp;")]
         [s2 (string-replace s1 "<" "&lt;")]
         [s3 (string-replace s2 ">" "&gt;")]
         [s4 (string-replace s3 "\"" "&quot;")]
         [s5 (string-replace s4 "'" "&apos;")])
    s5))

(define (comment-thing? th)
  (eq? (thing-inst-kind th) 'comment))

(define (world-rss-xml spec state)
  (define title (world-spec-title spec))
  (define desc (let ([sub (world-spec-subtitle spec)])
                 (if (non-empty-string? sub) sub title)))
  (define guest-state (guest-filtered-state state))
  (define items
    (for/list ([th (in-hash-values (world-state-things guest-state))]
               #:when (and (not (comment-thing? th))
                           (let ([props (thing-inst-properties th)])
                             (and (not (eq? (hash-ref props 'published #t) #f))
                                  (or (world-kind-is-content? spec (thing-inst-kind th))
                                      (hash-has-key? props 'body)
                                      (hash-has-key? props 'summary))))))
      (define props (thing-inst-properties th))
      (define item-title (let ([t (hash-ref props 'title #f)])
                           (if (string? t) t (thing-inst-name th))))
      (define item-slug (let ([sl (hash-ref props 'slug #f)])
                          (if (string? sl) sl (symbol->string (thing-inst-id th)))))
      (define item-body (let ([b (or (hash-ref props 'summary #f)
                                     (hash-ref props 'body #f)
                                     (thing-inst-description th))])
                          (if (string? b) b "")))
      (define item-link (format "/?wiki=~a" item-slug))
      (format "    <item>\n      <title>~a</title>\n      <link>~a</link>\n      <guid isPermaLink=\"false\">~a</guid>\n      <description>~a</description>\n    </item>"
              (xml-escape item-title)
              (xml-escape item-link)
              (xml-escape item-slug)
              (xml-escape item-body))))
  (string->bytes/utf-8
   (string-append
    "<?xml version=\"1.0\" encoding=\"UTF-8\"?>\n"
    "<rss version=\"2.0\">\n"
    "  <channel>\n"
    (format "    <title>~a</title>\n" (xml-escape title))
    "    <link>/</link>\n"
    (format "    <description>~a</description>\n" (xml-escape desc))
    (string-join items "\n")
    (if (null? items) "" "\n")
    "  </channel>\n"
    "</rss>\n")))

(define (rss-response spec state [extra-headers '()])
  (response/full 200
                 #"OK"
                 (current-seconds)
                 #"application/rss+xml; charset=utf-8"
                 extra-headers
                 (list (world-rss-xml spec state))))

(define (request-wants-tal-html? spec req)
  (define q (url-query (request-uri req)))
  (define fmt-pair (assq 'format q))
  (define fmt (and fmt-pair (string? (cdr fmt-pair)) (string-downcase (string-trim (cdr fmt-pair)))))
  (cond
    [(equal? fmt "html") #t]
    [(equal? fmt "json") #f]
    [else
     (define accept-hdr
       (for/or ([h (in-list (request-headers/raw req))])
         (and (string=? (string-downcase (bytes->string/utf-8 (header-field h))) "accept")
              (string-downcase (bytes->string/utf-8 (header-value h))))))
     (and accept-hdr
          (string-contains? accept-hdr "text/html")
          (or (string=? (world-spec-deploy-surface spec) "web")
              (member (string-downcase (or (world-spec-design spec) ""))
                      '("corporate-wiki" "docs-handbook"))
              (not (string=? (string-trim (or (world-spec-template spec) "")) ""))))]))

(define (visible-public-things spec state)
  (define gstate (guest-filtered-state state))
  (for/list ([th (in-list (world-things-list gstate))]
             #:when (and (not (comment-thing? th))
                         (not (eq? (hash-ref (thing-inst-properties th) 'published #t) #f))))
    th))

(define (find-public-record things slug-or-id)
  (define needle (string-downcase (string-trim slug-or-id)))
  (for/or ([th (in-list things)])
    (define props (thing-inst-properties th))
    (define slug (string-downcase (format "~a" (hash-ref props 'slug ""))))
    (define id-str (string-downcase (symbol->string (thing-inst-id th))))
    (and (or (string=? slug needle) (string=? id-str needle)) th)))

(define (render-tal-html-response spec state #:record [rec #f] #:is-home? [home? #t] #:extra-headers [extra-headers '()])
  (define gstate (guest-filtered-state state))
  (define all-list (for/list ([th (in-list (world-things-list gstate))]
                              #:when (not (eq? (hash-ref (thing-inst-properties th) 'published #t) #f)))
                     th))
  (define pub-things (visible-public-things spec state))
  (define built
    (build-tal-context
     (hasheq 'title (world-spec-title spec)
             'subtitle (world-spec-subtitle spec)
             'intro (world-spec-intro spec)
             'base-site-path ""
             'site-param "local"
             'things pub-things
             'all-things all-list
             'routes (world-rooms-list spec)
             'record rec
             'revisions '()
             'site-version 1
             'updated-at ""
             'slot-overrides (world-spec-slot-overrides spec)
             'layout-bindings (world-spec-layout-bindings spec)
             'static-mode? #f
             'is-home? home?)))
  (define layout-name (hash-ref built 'layoutName (if home? "landing" "sidebar-toc")))
  (define slot-overrides (hash-ref built 'slotOverrides (world-spec-slot-overrides spec)))
  (define layout-bindings (hash-ref built 'layoutBindings (world-spec-layout-bindings spec)))
  (define ctx (hash-ref built 'context (hash)))
  (define tmpl-key (resolve-template-key (world-spec-template spec)
                                         (world-spec-design spec)
                                         layout-name
                                         layout-bindings))
  (define target-sxml (hash-ref builtin-tal-templates tmpl-key
                                (hash-ref builtin-tal-templates "corporate-page.html")))
  (define out-sxml (render-tal-metal-sxml target-sxml ctx
                                          #:templates-sxml builtin-tal-templates
                                          #:slot-overrides slot-overrides))
  (define html-str (sxml->html-string out-sxml))
  (response/full 200
                 #"OK"
                 (current-seconds)
                 #"text/html; charset=utf-8"
                 extra-headers
                 (list (string->bytes/utf-8 html-str))))

(define (empty-response status [extra-headers '()])
  (response/full status
                 (status->reason-bytes status)
                 (current-seconds)
                 #"text/plain; charset=utf-8"
                 extra-headers
                 '()))

(define (request-method-string req)
  (string-upcase (bytes->string/utf-8 (request-method req))))

(define (path/param->segment pp)
  (define p (path/param-path pp))
  (cond
    [(eq? p 'up) ".."]
    [(eq? p 'same) "."]
    [(string? p) p]
    [else (format "~a" p)]))

(define (request-raw-segments req)
  (define raw (map path/param->segment (url-path (request-uri req))))
  ;; Drop a single trailing empty segment produced by "/" or "/foo/"
  (let loop ([xs raw] [acc '()])
    (cond
      [(null? xs) (reverse acc)]
      [(and (null? (cdr xs)) (string=? (car xs) "")) (reverse acc)]
      [else (loop (cdr xs) (cons (car xs) acc))])))

(define (request-path-string req)
  (define segs (request-raw-segments req))
  (if (null? segs)
      "/"
      (string-append "/" (string-join segs "/"))))

(define (api-path? path-str)
  (or (string=? path-str "/api")
      (str-prefix? path-str "/api/")))

;; ---------------------------------------------------------------------------
;; Static File Serving
;; ---------------------------------------------------------------------------

(define (static-mime-type file-path)
  (define ext
    (let ([e (path-get-extension file-path)])
      (if e (string-downcase (bytes->string/utf-8 e)) "")))
  (cond
    [(string=? ext ".html") #"text/html; charset=utf-8"]
    [(string=? ext ".css") #"text/css; charset=utf-8"]
    [(or (string=? ext ".js") (string=? ext ".mjs")) #"application/javascript; charset=utf-8"]
    [(string=? ext ".svg") #"image/svg+xml"]
    [(string=? ext ".png") #"image/png"]
    [(string=? ext ".webp") #"image/webp"]
    [(string=? ext ".json") #"application/json; charset=utf-8"]
    [(string=? ext ".webmanifest") #"application/manifest+json; charset=utf-8"]
    [(string=? ext ".mod") #"application/octet-stream"]
    [else #"application/octet-stream"]))

(define (allowed-root-static-file? name)
  (define lower (string-downcase name))
  (or (string-suffix? lower ".html")
      (string-suffix? lower ".css")
      (string-suffix? lower ".js")
      (string-suffix? lower ".mjs")
      (string-suffix? lower ".svg")
      (string-suffix? lower ".png")
      (string-suffix? lower ".webp")
      (string-suffix? lower ".json")
      (string-suffix? lower ".webmanifest")))

(define (static-route-segments? segs)
  (cond
    [(null? segs) #t] ; "/" -> index.html
    [(ormap unsafe-segment? segs) #t] ; caught as 403 inside serve-static-file
    [(member (car segs) '("assets" "js" "auth" "modes" "stage" "styles" "templates")) (pair? (cdr segs))]
    [(null? (cdr segs)) (allowed-root-static-file? (car segs))]
    [else #f]))

(define (unsafe-segment? seg)
  (or (string=? seg "")
      (string=? seg ".")
      (string=? seg "..")
      (str-contains? seg "..")
      (str-contains? seg "\\")
      (str-contains? seg "/")))

(define (path-within-dir? root-dir candidate)
  (define root-parts (explode-path (simple-form-path root-dir)))
  (define cand-parts (explode-path (simple-form-path candidate)))
  (and (>= (length cand-parts) (length root-parts))
       (let loop ([rp root-parts] [cp cand-parts])
         (cond
           [(null? rp) #t]
           [(equal? (car rp) (car cp)) (loop (cdr rp) (cdr cp))]
           [else #f]))))

(define static-security-headers
  (list
   (make-header #"X-Content-Type-Options" #"nosniff")
   (make-header #"X-Frame-Options" #"DENY")
   (make-header #"Referrer-Policy" #"no-referrer")
   (make-header
    #"Content-Security-Policy"
    #"default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' https: data: blob:; media-src 'self' data: blob:; connect-src 'self'; font-src 'self'; frame-ancestors 'none'; base-uri 'self'; object-src 'none'")))

(define (serve-static-file static-dir segs)
  (define rel-segs (if (null? segs) (list "index.html") segs))
  (cond
    [(ormap unsafe-segment? rel-segs)
     (json-response 403 (hasheq 'ok #f 'status 403 'messages (list "Forbidden static path.")))]
    [else
     (define root-path (simple-form-path static-dir))
     (define candidate (apply build-path root-path rel-segs))
     (define resolved-root (simple-form-path (resolve-path root-path)))
     (define resolved-cand (simple-form-path (resolve-path candidate)))
     (cond
       [(or (not (path-within-dir? root-path candidate))
            (not (path-within-dir? resolved-root resolved-cand)))
        (json-response 403 (hasheq 'ok #f 'status 403 'messages (list "Forbidden static path.")))]
       [(not (file-exists? candidate))
        (json-response 404 (hasheq 'ok #f 'status 404 'messages (list "Static file not found.")))]
       [else
        (define content (file->bytes candidate))
        (response/full 200
                       #"OK"
                       (current-seconds)
                       (static-mime-type candidate)
                       static-security-headers
                       (list content))])]))

;; ---------------------------------------------------------------------------
;; Action Result Serialization & Execution
;; ---------------------------------------------------------------------------

(define current-guest-filter? (make-parameter #f))

(define (guest-thing-visible? state tid tkind rid pub-val)
  (cond
    [(eq? pub-val #f) #f]
    [(not tid) #f]
    [(eq? pub-val #t)
     (let-values ([(ex-ok? _st _msgs _act)
                   (check-action-before-and-check
                    state
                    (action 'examine tid #f (hasheq 'expected-kind (or tkind 'thing))))])
       ex-ok?)]
    [else
     (let-values ([(ok? _st _msgs _act)
                   (search-hit-auth-status state
                                           (search-hit tid (or tkind 'thing) "" rid 0 ""))])
       ok?)]))

(define (guest-visible-thing-hash? state t-hash)
  (define props (hash-ref t-hash "properties" (hash)))
  (define pub-val (if (hash? props) (hash-ref props "published" 'unset) 'unset))
  (define tid (as-sym (hash-ref t-hash "id" #f)))
  (define tkind (as-sym (hash-ref t-hash "kind" #f)))
  (define raw-rid (hash-ref t-hash "roomId" #f))
  (define rid (and (string? raw-rid) (as-sym raw-rid)))
  (guest-thing-visible? state tid tkind rid pub-val))

(define (filter-scene-for-guest state scene)
  (if (not (current-guest-filter?))
      scene
      (let* ([all-ts (filter (lambda (th) (guest-visible-thing-hash? state th))
                             (hash-ref scene "allThings" '()))]
             [room-ts (filter (lambda (th) (guest-visible-thing-hash? state th))
                              (hash-ref scene "things" '()))]
             [inv-ts (filter (lambda (th) (guest-visible-thing-hash? state th))
                             (hash-ref scene "inventory" '()))]
             [vis-ids (for/fold ([s (hash)]) ([th (in-list all-ts)])
                        (define id-str (hash-ref th "id" #f))
                        (if id-str (hash-set s id-str #t) s))]
             [raw-revs (hash-ref scene "revisions" (hash))]
             [clean-revs (for/fold ([acc (hash)]) ([(k v) (in-hash raw-revs)])
                           (if (hash-has-key? vis-ids k)
                               (hash-set acc k v)
                               acc))])
        (hash-set
         (hash-set
          (hash-set
           (hash-set
            (hash-set scene "allThings" all-ts)
            "things" room-ts)
           "inventory" inv-ts)
          "revisions" clean-revs)
         "log" '()))))

(define (scene-data-for-request state)
  (filter-scene-for-guest state (build-scene-data state)))

(define (guest-thing-hidden? state t)
  (define pub-val (hash-ref (thing-inst-properties t) 'published 'unset))
  (not (guest-thing-visible? state
                             (thing-inst-id t)
                             (thing-inst-kind t)
                             (thing-inst-room-id t)
                             pub-val)))

(define (guest-filtered-state state)
  (if (not (current-guest-filter?))
      state
      (let ([kept (for/fold ([acc (hasheq)]) ([t (in-list (world-things-list state))])
                    (if (guest-thing-hidden? state t)
                        acc
                        (hash-set acc (thing-inst-id t) t)))])
        (world-state (world-state-spec state)
                     (world-state-current-room state)
                     kept
                     (world-state-relations state)
                     (world-state-flags state)
                     (world-state-next-id state)
                     '()))))

(define (vocabulary-for-request state)
  (valid-vocabulary (guest-filtered-state state)))

(define (action-result->payload res #:include-vocab? [include-vocab? #t] #:resolved-target-id [resolved-id #f])
  (define st (action-result-state res))
  (define base
    (hasheq 'ok (if (action-result-ok? res) #t #f)
            'status (action-result-status res)
            'messages (action-result-messages res)
            'diffs (->jsexpr (action-result-diffs res))
            'scene (->jsexpr (filter-scene-for-guest st (action-result-scene res)))))
  (define with-vocab
    (if include-vocab?
        (hash-set base 'vocabulary (->jsexpr (vocabulary-for-request st)))
        base))
  (if (and (string? resolved-id) (not (string=? resolved-id "")))
      (hash-set with-vocab 'resolvedTargetId resolved-id)
      with-vocab))

(define (finish-action-response conn res
                                #:include-vocab? [include-vocab? #t]
                                #:headers [headers '()]
                                #:persist? [persist? #t]
                                #:strip-session-flags? [strip-session? #f]
                                #:resolved-target-id [resolved-id #f])
  (when (and persist? (action-result-ok? res))
    (define st-to-save
      (if strip-session?
          (strip-transient-session-flags (action-result-state res) #:strip-authenticated? #t)
          (action-result-state res)))
    (call-with-db-lock (lambda () (save-world-state! conn st-to-save))))
  (json-response (action-result-status res)
                 (action-result->payload res #:include-vocab? include-vocab? #:resolved-target-id resolved-id)
                 headers))

(define (error-with-scene status msg state headers #:include-vocab? [include-vocab? #t])
  (define base
    (hasheq 'ok #f
            'status status
            'messages (list msg)
            'diffs '()
            'scene (->jsexpr (scene-data-for-request state))))
  (json-response status
                 (if include-vocab?
                     (hash-set base 'vocabulary (->jsexpr (vocabulary-for-request state)))
                     base)
                 headers))

(define (run-command-string conn state raw-cmd headers #:strip-session-flags? [strip-session? #f])
  (define parsed (parse-command state raw-cmd))
  (cond
    [(parse-ok? parsed)
     (define act (parse-ok-action parsed))
     (define res (execute-action state act))
     (define direct-sym (as-sym (action-direct act)))
     (define resolved-id
       (and direct-sym
            (world-get-thing state direct-sym)
            (symbol->string direct-sym)))
     (finish-action-response conn res
                             #:include-vocab? #t
                             #:headers headers
                             #:strip-session-flags? strip-session?
                             #:resolved-target-id resolved-id)]
    [(parse-ambiguous? parsed)
     (json-response 400
                    (hasheq 'ok #f
                            'status 400
                            'messages (list (parse-ambiguous-prompt parsed))
                            'candidates (parse-ambiguous-candidates parsed)
                            'diffs '()
                            'scene (->jsexpr (scene-data-for-request state))
                            'vocabulary (->jsexpr (vocabulary-for-request state)))
                    headers)]
    [(parse-error? parsed)
     (error-with-scene 400 (parse-error-message parsed) state headers)]
    [else
     (error-with-scene 400 "Unable to parse command." state headers)]))

(define (non-empty-token val)
  (cond
    [(not val) #f]
    [(symbol? val) val]
    [(string? val) (if (string=? (str-trim val) "") #f val)]
    [else val]))

(define (handle-api-action conn state body headers #:strip-session-flags? [strip-session? #f])
  (define cmd (hash-ref body 'command #f))
  (define verb-raw (hash-ref body 'verb #f))
  (cond
    [(and cmd (string? cmd))
     (run-command-string conn state cmd headers #:strip-session-flags? strip-session?)]
    [verb-raw
     (define verb-sym (as-sym verb-raw))
     (if (not verb-sym)
         (error-with-scene 400 "Invalid 'verb' in request body." state headers)
         (let* ([direct (non-empty-token (hash-ref body 'direct #f))]
                [indirect (non-empty-token (hash-ref body 'indirect #f))]
                [payload (json-payload->hasheq (hash-ref body 'payload (hasheq)))]
                [res (execute-action state (action verb-sym direct indirect payload))])
           (finish-action-response conn res
                                   #:include-vocab? #t
                                   #:headers headers
                                   #:strip-session-flags? strip-session?)))]
    [else
     (error-with-scene 400 "Missing 'command' or 'verb' in request body." state headers)]))

(define (handle-api-intent conn state body ai-intent-fn headers #:strip-session-flags? [strip-session? #f])
  (define raw-text (hash-ref body 'text #f))
  (cond
    [(or (not raw-text)
         (not (string? raw-text))
         (string=? (str-trim raw-text) ""))
     (error-with-scene 400 "Missing 'text' in request body." state headers)]
    [(not ai-intent-fn)
     (run-command-string conn state raw-text headers #:strip-session-flags? strip-session?)]
    [else
     (define ai-out (ai-intent-fn state raw-text))
     (cond
       [(not ai-out)
        (run-command-string conn state raw-text headers #:strip-session-flags? strip-session?)]
       [(action-result? ai-out)
        (finish-action-response conn ai-out
                                #:include-vocab? #t
                                #:headers headers
                                #:strip-session-flags? strip-session?)]
       [(action? ai-out)
        (define res (execute-action state ai-out))
        (finish-action-response conn res
                                #:include-vocab? #t
                                #:headers headers
                                #:strip-session-flags? strip-session?)]
       [(parse-ok? ai-out)
        (define res (execute-action state (parse-ok-action ai-out)))
        (finish-action-response conn res
                                #:include-vocab? #t
                                #:headers headers
                                #:strip-session-flags? strip-session?)]
       [(parse-ambiguous? ai-out)
        (json-response 400
                       (hasheq 'ok #f
                               'status 400
                               'messages (list (parse-ambiguous-prompt ai-out))
                               'candidates (parse-ambiguous-candidates ai-out)
                               'diffs '()
                               'scene (->jsexpr (scene-data-for-request state))
                               'vocabulary (->jsexpr (vocabulary-for-request state)))
                       headers)]
       [(parse-error? ai-out)
        (error-with-scene 400 (parse-error-message ai-out) state headers)]
       [(hash? ai-out)
        (define norm (json-payload->hasheq ai-out))
        (if (hash-has-key? norm 'verb)
            (handle-api-action conn state norm headers #:strip-session-flags? strip-session?)
            (json-response (hash-ref norm 'status 200) norm headers))]
       [else
        (error-with-scene 500 "Unexpected response from AI intent handler." state headers)])]))

(define (invoke-voice-fn ai-voice-fn req state conn)
  (cond
    [(procedure-arity-includes? ai-voice-fn 3) (ai-voice-fn req state conn)]
    [(procedure-arity-includes? ai-voice-fn 2) (ai-voice-fn req state)]
    [(procedure-arity-includes? ai-voice-fn 1) (ai-voice-fn req)]
    [else (ai-voice-fn)]))

(define (handle-api-voice conn state req ai-voice-fn headers #:strip-session-flags? [strip-session? #f])
  (if (not ai-voice-fn)
      (json-response 501
                     (hasheq 'ok #f
                             'status 501
                             'messages (list "Voice pipeline not configured."))
                     headers)
      (let ([voice-out (invoke-voice-fn ai-voice-fn req state conn)])
        (cond
          [(response? voice-out) voice-out]
          [(action-result? voice-out)
           (finish-action-response conn voice-out
                                   #:include-vocab? #t
                                   #:headers headers
                                   #:strip-session-flags? strip-session?)]
          [(hash? voice-out)
           (define norm (json-payload->hasheq voice-out))
           (json-response (hash-ref norm 'status 200) norm headers)]
          [else
           (error-with-scene 500 "Unexpected response from voice handler." state headers)]))))

(define valid-tts-backends '("auto" "edge-tts" "piper" "macos-say" "say"))
(define max-tts-text-chars 4096)

(define (tts-error-response status msg headers)
  (json-response status
                 (hasheq 'ok #f 'status status 'messages (list msg))
                 headers))

(define (has-tts-control-chars? s)
  (or (for/or ([c (in-string s)]) (char=? c #\nul))
      (str-contains? s "\r")
      (str-contains? s "\n")))

(define (valid-http-tts-voice? v [backend-str "auto"])
  (and (string? v)
       (not (has-tts-control-chars? v))
       (let ([trimmed (str-trim v)])
         (and (not (string=? trimmed ""))
              (<= (string-length trimmed) 128)
              (not (char=? (string-ref trimmed 0) #\-))
              (not (str-contains? trimmed "/"))
              (not (str-contains? trimmed "\\"))
              (if (equal? backend-str "edge-tts")
                  (regexp-match? #px"^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$" trimmed)
                  (regexp-match? #px"^[A-Za-z0-9][A-Za-z0-9 ._()_-]{0,127}$" trimmed))))))

(define (invoke-tts-fn ai-tts-fn params req)
  (if (procedure-arity-includes? ai-tts-fn 2)
      (ai-tts-fn params req)
      (ai-tts-fn params)))

(define (handle-api-tts req ai-tts-fn headers)
  (if (not ai-tts-fn)
      (tts-error-response 501 "TTS pipeline not configured." headers)
      (let-values ([(body err) (read-json-body req)])
        (cond
          [err
           (tts-error-response (json-body-err-status err) (json-body-err-message err) headers)]
          [else
           (define raw-text (hash-ref body 'text #f))
           (define raw-backend (hash-ref body 'backend #f))
           (define raw-voice (hash-ref body 'voice #f))
           (define raw-rate (hash-ref body 'rate #f))
           (define text-ok?
             (and (string? raw-text)
                  (let ([t (str-trim raw-text)])
                    (and (not (string=? t ""))
                         (<= (string-length raw-text) max-tts-text-chars)
                         (not (for/or ([c (in-string raw-text)]) (char=? c #\nul)))))))
           (define backend-str
             (cond
               [(not raw-backend) "auto"]
               [(symbol? raw-backend) (string-downcase (symbol->string raw-backend))]
               [(string? raw-backend)
                (let ([t (string-downcase (str-trim raw-backend))])
                  (if (string=? t "") "auto" t))]
               [else #f]))
           (define backend-ok?
             (and backend-str (member backend-str valid-tts-backends)))
           (define voice-ok?
             (cond
               [(not raw-voice) #t]
               [(string? raw-voice)
                (and (not (has-tts-control-chars? raw-voice))
                     (if (string=? (str-trim raw-voice) "")
                         #t
                         (valid-http-tts-voice? raw-voice (or backend-str "auto"))))]
               [else #f]))
           (define rate-ok?
             (cond
               [(not raw-rate) #t]
               [(and (rational? raw-rate) (<= 0.5 raw-rate 2.0)) #t]
               [else #f]))
           (cond
             [(not text-ok?)
              (tts-error-response 400 "text must be a non-empty string up to 4096 characters." headers)]
             [(not backend-ok?)
              (tts-error-response 400 "Invalid TTS backend." headers)]
             [(not voice-ok?)
              (tts-error-response 400 "Invalid TTS voice." headers)]
             [(not rate-ok?)
              (tts-error-response 400 "rate must be a finite number between 0.5 and 2.0." headers)]
             [else
              (define voice-val
                (and (string? raw-voice)
                     (let ([t (str-trim raw-voice)])
                       (and (not (string=? t "")) t))))
              (define params
                (hasheq 'text raw-text
                        'backend (string->symbol backend-str)
                        'voice voice-val
                        'rate raw-rate))
              (define tts-out (invoke-tts-fn ai-tts-fn params req))
              (cond
                [(response? tts-out) tts-out]
                [(hash? tts-out)
                 (define audio-bytes (hash-ref tts-out 'audioBytes #f))
                 (if (and (hash-ref tts-out 'ok #f) (bytes? audio-bytes))
                     (let* ([mime-str (or (normalize-optional-string (hash-ref tts-out 'mimeType #f))
                                          "audio/wav")]
                            [used-backend (format "~a" (or (hash-ref tts-out 'backend #f) backend-str))]
                            [extra-headers
                             (append headers
                                     (list (make-header #"X-Content-Type-Options" #"nosniff")
                                           (make-header #"Cache-Control" #"no-store")
                                           (make-header #"X-LSL-TTS-Backend"
                                                        (string->bytes/utf-8 used-backend))))])
                       (response/full 200
                                      #"OK"
                                      (current-seconds)
                                      (string->bytes/utf-8 mime-str)
                                      extra-headers
                                      (list audio-bytes)))
                     (let* ([raw-status (hash-ref tts-out 'status 503)]
                            [status (if (exact-integer? raw-status) raw-status 503)])
                       (json-response status (json-payload->hasheq tts-out) headers)))]
                [else
                 (tts-error-response 500 "Unexpected response from TTS handler." headers)])])]))))

(define (search-hit->jsexpr hit)
  (hasheq 'id (symbol->string (search-hit-id hit))
          'kind (symbol->string (search-hit-kind hit))
          'title (search-hit-title hit)
          'roomId (if (search-hit-room-id hit)
                      (symbol->string (search-hit-room-id hit))
                      #f)
          'score (search-hit-score hit)
          'snippet (search-hit-snippet hit)))

(define (merge-search-hits db-hits core-hits)
  (define-values (rev-merged _seen)
    (for/fold ([acc (reverse db-hits)]
               [seen (for/fold ([s (hasheq)])
                               ([h (in-list db-hits)])
                       (hash-set s (search-hit-id h) #t))])
              ([h (in-list core-hits)])
      (define id (search-hit-id h))
      (if (hash-has-key? seen id)
          (values acc seen)
          (values (cons h acc) (hash-set seen id #t)))))
  (reverse rev-merged))

(define (handle-api-search conn state req headers)
  (define q-params (url-query (request-uri req)))
  (define q-pair (assq 'q q-params))
  (define kind-pair (assq 'kind q-params))
  (define kind-str
    (if (and kind-pair (string? (cdr kind-pair)))
        (str-trim (cdr kind-pair))
        ""))
  (define kind-sym
    (if (string=? kind-str "")
        #f
        (normalize-id kind-str)))
  (define kind-json
    (if kind-sym (symbol->string kind-sym) #f))
  (cond
    [(or (not q-pair) (not (cdr q-pair)))
     (json-response 400
                    (hasheq 'ok #f
                            'status 400
                            'messages (list "Missing 'q' query parameter.")
                            'query ""
                            'kind #f
                            'count 0
                            'hits '())
                    headers)]
    [else
     (define trimmed-q (str-trim (cdr q-pair)))
     (cond
       [(string=? trimmed-q "")
        (json-response 200
                       (hasheq 'ok #t
                               'status 200
                               'query ""
                               'kind kind-json
                               'count 0
                               'hits '())
                       headers)]
       [else
        (define db-hits (search-world-db conn state trimmed-q kind-sym))
        (define core-hits (search-world state trimmed-q kind-sym))
        (define raw-hits (merge-search-hits db-hits core-hits))
        (define hits
          (for/list ([h (in-list raw-hits)]
                     #:when (let-values ([(ok? _st _msgs _act) (search-hit-auth-status state h)])
                              (and ok?
                                   (or (not (current-guest-filter?))
                                       (let ([t (world-get-thing state (search-hit-id h))])
                                         (or (not t) (not (guest-thing-hidden? state t))))))))
            h))
        (define hits-json (map search-hit->jsexpr hits))
        (json-response 200
                       (hasheq 'ok #t
                               'status 200
                               'query trimmed-q
                               'kind kind-json
                               'count (length hits-json)
                               'hits hits-json)
                       headers)])]))

;; ---------------------------------------------------------------------------
;; Native Racket MCP JSON-RPC 2.0 Endpoint (/api/mcp)
;; ---------------------------------------------------------------------------

(define mcp-protocol-version "2024-11-05")

(define (mcp-rpc-ok id result headers)
  (json-response 200
                 (hasheq 'jsonrpc "2.0"
                         'id (if (eq? id 'missing) 'null id)
                         'result result)
                 headers))

(define (mcp-rpc-err id code message headers)
  (json-response 200
                 (hasheq 'jsonrpc "2.0"
                         'id (if (eq? id 'missing) 'null id)
                         'error (hasheq 'code code 'message message))
                 headers))

(define (mcp-tool-content payload #:error? [err? #f])
  (define text-json (bytes->string/utf-8 (jsexpr->bytes (->jsexpr payload))))
  (define base
    (hasheq 'content (list (hasheq 'type "text" 'text text-json))
            'structuredContent payload))
  (if err? (hash-set base 'isError #t) base))

(define native-mcp-tools
  (list
   (hasheq 'name "get_world_scene"
           'description "Get current room scene, things, kinds schema, and vocabulary from SQLite world state."
           'inputSchema (hasheq 'type "object" 'properties (hasheq) 'additionalProperties #f))
   (hasheq 'name "get_sitemap"
           'description "Get room routes, exits, and guard lock status."
           'inputSchema (hasheq 'type "object" 'properties (hasheq) 'additionalProperties #f))
   (hasheq 'name "search_world"
           'description "Search records and entities in the live SQLite FTS world."
           'inputSchema (hasheq 'type "object"
                                'required (list "query")
                                'properties (hasheq 'query (hasheq 'type "string")
                                                    'kind (hasheq 'type "string"))
                                'additionalProperties #f))
   (hasheq 'name "run_world_command"
           'description "Run a text parser command through core/ rulebooks and persist valid state transitions."
           'inputSchema (hasheq 'type "object"
                                'required (list "command")
                                'properties (hasheq 'command (hasheq 'type "string"))
                                'additionalProperties #f))
   (hasheq 'name "run_world_action"
           'description "Run a structured (verb, direct, indirect, payload) action through core/ rulebooks."
           'inputSchema (hasheq 'type "object"
                                'required (list "verb")
                                'properties (hasheq 'verb (hasheq 'type "string")
                                                    'direct (hasheq 'type "string")
                                                    'indirect (hasheq 'type "string")
                                                    'payload (hasheq 'type "object"))
                                'additionalProperties #f))
   (hasheq 'name "compile_lsl_spec"
           'description "Compile and validate #lang lsl source text."
           'inputSchema (hasheq 'type "object"
                                'required (list "lslSource")
                                'properties (hasheq 'lslSource (hasheq 'type "string"))
                                'additionalProperties #f))))

(define (unauthorized-bearer-response headers)
  (json-response 401
                 (hasheq 'ok #f
                         'status 401
                         'messages (list "Authorization Bearer token required."))
                 headers))

(define (handle-api-mcp conn spec req headers
                        #:admin-token? [admin-token? #f]
                        #:bearer-ok? [bearer-ok? #t]
                        #:super-admin-configured? [super-admin-configured? #f])
  (define method-str (request-method-string req))
  (define (mcp-session-state)
    (apply-server-session-flags (load-world-state conn spec)
                                admin-token?
                                bearer-ok?
                                super-admin-configured?))
  (define (save-mcp-state! st)
    (call-with-db-lock
     (lambda ()
       (save-world-state! conn
                          (if admin-token?
                              (strip-transient-session-flags st #:strip-authenticated? #t)
                              st)))))
  (cond
    [(string=? method-str "GET")
     (json-response 200
                    (hasheq 'ok #t
                            'protocol "mcp"
                            'protocolVersion mcp-protocol-version
                            'endpoint "/api/mcp"
                            'scope "native-server"
                            'title (world-spec-title spec)
                            'tools (map (lambda (t) (hash-ref t 'name)) native-mcp-tools))
                    headers)]
    [(string=? method-str "POST")
     (define-values (body err) (read-json-body req))
     (cond
       [(eq? err 'too-large)
        (json-response 413
                       (hasheq 'jsonrpc "2.0"
                               'id 'null
                               'error (hasheq 'code -32600 'message (json-body-err-message err)))
                       headers)]
       [err (mcp-rpc-err 'null -32700 err headers)]
       [(not (equal? (hash-ref body 'jsonrpc #f) "2.0"))
        (mcp-rpc-err (hash-ref body 'id 'null) -32600 "Invalid JSON-RPC 2.0 request." headers)]
       [else
        (define rpc-method (hash-ref body 'method #f))
        (define rpc-id (hash-ref body 'id 'missing))
        (define params (json-payload->hasheq (hash-ref body 'params (hasheq))))
        (cond
          [(or (equal? rpc-method "notifications/initialized") (equal? rpc-method "initialized"))
           (if (eq? rpc-id 'missing)
               (empty-response 202 headers)
               (mcp-rpc-ok rpc-id (hasheq) headers))]
          [(equal? rpc-method "ping")
           (mcp-rpc-ok rpc-id (hasheq) headers)]
          [(equal? rpc-method "initialize")
           (mcp-rpc-ok rpc-id
                       (hasheq 'protocolVersion mcp-protocol-version
                               'capabilities (hasheq 'tools (hasheq) 'resources (hasheq))
                               'serverInfo (hasheq 'name "leisure-suit-laravel-native-mcp"
                                                   'version "3.0.0"
                                                   'worldTitle (world-spec-title spec)))
                       headers)]
          [(equal? rpc-method "tools/list")
           (mcp-rpc-ok rpc-id (hasheq 'tools native-mcp-tools) headers)]
          [(equal? rpc-method "resources/list")
           (mcp-rpc-ok rpc-id
                       (hasheq 'resources
                               (list (hasheq 'uri "lsl://server/scene"
                                             'name (string-append (world-spec-title spec) " Scene")
                                             'mimeType "application/json")
                                     (hasheq 'uri "lsl://server/sitemap"
                                             'name (string-append (world-spec-title spec) " Sitemap")
                                             'mimeType "application/json")))
                       headers)]
          [(equal? rpc-method "resources/read")
           (define uri (hash-ref params 'uri ""))
           (define st (mcp-session-state))
           (cond
             [(equal? uri "lsl://server/scene")
              (define txt (bytes->string/utf-8 (jsexpr->bytes (->jsexpr (scene-data-for-request st)))))
              (mcp-rpc-ok rpc-id (hasheq 'contents (list (hasheq 'uri uri 'mimeType "application/json" 'text txt))) headers)]
             [(equal? uri "lsl://server/sitemap")
              (define txt (bytes->string/utf-8 (jsexpr->bytes (->jsexpr (build-sitemap-data st)))))
              (mcp-rpc-ok rpc-id (hasheq 'contents (list (hasheq 'uri uri 'mimeType "application/json" 'text txt))) headers)]
             [else
              (mcp-rpc-err rpc-id -32004 (format "Unknown resource URI: ~a" uri) headers)])]
          [(equal? rpc-method "tools/call")
           (define tool-name (hash-ref params 'name ""))
           (define mutating-tool?
             (or (equal? tool-name "run_world_command")
                 (equal? tool-name "run_world_action")))
           (if (and admin-token? mutating-tool? (not bearer-ok?))
               (unauthorized-bearer-response headers)
               (let* ([args (json-payload->hasheq (hash-ref params 'arguments (hasheq)))]
                      [state (mcp-session-state)])
                 (cond
                   [(equal? tool-name "get_world_scene")
                    (mcp-rpc-ok rpc-id
                                (mcp-tool-content (hasheq 'scene (->jsexpr (scene-data-for-request state))
                                                          'vocabulary (->jsexpr (vocabulary-for-request state))))
                                headers)]
                   [(equal? tool-name "get_sitemap")
                    (mcp-rpc-ok rpc-id
                                (mcp-tool-content (->jsexpr (build-sitemap-data state)))
                                headers)]
                   [(equal? tool-name "search_world")
                    (define q (str-trim (format "~a" (hash-ref args 'query ""))))
                    (define kind-raw (hash-ref args 'kind #f))
                    (define kind-sym (and kind-raw (string? kind-raw) (not (string=? (str-trim kind-raw) "")) (normalize-id kind-raw)))
                    (define db-hits (if (string=? q "") '() (search-world-db conn state q kind-sym)))
                    (define core-hits (if (string=? q "") '() (search-world state q kind-sym)))
                    (define raw-hits (merge-search-hits db-hits core-hits))
                    (define hits
                      (for/list ([h (in-list raw-hits)]
                                 #:when (let-values ([(ok? _st _msgs _act) (search-hit-auth-status state h)])
                                          (and ok?
                                               (or (not (current-guest-filter?))
                                                   (let ([t (world-get-thing state (search-hit-id h))])
                                                     (or (not t) (not (guest-thing-hidden? state t))))))))
                        h))
                    (define hits-json (map search-hit->jsexpr hits))
                    (mcp-rpc-ok rpc-id (mcp-tool-content (hasheq 'query q 'count (length hits-json) 'hits hits-json)) headers)]
                   [(equal? tool-name "run_world_command")
                    (define cmd (format "~a" (hash-ref args 'command "")))
                    (define parsed (parse-command state cmd))
                    (cond
                      [(parse-ok? parsed)
                       (define res (execute-action state (parse-ok-action parsed)))
                       (when (action-result-ok? res) (save-mcp-state! (action-result-state res)))
                       (mcp-rpc-ok rpc-id (mcp-tool-content (action-result->payload res) #:error? (not (action-result-ok? res))) headers)]
                      [(parse-ambiguous? parsed)
                       (mcp-rpc-ok rpc-id (mcp-tool-content (hasheq 'ok #f 'status 400 'messages (list (parse-ambiguous-prompt parsed))) #:error? #t) headers)]
                      [else
                       (mcp-rpc-ok rpc-id (mcp-tool-content (hasheq 'ok #f 'status 400 'messages (list "Unable to parse command.")) #:error? #t) headers)])]
                   [(equal? tool-name "run_world_action")
                    (define verb-sym (as-sym (hash-ref args 'verb #f)))
                    (if (not verb-sym)
                        (mcp-rpc-err rpc-id -32602 "Missing 'verb'." headers)
                        (let* ([direct (non-empty-token (hash-ref args 'direct #f))]
                               [indirect (non-empty-token (hash-ref args 'indirect #f))]
                               [payload (json-payload->hasheq (hash-ref args 'payload (hasheq)))]
                               [res (execute-action state (action verb-sym direct indirect payload))])
                          (when (action-result-ok? res) (save-mcp-state! (action-result-state res)))
                          (mcp-rpc-ok rpc-id (mcp-tool-content (action-result->payload res) #:error? (not (action-result-ok? res))) headers)))]
                   [(equal? tool-name "compile_lsl_spec")
                    (define src (hash-ref args 'lslSource ""))
                    (define cres (compile-lsl-source (if (string? src) src "")))
                    (define ok? (lsl-compile-result-ok? cres))
                    (define out
                      (if ok?
                          (let ([cspec (lsl-compile-result-spec cres)])
                            (hasheq 'ok #t
                                    'title (world-spec-title cspec)
                                    'intro (world-spec-intro cspec)
                                    'roomCount (length (world-rooms-list cspec))
                                    'kindCount (length (world-kinds-list cspec))))
                          (hasheq 'ok #f
                                  'errors (map (lambda (e)
                                                 (hasheq 'line (lsl-compile-error-line e)
                                                         'column (lsl-compile-error-column e)
                                                         'message (lsl-compile-error-message e)))
                                               (lsl-compile-result-errors cres)))))
                    (mcp-rpc-ok rpc-id (mcp-tool-content out #:error? (not ok?)) headers)]
                   [else
                    (mcp-rpc-err rpc-id -32601 (format "Unknown MCP tool: ~a" tool-name) headers)])))]
          [else
           (mcp-rpc-err rpc-id -32601 (format "Unsupported MCP method: ~a" rpc-method) headers)])])]
    [else
     (json-response 405 (hasheq 'ok #f 'status 405 'messages (list "Method not allowed for /api/mcp.")) headers)]))

;; ---------------------------------------------------------------------------
;; Handler Factory & Servlet Entry Point
;; ---------------------------------------------------------------------------

(define (normalize-static-dir static-dir)
  (and static-dir
       (not (and (string? static-dir) (string=? static-dir "")))
       (simple-form-path static-dir)))

(define (make-lsl-handler spec conn
                          #:static-dir [static-dir #f]
                          #:ai-intent-fn [ai-intent-fn #f]
                          #:ai-voice-fn [ai-voice-fn #f]
                          #:ai-tts-fn [ai-tts-fn #f]
                          #:admin-token [admin-token #f]
                          #:cors-origin [cors-origin #f]
                          #:super-admin-emails [super-admin-emails '()]
                          #:waf-mode [waf-mode #f]
                          #:waf-record-path [waf-record-path #f]
                          #:waf-allowed-scripts [waf-allowed-scripts #f])
  (define resolved-static-dir (normalize-static-dir static-dir))
  (define resolved-admin-token (normalize-optional-string admin-token))
  (define resolved-cors-origin (normalize-optional-string cors-origin))
  (define resolved-super-admins (normalize-super-admin-emails super-admin-emails))
  (define super-admin-configured? (pair? resolved-super-admins))
  (define active-cors-headers (make-cors-headers resolved-cors-origin resolved-admin-token))
  (define admin-token? (and resolved-admin-token #t))
  (define db-sema (make-semaphore 1))
  (define telemetry-col (make-telemetry-collector))
  (define waf-rt (make-waf-runtime spec
                                   #:mode waf-mode
                                   #:allowed-scripts waf-allowed-scripts
                                   #:record-path waf-record-path))
  (lambda (req)
    (define req-start-ms (current-inexact-milliseconds))
    (define bearer-ok? (if admin-token? (authorized-bearer? req resolved-admin-token) #t))
    (parameterize ([current-db-sema db-sema]
                   [current-guest-filter? (and admin-token? (not bearer-ok?))])
      (define method-str (request-method-string req))
      (define segs (request-raw-segments req))
      (define path-str (request-path-string req))
      (define is-api? (api-path? path-str))
      (define resp-headers (if is-api? active-cors-headers '()))
      (define waf-dec (waf-runtime-evaluate-http-request! waf-rt req))
      (define (session-state)
        (apply-server-session-flags (load-world-state conn spec)
                                    admin-token?
                                    bearer-ok?
                                    super-admin-configured?))
      (define res
        (cond
        [(not (waf-decision-allow? waf-dec))
         (json-response (waf-decision-status waf-dec)
                        (hasheq 'ok #f
                                'status (waf-decision-status waf-dec)
                                'ruleId (waf-decision-rule-id waf-dec)
                                'wafMode (waf-decision-mode waf-dec)
                                'messages (list (waf-decision-reason waf-dec)))
                        resp-headers)]

        [(string=? method-str "OPTIONS")
         (empty-response 204 active-cors-headers)]

        ;; API routes
        [(and (string=? method-str "GET") (string=? path-str "/api/scene"))
         (define state (session-state))
         (json-response 200
                        (hasheq 'scene (->jsexpr (scene-data-for-request state))
                                'vocabulary (->jsexpr (vocabulary-for-request state))
                                'superAdminConfigured super-admin-configured?
                                'superAdminCount (length resolved-super-admins))
                        resp-headers)]

        [(and (string=? method-str "GET") (string=? path-str "/api/worlds"))
         (define state (session-state))
         (define scene-jsexpr (->jsexpr (scene-data-for-request state)))
         (define title-str (world-spec-title spec))
         (define slug-id (symbol->string (normalize-id title-str)))
         (define kinds-hash (hash-ref scene-jsexpr 'kinds (hasheq)))
         (json-response 200
                        (hasheq 'worlds
                                (list (hasheq 'id slug-id
                                              'title title-str
                                              'intro (world-spec-intro spec)
                                              'routeCount (length (world-rooms-list spec))
                                              'kinds (map symbol->string (hash-keys kinds-hash)))))
                        resp-headers)]

        [(and (string=? method-str "GET") (string=? path-str "/api/blueprint"))
         (define state (session-state))
         (define scene-jsexpr (->jsexpr (scene-data-for-request state)))
         (define sitemap-jsexpr (->jsexpr (build-sitemap-data state)))
         (define title-str (world-spec-title spec))
         (define slug-id (symbol->string (normalize-id title-str)))
         (json-response 200
                        (hasheq 'worldId slug-id
                                'title title-str
                                'subtitle (world-spec-subtitle spec)
                                'intro (world-spec-intro spec)
                                'defaultMode (world-spec-default-mode spec)
                                'defaultScope (world-spec-default-scope spec)
                                'theme (world-spec-theme spec)
                                'mapTheme (hash-ref scene-jsexpr 'mapTheme #f)
                                'createKinds (hash-ref scene-jsexpr 'createKinds '())
                                'initialRoom (symbol->string (world-spec-initial-room spec))
                                'routes (hash-ref sitemap-jsexpr 'rooms '())
                                'models (hash-values (hash-ref scene-jsexpr 'kinds (hasheq)))
                                'relations '()
                                'rules '()
                                'lslSource "")
                        resp-headers)]

        [(and (string=? method-str "GET") (string=? path-str "/api/sitemap"))
         (define state (session-state))
         (json-response 200
                        (->jsexpr (build-sitemap-data state))
                        resp-headers)]

        [(and (string=? method-str "GET") (string=? path-str "/api/search"))
         (handle-api-search conn (session-state) req resp-headers)]

        [(and (string=? method-str "POST") (string=? path-str "/api/action"))
         (if (and admin-token? (not bearer-ok?))
             (unauthorized-bearer-response resp-headers)
             (let ([state (session-state)])
               (define-values (body err) (read-json-body req))
               (if err
                   (error-with-scene (json-body-err-status err) (json-body-err-message err) state resp-headers)
                   (handle-api-action conn state body resp-headers
                                      #:strip-session-flags? admin-token?))))]

        [(and (string=? method-str "POST") (string=? path-str "/api/intent"))
         (if (and admin-token? (not bearer-ok?))
             (unauthorized-bearer-response resp-headers)
             (let ([state (session-state)])
               (define-values (body err) (read-json-body req))
               (if err
                   (error-with-scene (json-body-err-status err) (json-body-err-message err) state resp-headers)
                   (handle-api-intent conn state body ai-intent-fn resp-headers
                                      #:strip-session-flags? admin-token?))))]

        [(and (string=? method-str "POST") (string=? path-str "/api/voice"))
         (if (and admin-token? (not bearer-ok?))
             (unauthorized-bearer-response resp-headers)
             (let ([state (session-state)]
                   [raw-voice (request-post-data/raw req)])
               (if (and raw-voice (> (bytes-length raw-voice) max-voice-body-bytes))
                   (error-with-scene 413 "Voice upload exceeds 10 MB limit." state resp-headers)
                   (handle-api-voice conn state req ai-voice-fn resp-headers
                                     #:strip-session-flags? admin-token?))))]

        [(and (string=? method-str "POST") (string=? path-str "/api/tts"))
         (if (and admin-token? (not bearer-ok?))
             (unauthorized-bearer-response resp-headers)
             (handle-api-tts req ai-tts-fn resp-headers))]

        [(and (string=? method-str "POST") (string=? path-str "/api/reset"))
         (if (and admin-token? (not bearer-ok?))
             (unauthorized-bearer-response resp-headers)
             (let ([state (apply-server-session-flags
                           (call-with-db-lock (lambda () (reset-world-state! conn spec)))
                           admin-token?
                           bearer-ok?
                           super-admin-configured?)])
               (json-response 200
                              (hasheq 'ok #t
                                      'status 200
                                      'scene (->jsexpr (scene-data-for-request state))
                                      'vocabulary (->jsexpr (vocabulary-for-request state)))
                              resp-headers)))]

        [(string=? path-str "/api/mcp")
         (handle-api-mcp conn spec req resp-headers
                         #:admin-token? admin-token?
                         #:bearer-ok? bearer-ok?
                         #:super-admin-configured? super-admin-configured?)]

        [(and (string=? method-str "GET") (string=? path-str "/api/admin/metrics"))
         (if (and admin-token? (not bearer-ok?))
             (unauthorized-bearer-response resp-headers)
             (let* ([q-params (url-query (request-uri req))]
                    [win-pair (assq 'window q-params)]
                    [win-str (if (and win-pair (string? (cdr win-pair))) (str-trim (cdr win-pair)) "24h")])
               (json-response 200
                              (->jsexpr (telemetry-metrics-hash telemetry-col #:window win-str))
                              resp-headers)))]

        [(and (string=? method-str "GET") (string=? path-str "/api/admin/logs"))
         (if (and admin-token? (not bearer-ok?))
             (unauthorized-bearer-response resp-headers)
             (let* ([q-params (url-query (request-uri req))]
                    [win-pair (assq 'window q-params)]
                    [st-pair (assq 'status q-params)]
                    [rg-pair (assq 'routeGroup q-params)]
                    [lim-pair (assq 'limit q-params)]
                    [win-str (if (and win-pair (string? (cdr win-pair))) (str-trim (cdr win-pair)) "24h")]
                    [st-str (if (and st-pair (string? (cdr st-pair))) (str-trim (cdr st-pair)) "all")]
                    [rg-str (if (and rg-pair (string? (cdr rg-pair))) (str-trim (cdr rg-pair)) "")]
                    [lim-num (or (and lim-pair (string? (cdr lim-pair)) (string->number (str-trim (cdr lim-pair)))) 100)])
               (json-response 200
                              (->jsexpr (telemetry-logs-hash telemetry-col
                                                             #:window win-str
                                                             #:status st-str
                                                             #:route-group rg-str
                                                             #:limit lim-num))
                              resp-headers)))]

        [(and (string=? method-str "GET") (string=? path-str "/api/admin/waf/status"))
         (if (and admin-token? (not bearer-ok?))
             (unauthorized-bearer-response resp-headers)
             (let* ([q-params (url-query (request-uri req))]
                    [lim-pair (assq 'limit q-params)]
                    [lim-num (or (and lim-pair (string? (cdr lim-pair)) (string->number (str-trim (cdr lim-pair)))) 50)])
               (json-response 200
                              (->jsexpr (waf-runtime-status-hash waf-rt #:limit lim-num))
                              resp-headers)))]

        [(and (string=? method-str "POST") (string=? path-str "/api/admin/waf/mode"))
         (if (and admin-token? (not bearer-ok?))
             (unauthorized-bearer-response resp-headers)
             (let-values ([(body err) (read-json-body req)])
               (if err
                   (json-response (json-body-err-status err)
                                  (hasheq 'ok #f 'status (json-body-err-status err) 'messages (list (json-body-err-message err)))
                                  resp-headers)
                   (let-values ([(ok? result-or-msg) (waf-runtime-set-mode! waf-rt (hash-ref body 'mode ""))])
                     (if ok?
                         (json-response 200 (->jsexpr result-or-msg) resp-headers)
                         (json-response 400 (hasheq 'ok #f 'status 400 'messages (list result-or-msg)) resp-headers))))))]

        [(and (string=? method-str "POST") (string=? path-str "/api/admin/waf/approve"))
         (if (and admin-token? (not bearer-ok?))
             (unauthorized-bearer-response resp-headers)
             (let-values ([(body err) (read-json-body req)])
               (if err
                   (json-response (json-body-err-status err)
                                  (hasheq 'ok #f 'status (json-body-err-status err) 'messages (list (json-body-err-message err)))
                                  resp-headers)
                   (let-values ([(ok? result-or-msg) (waf-runtime-approve-shape! waf-rt body)])
                     (if ok?
                         (json-response 200 (->jsexpr result-or-msg) resp-headers)
                         (json-response 400 (hasheq 'ok #f 'status 400 'messages (list result-or-msg)) resp-headers))))))]

        [(and (string=? method-str "POST") (string=? path-str "/api/admin/waf/dismiss"))
         (if (and admin-token? (not bearer-ok?))
             (unauthorized-bearer-response resp-headers)
             (let-values ([(body err) (read-json-body req)])
               (if err
                   (json-response (json-body-err-status err)
                                  (hasheq 'ok #f 'status (json-body-err-status err) 'messages (list (json-body-err-message err)))
                                  resp-headers)
                   (let-values ([(ok? result-or-msg)
                                 (waf-runtime-dismiss-fingerprint! waf-rt (hash-ref body 'fingerprint ""))])
                     (if ok?
                         (json-response 200 (->jsexpr result-or-msg) resp-headers)
                         (json-response 400 (hasheq 'ok #f 'status 400 'messages (list result-or-msg)) resp-headers))))))]

        [(and (string=? method-str "GET") (string=? path-str "/api/admin/waf/export"))
         (if (and admin-token? (not bearer-ok?))
             (unauthorized-bearer-response resp-headers)
             (let* ([q-params (url-query (request-uri req))]
                    [fmt-pair (assq 'format q-params)]
                    [fmt-str (if (and fmt-pair (string? (cdr fmt-pair))) (str-trim (cdr fmt-pair)) "json")])
               (json-response 200
                              (->jsexpr (waf-runtime-export waf-rt fmt-str))
                              resp-headers)))]

        [is-api?
         (define state (session-state))
         (error-with-scene 404 (string-append "Unknown API route: " path-str) state resp-headers)]

        ;; Root & Static Files
        [(and (string=? method-str "GET") resolved-static-dir (static-route-segments? segs))
         (serve-static-file resolved-static-dir segs)]

        [(and (string=? method-str "GET")
              (or (string=? path-str "/feed.xml")
                  (string=? path-str "/rss.xml")))
         (rss-response spec (session-state) '())]

        [(and (string=? method-str "GET")
              (= (length segs) 2)
              (string=? (car segs) "p"))
         (define state (session-state))
         (define pub-things (visible-public-things spec state))
         (define matched (find-public-record pub-things (cadr segs)))
         (if matched
             (render-tal-html-response spec state #:record matched #:is-home? #f #:extra-headers resp-headers)
             (error-with-scene 404 (string-append "Page not found: " path-str) state resp-headers))]

        [(and (string=? method-str "GET") (string=? path-str "/"))
         (define state (session-state))
         (cond
           [(request-wants-tal-html? spec req)
            (render-tal-html-response spec state #:is-home? #t #:extra-headers resp-headers)]
           [else
            (define rdef (world-room spec (world-state-current-room state)))
            (define route (if rdef (room-def-route rdef) "/"))
            (json-response 200
                           (hasheq 'title (world-spec-title spec)
                                   'route route
                                   'scene (->jsexpr (scene-data-for-request state))
                                   'vocabulary (->jsexpr (vocabulary-for-request state)))
                           '())])]

        ;; World Resource & Room Intent Dispatch
        [else
         (define mutating-world-method?
           (not (or (string=? method-str "GET") (string=? method-str "HEAD"))))
         (if (and admin-token? mutating-world-method? (not bearer-ok?))
             (unauthorized-bearer-response '())
             (let ([state (session-state)])
               (define-values (body err) (read-json-body req))
               (if err
                   (error-with-scene (json-body-err-status err) (json-body-err-message err) state '() #:include-vocab? #f)
                   (let ([res (dispatch-http-intent (guest-filtered-state state) method-str path-str body)])
                     (finish-action-response conn res
                                             #:include-vocab? #f
                                             #:persist? mutating-world-method?
                                             #:strip-session-flags? admin-token?)))))]))
      (with-handlers ([exn:fail? (lambda (_e) (void))])
        (record-request-telemetry! telemetry-col
                                   #:method method-str
                                   #:path path-str
                                   #:status-code (response-code res)
                                   #:duration-ms (max 0.0 (- (current-inexact-milliseconds) req-start-ms))
                                   #:user-role (if bearer-ok? "admin" "guest")))
      res)))

(define (normalize-listen-ip raw)
  (cond
    [(not raw) #f]
    [(string? raw)
     (let ([trimmed (str-trim raw)])
       (if (or (string=? trimmed "")
               (string=? trimmed "0.0.0.0")
               (string=? trimmed "*"))
           #f
           trimmed))]
    [else #f]))

(define (start-lsl-server spec
                          #:port [port 8080]
                          #:listen-ip [listen-ip "127.0.0.1"]
                          #:db [db-path "lsl-world.sqlite"]
                          #:static-dir [static-dir #f]
                          #:ai-intent-fn [ai-intent-fn #f]
                          #:ai-voice-fn [ai-voice-fn #f]
                          #:ai-tts-fn [ai-tts-fn #f]
                          #:admin-token [admin-token #f]
                          #:cors-origin [cors-origin #f]
                          #:super-admin-emails [super-admin-emails '()]
                          #:waf-mode [waf-mode #f]
                          #:waf-record-path [waf-record-path #f]
                          #:waf-allowed-scripts [waf-allowed-scripts #f])
  (define resolved-static-dir (normalize-static-dir static-dir))
  (define resolved-listen-ip (normalize-listen-ip listen-ip))
  (define conn (open-world-db db-path spec))
  (define handler
    (make-lsl-handler spec
                      conn
                      #:static-dir resolved-static-dir
                      #:ai-intent-fn ai-intent-fn
                      #:ai-voice-fn ai-voice-fn
                      #:ai-tts-fn ai-tts-fn
                      #:admin-token admin-token
                      #:cors-origin cors-origin
                      #:super-admin-emails super-admin-emails
                      #:waf-mode waf-mode
                      #:waf-record-path waf-record-path
                      #:waf-allowed-scripts waf-allowed-scripts))
  (dynamic-wind
    void
    (lambda ()
      (serve/servlet handler
                     #:port port
                     #:stateless? #f
                     #:launch-browser? #f
                     #:listen-ip resolved-listen-ip
                     #:servlet-regexp #rx""))
    (lambda ()
      (disconnect conn))))
