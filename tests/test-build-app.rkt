#lang racket/base

(require db
         json
         rackunit
         net/url
         racket/file
         racket/path
         racket/port
         racket/promise
         racket/runtime-path
         racket/string
         racket/system
         setup/dirs
         web-server/http
         "../adapters/server/db.rkt"
         "../adapters/server/http.rkt"
         (prefix-in nsfw: "../examples/nsfw-catalog.lsl"))

(define-runtime-path tests-dir ".")
(define repo-root (simplify-path (build-path tests-dir "..")))
(define build-app-rkt (build-path repo-root "scripts" "build-app.rkt"))

(define (find-racket-exe)
  (define exec-p (find-system-path 'exec-file))
  (cond
    [(and (absolute-path? exec-p)
          (file-exists? exec-p)
          (string-contains? (string-downcase (path->string (file-name-from-path exec-p))) "racket"))
     exec-p]
    [(find-console-bin-dir)
     => (lambda (d)
          (define candidate (build-path d "racket"))
          (if (file-exists? candidate)
              candidate
              (or (find-executable-path "racket")
                  (error 'test-build-app "Could not locate racket executable"))))]
    [else
     (or (find-executable-path "racket")
         (error 'test-build-app "Could not locate racket executable"))]))

(define racket-exe (find-racket-exe))

(define (run-build-app . args)
  (define out-str (open-output-string))
  (define err-str (open-output-string))
  (define code
    (parameterize ([current-directory repo-root]
                   [current-output-port out-str]
                   [current-error-port err-str])
      (apply system*/exit-code racket-exe build-app-rkt args)))
  (values code (get-output-string out-str) (get-output-string err-str)))

(define (walk-rel-files root)
  (for/list ([p (in-directory root)]
             #:when (file-exists? p))
    (path->string (find-relative-path root p))))

(define (with-temp-dir proc)
  (define td (make-temporary-directory "lsl-build-app-test-~a"))
  (dynamic-wind
    void
    (lambda () (proc td))
    (lambda ()
      (with-handlers ([exn:fail:filesystem? void])
        (delete-directory/files td)))))

(test-case "build-app validates flags, missing files, and invalid LSL non-zero"
  (with-temp-dir
    (lambda (td)
      (define-values (rc-bad-target _out1 err1)
        (run-build-app "--world" "examples/client-homepage.lsl"
                       "--target" "desktop"
                       "--out" (path->string (build-path td "bad-target"))))
      (check-true (not (= rc-bad-target 0)))
      (check-regexp-match #rx"Invalid --target" err1)

      (define-values (rc-missing _out2 err2)
        (run-build-app "--world" "examples/nonexistent-world.lsl"
                       "--target" "web"
                       "--out" (path->string (build-path td "missing-world"))))
      (check-true (not (= rc-missing 0)))
      (check-regexp-match #rx"(?i:not found)" err2)

      (define bad-lsl (build-path td "broken.lsl"))
      (call-with-output-file bad-lsl
        (lambda (out) (display "#lang lsl\nCompletely invalid syntax line\n" out))
        #:exists 'truncate/replace)
      (define-values (rc-compile _out3 err3)
        (run-build-app "--world" (path->string bad-lsl)
                       "--target" "web"
                       "--out" (path->string (build-path td "bad-compile"))))
      (check-true (not (= rc-compile 0)))
      (check-true (> (string-length (string-trim err3)) 0)))))

(test-case "build-app --target web emits 0-JS static pages and --interactive adds pub-search.js"
  (with-temp-dir
    (lambda (td)
      (define out-web (build-path td "client-web"))
      (define-values (rc-web _out err-web)
        (run-build-app "--world" "examples/client-homepage.lsl"
                       "--target" "web"
                       "--base-url" "https://northwind.example"
                       "--out" (path->string out-web)))
      (check-equal? rc-web 0 err-web)

      (define rels (walk-rel-files out-web))
      (check-not-false (member "index.html" rels))
      (check-not-false (member "p/home.html" rels))
      (check-not-false (member "p/website-design.html" rels))
      (check-not-false (member "sitemap.xml" rels))
      (check-not-false (member "feed.xml" rels))
      (check-not-false (member "robots.txt" rels))
      (check-not-false (member "assets/favicon.svg" rels))
      (check-false (ormap (lambda (r) (or (string-suffix? r ".js") (string-suffix? r ".mjs"))) rels))

      (for ([r (in-list rels)]
            #:when (string-suffix? r ".html"))
        (define html (file->string (build-path out-web r)))
        (check-false (regexp-match? #rx"(?i:<script\\b)" html))
        (check-false (regexp-match? #rx"mode-adventure-btn|mode-wizard-btn|world-select|adventure-view|wizard-view|quick-worlds-bar" html))
        (check-false (regexp-match? #rx"<details[^>]*class=\"footer-audio-disclosure\"|id=\"pub-(?:read|stop|describe)-btn\"|id=\"pub-search-input\"" html)))

      (define out-int (build-path td "client-web-int"))
      (define-values (rc-int _out2 err-int)
        (run-build-app "--world" "examples/client-homepage.lsl"
                       "--target" "web"
                       "--interactive"
                       "--out" (path->string out-int)))
      (check-equal? rc-int 0 err-int)
      (check-true (file-exists? (build-path out-int "pub-search.js")))
      (define int-index (file->string (build-path out-int "index.html")))
      (check-regexp-match #rx"<script src=\"\\./pub-search\\.js\" defer></script>" int-index))))

(test-case "build-app --target game emits scoped Oregon Trail bundle and --no-tts omits assets/tts/"
  (with-temp-dir
    (lambda (td)
      (define out-game (build-path td "oregon-game"))
      (define-values (rc-game _out err-game)
        (run-build-app "--world" "examples/oregon-trail.lsl"
                       "--target" "game"
                       "--out" (path->string out-game)))
      (check-equal? rc-game 0 err-game)

      (check-true (file-exists? (build-path out-game "js-entry.js")))
      (check-true (file-exists? (build-path out-game "assets" "music" "mach2-midnight.mod")))
      (check-false (file-exists? (build-path out-game "assets" "music" "concorde-first-class.mod")))
      (check-false (file-exists? (build-path out-game "assets" "music" "pina-colada-cove.mod")))
      (check-true (file-exists? (build-path out-game "assets" "tts" "weights" "v3.pdn")))

      (for ([omitted (in-list '("modes/wizard.js"
                                "modes/lsl-editor.js"
                                "auth/publish.js"
                                "static-bundle.js"
                                "admin-observability.js"
                                "vote-board.js"
                                "chat-companion.js"
                                "ai-intent.js"
                                "ai-worker.js"
                                "computer-ui.js"))])
        (check-false (file-exists? (build-path out-game omitted))))

      (define game-html (file->string (build-path out-game "index.html")))
      (check-regexp-match #rx"data-surface=\"game\"" game-html)
      (check-false (regexp-match? #rx"id=\"browse-view\"|id=\"wizard-view\"|class=\"mode-switcher\"|id=\"world-select\"|id=\"quick-worlds-bar\"|id=\"stage-open-browse-btn\"|id=\"open-computer-btn\"|id=\"open-companion-btn\"" game-html))
      (define cfg-m (regexp-match #rx"<script type=\"application/json\" id=\"lsl-standalone-config\">([^<]+)</script>" game-html))
      (check-not-false cfg-m)
      (define cfg (string->jsexpr (cadr cfg-m)))
      (check-equal? (hash-ref cfg 'surface) "game")
      (check-equal? (hash-ref cfg 'worldId) "oregon-trail")
      (check-equal? (hash-ref cfg 'ttsEnabled) #t)

      (define out-no-tts (build-path td "oregon-game-no-tts"))
      (define-values (rc-no-tts _out2 err-no-tts)
        (run-build-app "--world" "examples/oregon-trail.lsl"
                       "--target" "game"
                       "--no-tts"
                       "--out" (path->string out-no-tts)))
      (check-equal? rc-no-tts 0 err-no-tts)
      (check-false (directory-exists? (build-path out-no-tts "assets" "tts")))
      (define no-tts-html (file->string (build-path out-no-tts "index.html")))
      (define no-tts-m (regexp-match #rx"<script type=\"application/json\" id=\"lsl-standalone-config\">([^<]+)</script>" no-tts-html))
      (check-not-false no-tts-m)
      (define no-tts-cfg (string->jsexpr (cadr no-tts-m)))
      (check-equal? (hash-ref no-tts-cfg 'ttsEnabled) #f))))

(test-case "build-app --world examples/nsfw-catalog.lsl --target web emits zero-JS canonical shop pages and leftys-crud-bar stays builtin"
  (define abs-re #px"(?:src|href|action|poster)\\s*=\\s*[\"']/(?!/)[^\"']*[\"']")
  (with-temp-dir
    (lambda (td)
      (define out-shop (build-path td "nsfw-web"))
      (define-values (rc-shop _out1 err-shop)
        (run-build-app "--world" "examples/nsfw-catalog.lsl"
                       "--target" "web"
                       "--base-url" "https://shop.example"
                       "--out" (path->string out-shop)))
      (check-equal? rc-shop 0 err-shop)

      (define rels (walk-rel-files out-shop))
      (for ([req-file (in-list '("index.html"
                                 "order.html"
                                 "order-history.html"
                                 "wishlist.html"
                                 "account.html"
                                 "analytics.html"
                                 "architecture.html"
                                 "sitemap.xml"
                                 "feed.xml"
                                 "robots.txt"
                                 "assets/nsfw/catalog-pack.json"
                                 "products/drawing-accessories.html"
                                 "products/drawing-accessories/canvas-zipper-tool-bag.html"
                                 "products/camera-bags/professional-makeup-artist-case.html"))])
        (check-not-false (member req-file rels)
                         (format "Missing expected shop static file: ~a" req-file)))

      (define webp-files
        (filter (lambda (r) (and (string-prefix? r "assets/nsfw/img/")
                                 (string-suffix? r ".webp")))
                rels))
      (check-true (> (length webp-files) 100) "Expected copied assets/nsfw/img/*.webp files")
      (check-false (ormap (lambda (r) (or (string-suffix? r ".js") (string-suffix? r ".mjs"))) rels))

      (define shop-index (file->string (build-path out-shop "index.html")))
      (check-true (string-contains? shop-index "class=\"wfw-shell\""))
      (check-true (string-contains? shop-index "class=\"wfw-panel wfw-splash\""))
      (check-true (string-contains? shop-index "<svg class=\"wfw-brand-mark\""))
      (check-true (string-contains? shop-index "data-faster-go"))
      (check-true (string-contains? shop-index "href=\"./order.html\""))
      (check-true (string-contains? shop-index "src=\"./assets/nsfw/img/"))

      (define cat-html (file->string (build-path out-shop "products" "drawing-accessories.html")))
      (check-true (string-contains? cat-html "href=\"../index.html\""))
      (check-true (string-contains? cat-html "href=\"./drawing-accessories/canvas-zipper-tool-bag.html\""))

      (define prod-html
        (file->string (build-path out-shop "products" "drawing-accessories" "canvas-zipper-tool-bag.html")))
      (check-true (string-contains? prod-html "Canvas Zipper Tool Bag"))
      (check-true (string-contains? prod-html "href=\"../../index.html\""))
      (check-true (string-contains? prod-html "src=\"../../assets/nsfw/img/"))

      (for ([r (in-list rels)]
            #:when (string-suffix? r ".html"))
        (define html (file->string (build-path out-shop r)))
        (check-false (regexp-match? #rx"(?i:<script\\b)" html)
                     (format "~a must contain zero <script> tags" r))
        (check-false (regexp-match? abs-re html)
                     (format "~a must contain zero root-absolute URLs: ~a" r (regexp-match abs-re html))))

      ;; Non-shop world (leftys-crud-bar.lsl) continues using builtin-tal-templates
      (define out-bar (build-path td "bar-web"))
      (define-values (rc-bar _out2 err-bar)
        (run-build-app "--world" "examples/leftys-crud-bar.lsl"
                       "--target" "web"
                       "--out" (path->string out-bar)))
      (check-equal? rc-bar 0 err-bar)
      (define bar-rels (walk-rel-files out-bar))
      (check-not-false (member "index.html" bar-rels))
      (check-false (member "order-history.html" bar-rels))
      (define bar-index (file->string (build-path out-bar "index.html")))
      (check-false (string-contains? bar-index "class=\"wfw-shell\""))
      (check-false (regexp-match? #rx"(?i:<script\\b)" bar-index)))))

(test-case "native HTTP handler serves zero-JS /shop and /shop/* SSR with cookie cart/splash/theme"
  (define (mk-req method path-str [body #f] [headers '()])
    (define bbytes (and body (if (bytes? body) body (string->bytes/utf-8 body))))
    (define hdrs
      (if bbytes
          (cons (make-header #"Content-Type" #"application/x-www-form-urlencoded") headers)
          headers))
    (make-request (string->bytes/utf-8 method)
                  (string->url path-str)
                  hdrs
                  (delay '())
                  bbytes
                  "127.0.0.1"
                  8080
                  "127.0.0.1"))
  (define (resp-text r)
    (define out (open-output-bytes))
    ((response-output r) out)
    (bytes->string/utf-8 (get-output-bytes out)))
  (define (resp-headers-named r key-lower)
    (for/list ([h (in-list (response-headers r))]
               #:when (string=? (string-downcase (bytes->string/utf-8 (header-field h))) key-lower))
      (bytes->string/utf-8 (header-value h))))
  (define (extract-cookie-pair set-cookie-str)
    (car (string-split set-cookie-str ";")))

  (define conn (open-world-db ":memory:" nsfw:world-spec))
  (dynamic-wind
    void
    (lambda ()
      (define handler (make-lsl-handler nsfw:world-spec conn))

      ;; GET /shop -> 200 zero-JS HTML with splash
      (define r-home (handler (mk-req "GET" "/shop")))
      (check-equal? (response-code r-home) 200)
      (define csp (car (resp-headers-named r-home "content-security-policy")))
      (check-true (string-contains? csp "script-src 'none'"))
      (define home-html (resp-text r-home))
      (check-false (regexp-match? #rx"(?i:<script\\b)" home-html))
      (check-true (string-contains? home-html "class=\"wfw-panel wfw-splash\""))
      (check-true (string-contains? home-html "Canvas Zipper Tool Bag"))

      ;; POST /shop/splash/dismiss -> 303 + cookie hides splash
      (define r-dismiss (handler (mk-req "POST" "/shop/splash/dismiss" "returnTo=/shop")))
      (check-equal? (response-code r-dismiss) 303)
      (define splash-cookie (extract-cookie-pair (car (resp-headers-named r-dismiss "set-cookie"))))
      (define r-home-2
        (handler (mk-req "GET" "/shop" #f (list (make-header #"Cookie" (string->bytes/utf-8 splash-cookie))))))
      (check-false (string-contains? (resp-text r-home-2) "class=\"wfw-panel wfw-splash\""))

      ;; GET /shop/products/:category/:slug & /shop/analytics -> 200 zero-JS
      (define r-prod (handler (mk-req "GET" "/shop/products/drawing-accessories/canvas-zipper-tool-bag")))
      (check-equal? (response-code r-prod) 200)
      (check-true (string-contains? (resp-text r-prod) "SKU: canvas-zipper-tool-bag"))
      (define r-analytics (handler (mk-req "GET" "/shop/analytics")))
      (check-equal? (response-code r-analytics) 200)
      (check-true (string-contains? (resp-text r-analytics) "NSFW-LSL"))

      ;; POST /shop/cart/add -> GET /shop/order -> POST /shop/checkout -> GET /shop/order-history
      (define r-add (handler (mk-req "POST" "/shop/cart/add/canvas-zipper-tool-bag" "qty=2&returnTo=/shop/order")))
      (check-equal? (response-code r-add) 303)
      (define cart-cookie (extract-cookie-pair (car (resp-headers-named r-add "set-cookie"))))
      (define r-order
        (handler (mk-req "GET" "/shop/order" #f (list (make-header #"Cookie" (string->bytes/utf-8 cart-cookie))))))
      (check-equal? (response-code r-order) 200)
      (check-true (string-contains? (resp-text r-order) "$29.98"))

      (define r-checkout
        (handler (mk-req "POST"
                         "/shop/checkout"
                         "costCenter=ENG-99"
                         (list (make-header #"Cookie" (string->bytes/utf-8 cart-cookie))))))
      (check-equal? (response-code r-checkout) 303)
      (define post-cookies
        (string-join (map extract-cookie-pair (resp-headers-named r-checkout "set-cookie")) "; "))
      (define r-hist
        (handler (mk-req "GET" "/shop/order-history" #f (list (make-header #"Cookie" (string->bytes/utf-8 post-cookies))))))
      (check-equal? (response-code r-hist) 200)
      (define hist-html (resp-text r-hist))
      (check-true (string-contains? hist-html "ENG-99"))
      (check-true (string-contains? hist-html "$29.98"))

      ;; POST /shop/account/update -> Sign Out form renders /shop/account/signout -> POST /shop/account/signout clears user
      (define r-acct-upd
        (handler (mk-req "POST" "/shop/account/update" "displayName=Ada&costCenter=ENG-42&returnTo=/shop/account")))
      (check-equal? (response-code r-acct-upd) 303)
      (define acct-cookie (extract-cookie-pair (car (resp-headers-named r-acct-upd "set-cookie"))))
      (define r-acct-1
        (handler (mk-req "GET" "/shop/account" #f (list (make-header #"Cookie" (string->bytes/utf-8 acct-cookie))))))
      (check-equal? (response-code r-acct-1) 200)
      (define acct-html-1 (resp-text r-acct-1))
      (check-true (string-contains? acct-html-1 "Signed in as workgroup operator Ada."))
      (check-true (string-contains? acct-html-1 "action=\"/shop/account/signout\""))

      (define r-signout
        (handler (mk-req "POST"
                         "/shop/account/signout"
                         "returnTo=/shop/account"
                         (list (make-header #"Cookie" (string->bytes/utf-8 acct-cookie))))))
      (check-equal? (response-code r-signout) 303)
      (define cleared-acct-hdr (car (resp-headers-named r-signout "set-cookie")))
      (check-true (string-contains? cleared-acct-hdr "Max-Age=0"))
      (define r-acct-2 (handler (mk-req "GET" "/shop/account")))
      (check-equal? (response-code r-acct-2) 200)
      (check-false (string-contains? (resp-text r-acct-2) "Signed in as workgroup operator"))

      ;; WAF still blocks /.env with 403
      (define r-env (handler (mk-req "GET" "/.env")))
      (check-equal? (response-code r-env) 403))
    (lambda ()
      (disconnect conn))))

(test-case "build-app --target web honors declarative Template pack is and Templates live in"
  (with-temp-dir
    (lambda (td)
      (define app-dir (build-path td "custom-app"))
      (define tpl-dir (build-path app-dir "templates"))
      (make-directory* tpl-dir)
      (call-with-output-file (build-path tpl-dir "custom-landing.html")
        (lambda (out)
          (display "<!doctype html><html><head><title tal:content=\"site/title\">T</title></head><body><main data-custom-tpl=\"yes\"><h1 tal:content=\"site/title\">Title</h1></main></body></html>\n"
                   out))
        #:exists 'truncate/replace)
      (define world-lsl (build-path app-dir "site.lsl"))
      (call-with-output-file world-lsl
        (lambda (out)
          (display
           (string-append
            "#lang lsl\n"
            "Title is \"Custom Pack World\".\n"
            "Deploy as web only.\n"
            "Templates live in \"./templates\".\n"
            "Template is \"custom-landing.html\".\n"
            "Include \"corporate-site\".\n"
            "Overview is a Page in Home with title \"Overview\" and slug \"overview\" and body \"Hello\" and published true.\n")
           out))
        #:exists 'truncate/replace)
      (define out-custom (build-path td "out-custom"))
      (define-values (rc _out err)
        (run-build-app "--world" (path->string world-lsl)
                       "--target" "web"
                       "--out" (path->string out-custom)))
      (check-equal? rc 0 err)
      (define idx-html (file->string (build-path out-custom "index.html")))
      (check-true (string-contains? idx-html "data-custom-tpl=\"yes\""))
      (check-true (string-contains? idx-html "Custom Pack World"))
      (check-false (regexp-match? #rx"(?i:<script\\b)" idx-html)))))
