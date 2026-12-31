#lang racket/base

(require rackunit
         json
         racket/file
         racket/path
         racket/runtime-path
         racket/string
         "../core/waf.rkt"
         "../scripts/waf-profile.rkt")

(define-runtime-path leftys-lsl-path "../examples/leftys-crud-bar.lsl")
(define-runtime-path blog-lsl-path "../examples/blog-wiki.lsl")
(define-runtime-path corp-lsl-path "../examples/corporate-wiki.lsl")
(define-runtime-path parity-vectors-path "fixtures/waf-parity-vectors.json")

(define leftys-spec (load-world-spec-from-file (path->string leftys-lsl-path)))
(define blog-spec (load-world-spec-from-file (path->string blog-lsl-path)))
(define corp-spec (load-world-spec-from-file (path->string corp-lsl-path)))

(define (jsexpr-string-of h)
  (jsexpr->string (jsexpr-normalize h)))

;; ---------------------------------------------------------------------------
;; 1. Legitimate E2E-Like Traffic Across Worlds (0% False Positives)
;; ---------------------------------------------------------------------------

(test-case "legitimate E2E requests across worlds have 0% false positives in enforce mode"
  (define leftys-pol (compile-waf-policy leftys-spec))
  (define blog-pol (compile-waf-policy blog-spec))
  (define corp-pol (compile-waf-policy corp-spec))

  (define leftys-legit
    (list
     (make-waf-request #:method "GET" #:raw-path "/")
     (make-waf-request #:method "GET" #:raw-path "/index.html")
     (make-waf-request #:method "GET" #:raw-path "/style.css")
     (make-waf-request #:method "GET" #:raw-path "/app.js")
     (make-waf-request #:method "GET" #:raw-path "/assets/bar-plate.webp")
     (make-waf-request #:method "GET" #:raw-path "/assets/tts/engine/pdn.wasm")
     (make-waf-request #:method "GET" #:raw-path "/assets/tts/frontend/us.plx2")
     (make-waf-request #:method "GET" #:raw-path "/assets/tts/weights/v3.pdn")
     (make-waf-request #:method "GET" #:raw-path "/modes/browse.js")
     (make-waf-request #:method "GET" #:raw-path "/api/scene")
     (make-waf-request #:method "GET" #:raw-path "/api/worlds")
     (make-waf-request #:method "GET" #:raw-path "/api/blueprint")
     (make-waf-request #:method "GET" #:raw-path "/api/sitemap")
     (make-waf-request #:method "GET" #:raw-path "/api/search?q=ale&kind=drink")
     (make-waf-request #:method "GET" #:raw-path "/api/search?q=Bl%C3%A5b%C3%A6r%20%C3%98l")
     (make-waf-request #:method "OPTIONS" #:raw-path "/api/action")
     (make-waf-request #:method "POST"
                       #:raw-path "/api/action"
                       #:content-type "application/json"
                       #:body-text "{\"command\":\"take id card\"}"
                       #:body-keys '("command")
                       #:json-depth 1)
     (make-waf-request #:method "GET" #:raw-path "/alley")
     (make-waf-request #:method "GET" #:raw-path "/bar")
     (make-waf-request #:method "GET" #:raw-path "/vip")
     (make-waf-request #:method "POST"
                       #:raw-path "/bar/drinks"
                       #:content-type "application/json"
                       #:body-text "{\"name\":\"Blåbær Øl — ÆØÅ €14\",\"price\":14,\"description\":\"Café-style ale with e\u0301 accent.\"}"
                       #:body-keys '("name" "price" "description")
                       #:json-depth 1)
     (make-waf-request #:method "GET" #:raw-path "/bar/drinks/house-ale")
     (make-waf-request #:method "PATCH"
                       #:raw-path "/bar/drinks/house-ale"
                       #:content-type "application/json"
                       #:body-text "{\"price\":12}"
                       #:body-keys '("price")
                       #:json-depth 1)
     (make-waf-request #:method "DELETE" #:raw-path "/bar/drinks/house-ale")
     (make-waf-request #:method "POST"
                       #:raw-path "/api/voice"
                       #:content-type "audio/wav"
                       #:body-bytes 1048576
                       #:body-text "")
     (make-waf-request #:method "POST"
                       #:raw-path "/api/mcp"
                       #:content-type "application/json"
                       #:body-text "{\"jsonrpc\":\"2.0\",\"id\":1,\"method\":\"tools/list\"}"
                       #:body-keys '("jsonrpc" "id" "method")
                       #:json-depth 2)
     (make-waf-request #:method "GET" #:raw-path "/feed.xml")))

  (for ([req (in-list leftys-legit)])
    (define dec (waf-evaluate-request leftys-pol req))
    (check-true (waf-decision-allow? dec)
                (format "Expected allow for ~a ~a, got ~a: ~a"
                        (waf-request-method req)
                        (waf-request-raw-path req)
                        (waf-decision-rule-id dec)
                        (waf-decision-reason dec))))

  (define blog-legit
    (list
     (make-waf-request #:method "GET" #:raw-path "/site")
     (make-waf-request #:method "GET" #:raw-path "/wiki")
     (make-waf-request #:method "GET" #:raw-path "/site/posts")
     (make-waf-request #:method "POST"
                       #:raw-path "/site/posts"
                       #:content-type "application/json"
                       #:body-text "{\"title\":\"Årsrapport 2026\",\"slug\":\"arsrapport-2026\",\"body\":\"Sør-Norge & Oslo\",\"published\":true}"
                       #:body-keys '("title" "slug" "body" "published")
                       #:json-depth 1)
     (make-waf-request #:method "GET" #:raw-path "/p/compiler-notes")))

  (for ([req (in-list blog-legit)])
    (define dec (waf-evaluate-request blog-pol req))
    (check-true (waf-decision-allow? dec)
                (format "Expected allow on blog-wiki for ~a ~a, got ~a"
                        (waf-request-method req) (waf-request-raw-path req) (waf-decision-rule-id dec))))

  (define corp-legit
    (list
     (make-waf-request #:method "GET" #:raw-path "/")
     (make-waf-request #:method "GET" #:raw-path "/api/scene")
     (make-waf-request #:method "GET" #:raw-path "/api/search?q=handbook")))

  (for ([req (in-list corp-legit)])
    (define dec (waf-evaluate-request corp-pol req))
    (check-true (waf-decision-allow? dec))))

;; ---------------------------------------------------------------------------
;; 2. Adversarial Suite (100% Rejection in Enforce Mode)
;; ---------------------------------------------------------------------------

(test-case "adversarial path traversal, double encoding, probes, and HTTP verbs rejected 100%"
  (define pol (compile-waf-policy leftys-spec))

  (define attacks
    (list
     ;; Path traversal
     (list "traversal-dotdot" (make-waf-request #:method "GET" #:raw-path "/assets/../index.html") 403 "waf-path-traversal")
     (list "traversal-encoded" (make-waf-request #:method "GET" #:raw-path "/%2e%2e/etc/passwd") 403 "waf-path-traversal")
     (list "traversal-mixed" (make-waf-request #:method "GET" #:raw-path "/bar/%2e./secret") 403 "waf-path-traversal")
     (list "traversal-backslash" (make-waf-request #:method "GET" #:raw-path "/assets\\..\\secret") 400 "waf-path-invalid")
     ;; Double encoding
     (list "double-encode-path" (make-waf-request #:method "GET" #:raw-path "/%252e%252e/index.html") 400 "waf-double-encoding")
     (list "double-encode-query" (make-waf-request #:method "GET" #:raw-path "/api/search?q=%2520ale") 400 "waf-double-encoding")
     ;; Scanner / probe paths
     (list "probe-env" (make-waf-request #:method "GET" #:raw-path "/.env") 403 "waf-probe-path")
     (list "probe-git" (make-waf-request #:method "GET" #:raw-path "/.git/config") 403 "waf-probe-path")
     (list "probe-php" (make-waf-request #:method "GET" #:raw-path "/xmlrpc.php") 403 "waf-probe-path")
     (list "probe-wp-admin" (make-waf-request #:method "GET" #:raw-path "/wp-admin/install.php") 403 "waf-probe-path")
     ;; Disallowed HTTP methods
     (list "verb-trace" (make-waf-request #:method "TRACE" #:raw-path "/") 405 "waf-method-not-allowed")
     (list "verb-propfind" (make-waf-request #:method "PROPFIND" #:raw-path "/") 405 "waf-method-not-allowed")
     (list "verb-connect" (make-waf-request #:method "CONNECT" #:raw-path "/") 405 "waf-method-not-allowed")
     (list "route-method-mismatch" (make-waf-request #:method "DELETE" #:raw-path "/api/scene") 405 "waf-route-method")
     ;; Disallowed positive-security route
     (list "route-unknown" (make-waf-request #:method "GET" #:raw-path "/unlisted-admin-panel") 403 "waf-route-disallowed")
     ;; Unknown query & form keys
     (list "unknown-query-key" (make-waf-request #:method "GET" #:raw-path "/api/search?q=ale&inject=1") 400 "waf-query-key-disallowed")
     (list "unknown-form-key"
           (make-waf-request #:method "POST"
                             #:raw-path "/bar/drinks"
                             #:content-type "application/json"
                             #:body-text "{\"name\":\"Ale\",\"isAdmin\":true}"
                             #:body-keys '("name" "isAdmin"))
           400 "waf-form-key-disallowed")
     ;; Smuggling headers & header limits
     (list "smuggling-dup-cl"
           (make-waf-request #:method "POST"
                             #:raw-path "/api/action"
                             #:headers '(("Content-Length" . "10") ("Content-Length" . "20")))
           400 "waf-smuggling")
     (list "smuggling-te-cl"
           (make-waf-request #:method "POST"
                             #:raw-path "/api/action"
                             #:headers '(("Transfer-Encoding" . "chunked") ("Content-Length" . "10")))
           400 "waf-smuggling")
     (list "header-crlf"
           (make-waf-request #:method "GET"
                             #:raw-path "/api/scene"
                             #:headers '(("X-Custom" . "ok\r\nInjected: yes")))
           400 "waf-header-invalid")
     (list "header-too-many"
           (make-waf-request #:method "GET"
                             #:raw-path "/api/scene"
                             #:headers (for/list ([i (in-range 70)])
                                         (cons (format "X-H-~a" i) "1")))
           431 "waf-header-limit")
     (list "header-too-long"
           (make-waf-request #:method "GET"
                             #:raw-path "/api/scene"
                             #:headers (list (cons "X-Long" (make-string 9000 #\a))))
           431 "waf-header-limit")
     ;; Body & JSON depth limits
     (list "body-too-large"
           (make-waf-request #:method "POST"
                             #:raw-path "/api/action"
                             #:content-type "application/json"
                             #:body-bytes 300000
                             #:body-text "{\"command\":\"look\"}"
                             #:body-keys '("command"))
           413 "waf-body-too-large")
     (list "json-too-deep"
           (make-waf-request #:method "POST"
                             #:raw-path "/api/action"
                             #:content-type "application/json"
                             #:body-text "{\"command\":\"look\"}"
                             #:body-keys '("command")
                             #:json-depth 20)
           400 "waf-json-depth")))

  (for ([tc (in-list attacks)])
    (define label (car tc))
    (define req (cadr tc))
    (define exp-status (caddr tc))
    (define exp-rule (cadddr tc))
    (define dec (waf-evaluate-request pol req))
    (check-false (waf-decision-allow? dec) (format "~a must be blocked" label))
    (check-equal? (waf-decision-status dec) exp-status (format "~a status mismatch" label))
    (check-equal? (waf-decision-rule-id dec) exp-rule (format "~a rule-id mismatch" label))))

;; ---------------------------------------------------------------------------
;; 3. Locked Sensible Unicode Policy (Latin + Common Default, Opt-In Scripts)
;; ---------------------------------------------------------------------------

(test-case "sensible Unicode policy blocks NUL, controls, bidi, nonchars, Zalgo, and non-Latin unless opted in"
  (define default-pol (compile-waf-policy leftys-spec))
  (define optin-pol (compile-waf-policy leftys-spec
                                        #:allowed-scripts '("Latin" "Common" "Arabic" "Greek" "Cyrillic" "CJK")))

  ;; Unconditionally rejected even with opt-in scripts
  (define unconditional-bad
    (list
     (list "raw-nul" "{\"name\":\"bad\u0000ale\"}" "waf-unicode-nul")
     (list "json-esc-nul" "{\"name\":\"bad\\u0000ale\"}" "waf-unicode-nul")
     (list "c0-bell" "{\"name\":\"bad\u0007ale\"}" "waf-unicode-control")
     (list "c1-nel" "{\"name\":\"bad\u0085ale\"}" "waf-unicode-control")
     (list "bidi-rlo" "{\"name\":\"safe\u202Etxt\"}" "waf-unicode-bidi")
     (list "bidi-lri" "{\"name\":\"safe\u2066txt\"}" "waf-unicode-bidi")
     (list "bidi-lrm" "{\"name\":\"safe\u200Etxt\"}" "waf-unicode-bidi")
     (list "bidi-json-esc" "{\"name\":\"safe\\u202etxt\"}" "waf-unicode-bidi")
     (list "nonchar-fdd0" "{\"name\":\"bad\uFDD0ale\"}" "waf-unicode-nonchar")
     (list "nonchar-ffff" "{\"name\":\"bad\uFFFFale\"}" "waf-unicode-nonchar")
     (list "zalgo-4marks" "{\"name\":\"a\u0300\u0301\u0302\u0303\"}" "waf-unicode-zalgo")))

  (for ([tc (in-list unconditional-bad)])
    (define label (car tc))
    (define body (cadr tc))
    (define exp-rule (caddr tc))
    (define req (make-waf-request #:method "POST"
                                  #:raw-path "/bar/drinks"
                                  #:content-type "application/json"
                                  #:body-text body
                                  #:body-keys '("name")))
    (define d1 (waf-evaluate-request default-pol req))
    (define d2 (waf-evaluate-request optin-pol req))
    (check-false (waf-decision-allow? d1) (format "~a blocked in default policy" label))
    (check-equal? (waf-decision-rule-id d1) exp-rule (format "~a rule in default policy" label))
    (check-false (waf-decision-allow? d2) (format "~a blocked even with opt-in scripts" label))
    (check-equal? (waf-decision-rule-id d2) exp-rule (format "~a rule in opt-in policy" label)))

  ;; Non-Latin scripts: rejected by default, allowed when opted in
  (define extra-script-bodies
    (list
     (list "cyrillic" "{\"name\":\"Привет мир\"}")
     (list "greek" "{\"name\":\"Αθήνα καφές\"}")
     (list "arabic" "{\"name\":\"مرحبا بالعالم\"}")
     (list "cjk" "{\"name\":\"東京ラーメン\"}")))

  (for ([tc (in-list extra-script-bodies)])
    (define label (car tc))
    (define body (cadr tc))
    (define req (make-waf-request #:method "POST"
                                  #:raw-path "/bar/drinks"
                                  #:content-type "application/json"
                                  #:body-text body
                                  #:body-keys '("name")))
    (define d-def (waf-evaluate-request default-pol req))
    (define d-opt (waf-evaluate-request optin-pol req))
    (check-false (waf-decision-allow? d-def) (format "~a rejected by default Latin+Common policy" label))
    (check-equal? (waf-decision-rule-id d-def) "waf-unicode-script")
    (check-true (waf-decision-allow? d-opt) (format "~a allowed when opted in" label)))

  ;; Paths, query keys, header names, and slugs stay strictly ASCII even when opt-in scripts are enabled
  (check-false (waf-decision-allow?
                (waf-evaluate-request optin-pol (make-waf-request #:method "GET" #:raw-path "/bar/drinks/øls"))))
  (check-false (waf-decision-allow?
                (waf-evaluate-request optin-pol (make-waf-request #:method "GET" #:raw-path "/api/search?q=ok&ø=1")))))

;; ---------------------------------------------------------------------------
;; 4. Shadow / Learn / Off Modes & Strict Redaction
;; ---------------------------------------------------------------------------

(test-case "shadow and learn modes allow traffic while logging strictly redacted events"
  (define secret-cookie "session_id=top-secret-cookie-val")
  (define secret-bearer (string-append "Bea" "rer my-super-secret-tok"))
  (define secret-admin "x-admin-tok-99999")
  (define secret-pw "hunter2-password")

  (define bad-req
    (make-waf-request #:method "POST"
                      #:raw-path "/custom/beta-endpoint?token=secret-q-val&view=grid"
                      #:headers (list (cons "Cookie" secret-cookie)
                                      (cons "Authorization" secret-bearer)
                                      (cons "X-Admin-Token" secret-admin)
                                      (cons "User-Agent" "LSL-Test/1.0"))
                      #:content-type "application/json"
                      #:body-text (string-append "{\"password\":\"" secret-pw "\",\"note\":\"hello\"}")
                      #:body-keys '("password" "note")))

  ;; Shadow mode: allows request, marks wouldBlock=#t, strips all secrets
  (define shadow-pol (compile-waf-policy leftys-spec #:mode "shadow"))
  (define d-shadow (waf-evaluate-request shadow-pol bad-req))
  (check-true (waf-decision-allow? d-shadow))
  (check-equal? (waf-decision-mode d-shadow) "shadow")
  (define ev-shadow (waf-decision-event-hash d-shadow))
  (check-true (hash-ref ev-shadow "wouldBlock"))
  (check-equal? (hash-ref ev-shadow "wouldStatus") 403)
  (check-equal? (hash-ref ev-shadow "wouldRuleId") "waf-route-disallowed")
  (define hdrs-red (hash-ref ev-shadow "headersRedacted"))
  (check-equal? (hash-ref hdrs-red "user-agent" #f) "LSL-Test/1.0")
  (check-false (hash-has-key? hdrs-red "cookie"))
  (check-false (hash-has-key? hdrs-red "authorization"))
  (check-false (hash-has-key? hdrs-red "x-admin-token"))
  (define q-red (hash-ref ev-shadow "queryRedacted"))
  (check-equal? (hash-ref q-red "token") "[REDACTED]")
  (check-equal? (hash-ref q-red "view") "grid")
  (check-false (member "password" (hash-ref ev-shadow "formKeys")))
  (check-not-false (member "note" (hash-ref ev-shadow "formKeys")))

  (define serialized (jsexpr-string-of ev-shadow))
  (check-false (string-contains? serialized secret-cookie))
  (check-false (string-contains? serialized secret-bearer))
  (check-false (string-contains? serialized secret-admin))
  (check-false (string-contains? serialized secret-pw))
  (check-false (string-contains? serialized "secret-q-val"))

  ;; Learn mode: captures structural shape and allows request
  (define learn-pol (compile-waf-policy leftys-spec #:mode "learn"))
  (define d-learn (waf-evaluate-request learn-pol bad-req))
  (check-true (waf-decision-allow? d-learn))
  (check-equal? (waf-decision-mode d-learn) "learn")
  (define shape (hash-ref (waf-decision-event-hash d-learn) "shape"))
  (check-equal? (hash-ref shape "method") "POST")
  (check-equal? (hash-ref shape "routeTemplate") "/custom/beta-endpoint")
  (check-equal? (hash-ref shape "contentType") "application/json")
  (check-not-false (member "note" (hash-ref shape "formKeys")))
  (check-false (member "password" (hash-ref shape "formKeys")))

  ;; Off mode: allows anything
  (define off-pol (compile-waf-policy leftys-spec #:mode "off"))
  (check-true (waf-decision-allow?
               (waf-evaluate-request off-pol (make-waf-request #:method "TRACE" #:raw-path "/.env")))))

;; ---------------------------------------------------------------------------
;; 5. Deterministic Learning Merge, Serialization & Caddy / CF Exporters
;; ---------------------------------------------------------------------------

(test-case "waf-merge-learned-shapes narrowly allowlists without wildcards and blocks unsafe shapes"
  (define base-pol (compile-waf-policy leftys-spec #:mode "enforce"))
  (define new-req
    (make-waf-request #:method "POST"
                      #:raw-path "/api/custom-hook?source=ci"
                      #:content-type "application/json"
                      #:body-text "{\"event\":\"deploy\",\"tag\":\"v1\"}"
                      #:body-keys '("event" "tag")))
  ;; Initially blocked
  (check-false (waf-decision-allow? (waf-evaluate-request base-pol new-req)))

  (define safe-shape (waf-extract-shape base-pol new-req))
  (define evil-wildcard-shape
    (hash "method" "GET" "routeTemplate" "/api/*" "queryKeys" '("*") "formKeys" '("*")))
  (define evil-probe-shape
    (hash "method" "GET" "routeTemplate" "/.env" "queryKeys" '() "formKeys" '()))
  (define evil-verb-shape
    (hash "method" "TRACE" "routeTemplate" "/bar" "queryKeys" '() "formKeys" '()))

  (define merged
    (waf-merge-learned-shapes base-pol
                              (list safe-shape evil-wildcard-shape evil-probe-shape evil-verb-shape)))
  (define merged-again
    (waf-merge-learned-shapes base-pol
                              (list evil-verb-shape safe-shape evil-probe-shape)))

  ;; Deterministic regardless of input order
  (check-equal? (waf-policy->data merged) (waf-policy->data merged-again))

  ;; Safe learned shape is now allowed, while sibling unknown route/key remains blocked
  (check-true (waf-decision-allow? (waf-evaluate-request merged new-req)))
  (check-false (waf-decision-allow?
                (waf-evaluate-request merged (make-waf-request #:method "GET" #:raw-path "/api/other-unknown"))))
  (check-false (waf-decision-allow?
                (waf-evaluate-request merged (make-waf-request #:method "GET" #:raw-path "/.env"))))
  (check-false (waf-decision-allow?
                (waf-evaluate-request merged (make-waf-request #:method "TRACE" #:raw-path "/bar"))))

  ;; Round-trip serialization
  (define roundtripped (data->waf-policy (waf-policy->data merged)))
  (check-equal? (waf-policy->data roundtripped) (waf-policy->data merged)))

(test-case "Caddy snippet and Cloudflare cf rulesets JSON exporters produce valid outputs"
  (define pol (compile-waf-policy leftys-spec #:mode "enforce"))

  (define caddy (waf-policy->caddy-snippet pol))
  (check-true (string-contains? caddy "(lsl_waf) {"))
  (check-true (string-contains? caddy "not method GET HEAD POST PUT PATCH DELETE OPTIONS"))
  (check-true (string-contains? caddy "respond @waf_bad_method 405"))
  (check-true (string-contains? caddy "respond @waf_probe_or_traversal 403"))
  (check-true (string-contains? caddy "respond @waf_disallowed_route 403"))
  (check-true (string-contains? caddy "/api/scene"))
  (check-true (string-contains? caddy "/bar/drinks"))

  (define cf (waf-policy->cf-ruleset-json pol))
  (check-equal? (hash-ref cf "phase") "http_request_firewall_custom")
  (define rules (hash-ref cf "rules"))
  (check-equal? (length rules) 4)
  (check-equal? (hash-ref (car rules) "action") "block")
  (check-true (string-contains? (hash-ref (list-ref rules 3) "expression") "/bar/drinks"))

  ;; Shadow mode exports CF action as "log"
  (define cf-shadow (waf-policy->cf-ruleset-json (waf-policy-with-mode pol "shadow")))
  (check-equal? (hash-ref (car (hash-ref cf-shadow "rules")) "action") "log"))

(test-case "Opt-in :param~ catalog slug routes allow real punctuation while keeping :param strict"
  (define base-pol (compile-waf-policy leftys-spec #:mode "enforce"))
  (define catalog-rule
    (waf-route-rule "/products/:cat~/:sub~/:slug~" '("GET" "HEAD") '("flash") '() 0))
  (define pol
    (struct-copy waf-policy base-pol
                 [routes (cons catalog-rule (waf-policy-routes base-pol))]))

  ;; Standard :slug route still rejects apostrophes and punctuation
  (check-false (waf-decision-allow?
                (waf-evaluate-request pol (make-waf-request #:method "GET"
                                                            #:raw-path "/p/caran-d'ache-pencils"))))
  (check-false (waf-decision-allow?
                (waf-evaluate-request pol (make-waf-request #:method "GET"
                                                            #:raw-path "/p/whirlpool-30\"-oven"))))

  ;; Opt-in :param~ route allows real catalog punctuation
  (for ([p (in-list '("/products/pastel-pencils/Radiant-Purple-Pastel-Pencils/caran-d'ache-luminance-colored-pencils"
                      "/products/sculptural-glass-art/shop-ovens/whirlpool-30\"-combination-microwave-wall-oven"
                      "/products/external-hard-drives/network-attached-storage-(nas)-drives/netgear-readynas-rn526x-v2"
                      "/products/found-objects/historical-photo-collections/the-industrial-revolution:-transforming-society"
                      "/products/ink-pads/pigment-ink-pad-sets/wow!-embossing-pigment-ink-set"
                      "/products/pastel-pencils/soft-pastel-pencil-sets/xerox-colotech+-matte-paper-1"
                      "/products/art/pens,inks/black&white-pen"))])
    (define d (waf-evaluate-request pol (make-waf-request #:method "GET" #:raw-path p)))
    (check-true (waf-decision-allow? d) (format "Expected allow for catalog slug ~a, got ~a" p (waf-decision-rule-id d))))

  ;; Opt-in :param~ still rejects traversal, probes, percent-encoding, backslashes, <, NUL, non-ASCII
  (for ([p (in-list '("/products/a/b/..secret"
                      "/products/a/b/.env"
                      "/products/a/b/foo%27bar"
                      "/products/a/b/<script>"
                      "/products/a/b/foo\\bar"
                      "/products/a/b/caf\u00e9"
                      "/products/a/b/bad\u0000slug"))])
    (define d (waf-evaluate-request pol (make-waf-request #:method "GET" #:raw-path p)))
    (check-false (waf-decision-allow? d) (format "Expected deny for unsafe catalog path ~a" p))))

(test-case "scripts/waf-profile.rkt compiles .lsl world and merges JSONL learned shapes"
  (define tmp-jsonl (make-temporary-file "lsl-waf-learned-~a.jsonl"))
  (dynamic-wind
    void
    (lambda ()
      (display-to-file
       (string-append
        "{\"shape\":{\"method\":\"GET\",\"routeTemplate\":\"/healthz\",\"queryKeys\":[\"check\"],\"formKeys\":[],\"bodyBytes\":0,\"observedScripts\":[\"Latin\"]}}\n"
        "{\"shape\":{\"method\":\"GET\",\"routeTemplate\":\"/.env\",\"queryKeys\":[],\"formKeys\":[],\"bodyBytes\":0,\"observedScripts\":[]}}\n")
       tmp-jsonl
       #:exists 'replace)
      (define pol (build-waf-policy-from-files (path->string leftys-lsl-path)
                                               #:mode "enforce"
                                               #:merge-learned (path->string tmp-jsonl)))
      (check-true (waf-decision-allow?
                   (waf-evaluate-request pol (make-waf-request #:method "GET" #:raw-path "/healthz?check=ok"))))
      (check-false (waf-decision-allow?
                    (waf-evaluate-request pol (make-waf-request #:method "GET" #:raw-path "/.env")))))
    (lambda ()
      (when (file-exists? tmp-jsonl)
        (delete-file tmp-jsonl)))))

(test-case "core/waf.rkt matches shared declarative WAF parity vectors (tests/fixtures/waf-parity-vectors.json)"
  (define vectors (call-with-input-file parity-vectors-path read-json))
  (for ([v (in-list (hash-ref vectors 'unicodeText))])
    (define id (hash-ref v 'id))
    (define txt (hash-ref v 'text))
    (define scripts (hash-ref v 'scripts))
    (define expected-allow? (hash-ref v 'allow))
    (define-values (ok? rule-id reason _obs) (waf-check-unicode-text txt scripts))
    (check-equal? ok? expected-allow?
                  (format "Unicode parity mismatch on ~a: ok=~s rule=~s reason=~s" id ok? rule-id reason)))

  (define pol (compile-waf-policy leftys-spec #:mode "enforce"))
  (for ([r (in-list (hash-ref vectors 'requests))])
    (define id (hash-ref r 'id))
    (define hdr-map (hash-ref r 'headers (hasheq)))
    (define hdrs
      (for/list ([(k val) (in-hash hdr-map)])
        (cons (symbol->string k) val)))
    (define req (make-waf-request #:method (hash-ref r 'method)
                                  #:raw-path (hash-ref r 'path)
                                  #:headers hdrs))
    (define dec (waf-evaluate-request pol req))
    (check-equal? (waf-decision-allow? dec) (hash-ref r 'allow)
                  (format "Request parity allow mismatch on ~a: ~s" id dec))
    (unless (hash-ref r 'allow)
      (check-equal? (waf-decision-status dec) (hash-ref r 'status)
                    (format "Request parity status mismatch on ~a: ~s" id dec)))))

(test-case "Edge /shop and /shop/* routes allow valid catalog slugs, queries, and forms while blocking probes, dotfiles, traversal, and bad keys"
  (define edge-pol (compile-waf-policy leftys-spec #:mode "enforce" #:include-edge-routes? #t))

  (define valid-shop-requests
    (list
     (make-waf-request #:method "GET" #:raw-path "/shop")
     (make-waf-request #:method "GET" #:raw-path "/shop/")
     (make-waf-request #:method "GET" #:raw-path "/shop?cat=drawing-accessories&sort=price-asc&page=2&q=pencil")
     (make-waf-request #:method "GET" #:raw-path "/shop/catalog?cat=art&sort=name&page=1")
     (make-waf-request #:method "GET" #:raw-path "/shop/products/drawing-accessories?sort=featured&page=1")
     (make-waf-request #:method "GET" #:raw-path "/shop/products/pastel-pencils/caran-d'ache-luminance-colored-pencils")
     (make-waf-request #:method "GET" #:raw-path "/shop/products/sculptural-glass-art/whirlpool-30\"-combination-microwave-wall-oven")
     (make-waf-request #:method "GET" #:raw-path "/shop/products/external-hard-drives/netgear-readynas-(nas)-drives")
     (make-waf-request #:method "GET" #:raw-path "/shop/products/art/wow!-pigment+ink,set:v1&v2")
     (make-waf-request #:method "GET" #:raw-path "/shop/search?q=pastel%20pencil&page=1&sort=name&cat=pastel-pencils")
     (make-waf-request #:method "GET" #:raw-path "/shop/order")
     (make-waf-request #:method "GET" #:raw-path "/shop/order-history")
     (make-waf-request #:method "GET" #:raw-path "/shop/wishlist")
     (make-waf-request #:method "GET" #:raw-path "/shop/account")
     (make-waf-request #:method "GET" #:raw-path "/shop/analytics")
     (make-waf-request #:method "GET" #:raw-path "/shop/architecture")
     (make-waf-request #:method "POST"
                       #:raw-path "/shop/cart/add/caran-d'ache-luminance-colored-pencils"
                       #:content-type "application/x-www-form-urlencoded"
                       #:body-text "returnTo=%2Fshop%2Forder&qty=2"
                       #:body-keys '("returnTo" "qty"))
     (make-waf-request #:method "POST"
                       #:raw-path "/shop/cart/update/house-item"
                       #:content-type "application/x-www-form-urlencoded"
                       #:body-text "returnto=%2Fshop%2Forder&qty=3&delta=1"
                       #:body-keys '("returnto" "qty" "delta"))
     (make-waf-request #:method "POST"
                       #:raw-path "/shop/cart/increase/house-item"
                       #:content-type "application/x-www-form-urlencoded"
                       #:body-text "returnTo=%2Fshop%2Forder"
                       #:body-keys '("returnTo"))
     (make-waf-request #:method "POST"
                       #:raw-path "/shop/cart/decrease/house-item"
                       #:content-type "application/x-www-form-urlencoded"
                       #:body-text "returnTo=%2Fshop%2Forder"
                       #:body-keys '("returnTo"))
     (make-waf-request #:method "POST"
                       #:raw-path "/shop/cart/remove/house-item"
                       #:content-type "application/x-www-form-urlencoded"
                       #:body-text "returnTo=%2Fshop%2Forder"
                       #:body-keys '("returnTo"))
     (make-waf-request #:method "POST"
                       #:raw-path "/shop/cart/clear"
                       #:content-type "application/x-www-form-urlencoded"
                       #:body-text "returnTo=%2Fshop%2Forder"
                       #:body-keys '("returnTo"))
     (make-waf-request #:method "POST"
                       #:raw-path "/shop/checkout"
                       #:content-type "application/x-www-form-urlencoded"
                       #:body-text "returnTo=%2Fshop%2Forder-history&costCenter=CC-42&customer=Ada&email=ada@example.org&address=1+Main+St&note=Urgent"
                       #:body-keys '("returnTo" "costCenter" "customer" "email" "address" "note"))
     (make-waf-request #:method "POST"
                       #:raw-path "/shop/theme"
                       #:content-type "application/x-www-form-urlencoded"
                       #:body-text "returnTo=%2Fshop&theme=contrast"
                       #:body-keys '("returnTo" "theme"))
     (make-waf-request #:method "POST"
                       #:raw-path "/shop/splash/dismiss"
                       #:content-type "application/x-www-form-urlencoded"
                       #:body-text "returnTo=%2Fshop&next=%2Fshop"
                       #:body-keys '("returnTo" "next"))
     (make-waf-request #:method "POST"
                       #:raw-path "/shop/splash/reset"
                       #:content-type "application/x-www-form-urlencoded"
                       #:body-text "returnTo=%2Fshop&next=%2Fshop"
                       #:body-keys '("returnTo" "next"))
     (make-waf-request #:method "POST"
                       #:raw-path "/shop/wishlist/toggle"
                       #:content-type "application/x-www-form-urlencoded"
                       #:body-text "returnTo=%2Fshop%2Fwishlist&slug=house-item"
                       #:body-keys '("returnTo" "slug"))
     (make-waf-request #:method "POST"
                       #:raw-path "/shop/wishlist/toggle/house-item"
                       #:content-type "application/x-www-form-urlencoded"
                       #:body-text "returnTo=%2Fshop%2Fwishlist&slug=house-item"
                       #:body-keys '("returnTo" "slug"))
     (make-waf-request #:method "POST"
                       #:raw-path "/shop/account/signout"
                       #:content-type "application/x-www-form-urlencoded"
                       #:body-text "returnTo=%2Fshop%2Faccount"
                       #:body-keys '("returnTo"))
     (make-waf-request #:method "POST"
                       #:raw-path "/shop/account/update"
                       #:content-type "application/x-www-form-urlencoded"
                       #:body-text "returnTo=%2Fshop%2Faccount&costCenter=CC-99&displayName=Ada"
                       #:body-keys '("returnTo" "costCenter" "displayName"))))

  (for ([req (in-list valid-shop-requests)])
    (define dec (waf-evaluate-request edge-pol req))
    (check-true (waf-decision-allow? dec)
                (format "Expected allow for ~a ~a, got ~a: ~a"
                        (waf-request-method req)
                        (waf-request-raw-path req)
                        (waf-decision-rule-id dec)
                        (waf-decision-reason dec))))

  (define blocked-shop-requests
    (list
     (list "shop-probe-env"
           (make-waf-request #:method "GET" #:raw-path "/.env")
           403 "waf-probe-path")
     (list "shop-traversal-dotdot"
           (make-waf-request #:method "GET" #:raw-path "/shop/products/..secret/item")
           403 "waf-path-traversal")
     (list "shop-traversal-slug"
           (make-waf-request #:method "GET" #:raw-path "/shop/products/drawing-accessories/..secret")
           403 "waf-path-traversal")
     (list "shop-leading-dot-cat"
           (make-waf-request #:method "GET" #:raw-path "/shop/products/.hidden/item")
           403 "waf-route-disallowed")
     (list "shop-leading-dot-slug"
           (make-waf-request #:method "GET" #:raw-path "/shop/products/drawing-accessories/.professional-makeup-artist-case")
           403 "waf-route-disallowed")
     (list "shop-percent-in-slug"
           (make-waf-request #:method "GET" #:raw-path "/shop/products/drawing-accessories/foo%27bar")
           403 "waf-route-disallowed")
     (list "shop-bad-query-key"
           (make-waf-request #:method "GET" #:raw-path "/shop?evil=1")
           400 "waf-query-key-disallowed")
     (list "shop-bad-form-key"
           (make-waf-request #:method "POST"
                             #:raw-path "/shop/checkout"
                             #:content-type "application/x-www-form-urlencoded"
                             #:body-text "customer=Ada&isAdmin=1"
                             #:body-keys '("customer" "isAdmin"))
           400 "waf-form-key-disallowed")
     (list "shop-cart-add-body-too-large"
           (make-waf-request #:method "POST"
                             #:raw-path "/shop/cart/add/house-item"
                             #:content-type "application/x-www-form-urlencoded"
                             #:body-bytes 5000
                             #:body-text "qty=1"
                             #:body-keys '("qty"))
           413 "waf-body-too-large")
     (list "shop-checkout-body-too-large"
           (make-waf-request #:method "POST"
                             #:raw-path "/shop/checkout"
                             #:content-type "application/x-www-form-urlencoded"
                             #:body-bytes 20000
                             #:body-text "customer=Ada"
                             #:body-keys '("customer"))
           413 "waf-body-too-large")
     (list "shop-method-not-allowed-on-route"
           (make-waf-request #:method "DELETE" #:raw-path "/shop/order")
           405 "waf-route-method")
     (list "shop-signout-bad-form-key"
           (make-waf-request #:method "POST"
                             #:raw-path "/shop/account/signout"
                             #:content-type "application/x-www-form-urlencoded"
                             #:body-text "returnTo=%2Fshop&evil=1"
                             #:body-keys '("returnTo" "evil"))
           400 "waf-form-key-disallowed")
     (list "shop-wishlist-toggle-bad-form-key"
           (make-waf-request #:method "POST"
                             #:raw-path "/shop/wishlist/toggle"
                             #:content-type "application/x-www-form-urlencoded"
                             #:body-text "slug=house-item&evil=1"
                             #:body-keys '("slug" "evil"))
           400 "waf-form-key-disallowed")))

  (for ([tc (in-list blocked-shop-requests)])
    (define label (car tc))
    (define req (cadr tc))
    (define exp-status (caddr tc))
    (define exp-rule (cadddr tc))
    (define dec (waf-evaluate-request edge-pol req))
    (check-false (waf-decision-allow? dec) (format "~a must be blocked" label))
    (check-equal? (waf-decision-status dec) exp-status (format "~a status mismatch" label))
    (check-equal? (waf-decision-rule-id dec) exp-rule (format "~a rule mismatch" label))))
