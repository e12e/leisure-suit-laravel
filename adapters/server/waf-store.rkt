#lang racket/base

;; Stateful WAF runtime, redacted ring-buffer store, JSONL training recorder,
;; and admin triage/promotion helpers for adapters/server/http.rkt.

(require json
         net/url
         racket/date
         racket/file
         racket/port
         racket/string
         web-server/http
         "../../core/strings.rkt"
         "../../core/waf.rkt")

(provide
 make-waf-runtime
 waf-runtime-policy
 waf-runtime-mode
 waf-runtime-evaluate-http-request!
 waf-runtime-status-hash
 waf-runtime-set-mode!
 waf-runtime-approve-shape!
 waf-runtime-dismiss-fingerprint!
 waf-runtime-export)

(define max-waf-ring-entries 500)

(struct waf-runtime
  (sema
   policy-box
   record-path
   allowed-box
   denied-box
   shadow-box
   learned-count-box
   events-box
   denied-groups-box
   learned-map-box
   dismissed-box
   seq-box))

(define (jsexpr-safe v)
  (cond
    [(hash? v)
     (for/fold ([acc (hasheq)])
               ([(k val) (in-hash v)])
       (define sym-k
         (cond
           [(symbol? k) k]
           [(string? k) (string->symbol k)]
           [else (string->symbol (format "~a" k))]))
       (hash-set acc sym-k (jsexpr-safe val)))]
    [(list? v) (map jsexpr-safe v)]
    [(symbol? v) (symbol->string v)]
    [(or (string? v) (number? v) (boolean? v)) v]
    [(eq? v 'null) 'null]
    [else (format "~a" v)]))

(define (iso-now-string)
  (parameterize ([date-display-format 'iso-8601])
    (string-append (date->string (seconds->date (current-seconds) #f) #t) "Z")))

(define (parse-scripts-env raw)
  (cond
    [(and (list? raw) (pair? raw)) raw]
    [(and (string? raw) (not (string=? (string-trim raw) "")))
     (filter (lambda (s) (not (string=? s "")))
             (map string-trim (string-split raw ",")))]
    [else waf-default-scripts]))

(define (normalize-opt-path v)
  (cond
    [(not v) #f]
    [(path? v) (path->string v)]
    [(string? v)
     (let ([t (string-trim v)])
       (if (string=? t "") #f t))]
    [else #f]))

(define (make-waf-runtime spec
                          #:mode [mode #f]
                          #:allowed-scripts [scripts #f]
                          #:record-path [record-path #f])
  (define env-mode (getenv "LSL_WAF_MODE"))
  (define resolved-mode (waf-normalize-mode (or mode env-mode waf-default-mode)))
  (define resolved-scripts (parse-scripts-env (or scripts (getenv "LSL_WAF_SCRIPTS"))))
  (define resolved-record (normalize-opt-path (or record-path (getenv "LSL_WAF_RECORD"))))
  (define pol (compile-waf-policy spec
                                  #:mode resolved-mode
                                  #:allowed-scripts resolved-scripts))
  (waf-runtime (make-semaphore 1)
               (box pol)
               resolved-record
               (box 0)
               (box 0)
               (box 0)
               (box 0)
               (box '())
               (box (hash))
               (box (hash))
               (box (hash))
               (box 0)))

(define (waf-runtime-policy rt)
  (call-with-semaphore (waf-runtime-sema rt) (lambda () (unbox (waf-runtime-policy-box rt)))))

(define (waf-runtime-mode rt)
  (waf-policy-mode (waf-runtime-policy rt)))

(define (compute-jsexpr-depth v [d 0])
  (cond
    [(> d 32) d]
    [(hash? v)
     (for/fold ([mx (+ d 1)]) ([(_k val) (in-hash v)])
       (max mx (compute-jsexpr-depth val (+ d 1))))]
    [(list? v)
     (for/fold ([mx (+ d 1)]) ([item (in-list v)])
       (max mx (compute-jsexpr-depth item (+ d 1))))]
    [else d]))

(define (extract-http-headers-alist req)
  (for/list ([h (in-list (request-headers/raw req))])
    (cons (bytes->string/utf-8 (header-field h) #\?)
          (bytes->string/utf-8 (header-value h) #\?))))

(define (find-header-ci headers-alist target-lower)
  (for/or ([pair (in-list headers-alist)])
    (and (string=? (string-downcase (string-trim (car pair))) target-lower)
         (cdr pair))))

(define (build-raw-path-from-url u)
  (define raw-segs
    (for/list ([pp (in-list (url-path u))])
      (define p (path/param-path pp))
      (cond
        [(eq? p 'up) ".."]
        [(eq? p 'same) "."]
        [(string? p) p]
        [else (format "~a" p)])))
  (define path-part
    (if (null? raw-segs)
        "/"
        (string-append "/" (string-join raw-segs "/"))))
  (define q-pairs (url-query u))
  (if (null? q-pairs)
      path-part
      (string-append
       path-part
       "?"
       (string-join
        (for/list ([qp (in-list q-pairs)])
          (define k (symbol->string (car qp)))
          (define v (cdr qp))
          (if (string? v)
              (string-append k "=" v)
              k))
        "&"))))

(define (http-request->waf-request req)
  (define method-str (string-upcase (bytes->string/utf-8 (request-method req) #\?)))
  (define u (request-uri req))
  ;; Preserve raw percent-encoding from url->string when possible, falling back to structured reconstruction
  (define raw-target
    (with-handlers ([exn:fail? (lambda (_) (build-raw-path-from-url u))])
      (define s (url->string u))
      (if (string-prefix? s "/") s (build-raw-path-from-url u))))
  (define q-pairs
    (for/list ([qp (in-list (url-query u))])
      (cons (symbol->string (car qp))
            (if (string? (cdr qp)) (cdr qp) ""))))
  (define hdrs (extract-http-headers-alist req))
  (define ct (string-downcase (string-trim (or (find-header-ci hdrs "content-type") ""))))
  (define raw-body (request-post-data/raw req))
  (define body-len (if (bytes? raw-body) (bytes-length raw-body) 0))
  (define binary?
    (or (string-prefix? ct "audio/")
        (string-prefix? ct "image/")
        (string-prefix? ct "video/")
        (string-prefix? ct "application/octet-stream")))
  (define body-text
    (if (and (bytes? raw-body) (> body-len 0) (not binary?))
        (with-handlers ([exn:fail? (lambda (_) "")])
          (bytes->string/utf-8 raw-body))
        ""))
  (define-values (body-keys json-depth)
    (if (and (> (string-length body-text) 0)
             (or (string-contains? ct "json")
                 (let ([tr (string-trim body-text)])
                   (and (> (string-length tr) 0)
                        (char=? (string-ref tr 0) #\{)))))
        (with-handlers ([exn:fail? (lambda (_) (values '() 0))])
          (define parsed (string->jsexpr body-text))
          (if (hash? parsed)
              (values (for/list ([k (in-hash-keys parsed)])
                        (if (symbol? k) (symbol->string k) (format "~a" k)))
                      (compute-jsexpr-depth parsed 0))
              (values '() (compute-jsexpr-depth parsed 0))))
        (values '() 0)))
  (make-waf-request #:method method-str
                    #:raw-path raw-target
                    #:query-pairs q-pairs
                    #:headers hdrs
                    #:content-type ct
                    #:body-bytes body-len
                    #:body-text body-text
                    #:body-keys body-keys
                    #:json-depth json-depth))

(define (append-jsonl-event! record-path event-hash)
  (when (and (string? record-path) (not (string=? record-path "")))
    (with-handlers ([exn:fail? (lambda (_e) (void))])
      (define line (string-append (jsexpr->string (jsexpr-safe event-hash)) "\n"))
      (call-with-output-file record-path
        (lambda (out) (display line out))
        #:exists 'append))))

(define (waf-runtime-evaluate-http-request! rt req)
  (define waf-req (http-request->waf-request req))
  (define-values (decision record-ev)
    (call-with-semaphore
     (waf-runtime-sema rt)
     (lambda ()
       (define pol (unbox (waf-runtime-policy-box rt)))
       (define dec (waf-evaluate-request pol waf-req))
       (define mode (waf-decision-mode dec))
       (define ev0 (waf-decision-event-hash dec))
       (define next-seq (+ (unbox (waf-runtime-seq-box rt)) 1))
       (set-box! (waf-runtime-seq-box rt) next-seq)
       (define ts (iso-now-string))
       (define ev
         (hash-set (hash-set ev0 "id" (format "waf-~a" next-seq))
                   "timestamp" ts))
       (define would-block? (hash-ref ev "wouldBlock" #f))
       (define fp (hash-ref ev "fingerprint" ""))
       (define shape (hash-ref ev "shape" (hash)))

       ;; Update counters
       (cond
         [(not (waf-decision-allow? dec))
          (set-box! (waf-runtime-denied-box rt) (+ (unbox (waf-runtime-denied-box rt)) 1))]
         [(and (string=? mode "shadow") would-block?)
          (set-box! (waf-runtime-shadow-box rt) (+ (unbox (waf-runtime-shadow-box rt)) 1))
          (set-box! (waf-runtime-allowed-box rt) (+ (unbox (waf-runtime-allowed-box rt)) 1))]
         [else
          (set-box! (waf-runtime-allowed-box rt) (+ (unbox (waf-runtime-allowed-box rt)) 1))])

       ;; Record denied/shadow event in ring buffer & grouped triage map
       (when (or (not (waf-decision-allow? dec)) would-block?)
         (define prev-evs (unbox (waf-runtime-events-box rt)))
         (define next-evs (cons ev prev-evs))
         (set-box! (waf-runtime-events-box rt)
                   (if (> (length next-evs) max-waf-ring-entries)
                       (let loop ([xs next-evs] [n 0] [acc '()])
                         (if (or (null? xs) (>= n max-waf-ring-entries))
                             (reverse acc)
                             (loop (cdr xs) (+ n 1) (cons (car xs) acc))))
                       next-evs))
         (unless (hash-has-key? (unbox (waf-runtime-dismissed-box rt)) fp)
           (define dgroups (unbox (waf-runtime-denied-groups-box rt)))
           (define cur-g (hash-ref dgroups fp #f))
           (define next-count (if cur-g (+ (hash-ref cur-g "count" 0) 1) 1))
           (define next-g
             (hash "fingerprint" fp
                   "count" next-count
                   "lastSeen" ts
                   "mode" mode
                   "status" (hash-ref ev "wouldStatus" (waf-decision-status dec))
                   "ruleId" (hash-ref ev "wouldRuleId" (waf-decision-rule-id dec))
                   "reason" (waf-decision-reason dec)
                   "promotable" (hash-ref ev "promotable" #f)
                   "method" (hash-ref ev "method" "GET")
                   "path" (hash-ref ev "path" "/")
                   "routeTemplate" (hash-ref ev "routeTemplate" "/")
                   "queryKeys" (hash-ref ev "queryKeys" '())
                   "formKeys" (hash-ref ev "formKeys" '())
                   "bodyBytes" (hash-ref ev "bodyBytes" 0)
                   "observedScripts" (hash-ref ev "observedScripts" '())
                   "shape" shape))
           (set-box! (waf-runtime-denied-groups-box rt) (hash-set dgroups fp next-g))))

       ;; Capture training shape in learn mode
       (when (string=? mode "learn")
         (set-box! (waf-runtime-learned-count-box rt) (+ (unbox (waf-runtime-learned-count-box rt)) 1))
         (define lmap (unbox (waf-runtime-learned-map-box rt)))
         (define existing (hash-ref lmap fp #f))
         (define next-hits (if existing (+ (hash-ref existing "hits" 0) 1) 1))
         (define next-entry
           (hash "fingerprint" fp
                 "hits" next-hits
                 "lastSeen" ts
                 "wouldBlock" would-block?
                 "wouldRuleId" (hash-ref ev "wouldRuleId" "waf-allow")
                 "promotable" (or (not would-block?) (hash-ref ev "promotable" #f))
                 "shape" shape))
         (when (or existing (< (hash-count lmap) max-waf-ring-entries))
           (set-box! (waf-runtime-learned-map-box rt) (hash-set lmap fp next-entry))))

       (define should-record?
         (and (waf-runtime-record-path rt)
              (or (string=? mode "learn")
                  (not (waf-decision-allow? dec))
                  would-block?)))
       (values (waf-decision (waf-decision-allow? dec)
                             (waf-decision-status dec)
                             (waf-decision-rule-id dec)
                             (waf-decision-reason dec)
                             mode
                             ev)
               (and should-record? ev)))))
  (when record-ev
    (append-jsonl-event! (waf-runtime-record-path rt) record-ev))
  decision)

(define (waf-runtime-status-hash rt #:limit [limit 50])
  (call-with-semaphore
   (waf-runtime-sema rt)
   (lambda ()
     (define pol (unbox (waf-runtime-policy-box rt)))
     (define cap (max 1 (min 200 (if (integer? limit) limit 50))))
     (define raw-evs (unbox (waf-runtime-events-box rt)))
     (define trimmed-evs
       (let loop ([xs raw-evs] [n 0] [acc '()])
         (if (or (null? xs) (>= n cap))
             (reverse acc)
             (loop (cdr xs) (+ n 1) (cons (car xs) acc)))))
     (define denied-groups
       (sort (hash-values (unbox (waf-runtime-denied-groups-box rt)))
             (lambda (a b)
               (> (hash-ref a "count" 0) (hash-ref b "count" 0)))))
     (define learned-shapes
       (sort (hash-values (unbox (waf-runtime-learned-map-box rt)))
             (lambda (a b)
               (> (hash-ref a "hits" 0) (hash-ref b "hits" 0)))))
     (hash "ok" #t
           "status" 200
           "worldTitle" (waf-policy-world-title pol)
           "mode" (waf-policy-mode pol)
           "validModes" waf-valid-modes
           "allowedScripts" (waf-policy-allowed-scripts pol)
           "routeCount" (length (waf-policy-routes pol))
           "learnedRuleCount" (length (waf-policy-learned-shapes pol))
           "recordPathConfigured" (if (waf-runtime-record-path rt) #t #f)
           "counts" (hash "allowed" (unbox (waf-runtime-allowed-box rt))
                          "denied" (unbox (waf-runtime-denied-box rt))
                          "shadow" (unbox (waf-runtime-shadow-box rt))
                          "learned" (unbox (waf-runtime-learned-count-box rt)))
           "deniedGroups" denied-groups
           "recentEvents" trimmed-evs
           "learnedShapes" learned-shapes))))

(define (waf-runtime-set-mode! rt raw-mode)
  (define clean (if (string? raw-mode) (string-downcase (string-trim raw-mode)) ""))
  (if (not (member clean waf-valid-modes))
      (values #f "Invalid WAF mode. Expected one of: off, shadow, learn, enforce.")
      (call-with-semaphore
       (waf-runtime-sema rt)
       (lambda ()
         (define next-pol (waf-policy-with-mode (unbox (waf-runtime-policy-box rt)) clean))
         (set-box! (waf-runtime-policy-box rt) next-pol)
         (values #t (hash "ok" #t "status" 200 "mode" (waf-policy-mode next-pol)))))))

(define (waf-runtime-approve-shape! rt body-hash)
  (call-with-semaphore
   (waf-runtime-sema rt)
   (lambda ()
     (define fp (let ([v (or (hash-ref body-hash 'fingerprint #f)
                             (hash-ref body-hash "fingerprint" #f))])
                  (and (string? v) (string-trim v))))
     (define dgroups (unbox (waf-runtime-denied-groups-box rt)))
     (define lmap (unbox (waf-runtime-learned-map-box rt)))
     (define from-denied (and fp (hash-ref dgroups fp #f)))
     (define from-learned (and fp (hash-ref lmap fp #f)))
     (define source-entry (or from-denied from-learned))
     (define explicit-promotable?
       (if source-entry (hash-ref source-entry "promotable" #t) #t))
     (define shape-candidate
       (cond
         [(and source-entry (hash? (hash-ref source-entry "shape" #f)))
          (hash-ref source-entry "shape")]
         [(or (hash-ref body-hash 'routeTemplate #f)
              (hash-ref body-hash "routeTemplate" #f))
          (hash "method" (or (hash-ref body-hash 'method #f) (hash-ref body-hash "method" "GET"))
                "routeTemplate" (or (hash-ref body-hash 'routeTemplate #f) (hash-ref body-hash "routeTemplate" "/"))
                "queryKeys" (or (hash-ref body-hash 'queryKeys #f) (hash-ref body-hash "queryKeys" '()))
                "formKeys" (or (hash-ref body-hash 'formKeys #f) (hash-ref body-hash "formKeys" '()))
                "bodyBytes" (or (hash-ref body-hash 'maxBodyBytes #f) (hash-ref body-hash "maxBodyBytes" 0))
                "observedScripts" (or (hash-ref body-hash 'scripts #f) (hash-ref body-hash "scripts" '())))]
         [else #f]))
     (cond
       [(not shape-candidate)
        (values #f "Missing shape fingerprint or routeTemplate to approve.")]
       [(not explicit-promotable?)
        (values #f "Refused to approve non-promotable attack shape (traversal, probe, smuggling, or forbidden control).")]
       [else
        (define cur-pol (unbox (waf-runtime-policy-box rt)))
        (define allow-scripts?
          (if (or (hash-ref body-hash 'allowScriptPromotion #f)
                  (hash-ref body-hash "allowScriptPromotion" #f)
                  (and from-denied (equal? (hash-ref from-denied "ruleId" "") "waf-unicode-script")))
              #t
              #f))
        (define next-pol
          (waf-merge-learned-shapes cur-pol
                                    (list shape-candidate)
                                    #:allow-script-promotion? allow-scripts?))
        (if (equal? (waf-policy->data cur-pol) (waf-policy->data next-pol))
            (values #f "Shape was rejected as unsafe or already covered by policy.")
            (begin
              (set-box! (waf-runtime-policy-box rt) next-pol)
              (when fp
                (set-box! (waf-runtime-denied-groups-box rt) (hash-remove dgroups fp))
                (set-box! (waf-runtime-learned-map-box rt) (hash-remove lmap fp)))
              (values #t
                      (hash "ok" #t
                            "status" 200
                            "approved" #t
                            "fingerprint" (or fp (hash-ref shape-candidate "fingerprint" ""))
                            "routeCount" (length (waf-policy-routes next-pol))
                            "allowedScripts" (waf-policy-allowed-scripts next-pol)
                            "learnedRuleCount" (length (waf-policy-learned-shapes next-pol))))))]))))

(define (waf-runtime-dismiss-fingerprint! rt fp)
  (define clean (if (string? fp) (string-trim fp) ""))
  (if (string=? clean "")
      (values #f "Missing fingerprint to dismiss.")
      (call-with-semaphore
       (waf-runtime-sema rt)
       (lambda ()
         (set-box! (waf-runtime-denied-groups-box rt)
                   (hash-remove (unbox (waf-runtime-denied-groups-box rt)) clean))
         (set-box! (waf-runtime-learned-map-box rt)
                   (hash-remove (unbox (waf-runtime-learned-map-box rt)) clean))
         (set-box! (waf-runtime-dismissed-box rt)
                   (hash-set (unbox (waf-runtime-dismissed-box rt)) clean #t))
         (values #t (hash "ok" #t "status" 200 "dismissed" #t "fingerprint" clean))))))

(define (waf-runtime-export rt fmt)
  (define pol (waf-runtime-policy rt))
  (define clean (string-downcase (string-trim (if (string? fmt) fmt "json"))))
  (cond
    [(string=? clean "caddy")
     (hash "ok" #t "status" 200 "format" "caddy" "snippet" (waf-policy->caddy-snippet pol))]
    [(or (string=? clean "cf") (string=? clean "cloudflare"))
     (hash "ok" #t "status" 200 "format" "cf" "ruleset" (waf-policy->cf-ruleset-json pol))]
    [else
     (hash "ok" #t "status" 200 "format" "json" "policy" (waf-policy->data pol))]))
