#lang racket/base

(require json
         racket/cmdline
         racket/file
         racket/format
         racket/list
         racket/path
         racket/runtime-path
         racket/set
         racket/string
         racket/system
         setup/dirs
         "../core/format.rkt"
         "../core/lsl-compiler.rkt"
         "../core/shop-render.rkt"
         "../core/tal-builtins.rkt"
         "../core/tal-context.rkt"
         "../core/tal-html-parse.rkt"
         "../core/tal-metal.rkt"
         "../core/tracker.rkt"
         "../core/world.rkt")

;; Standalone #lang lsl production app builder:
;;   --target web   Static HTML + CSS (0 B client JS by default; --interactive adds pub-search.js)
;;   --target game  Single-world RacketScript ES6 bundle + scoped assets + data-surface="game"

(define-runtime-path script-dir ".")

(define REQUIRED-EXPORTS
  '("listWorlds"
    "initWorld"
    "tokenizeLsl"
    "formatLsl"
    "compileLsl"
    "initCustomWorld"
    "getScene"
    "getVocabulary"
    "getSitemap"
    "searchWorld"
    "isThingReadable"
    "runCommand"
    "runAction"
    "teleportArrive"
    "getBlueprint"
    "listSoundtracks"
    "getSoundtrack"
    "soundtrackForRoom"
    "exportState"
    "importState"
    "reconcileStateFixtures"
    "setSessionContext"
    "markdownExcerpt"
    "markdownToc"
    "evaluateTales"
    "renderTalMetalTemplate"
    "renderSiteWithTalMetal"
    "buildTalMetalContext"
    "renderShopTalPage"
    "markdownToHtml"))

(define OMITTED-GAME-JS-FILES
  '("modes/wizard.js"
    "modes/lsl-editor.js"
    "modes/shop-cart.js"
    "modes/shop-view.js"
    "tutorial-runner.js"
    "styles/shop.css"
    "styles/tutorial.css"
    "auth/publish.js"
    "static-bundle.js"
    "admin-observability.js"
    "vote-board.js"
    "chat-companion.js"
    "ai-intent.js"
    "ai-worker.js"
    "computer-ui.js"))

