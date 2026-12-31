#lang racketscript/base

;; RacketScript ES6 Entrypoint for the Single-Source Positive-Security WAF Engine.
;; Compiles core/waf.rkt (+ core/strings.rkt, core/validation.rkt, core/world.rkt)
;; with zero world-fixture dependencies so Cloudflare Workers and Node unit tests
;; execute the exact same WAF rules as native Racket.

(require racketscript/interop
         "../../core/strings.rkt"
         "../../core/world.rkt"
         "../../core/waf.rkt")

(provide
 WAF_VALID_MODES
 WAF_DEFAULT_SCRIPTS
 WAF_EXTRA_SCRIPTS
 WAF_STANDARD_METHODS
 normalizeWafMode
 isWafSensitiveKey
 detectWafScripts
 checkWafUnicodeText
 redactWafHeaders
 redactWafQuery
 compileDefaultEdgeWafPolicy
 compileWafPolicy
 extractWafShape
 evaluateWafRequest
 mergeWafLearnedShapes
 exportWafPolicy)

;; ---------------------------------------------------------------------------
;; Pure Racket <-> Plain JS Conversion Helpers
;; ---------------------------------------------------------------------------

(define (rkt->js v)
  (cond
    [(null? v) ($/array)]
    [(boolean? v) v]
    [(number? v) v]
    [(symbol? v) (js-string (symbol->string v))]
    [(string? v) (js-string v)]
    [(hash? v)
     (define obj ($/obj))
     (safe-for-each
      (lambda (p)
        (define k (car p))
        (define jk
          (cond
            [(symbol? k) (js-string (symbol->string k))]
            [(string? k) (js-string k)]
            [($/typeof k "string") k]
            [else (js-string (format "~a" k))]))
        ($/:= ($ obj jk) (rkt->js (cdr p))))
      (hash-map v cons))
     obj]
    [(list? v)
     (define arr ($/array))
     (safe-for-each (lambda (item) ($$ arr.push (rkt->js item))) v)
     arr]
    [(pair? v)
     ($/array (rkt->js (car v)) (rkt->js (cdr v)))]
    [(vector? v)
     (define arr ($/array))
     (safe-for-each (lambda (item) ($$ arr.push (rkt->js item))) (vector->list v))
     arr]
    [($/typeof v "string") v]
    [(void? v) $/null]
    [(or ($/null? v) (not ($/defined? v))) $/null]
    [else v]))

