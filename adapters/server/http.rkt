#lang racket/base

(require db
         json
         racket/port
         racket/string
         racket/path
         racket/file
         racket/list
         racket/runtime-path
         web-server/http
         web-server/servlet-env
         net/url
         net/uri-codec
         "../../core/world.rkt"
         "../../core/actions.rkt"
         "../../core/rulebooks.rkt"
         "../../core/parser.rkt"
         "../../core/search.rkt"
         "../../core/lsl-compiler.rkt"
         "../../core/format.rkt"
         "../../core/tal-html-parse.rkt"
         "../../core/tal-metal.rkt"
         "../../core/tal-context.rkt"
         "../../core/tal-builtins.rkt"
         "../../core/tal-render.rkt"
         "../../packs/shop/templates.rkt"
         "../../packs/shop/render.rkt"
         "../../core/waf.rkt"
         "../../core/tickets.rkt"
         (only-in "../../examples/nsfw-catalog.lsl" [world-spec nsfw-world-spec])
         "db.rkt"
         "pg-db.rkt"
         "seaside.rkt"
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
    [(303) #"See Other"]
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
              (not (string=? (string-trim (or (world-spec-template spec) "")) ""))
              (not (string=? (string-trim (or (world-spec-template-pack spec) "")) ""))
              (not (string=? (string-trim (or (world-spec-templates-dir spec) "")) ""))))]))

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
  (define pack-name (string-downcase (string-trim (or (world-spec-template-pack spec) ""))))
  (define pack-registry (hash "shop" shop-tal-templates))
  (define pack-templates (resolve-pack-templates pack-name pack-registry))
  (unless pack-templates
    (raise-user-error 'http "Unknown Template pack: ~s" (world-spec-template-pack spec)))
  (define active-templates
    (merge-tal-templates builtin-tal-templates pack-templates))
  (define tmpl-key (resolve-template-key (world-spec-template spec)
                                         (world-spec-design spec)
                                         layout-name
                                         layout-bindings))
  (define final-key (if (hash-has-key? active-templates tmpl-key) tmpl-key "corporate-page.html"))
  (define html-str
    (render-tal-page final-key
                     ctx
                     #:templates-sxml active-templates
                     #:slot-overrides slot-overrides
                     #:inline-css (if (string=? pack-name "shop") shop-inline-css #f)
                     #:allow-scripts? #f))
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
;; Zero-JS Storefront (/shop*) SSR Handler
;; ---------------------------------------------------------------------------

(define-runtime-path nsfw-catalog-pack-path
  "../../adapters/browser/web/assets/nsfw/catalog-pack.json")

(define (shop-path? path-str)
  (or (string=? path-str "/shop")
      (str-prefix? path-str "/shop/")))

(define shop-no-js-security-headers
  (list
   (make-header #"X-Content-Type-Options" #"nosniff")
   (make-header #"X-Frame-Options" #"DENY")
   (make-header #"Referrer-Policy" #"no-referrer")
   (make-header #"Cache-Control" #"private, no-store")
   (make-header
    #"Content-Security-Policy"
    #"default-src 'self'; script-src 'none'; worker-src 'none'; manifest-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' https: data: blob:; media-src 'self' https: data: blob:; object-src 'none'; base-uri 'none'; frame-ancestors 'none'")))

(define (shop-slugify-segment raw [fallback "item"])
  (define trimmed (string-downcase (string-trim (format "~a" (or raw "")))))
  (define no-amp (string-replace trimmed "&" "and"))
  (define dashed (regexp-replace* #rx"[^a-z0-9]+" no-amp "-"))
  (define clean (regexp-replace #rx"^-+|-+$" dashed ""))
  (if (string=? clean "") fallback clean))

(define (shop-sku-url-slug raw-slug [fallback "item"])
  (define raw-str (string-trim (format "~a" (or raw-slug ""))))
  (define no-dots (regexp-replace #rx"^\\.+" raw-str ""))
  (define safe (regexp-replace* #rx"[^a-zA-Z0-9_-]+" no-dots "-"))
  (if (or (string=? safe "") (string=? safe ".") (string=? safe ".."))
      fallback
      safe))

(define (format-cents-usd cents)
  (define c (max 0 (if (exact-integer? cents) cents 0)))
  (define dollars (quotient c 100))
  (define rem (remainder c 100))
  (define d-str (number->string dollars))
  (define r-str (if (< rem 10) (format "0~a" rem) (number->string rem)))
  (format "$~a.~a" d-str r-str))

(define (shop-catalog-image-url image-key)
  (define clean (string-trim (format "~a" (or image-key ""))))
  (if (or (string=? clean "")
          (string-contains? clean "..")
          (string-contains? clean "/")
          (string-contains? clean "\\"))
      #f
      (string-append "/assets/nsfw/img/" clean)))

(struct shop-catalog-data (items by-slug cats cat-by-slug nav) #:transparent)

(define shop-catalog-cache (box #f))
(define shop-catalog-sema (make-semaphore 1))

(define (build-shop-catalog-data)
  (define raw-pack
    (if (file-exists? nsfw-catalog-pack-path)
        (call-with-input-file nsfw-catalog-pack-path read-json)
        (hasheq 'items '())))
  (define raw-items (hash-ref raw-pack 'items '()))
  (define by-slug (make-hash))
  (define cat-items-map (make-hash))
  (define cat-names (make-hash))
  (define norm-items
    (for/list ([it (in-list raw-items)]
               [idx (in-naturals)])
      (define raw-slug (string-trim (format "~a" (hash-ref it 'slug (format "sku-~a" idx)))))
      (define url-slug (shop-sku-url-slug raw-slug (format "sku-~a" idx)))
      (define cat-name
        (let ([c (string-trim (format "~a" (hash-ref it 'category "General")))])
          (if (string=? c "") "General" c)))
      (define cat-slug (shop-slugify-segment cat-name "general"))
      (define cents (let ([v (hash-ref it 'cents 0)]) (if (exact-integer? v) v 0)))
      (define price (format "~a" (hash-ref it 'price (format-cents-usd cents))))
      (define title (format "~a" (hash-ref it 'title url-slug)))
      (define summary (format "~a" (hash-ref it 'summary "")))
      (define subcat (format "~a" (hash-ref it 'subcategory "")))
      (define img-url (shop-catalog-image-url (hash-ref it 'imageKey "")))
      (define norm
        (hasheq 'title title
                'raw-slug raw-slug
                'slug url-slug
                'category cat-name
                'cat-slug cat-slug
                'subcategory subcat
                'cents cents
                'price price
                'summary summary
                'image img-url
                'href (format "/shop/products/~a/~a" cat-slug url-slug)))
      (hash-set! by-slug (string-downcase raw-slug) norm)
      (hash-set! by-slug (string-downcase url-slug) norm)
      (hash-set! cat-names cat-slug cat-name)
      (hash-set! cat-items-map cat-slug (cons norm (hash-ref cat-items-map cat-slug '())))
      norm))
  (define sorted-cats
    (sort (for/list ([(cslug cname) (in-hash cat-names)])
            (list cslug cname (reverse (hash-ref cat-items-map cslug '()))))
          string<?
          #:key (lambda (c) (string-downcase (cadr c)))))
  (define cat-by-slug (make-hash))
  (for ([c (in-list sorted-cats)])
    (hash-set! cat-by-slug (car c) c))
  (define nav
    (for/list ([c (in-list sorted-cats)])
      (hasheq 'href (format "/shop/products/~a" (car c))
              'name (cadr c)
              'count (length (caddr c)))))
  (shop-catalog-data norm-items by-slug sorted-cats cat-by-slug nav))

(define (get-shop-catalog-data)
  (or (unbox shop-catalog-cache)
      (call-with-semaphore
       shop-catalog-sema
       (lambda ()
         (or (unbox shop-catalog-cache)
             (let ([d (build-shop-catalog-data)])
               (set-box! shop-catalog-cache d)
               d))))))

(define (parse-cookie-header req)
  (define acc (make-hash))
  (for ([h (in-list (request-headers/raw req))]
        #:when (string=? (string-downcase (bytes->string/utf-8 (header-field h) #\?)) "cookie"))
    (define raw (bytes->string/utf-8 (header-value h) #\?))
    (for ([part (in-list (string-split raw ";"))])
      (define tr (string-trim part))
      (define eq-pos (for/first ([i (in-range (string-length tr))]
                                 #:when (char=? (string-ref tr i) #\=))
                       i))
      (when eq-pos
        (define k (string-trim (substring tr 0 eq-pos)))
        (define v (string-trim (substring tr (+ eq-pos 1))))
        (unless (string=? k "")
          (hash-set! acc k v)))))
  acc)

(define (cookie-json-ref cookies name default)
  (define raw (hash-ref cookies name #f))
  (if (or (not raw) (string=? raw ""))
      default
      (with-handlers ([exn:fail? (lambda (_e) default)])
        (define decoded (uri-decode raw))
        (string->jsexpr decoded))))

(define (make-shop-cookie-header name val-str #:max-age [max-age 2592000])
  (make-header #"Set-Cookie"
               (string->bytes/utf-8
                (format "~a=~a; Path=/shop; Max-Age=~a; HttpOnly; SameSite=Lax"
                        name
                        (uri-encode val-str)
                        max-age))))

(define (make-shop-json-cookie-header name val #:max-age [max-age 2592000])
  (make-shop-cookie-header name (jsexpr->string val) #:max-age max-age))

(define (parse-shop-form-body req)
  (define raw (request-post-data/raw req))
  (if (or (not raw) (= (bytes-length raw) 0))
      (hasheq)
      (with-handlers ([exn:fail? (lambda (_e) (hasheq))])
        (define text (bytes->string/utf-8 raw #\?))
        (define pairs (form-urlencoded->alist text))
        (for/fold ([acc (hasheq)]) ([kv (in-list pairs)])
          (hash-set acc (car kv) (or (cdr kv) ""))))))

(define (http-req->shop-waf-req req)
  (define method-str (request-method-string req))
  (define u (request-uri req))
  (define path-part (request-path-string req))
  (define q-pairs
    (for/list ([qp (in-list (url-query u))])
      (cons (symbol->string (car qp))
            (if (string? (cdr qp)) (cdr qp) ""))))
  (define raw-target
    (if (null? q-pairs)
        path-part
        (string-append path-part
                       "?"
                       (string-join (for/list ([qp (in-list q-pairs)])
                                      (if (string=? (cdr qp) "")
                                          (car qp)
                                          (string-append (car qp) "=" (cdr qp))))
                                    "&"))))
  (define hdrs
    (for/list ([h (in-list (request-headers/raw req))])
      (cons (bytes->string/utf-8 (header-field h) #\?)
            (bytes->string/utf-8 (header-value h) #\?))))
  (define ct
    (string-downcase
     (string-trim
      (or (for/or ([pair (in-list hdrs)])
            (and (string=? (string-downcase (string-trim (car pair))) "content-type")
                 (cdr pair)))
          ""))))
  (define raw-body (request-post-data/raw req))
  (define body-len (if (bytes? raw-body) (bytes-length raw-body) 0))
  (define body-text
    (if (and (bytes? raw-body) (> body-len 0))
        (with-handlers ([exn:fail? (lambda (_e) "")])
          (bytes->string/utf-8 raw-body))
        ""))
  (define body-keys
    (cond
      [(string-contains? ct "application/x-www-form-urlencoded")
       (with-handlers ([exn:fail? (lambda (_e) '())])
         (map (lambda (kv) (symbol->string (car kv)))
              (form-urlencoded->alist body-text)))]
      [(string-contains? ct "json")
       (with-handlers ([exn:fail? (lambda (_e) '())])
         (define parsed (string->jsexpr body-text))
         (if (hash? parsed)
             (for/list ([k (in-hash-keys parsed)])
               (if (symbol? k) (symbol->string k) (format "~a" k)))
             '()))]
      [else '()]))
  (make-waf-request #:method method-str
                    #:raw-path raw-target
                    #:query-pairs q-pairs
                    #:headers hdrs
                    #:content-type ct
                    #:body-bytes body-len
                    #:body-text body-text
                    #:body-keys body-keys
                    #:json-depth 0))

(define (safe-shop-return-to raw-val [fallback "/shop"])
  (define trimmed (string-trim (format "~a" (or raw-val ""))))
  (if (and (or (string=? trimmed "/shop")
               (string-prefix? trimmed "/shop/")
               (string-prefix? trimmed "/shop?"))
           (not (string-prefix? trimmed "//"))
           (not (string-contains? trimmed "\r"))
           (not (string-contains? trimmed "\n"))
           (not (string-contains? trimmed "\\")))
      trimmed
      fallback))

(define (shop-read-cart cookies cat-data)
  (define raw (cookie-json-ref cookies "lsl_shop_cart" (hasheq)))
  (define by-slug (shop-catalog-data-by-slug cat-data))
  (if (not (hash? raw))
      '()
      (for/list ([(k v) (in-hash raw)]
                 #:when (let* ([sk (string-downcase (format "~a" k))]
                               [item (hash-ref by-slug sk #f)]
                               [q (if (exact-integer? v) v (string->number (format "~a" v)))])
                          (and item q (> q 0))))
        (define item (hash-ref by-slug (string-downcase (format "~a" k))))
        (define q (min 99 (max 1 (inexact->exact (round (if (exact-integer? v) v (string->number (format "~a" v))))))))
        (cons item q))))

(define (shop-cart-hash-from-pairs pairs)
  (for/fold ([h (hasheq)]) ([p (in-list pairs)])
    (define slug (string->symbol (hash-ref (car p) 'slug)))
    (hash-set h slug (cdr p))))

(define (shop-cart-count pairs)
  (for/sum ([p (in-list pairs)]) (cdr p)))

(define (shop-read-wishlist cookies cat-data)
  (define raw (cookie-json-ref cookies "lsl_shop_wishlist" '()))
  (define by-slug (shop-catalog-data-by-slug cat-data))
  (if (not (list? raw))
      '()
      (for/list ([s (in-list raw)]
                 #:when (and (string? s) (hash-ref by-slug (string-downcase s) #f)))
        (hash-ref by-slug (string-downcase s)))))

(define (shop-read-orders cookies)
  (define raw (cookie-json-ref cookies "lsl_shop_orders" '()))
  (if (list? raw)
      (filter hash? raw)
      '()))

(define (shop-read-account cookies)
  (define raw (cookie-json-ref cookies "lsl_shop_account" (hasheq)))
  (if (hash? raw) raw (hasheq)))

(define (shop-theme-from-cookies cookies)
  (define raw (string-downcase (string-trim (hash-ref cookies "lsl_shop_theme" "classic"))))
  (if (string=? raw "contrast") "contrast" "classic"))

(define (shop-show-splash? cookies)
  (not (string=? (string-trim (hash-ref cookies "lsl_shop_splash_seen" "")) "1")))

(define (shop-ssr-site-ctx shop-spec cat-data cart-count account-hash)
  (define dname (string-trim (format "~a" (hash-ref account-hash 'displayName ""))))
  (hasheq 'brandTitle (string-append (world-spec-title shop-spec) " (NSFW)")
          'subtitle (world-spec-subtitle shop-spec)
          'deploySurface "native-server"
          'productCount (length (shop-catalog-data-items cat-data))
          'collectionCount (length (shop-catalog-data-cats cat-data))
          'cartCount cart-count
          'user (if (string=? dname "") #f dname)
          'accountLabel (if (string=? dname "") "Operator Account" dname)
          'homeHref "/shop"
          'orderHref "/shop/order"
          'orderHistoryHref "/shop/order-history"
          'wishlistHref "/shop/wishlist"
          'accountHref "/shop/account"
          'analyticsHref "/shop/analytics"
          'architectureHref "/shop/architecture"
          'searchAction "/shop/search"
          'themeAction "/shop/theme"
          'wishlistToggleAction "/shop/wishlist/toggle"
          'checkoutAction "/shop/checkout"
          'cartClearAction "/shop/cart/clear"
          'signOutAction "/shop/account/signout"
          'signInAction "/shop/account"
          'signUpAction "/shop/account"
          'passkeyHref "/"
          'nav (shop-catalog-data-nav cat-data)))

(define (shop-item->card-hash item)
  (define slug (hash-ref item 'slug))
  (hasheq 'name (hash-ref item 'title)
          'slug slug
          'price (hash-ref item 'price)
          'description (hash-ref item 'summary)
          'image (hash-ref item 'image)
          'href (hash-ref item 'href)
          'addAction (format "/shop/cart/add/~a" slug)))

(define (shop-filter-and-sort items q cat-slug sort-key)
  (define q-low (string-downcase (string-trim (or q ""))))
  (define c-low (string-downcase (string-trim (or cat-slug ""))))
  (define filtered
    (for/list ([it (in-list items)]
               #:when (and (or (string=? c-low "")
                               (string=? (hash-ref it 'cat-slug) c-low))
                           (or (string=? q-low "")
                               (string-contains? (string-downcase (hash-ref it 'title)) q-low)
                               (string-contains? (string-downcase (hash-ref it 'category)) q-low)
                               (string-contains? (string-downcase (hash-ref it 'subcategory)) q-low)
                               (string-contains? (string-downcase (hash-ref it 'slug)) q-low)
                               (string-contains? (string-downcase (hash-ref it 'summary)) q-low))))
      it))
  (define s (string-downcase (string-trim (or sort-key "featured"))))
  (cond
    [(string=? s "price-asc")
     (sort filtered < #:key (lambda (it) (hash-ref it 'cents 0)))]
    [(string=? s "price-desc")
     (sort filtered > #:key (lambda (it) (hash-ref it 'cents 0)))]
    [(or (string=? s "title-asc") (string=? s "name"))
     (sort filtered string<? #:key (lambda (it) (string-downcase (hash-ref it 'title ""))))]
    [else filtered]))

(define (shop-build-sort-links base-path q cat active-sort)
  (define q-str (string-trim (or q "")))
  (define c-str (string-trim (or cat "")))
  (define (mk-href sk)
    (define ps
      (append (if (string=? q-str "") '() (list (format "q=~a" (uri-encode q-str))))
              (if (string=? c-str "") '() (list (format "cat=~a" (uri-encode c-str))))
              (if (string=? sk "featured") '() (list (format "sort=~a" sk)))))
    (if (null? ps) base-path (string-append base-path "?" (string-join ps "&"))))
  (for/list ([pair (in-list '(("featured" "Featured")
                              ("price-asc" "Price: Low")
                              ("price-desc" "Price: High")
                              ("name" "Name A-Z")))])
    (define sk (car pair))
    (hasheq 'href (mk-href sk)
            'label (cadr pair)
            'active (if (string=? active-sort sk) "page" #f))))

(define (shop-html-response status tmpl-name ctx [extra-headers '()])
  (define html (render-shop-tal-page tmpl-name ctx #:allow-scripts? #f))
  (response/full status
                 (status->reason-bytes status)
                 (current-seconds)
                 #"text/html; charset=utf-8"
                 (append shop-no-js-security-headers extra-headers)
                 (list (string->bytes/utf-8 html))))

(define (shop-redirect-303 location [extra-headers '()])
  (response/full 303
                 #"See Other"
                 (current-seconds)
                 #"text/plain; charset=utf-8"
                 (append (list (make-header #"Location" (string->bytes/utf-8 location)))
                         shop-no-js-security-headers
                         extra-headers)
                 '()))

(define (shop-bench-rows)
  (list
   (hasheq 'store "NSFW-LSL (d457e73, br)"
           'arch "SSR Zero JS (#lang lsl + TAL/METAL)"
           'clientJs "0 B"
           'p50 "0.19 ms"
           'rss "67.5 MB"
           'rps "4,873 rps*")
   (hasheq 'store "datastar-js (Bun + Hono)"
           'arch "SSR + Datastar JS"
           'clientJs "28 KB"
           'p50 "0.41 ms"
           'rss "136 MB"
           'rps "2,661 rps")
   (hasheq 'store "data-faster-go (Go 1.25 + templ)"
           'arch "SSR + Datastar JS"
           'clientJs "28 KB"
           'p50 "0.52 ms"
           'rss "33 MB"
           'rps "1,787 rps")
   (hasheq 'store "Remix 3 (Node 24, PAGE_CACHE=0)"
           'arch "SSR + Client Hydration"
           'clientJs "114 KB"
           'p50 "1.34 ms"
           'rss "400 MB"
           'rps "744 rps")))

(define (handle-shop-ssr-request req shop-spec telemetry-col)
  (define method-str (request-method-string req))
  (define segs (request-raw-segments req))
  (define path-str (request-path-string req))
  (define q-params (url-query (request-uri req)))
  (define (q-ref sym [default ""])
    (define p (assq sym q-params))
    (if (and p (string? (cdr p))) (cdr p) default))
  (define cat-data (get-shop-catalog-data))
  (define cookies (parse-cookie-header req))
  (define theme (shop-theme-from-cookies cookies))
  (define theme-btn-label (if (string=? theme "contrast") "Classic Mode" "Contrast Mode"))
  (define show-splash? (shop-show-splash? cookies))
  (define cart-pairs (shop-read-cart cookies cat-data))
  (define cart-count (shop-cart-count cart-pairs))
  (define account-hash (shop-read-account cookies))
  (define site-ctx (shop-ssr-site-ctx shop-spec cat-data cart-count account-hash))
  (define (base-page title current-path)
    (hasheq 'title title
            'currentPath current-path
            'theme theme
            'themeButtonLabel theme-btn-label
            'showSplash show-splash?
            'splashBenchHref "/shop/analytics"
            'splashDismissAction "/shop/splash/dismiss"
            'splashResetAction "/shop/splash/reset"))

  (cond
    ;; POST PRG mutations
    [(string=? method-str "POST")
     (define form (parse-shop-form-body req))
     (define return-to
       (safe-shop-return-to (or (hash-ref form 'returnTo #f) (hash-ref form 'returnto #f))
                            "/shop/order"))
     (cond
       [(and (= (length segs) 4)
             (string=? (cadr segs) "cart")
             (string=? (caddr segs) "add"))
        (define raw-slug (list-ref segs 3))
        (define item (hash-ref (shop-catalog-data-by-slug cat-data) (string-downcase raw-slug) #f))
        (if (not item)
            (shop-redirect-303 (safe-shop-return-to (hash-ref form 'returnTo #f) "/shop"))
            (let* ([qty-num (or (string->number (string-trim (format "~a" (hash-ref form 'qty "1")))) 1)]
                   [qty (min 99 (max 1 (inexact->exact (round qty-num))))]
                   [cur-h (shop-cart-hash-from-pairs cart-pairs)]
                   [slug-sym (string->symbol (hash-ref item 'slug))]
                   [next-q (min 99 (+ (hash-ref cur-h slug-sym 0) qty))]
                   [next-h (hash-set cur-h slug-sym next-q)])
              (shop-redirect-303 (safe-shop-return-to (hash-ref form 'returnTo #f) "/shop")
                                 (list (make-shop-json-cookie-header "lsl_shop_cart" next-h)))))]

       [(and (= (length segs) 4)
             (string=? (cadr segs) "cart")
             (member (caddr segs) '("update" "increase" "decrease" "remove")))
        (define op (caddr segs))
        (define raw-slug (list-ref segs 3))
        (define item (hash-ref (shop-catalog-data-by-slug cat-data) (string-downcase raw-slug) #f))
        (define cur-h (shop-cart-hash-from-pairs cart-pairs))
        (define next-h
          (if (not item)
              cur-h
              (let* ([slug-sym (string->symbol (hash-ref item 'slug))]
                     [cur-q (hash-ref cur-h slug-sym 0)])
                (cond
                  [(string=? op "remove") (hash-remove cur-h slug-sym)]
                  [(string=? op "increase") (hash-set cur-h slug-sym (min 99 (+ cur-q 1)))]
                  [(string=? op "decrease")
                   (if (<= (- cur-q 1) 0)
                       (hash-remove cur-h slug-sym)
                       (hash-set cur-h slug-sym (- cur-q 1)))]
                  [else
                   (define raw-qty (hash-ref form 'qty #f))
                   (define raw-delta (hash-ref form 'delta #f))
                   (define next-q
                     (cond
                       [raw-qty (or (string->number (string-trim (format "~a" raw-qty))) cur-q)]
                       [raw-delta (+ cur-q (or (string->number (string-trim (format "~a" raw-delta))) 0))]
                       [else cur-q]))
                   (define q-int (inexact->exact (round next-q)))
                   (if (<= q-int 0)
                       (hash-remove cur-h slug-sym)
                       (hash-set cur-h slug-sym (min 99 q-int)))]))))
        (shop-redirect-303 return-to
                           (list (make-shop-json-cookie-header "lsl_shop_cart" next-h)))]

       [(equal? segs '("shop" "cart" "clear"))
        (shop-redirect-303 return-to
                           (list (make-shop-json-cookie-header "lsl_shop_cart" (hasheq))))]

       [(equal? segs '("shop" "checkout"))
        (if (null? cart-pairs)
            (shop-redirect-303 "/shop/order")
            (let* ([total-cents (for/sum ([p (in-list cart-pairs)])
                                  (* (hash-ref (car p) 'cents 0) (cdr p)))]
                   [raw-cc (string-trim (format "~a" (or (hash-ref form 'costCenter #f)
                                                         (hash-ref form 'costcenter #f)
                                                         (hash-ref account-hash 'costCenter #f)
                                                         "WORKGROUP-OPS")))]
                   [cc (if (string=? raw-cc "") "WORKGROUP-OPS" raw-cc)]
                   [secs (current-seconds)]
                   [po-num (format "PO-~a-~a" secs (remainder secs 1000))]
                   [ord-items
                    (for/list ([p (in-list cart-pairs)])
                      (define it (car p))
                      (define qty (cdr p))
                      (define unit-cents (hash-ref it 'cents 0))
                      (hasheq 'name (hash-ref it 'title)
                              'href (hash-ref it 'href)
                              'quantity qty
                              'unitPrice (hash-ref it 'price)
                              'lineTotal (format-cents-usd (* unit-cents qty))))]
                   [new-ord
                    (hasheq 'poNumber po-num
                            'totalPrice (format-cents-usd total-cents)
                            'costCenter cc
                            'createdLabel (format "ts:~a" secs)
                            'items ord-items)]
                   [existing (shop-read-orders cookies)]
                   [next-orders (let ([all (cons new-ord existing)])
                                  (if (> (length all) 10) (take all 10) all))])
              (shop-redirect-303 "/shop/order-history"
                                 (list (make-shop-json-cookie-header "lsl_shop_cart" (hasheq))
                                       (make-shop-json-cookie-header "lsl_shop_orders" next-orders)))))]

       [(equal? segs '("shop" "theme"))
        (define explicit (string-downcase (string-trim (format "~a" (hash-ref form 'theme "")))))
        (define next-theme
          (cond
            [(or (string=? explicit "classic") (string=? explicit "contrast")) explicit]
            [(string=? theme "contrast") "classic"]
            [else "contrast"]))
        (shop-redirect-303 (safe-shop-return-to (or (hash-ref form 'returnTo #f) (hash-ref form 'returnto #f)) "/shop")
                           (list (make-shop-cookie-header "lsl_shop_theme" next-theme)))]

       [(equal? segs '("shop" "splash" "dismiss"))
        (shop-redirect-303 (safe-shop-return-to (or (hash-ref form 'returnTo #f) (hash-ref form 'returnto #f) (hash-ref form 'next #f)) "/shop")
                           (list (make-shop-cookie-header "lsl_shop_splash_seen" "1")))]

       [(equal? segs '("shop" "splash" "reset"))
        (shop-redirect-303 (safe-shop-return-to (or (hash-ref form 'returnTo #f) (hash-ref form 'returnto #f) (hash-ref form 'next #f)) "/shop")
                           (list (make-shop-cookie-header "lsl_shop_splash_seen" "" #:max-age 0)))]

       [(and (>= (length segs) 3)
             (string=? (cadr segs) "wishlist")
             (string=? (caddr segs) "toggle"))
        (define raw-slug
          (if (= (length segs) 4)
              (list-ref segs 3)
              (format "~a" (hash-ref form 'slug ""))))
        (define item (hash-ref (shop-catalog-data-by-slug cat-data) (string-downcase raw-slug) #f))
        (define cur-slugs (map (lambda (it) (hash-ref it 'slug)) (shop-read-wishlist cookies cat-data)))
        (define next-slugs
          (if (not item)
              cur-slugs
              (let ([target (hash-ref item 'slug)])
                (if (member target cur-slugs)
                    (filter (lambda (s) (not (string=? s target))) cur-slugs)
                    (let ([added (cons target cur-slugs)])
                      (if (> (length added) 64) (take added 64) added))))))
        (shop-redirect-303 (safe-shop-return-to (or (hash-ref form 'returnTo #f) (hash-ref form 'returnto #f)) "/shop/wishlist")
                           (list (make-shop-json-cookie-header "lsl_shop_wishlist" next-slugs)))]

       [(equal? segs '("shop" "account" "update"))
        (define dname (string-trim (format "~a" (or (hash-ref form 'displayName #f) (hash-ref form 'displayname #f) ""))))
        (define cc (let ([v (string-trim (format "~a" (or (hash-ref form 'costCenter #f) (hash-ref form 'costcenter #f) "")))])
                     (if (string=? v "") "WORKGROUP-OPS" v)))
        (shop-redirect-303 (safe-shop-return-to (or (hash-ref form 'returnTo #f) (hash-ref form 'returnto #f)) "/shop/account")
                           (list (make-shop-json-cookie-header "lsl_shop_account"
                                                               (hasheq 'displayName dname 'costCenter cc))))]

       [(equal? segs '("shop" "account" "signout"))
        (shop-redirect-303 (safe-shop-return-to (or (hash-ref form 'returnTo #f) (hash-ref form 'returnto #f)) "/shop/account")
                           (list (make-shop-cookie-header "lsl_shop_account" "" #:max-age 0)))]

       [else
        (shop-html-response
         404
         "catalog.html"
         (hasheq 'site site-ctx
                 'page (hash-set* (base-page "Not Found" path-str)
                                  'isHome #f
                                  'heading "Not Found"
                                  'emptyMessage "Unknown storefront action.")))])]

    ;; GET / HEAD routes
    [(or (string=? method-str "GET") (string=? method-str "HEAD"))
     (cond
       [(or (equal? segs '("shop"))
            (equal? segs '("shop" "catalog"))
            (equal? segs '("shop" "search")))
        (define is-search? (equal? segs '("shop" "search")))
        (define q (q-ref 'q ""))
        (define cat (q-ref 'cat ""))
        (define sort-key (let ([s (q-ref 'sort "featured")]) (if (string=? s "") "featured" s)))
        (define page-num (max 1 (or (string->number (q-ref 'page "1")) 1)))
        (define page-int (inexact->exact (floor page-num)))
        (define filtered (shop-filter-and-sort (shop-catalog-data-items cat-data) q cat sort-key))
        (define page-size 24)
        (define total-items (length filtered))
        (define total-pages (max 1 (inexact->exact (ceiling (/ (max 1 total-items) page-size)))))
        (define cur-page (min page-int total-pages))
        (define start (* (- cur-page 1) page-size))
        (define slice (take (drop filtered (min start total-items))
                            (min page-size (max 0 (- total-items start)))))
        (define base-route (if is-search? "/shop/search" "/shop"))
        (define (mk-page-href p)
          (define ps
            (append (if (string=? q "") '() (list (format "q=~a" (uri-encode q))))
                    (if (string=? cat "") '() (list (format "cat=~a" (uri-encode cat))))
                    (if (string=? sort-key "featured") '() (list (format "sort=~a" sort-key)))
                    (if (= p 1) '() (list (format "page=~a" p)))))
          (if (null? ps) base-route (string-append base-route "?" (string-join ps "&"))))
        (define home? (and (not is-search?) (string=? q "") (string=? cat "") (= cur-page 1)))
        (shop-html-response
         200
         "catalog.html"
         (hasheq 'site site-ctx
                 'page (hash-set* (base-page (if is-search? "Search Catalog" "Catalog") path-str)
                                  'heading (if is-search?
                                               (if (string=? q "") "Search Catalog" (format "Search: ~a" q))
                                               "Catalog")
                                  'query q
                                  'isHome home?
                                  'hasCrumbs is-search?
                                  'crumbs (if is-search? (list (hasheq 'name "Catalog" 'href "/shop")) '())
                                  'hasSortLinks #t
                                  'sortLinks (shop-build-sort-links base-route q cat sort-key)
                                  'hasProducts (pair? slice)
                                  'products (map shop-item->card-hash slice)
                                  'hasPager (> total-pages 1)
                                  'prevPageHref (if (> cur-page 1) (mk-page-href (- cur-page 1)) #f)
                                  'pageLabel (format "Page ~a of ~a (~a SKUs)" cur-page total-pages total-items)
                                  'nextPageHref (if (< cur-page total-pages) (mk-page-href (+ cur-page 1)) #f)
                                  'emptyMessage (if (null? slice) "No matching catalog SKUs found." #f))))]

       [(and (= (length segs) 3) (string=? (cadr segs) "products"))
        (define cat-slug (caddr segs))
        (define cat-entry (hash-ref (shop-catalog-data-cat-by-slug cat-data) cat-slug #f))
        (if (not cat-entry)
            (shop-html-response
             404
             "catalog.html"
             (hasheq 'site site-ctx
                     'page (hash-set* (base-page "Category Not Found" path-str)
                                      'heading "Category Not Found"
                                      'isHome #f
                                      'hasCrumbs #t
                                      'crumbs (list (hasheq 'name "Catalog" 'href "/shop"))
                                      'emptyMessage "Unknown catalog category.")))
            (let* ([cname (cadr cat-entry)]
                   [cat-items (caddr cat-entry)]
                   [sort-key (let ([s (q-ref 'sort "featured")]) (if (string=? s "") "featured" s))]
                   [sorted (shop-filter-and-sort cat-items "" "" sort-key)]
                   [page-size 24]
                   [total-items (length sorted)]
                   [total-pages (max 1 (inexact->exact (ceiling (/ (max 1 total-items) page-size))))]
                   [cur-page (min (max 1 (inexact->exact (floor (or (string->number (q-ref 'page "1")) 1)))) total-pages)]
                   [start (* (- cur-page 1) page-size)]
                   [slice (take (drop sorted (min start total-items))
                                (min page-size (max 0 (- total-items start))))]
                   [base-route (format "/shop/products/~a" cat-slug)]
                   [mk-page-href (lambda (p)
                                   (define ps
                                     (append (if (string=? sort-key "featured") '() (list (format "sort=~a" sort-key)))
                                             (if (= p 1) '() (list (format "page=~a" p)))))
                                   (if (null? ps) base-route (string-append base-route "?" (string-join ps "&"))))])
              (shop-html-response
               200
               "catalog.html"
               (hasheq 'site site-ctx
                       'page (hash-set* (base-page cname path-str)
                                        'heading cname
                                        'summary (format "~a SKUs in ~a" total-items cname)
                                        'isHome #f
                                        'hasCrumbs #t
                                        'crumbs (list (hasheq 'name "Catalog" 'href "/shop"))
                                        'hasSortLinks #t
                                        'sortLinks (shop-build-sort-links base-route "" "" sort-key)
                                        'hasProducts (pair? slice)
                                        'products (map shop-item->card-hash slice)
                                        'hasPager (> total-pages 1)
                                        'prevPageHref (if (> cur-page 1) (mk-page-href (- cur-page 1)) #f)
                                        'pageLabel (format "Page ~a of ~a" cur-page total-pages)
                                        'nextPageHref (if (< cur-page total-pages) (mk-page-href (+ cur-page 1)) #f))))))]

       [(and (= (length segs) 4) (string=? (cadr segs) "products"))
        (define cat-slug (caddr segs))
        (define raw-slug (cadddr segs))
        (define item (hash-ref (shop-catalog-data-by-slug cat-data) (string-downcase raw-slug) #f))
        (if (not item)
            (shop-html-response
             404
             "catalog.html"
             (hasheq 'site site-ctx
                     'page (hash-set* (base-page "Product Not Found" path-str)
                                      'heading "Product Not Found"
                                      'isHome #f
                                      'hasCrumbs #t
                                      'crumbs (list (hasheq 'name "Catalog" 'href "/shop"))
                                      'emptyMessage "Unknown catalog SKU.")))
            (let* ([item-cat-slug (hash-ref item 'cat-slug)]
                   [cat-entry (hash-ref (shop-catalog-data-cat-by-slug cat-data) item-cat-slug #f)]
                   [cat-items (if cat-entry (caddr cat-entry) (list item))]
                   [slug (hash-ref item 'slug)]
                   [idx (or (index-where cat-items (lambda (it) (string=? (hash-ref it 'slug) slug))) 0)]
                   [prev-it (and (> idx 0) (list-ref cat-items (- idx 1)))]
                   [next-it (and (< (+ idx 1) (length cat-items)) (list-ref cat-items (+ idx 1)))]
                   [related (for/list ([it (in-list cat-items)]
                                       #:when (not (string=? (hash-ref it 'slug) slug))
                                       [_k (in-range 6)])
                              (shop-item->card-hash it))]
                   [wishlist-items (shop-read-wishlist cookies cat-data)]
                   [in-wishlist? (for/or ([w (in-list wishlist-items)])
                                   (string=? (hash-ref w 'slug) slug))]
                   [prod-hash
                    (hasheq 'name (hash-ref item 'title)
                            'slug slug
                            'price (hash-ref item 'price)
                            'description (hash-ref item 'summary)
                            'image (hash-ref item 'image)
                            'addAction (format "/shop/cart/add/~a" slug)
                            'wishlistAction (format "/shop/wishlist/toggle/~a" slug)
                            'wishlistLabel (if in-wishlist? "Saved in Workgroup List (Remove)" "Save to Workgroup List")
                            'hasRelated (pair? related)
                            'related related
                            'prevHref (if prev-it (hash-ref prev-it 'href) #f)
                            'prevName (if prev-it (hash-ref prev-it 'title) #f)
                            'nextHref (if next-it (hash-ref next-it 'href) #f)
                            'nextName (if next-it (hash-ref next-it 'title) #f))])
              (shop-html-response
               200
               "product.html"
               (hasheq 'site site-ctx
                       'page (hash-set* (base-page (hash-ref item 'title) path-str)
                                        'canWishlist #t
                                        'crumbs (list (hasheq 'name "Catalog" 'href "/shop")
                                                      (hasheq 'name (hash-ref item 'category)
                                                              'href (format "/shop/products/~a" item-cat-slug)))
                                        'product prod-hash)))))]

       [(equal? segs '("shop" "order"))
        (define total-cents
          (for/sum ([p (in-list cart-pairs)])
            (* (hash-ref (car p) 'cents 0) (cdr p))))
        (define cart-rows
          (for/list ([p (in-list cart-pairs)])
            (define it (car p))
            (define qty (cdr p))
            (define slug (hash-ref it 'slug))
            (hasheq 'name (hash-ref it 'title)
                    'slug slug
                    'description (hash-ref it 'summary)
                    'image (hash-ref it 'image)
                    'href (hash-ref it 'href)
                    'unitPrice (hash-ref it 'price)
                    'quantity qty
                    'lineTotal (format-cents-usd (* (hash-ref it 'cents 0) qty))
                    'decreaseAction (format "/shop/cart/decrease/~a" slug)
                    'increaseAction (format "/shop/cart/increase/~a" slug)
                    'removeAction (format "/shop/cart/remove/~a" slug))))
        (shop-html-response
         200
         "order.html"
         (hasheq 'site site-ctx
                 'page (hash-set* (base-page "Requisition Cart" path-str)
                                  'heading "Workgroup Requisition Cart"
                                  'isHistory #f
                                  'canCheckout #t
                                  'hasCart (pair? cart-rows)
                                  'cart cart-rows
                                  'cartTotalPrice (format-cents-usd total-cents))))]

       [(equal? segs '("shop" "order-history"))
        (define cookie-orders (shop-read-orders cookies))
        (define seeded-orders
          (for/list ([t (in-list (world-spec-initial-things shop-spec))]
                     #:when (eq? (thing-inst-kind t) 'requisition))
            (define props (thing-inst-properties t))
            (hasheq 'poNumber (format "~a" (hash-ref props 'po-number "PO-1995-0311"))
                    'totalPrice "$0.00"
                    'costCenter (format "~a" (hash-ref props 'cost-center "WORKGROUP-OPS"))
                    'createdLabel "Seeded Sample"
                    'items (list (hasheq 'name (thing-inst-name t)
                                         'href "/shop"
                                         'quantity 1
                                         'unitPrice "$0.00"
                                         'lineTotal "$0.00")))))
        (define all-orders (append cookie-orders seeded-orders))
        (shop-html-response
         200
         "order.html"
         (hasheq 'site site-ctx
                 'page (hash-set* (base-page "Order Ledger" path-str)
                                  'heading "Workgroup Order Ledger"
                                  'isHistory #t
                                  'canViewOrders #t
                                  'hasOrders (pair? all-orders)
                                  'orders all-orders
                                  'hasAuditLog #f)))]

       [(equal? segs '("shop" "wishlist"))
        (define w-items (shop-read-wishlist cookies cat-data))
        (define w-rows
          (for/list ([it (in-list w-items)])
            (define slug (hash-ref it 'slug))
            (hasheq 'name (hash-ref it 'title)
                    'slug slug
                    'description (hash-ref it 'summary)
                    'price (hash-ref it 'price)
                    'image (hash-ref it 'image)
                    'href (hash-ref it 'href)
                    'addAction (format "/shop/cart/add/~a" slug)
                    'toggleAction (format "/shop/wishlist/toggle/~a" slug))))
        (shop-html-response
         200
         "wishlist.html"
         (hasheq 'site site-ctx
                 'page (hash-set* (base-page "Saved Lists" path-str)
                                  'canWishlist #t
                                  'hasWishlist (pair? w-rows)
                                  'wishlistItems w-rows)))]

       [(equal? segs '("shop" "account"))
        (define dname (format "~a" (hash-ref account-hash 'displayName "")))
        (define cc (let ([v (string-trim (format "~a" (hash-ref account-hash 'costCenter "")))])
                     (if (string=? v "") "WORKGROUP-OPS" v)))
        (shop-html-response
         200
         "account.html"
         (hasheq 'site site-ctx
                 'page (hash-set* (base-page "Operator Account" path-str)
                                  'hidePasswordForms #t
                                  'edgeAccountMode #t
                                  'accountUpdateAction "/shop/account/update"
                                  'displayName dname
                                  'costCenter cc)))]

       [(or (equal? segs '("shop" "analytics"))
            (equal? segs '("shop" "architecture")))
        (define is-analytics? (equal? segs '("shop" "analytics")))
        (define metrics-raw (telemetry-metrics-hash telemetry-col #:window "24h"))
        (define req-count
          (let ([t (hash-ref metrics-raw 'totals (hasheq))])
            (format "~a" (hash-ref t 'requests 0))))
        (define notices
          (for/list ([t (in-list (world-spec-initial-things shop-spec))]
                     #:when (and (not (eq? (hash-ref (thing-inst-properties t) 'published #t) #f))
                                 (or (eq? (thing-inst-kind t) 'workgroupnotice)
                                     (hash-has-key? (thing-inst-properties t) 'body))))
            (define props (thing-inst-properties t))
            (define title (format "~a" (or (hash-ref props 'title #f) (thing-inst-name t))))
            (define body (format "~a" (hash-ref props 'body "")))
            (hasheq 'title title 'bodyHtml (markdown->html body))))
        (define sections
          (list (hasheq 'name "Catalog" 'route "/shop" 'layout "storefront-grid")
                (hasheq 'name "Requisitions" 'route "/shop/order" 'layout "requisition-cart")
                (hasheq 'name "Order Ledger" 'route "/shop/order-history" 'layout "order-ledger")
                (hasheq 'name "Telemetry" 'route "/shop/analytics" 'layout "benchmark-table")
                (hasheq 'name "Architecture" 'route "/shop/architecture" 'layout "tal-spec")))
        (define kinds-str
          (string-join (map (lambda (kd) (symbol->string (kind-def-name kd)))
                            (world-kinds-list shop-spec))
                       ", "))
        (shop-html-response
         200
         "architecture.html"
         (hasheq 'site site-ctx
                 'page (hash-set* (base-page (if is-analytics? "Benchmark Telemetry" "Architecture & Telemetry") path-str)
                                  'heading (if is-analytics?
                                               "1-vCPU Docker Benchmark Telemetry"
                                               "Architecture & Live Telemetry")
                                  'summary (if is-analytics?
                                               "Apples-to-apples 1-vCPU ARM64 Docker parity across NSFW-LSL, datastar-js, data-faster-go, and Remix 3."
                                               "Pure server-rendered HTML5 + Zope TAL/METAL compiled from #lang lsl on Racket CS with 0 B client JavaScript.")
                                  'hasBenchRows #t
                                  'benchRows (shop-bench-rows)
                                  'metrics (hasheq 'requests req-count
                                                   'hitRate "100% (0 B JS)"
                                                   'latencySummary "0.19 / 0.42 ms")
                                  'spec (hasheq 'title (world-spec-title shop-spec)
                                                'subtitle (world-spec-subtitle shop-spec)
                                                'deploySurface "native-server"
                                                'kindsSummary kinds-str
                                                'ruleCount (number->string (length (world-spec-rules shop-spec)))
                                                'sections sections)
                                  'hasNotices (pair? notices)
                                  'notices notices)))]

       [else
        (shop-html-response
         404
         "catalog.html"
         (hasheq 'site site-ctx
                 'page (hash-set* (base-page "Not Found" path-str)
                                  'heading "Not Found"
                                  'isHome #f
                                  'hasCrumbs #t
                                  'crumbs (list (hasheq 'name "Catalog" 'href "/shop"))
                                  'emptyMessage "Unknown storefront route.")))])]

    [else
     (json-response 405 (hasheq 'ok #f 'status 405 'messages (list "Method not allowed for /shop.")))]))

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
    [(string=? ext ".wasm") #"application/wasm"]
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
    #"default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; worker-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' https: data: blob:; media-src 'self' data: blob:; connect-src 'self'; font-src 'self'; frame-ancestors 'none'; base-uri 'self'; object-src 'none'")))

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
                          #:admin-token [admin-token #f]
                          #:cors-origin [cors-origin #f]
                          #:super-admin-emails [super-admin-emails '()]
                          #:waf-mode [waf-mode #f]
                          #:waf-record-path [waf-record-path #f]
                          #:waf-allowed-scripts [waf-allowed-scripts #f]
                          #:debug-tickets? [debug-tickets? #f]
                          #:allow-host-repl? [allow-host-repl? #f])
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
  (define seaside-reg
    (and debug-tickets?
         (make-seaside-registry
          #:allow-host-repl? allow-host-repl?
          #:tier1-eval (lambda (ticket expr)
                         (eval-lsl-in-ticket ticket expr #:spec spec))
          #:replay-fn (lambda (ticket src)
                        (replay-ticket-with-source ticket src))
          #:patch-fn (lambda (ticket old-s new-s)
                       (generate-ticket-patch-and-test ticket old-s new-s))
          #:redactor redact-ticket-value)))
  (define shop-spec
    (if (or (string=? (string-downcase (string-trim (or (world-spec-template-pack spec) "")))
                      "shop")
            (string=? (string-downcase (string-trim (or (world-spec-design spec) "")))
                      "catalog-store"))
        spec
        nsfw-world-spec))
  (define shop-waf-base-policy
    (waf-merge-learned-shapes
     (compile-waf-policy shop-spec
                         #:mode (waf-runtime-mode waf-rt)
                         #:allowed-scripts (waf-policy-allowed-scripts (waf-runtime-policy waf-rt))
                         #:include-edge-routes? #t)
     (list (hasheq 'method "POST"
                   'routeTemplate "/shop/account/signout"
                   'queryKeys '()
                   'formKeys '("returnTo" "returnto")
                   'bodyBytes 2048
                   'observedScripts '())
           (hasheq 'method "OPTIONS"
                   'routeTemplate "/shop/account/signout"
                   'queryKeys '()
                   'formKeys '()
                   'bodyBytes 0
                   'observedScripts '()))))
  (lambda (req)
    (define req-start-ms (current-inexact-milliseconds))
    (define bearer-ok? (if admin-token? (authorized-bearer? req resolved-admin-token) #t))
    (parameterize ([current-db-sema db-sema]
                   [current-guest-filter? (and admin-token? (not bearer-ok?))])
      (define method-str (request-method-string req))
      (define segs (request-raw-segments req))
      (define path-str (request-path-string req))
      (define is-api? (api-path? path-str))
      (define is-shop? (shop-path? path-str))
      (define resp-headers (if is-api? active-cors-headers '()))
      (define waf-dec
        (if is-shop?
            (waf-evaluate-request (waf-policy-with-mode shop-waf-base-policy (waf-runtime-mode waf-rt))
                                  (http-req->shop-waf-req req))
            (waf-runtime-evaluate-http-request! waf-rt req)))
      (define (session-state)
        (apply-server-session-flags (load-world-state conn spec)
                                    admin-token?
                                    bearer-ok?
                                    super-admin-configured?))
      (define seaside-res
        (and seaside-reg
             (seaside-handle-request seaside-reg
                                     req
                                     #:authorized? (if admin-token? bearer-ok? #t)
                                     #:super-admin? (if admin-token? bearer-ok? #t))))
      (define res
        (cond
        [seaside-res seaside-res]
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

        ;; Zero-JS Storefront SSR (/shop and /shop/*)
        [is-shop?
         (handle-shop-ssr-request req shop-spec telemetry-col)]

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
                          #:admin-token [admin-token #f]
                          #:cors-origin [cors-origin #f]
                          #:super-admin-emails [super-admin-emails '()]
                          #:waf-mode [waf-mode #f]
                          #:waf-record-path [waf-record-path #f]
                          #:waf-allowed-scripts [waf-allowed-scripts #f]
                          #:debug-tickets? [debug-tickets? #f]
                          #:allow-host-repl? [allow-host-repl? #f])
  (define resolved-static-dir (normalize-static-dir static-dir))
  (define resolved-listen-ip (normalize-listen-ip listen-ip))
  (define conn
    (if (postgres-dsn? db-path)
        (open-pg-world-db db-path spec)
        (open-world-db db-path spec)))
  (define handler
    (make-lsl-handler spec
                      conn
                      #:static-dir resolved-static-dir
                      #:ai-intent-fn ai-intent-fn
                      #:ai-voice-fn ai-voice-fn
                      #:admin-token admin-token
                      #:cors-origin cors-origin
                      #:super-admin-emails super-admin-emails
                      #:waf-mode waf-mode
                      #:waf-record-path waf-record-path
                      #:waf-allowed-scripts waf-allowed-scripts
                      #:debug-tickets? debug-tickets?
                      #:allow-host-repl? allow-host-repl?))
  (dynamic-wind
    void
    (lambda ()
      (define display-host (or resolved-listen-ip "127.0.0.1"))
      (define base-url (format "http://~a:~a" display-host port))
      (printf "lsl-server listening on ~a/ (~a)\n" base-url (world-spec-title spec))
      (when resolved-static-dir
        (printf "  portal:   ~a/\n" base-url)
        (printf "  tutorial: ~a/?world=webapp-tutorial\n" base-url)
        (printf "  shop:     ~a/?world=nsfw-catalog\n" base-url)
        (printf "  shop-ssr: ~a/shop\n" base-url))
      (flush-output)
      (serve/servlet handler
                     #:port port
                     #:stateless? #f
                     #:launch-browser? #f
                     #:listen-ip resolved-listen-ip
                     #:servlet-regexp #rx""))
    (lambda ()
      (disconnect conn))))