(define HTML-ABS-RE
  #px"(?:src|href|action|poster)\\s*=\\s*[\"']/(?!/)[^\"']*[\"']")

(define CSS-ABS-RE
  #px"url\\(\\s*[\"']?/(?!/)[^)\"']*[\"']?\\)|@import\\s+[\"']/(?!/)[^\"']*[\"']")

(define JS-ABS-RE
  #px"(?:from\\s+|import\\s*\\(\\s*|(?:src|href)\\s*=\\s*)[\"']/(?!/)[^\"']*[\"']|url\\(\\s*[\"']?/(?!/)[^)\"']*[\"']?\\)|[\"']/(?:assets|js|css|style\\.css|app\\.js|stage\\.js|modes\\.js|map\\.js|auth\\.js|js-entry\\.js|transport\\.js|storage\\.js|speech\\.js|manifest\\.json|index\\.html)[^\"']*[\"']")

(define (fail-cli msg)
  (fprintf (current-error-port) "build-app error: ~a\n" msg)
  (exit 1))

(define (find-racket-exe)
  (define exec-p (find-system-path 'exec-file))
  (cond
    [(and (absolute-path? exec-p) (file-exists? exec-p)) exec-p]
    [(find-console-bin-dir)
     => (lambda (d)
          (define candidate (build-path d "racket"))
          (if (file-exists? candidate)
              candidate
              (or (find-executable-path "racket")
                  (error 'build-app "Could not locate racket executable"))))]
    [else
     (or (find-executable-path "racket")
         (error 'build-app "Could not locate racket executable"))]))

(define (path->posix-relative base target)
  (define rel (find-relative-path base target))
  (string-join (map path->string (explode-path rel)) "/"))

(define (path-has-component? p target-name)
  (for/or ([part (in-list (explode-path p))])
    (equal? (path->string part) target-name)))

(define (walk-files root)
  (if (not (directory-exists? root))
      '()
      (for/fold ([acc '()])
                ([p (in-directory root)])
        (if (file-exists? p)
            (cons p acc)
            acc))))

(define (stage-ignore-name? name)
  (or (equal? name "compiled")
      (equal? name ".DS_Store")
      (string-suffix? name ".zo")
      (string-suffix? name ".dep")
      (string-suffix? name ".js")))

(define (copy-tree! src dst #:ignore? [ignore? (lambda (_name) #f)])
  (when (directory-exists? src)
    (make-directory* dst)
    (for ([entry (in-list (directory-list src #:build? #f))])
      (define name (path->string entry))
      (unless (ignore? name)
        (define src-p (build-path src entry))
        (define dst-p (build-path dst entry))
        (cond
          [(directory-exists? src-p)
           (copy-tree! src-p dst-p #:ignore? ignore?)]
          [(file-exists? src-p)
           (copy-file src-p dst-p #t)])))))

(define (link-or-copy! src dst)
  (with-handlers ([exn:fail:filesystem?
                   (lambda (_e)
                     (cond
                       [(and (eq? (system-type 'os) 'windows) (directory-exists? src))
                        (define cmd-exe (or (find-executable-path "cmd.exe") "cmd.exe"))
                        (define ok? (system* cmd-exe "/c" "mklink" "/J" (path->string dst) (path->string src)))
                        (unless ok?
                          (copy-tree! src dst))]
                       [(directory-exists? src) (copy-tree! src dst)]
                       [(file-exists? src) (copy-file src dst #t)]))])
    (make-file-or-directory-link src dst)))

(define (build-staged-env stage-root addon-tmp)
  (define real-addon (find-system-path 'addon-dir))
  (define real-links (find-user-links-file))
  (define racket-ver (version))
  (define real-ver-dir (build-path real-addon racket-ver))
  (define temp-ver-dir (build-path addon-tmp racket-ver))
  (make-directory* temp-ver-dir)
  (when (directory-exists? real-ver-dir)
    (for ([item (in-list (directory-list real-ver-dir #:build? #f))])
      (define name (path->string item))
      (unless (equal? name "links.rktd")
        (link-or-copy! (build-path real-ver-dir item)
                       (build-path temp-ver-dir item)))))
  (define staged-links (build-path temp-ver-dir "links.rktd"))
  (define stage-path-str (path->string (simple-form-path stage-root)))
  (define entries
    (if (file-exists? real-links)
        (let ([v (call-with-input-file real-links read)])
          (if (list? v) v '()))
        '()))
  (define kept
    (filter (lambda (e) (not (and (pair? e) (equal? (car e) "lsl")))) entries))
  (define updated
    (append kept (list (list "lsl" (string->bytes/utf-8 stage-path-str)))))
  (call-with-output-file staged-links
    (lambda (p)
      (write updated p)
      (newline p))
    #:exists 'truncate/replace)
  (define env (environment-variables-copy (current-environment-variables)))
  (environment-variables-set! env #"PLTADDONDIR"
                              (string->bytes/utf-8 (path->string addon-tmp)))
  env)

(define (check-no-root-absolute-assets! out-dir)
  (define files
    (sort (walk-files out-dir)
          string<?
          #:key (lambda (p) (path->posix-relative out-dir p))))
  (for ([p (in-list files)])
    (define rel (path->posix-relative out-dir p))
    (define ext (path-get-extension p))
    (cond
      [(equal? ext #".html")
       (define matches (regexp-match* HTML-ABS-RE (file->string p)))
       (when (pair? matches)
         (error 'build-app "Root-absolute asset path(s) found in ~a: ~a" rel matches))]
      [(equal? ext #".css")
       (define matches (regexp-match* CSS-ABS-RE (file->string p)))
       (when (pair? matches)
         (error 'build-app "Root-absolute asset path(s) found in ~a: ~a" rel matches))]
      [(or (equal? ext #".js") (equal? ext #".mjs"))
       (define matches (regexp-match* JS-ABS-RE (file->string p)))
       (when (pair? matches)
         (error 'build-app "Root-absolute asset path(s) found in ~a: ~a" rel matches))])))

(define (world-slug-from-path world-path)
  (define base (path->string (file-name-from-path world-path)))
  (define stem (regexp-replace #rx"\\.lsl$" base ""))
  (define clean (regexp-replace* #rx"[^a-z0-9-]+" (string-downcase stem) "-"))
  (define trimmed (regexp-replace #rx"^-+|-+$" clean ""))
  (if (string=? trimmed "") "world" trimmed))

(define (thing-published? t)
  (define props (thing-inst-properties t))
  (not (eq? (hash-ref props 'published (hash-ref props "published" #t)) #f)))

(define (thing-slug t)
  (define props (thing-inst-properties t))
  (define raw
    (or (hash-ref props 'slug #f)
        (hash-ref props "slug" #f)
        (symbol->string (thing-inst-id t))))
  (safe-record-path-segment (~a raw) (symbol->string (thing-inst-id t))))

(define (thing-title t)
  (define props (thing-inst-properties t))
  (or (let ([v (or (hash-ref props 'title #f) (hash-ref props "title" #f))])
        (and (string? v) (not (string=? (string-trim v) "")) v))
      (thing-inst-name t)))

(define (thing-summary t)
  (define props (thing-inst-properties t))
  (or (let ([v (or (hash-ref props 'summary #f)
                   (hash-ref props "summary" #f)
                   (hash-ref props 'body #f)
                   (hash-ref props "body" #f))])
        (and (string? v) (markdown->excerpt v 220)))
      (thing-inst-description t)
      ""))

(define (inject-head-and-scripts html head-extra body-extra)
  (define with-head
    (if (string=? head-extra "")
        html
        (regexp-replace #rx"</head>" html (string-append "  " head-extra "\n</head>"))))
  (if (string=? body-extra "")
      with-head
      (regexp-replace #rx"</body>" with-head (string-append "  " body-extra "\n</body>"))))

(define (strip-empty-studio-scripts html interactive?)
  ;; Ensure zero script tags are left when non-interactive.
  (if interactive?
      html
      (regexp-replace* #px"<script\\b[^>]*>[\\s\\S]*?</script>" html "")))

(define (escape-xml-text s)
  (escape-html-text (~a (or s ""))))

(define (join-base-url base-url rel-path)
  (define clean-base (string-trim (regexp-replace #rx"/+$" (or base-url "") "")))
  (define clean-rel (regexp-replace #rx"^\\./+" rel-path ""))
  (if (string=? clean-base "")
      (string-append "./" clean-rel)
      (string-append clean-base "/" clean-rel)))

(define (build-pub-search-js)
  (string-append
   "// Lightweight static web search and filter helper (built by scripts/build-app.rkt --interactive)\n"
   "(function () {\n"
   "  const input = document.getElementById('pub-search-input');\n"
   "  const cards = Array.from(document.querySelectorAll('.card, .card-grid > article'));\n"
   "  const tabs = Array.from(document.querySelectorAll('.pub-tab[data-filter]'));\n"
   "  let activeFilter = 'all';\n"
   "  function applyFilter() {\n"
   "    const q = (input && input.value ? input.value : '').trim().toLowerCase();\n"
   "    for (const card of cards) {\n"
   "      const txt = (card.textContent || '').toLowerCase();\n"
   "      const room = (card.getAttribute('data-room') || '').toLowerCase();\n"
   "      const matchRoom = activeFilter === 'all' || !room || room === activeFilter;\n"
   "      const matchQuery = !q || txt.includes(q);\n"
   "      card.hidden = !(matchRoom && matchQuery);\n"
   "    }\n"
   "  }\n"
   "  if (input) input.addEventListener('input', applyFilter);\n"
   "  for (const tab of tabs) {\n"
   "    tab.addEventListener('click', function () {\n"
   "      activeFilter = (tab.getAttribute('data-filter') || 'all').toLowerCase();\n"
   "      for (const t of tabs) t.setAttribute('aria-pressed', String(t === tab));\n"
   "      applyFilter();\n"
   "    });\n"
   "  }\n"
   "})();\n"))

(define (render-static-web-page spec
                               rooms
                               published-things
                               all-published
                               merged-sxml
                               #:record [record #f]
                               #:is-home? [is-home? #f]
                               #:interactive? [interactive? #f])
  (define title (world-spec-title spec))
  (define subtitle (world-spec-subtitle spec))
  (define intro (world-spec-intro spec))
  (define design-key (world-spec-design spec))
  (define template-name (world-spec-template spec))
  (define slot-overrides (world-spec-slot-overrides spec))
  (define layout-bindings (world-spec-layout-bindings spec))
  (define tal-data
    (build-tal-context
     (hasheq 'title title
             'subtitle subtitle
             'intro intro
             'static-mode? #t
             'interactive? interactive?
             'show-audio? #f
             'base-site-path "."
             'is-home? is-home?
             'things published-things
             'all-things all-published
             'routes rooms
             'record record
             'slot-overrides slot-overrides
             'layout-bindings layout-bindings)))
  (define layout-name (hash-ref tal-data 'layoutName (if is-home? "landing" "sidebar-toc")))
  (define context (hash-ref tal-data 'context (hasheq)))
  (define resolved-key (resolve-template-key template-name design-key layout-name layout-bindings))
  (define target-sxml
    (or (hash-ref merged-sxml resolved-key #f)
        (hash-ref merged-sxml "corporate-page.html" #f)
        '(*TOP*)))
  (define rendered-sxml
    (render-tal-metal-sxml target-sxml
                           context
                           #:templates-sxml merged-sxml
                           #:slot-overrides slot-overrides
                           #:allow-scripts? #f))
  (define raw-html (sxml->html-string rendered-sxml))
  (define favicon-href (if is-home? "./assets/favicon.svg" "../assets/favicon.svg"))
  (define head-extra
    (format "<link rel=\"icon\" href=\"~a\" type=\"image/svg+xml\" />"
            (escape-html-text favicon-href)))
  (define script-extra
    (if interactive?
        (format "<script src=\"~a\" defer></script>"
                (escape-html-text (if is-home? "./pub-search.js" "../pub-search.js")))
        ""))
  (define static-prefix (if is-home? "./" "../"))
  (define with-rel-hrefs
    (regexp-replace* #px"(href\\s*=\\s*[\"'])/(?!/)([^\"']*)([\"'])"
                     (inject-head-and-scripts raw-html head-extra script-extra)
                     (lambda (_all attr-eq tail q)
                       (if (string=? tail "")
                           (string-append attr-eq static-prefix "index.html" q)
                           (string-append attr-eq static-prefix tail q)))))
  (strip-empty-studio-scripts with-rel-hrefs interactive?))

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

(define (find-shop-catalog-pack-rel spec)
  (for/or ([t (in-list (world-spec-initial-things spec))])
    (define props (thing-inst-properties t))
    (define raw
      (or (hash-ref props 'catalog-pack #f)
          (hash-ref props "catalog-pack" #f)
          (hash-ref props 'catalogPack #f)
          (hash-ref props "catalogPack" #f)
          (hash-ref props 'catalog_pack #f)
          (hash-ref props "catalog_pack" #f)))
    (and (string? raw)
         (let ([tr (string-trim raw)])
           (and (string-prefix? tr "./assets/")
                (string-suffix? tr ".json")
                (not (string-contains? tr ".."))
                (not (string-contains? tr "\\"))
                tr)))))

(define (shop-world-spec? spec)
  (or (string=? (string-downcase (string-trim (or (world-spec-design spec) "")))
                "catalog-store")
      (and (find-shop-catalog-pack-rel spec) #t)))

(define (shop-pack-image-rel raw-pack image-key)
  (define clean-key (string-trim (format "~a" (or image-key ""))))
  (cond
    [(or (string=? clean-key "")
         (string-contains? clean-key "..")
         (string-contains? clean-key "/")
         (string-contains? clean-key "\\"))
     #f]
    [else
     (define raw-base (format "~a" (hash-ref raw-pack 'imageBase "./assets/nsfw/img/")))
     (define clean-base
       (let ([b (regexp-replace #rx"^\\./+" (string-trim raw-base) "")])
         (if (or (string=? b "") (string-contains? b "..") (string-contains? b "\\"))
             "assets/nsfw/img/"
             (if (string-suffix? b "/") b (string-append b "/")))))
     (string-append clean-base clean-key)]))

(define (shop-relative-href prefix rel-path)
  (string-append prefix (regexp-replace #rx"^\\./+" rel-path "")))

(define (shop-static-site-ctx spec prefix total-skus cat-nav)
  (hasheq 'brandTitle (string-append (world-spec-title spec) " (NSFW)")
          'subtitle (world-spec-subtitle spec)
          'deploySurface "web"
          'productCount total-skus
          'collectionCount (length cat-nav)
          'cartCount 0
          'user #f
          'accountLabel "Operator Sign In"
          'homeHref (shop-relative-href prefix "index.html")
          'orderHref (shop-relative-href prefix "order.html")
          'orderHistoryHref (shop-relative-href prefix "order-history.html")
          'wishlistHref (shop-relative-href prefix "wishlist.html")
          'accountHref (shop-relative-href prefix "account.html")
          'analyticsHref (shop-relative-href prefix "analytics.html")
          'architectureHref (shop-relative-href prefix "architecture.html")
          'searchAction (shop-relative-href prefix "index.html")
          'themeAction (shop-relative-href prefix "index.html")
          'wishlistToggleAction (shop-relative-href prefix "wishlist.html")
          'checkoutAction (shop-relative-href prefix "order.html")
          'cartClearAction (shop-relative-href prefix "order.html")
          'signOutAction (shop-relative-href prefix "account.html")
          'signInAction (shop-relative-href prefix "account.html")
          'signUpAction (shop-relative-href prefix "account.html")
          'passkeyHref #f
          'nav cat-nav))

(define (shop-static-product-card prefix item cat-slug raw-pack)
  (define slug (shop-sku-url-slug (hash-ref item 'slug "")))
  (define img-rel (shop-pack-image-rel raw-pack (hash-ref item 'imageKey "")))
  (hasheq 'name (format "~a" (hash-ref item 'title slug))
          'slug slug
          'price (format "~a" (hash-ref item 'price "$0.00"))
          'description (format "~a" (hash-ref item 'summary ""))
          'image (if img-rel (shop-relative-href prefix img-rel) #f)
          'href (shop-relative-href prefix (format "products/~a/~a.html" cat-slug slug))
          'addAction (shop-relative-href prefix "order.html")))

(define (shop-static-bench-rows)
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

(define (rewrite-static-shop-notice-html html prefix)
  (define h1 (regexp-replace* #px"href=\"/shop/analytics[^\"]*\""
                              html
                              (format "href=\"~a\"" (shop-relative-href prefix "analytics.html"))))
  (define h2 (regexp-replace* #px"href=\"/shop[^\"]*\""
                              h1
                              (format "href=\"~a\"" (shop-relative-href prefix "index.html"))))
  (regexp-replace* #px"href=\"/(?!/)[^\"]*\""
                   h2
                   (format "href=\"~a\"" (shop-relative-href prefix "index.html"))))

(define (shop-static-notices spec prefix)
  (for/list ([t (in-list (world-spec-initial-things spec))]
             #:when (and (not (eq? (hash-ref (thing-inst-properties t) 'published #t) #f))
                         (or (eq? (thing-inst-kind t) 'workgroupnotice)
                             (hash-has-key? (thing-inst-properties t) 'body))))
    (define props (thing-inst-properties t))
    (define title (thing-title t))
    (define body (format "~a" (hash-ref props 'body "")))
    (define raw-html (markdown->html body))
    (hasheq 'title title
            'bodyHtml (rewrite-static-shop-notice-html raw-html prefix))))

(define (shop-static-requisition-orders spec prefix)
  (for/list ([t (in-list (world-spec-initial-things spec))]
             #:when (eq? (thing-inst-kind t) 'requisition))
    (define props (thing-inst-properties t))
    (hasheq 'poNumber (format "~a" (hash-ref props 'po-number "PO-1995-0311"))
            'totalPrice "$0.00"
            'costCenter (format "~a" (hash-ref props 'cost-center "WORKGROUP-OPS"))
            'createdLabel "Seeded Sample"
            'items (list (hasheq 'name (thing-title t)
                                 'href (shop-relative-href prefix "index.html")
                                 'quantity 1
                                 'unitPrice "$0.00"
                                 'lineTotal "$0.00")))))

(define (build-target-shop-web! repo-root spec out-dir base-url interactive?)
  (define pack-rel (or (find-shop-catalog-pack-rel spec) "./assets/nsfw/catalog-pack.json"))
  (define clean-pack-rel (regexp-replace #rx"^\\./+" pack-rel ""))
  (define pack-src (build-path repo-root "adapters" "browser" "web" clean-pack-rel))
  (unless (file-exists? pack-src)
    (error 'build-app "Shop catalog pack not found: ~a" pack-src))
  (define raw-pack (call-with-input-file pack-src read-json))
  (define raw-items (hash-ref raw-pack 'items '()))
  (define total-skus (length raw-items))

  ;; Copy catalog-pack.json, WebP images, and favicon.svg
  (define assets-dir (build-path out-dir "assets"))
  (define nsfw-assets-dir (build-path assets-dir "nsfw"))
  (define nsfw-img-out (build-path nsfw-assets-dir "img"))
  (make-directory* nsfw-img-out)
  (copy-file pack-src (build-path nsfw-assets-dir "catalog-pack.json") #t)
  (define nsfw-img-src (build-path repo-root "adapters" "browser" "web" "assets" "nsfw" "img"))
  (when (directory-exists? nsfw-img-src)
    (copy-tree! nsfw-img-src nsfw-img-out))
  (define favicon-src (build-path repo-root "adapters" "browser" "web" "assets" "favicon.svg"))
  (when (file-exists? favicon-src)
    (copy-file favicon-src (build-path assets-dir "favicon.svg") #t))

  ;; Group items by deterministic ASCII category slug
  (define cat-groups (make-hash))
  (define cat-names (make-hash))
  (define item-records '())
  (define seen-sku-paths (mutable-set))
  (for ([it (in-list raw-items)]
        [idx (in-naturals)])
    (define cat-name (let ([c (string-trim (format "~a" (hash-ref it 'category "General")))])
                       (if (string=? c "") "General" c)))
    (define cat-slug (shop-slugify-segment cat-name "general"))
    (define base-sku-slug (shop-sku-url-slug (hash-ref it 'slug "") (format "sku-~a" idx)))
    (define sku-key (format "~a/~a" cat-slug base-sku-slug))
    (define sku-slug
      (if (set-member? seen-sku-paths sku-key)
          (format "~a-~a" base-sku-slug idx)
          base-sku-slug))
    (set-add! seen-sku-paths (format "~a/~a" cat-slug sku-slug))
    (hash-set! cat-names cat-slug cat-name)
    (hash-set! cat-groups cat-slug (cons (list it sku-slug) (hash-ref cat-groups cat-slug '())))
    (set! item-records (cons (list it cat-slug cat-name sku-slug) item-records)))
  (define ordered-items (reverse item-records))
  (define sorted-cat-slugs
    (sort (hash-keys cat-names)
          string<?
          #:key (lambda (s) (string-downcase (hash-ref cat-names s)))))

  (define (build-cat-nav prefix)
    (for/list ([cslug (in-list sorted-cat-slugs)])
      (hasheq 'href (shop-relative-href prefix (format "products/~a.html" cslug))
              'name (hash-ref cat-names cslug)
              'count (length (hash-ref cat-groups cslug '())))))

  (define nav-root (build-cat-nav "./"))
  (define nav-cat (build-cat-nav "../"))
  (define nav-prod (build-cat-nav "../../"))

  (define (site-for prefix)
    (cond
      [(string=? prefix "./") (shop-static-site-ctx spec prefix total-skus nav-root)]
      [(string=? prefix "../") (shop-static-site-ctx spec prefix total-skus nav-cat)]
      [else (shop-static-site-ctx spec prefix total-skus nav-prod)]))

  (define (write-html! rel-path html)
    (define out-file (build-path out-dir rel-path))
    (make-directory* (path-only out-file))
    (define clean-html
      (if interactive?
          html
          (strip-empty-studio-scripts html #f)))
    (call-with-output-file out-file
      (lambda (out) (display clean-html out))
      #:exists 'truncate/replace))

  (define emitted-rel-paths '())
  (define (emit-page! rel-path tmpl-name ctx)
    (define html (render-shop-tal-page tmpl-name ctx #:allow-scripts? #f))
    (write-html! rel-path html)
    (set! emitted-rel-paths (cons rel-path emitted-rel-paths)))

  ;; 1. Paginated Catalog Home (index.html + page-2.html .. page-N.html)
  (define page-size 24)
  (define total-pages (max 1 (inexact->exact (ceiling (/ (max 1 total-skus) page-size)))))
  (for ([p (in-range 1 (+ total-pages 1))])
    (define start (* (- p 1) page-size))
    (define end (min total-skus (+ start page-size)))
    (define slice
      (for/list ([i (in-range start end)])
        (define rec (list-ref ordered-items i))
        (shop-static-product-card "./" (car rec) (cadr rec) raw-pack)))
    (define rel-path (if (= p 1) "index.html" (format "page-~a.html" p)))
    (define prev-href
      (cond
        [(<= p 1) #f]
        [(= p 2) "./index.html"]
        [else (format "./page-~a.html" (- p 1))]))
    (define next-href
      (if (< p total-pages) (format "./page-~a.html" (+ p 1)) #f))
    (emit-page!
     rel-path
     "catalog.html"
     (hasheq 'site (site-for "./")
             'page (hasheq 'title (if (= p 1) "Catalog" (format "Catalog — Page ~a" p))
                           'heading "Catalog"
                           'currentPath (string-append "./" rel-path)
                           'showSplash (= p 1)
                           'splashBenchHref "./analytics.html"
                           'splashDismissAction "./index.html"
                           'splashResetAction "./index.html"
                           'isHome (= p 1)
                           'hasCrumbs #f
                           'hasStaticNotice #f
                           'hasSortLinks #f
                           'hasSections #f
                           'hasProducts (pair? slice)
                           'products slice
                           'hasPager (> total-pages 1)
                           'prevPageHref prev-href
                           'pageLabel (format "Page ~a of ~a" p total-pages)
                           'nextPageHref next-href
                           'emptyMessage (if (null? slice) "No products in catalog." #f)))))

  ;; 2. Root operational pages (order, order-history, wishlist, account, analytics, architecture)
  (emit-page!
   "order.html"
   "order.html"
   (hasheq 'site (site-for "./")
           'page (hasheq 'title "Requisition Cart"
                         'heading "Workgroup Requisition Cart"
                         'currentPath "./order.html"
                         'showSplash #f
                         'splashResetAction "./index.html"
                         'isHistory #f
                         'canCheckout #f
                         'hasCart #f
                         'cartTotalPrice "$0.00"
                         'cart '())))

  (define seeded-orders (shop-static-requisition-orders spec "./"))
  (emit-page!
   "order-history.html"
   "order.html"
   (hasheq 'site (site-for "./")
           'page (hasheq 'title "Order Ledger"
                         'heading "Workgroup Order Ledger"
                         'currentPath "./order-history.html"
                         'showSplash #f
                         'splashResetAction "./index.html"
                         'isHistory #t
                         'canViewOrders #t
                         'hasOrders (pair? seeded-orders)
                         'orders seeded-orders
                         'hasAuditLog #f)))

  (emit-page!
   "wishlist.html"
   "wishlist.html"
   (hasheq 'site (site-for "./")
           'page (hasheq 'title "Saved Lists"
                         'currentPath "./wishlist.html"
                         'showSplash #f
                         'splashResetAction "./index.html"
                         'canWishlist #t
                         'hasWishlist #f
                         'wishlistItems '())))

  (emit-page!
   "account.html"
   "account.html"
   (hasheq 'site (site-for "./")
           'page (hasheq 'title "Operator Account"
                         'currentPath "./account.html"
                         'returnTo "./account.html"
                         'showSplash #f
                         'splashResetAction "./index.html"
                         'hidePasswordForms #t
                         'edgeAccountMode #t
                         'edgeAccountSummary "Static zero-JS storefront export. Launch the live Cloudflare Edge (/shop) or native Racket server to manage your workgroup operator session."
                         'accountUpdateAction #f)))

  (define static-sections
    (list (hasheq 'name "Catalog" 'route "./index.html" 'layout "storefront-grid")
          (hasheq 'name "Requisitions" 'route "./order.html" 'layout "requisition-cart")
          (hasheq 'name "Order Ledger" 'route "./order-history.html" 'layout "order-ledger")
          (hasheq 'name "Telemetry" 'route "./analytics.html" 'layout "benchmark-table")
          (hasheq 'name "Architecture" 'route "./architecture.html" 'layout "tal-spec")))
  (define static-kinds
    (string-join (map (lambda (kd) (symbol->string (kind-def-name kd)))
                      (world-kinds-list spec))
                 ", "))
  (define static-notices (shop-static-notices spec "./"))
  (define spec-hash
    (hasheq 'title (world-spec-title spec)
            'subtitle (world-spec-subtitle spec)
            'deploySurface "web"
            'kindsSummary static-kinds
            'ruleCount (number->string (length (world-spec-rules spec)))
            'sections static-sections))

  (for ([arch-page (in-list '(("analytics.html" "1-vCPU Docker Benchmark Telemetry"
                               "Apples-to-apples 1-vCPU ARM64 Docker parity across NSFW-LSL, datastar-js, data-faster-go, and Remix 3.")
                              ("architecture.html" "Architecture & Live Telemetry"
                               "Pure static HTML5 + Zope TAL/METAL compiled from #lang lsl with 0 B client JavaScript.")))])
    (define rel-p (car arch-page))
    (define heading (cadr arch-page))
    (define summary (caddr arch-page))
    (emit-page!
     rel-p
     "architecture.html"
     (hasheq 'site (site-for "./")
             'page (hasheq 'title heading
                           'heading heading
                           'summary summary
                           'currentPath (string-append "./" rel-p)
                           'showSplash #f
                           'splashResetAction "./index.html"
                           'hasBenchRows #t
                           'benchRows (shop-static-bench-rows)
                           'metrics (hasheq 'requests "0"
                                            'hitRate "100% (static)"
                                            'latencySummary "0.0 / 0.0 ms")
                           'spec spec-hash
                           'hasNotices (pair? static-notices)
                           'notices static-notices))))

  ;; 3. Category pages (depth 1: products/<category-slug>.html, prefix "../")
  ;;    and Product detail pages (depth 2: products/<category-slug>/<slug>.html, prefix "../../")
  (for ([cslug (in-list sorted-cat-slugs)])
    (define cname (hash-ref cat-names cslug))
    (define cat-entries (reverse (hash-ref cat-groups cslug '())))
    (define cat-cards
      (for/list ([entry (in-list cat-entries)])
        (define it (car entry))
        (define sslug (cadr entry))
        (define img-rel (shop-pack-image-rel raw-pack (hash-ref it 'imageKey "")))
        (hasheq 'name (format "~a" (hash-ref it 'title sslug))
                'slug sslug
                'price (format "~a" (hash-ref it 'price "$0.00"))
                'description (format "~a" (hash-ref it 'summary ""))
                'image (if img-rel (shop-relative-href "../" img-rel) #f)
                'href (format "./~a/~a.html" cslug sslug)
                'addAction "../order.html")))
    (emit-page!
     (format "products/~a.html" cslug)
     "catalog.html"
     (hasheq 'site (site-for "../")
             'page (hasheq 'title cname
                           'heading cname
                           'summary (format "~a SKUs in ~a" (length cat-cards) cname)
                           'currentPath (format "../products/~a.html" cslug)
                           'showSplash #f
                           'splashResetAction "../index.html"
                           'isHome #f
                           'hasCrumbs #t
                           'crumbs (list (hasheq 'name "Catalog" 'href "../index.html"))
                           'hasStaticNotice #f
                           'hasSortLinks #f
                           'hasSections #f
                           'hasProducts (pair? cat-cards)
                           'products cat-cards
                           'hasPager #f
                           'emptyMessage (if (null? cat-cards) "No products in category." #f))))

    (define cat-len (length cat-entries))
    (for ([entry (in-list cat-entries)]
          [cidx (in-naturals)])
      (define it (car entry))
      (define sslug (cadr entry))
      (define title (format "~a" (hash-ref it 'title sslug)))
      (define img-rel (shop-pack-image-rel raw-pack (hash-ref it 'imageKey "")))
      (define related-cards
        (for/list ([other (in-list cat-entries)]
                   #:when (not (string=? (cadr other) sslug))
                   [_k (in-range 4)])
          (define oit (car other))
          (define oslug (cadr other))
          (define oimg (shop-pack-image-rel raw-pack (hash-ref oit 'imageKey "")))
          (hasheq 'name (format "~a" (hash-ref oit 'title oslug))
                  'description (format "~a" (hash-ref oit 'summary ""))
                  'price (format "~a" (hash-ref oit 'price "$0.00"))
                  'image (if oimg (shop-relative-href "../../" oimg) #f)
                  'href (format "./~a.html" oslug)
                  'addAction "../../order.html")))
      (define prev-entry (and (> cidx 0) (list-ref cat-entries (- cidx 1))))
      (define next-entry (and (< (+ cidx 1) cat-len) (list-ref cat-entries (+ cidx 1))))
      (define prod-hash
        (hasheq 'name title
                'slug sslug
                'price (format "~a" (hash-ref it 'price "$0.00"))
                'description (format "~a" (hash-ref it 'summary ""))
                'image (if img-rel (shop-relative-href "../../" img-rel) #f)
                'addAction "../../order.html"
                'wishlistAction "../../wishlist.html"
                'wishlistLabel "Save to Workgroup List"
                'hasRelated (pair? related-cards)
                'related related-cards
                'prevHref (if prev-entry (format "./~a.html" (cadr prev-entry)) #f)
                'prevName (if prev-entry (format "~a" (hash-ref (car prev-entry) 'title (cadr prev-entry))) #f)
                'nextHref (if next-entry (format "./~a.html" (cadr next-entry)) #f)
                'nextName (if next-entry (format "~a" (hash-ref (car next-entry) 'title (cadr next-entry))) #f)))
      (emit-page!
       (format "products/~a/~a.html" cslug sslug)
       "product.html"
       (hasheq 'site (site-for "../../")
               'page (hasheq 'title title
                             'currentPath (format "../../products/~a/~a.html" cslug sslug)
                             'showSplash #f
                             'splashResetAction "../../index.html"
                             'canWishlist #t
                             'crumbs (list (hasheq 'name "Catalog" 'href "../../index.html")
                                           (hasheq 'name cname 'href (format "../~a.html" cslug)))
                             'product prod-hash)))))

  ;; sitemap.xml
  (define ordered-emitted (reverse emitted-rel-paths))
  (call-with-output-file (build-path out-dir "sitemap.xml")
    (lambda (out)
      (display "<?xml version=\"1.0\" encoding=\"UTF-8\"?>\n" out)
      (display "<urlset xmlns=\"http://www.sitemaps.org/schemas/sitemap/0.9\">\n" out)
      (for ([rel (in-list ordered-emitted)])
        (fprintf out "  <url><loc>~a</loc></url>\n" (escape-xml-text (join-base-url base-url rel))))
      (display "</urlset>\n" out))
    #:exists 'truncate/replace)

  ;; feed.xml
  (call-with-output-file (build-path out-dir "feed.xml")
    (lambda (out)
      (display "<?xml version=\"1.0\" encoding=\"UTF-8\"?>\n" out)
      (display "<rss version=\"2.0\">\n<channel>\n" out)
      (fprintf out "  <title>~a</title>\n" (escape-xml-text (world-spec-title spec)))
      (fprintf out "  <link>~a</link>\n" (escape-xml-text (join-base-url base-url "index.html")))
      (fprintf out "  <description>~a</description>\n"
               (escape-xml-text (if (string=? (world-spec-intro spec) "")
                                    (world-spec-subtitle spec)
                                    (world-spec-intro spec))))
      (for ([rec (in-list (take ordered-items (min 50 (length ordered-items))))])
        (define it (car rec))
        (define cslug (cadr rec))
        (define sslug (cadddr rec))
        (define page-url (join-base-url base-url (format "products/~a/~a.html" cslug sslug)))
        (display "  <item>\n" out)
        (fprintf out "    <title>~a</title>\n" (escape-xml-text (hash-ref it 'title sslug)))
        (fprintf out "    <link>~a</link>\n" (escape-xml-text page-url))
        (fprintf out "    <guid>~a</guid>\n" (escape-xml-text page-url))
        (fprintf out "    <description>~a</description>\n" (escape-xml-text (hash-ref it 'summary "")))
        (display "  </item>\n" out))
      (display "</channel>\n</rss>\n" out))
    #:exists 'truncate/replace)

  ;; robots.txt
  (call-with-output-file (build-path out-dir "robots.txt")
    (lambda (out)
      (display "User-agent: *\nAllow: /\n" out)
      (fprintf out "Sitemap: ~a\n" (join-base-url base-url "sitemap.xml")))
    #:exists 'truncate/replace)

  (check-no-root-absolute-assets! out-dir)
  (printf "Built static shop web bundle into ~a (~a pages, interactive=~a)\n"
          out-dir
          (length ordered-emitted)
          interactive?))

(define (build-target-web! repo-root world-path spec out-dir base-url interactive?)
  (when (or (directory-exists? out-dir) (file-exists? out-dir))
    (delete-directory/files out-dir))
  (make-directory* out-dir)
  (if (shop-world-spec? spec)
      (build-target-shop-web! repo-root spec out-dir base-url interactive?)
      (build-target-standard-web! repo-root world-path spec out-dir base-url interactive?)))

(define (build-target-standard-web! repo-root world-path spec out-dir base-url interactive?)
  (define p-dir (build-path out-dir "p"))
  (define assets-dir (build-path out-dir "assets"))
  (make-directory* p-dir)
  (make-directory* assets-dir)

  (define favicon-src (build-path repo-root "adapters" "browser" "web" "assets" "favicon.svg"))
  (when (file-exists? favicon-src)
    (copy-file favicon-src (build-path assets-dir "favicon.svg") #t))

  (define rooms (world-rooms-list spec))
  (define all-things (world-spec-initial-things spec))
  (define published-things (filter thing-published? all-things))
  ;; Prioritize content things and named slugs/services for static pages.
  (define page-things
    (let ([with-pages
           (filter (lambda (t)
                     (or (world-kind-is-content? spec (thing-inst-kind t))
                         (hash-has-key? (thing-inst-properties t) 'slug)
                         (hash-has-key? (thing-inst-properties t) "slug")
                         (hash-has-key? (thing-inst-properties t) 'body)
                         (hash-has-key? (thing-inst-properties t) "body")))
                   published-things)])
      (if (null? with-pages) published-things with-pages)))

  (define home-html
    (render-static-web-page spec
                          rooms
                          page-things
                          page-things
                          builtin-tal-templates
                          #:record #f
                          #:is-home? #t
                          #:interactive? interactive?))
  (call-with-output-file (build-path out-dir "index.html")
    (lambda (out) (display home-html out))
    #:exists 'truncate/replace)

  (define emitted-pages '())
  (define seen-segs (mutable-set))
  (for ([t (in-list page-things)])
    (define seg (thing-slug t))
    (unless (set-member? seen-segs seg)
      (set-add! seen-segs seg)
      (define page-html
        (render-static-web-page spec
                              rooms
                              page-things
                              page-things
                              builtin-tal-templates
                              #:record t
                              #:is-home? #f
                              #:interactive? interactive?))
      (call-with-output-file (build-path p-dir (string-append seg ".html"))
        (lambda (out) (display page-html out))
        #:exists 'truncate/replace)
      (set! emitted-pages (cons (list seg t) emitted-pages))))

  (when interactive?
    (call-with-output-file (build-path out-dir "pub-search.js")
      (lambda (out) (display (build-pub-search-js) out))
      #:exists 'truncate/replace))

  ;; sitemap.xml
  (define sitemap-urls
    (cons (join-base-url base-url "index.html")
          (for/list ([entry (in-list (reverse emitted-pages))])
            (join-base-url base-url (string-append "p/" (car entry) ".html")))))
  (call-with-output-file (build-path out-dir "sitemap.xml")
    (lambda (out)
      (display "<?xml version=\"1.0\" encoding=\"UTF-8\"?>\n" out)
      (display "<urlset xmlns=\"http://www.sitemaps.org/schemas/sitemap/0.9\">\n" out)
      (for ([u (in-list sitemap-urls)])
        (fprintf out "  <url><loc>~a</loc></url>\n" (escape-xml-text u)))
      (display "</urlset>\n" out))
    #:exists 'truncate/replace)

  ;; feed.xml
  (call-with-output-file (build-path out-dir "feed.xml")
    (lambda (out)
      (display "<?xml version=\"1.0\" encoding=\"UTF-8\"?>\n" out)
      (display "<rss version=\"2.0\">\n<channel>\n" out)
      (fprintf out "  <title>~a</title>\n" (escape-xml-text (world-spec-title spec)))
      (fprintf out "  <link>~a</link>\n" (escape-xml-text (join-base-url base-url "index.html")))
      (fprintf out "  <description>~a</description>\n"
               (escape-xml-text (if (string=? (world-spec-intro spec) "")
                                    (world-spec-subtitle spec)
                                    (world-spec-intro spec))))
      (for ([entry (in-list (reverse emitted-pages))])
        (define seg (car entry))
        (define t (cadr entry))
        (define page-url (join-base-url base-url (string-append "p/" seg ".html")))
        (display "  <item>\n" out)
        (fprintf out "    <title>~a</title>\n" (escape-xml-text (thing-title t)))
        (fprintf out "    <link>~a</link>\n" (escape-xml-text page-url))
        (fprintf out "    <guid>~a</guid>\n" (escape-xml-text page-url))
        (fprintf out "    <description>~a</description>\n" (escape-xml-text (thing-summary t)))
        (display "  </item>\n" out))
      (display "</channel>\n</rss>\n" out))
    #:exists 'truncate/replace)

  ;; robots.txt
  (call-with-output-file (build-path out-dir "robots.txt")
    (lambda (out)
      (display "User-agent: *\nAllow: /\n" out)
      (fprintf out "Sitemap: ~a\n" (join-base-url base-url "sitemap.xml")))
    #:exists 'truncate/replace)

  (check-no-root-absolute-assets! out-dir)
  (printf "Built static web bundle into ~a (~a pages, interactive=~a)\n"
          out-dir
          (+ 1 (length emitted-pages))
          interactive?))

(define (generate-single-world-entry repo-root world-filename world-id)
  (define entry-src (file->string (build-path repo-root "adapters" "browser" "entry.rkt")))
  (define stripped-imports
    (regexp-replace
     #px"\\(prefix-in bar: \"\\.\\./\\.\\./examples/leftys-crud-bar\\.lsl\"\\)[\\s\\S]*?\\(prefix-in corpwiki: \"\\.\\./\\.\\./examples/corporate-wiki\\.lsl\"\\)\\)"
     entry-src
     (format "(prefix-in solo: \"../../examples/~a\"))" world-filename)))
  (define replacement-registry
    (string-append
     (format "(define solo-lsl-source (include-lsl-source ~s))\n" world-filename)
     (format "(define default-world-id ~s)\n" world-id)
     "(struct world-entry (id spec make-state lsl-source) #:transparent)\n"
     "(struct wrapped-state (world-id world-state lsl-source) #:transparent)\n"
     "(define world-entries\n"
     (format "  (list (world-entry ~s solo:world-spec solo:make-world-state solo-lsl-source)))\n" world-id)
     (format "(define featured-world-ids (list ~s))" world-id)))
  (regexp-replace
   #px"\\(define bar-lsl-source[\\s\\S]*?\\(define featured-world-ids[\\s\\S]*?\\)\\)"
   stripped-imports
   replacement-registry))

(define (find-entry-js-files modules-dir)
  (sort (for/list ([p (in-list (walk-files modules-dir))]
                   #:when (equal? (path->string (file-name-from-path p)) "entry.rkt.js"))
          p)
        string<?
        #:key path->string))

(define (normalize-windows-js-imports! js-root)
  (when (eq? (system-type 'os) 'windows)
    (for ([p (in-list (walk-files js-root))]
          #:when (string-suffix? (path->string p) ".js"))
      (define src (file->string p))
      (define fixed
        (regexp-replace* #px"(from\\s+|import\\s+)([\"'])((?:[^\"'\\\\]|\\\\[^\"'])*\\.js)\\2"
                         src
                         (lambda (_all kw q spec)
                           (string-append kw q (string-replace spec "\\" "/") q))))
      (unless (string=? fixed src)
        (call-with-output-file p
          (lambda (out) (display fixed out))
          #:exists 'truncate/replace)))))

(define (extract-asset-paths-from-jsexpr v)
  (cond
    [(string? v)
     (define trimmed (string-trim v))
     (if (or (string-prefix? trimmed "assets/")
             (string-prefix? trimmed "./assets/"))
         (list (regexp-replace #rx"^\\./+" trimmed ""))
         '())]
    [(list? v) (append-map extract-asset-paths-from-jsexpr v)]
    [(hash? v)
     (append-map (lambda (kv) (extract-asset-paths-from-jsexpr (cdr kv)))
                 (hash-map v cons))]
    [else '()]))

(define (collect-world-room-keys spec)
  (for/fold ([acc (set)])
            ([r (in-list (world-rooms-list spec))])
    (define id-str (symbol->string (room-def-id r)))
    (set-add (set-add acc id-str) (string-downcase id-str))))

(define (filter-stage-manifest manifest-hash room-keys spec)
  (define raw-rooms (hash-ref manifest-hash 'rooms (hasheq)))
  (define raw-room-aliases (hash-ref manifest-hash 'roomAliases (hasheq)))
  (define raw-bd-aliases (hash-ref manifest-hash 'backdropAliases (hasheq)))
  (define direct-backdrops
    (for/set ([r (in-list (world-rooms-list spec))]
              #:when (string? (room-def-backdrop r)))
      (string-trim (room-def-backdrop r))))
  (define kept-bd-aliases
    (for/hasheq ([(k v) (in-hash raw-bd-aliases)]
                 #:when (or (set-member? direct-backdrops (symbol->string k))
                            (and (string? v) (set-member? room-keys v))))
      (values k v)))
  (define alias-targets
    (for/set ([(k v) (in-hash raw-room-aliases)]
              #:when (set-member? room-keys (symbol->string k)))
      (~a v)))
  (define bd-alias-targets
    (for/set ([(_k v) (in-hash kept-bd-aliases)]
              #:when (string? v))
      v))
  (define all-target-rooms
    (set-union room-keys alias-targets bd-alias-targets))
  (define kept-rooms
    (for/hasheq ([(k v) (in-hash raw-rooms)]
                 #:when (set-member? all-target-rooms (symbol->string k)))
      (values k v)))
  (define kept-room-aliases
    (for/hasheq ([(k v) (in-hash raw-room-aliases)]
                 #:when (set-member? room-keys (symbol->string k)))
      (values k v)))
  (define def-room (symbol->string (world-spec-initial-room spec)))
  (define updated
    (hash-set* manifest-hash
               'defaultRoom def-room
               'rooms kept-rooms
               'roomAliases kept-room-aliases
               'backdropAliases kept-bd-aliases))
  updated)

(define (remove-html-element-by-id html tag-name target-id)
  (define open-re
    (pregexp (format "<~a\\b[^>]*\\bid=[\"']~a[\"'][^>]*>" tag-name target-id)))
  (define m (regexp-match-positions open-re html))
  (if (not m)
      html
      (let* ([start (caar m)]
             [after-open (cdar m)]
             [tag-open-re (pregexp (format "<~a\\b" tag-name))]
             [tag-close-str (format "</~a>" tag-name)]
             [close-len (string-length tag-close-str)])
        (let loop ([pos after-open] [depth 1])
          (cond
            [(= depth 0)
             (string-append (substring html 0 start) (substring html pos))]
            [else
             (define next-open (regexp-match-positions tag-open-re html pos))
             (define next-close (regexp-match-positions (regexp-quote tag-close-str) html pos))
             (cond
               [(not next-close) html]
               [(and next-open (< (caar next-open) (caar next-close)))
                (loop (cdar next-open) (+ depth 1))]
               [else
                (loop (+ (caar next-close) close-len) (- depth 1))])])))))

(define (remove-html-element-by-class html tag-name target-class)
  (define open-re
    (pregexp (format "<~a\\b[^>]*\\bclass=[\"'][^\"']*\\b~a\\b[^\"']*[\"'][^>]*>" tag-name target-class)))
  (define m (regexp-match-positions open-re html))
  (if (not m)
      html
      (let* ([start (caar m)]
             [after-open (cdar m)]
             [tag-open-re (pregexp (format "<~a\\b" tag-name))]
             [tag-close-str (format "</~a>" tag-name)]
             [close-len (string-length tag-close-str)])
        (let loop ([pos after-open] [depth 1])
          (cond
            [(= depth 0)
             (string-append (substring html 0 start) (substring html pos))]
            [else
             (define next-open (regexp-match-positions tag-open-re html pos))
             (define next-close (regexp-match-positions (regexp-quote tag-close-str) html pos))
             (cond
               [(not next-close) html]
               [(and next-open (< (caar next-open) (caar next-close)))
                (loop (cdar next-open) (+ depth 1))]
               [else
                (loop (+ (caar next-close) close-len) (- depth 1))])])))))

(define (rewrite-game-index-html raw-html spec world-id tts-enabled?)
  (define with-surface
    (regexp-replace #rx"<html([^>]*)>"
                    raw-html
                    "<html\\1 data-surface=\"game\">"))
  (define with-title
    (regexp-replace #px"<title>[\\s\\S]*?</title>"
                    with-surface
                    (format "<title>~a</title>" (escape-html-text (world-spec-title spec)))))
  (define h1 (remove-html-element-by-id with-title "div" "browse-view"))
  (define h2 (remove-html-element-by-id h1 "div" "wizard-view"))
  (define h3 (remove-html-element-by-class h2 "nav" "mode-switcher"))
  (define h4 (remove-html-element-by-class h3 "div" "world-picker"))
  (define h5 (remove-html-element-by-id h4 "button" "stage-open-browse-btn"))
  (define h6 (remove-html-element-by-id h5 "button" "open-computer-btn"))
  (define h7 (remove-html-element-by-id h6 "button" "open-companion-btn"))
  (define h8 (remove-html-element-by-id h7 "dialog" "tutorial-dialog"))
  (define h9
    (regexp-replace* #px"<link\\s+rel=\"stylesheet\"\\s+href=\"\\./styles/(?:shop|tutorial)\\.css\"\\s*>\\s*"
                     h8
                     ""))
  (define config-json
    (jsexpr->string
     (hasheq 'surface "game"
             'worldId world-id
             'title (world-spec-title spec)
             'ttsEnabled tts-enabled?)))
  (define config-tag
    (format "<script type=\"application/json\" id=\"lsl-standalone-config\">~a</script>"
            config-json))
  (regexp-replace #rx"<script type=\"module\" src=\"\\./app\\.js\"></script>"
                  h9
                  (string-append config-tag "\n  <script type=\"module\" src=\"./app.js\"></script>")))

(define (write-filtered-sw-precache! out-dir)
  (define precache (mutable-set))
  (for ([p (in-list (walk-files out-dir))])
    (define rel (path->posix-relative out-dir p))
    (unless (or (equal? rel "sw.js")
                (equal? rel "sw-precache-manifest.json")
                (equal? rel "NOTICE")
                (equal? rel "THIRD_PARTY_NOTICES.md")
                (string-prefix? rel "assets/tts/")
                (string-suffix? rel "-plate.png"))
      (define ext (let ([e (path-get-extension p)]) (if e (bytes->string/utf-8 e) "")))
      (when (member ext '(".html" ".css" ".js" ".mjs" ".webmanifest" ".json" ".webp" ".svg" ".png" ".mod"))
        (set-add! precache (string-append "./" rel)))))
  (define files (sort (set->list precache) string<?))
  (define formatted-files
    (string-join (for/list ([f (in-list files)])
                   (string-append "    " (jsexpr->string f)))
                 ",\n"))
  (call-with-output-file (build-path out-dir "sw-precache-manifest.json")
    (lambda (out)
      (display "{\n  \"version\": 1,\n  \"files\": [\n" out)
      (display formatted-files out)
      (display "\n  ]\n}\n" out))
    #:exists 'truncate/replace)
  (length files))

(define (write-standalone-vault-stub! out-dir)
  (define auth-dir (build-path out-dir "auth"))
  (make-directory* auth-dir)
  (call-with-output-file (build-path auth-dir "vault.js")
    (lambda (out)
      (display "// Standalone game stub replacing studio auth/vault.js\n" out)
      (display "export async function generateAiImage() { return { ok: false, error: 'Disabled in standalone game build.' }; }\n" out)
      (display "export function createVaultController() { return { open: async () => {}, close: () => {} }; }\n" out)
      (display "export async function deploySite() { return { ok: false, status: 501 }; }\n" out)
      (display "export function exportStaticArchive() { return { filename: '', zipBytes: new Uint8Array() }; }\n" out)
      (display "export async function listDeployments() { return { ok: false, json: { deployments: [] } }; }\n" out)
      (display "export async function performStepUp() { return { ok: false }; }\n" out))
    #:exists 'truncate/replace))

(define (build-target-game! repo-root world-path spec out-dir tts-enabled?)
  (define racket-exe (find-racket-exe))
  (define world-filename (path->string (file-name-from-path world-path)))
  (define world-id (world-slug-from-path world-path))
  (define web-dir (build-path repo-root "adapters" "browser" "web"))

  (when (or (directory-exists? out-dir) (file-exists? out-dir))
    (delete-directory/files out-dir))
  (make-directory* out-dir)

  ;; 1. Compile single-world RacketScript bundle in isolated temp dir (zero other 10 worlds)
  (define td (make-temporary-directory "lsl-game-build-~a"))
  (dynamic-wind
    void
    (lambda ()
      (define stage-root (build-path td "src"))
      (define addon-tmp (build-path td "addon"))
      (make-directory* stage-root)
      (make-directory* addon-tmp)

      (for ([rel (in-list '("core" "lang" "tal"))])
        (copy-tree! (build-path repo-root rel)
                    (build-path stage-root rel)
                    #:ignore? stage-ignore-name?))
      (define check-racks-src (build-path repo-root "scripts" "check_racks.rkt"))
      (make-directory* (build-path stage-root "scripts"))
      (copy-file check-racks-src (build-path stage-root "scripts" "check_racks.rkt") #t)

      (define info-rkt (build-path repo-root "info.rkt"))
      (when (file-exists? info-rkt)
        (copy-file info-rkt (build-path stage-root "info.rkt") #t))

      (define tpl-src (build-path web-dir "templates"))
      (when (directory-exists? tpl-src)
        (copy-tree! tpl-src (build-path stage-root "adapters" "browser" "web" "templates")))
      (define styles-src (build-path web-dir "styles"))
      (when (directory-exists? styles-src)
        (copy-tree! styles-src (build-path stage-root "adapters" "browser" "web" "styles")))

      ;; Stage ONLY this single target .lsl file under examples/
      (make-directory* (build-path stage-root "examples"))
      (copy-file world-path (build-path stage-root "examples" world-filename) #t)

      ;; Stage single-world entry.rkt
      (make-directory* (build-path stage-root "adapters" "browser"))
      (call-with-output-file (build-path stage-root "adapters" "browser" "entry.rkt")
        (lambda (out)
          (display (generate-single-world-entry repo-root world-filename world-id) out))
        #:exists 'truncate/replace)

      (define exports-list (string-join REQUIRED-EXPORTS " "))
      (call-with-output-file (build-path stage-root "bundle-root.rkt")
        (lambda (out)
          (display "#lang racketscript/base\n" out)
          (display "(require \"adapters/browser/entry.rkt\")\n" out)
          (fprintf out "(provide ~a)\n" exports-list)
          (fprintf out "(void (list ~a))\n" exports-list))
        #:exists 'truncate/replace)

      (define env (build-staged-env stage-root addon-tmp))
      (define ok?
        (parameterize ([current-directory stage-root]
                       [current-environment-variables env])
          (system* racket-exe "scripts/check_racks.rkt" "bundle-root.rkt")))
      (unless ok?
        (error 'build-app "Single-world RacketScript compilation failed"))

      (define staged-js-build (build-path stage-root "js-build"))
      (copy-tree! staged-js-build (build-path out-dir "js"))
      (normalize-windows-js-imports! (build-path out-dir "js")))
    (lambda ()
      (when (directory-exists? td)
        (define temp-ver-dir (build-path td "addon" (version)))
        (when (directory-exists? temp-ver-dir)
          (for ([item (in-list (directory-list temp-ver-dir #:build? #f))])
            (define p (build-path temp-ver-dir item))
            (when (and (eq? (system-type 'os) 'windows)
                       (not (equal? (path->string item) "links.rktd"))
                       (directory-exists? p))
              (with-handlers ([exn:fail:filesystem? void])
                (delete-directory p)))))
        (with-handlers ([exn:fail:filesystem? void])
          (delete-directory/files td)))))

  (define modules-dir (build-path out-dir "js" "modules"))
  (define entry-matches (find-entry-js-files modules-dir))
  (when (null? entry-matches)
    (error 'build-app "Could not find entry.rkt.js under ~a" modules-dir))
  (define entry-rel (string-append "./" (path->posix-relative out-dir (car entry-matches))))
  (define exports-csv (string-join REQUIRED-EXPORTS ", "))
  (call-with-output-file (build-path out-dir "js-entry.js")
    (lambda (out)
      (display "// Auto-generated by scripts/build-app.rkt --target game\n" out)
      (fprintf out "export { ~a } from \"~a\";\n" exports-csv entry-rel))
    #:exists 'truncate/replace)

  ;; 2. Copy runtime browser JS/CSS (skipping omitted studio/build/editorial files and raw assets/)
  (for ([entry (in-list (directory-list web-dir #:build? #f))])
    (define name (path->string entry))
    (unless (or (equal? name ".DS_Store")
                (equal? name "assets")
                (equal? name "templates")
                (equal? name "voice")
                (equal? name "index.html")
                (equal? name "sw-precache-manifest.json"))
      (define src-p (build-path web-dir entry))
      (define dst-p (build-path out-dir entry))
      (cond
        [(directory-exists? src-p) (copy-tree! src-p dst-p)]
        [(file-exists? src-p) (copy-file src-p dst-p #t)])))

  ;; Remove omitted studio/build modules and replace auth/vault.js with stub
  (for ([omitted (in-list OMITTED-GAME-JS-FILES)])
    (define p (build-path out-dir omitted))
    (when (file-exists? p)
      (delete-file p)))
  (write-standalone-vault-stub! out-dir)
  (define game-style-path (build-path out-dir "style.css"))
  (when (file-exists? game-style-path)
    (define raw-style (file->string game-style-path))
    (define cleaned-style
      (regexp-replace* #px"@import\\s+url\\(\"\\./styles/(?:shop|tutorial)\\.css\"\\);\\s*"
                       raw-style
                       ""))
    (call-with-output-file game-style-path
      (lambda (out) (display cleaned-style out))
      #:exists 'truncate/replace))

  ;; 3. Rewrite index.html with data-surface="game", embedded config, stripped wiki/build DOM
  (define raw-index (file->string (build-path web-dir "index.html")))
  (call-with-output-file (build-path out-dir "index.html")
    (lambda (out)
      (display (rewrite-game-index-html raw-index spec world-id tts-enabled?) out))
    #:exists 'truncate/replace)

  ;; 4. Copy ONLY this world's manifest rooms/sprites, referenced .mod tracks, and PWA icons
  (define out-assets (build-path out-dir "assets"))
  (make-directory* out-assets)
  (for ([icon-rel (in-list '("favicon.svg" "pwa-icon.svg" "pwa-icon-192.png" "pwa-icon-512.png"))])
    (define src-icon (build-path web-dir "assets" icon-rel))
    (when (file-exists? src-icon)
      (copy-file src-icon (build-path out-assets icon-rel) #t)))

  (define manifest-src (build-path web-dir "assets" "manifest.json"))
  (when (file-exists? manifest-src)
    (define manifest-json (call-with-input-file manifest-src read-json))
    (define room-keys (collect-world-room-keys spec))
    (define filtered-manifest (filter-stage-manifest manifest-json room-keys spec))
    (call-with-output-file (build-path out-assets "manifest.json")
      (lambda (out)
        (write-json filtered-manifest out)
        (newline out))
      #:exists 'truncate/replace)
    ;; Copy sprites, effects, and ONLY kept rooms' asset files
    (define needed-asset-paths
      (remove-duplicates
       (append
        (extract-asset-paths-from-jsexpr (hash-ref filtered-manifest 'sprites (hasheq)))
        (extract-asset-paths-from-jsexpr (hash-ref filtered-manifest 'effects (hasheq)))
        (extract-asset-paths-from-jsexpr (hash-ref filtered-manifest 'rooms (hasheq)))
        (append-map (lambda (r)
                      (extract-asset-paths-from-jsexpr (room-def-backdrop r)))
                    (world-rooms-list spec)))))
    (for ([rel (in-list needed-asset-paths)])
      (define src-asset (build-path web-dir rel))
      (define dst-asset (build-path out-dir rel))
      (when (file-exists? src-asset)
        (make-directory* (path-only dst-asset))
        (copy-file src-asset dst-asset #t))))

  ;; Referenced .mod score(s)
  (define needed-tracks
    (remove-duplicates
     (filter (lambda (s) (and (string? s) (not (string=? (string-trim s) ""))))
             (cons (world-spec-soundtrack spec)
                   (for/list ([r (in-list (world-rooms-list spec))])
                     (soundtrack-for-room spec (room-def-id r)))))))
  (define music-out (build-path out-assets "music"))
  (make-directory* music-out)
  (for ([track-id (in-list needed-tracks)])
    (define mod-name (string-append track-id ".mod"))
    (define mod-src (build-path web-dir "assets" "music" mod-name))
    (when (file-exists? mod-src)
      (copy-file mod-src (build-path music-out mod-name) #t)))

  ;; Bundled mesm-tts unless --no-tts
  (when tts-enabled?
    (define tts-src (build-path web-dir "assets" "tts"))
    (when (directory-exists? tts-src)
      (copy-tree! tts-src (build-path out-assets "tts"))))

  ;; License/notice files
  (for ([notice-name (in-list '("NOTICE" "THIRD_PARTY_NOTICES.md"))])
    (define notice-src (build-path repo-root notice-name))
    (when (file-exists? notice-src)
      (copy-file notice-src (build-path out-dir notice-name) #t)))

  (define precache-count (write-filtered-sw-precache! out-dir))
  (check-no-root-absolute-assets! out-dir)
  (printf "Built standalone game bundle into ~a (world=~a, tts=~a, precache=~a files)\n"
          out-dir
          world-id
          tts-enabled?
          precache-count))

(module+ main
  (define world-arg #f)
  (define target-arg "web")
  (define out-arg #f)
  (define base-url-arg "")
  (define interactive? #f)
  (define no-tts? #f)

  (with-handlers ([exn:fail? (lambda (e) (fail-cli (exn-message e)))])
    (command-line
     #:program "build-app.rkt"
     #:once-each
     [("--world") w "Path to #lang lsl world file" (set! world-arg w)]
     [("--target") t "Build target: web or game" (set! target-arg t)]
     [("--out") o "Output directory" (set! out-arg o)]
     [("--base-url") u "Optional public base URL for sitemap.xml and feed.xml" (set! base-url-arg u)]
     [("--interactive") "Emit lightweight pub-search.js helper for --target web" (set! interactive? #t)]
     [("--no-tts") "Omit bundled assets/tts/ weights and WASM for --target game" (set! no-tts? #t)]))

  (unless (and world-arg (not (string=? (string-trim world-arg) "")))
    (fail-cli "Missing required --world <path.lsl> argument"))
  (unless (and out-arg (not (string=? (string-trim out-arg) "")))
    (fail-cli "Missing required --out <dir> argument"))
  (define target (string-downcase (string-trim target-arg)))
  (unless (or (string=? target "web") (string=? target "game"))
    (fail-cli (format "Invalid --target ~s (expected \"web\" or \"game\")" target-arg)))
  (when (and interactive? (string=? target "game"))
    (fail-cli "--interactive is only valid with --target web"))

  (define repo-root (simplify-path (build-path script-dir "..")))
  (define world-path
    (let ([p (string->path world-arg)])
      (if (absolute-path? p) p (simplify-path (build-path (current-directory) p)))))
  (unless (file-exists? world-path)
    (fail-cli (format "World file not found: ~a" world-arg)))

  (define src
    (with-handlers ([exn:fail? (lambda (e) (fail-cli (format "Failed to read ~a: ~a" world-arg (exn-message e))))])
      (file->string world-path)))
  (define compile-res (compile-lsl-source src))
  (unless (lsl-compile-result-ok? compile-res)
    (for ([err (in-list (lsl-compile-result-errors compile-res))])
      (fprintf (current-error-port)
               "~a:~a:~a: ~a\n"
               world-arg
               (lsl-compile-error-line err)
               (lsl-compile-error-column err)
               (lsl-compile-error-message err)))
    (exit 1))

  (define spec (lsl-compile-result-spec compile-res))
  (define out-dir
    (let ([p (string->path out-arg)])
      (if (absolute-path? p) p (simplify-path (build-path (current-directory) p)))))

  (if (string=? target "web")
      (build-target-web! repo-root world-path spec out-dir base-url-arg interactive?)
      (build-target-game! repo-root world-path spec out-dir (not no-tts?))))
