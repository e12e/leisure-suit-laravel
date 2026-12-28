#lang racketscript/base

;; RacketScript ES6 Entrypoint for the Single-Source Positive-Security WAF Engine.
;; Compiles core/waf.rkt (+ core/strings.rkt, core/validation.rkt, core/world.rkt)
;; with zero world-fixture dependencies so Cloudflare Workers and Node unit tests
;; execute the exact same WAF rules as native Racket.

(require racketscript/interop
         "../../core/strings.rkt"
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
                   '("id" "jsonrpc" "method" "params") 262144)))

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
