#lang racket/base

(require json
         rackunit
         racket/file
         racket/path
         racket/runtime-path
         racket/string
         (submod "../lang/tal.rkt" parse-impl)
         "../core/tal-html-parse.rkt"
         "../core/world.rkt"
         "../packs/zengarden/templates.rkt"
         "../packs/zengarden/import.rkt"
         "../packs/zengarden/render.rkt")

(define-runtime-path zengarden-tpl-path "../packs/zengarden/templates/zengarden.html")
(define-runtime-path paper-ink-path "../packs/zengarden/examples/paper-ink.css")
(define-runtime-path terminal-amber-path "../packs/zengarden/examples/terminal-amber.css")

(define (assert-clean-zero-js! html label)
  (define lc (string-downcase html))
  (check-true (string-prefix? lc "<!doctype html>")
              (format "~a must start with <!doctype html>" label))
  (check-false (string-contains? lc "<script")
               (format "~a must contain zero <script> tags" label))
  (check-false (regexp-match? #px"<[^>]*\\son[a-z]+\\s*=" lc)
               (format "~a must contain zero inline on* handlers" label))
  (check-false (regexp-match? #px"\\btal:[a-z-]+" lc)
               (format "~a must strip all tal:* attributes" label))
  (check-false (regexp-match? #px"\\bmetal:[a-z-]+" lc)
               (format "~a must strip all metal:* attributes" label))
  (check-false (string-contains? html "${")
               (format "~a must not contain unexpanded TALES interpolation" label)))

(define (sample-spec-and-state)
  (define room (room-def 'home "Blog Home" "/" "Home page" "" (hasheq) (hasheq)))
  (define post1
    (thing-inst 'welcome 'post "Welcome" 'home #f
                (hasheq 'title "Hello World"
                        'slug "hello-world"
                        'author "Ada"
                        'date "2027-01-02"
                        'published #t
                        'body "First **Zen Garden** post with [a link](https://example.com/).")
                "" #f))
  (define post2
    (thing-inst 'notes 'post "Notes" 'home #f
                (hasheq 'title "Second Entry"
                        'slug "second-entry"
                        'published #t
                        'body "Rendered with semantic HTML5 and zero client JS.")
                "" #f))
  (define draft
    (thing-inst 'secret 'post "Draft" 'home #f
                (hasheq 'title "Hidden Draft"
                        'slug "hidden-draft"
                        'published #f
                        'body "Must not appear on public page.")
                "" #f))
  (define spec
    (world-spec "Test Blog"
                "A minimal Zen Garden blog."
                (list (kind-def 'post 'content '()))
                '()
                (list room)
                (list post1 post2 draft)
                '()
                'home
                (hasheq)
                "Pure CSS Layouts"
                "browse"
                "all"))
  (values spec (make-initial-state spec)))

(test-case "compile-time zengarden template matches disk and exposes Zen Garden hooks"
  (define disk-html (file->string zengarden-tpl-path))
  (define expected-sxml (parse-tal-html-string->sxml disk-html #t))
  (check-equal? zengarden-sxml expected-sxml)
  (check-equal? (hash-ref zengarden-tal-templates "zengarden.html" #f) expected-sxml)
  (check-false (string-contains? (string-downcase disk-html) "<script"))

  (define serialized (sxml->html-string zengarden-sxml))
  (for ([hook (in-list '("id=\"css-zen-garden\""
                         "class=\"page-wrapper\""
                         "id=\"zen-intro\""
                         "role=\"banner\""
                         "class=\"summary\""
                         "class=\"preamble\""
                         "id=\"zen-supporting\""
                         "role=\"main\""
                         "role=\"contentinfo\""
                         "class=\"sidebar\""
                         "role=\"complementary\""
                         "class=\"design-selection\""
                         "class=\"design-archives\""
                         "class=\"zen-resources\""
                         "class=\"extra1\""
                         "class=\"extra2\""
                         "class=\"extra3\""
                         "class=\"extra4\""
                         "class=\"extra5\""
                         "class=\"extra6\""
                         "role=\"presentation\""
                         "csszengarden.com"))])
    (check-true (string-contains? serialized hook)
                (format "template must include ~a" hook))))

(test-case "original Apache-2.0 example stylesheets pass sanitization with zero mangling"
  (for ([css-path (in-list (list paper-ink-path terminal-amber-path))])
    (define raw (file->string css-path))
    (check-true (string-contains? raw "SPDX-License-Identifier: Apache-2.0"))
    (check-true (string-contains? raw "#css-zen-garden"))
    (check-true (string-contains? raw ".page-wrapper"))
    (check-true (string-contains? raw "#zen-intro"))
    (check-true (string-contains? raw "#zen-supporting"))
    (check-true (string-contains? raw ".sidebar"))
    (check-true (string-contains? raw "footer"))
    (check-true (string-contains? raw ".extra1"))
    (define-values (clean warnings) (sanitize-zengarden-css raw))
    (check-equal? warnings '())
    (check-equal? clean raw)))

(test-case "sanitize-zengarden-css preserves valid CSS and blocks malicious constructs"
  (define benign
    (string-append
     ":root { --accent: #8b3a2b; }\n"
     "@import url(\"./reset.css\");\n"
     "@import url(\"https://fonts.example/css\");\n"
     ".box::before { content: \"ok\"; background: url(\"data:image/png;base64,iVBORw0KGgo=\"); }\n"
     ".hero { background-image: url('./img/banner.png'); }\n"
     "@media (max-width: 600px) { .page-wrapper { display: block; } }\n"))
  (define-values (benign-clean benign-warnings) (sanitize-zengarden-css benign))
  (check-equal? benign-warnings '())
  (check-equal? benign-clean benign)

  (define malicious
    (string-append
     "@import url(\"javascript:alert(1)\");\n"
     "@import \"file:///etc/passwd\";\n"
     "@import 'vbscript:msgbox(1)';\n"
     "@import url(\"data:text/html;base64,PHNjcmlwdD4=\");\n"
     ".a { background: url(javascript:alert(1)); }\n"
     ".b { background: url(\"java\tscript:alert(2)\"); }\n"
     ".c { background: url('data:text/html,<script>alert(3)</script>'); }\n"
     ".d { width: expression(alert(4) + calc(1)); }\n"
     ".e { background: url(\"./images/safe.png\"); color: #111; }\n"))
  (define-values (sanitized warnings) (sanitize-zengarden-css malicious))
  (define lc (string-downcase sanitized))
  (check-true (>= (length warnings) 8))
  (check-false (string-contains? lc "javascript:"))
  (check-false (string-contains? lc "vbscript:"))
  (check-false (string-contains? lc "file:///"))
  (check-false (string-contains? lc "data:text/html"))
  (check-false (string-contains? lc "expression("))
  (check-true (string-contains? sanitized "url(\"./images/safe.png\")"))
  (check-true (string-contains? sanitized "color: #111;")))

(test-case "extract-relative-css-assets extracts safe relative paths and rejects traversal"
  (define css
    (string-append
     "/* url(commented-out.png) */\n"
     ".a { background: url(\"./images/bg.png\"); }\n"
     ".b { background: url('images/bg.png?v=2#frag'); }\n"
     ".c { src: url(fonts/mono.woff2); }\n"
     ".d { background: url(https://cdn.example/a.png); }\n"
     ".e { background: url(http://cdn.example/b.png); }\n"
     ".f { background: url(data:image/svg+xml;base64,PHN2Zz4=); }\n"
     ".g { background: url(//cdn.example/c.png); }\n"
     ".h { background: url(/abs/root.png); }\n"
     ".i { background: url(../../etc/passwd); }\n"
     ".j { background: url(images/../secret.png); }\n"
     ".k { clip-path: url(#mask); }\n"
     ".l { background: url(assets/%2e%2e/escape.png); }\n"))
  (check-equal? (extract-relative-css-assets css)
                '("images/bg.png" "fonts/mono.woff2")))

(test-case "import-zengarden-theme! sanitizes CSS, copies safe assets, writes theme.json, and load-theme-manifest reads it"
  (define tmp-root (make-temporary-directory "lsl-zengarden-test-~a"))
  (dynamic-wind
    void
    (lambda ()
      (define src-dir (build-path tmp-root "src"))
      (define out-dir (build-path tmp-root "out"))
      (define secret-file (build-path tmp-root "secret.txt"))
      (make-directory* (build-path src-dir "img"))
      (display-to-file "outside" secret-file #:exists 'replace)
      (display-to-file "PNGDATA" (build-path src-dir "img" "tile.png") #:exists 'replace)
      (define src-css (build-path src-dir "theme.css"))
      (display-to-file
       (string-append
        "/* Test theme */\n"
        "@import \"file:///etc/passwd\";\n"
        "#css-zen-garden { background: url(\"img/tile.png\"); }\n"
        ".bad { background: url(\"../secret.txt\"); }\n"
        ".xss { width: expression(alert(1)); }\n")
       src-css
       #:exists 'replace)

      (define res
        (import-zengarden-theme! src-css
                                 #:out-dir out-dir
                                 #:design "Sample Garden"
                                 #:author "Test Designer"
                                 #:source-url "https://csszengarden.com/999/"
                                 #:license "CC BY-NC-SA 4.0"))

      (define written-css (file->string (build-path out-dir "style.css")))
      (check-true (string-contains? written-css "url(\"img/tile.png\")"))
      (check-false (string-contains? (string-downcase written-css) "file:///"))
      (check-false (string-contains? (string-downcase written-css) "expression("))
      (check-true (file-exists? (build-path out-dir "img" "tile.png")))
      (check-false (file-exists? (build-path out-dir "secret.txt")))
      (check-equal? (hash-ref res 'assets) '("img/tile.png"))
      (check-true (>= (length (hash-ref res 'warnings)) 2))

      (define manifest-raw (call-with-input-file (build-path out-dir "theme.json") read-json))
      (check-equal? (hash-ref manifest-raw 'design) "Sample Garden")
      (check-equal? (hash-ref manifest-raw 'author) "Test Designer")
      (check-equal? (hash-ref manifest-raw 'sourceUrl) "https://csszengarden.com/999/")
      (check-equal? (hash-ref manifest-raw 'license) "CC BY-NC-SA 4.0")
      (check-true (string-contains? (hash-ref manifest-raw 'commercialNotice) "CC BY-NC-SA"))
      (check-equal? (hash-ref manifest-raw 'assets) '("img/tile.png"))

      (define loaded (load-theme-manifest (build-path out-dir "style.css")))
      (check-true (hash? loaded))
      (check-equal? (hash-ref loaded 'design) "Sample Garden")
      (check-equal? (hash-ref loaded 'author) "Test Designer")
      (check-equal? (hash-ref loaded 'sourceUrl) "https://csszengarden.com/999/")
      (check-equal? (hash-ref loaded 'license) "CC BY-NC-SA 4.0")
      (check-false (load-theme-manifest (build-path src-dir "theme.css"))))
    (lambda ()
      (when (directory-exists? tmp-root)
        (delete-directory/files tmp-root)))))

(test-case "render-zengarden-page renders semantic Zen Garden HTML5, Markdown, active slug, and mandatory footer attribution"
  (define-values (spec state) (sample-spec-and-state))
  (define html-default
    (render-zengarden-page spec state #:css-href "./style.css"))
  (assert-clean-zero-js! html-default "default zen garden page")

  (for ([needle (in-list '("<body id=\"css-zen-garden\">"
                           "<div class=\"page-wrapper\">"
                           "<section class=\"intro\" id=\"zen-intro\">"
                           "<header role=\"banner\">"
                           "<h1>Test Blog</h1>"
                           "<h2>Pure CSS Layouts</h2>"
                           "id=\"zen-summary\""
                           "id=\"zen-preamble\""
                           "id=\"zen-supporting\" role=\"main\""
                           "<footer role=\"contentinfo\">"
                           "csszengarden.com"
                           "License:"
                           "<aside class=\"sidebar\" role=\"complementary\">"
                           "class=\"design-selection\""
                           "class=\"design-archives\""
                           "class=\"zen-resources\""
                           "<div class=\"extra1\" role=\"presentation\"></div>"
                           "<div class=\"extra6\" role=\"presentation\"></div>"
                           "href=\"./style.css\""
                           "<strong>Zen Garden</strong>"
                           "href=\"https://example.com/\""
                           "Hello World"
                           "Second Entry"))])
    (check-true (string-contains? html-default needle)
                (format "rendered HTML must contain ~a" needle)))
  (check-false (string-contains? html-default "Hidden Draft"))

  (define html-with-attr
    (render-zengarden-page
     spec
     state
     #:css-href "./paper-ink.css"
     #:active-slug "hello-world"
     #:attribution (hasheq 'design "Paper & Ink"
                           'author "LSL Contributors"
                           'sourceUrl "https://github.com/e12e/leisure-suit-laravel"
                           'license "Apache-2.0")))
  (assert-clean-zero-js! html-with-attr "attributed zen garden page")
  (check-true (string-contains? html-with-attr "Paper &amp; Ink"))
  (check-true (string-contains? html-with-attr "LSL Contributors"))
  (check-true (string-contains? html-with-attr "Apache-2.0"))
  (check-true (string-contains? html-with-attr "csszengarden.com"))
  (check-true (string-contains? html-with-attr "aria-current=\"page\""))
  (check-true (string-contains? html-with-attr "Hello World"))
  (check-false (string-contains? html-with-attr "Rendered with semantic HTML5 and zero client JS.")))

(test-case "render-zengarden-page blocks unsafe attribution sourceUrl"
  (define-values (spec state) (sample-spec-and-state))
  (define html
    (render-zengarden-page
     spec
     state
     #:attribution (hasheq 'design "Bad Theme"
                           'author "Mallory"
                           'sourceUrl "javascript:alert(1)"
                           'license "CC BY-NC-SA 4.0")))
  (assert-clean-zero-js! html "unsafe sourceUrl page")
  (check-false (string-contains? (string-downcase html) "javascript:"))
  (check-true (string-contains? html "csszengarden.com")))

(displayln "All zengarden pack tests passed.")
