#lang racket/base

(require rackunit
         db
         net/url
         racket/file
         racket/path
         racket/promise
         racket/runtime-path
         racket/string
         racket/system
         setup/dirs
         web-server/http
         (submod "../lang/tal.rkt" parse-impl)
         "../core/tal-html-parse.rkt"
         "../core/tal-metal.rkt"
         "../core/tal-context.rkt"
         "../core/tal-builtins.rkt"
         "../core/tal-render.rkt"
         "../core/format.rkt"
         "../core/world.rkt"
         (only-in "../examples/corporate-wiki.lsl" [world-spec corp-wiki-spec])
         "../adapters/server/db.rkt"
         "../adapters/server/http.rkt"
         "../adapters/cli/artisan.rkt")

(define-runtime-path templates-dir "../adapters/browser/web/templates")
(define-runtime-path lang-tal-path "../lang/tal.rkt")

(define (make-http-get path-str [headers '()])
  (make-request #"GET"
                (string->url path-str)
                headers
                (delay '())
                #f
                "127.0.0.1"
                8080
                "127.0.0.1"))

(define (http-resp-text resp)
  (define out (open-output-bytes))
  ((response-output resp) out)
  (bytes->string/utf-8 (get-output-bytes out)))

(test-case "core/tal-html-parse.rkt matches html-parsing compile-time SXML on all built-in templates and edge cases"
  (for ([fname (in-list '("corporate-shell.html" "corporate-page.html" "wiki-handbook.html"))])
    (define raw-html (file->string (build-path templates-dir fname)))
    (define sxml-community (parse-tal-html-string->sxml raw-html))
    (define sxml-runtime (parse-html->sxml raw-html))
    (define rendered-community (sxml->html-string sxml-community))
    (define rendered-runtime (sxml->html-string sxml-runtime))
    (check-equal? (hash-ref builtin-tal-templates fname #f) sxml-community)
    (if (string=? fname "corporate-shell.html")
        (begin
          (check-true (string-contains? rendered-runtime "<footer class=\"site-footer\">")
                      (format "~a runtime parse must preserve footer" fname))
          (check-true (string-contains? rendered-community "<footer class=\"site-footer\">")
                      (format "~a community parse must preserve footer" fname)))
        (begin
          (check-true (string-contains? rendered-runtime "metal:fill-slot=\"main\"")
                      (format "~a runtime parse must preserve fill-slot" fname))
          (check-true (string-contains? rendered-community "metal:fill-slot=\"main\"")
                      (format "~a community parse must preserve fill-slot" fname))))
    (check-false (string-contains? (string-downcase rendered-runtime) "<script")
                 (format "~a must contain zero <script> tags" fname)))

  (define edge-html
    "<!doctype html><html><body><input disabled checked type=\"checkbox\"><p>Tom &amp; Jerry</p><script>alert(1)</script></body></html>")
  (define parsed-edge (parse-html->sxml edge-html))
  (define rendered-edge (sxml->html-string parsed-edge))
  (check-true (string-contains? rendered-edge "disabled"))
  (check-true (string-contains? rendered-edge "checked"))
  (check-false (string-contains? (string-downcase rendered-edge) "<script")))

(test-case "#lang lsl/tal reader compiles programmatic template modules to pure SXML"
  (define tmp-dir (make-temporary-directory "lsl-tal-mod-~a"))
  (dynamic-wind
    void
    (lambda ()
      (define mod-path (build-path tmp-dir "sample-tal.rkt"))
      (call-with-output-file mod-path
        #:exists 'replace
        (lambda (p)
          (display
           "#lang lsl/tal\n<!doctype html><html><body><h1 tal:content=\"page/title\">Mock</h1></body></html>\n"
           p)))
      (define tmpl-sxml (dynamic-require mod-path 'template-sxml))
      (define out (sxml->html-string
                   (render-tal-metal-sxml tmpl-sxml (hasheq 'page (hasheq 'title "Compiled TAL")))))
      (check-true (string-contains? out "<h1>Compiled TAL</h1>"))
      (check-false (string-contains? out "tal:content")))
    (lambda ()
      (delete-directory/files tmp-dir))))

(test-case "METAL macro expansion, strict TAL precedence, TALES evaluation, and XSS guards"
  (define rendered
    (sxml->html-string
     (render-tal-metal-sxml
      (hash-ref builtin-tal-templates "wiki-handbook.html")
      (hasheq 'site (hasheq 'title "Northwind"
                            'subtitle "Handbook"
                            'footerNote "Public docs"
                            'homeHref "/index.html")
              'nav (hasheq 'primary (list (hasheq 'label "Home" 'href "/index.html" 'ariaCurrent "page"))
                           'sections (list (hasheq 'label "Architecture"
                                                   'items (list (hasheq 'title "Topology"
                                                                        'href "/p/topology"
                                                                        'ariaCurrent #f)))))
              'page (hasheq 'docTitle "Topology — Northwind"
                            'title "Topology"
                            'sectionName "Architecture"
                            'bodyHtml "<p onclick=\"alert(1)\">Verified HTML</p><script>evil()</script><a href=\"javascript:void(0)\">bad</a>"
                            'versionLabel "v2"
                            'updatedLabel "Updated 2026-12-09"
                            'showSearch #t
                            'hasCards #f
                            'cards '()
                            'hasBacklinks #f
                            'backlinks '()
                            'hasToc #t
                            'toc (list (hasheq 'level 2 'anchor "overview" 'text "Overview"))
                            'hasRevisions #t
                            'revisionCount 1
                            'revisions (list (hasheq 'versionLabel "v2" 'summary "Updated" 'timestamp "2026-12-09")))
              'xfa (hasheq 'signIn "/?mode=wizard" 'edit "" 'sponsor "" 'sponsorLabel ""))
      #:templates-sxml builtin-tal-templates)))
  (check-true (string-contains? rendered "<h1>Topology</h1>"))
  (check-true (string-contains? rendered "<span class=\"version-pill\">v2</span>"))
  (check-true (string-contains? rendered "Author Sign In"))
  (check-false (string-contains? rendered "tal:"))
  (check-false (string-contains? rendered "metal:"))
  (check-false (string-contains? (string-downcase rendered) "<script"))
  (check-false (string-contains? (string-downcase rendered) "onclick"))
  (check-false (string-contains? (string-downcase rendered) "javascript:"))
  (check-true (string-contains? rendered "href=\"#blocked\""))

  (check-false (evaluate-tales "__proto__/polluted" (hash)))
  (check-equal? (evaluate-tales "string:Rev ${n}" (hasheq 'n 4)) "Rev 4")
  (check-equal? (evaluate-tales "missing | fallback" (hasheq 'fallback "Okay")) "Okay"))

(test-case "core/format.rkt markdown->html and compute-backlinks work consistently with core/tal-context.rkt"
  (define rec-a (hasheq 'id "overview" 'kind "WikiPage" 'name "Overview" 'roomId "home"
                        'properties (hasheq 'slug "overview" 'title "Overview" 'body "# Overview\n\nSee [[Deployment]].")))
  (define rec-b (hasheq 'id "deployment" 'kind "WikiPage" 'name "Deployment" 'roomId "arch"
                        'properties (hasheq 'slug "deployment" 'title "Deployment" 'body "## Nodes\n\nRuns cleanly.")))
  (define html-a (markdown->html "# Overview\n\nSee [[Deployment]]." (list rec-a rec-b)))
  (check-true (string-contains? html-a "<h1 id=\"overview\">Overview</h1>"))
  (check-true (string-contains? html-a "href=\"#wiki/deployment\""))
  (define backlinks (compute-backlinks (list rec-a rec-b)))
  (check-true (pair? (hash-ref backlinks 'deployment (hash-ref backlinks "deployment" '()))))

  (define ctx-built
    (build-tal-context
     (hasheq 'title "Northwind"
             'baseSitePath "/u/nw/docs"
             'things (list rec-a rec-b)
             'allThings (list rec-a rec-b)
             'routes (list (hasheq 'id "home" 'name "Home" 'route "/" 'layout "landing")
                           (hasheq 'id "arch" 'name "Architecture" 'route "/arch" 'layout "sidebar-toc"))
             'record rec-b
             'revisions (list (hasheq 'version 1 'summary "Init" 'timestamp "2026-12-09"))
             'staticMode #f
             'isHome #f)))
  (check-equal? (hash-ref ctx-built 'layoutName) "sidebar-toc")
  (define page (hash-ref (hash-ref ctx-built 'context) 'page))
  (check-equal? (hash-ref page 'versionLabel) "v1")
  (check-true (hash-ref page 'hasBacklinks)))

(test-case "Native Racket HTTP server and artisan render:site produce TAL/METAL HTML5"
  (define tmp-dir (make-temporary-directory "lsl-native-ssr-~a"))
  (dynamic-wind
    void
    (lambda ()
      (define conn (open-world-db ":memory:" corp-wiki-spec))
      (dynamic-wind
        void
        (lambda ()
          (migrate-world-db! conn corp-wiki-spec #:fresh? #t)
          (save-world-state! conn (make-initial-state corp-wiki-spec))
          (define handler (make-lsl-handler corp-wiki-spec conn))
          (define home-resp (handler (make-http-get "/?format=html")))
          (check-equal? (response-code home-resp) 200)
          (define home-body (http-resp-text home-resp))
          (check-true (string-contains? home-body "Northwind Engineering Handbook"))
          (check-true (string-contains? home-body "class=\"handbook-shell\""))
          (define page-resp (handler (make-http-get "/p/overview")))
          (check-equal? (response-code page-resp) 200)
          (define page-body (http-resp-text page-resp))
          (check-true (string-contains? page-body "href=\"/p/runtime-topology\"")))
        (lambda ()
          (disconnect conn)))

      (define out-dir (build-path tmp-dir "site-out"))
      (define out-str (open-output-string))
      (define err-str (open-output-string))
      (define code (run-artisan (list "render:site" "--out" (path->string out-dir))
                                #:spec corp-wiki-spec
                                #:out out-str
                                #:err err-str))
      (check-equal? code 0 (get-output-string err-str))
      (check-true (file-exists? (build-path out-dir "index.html")))
      (check-true (file-exists? (build-path out-dir "p" "overview.html")))
      (check-true (string-contains? (file->string (build-path out-dir "p" "overview.html"))
                                    "href=\"./runtime-topology.html\"")))
    (lambda ()
      (delete-directory/files tmp-dir))))

(test-case "core/tal-render.rkt renders generic builtin-tal-templates via render-tal-page"
  (check-equal? (hash-count builtin-tal-templates) 3)
  (define page-html
    (render-tal-page
     "corporate-page"
     (hasheq 'site (hasheq 'title "Northwind" 'subtitle "Engineering" 'homeHref "./index.html")
             'nav (hasheq 'primary '() 'sections '())
             'page (hasheq 'docTitle "Home — Northwind"
                           'title "Home"
                           'bodyHtml "<p>Built cleanly.</p>"
                           'showSearch #f
                           'hasCards #f
                           'cards '())
             'xfa (hasheq 'signIn "" 'edit "" 'sponsor "" 'sponsorLabel ""))))
  (check-true (string-prefix? (string-downcase page-html) "<!doctype html>"))
  (check-true (string-contains? page-html "<p>Built cleanly.</p>"))
  (check-false (string-contains? (string-downcase page-html) "<script")))

(test-case "define-tal-template registers external HTML file with compiler/cm-accomplice"
  (define tmp-dir (make-temporary-file "lsl-tal-dep-~a" 'directory))
  (define raco-exe
    (let ([bin-dir (find-console-bin-dir)])
      (or (and bin-dir
               (let ([cand (build-path bin-dir "raco")])
                 (and (file-exists? cand) cand)))
          (find-executable-path "raco")
          (error 'test-tal-metal "Could not locate raco executable"))))
  (define racket-exe
    (let ([exec-p (find-system-path 'exec-file)])
      (or (and (absolute-path? exec-p) (file-exists? exec-p) exec-p)
          (let ([bin-dir (find-console-bin-dir)])
            (and bin-dir
                 (let ([cand (build-path bin-dir "racket")])
                   (and (file-exists? cand) cand))))
          (find-executable-path "racket")
          (error 'test-tal-metal "Could not locate racket executable"))))
  (dynamic-wind
    (lambda () (void))
    (lambda ()
      (define tpl-file (build-path tmp-dir "sample.html"))
      (define mod-file (build-path tmp-dir "consumer.rkt"))
      (define dep-file (build-path tmp-dir "compiled" "consumer_rkt.dep"))
      (display-to-file "<!doctype html><html><body><p>VERSION_ONE</p></body></html>" tpl-file #:exists 'replace)
      (display-to-file
       (format "#lang racket/base\n(require (file ~s))\n(provide tpl-sxml)\n(define-tal-template tpl-sxml \"sample.html\")\n"
               (path->string (simplify-path (path->complete-path lang-tal-path))))
       mod-file
       #:exists 'replace)
      (check-true (system* raco-exe "make" (path->string mod-file)))
      (check-true (file-exists? dep-file))
      (define dep-text (file->string dep-file))
      (check-true (string-contains? dep-text "sample.html")
                  (format "Expected consumer_rkt.dep to record sample.html, got: ~a" dep-text))

      (define read-out1 (open-output-string))
      (parameterize ([current-output-port read-out1])
        (check-true
         (system* racket-exe
                  "-e"
                  (format "(require (file ~s)) (display (format \"~a\" tpl-sxml))"
                          (path->string mod-file)
                          "~s"))))
      (check-true (string-contains? (get-output-string read-out1) "VERSION_ONE"))

      (sleep 1.1)
      (display-to-file "<!doctype html><html><body><p>VERSION_TWO</p></body></html>" tpl-file #:exists 'replace)
      (check-true (system* raco-exe "make" (path->string mod-file)))

      (define read-out2 (open-output-string))
      (parameterize ([current-output-port read-out2])
        (check-true
         (system* racket-exe
                  "-e"
                  (format "(require (file ~s)) (display (format \"~a\" tpl-sxml))"
                          (path->string mod-file)
                          "~s"))))
      (check-true (string-contains? (get-output-string read-out2) "VERSION_TWO")))
    (lambda ()
      (delete-directory/files tmp-dir))))
