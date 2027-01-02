#lang racket/base

(require rackunit
         "../core/design.rkt")

(test-case "canonical-design-keys covers all 13 design presets across wiki, vintage, and business"
  (check-equal?
   canonical-design-keys
   '("wikipedia"
     "dokuwiki"
     "c2wiki"
     "vintage-web-1996"
     "vintage-crt"
     "corporate-wiki"
     "docs-handbook"
     "swiss-business"
     "classic-editorial"
     "warm-craft"
     "minimal-studio"
     "catalog-store"
     "zengarden"))
  (check-not-false (member "clean-business" all-design-preset-keys))
  (check-not-false (member "corporate-swiss" all-design-preset-keys))
  (check-not-false (member "corporate-editorial" all-design-preset-keys))
  (check-not-false (member "editorial" all-design-preset-keys))
  (check-not-false (member "workgroups-catalog" all-design-preset-keys))
  (check-not-false (member "storefront" all-design-preset-keys))
  (check-not-false (member "zen-garden" all-design-preset-keys)))

(test-case "resolve-design-preset normalizes case, whitespace, and legacy aliases"
  (check-equal? (canonical-design-key "Wikipedia") "wikipedia")
  (check-equal? (canonical-design-key "  dokuwiki  ") "dokuwiki")
  (check-equal? (canonical-design-key 'c2wiki) "c2wiki")
  (check-equal? (canonical-design-key "clean-business") "swiss-business")
  (check-equal? (canonical-design-key "editorial") "classic-editorial")
  (check-false (canonical-design-key "nonexistent-preset"))
  (check-false (resolve-design-preset ""))
  (check-false (resolve-design-preset #f))

  (define p-swiss (resolve-design-preset "clean-business"))
  (check-pred design-preset? p-swiss)
  (check-equal? (design-preset-key p-swiss) "swiss-business")
  (check-equal? (design-preset-family p-swiss) "business")
  (check-equal? (design-preset-site-presentation p-swiss) "standard-web")

  (define p-ed (resolve-design-preset "editorial"))
  (check-pred design-preset? p-ed)
  (check-equal? (design-preset-key p-ed) "classic-editorial")
  (check-equal? (design-preset-family p-ed) "business")

  (define p-store (resolve-design-preset "workgroups-catalog"))
  (check-pred design-preset? p-store)
  (check-equal? (design-preset-key p-store) "catalog-store")
  (check-equal? (design-preset-site-presentation p-store) "catalog-store"))

(test-case "design-preset-info exports typography, tokens, chrome, and family for all presets"
  (for ([k (in-list canonical-design-keys)])
    (define info (design-preset-info k))
    (check-pred hash? info)
    (check-equal? (hash-ref info 'key) k)
    (check-not-false (member (hash-ref info 'family) '("wiki" "vintage" "business")))
    (check-equal? (hash-ref info 'defaultMode) "browse")
    (check-equal? (hash-ref info 'defaultScope) "all")
    (define toks (hash-ref info 'tokens))
    (check-pred hash? toks)
    (check-true (string? (hash-ref toks 'bg)))
    (check-true (string? (hash-ref toks 'accent)))
    (define typo (hash-ref info 'typography))
    (check-pred hash? typo)
    (check-true (string? (hash-ref typo 'headingFont)))
    (check-true (string? (hash-ref typo 'bodyFont)))
    (define chrome (hash-ref info 'chrome))
    (check-pred hash? chrome)
    (check-true (string? (hash-ref chrome 'layoutStyle))))

  ;; Specific preset checks
  (define wp (design-preset-info "wikipedia"))
  (check-equal? (hash-ref wp 'family) "wiki")
  (check-true (hash-ref (hash-ref wp 'chrome) 'sidebar))
  (check-true (hash-ref (hash-ref wp 'chrome) 'toc))
  (check-true (hash-ref (hash-ref wp 'chrome) 'tabs))
  (check-true (hash-ref (hash-ref wp 'chrome) 'infobox))

  (define dw (design-preset-info "dokuwiki"))
  (check-true (hash-ref (hash-ref dw 'chrome) 'breadcrumbs))
  (check-true (hash-ref (hash-ref dw 'chrome) 'sidebar))

  (define crt (design-preset-info "vintage-crt"))
  (check-equal? (hash-ref crt 'family) "vintage")
  (check-equal? (hash-ref (hash-ref crt 'tokens) 'ink) "#33ff66")
  (check-equal? (hash-ref (hash-ref crt 'tokens) 'bg) "#051107")
  (check-true (hash-ref (hash-ref crt 'chrome) 'splitPane)))

(test-case "design-include-fragments emits deterministic Design/Default/Theme LSL fragments"
  (for ([k (in-list all-design-preset-keys)])
    (define inc-name (string-append "design/" k))
    (define frag (design-include-fragment inc-name))
    (check-true (string? frag) (format "Missing fragment for ~a" inc-name))
    (define canon (canonical-design-key k))
    (check-true (regexp-match? (regexp (format "Design is \"~a\"\\." canon)) frag))
    (check-true (regexp-match? #rx"Default mode is \"browse\"\\." frag))
    (check-true (regexp-match? #rx"Default scope is \"all\"\\." frag)))
  (check-false (design-include-fragment "design/unknown")))
