#lang racket/base

(require rackunit
         racket/file
         racket/path
         racket/runtime-path
         racket/string
         (submod "../lang/tal.rkt" parse-impl)
         "../core/tal-builtins.rkt"
         "../core/tal-html-parse.rkt"
         "../core/tal-metal.rkt"
         "../core/shop-render.rkt")

(define-runtime-path shop-templates-dir "../adapters/browser/web/templates/shop")
(define-runtime-path workgroups-css-path "../adapters/browser/web/styles/workgroups.css")

(define HTML-ABS-RE
  #px"(?:src|href|action|poster)\\s*=\\s*[\"']/(?!/)[^\"']*[\"']")

(define (assert-clean-zero-js! html label)
  (define lc (string-downcase html))
  (check-true (string-prefix? lc "<!doctype html>")
              (format "~a must start with <!doctype html>" label))
  (check-false (string-contains? lc "<script")
               (format "~a must contain zero <script> tags" label))
  (check-false (regexp-match? #px"<[^>]*\\son[a-z]+\\s*=" lc)
               (format "~a must contain zero inline on* event handlers" label))
  (check-false (regexp-match? #px"\\btal:[a-z-]+" lc)
               (format "~a must strip all tal:* attributes" label))
  (check-false (regexp-match? #px"\\bmetal:[a-z-]+" lc)
               (format "~a must strip all metal:* attributes" label))
  (check-false (string-contains? html "${")
               (format "~a must not contain unexpanded ${...} TALES interpolation" label)))

(define (base-relative-site)
  (hasheq 'brandTitle "NextStar For Workgroups 3.11 (NSFW)"
          'subtitle "Zero-JS industrial catalog"
          'deploySurface "web"
          'productCount 1024
          'collectionCount 12
          'cartCount 2
          'user #f
          'accountLabel "Operator Sign In"
          'homeHref "./index.html"
          'orderHref "./order.html"
          'orderHistoryHref "./order-history.html"
          'wishlistHref "./wishlist.html"
          'accountHref "./account.html"
          'analyticsHref "./analytics.html"
          'architectureHref "./architecture.html"
          'searchAction "./search.html"
          'themeAction "./theme"
          'wishlistToggleAction "./wishlist/toggle"
          'checkoutAction "./checkout"
          'cartClearAction "./cart/clear"
          'signOutAction "./account/signout"
          'signInAction "./account/signin"
          'signUpAction "./account/signup"
          'passkeyHref "./passkeys"
          'nav (list (hasheq 'href "./products/tools.html" 'name "Tools" 'count 42))))

(test-case "compile-time shop-tal-templates and shop-inline-css match disk sources with zero scripts"
  (check-true (string? shop-inline-css))
  (check-true (string-contains? shop-inline-css ".wfw-shell"))
  (check-true (string-contains? shop-inline-css ".wfw-splash"))
  (check-equal? shop-inline-css (file->string workgroups-css-path))

  (for ([fname (in-list '("shell.html"
                          "catalog.html"
                          "product.html"
                          "order.html"
                          "wishlist.html"
                          "account.html"
                          "architecture.html"))])
    (define disk-html (file->string (build-path shop-templates-dir fname)))
    (define expected-sxml (parse-tal-html-string->sxml disk-html #t))
    (check-equal? (hash-ref shop-tal-templates fname #f) expected-sxml
                  (format "~a SXML literal must match compile-time parse" fname))
    (check-false (string-contains? (string-downcase disk-html) "<script")
                 (format "~a source must not contain <script>" fname)))

  (define shell-html-str (sxml->html-string shop-shell-sxml))
  (check-true (string-contains? shell-html-str "metal:define-macro=\"page\""))
  (check-true (string-contains? shell-html-str "metal:define-slot=\"main\""))
  (check-true (string-contains? shell-html-str "metal:define-slot=\"footer-extra\""))
  (check-true (string-contains? shell-html-str "tal:content=\"site/inlineCss\""))
  (check-true (string-contains? shell-html-str "class=\"wfw-sidebar-list\""))
  (check-true (string-contains? shell-html-str "tal:repeat=\"col site/nav\"")))

(test-case "render-shop-tal-page renders all 7 templates, SVG mark, inline CSS, and short/full names"
  (define site (base-relative-site))
  (define prod
    (hasheq 'name "Canvas Tool Bag"
            'slug "canvas-tool-bag"
            'price "$24.50"
            'description "Heavy-duty bag."
            'image "./assets/nsfw/img/bag.webp"
            'href "./products/tools/canvas-tool-bag.html"
            'addAction "./cart/add/canvas-tool-bag"
            'wishlistAction "./wishlist/toggle/canvas-tool-bag"
            'wishlistLabel "Save to Workgroup List"
            'hasRelated #t
            'related (list (hasheq 'name "Torque Wrench"
                                   'price "$49.00"
                                   'description "Calibrated."
                                   'image "./assets/nsfw/img/wrench.webp"
                                   'href "./products/tools/torque-wrench.html"
                                   'addAction "./cart/add/torque-wrench"))
            'prevHref "./products/tools/prev.html"
            'prevName "Prev"
            'nextHref "./products/tools/next.html"
            'nextName "Next"))

  (define cases
    (list
     (list "shell"
           (hasheq 'site site
                   'page (hasheq 'title "Shell"
                                 'currentPath "./index.html"
                                 'splashResetAction "./splash/reset")))
     (list "catalog.html"
           (hasheq 'site site
                   'page (hasheq 'title "Catalog"
                                 'heading "Catalog"
                                 'currentPath "./index.html"
                                 'splashResetAction "./splash/reset"
                                 'isHome #t
                                 'hasCrumbs #t
                                 'crumbs (list (hasheq 'name "Home" 'href "./index.html"))
                                 'hasSortLinks #t
                                 'sortLinks (list (hasheq 'href "./index.html?sort=featured"
                                                          'label "Featured"
                                                          'active "page"))
                                 'hasSections #t
                                 'sections (list (hasheq 'name "Tools"
                                                         'href "./products/tools.html"
                                                         'countLabel "1 item"
                                                         'tiles (list (hasheq 'name "Hand Tools"
                                                                              'href "./products/hand-tools.html"
                                                                              'meta "42 SKUs"
                                                                              'image "./assets/nsfw/img/tools.webp"))))
                                 'hasProducts #t
                                 'products (list prod)
                                 'hasPager #t
                                 'prevPageHref "./index.html?page=1"
                                 'pageLabel "Page 1 of 2"
                                 'nextPageHref "./index.html?page=2")))
     (list 'product
           (hasheq 'site site
                   'page (hasheq 'title "Canvas Tool Bag"
                                 'currentPath "./products/tools/canvas-tool-bag.html"
                                 'splashResetAction "./splash/reset"
                                 'canWishlist #t
                                 'crumbs (list (hasheq 'name "Catalog" 'href "./index.html"))
                                 'product prod)))
     (list "order.html"
           (hasheq 'site site
                   'page (hasheq 'title "Requisition"
                                 'heading "Requisition Cart"
                                 'currentPath "./order.html"
                                 'splashResetAction "./splash/reset"
                                 'isHistory #f
                                 'canCheckout #t
                                 'hasCart #t
                                 'cartTotalPrice "$24.50"
                                 'cart (list (hasheq 'name "Canvas Tool Bag"
                                                     'slug "canvas-tool-bag"
                                                     'description "Heavy-duty bag."
                                                     'image "./assets/nsfw/img/bag.webp"
                                                     'href "./products/tools/canvas-tool-bag.html"
                                                     'unitPrice "$24.50"
                                                     'quantity 1
                                                     'lineTotal "$24.50"
                                                     'decreaseAction "./cart/decrease/canvas-tool-bag"
                                                     'increaseAction "./cart/increase/canvas-tool-bag"
                                                     'removeAction "./cart/remove/canvas-tool-bag")))))
     (list "wishlist"
           (hasheq 'site site
                   'page (hasheq 'title "Saved Lists"
                                 'currentPath "./wishlist.html"
                                 'splashResetAction "./splash/reset"
                                 'canWishlist #t
                                 'hasWishlist #t
                                 'wishlistItems (list (hasheq 'name "Canvas Tool Bag"
                                                              'slug "canvas-tool-bag"
                                                              'description "Heavy-duty bag."
                                                              'price "$24.50"
                                                              'image "./assets/nsfw/img/bag.webp"
                                                              'href "./products/tools/canvas-tool-bag.html"
                                                              'addAction "./cart/add/canvas-tool-bag"
                                                              'toggleAction "./wishlist/toggle/canvas-tool-bag")))))
     (list "account.html"
           (hasheq 'site site
                   'page (hasheq 'title "Account"
                                 'currentPath "./account.html"
                                 'returnTo "./account.html"
                                 'splashResetAction "./splash/reset"
                                 'hidePasswordForms #f)))
     (list "architecture.html"
           (hasheq 'site site
                   'page (hasheq 'title "Architecture"
                                 'heading "Architecture & Telemetry"
                                 'currentPath "./architecture.html"
                                 'splashResetAction "./splash/reset"
                                 'hasBenchRows #t
                                 'benchRows (list (hasheq 'store "NSFW-LSL"
                                                          'arch "SSR Zero JS"
                                                          'clientJs "0 B"
                                                          'p50 "0.19 ms"
                                                          'rss "67.5 MB"
                                                          'rps "4,873 rps*"))
                                 'metrics (hasheq 'requests "100"
                                                  'hitRate "99%"
                                                  'latencySummary "0.19 / 0.42 ms")
                                 'spec (hasheq 'title "NextStar"
                                               'subtitle "Supply"
                                               'deploySurface "web"
                                               'kindsSummary "Page"
                                               'ruleCount "4"
                                               'sections (list (hasheq 'name "Catalog"
                                                                       'route "./index.html"
                                                                       'layout "grid")))
                                 'hasNotices #t
                                 'notices (list (hasheq 'title "Policy"
                                                        'bodyHtml "<p>Zero JS</p>")))))))

  (for ([entry (in-list cases)])
    (define name (car entry))
    (define ctx (cadr entry))
    (define html (render-shop-tal-page name ctx))
    (assert-clean-zero-js! html (format "~a" name))
    (check-true (string-contains? html "<style>") (format "~a must render inline <style>" name))
    (check-true (string-contains? html ".wfw-shell") (format "~a must embed workgroups CSS" name))
    (check-true (string-contains? html "<svg class=\"wfw-brand-mark\"")
                (format "~a must render inline 1979 IBM Waterline SVG mark" name))
    (check-true (string-contains? html "<path d=")
                (format "~a must preserve SVG path geometry" name))
    (check-false (regexp-match? #px"<svg[\\s\\S]*?<style" (string-downcase html))
                 (format "~a SVG mark must not contain nested <style>" name))
    (check-false (regexp-match? HTML-ABS-RE html)
                 (format "~a with relative URLs must contain zero root-absolute assets: ~a"
                         name
                         (regexp-match HTML-ABS-RE html))))

  (check-exn exn:fail:contract?
             (lambda () (render-shop-tal-page "nonexistent.html" (hash)))))

(test-case "Splash screen renders when page/showSplash is #t and Reset Intro renders when #f"
  (define splash-on
    (render-shop-tal-page
     "catalog"
     (hasheq 'page (hasheq 'title "Home"
                           'currentPath "/shop"
                           'showSplash #t
                           'splashBenchHref "/shop/analytics"
                           'splashDismissAction "/shop/splash/dismiss"
                           'splashResetAction "/shop/splash/reset"))))
  (assert-clean-zero-js! splash-on "splash-on")
  (check-true (string-contains? splash-on "class=\"wfw-panel wfw-splash\""))
  (check-true (string-contains? splash-on "NextStar For Workgroups 3.11"))
  (check-true (string-contains? splash-on "data-faster-go"))
  (check-true (string-contains? splash-on "datastar-js"))
  (check-true (string-contains? splash-on "Remix 3"))
  (check-true (string-contains? splash-on "1-vCPU ARM64 Docker harness"))
  (check-true (string-contains? splash-on "href=\"/shop/analytics\""))
  (check-true (string-contains? splash-on "href=\"https://open-letter-web-devs.stardustdb.com/\""))
  (check-true (string-contains? splash-on "href=\"https://github.com/e12e/leisure-suit-laravel\""))
  (check-true (string-contains? splash-on "action=\"/shop/splash/dismiss\""))
  (check-true (string-contains? splash-on "Dismiss Intro"))
  (check-false (string-contains? splash-on "Reset Intro"))

  (define splash-off
    (render-shop-tal-page
     "catalog"
     (hasheq 'page (hasheq 'title "Home"
                           'currentPath "/shop"
                           'showSplash #f
                           'splashResetAction "/shop/splash/reset"))))
  (assert-clean-zero-js! splash-off "splash-off")
  (check-true (string-contains? splash-off "0 SKUs"))
  (check-true (string-contains? splash-off "Requisition (0)"))
  (check-true (string-contains? splash-off "Route /shop · Deploy web"))
  (check-false (string-contains? splash-off "class=\"wfw-panel wfw-splash\""))
  (check-false (string-contains? splash-off "Dismiss Intro"))
  (check-true (string-contains? splash-off "action=\"/shop/splash/reset\""))
  (check-true (string-contains? splash-off "Reset Intro"))

  (define default-shell
    (render-shop-tal-page "shell" (hasheq 'page (hasheq 'title "Default"))))
  (assert-clean-zero-js! default-shell "default-shell")
  (check-true (string-contains? default-shell "0 SKUs"))
  (check-true (string-contains? default-shell "Requisition (0)"))
  (check-true (string-contains? default-shell "Route / · Deploy web")))

(test-case "order.html WAF delta guard and canCheckout / canViewOrders logic"
  (define order-no-delta
    (render-shop-tal-page
     "order"
     (hasheq 'site (hasheq 'user #f)
             'page (hasheq 'title "Cart"
                           'isHistory #f
                           'canCheckout #t
                           'hasCart #t
                           'cartTotalPrice "$10.00"
                           'cart (list (hasheq 'name "Bolt"
                                               'slug "bolt"
                                               'unitPrice "$10.00"
                                               'quantity 1
                                               'lineTotal "$10.00"
                                               'href "/order"
                                               'decreaseAction "/cart/decrease/bolt"
                                               'increaseAction "/cart/increase/bolt"
                                               'removeAction "/cart/remove/bolt"))))))
  (check-false (string-contains? order-no-delta "name=\"delta\""))
  (check-true (string-contains? order-no-delta "Submit Purchase Order"))
  (check-false (string-contains? order-no-delta "Sign In to Place Purchase Order"))

  (define order-with-delta
    (render-shop-tal-page
     "order"
     (hasheq 'site (hasheq 'user #f)
             'page (hasheq 'title "Cart"
                           'isHistory #f
                           'canCheckout #f
                           'hasCart #t
                           'cartTotalPrice "$10.00"
                           'cart (list (hasheq 'name "Bolt"
                                               'slug "bolt"
                                               'unitPrice "$10.00"
                                               'quantity 1
                                               'lineTotal "$10.00"
                                               'href "/order"
                                               'deltaValue "-1"
                                               'decreaseAction "/shop/cart/update/bolt"
                                               'increaseAction "/shop/cart/update/bolt"
                                               'removeAction "/shop/cart/remove/bolt"))))))
  (check-true (string-contains? order-with-delta "name=\"delta\""))
  (check-false (string-contains? order-with-delta "Submit Purchase Order"))
  (check-true (string-contains? order-with-delta "Sign In to Place Purchase Order"))

  (define history-guest
    (render-shop-tal-page
     "order"
     (hasheq 'site (hasheq 'user #f)
             'page (hasheq 'title "Ledger"
                           'isHistory #t
                           'canViewOrders #t
                           'hasOrders #t
                           'orders (list (hasheq 'poNumber "PO-123"
                                                 'totalPrice "$10.00"
                                                 'costCenter "OPS"
                                                 'createdLabel "2026-12-31"
                                                 'items (list (hasheq 'name "Bolt"
                                                                      'href "/shop/products/fasteners/bolt"
                                                                      'quantity 1
                                                                      'unitPrice "$10.00"
                                                                      'lineTotal "$10.00"))))))))
  (check-true (string-contains? history-guest "PO-123"))
  (check-false (string-contains? history-guest "Sign in as a workgroup operator")))

(test-case "account.html hidePasswordForms toggles password grid vs edge account mode"
  (define nsfw-acct
    (render-shop-tal-page
     "account"
     (hasheq 'site (hasheq 'user #f)
             'page (hasheq 'title "Account"))))
  (check-true (string-contains? nsfw-acct "Operator Sign In"))
  (check-true (string-contains? nsfw-acct "Provision Workgroup Operator"))
  (check-false (string-contains? nsfw-acct "Save Workgroup Defaults"))

  (define edge-acct
    (render-shop-tal-page
     "account"
     (hasheq 'site (hasheq 'user #f 'passkeyHref "/?mode=auth")
             'page (hasheq 'title "Account"
                           'currentPath "/shop/account"
                           'hidePasswordForms #t
                           'edgeAccountMode #t
                           'accountUpdateAction "/shop/account/update"
                           'costCenter "ENG-42"))))
  (check-false (string-contains? edge-acct "Provision Workgroup Operator"))
  (check-false (string-contains? edge-acct "name=\"password\""))
  (check-true (string-contains? edge-acct "Save Workgroup Defaults"))
  (check-true (string-contains? edge-acct "Manage Passkey Session")))

(test-case "HTML escaping and XSS guards protect untrusted context values"
  (define caller-ctx
    (hasheq 'site (hasheq 'brandTitle "<script>alert(1)</script> & Co")
            'page (hasheq 'title "XSS <Test>"
                          'heading "Heading & \"Quotes\""
                          'currentPath "/shop"
                          'isHome #f
                          'hasProducts #t
                          'products (list (hasheq 'name "<img onerror=alert(1)>"
                                                  'slug "xss-item"
                                                  'price "$1.00"
                                                  'href "javascript:alert(1)"
                                                  'addAction "javascript:evil()")))
            'notices (list)))
  (define html (render-shop-tal-page "catalog" caller-ctx))
  (assert-clean-zero-js! html "xss-catalog")
  (check-true (string-contains? html "&lt;script&gt;alert(1)&lt;/script&gt; &amp; Co"))
  (check-true (string-contains? html "&lt;img onerror=alert(1)&gt;"))
  (check-true (string-contains? html "href=\"#blocked\""))
  (check-true (string-contains? html "action=\"#blocked\""))
  (check-false (string-contains? (string-downcase html) "javascript:"))
  (check-false (hash-has-key? (hash-ref caller-ctx 'site) 'inlineCss)
               "render-shop-tal-page must not mutate caller context"))
