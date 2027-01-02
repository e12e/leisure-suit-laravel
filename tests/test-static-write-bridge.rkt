#lang racket/base

(require rackunit
         racket/string
         "../core/static-bridge.rkt"
         "../core/aria-audit.rkt"
         "../core/tal-html-parse.rkt")

(define (wrap-doc body-nodes)
  `(html (@ (lang "en"))
         (head (title "Static Bridge Test"))
         (body
          (header
           (nav (@ (aria-label "Primary"))
                (a (@ (href "/")) "Home")))
          (main
           (h1 "Bridge Page")
           ,@body-nodes)
          (footer
           (p "Static site.")))))

;; ---------------------------------------------------------------------------
;; 1. URL validation & normalization
;; ---------------------------------------------------------------------------

(test-case "valid-api-base-url? accepts clean http/https origins"
  (check-true (valid-api-base-url? "https://lsl.updraft.work"))
  (check-true (valid-api-base-url? "https://lsl.updraft.work/"))
  (check-true (valid-api-base-url? "https://lsl.updraft.work/api"))
  (check-true (valid-api-base-url? "http://127.0.0.1:8080"))
  (check-true (valid-api-base-url? "http://localhost:3000"))
  (check-true (valid-api-base-url? "http://[::1]:8080"))
  (check-true (valid-api-base-url? "HTTPS://Example.COM/base"))
  (check-true (valid-api-base-url? "https://example.com/@alice")))

(test-case "valid-api-base-url? rejects unsafe schemes, relative paths, whitespace, quotes, control chars, and credentials"
  (check-false (valid-api-base-url? ""))
  (check-false (valid-api-base-url? "   "))
  (check-false (valid-api-base-url? #f))
  (check-false (valid-api-base-url? 42))
  (check-false (valid-api-base-url? "javascript:alert(1)"))
  (check-false (valid-api-base-url? "JAVASCRIPT:alert(1)"))
  (check-false (valid-api-base-url? "data:text/html,<script>alert(1)</script>"))
  (check-false (valid-api-base-url? "file:///etc/passwd"))
  (check-false (valid-api-base-url? "ftp://example.com/files"))
  (check-false (valid-api-base-url? "/api"))
  (check-false (valid-api-base-url? "//lsl.updraft.work"))
  (check-false (valid-api-base-url? "lsl.updraft.work"))
  (check-false (valid-api-base-url? "https://"))
  (check-false (valid-api-base-url? "https:///api"))
  (check-false (valid-api-base-url? " https://lsl.updraft.work"))
  (check-false (valid-api-base-url? "https://lsl.updraft.work/a b"))
  (check-false (valid-api-base-url? "https://lsl.updraft.work\n"))
  (check-false (valid-api-base-url? "https://lsl.updraft.work\t"))
  (check-false (valid-api-base-url? "https://lsl.updraft.work\""))
  (check-false (valid-api-base-url? "https://lsl.updraft.work'"))
  (check-false (valid-api-base-url? "https://lsl.updraft.work`"))
  (check-false (valid-api-base-url? "https://lsl.updraft.work/<script>"))
  (check-false (valid-api-base-url? "https://evil.com\\@good.com"))
  (check-false (valid-api-base-url? "https://u:p@host"))
  (check-false (valid-api-base-url? "https://token@lsl.updraft.work"))
  (check-false (valid-api-base-url? "https://:8080"))
  (check-false (valid-api-base-url? "https://host:99999"))
  (check-false (valid-api-base-url? "https://host:abc")))

