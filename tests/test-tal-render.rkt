#lang racket/base

(require rackunit
         racket/file
         racket/path
         racket/string
         "../core/world.rkt"
         "../core/lsl-compiler.rkt"
         "../core/format.rkt"
         "../core/tal-builtins.rkt"
         "../core/tal-html-parse.rkt"
         "../core/tal-render.rkt"
         "../packs/shop/templates.rkt"
         (prefix-in lsl: "../lang/reader.rkt")
         (prefix-in nsfw: "../examples/nsfw-catalog.lsl"))

(test-case "core/tal-builtins.rkt exports only generic built-in templates"
  (check-equal? (sort (hash-keys builtin-tal-templates) string<?)
                '("corporate-page.html" "corporate-shell.html" "wiki-handbook.html"))
  (check-false (hash-has-key? builtin-tal-templates "catalog.html"))
  (check-false (hash-has-key? builtin-tal-templates "shell.html")))

(test-case "core/tal-render.rkt resolve-pack-templates, merge-tal-templates, and render-tal-page"
  (check-equal? (resolve-pack-templates "") builtin-tal-templates)
  (check-equal? (resolve-pack-templates "builtin") builtin-tal-templates)
  (check-equal? (resolve-pack-templates "DEFAULT") builtin-tal-templates)
  (check-false (resolve-pack-templates "shop"))
  (define reg (hash "shop" shop-tal-templates))
  (check-equal? (resolve-pack-templates "shop" reg) shop-tal-templates)
  (check-equal? (resolve-pack-templates "  Shop " reg) shop-tal-templates)
  (check-false (resolve-pack-templates "unknown-pack" reg))

  (define custom-sxml
    (parse-html->sxml
     "<!doctype html><html><body><h1 tal:content=\"page/title\">Default</h1><style tal:content=\"site/inlineCss\"></style></body></html>"))
  (define merged
    (merge-tal-templates builtin-tal-templates (hash "custom-page.html" custom-sxml)))
  (check-true (hash-has-key? merged "corporate-page.html"))
  (check-true (hash-has-key? merged "custom-page.html"))

  (define caller-ctx (hasheq 'site (hasheq 'title "Site") 'page (hasheq 'title "Hello <TAL>")))
  (define html
    (render-tal-page "custom-page"
                     caller-ctx
                     #:templates-sxml merged
                     #:inline-css "body{color:#111}"
                     #:allow-scripts? #f))
  (check-true (string-prefix? (string-downcase html) "<!doctype html>"))
  (check-true (string-contains? html "<h1>Hello &lt;TAL&gt;</h1>"))
  (check-true (string-contains? html "body{color:#111}"))
  (check-false (hash-has-key? (hash-ref caller-ctx 'site) 'inlineCss)
               "render-tal-page must not mutate caller context")

  (check-exn exn:fail:contract?
             (lambda () (render-tal-page "does-not-exist.html" (hash) #:templates-sxml merged))))

(test-case "#lang lsl compiles and formats Templates live in and Template pack is regardless of order"
  (check-equal? (world-spec-template-pack nsfw:world-spec) "shop")
  (check-equal? (world-spec-templates-dir nsfw:world-spec) "")

  (define src-a
    (string-append
     "#lang lsl\n"
     "Title is \"Custom Site\".\n"
     "Template is \"custom-home.html\".\n"
     "Layout \"landing\" uses \"custom-landing.html\".\n"
     "Templates live in \"./templates\".\n"
     "Template pack is \"shop\".\n"
     "Home is a section at \"/\" using landing layout.\n"))
  (define res-a (compile-lsl-source src-a))
  (check-true (lsl-compile-result-ok? res-a)
              (format "Expected compile ok, got: ~a" (lsl-compile-result-errors res-a)))
  (define spec-a (lsl-compile-result-spec res-a))
  (check-equal? (world-spec-templates-dir spec-a) "./templates")
  (check-equal? (world-spec-template-pack spec-a) "shop")
  (check-equal? (world-spec-template spec-a) "custom-home.html")
  (check-equal? (hash-ref (world-spec-layout-bindings spec-a) "landing" #f) "custom-landing.html")

  ;; Formatting normalizes and round-trips idempotently
  (define messy
    "templates   live   in   \"./templates\"  .\ntemplate   pack   is   \"shop\"  .\nTitle is \"Fmt\".\nHome is a room.\n")
  (define fmt1 (format-lsl-source messy))
  (check-true (lsl-format-result-ok? fmt1))
  (check-true (string-contains? (lsl-format-result-text fmt1) "Templates live in \"./templates\"."))
  (check-true (string-contains? (lsl-format-result-text fmt1) "Template pack is \"shop\"."))
  (define fmt2 (format-lsl-source (lsl-format-result-text fmt1)))
  (check-true (lsl-format-result-ok? fmt2))
  (check-equal? (lsl-format-result-text fmt2) (lsl-format-result-text fmt1))

  ;; Reject traversal / absolute paths / empty values at compile time
  (for ([bad-src (list
                  "Title is \"B\".\nTemplates live in \"../secret\".\nHome is a room.\n"
                  "Title is \"B\".\nTemplates live in \"/etc/templates\".\nHome is a room.\n"
                  "Title is \"B\".\nTemplates live in \"\".\nHome is a room.\n"
                  "Title is \"B\".\nTemplate pack is \"\".\nHome is a room.\n")])
    (define bad-res (compile-lsl-source bad-src))
    (check-false (lsl-compile-result-ok? bad-res)
                 (format "Expected compile error for ~s" bad-src))))

(test-case "lang/reader.rkt round-trips templates-dir/template-pack and blocks symlink escapes"
  (define td (make-temporary-directory "lsl-tpl-reader-~a"))
  (define outside-td (make-temporary-directory "lsl-tpl-outside-~a"))
  (dynamic-wind
    void
    (lambda ()
      (define tpl-dir (build-path td "templates"))
      (make-directory* tpl-dir)
      (define world-file (build-path td "world.lsl"))
      (define src
        (string-append
         "#lang lsl\n"
         "Title is \"Reader Roundtrip\".\n"
         "Templates live in \"./templates\".\n"
         "Template pack is \"shop\".\n"
         "Home is a room at \"/\".\n"))
      (call-with-output-file world-file
        (lambda (out) (display src out))
        #:exists 'truncate/replace)

      (define stx (lsl:read-syntax world-file (open-input-string src)))
      (define parent-ns (current-namespace))
      (define ns (make-base-namespace))
      (define rt-spec
        (parameterize ([current-namespace ns])
          (namespace-attach-module parent-ns "../core/world.rkt")
          (eval stx)
          (dynamic-require ''lsl-world 'world-spec)))
      (check-equal? (world-spec-templates-dir rt-spec) "./templates")
      (check-equal? (world-spec-template-pack rt-spec) "shop")

      (check-equal? (lsl:resolve-world-templates-dir td "./templates")
                    (simple-form-path tpl-dir))
      (check-exn exn:fail?
                 (lambda () (lsl:resolve-world-templates-dir td "../outside")))
      (check-exn exn:fail?
                 (lambda () (lsl:resolve-world-templates-dir td "/tmp")))

      ;; Symlink pointing outside world root must be rejected
      (define link-path (build-path td "escape-link"))
      (make-file-or-directory-link outside-td link-path)
      (check-exn exn:fail?
                 (lambda () (lsl:resolve-world-templates-dir td "./escape-link")))
      (check-exn exn:fail:syntax?
                 (lambda ()
                   (lsl:read-syntax
                    world-file
                    (open-input-string
                     "#lang lsl\nTitle is \"Escape\".\nTemplates live in \"./escape-link\".\nHome is a room.\n")))))
    (lambda ()
      (with-handlers ([exn:fail:filesystem? void]) (delete-directory/files td))
      (with-handlers ([exn:fail:filesystem? void]) (delete-directory/files outside-td)))))