(define (js->rkt v)
  (cond
    [(or ($/null? v) (not ($/defined? v))) #f]
    [($/typeof v "boolean") v]
    [($/typeof v "number") v]
    [($/typeof v "string") (js-string->string v)]
    [(js-array? v)
     (safe-map js->rkt (js-array->list v))]
    [(js-object? v)
     (define keys (($ ($ 'Object) 'keys) v))
     (define len ($ keys 'length))
     (define i 0)
     (define acc (hash))
     (run-iterative
      (lambda () (< i len))
      (lambda ()
        (let inner ([k 0])
          (when (and (< k 16) (< i len))
            (define jk ($ keys i))
            (define rk (js-string->string jk))
            (define rv (js->rkt ($ v jk)))
            (set! acc (hash-set acc rk rv))
            (set! i (+ i 1))
            (inner (+ k 1))))))
     acc]
    [else v]))

(define (js-text->rkt v)
  (cond
    [(string? v) v]
    [($/typeof v "string") (js-string->string v)]
    [(symbol? v) (symbol->string v)]
    [(or (not v) ($/null? v) (not ($/defined? v))) ""]
    [(number? v) (number->string v)]
    [(boolean? v) (if v "true" "false")]
    [($/typeof ($ v 'toString) "function")
     (js-string->string ($$ v.toString))]
    [else ""]))

(define (js-str-list->rkt v default-list)
  (define r (js->rkt v))
  (cond
    [(list? r)
     (safe-filter (lambda (s) (not (string=? s "")))
                  (safe-map (lambda (item)
                              (cond
                                [(string? item) item]
                                [(symbol? item) (symbol->string item)]
                                [(number? item) (number->string item)]
                                [else ""]))
                            r))]
    [else default-list]))

(define (js-pairs->rkt input)
  (cond
    [(or (not input) ($/null? input) (not ($/defined? input))) '()]
    [(js-array? input)
     (define items (js-array->list input))
     (define acc '())
     (safe-for-each
      (lambda (entry)
        (when (js-array? entry)
          (define len ($ entry 'length))
          (when (>= len 1)
            (define k (js-text->rkt ($ entry 0)))
            (define val (if (>= len 2) (js-text->rkt ($ entry 1)) ""))
            (set! acc (cons (cons k val) acc)))))
      items)
     (safe-reverse acc)]
    [(js-object? input)
     (define keys (($ ($ 'Object) 'keys) input))
     (define len ($ keys 'length))
     (define i 0)
     (define acc '())
     (run-iterative
      (lambda () (< i len))
      (lambda ()
        (let inner ([k 0])
          (when (and (< k 32) (< i len))
            (define jk ($ keys i))
            (define rk (js-string->string jk))
            (define rv (js-text->rkt ($ input jk)))
            (set! acc (cons (cons rk rv) acc))
            (set! i (+ i 1))
            (inner (+ k 1))))))
     (safe-reverse acc)]
    [else '()]))

(define (js->waf-policy policy-data)
  (define r (js->rkt policy-data))
  (if (hash? r)
      (data->waf-policy r)
      (default-edge-waf-policy waf-default-mode waf-default-scripts "LSL Edge")))

(define (js->waf-request req-data)
  (define r (if (and req-data (not ($/null? req-data)) ($/defined? req-data))
                (js->rkt req-data)
                (hash)))
  (define method (if (hash? r) (or (hash-ref r "method" #f) "GET") "GET"))
  (define raw-path (if (hash? r) (or (hash-ref r "rawPath" #f) (hash-ref r "path" #f) "/") "/"))
  (define raw-qpairs
    (and (and req-data (not ($/null? req-data)) ($/defined? req-data) (js-object? req-data))
         (let ([qp ($ req-data 'queryPairs)])
           (if (and qp (not ($/null? qp)) ($/defined? qp))
               (js-pairs->rkt qp)
               #f))))
  (define raw-headers
    (if (and req-data (not ($/null? req-data)) ($/defined? req-data) (js-object? req-data))
        (let ([hs ($ req-data 'headers)])
          (if (and hs (not ($/null? hs)) ($/defined? hs))
              (js-pairs->rkt hs)
              '()))
        '()))
  (define ct (if (hash? r) (or (hash-ref r "contentType" #f) "") ""))
  (define bbytes (if (hash? r) (hash-ref r "bodyBytes" #f) #f))
  (define btext (if (hash? r) (or (hash-ref r "bodyText" #f) "") ""))
  (define bkeys (if (hash? r) (or (hash-ref r "bodyKeys" #f) '()) '()))
  (define jdepth (if (hash? r) (or (hash-ref r "jsonDepth" #f) 0) 0))
  (make-waf-request #:method method
                    #:raw-path raw-path
                    #:query-pairs raw-qpairs
                    #:headers raw-headers
                    #:content-type ct
                    #:body-bytes (if (integer? bbytes) bbytes #f)
                    #:body-text (if (string? btext) btext "")
                    #:body-keys (if (list? bkeys) bkeys '())
                    #:json-depth (if (integer? jdepth) jdepth 0)))

;; ---------------------------------------------------------------------------
;; Default Edge WAF Policy Builder
;; ---------------------------------------------------------------------------

(define default-edge-routes
  (list
   (waf-route-rule "/" '("GET" "HEAD" "OPTIONS") '("mode" "site" "world") '() 0)
   (waf-route-rule "/api/admin/waf/approve" '("OPTIONS" "POST") '()
                   '("fingerprint" "method" "routetemplate") 262144)
   (waf-route-rule "/api/admin/waf/dismiss" '("OPTIONS" "POST") '()
                   '("fingerprint") 262144)
   (waf-route-rule "/api/admin/waf/export" '("GET" "OPTIONS") '("format") '() 0)
   (waf-route-rule "/api/admin/waf/mode" '("OPTIONS" "POST") '() '("mode") 262144)
   (waf-route-rule "/api/admin/waf/status" '("GET" "OPTIONS") '("limit") '() 0)
   (waf-route-rule "/api/mcp" '("GET" "OPTIONS" "POST") '()
                   '("id" "jsonrpc" "method" "params") 262144)
   ;; Zero-JS Edge Storefront (/shop*)
   (waf-route-rule "/shop" '("GET" "HEAD" "OPTIONS") '("cat" "page" "q" "sort") '() 0)
   (waf-route-rule "/shop/" '("GET" "HEAD" "OPTIONS") '("cat" "page" "q" "sort") '() 0)
   (waf-route-rule "/shop/account" '("GET" "HEAD" "OPTIONS") '() '() 0)
   (waf-route-rule "/shop/account/signout" '("OPTIONS" "POST") '()
                   '("returnTo" "returnto") 4096)
   (waf-route-rule "/shop/account/update" '("OPTIONS" "POST") '()
                   '("costCenter" "costcenter" "displayName" "displayname" "returnTo" "returnto") 4096)
   (waf-route-rule "/shop/analytics" '("GET" "HEAD" "OPTIONS") '() '() 0)
   (waf-route-rule "/shop/architecture" '("GET" "HEAD" "OPTIONS") '() '() 0)
   (waf-route-rule "/shop/cart/add/:slug~" '("OPTIONS" "POST") '()
                   '("qty" "returnTo" "returnto") 4096)
   (waf-route-rule "/shop/cart/clear" '("OPTIONS" "POST") '()
                   '("returnTo" "returnto") 4096)
   (waf-route-rule "/shop/cart/decrease/:slug~" '("OPTIONS" "POST") '()
                   '("returnTo" "returnto") 4096)
   (waf-route-rule "/shop/cart/increase/:slug~" '("OPTIONS" "POST") '()
                   '("returnTo" "returnto") 4096)
   (waf-route-rule "/shop/cart/remove/:slug~" '("OPTIONS" "POST") '()
                   '("returnTo" "returnto") 4096)
   (waf-route-rule "/shop/cart/update/:slug~" '("OPTIONS" "POST") '()
                   '("delta" "qty" "returnTo" "returnto") 4096)
   (waf-route-rule "/shop/catalog" '("GET" "HEAD" "OPTIONS") '("cat" "page" "q" "sort") '() 0)
   (waf-route-rule "/shop/checkout" '("OPTIONS" "POST") '()
                   '("address" "costCenter" "costcenter" "customer" "email" "note" "returnTo" "returnto")
                   16384)
   (waf-route-rule "/shop/order" '("GET" "HEAD" "OPTIONS") '() '() 0)
   (waf-route-rule "/shop/order-history" '("GET" "HEAD" "OPTIONS") '() '() 0)
   (waf-route-rule "/shop/products/:category~" '("GET" "HEAD" "OPTIONS") '("page" "sort") '() 0)
   (waf-route-rule "/shop/products/:category~/:slug~" '("GET" "HEAD" "OPTIONS") '() '() 0)
   (waf-route-rule "/shop/search" '("GET" "HEAD" "OPTIONS") '("cat" "page" "q" "sort") '() 0)
   (waf-route-rule "/shop/splash/dismiss" '("OPTIONS" "POST") '()
                   '("next" "returnTo" "returnto") 4096)
   (waf-route-rule "/shop/splash/reset" '("OPTIONS" "POST") '()
                   '("next" "returnTo" "returnto") 4096)
   (waf-route-rule "/shop/theme" '("OPTIONS" "POST") '()
                   '("returnTo" "returnto" "theme") 4096)
   (waf-route-rule "/shop/wishlist" '("GET" "HEAD" "OPTIONS") '() '() 0)
   (waf-route-rule "/shop/wishlist/toggle" '("OPTIONS" "POST") '()
                   '("returnTo" "returnto" "slug") 4096)
   (waf-route-rule "/shop/wishlist/toggle/:slug~" '("OPTIONS" "POST") '()
                   '("returnTo" "returnto" "slug") 4096)))

(define (merge-sorted-scripts base extra)
  (define seen (hash))
  (define acc '())
  (safe-for-each
   (lambda (s)
     (when (and (string? s) (not (string=? s "")) (not (hash-has-key? seen s)))
       (set! seen (hash-set seen s #t))
       (set! acc (cons s acc))))
   (safe-append base extra))
  (sort-strings-asc acc))

(define (default-edge-waf-policy mode allowed-scripts world-title)
  (define scripts (merge-sorted-scripts waf-default-scripts allowed-scripts))
  (waf-policy (if (and (string? world-title) (not (string=? world-title "")))
                  world-title
                  "LSL Edge")
              1
              (waf-normalize-mode mode)
              default-edge-routes
              '("GET" "HEAD" "POST" "PUT" "PATCH" "DELETE" "OPTIONS")
              scripts
              512
              1024
              64
              8192
              262144
              12
              '()))

;; ---------------------------------------------------------------------------
;; Exported Constants & Functions
;; ---------------------------------------------------------------------------

(define WAF_VALID_MODES (rkt->js waf-valid-modes))
(define WAF_DEFAULT_SCRIPTS (rkt->js (sort-strings-asc waf-default-scripts)))
(define WAF_EXTRA_SCRIPTS (rkt->js waf-supported-extra-scripts))
(define WAF_STANDARD_METHODS (rkt->js '("GET" "HEAD" "POST" "PUT" "PATCH" "DELETE" "OPTIONS")))

(define (normalizeWafMode raw [fallback #f])
  (define s (str-downcase (str-trim (js-text->rkt raw))))
  (define fb (if (and fallback (not ($/null? fallback)) ($/defined? fallback))
                 (waf-normalize-mode (js-text->rkt fallback))
                 waf-default-mode))
  (js-string (if (member s waf-valid-modes) s fb)))

(define (isWafSensitiveKey name)
  (if (waf-sensitive-key? (js-text->rkt name)) #t #f))

(define (detectWafScripts text)
  (rkt->js (waf-detect-scripts (js-text->rkt text))))

(define (checkWafUnicodeText text [allowed-or-opts #f] [extra-opts #f])
  (define s (js-text->rkt text))
  (define opts-obj
    (cond
      [(and extra-opts (not ($/null? extra-opts)) ($/defined? extra-opts) (js-object? extra-opts))
       extra-opts]
      [(and allowed-or-opts
            (not ($/null? allowed-or-opts))
            ($/defined? allowed-or-opts)
            (not (js-array? allowed-or-opts))
            (js-object? allowed-or-opts))
       allowed-or-opts]
      [else #f]))
  (define scripts
    (cond
      [(and allowed-or-opts (js-array? allowed-or-opts))
       (js-str-list->rkt allowed-or-opts waf-default-scripts)]
      [opts-obj
       (define raw-sc ($ opts-obj 'allowedScripts))
       (if (and raw-sc (not ($/null? raw-sc)) ($/defined? raw-sc))
           (js-str-list->rkt raw-sc waf-default-scripts)
           waf-default-scripts)]
      [else waf-default-scripts]))
  (define allow-ws?
    (if opts-obj
        (let ([v ($ opts-obj 'allowBodyWhitespace)])
          (if (or (not ($/defined? v)) ($/null? v)) #t (if v #t #f)))
        #t))
  (define decode-json?
    (if opts-obj
        (let ([v ($ opts-obj 'decodeJsonEscapes)])
          (if (or (not ($/defined? v)) ($/null? v)) #f (if v #t #f)))
        #f))
  (define-values (ok? rule-id reason observed)
    (waf-check-unicode-text s
                            scripts
                            #:allow-body-ws? allow-ws?
                            #:decode-json-escapes? decode-json?))
  ($/obj
   [ok (if ok? #t #f)]
   [ruleId (if (string? rule-id) (js-string rule-id) $/null)]
   [reason (if (string? reason) (js-string reason) ($/str ""))]
   [observedScripts (rkt->js observed)]))

(define (redactWafHeaders headers-input)
  (rkt->js (waf-redact-headers (js-pairs->rkt headers-input))))

(define (redactWafQuery query-input)
  (rkt->js (waf-redact-query-pairs (js-pairs->rkt query-input))))

(define (compileDefaultEdgeWafPolicy [mode #f] [allowed-scripts #f] [world-title #f])
  (define m (if (and mode (not ($/null? mode)) ($/defined? mode))
                (js-text->rkt mode)
                waf-default-mode))
  (define sc (if (and allowed-scripts (not ($/null? allowed-scripts)) ($/defined? allowed-scripts))
                 (js-str-list->rkt allowed-scripts waf-default-scripts)
                 waf-default-scripts))
  (define title (if (and world-title (not ($/null? world-title)) ($/defined? world-title))
                    (js-text->rkt world-title)
                    "LSL Edge"))
  (rkt->js (waf-policy->data (default-edge-waf-policy m sc title))))

(define (waf-str-has-ws? s)
  (define len (string-length s))
  (define i 0)
  (define hit? #f)
  (run-iterative
   (lambda () (and (not hit?) (< i len)))
   (lambda ()
     (let inner ([k 0])
       (when (and (< k 32) (not hit?) (< i len))
         (when (<= (char->integer (string-ref s i)) 32)
           (set! hit? #t))
         (set! i (+ i 1))
         (inner (+ k 1))))))
  hit?)

(define (waf-throw-err! msg)
  (error 'compileWafPolicy msg))

(define (waf-hash-str h k [fallback ""])
  (define v (and (hash? h) (hash-ref h k #f)))
  (cond
    [(string? v) (str-trim v)]
    [(symbol? v) (str-trim (symbol->string v))]
    [else fallback]))

(define (waf-hash-any-str h keys [fallback ""])
  (if (not (pair? keys))
      fallback
      (let ([v (waf-hash-str h (car keys) "")])
        (if (not (string=? v ""))
            v
            (waf-hash-any-str h (cdr keys) fallback)))))

(define (waf-valid-route-pattern? pat base-pol)
  (cond
    [(or (str-contains? pat "..")
         (str-contains? pat "\\")
         (str-contains? pat "%")
         (waf-str-has-ws? pat))
     (string-append "Unsafe route pattern '" pat "' rejected by WAF route policy.")]
    [else
     (define req (make-waf-request #:method "GET" #:raw-path pat))
     (define dec (waf-evaluate-request base-pol req #:enforce-routes? #f))
     (if (waf-decision-allow? dec)
         #f
         (string-append "Route '" pat "' blocked by WAF rule '"
                        (waf-decision-rule-id dec) "': " (waf-decision-reason dec)))]))

(define (compileWafPolicy spec-or-data [opts #f])
  (define r (if (and spec-or-data (not ($/null? spec-or-data)) ($/defined? spec-or-data))
                (js->rkt spec-or-data)
                (hash)))
  (define bp
    (let ([b (and (hash? r) (hash-ref r "blueprint" #f))])
      (if (hash? b) b r)))
  (define opts-r
    (if (and opts (not ($/null? opts)) ($/defined? opts))
        (js->rkt opts)
        (hash)))
  (define raw-mode (waf-hash-str opts-r "mode" waf-default-mode))
  (define mode (if (string=? raw-mode "") waf-default-mode (waf-normalize-mode raw-mode)))
  (define scripts
    (let ([sv (and (hash? opts-r) (hash-ref opts-r "allowedScripts" #f))])
      (if (list? sv)
          (let ([clean (safe-filter (lambda (s) (and (string? s) (not (string=? (str-trim s) "")))) sv)])
            (if (pair? clean) clean waf-default-scripts))
          waf-default-scripts)))
  (define raw-title
    (let ([bt (waf-hash-str bp "title" "")]
          [rt (waf-hash-str r "title" "")])
      (cond
        [(not (string=? bt "")) bt]
        [(not (string=? rt "")) rt]
        [else "LSL Candidate"])))
  (define-values (title-ok? title-rule title-reason _obs)
    (waf-check-unicode-text raw-title scripts #:allow-body-ws? #f #:decode-json-escapes? #f))
  (unless title-ok?
    (waf-throw-err!
     (string-append "Title failed WAF Unicode check (" (or title-rule "WAF") "): " (or title-reason "invalid"))))
  (define base-pol (default-edge-waf-policy mode scripts raw-title))

  (define raw-routes (if (hash? bp) (hash-ref bp "routes" '()) '()))
  (define rooms '())
  (when (list? raw-routes)
    (define idx 0)
    (safe-for-each
     (lambda (rm)
       (set! idx (+ idx 1))
       (when (hash? rm)
         (define rid-str (waf-hash-str rm "id" ""))
         (define rname (waf-hash-str rm "name" (if (string=? rid-str "") "room" rid-str)))
         (define raw-route
           (let ([rt (waf-hash-str rm "route" "")])
             (cond
               [(not (string=? rt "")) rt]
               [(not (string=? rid-str "")) (string-append "/" rid-str)]
               [else ""])))
         (unless (string=? raw-route "")
           (define norm-route (if (str-prefix? raw-route "/") raw-route (string-append "/" raw-route)))
           (define err (waf-valid-route-pattern? norm-route base-pol))
           (when err (waf-throw-err! err))
           (define rid-sym
             (string->symbol (if (string=? rid-str "")
                                 (string-append "room-" (number->string idx))
                                 rid-str)))
           (set! rooms (cons (room-def rid-sym rname norm-route "" #f '() (hasheq)) rooms)))))
     raw-routes))

  (define raw-models (if (hash? bp) (hash-ref bp "models" '()) '()))
  (define kinds '())
  (when (list? raw-models)
    (safe-for-each
     (lambda (kd)
       (when (hash? kd)
         (define kstr (waf-hash-any-str kd '("name" "kind") ""))
         (unless (string=? kstr "")
           (define pstr (waf-hash-str kd "parent" "thing"))
           (define raw-props (hash-ref kd "properties" '()))
           (define pdefs '())
           (when (list? raw-props)
             (safe-for-each
              (lambda (pd)
                (when (hash? pd)
                  (define pname (waf-hash-str pd "name" ""))
                  (unless (string=? pname "")
                    (define ptype (waf-hash-str pd "type" "text"))
                    (define pdef (hash-ref pd "default" #f))
                    (set! pdefs (cons (prop-def (string->symbol pname) (string->symbol ptype) pdef) pdefs)))))
              raw-props))
           (set! kinds (cons (kind-def (string->symbol kstr) (string->symbol pstr) (safe-reverse pdefs)) kinds)))))
     raw-models))

  (define raw-trans (if (hash? bp) (hash-ref bp "transclusions" '()) '()))
  (define trans-refs '())
  (when (list? raw-trans)
    (define idx 0)
    (safe-for-each
     (lambda (tr)
       (set! idx (+ idx 1))
       (when (hash? tr)
         (define tid (waf-hash-str tr "id" (string-append "transclusion-" (number->string idx))))
         (define scope (waf-hash-str tr "scope" "kinds"))
         (define h (waf-hash-str tr "handle" ""))
         (define slug (waf-hash-any-str tr '("siteSlug" "site-slug" "site_slug" "slug") ""))
         (define ver (hash-ref tr "version" #f))
         (define sha (waf-hash-str tr "sha256" ""))
         (define rstr (waf-hash-any-str tr '("roomId" "room-id" "room_id") ""))
         (unless (valid-xanadu-handle? h)
           (waf-throw-err! (string-append "Invalid Xanadu transclusion handle '" h "'.")))
         (unless (valid-xanadu-slug? slug)
           (waf-throw-err! (string-append "Invalid Xanadu transclusion site slug '" slug "'.")))
         (unless (and (integer? ver) (>= ver 1))
           (waf-throw-err! "Xanadu transclusion version must be a positive integer."))
         (unless (or (string=? sha "") (valid-sha256-hex? sha))
           (waf-throw-err! "Xanadu transclusion sha256 must be 64 lowercase hex characters."))
         (set! trans-refs
               (cons (transclusion-ref (string->symbol tid)
                                       (string->symbol scope)
                                       h
                                       slug
                                       ver
                                       (if (string=? sha "") #f sha)
                                       (if (string=? rstr "") #f (string->symbol rstr)))
                     trans-refs))))
     raw-trans))

  (define raw-sls (if (hash? bp) (hash-ref bp "stageLinks" '()) '()))
  (define stage-links '())
  (when (list? raw-sls)
    (define idx 0)
    (safe-for-each
     (lambda (sl)
       (set! idx (+ idx 1))
       (when (hash? sl)
         (define sid (waf-hash-str sl "id" (string-append "stage-link-" (number->string idx))))
         (define skind (waf-hash-str sl "kind" "link-exit"))
         (define dir (waf-hash-str sl "direction" "north"))
         (define from-r (waf-hash-any-str sl '("fromRoomId" "from-room-id" "from_room_id") ""))
         (define mr (waf-hash-any-str sl '("mountRoute" "mount-route" "mount_route") ""))
         (define h (waf-hash-str sl "handle" ""))
         (define slug (waf-hash-any-str sl '("siteSlug" "site-slug" "site_slug" "slug") ""))
         (define troom (waf-hash-any-str sl '("targetRoom" "target-room" "target_room" "room") ""))
         (unless (valid-xanadu-handle? h)
           (waf-throw-err! (string-append "Invalid Xanadu stage-link handle '" h "'.")))
         (unless (valid-xanadu-slug? slug)
           (waf-throw-err! (string-append "Invalid Xanadu stage-link site slug '" slug "'.")))
         (unless (valid-xanadu-room-slug? troom)
           (waf-throw-err! (string-append "Invalid Xanadu stage-link target room '" troom "'.")))
         (unless (string=? mr "")
           (unless (valid-xanadu-mount-route? mr)
             (waf-throw-err! (string-append "Unsafe Xanadu mount route '" mr "' rejected by WAF.")))
           (define norm-mr (if (str-prefix? mr "/") mr (string-append "/" mr)))
           (define mr-err (waf-valid-route-pattern? norm-mr base-pol))
           (when mr-err (waf-throw-err! mr-err)))
         (set! stage-links
               (cons (stage-link-def (string->symbol sid)
                                     (string->symbol skind)
                                     (string->symbol dir)
                                     (if (string=? from-r "") #f (string->symbol from-r))
                                     (if (string=? mr "") #f mr)
                                     h
                                     slug
                                     troom)
                     stage-links))))
     raw-sls))

  (define init-room
    (if (pair? rooms) (room-def-id (car (safe-reverse rooms))) #f))
  (define spec
    (world-spec raw-title
                ""
                (safe-reverse kinds)
                '()
                (safe-reverse rooms)
                '()
                '()
                init-room
                (hasheq)
                "" "adventure" "room" "sci" "" "" '() '() "" "" "hybrid" "" (hasheq) (hasheq)
                (safe-reverse trans-refs)
                (safe-reverse stage-links)))
  (define compiled
    (compile-waf-policy spec
                        #:mode mode
                        #:allowed-scripts scripts
                        #:include-static? #t
                        #:include-edge-routes? #t))
  (rkt->js (waf-policy->data compiled)))

(define (extractWafShape policy-data req-data)
  (define pol (js->waf-policy policy-data))
  (define req (js->waf-request req-data))
  (rkt->js (waf-extract-shape pol req)))

(define (evaluateWafRequest policy-data req-data [opts #f])
  (define pol (js->waf-policy policy-data))
  (define req (js->waf-request req-data))
  (define enforce-routes?
    (if (and opts (not ($/null? opts)) ($/defined? opts) (js-object? opts))
        (let ([v ($ opts 'enforceRoutes)])
          (if (or (not ($/defined? v)) ($/null? v)) #t (if v #t #f)))
        #t))
  (define dec (waf-evaluate-request pol req #:enforce-routes? enforce-routes?))
  ($/obj
   [allow (if (waf-decision-allow? dec) #t #f)]
   [status (waf-decision-status dec)]
   [ruleId (js-string (waf-decision-rule-id dec))]
   [reason (js-string (waf-decision-reason dec))]
   [mode (js-string (waf-decision-mode dec))]
   [event (rkt->js (waf-decision-event-hash dec))]))

(define (mergeWafLearnedShapes policy-data shapes-list [allow-script-promo? #f])
  (define pol (js->waf-policy policy-data))
  (define raw-shapes (js->rkt shapes-list))
  (define shapes (if (list? raw-shapes) raw-shapes '()))
  (define promo? (if (and allow-script-promo?
                          (not ($/null? allow-script-promo?))
                          ($/defined? allow-script-promo?))
                     #t
                     #f))
  (define merged (waf-merge-learned-shapes pol shapes #:allow-script-promotion? promo?))
  (rkt->js (waf-policy->data merged)))

(define (exportWafPolicy policy-data [format #f])
  (define pol (js->waf-policy policy-data))
  (define fmt (str-downcase (str-trim (if (and format (not ($/null? format)) ($/defined? format))
                                          (js-text->rkt format)
                                          "json"))))
  (cond
    [(string=? fmt "caddy")
     ($/obj
      [ok #t]
      [status 200]
      [format ($/str "caddy")]
      [snippet (js-string (waf-policy->caddy-snippet pol))])]
    [(or (string=? fmt "cf") (string=? fmt "cloudflare"))
     ($/obj
      [ok #t]
      [status 200]
      [format ($/str "cf")]
      [ruleset (rkt->js (waf-policy->cf-ruleset-json pol))])]
    [else
     ($/obj
      [ok #t]
      [status 200]
      [format ($/str "json")]
      [policy (rkt->js (waf-policy->data pol))])]))