(test-case "normalize-api-base-url trims, strips trailing slashes, and rejects invalid inputs"
  (check-equal? (normalize-api-base-url "  https://lsl.updraft.work///  ")
                "https://lsl.updraft.work")
  (check-equal? (normalize-api-base-url "http://127.0.0.1:8080/")
                "http://127.0.0.1:8080")
  (check-equal? (normalize-api-base-url "https://lsl.updraft.work/v1//")
                "https://lsl.updraft.work/v1")
  (check-equal? (normalize-api-base-url "javascript:alert(1)/") "")
  (check-equal? (normalize-api-base-url "https://u:p@host/") "")
  (check-equal? (normalize-api-base-url "") "")
  (check-equal? (normalize-api-base-url #f) ""))

;; ---------------------------------------------------------------------------
;; 2. Endpoint builder (enabled + disabled + trailing slash normalization)
;; ---------------------------------------------------------------------------

(test-case "build-write-bridge-endpoints enabled with site handle and slug"
  (define ep
    (build-write-bridge-endpoints "https://lsl.updraft.work///"
                                  #:site-handle "alice"
                                  #:site-slug "notes"))
  (check-true (hash-ref ep 'enabled?))
  (check-equal? (hash-ref ep 'apiBase) "https://lsl.updraft.work")
  (check-equal? (hash-ref ep 'commentAction)
                "https://lsl.updraft.work/api/sites/public/alice/notes/comment")
  (check-equal? (hash-ref ep 'talkAction)
                "https://lsl.updraft.work/api/sites/public/alice/notes/talk")
  (check-equal? (hash-ref ep 'voteAction)
                "https://lsl.updraft.work/api/votes")
  (check-equal? (hash-ref ep 'checkoutAction)
                "https://lsl.updraft.work/api/sites/public/alice/notes/checkout")
  (check-equal? (hash-ref ep 'readonlyNotice) ""))

(test-case "build-write-bridge-endpoints enabled without site handle/slug uses fallback paths"
  (define ep (build-write-bridge-endpoints "  http://127.0.0.1:8080/  "))
  (check-true (hash-ref ep 'enabled?))
  (check-equal? (hash-ref ep 'apiBase) "http://127.0.0.1:8080")
  (check-equal? (hash-ref ep 'commentAction) "http://127.0.0.1:8080/api/comment")
  (check-equal? (hash-ref ep 'talkAction) "http://127.0.0.1:8080/api/talk")
  (check-equal? (hash-ref ep 'voteAction) "http://127.0.0.1:8080/api/votes")
  (check-equal? (hash-ref ep 'checkoutAction) "http://127.0.0.1:8080/shop/checkout")
  (check-equal? (hash-ref ep 'readonlyNotice) ""))

(test-case "build-write-bridge-endpoints disabled for empty or invalid api-base"
  (for ([bad (list "" "   " #f "javascript:alert(1)" "ftp://host" "/api" "https://u:p@host")])
    (define ep (build-write-bridge-endpoints bad #:site-handle "alice" #:site-slug "notes"))
    (check-false (hash-ref ep 'enabled?))
    (check-equal? (hash-ref ep 'apiBase) "")
    (check-false (hash-ref ep 'commentAction))
    (check-false (hash-ref ep 'talkAction))
    (check-false (hash-ref ep 'voteAction))
    (check-false (hash-ref ep 'checkoutAction))
    (check-true (> (string-length (hash-ref ep 'readonlyNotice)) 0))))

(test-case "build-write-bridge-endpoints sanitizes traversal characters in site handle/slug"
  (define ep
    (build-write-bridge-endpoints "https://lsl.updraft.work"
                                  #:site-handle "../alice"
                                  #:site-slug "my blog/1"))
  (check-equal? (hash-ref ep 'commentAction)
                "https://lsl.updraft.work/api/sites/public/alice/my-blog-1/comment")
  (define ep-dot
    (build-write-bridge-endpoints "https://lsl.updraft.work"
                                  #:site-handle ".."
                                  #:site-slug "."))
  (check-equal? (hash-ref ep-dot 'commentAction)
                "https://lsl.updraft.work/api/comment"))

;; ---------------------------------------------------------------------------
;; 3. Zero-JS HTML5 form SXML rendering + ARIA audit
;; ---------------------------------------------------------------------------

(test-case "render-bridge-form-sxml emits accessible zero-JS POST forms passing aria-audit"
  (for ([kind '(comment talk vote checkout)])
    (define form-sxml
      (render-bridge-form-sxml kind
                               "https://lsl.updraft.work/"
                               #:site-handle "team"
                               #:site-slug "handbook"
                               #:target-slug "deploy-guide"
                               #:item-id "item-1"
                               #:heading "Interactive Form"))
    (check-equal? (car form-sxml) 'form)
    (define html (sxml->html-string form-sxml))
    (check-true (string-contains? html "method=\"post\""))
    (check-true (string-contains? html "action=\"https://lsl.updraft.work/"))
    (check-true (string-contains? html "<label for="))
    (check-false (string-contains? (string-downcase html) "<script"))
    (check-false (string-contains? (string-downcase html) "onclick="))
    (define report (audit-sxml-aria (wrap-doc (list form-sxml))))
    (check-true (hash-ref report 'ok))
    (check-equal? (hash-ref report 'errorCount) 0)
    (check-equal? (hash-ref report 'warningCount) 0)))

(test-case "render-bridge-form-sxml falls back to static read-only notice when disabled"
  (for ([kind '(comment talk vote checkout)])
    (define notice-sxml (render-bridge-form-sxml kind ""))
    (check-equal? (car notice-sxml) 'p)
    (define html (sxml->html-string notice-sxml))
    (check-true (string-contains? html "class=\"static-readonly-notice\""))
    (check-false (string-contains? html "<form"))
    (define report (audit-sxml-aria (wrap-doc (list notice-sxml))))
    (check-true (hash-ref report 'ok))
    (check-equal? (hash-ref report 'errorCount) 0)
    (check-equal? (hash-ref report 'warningCount) 0))

  ;; Also rejects unsafe URL and falls back to read-only notice
  (define bad-sxml (render-bridge-form-sxml 'comment "javascript:alert(1)"))
  (check-equal? (car bad-sxml) 'p)
  (check-true (string-contains? (sxml->html-string bad-sxml) "static-readonly-notice")))

(test-case "render-bridge-form-sxml rejects unknown kind"
  (check-exn exn:fail?
             (lambda () (render-bridge-form-sxml 'delete-everything "https://lsl.updraft.work"))))

;; ---------------------------------------------------------------------------
;; 4. Lightweight source directive extraction
;; ---------------------------------------------------------------------------

(test-case "extract-api-endpoint-from-source reads valid directive and ignores comments/strings"
  (define src-valid
    (string-append
     "#lang lsl\n"
     "Title is \"Field Notes\".\n"
     "Api endpoint is \"https://lsl.updraft.work/\".\n"
     "Home is a room at \"/\".\n"))
  (check-equal? (extract-api-endpoint-from-source src-valid)
                "https://lsl.updraft.work")

  (define src-http
    "api endpoint is \"http://127.0.0.1:8080\".\n")
  (check-equal? (extract-api-endpoint-from-source src-http)
                "http://127.0.0.1:8080")

  (define src-commented
    (string-append
     "#lang lsl\n"
     "// Api endpoint is \"https://ignored.example\".\n"
     "# Api endpoint is \"https://also-ignored.example\".\n"
     "; Api endpoint is \"https://still-ignored.example\".\n"
     "Title is \"Read Only\".\n"))
  (check-false (extract-api-endpoint-from-source src-commented))

  (define src-in-string
    (string-append
     "#lang lsl\n"
     "Body is \"\n"
     "Api endpoint is \\\"https://evil.example\\\".\n"
     "\".\n"))
  (check-false (extract-api-endpoint-from-source src-in-string))

  (define src-bad-url
    (string-append
     "#lang lsl\n"
     "Api endpoint is \"javascript:alert(1)\".\n"))
  (check-false (extract-api-endpoint-from-source src-bad-url))

  (define src-override-disable
    (string-append
     "#lang lsl\n"
     "Api endpoint is \"https://lsl.updraft.work\".\n"
     "Api endpoint is \"\".\n"))
  (check-false (extract-api-endpoint-from-source src-override-disable))

  (check-false (extract-api-endpoint-from-source "#lang lsl\nTitle is \"No API\".\n"))
  (check-false (extract-api-endpoint-from-source #f)))
