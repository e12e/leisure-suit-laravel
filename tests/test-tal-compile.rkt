#lang racket/base

(require rackunit
         racket/port
         racket/string
         "../lang/tal.rkt"
         "../lang/tal-compile.rkt"
         "../core/tal-builtins.rkt"
         "../core/tal-html-parse.rkt"
         "../core/tal-metal.rkt"
         "../packs/shop/templates.rkt")

(define-tal-templates-from-dir packed-shop-from-dir
  "../packs/shop/templates")

(define-css-bundle bundled-shop-css
  "../packs/shop/styles/workgroups.css")

(define-tal-bytes-renderer macro-builtin-bytes-renderer
  builtin-tal-templates)

(test-case "lang/tal.rkt Phase-1 macros define-tal-templates-from-dir and define-css-bundle"
  (check-equal? (sort (hash-keys packed-shop-from-dir) string<?)
                (sort (hash-keys shop-tal-templates) string<?))
  (check-equal? (hash-ref packed-shop-from-dir "shell.html") shop-shell-sxml)
  (check-equal? bundled-shop-css shop-inline-css))

(test-case "compile-path-expr and compile-tales-expr evaluate paths, strings, alternatives, and security guards"
  (define p-ok (compile-path-expr "site/items/1/name"))
  (define env
    (cons '()
          (hasheq 'site (hasheq 'items (list (hasheq 'name "Zero") (hasheq 'name "One"))
                                'vec (vector "a" "b" "c")))))
  (let-values ([(ex? v) (p-ok env)])
    (check-true ex?)
    (check-equal? v "One"))

  (let-values ([(ex? v) ((compile-path-expr "site/vec/length") env)])
    (check-true ex?)
    (check-equal? v 3))

  (for ([bad-path '("site/__proto__/x" "constructor" "a/prototype/b")])
    (let-values ([(ex? _v) ((compile-path-expr bad-path) env)])
      (check-false ex?)))

  (for ([bad-expr '("python:1+1" "js:alert(1)" "nocall:foo")])
    (check-exn exn:fail? (lambda () (compile-tales-expr bad-expr))))

  (let-values ([(ex? v) ((compile-tales-expr "missing | site/vec/0 | 'fallback'") env)])
    (check-true ex?)
    (check-equal? v "a"))

  (let-values ([(ex? v) ((compile-tales-expr "string:Item=${site/items/0/name} $$ok") env)])
    (check-true ex?)
    (check-equal? v "Item=Zero $ok"))

  (let-values ([(ex? v) ((compile-tales-expr "not:missing") env)])
    (check-true ex?)
    (check-true v))

  (let-values ([(ex? v) ((compile-tales-expr "exists:site/vec/2") env)])
    (check-true ex?)
    (check-true v)))

(test-case "fold-static-shell-sxml folds inline CSS and default/custom nav selectors"
  (define shop-nav (list (hasheq 'name "Fasteners & Bolts" 'href "/fasteners" 'count "42")))
  (define folded-shop
    (fold-static-shell-sxml shop-shell-sxml "body{margin:0}" shop-nav))
  (define shop-html (sxml->html-string folded-shop))
  (check-true (string-contains? shop-html "<style>body{margin:0}</style>"))
  (check-true (string-contains? shop-html "Fasteners &amp; Bolts"))
  (check-false (string-contains? shop-html "tal:repeat=\"col site/nav\""))
  (check-false (string-contains? shop-html "tal:content=\"site/inlineCss\""))

  ;; Custom #:nav-selector folds corporate-shell.html <nav class="site-nav">
  (define corp-nav
    (hasheq 'primary (list (hasheq 'label "Overview" 'href "./index.html" 'ariaCurrent "page")
                           (hasheq 'label "Runbooks" 'href "./p/runbooks.html" 'ariaCurrent #f))))
  (define folded-corp
    (fold-static-shell-sxml
     corporate-shell-sxml
     #f
     corp-nav
     #:nav-selector (lambda (tag attrs)
                      (and (eq? tag 'nav)
                           (let ([hit (assq 'class attrs)])
                             (and hit (equal? (cadr hit) "site-nav")))))))
  (define corp-html (sxml->html-string folded-corp))
  (check-true (string-contains? corp-html "href=\"./p/runbooks.html\""))
  (check-true (string-contains? corp-html "aria-current=\"page\""))
  (check-false (string-contains? corp-html "tal:repeat=\"item nav/primary\"")))

(test-case "compile-tal-sxml->bytes-writer writes directly to output-port with full TAL parity"
  (define tmpl-sxml
    (parse-html->sxml
     (string-append
      "<!doctype html><html><body>"
      "<ul tal:define=\"prefix string:Row\">"
      "<tal:block tal:repeat=\"item items\" tal:omit-tag=\"\">"
      "<li tal:condition=\"item/show\" "
      "tal:attributes=\"class string:row-${repeat/item/number}; data-even repeat/item/even\">"
      "<a href=\"/\" tal:attributes=\"href item/href\" tal:content=\"string:${prefix}: ${item/label}\">Mock</a>"
      "<span tal:omit-tag=\"item/omit\" tal:content=\"structure item/badge\"></span>"
      "</li>"
      "</tal:block>"
      "</ul>"
      "<p tal:replace=\"replaceMe\">Default</p>"
      "<br tal:attributes=\"data-flag hasFlag\" />"
      "</body></html>")))
  (define ctx
    (hasheq 'items (list (hasheq 'show #t 'href "/ok" 'label "A & B" 'omit #t 'badge "<b>1</b>")
                         (hasheq 'show #f 'href "/skip" 'label "Skip" 'omit #f 'badge "")
                         (hasheq 'show #t 'href "javascript:alert(1)" 'label "Bad" 'omit #f 'badge "<script>x()</script><i>2</i>"))
            'replaceMe "Replaced <ok>"
            'hasFlag #t))
  (define writer (compile-tal-sxml->bytes-writer tmpl-sxml))
  (define out (open-output-bytes))
  (check-true (void? (writer ctx out)))
  (define got (bytes->string/utf-8 (get-output-bytes out)))
  (define expected (sxml->html-string (render-tal-metal-sxml tmpl-sxml ctx)))
  (check-equal? got expected)
  (check-true (string-contains? got "class=\"row-1\" data-even"))
  (check-true (string-contains? got "Row: A &amp; B</a><b>1</b>"))
  (check-true (string-contains? got "href=\"#blocked\""))
  (check-false (string-contains? got "Skip"))
  (check-false (string-contains? (string-downcase got) "<script"))
  (check-true (string-contains? got "Replaced &lt;ok&gt;"))
  (check-true (string-contains? got "<br data-flag>")))

(test-case "#:allow-scripts? strips scripts/XSS when #f and preserves scripts when #t"
  (define tmpl-sxml
    (parse-html->sxml
     "<!doctype html><html><head><script>console.log('static');</script></head><body><div metal:define-slot=\"extra\" tal:content=\"structure page/bodyHtml\" onclick=\"evil()\"></div><a tal:attributes=\"href page/url\">Link</a></body></html>"
     #:allow-scripts? #t))
  (define slot-html "<p>Slot</p><script>window.slotOk=1;</script><img src=\"x\" onerror=\"alert(1)\">")
  (define ctx
    (hasheq 'page (hasheq 'bodyHtml "<p>Body</p><script>window.bodyOk=1;</script><span onmouseover=\"x()\">hi</span>"
                          'url "javascript:alert(2)")))

  (define safe-render
    (make-tal-string-renderer (hash "p.html" tmpl-sxml)
                              #:slot-overrides (hash "extra" slot-html)
                              #:allow-scripts? #f))
  (define safe-out (safe-render "p.html" ctx))
  (check-false (string-contains? (string-downcase safe-out) "<script"))
  (check-false (string-contains? (string-downcase safe-out) "onclick"))
  (check-false (string-contains? (string-downcase safe-out) "onerror"))
  (check-false (string-contains? (string-downcase safe-out) "onmouseover"))
  (check-true (string-contains? safe-out "href=\"#blocked\""))

  (define slot-only-sxml
    (parse-html->sxml
     "<!doctype html><html><body><div metal:define-slot=\"extra\"><p>Default</p></div><div tal:content=\"structure page/bodyHtml\"></div></body></html>"
     #:allow-scripts? #t))
  (define script-render
    (make-tal-string-renderer (hash "s.html" slot-only-sxml)
                              #:slot-overrides (hash "extra" slot-html)
                              #:allow-scripts? #t))
  (define script-out (script-render "s.html" ctx))
  (check-true (string-contains? script-out "<script>window.slotOk=1;</script>"))
  (check-true (string-contains? script-out "<script>window.bodyOk=1;</script>"))
  (check-false (string-contains? (string-downcase script-out) "onerror"))
  (check-false (string-contains? (string-downcase script-out) "onmouseover"))

  ;; Static <script> element preserved when #:allow-scripts? #t
  (define raw-script-bytes
    ((compile-tal-sxml->bytes tmpl-sxml #:allow-scripts? #t) ctx))
  (define raw-script-str (bytes->string/utf-8 raw-script-bytes))
  (check-true (string-contains? raw-script-str "<script>console.log('static');</script>")))

(test-case "Generic non-shop templates (corporate-shell-sxml, wiki-handbook-sxml) match render-tal-metal-sxml byte-for-byte with slot overrides"
  (define nav-data
    (hasheq 'primary (list (hasheq 'label "Home" 'href "./index.html" 'ariaCurrent "page")
                           (hasheq 'label "Docs" 'href "./p/docs.html" 'ariaCurrent #f))
            'sections (list (hasheq 'label "Operations"
                                    'items (list (hasheq 'title "Topology"
                                                         'href "./p/topology.html"
                                                         'ariaCurrent "page"))))))
  (define corp-ctx
    (hasheq 'site (hasheq 'title "Northwind"
                          'subtitle "Engineering"
                          'footerNote "Internal"
                          'homeHref "./index.html"
                          'hideAudio #f)
            'nav nav-data
            'page (hasheq 'docTitle "Topology — Northwind"
                          'title "Topology"
                          'sectionName "Operations"
                          'bodyHtml "<p>All nodes green &amp; verified.</p><script>bad()</script>"
                          'versionLabel "v3"
                          'updatedLabel "Updated 2027-01-01"
                          'showSearch #t
                          'hasCards #t
                          'cards (list (hasheq 'roomId "ops"
                                               'titleLower "runbooks"
                                               'title "Runbooks"
                                               'href "./p/runbooks.html"
                                               'excerpt "On-call guides"))
                          'hasBacklinks #t
                          'backlinks (list (hasheq 'title "Overview" 'href "./p/overview.html"))
                          'hasToc #t
                          'toc (list (hasheq 'level 2 'anchor "top" 'text "Top"))
                          'hasRevisions #t
                          'revisionCount 1
                          'revisions (list (hasheq 'versionLabel "v3"
                                                   'summary "Release"
                                                   'timestamp "2027-01-01")))
            'xfa (hasheq 'edit "" 'signIn "./?mode=wizard" 'sponsor "" 'sponsorLabel "")))

  (define slot-overrides
    (hash "head-extra" "<meta name=\"generator\" content=\"lsl-tal-compile\">"
          "footer-extra" "<p class=\"custom-note\">Compiled Parity</p>"))

  (define bytes-renderer
    (make-tal-bytes-renderer builtin-tal-templates
                             #:slot-overrides slot-overrides
                             #:nav-items nav-data
                             #:nav-selector (lambda (tag attrs)
                                              (and (eq? tag 'nav)
                                                   (let ([hit (assq 'class attrs)])
                                                     (and hit (equal? (cadr hit) "site-nav")))))))
  (define str-renderer
    (make-tal-string-renderer builtin-tal-templates
                              #:slot-overrides slot-overrides
                              #:nav-items nav-data
                              #:nav-selector (lambda (tag attrs)
                                               (and (eq? tag 'nav)
                                                    (let ([hit (assq 'class attrs)])
                                                      (and hit (equal? (cadr hit) "site-nav")))))))

  (for ([tmpl-id '("corporate-shell.html" "corporate-page.html" "wiki-handbook.html")])
    (define expected
      (sxml->html-string
       (render-tal-metal-sxml (hash-ref builtin-tal-templates tmpl-id)
                              corp-ctx
                              #:templates-sxml builtin-tal-templates
                              #:slot-overrides slot-overrides)))
    (define got-bs (bytes->string/utf-8 (bytes-renderer tmpl-id corp-ctx)))
    (define got-str (str-renderer tmpl-id corp-ctx))
    (check-equal? got-bs expected (format "Bytes parity mismatch for ~a" tmpl-id))
    (check-equal? got-str expected (format "String parity mismatch for ~a" tmpl-id))
    (check-true (string-contains? got-str "content=\"lsl-tal-compile\""))
    (check-true (string-contains? got-str "Compiled Parity"))
    (check-false (string-contains? (string-downcase got-str) "<script")))

  ;; Short template name lookup & define-tal-bytes-renderer macro
  (define short-bs (macro-builtin-bytes-renderer "corporate-page" corp-ctx))
  (define full-bs (macro-builtin-bytes-renderer "corporate-page.html" corp-ctx))
  (check-equal? short-bs full-bs)
  (check-exn exn:fail? (lambda () (macro-builtin-bytes-renderer "no-such-template.html" corp-ctx))))
