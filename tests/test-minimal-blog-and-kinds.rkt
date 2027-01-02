#lang racket/base

(require racket/file
         racket/path
         rackunit
         "../core/world.rkt"
         "../core/design.rkt"
         "../core/lsl-compiler.rkt"
         "../core/rulebooks.rkt"
         "../core/actions.rkt")

(define repo-root (simplify-path (build-path (current-directory) ".")))
(define examples-dir (build-path repo-root "examples"))

(test-case "4-line minimal blog compiles with full ADR 0035 defaults"
  (define src
    (string-append
     "#lang lsl\n"
     "Include \"blog\".\n"
     "Design is \"zengarden\" using \"theme/style.css\".\n"
     "Welcome is a Post with title \"Hello World\" and body \"Four lines to a deployed static blog.\".\n"))
  (define res (compile-lsl-source src))
  (check-true (lsl-compile-result-ok? res)
              (format "Expected 4-line blog to compile, got: ~s" (lsl-compile-result-errors res)))
  (define spec (lsl-compile-result-spec res))
  (check-equal? (world-spec-title spec) "Blog")
  (check-equal? (world-spec-default-mode spec) "browse")
  (check-equal? (world-spec-default-scope spec) "all")
  (check-equal? (world-spec-design spec) "zengarden")
  (check-equal? (world-spec-design-css spec) "theme/style.css")

  (define init-rid (world-spec-initial-room spec))
  (check-equal? init-rid 'blog-home)
  (define root-room (world-room spec init-rid))
  (check-not-false root-room)
  (check-equal? (room-def-name root-room) "Blog Home")
  (check-equal? (room-def-route root-room) "/")

  (define st (make-initial-state spec))
  (define welcome (world-get-thing st 'welcome))
  (check-not-false welcome)
  (check-equal? (thing-inst-room-id welcome) init-rid)
  (check-equal? (thing-inst-kind welcome) 'post)
  (define props (thing-inst-properties welcome))
  (check-equal? (hash-ref props 'title) "Hello World")
  (check-equal? (hash-ref props 'slug) "hello-world")
  (check-equal? (hash-ref props 'body) "Four lines to a deployed static blog.")
  (check-true (hash-ref props 'published)))

(test-case "starter packs wiki and corporate-site synthesize root rooms and fallback titles"
  (define wiki-res
    (compile-lsl-source
     (string-append
      "#lang lsl\n"
      "Include \"wiki\".\n"
      "Start Note is a WikiPage with title \"Start Here\" and body \"Wiki body.\".\n")))
  (check-true (lsl-compile-result-ok? wiki-res)
              (format "wiki failed: ~s" (lsl-compile-result-errors wiki-res)))
  (define wiki-spec (lsl-compile-result-spec wiki-res))
  (check-equal? (world-spec-title wiki-spec) "Wiki")
  (check-equal? (world-spec-initial-room wiki-spec) 'wiki-home)
  (check-equal? (room-def-route (world-room wiki-spec 'wiki-home)) "/")
  (define intro-note (world-get-thing (make-initial-state wiki-spec) 'start-note))
  (check-equal? (thing-inst-room-id intro-note) 'wiki-home)
  (check-equal? (hash-ref (thing-inst-properties intro-note) 'slug) "start-here")
  (check-true (hash-ref (thing-inst-properties intro-note) 'published))

  (define corp-res
    (compile-lsl-source
     (string-append
      "#lang lsl\n"
      "Include \"corporate-site\".\n"
      "About is a Page with title \"About Us\" and body \"Info.\".\n")))
  (check-true (lsl-compile-result-ok? corp-res)
              (format "corporate-site failed: ~s" (lsl-compile-result-errors corp-res)))
  (define corp-spec (lsl-compile-result-spec corp-res))
  (check-equal? (world-spec-title corp-spec) "Site")
  (check-equal? (world-spec-initial-room corp-spec) 'home)
  (check-equal? (room-def-route (world-room corp-spec 'home)) "/"))

(test-case "drafts room route and explicit published false stay unpublished"
  (define src
    (string-append
     "#lang lsl\n"
     "Include \"blog\".\n"
     "Live is a room at \"/\".\n"
     "Drafts is a room at \"/drafts\".\n"
     "Pub Post is a Post in Live with title \"Public Post\" and body \"Public.\".\n"
     "Hidden Draft is a Post in Drafts with title \"WIP Draft\" and body \"Private.\".\n"
     "Explicit Off is a Post in Live with title \"Turned Off\" and body \"Off.\" and published false.\n"))
  (define res (compile-lsl-source src))
  (check-true (lsl-compile-result-ok? res)
              (format "draft test failed: ~s" (lsl-compile-result-errors res)))
  (define st (make-initial-state (lsl-compile-result-spec res)))
  (check-true (hash-ref (thing-inst-properties (world-get-thing st 'pub-post)) 'published))
  (check-false (hash-ref (thing-inst-properties (world-get-thing st 'hidden-draft)) 'published))
  (check-false (hash-ref (thing-inst-properties (world-get-thing st 'explicit-off)) 'published)))

(test-case "duplicate titles auto-derive unique kebab-case slugs and avoid explicit slug collisions"
  (define src
    (string-append
     "#lang lsl\n"
     "Include \"blog\".\n"
     "P1 is a Post with title \"Hello World!\" and body \"First.\".\n"
     "P2 is a Post with title \"Hello World!\" and body \"Second.\".\n"
     "P3 is a Post with title \"Hello World!\" and body \"Third.\".\n"
     "P4 is a Post with title \"Notes\" and body \"Auto around explicit.\".\n"
     "P5 is a Post with title \"Other\" and slug \"notes\" and body \"Explicit.\".\n"
     "P6 is a Post with title \"---\" and body \"Fallback to id.\".\n"))
  (define res (compile-lsl-source src))
  (check-true (lsl-compile-result-ok? res)
              (format "slug uniqueness failed: ~s" (lsl-compile-result-errors res)))
  (define st (make-initial-state (lsl-compile-result-spec res)))
  (check-equal? (hash-ref (thing-inst-properties (world-get-thing st 'p1)) 'slug) "hello-world")
  (check-equal? (hash-ref (thing-inst-properties (world-get-thing st 'p2)) 'slug) "hello-world-2")
  (check-equal? (hash-ref (thing-inst-properties (world-get-thing st 'p3)) 'slug) "hello-world-3")
  (check-equal? (hash-ref (thing-inst-properties (world-get-thing st 'p4)) 'slug) "notes-2")
  (check-equal? (hash-ref (thing-inst-properties (world-get-thing st 'p5)) 'slug) "notes")
  (check-equal? (hash-ref (thing-inst-properties (world-get-thing st 'p6)) 'slug) "p6"))

(test-case "zengarden design preset, alias, optional css, and unsafe css path rejection"
  (check-equal? (canonical-design-key "zengarden") "zengarden")
  (check-equal? (canonical-design-key "zen-garden") "zengarden")
  (check-equal? (canonical-design-key "Zen-Garden") "zengarden")
  (define info (design-preset-info "zengarden"))
  (check-pred hash? info)
  (check-equal? (hash-ref info 'family) "business")
  (check-equal? (hash-ref info 'sitePresentation) "zengarden")
  (check-equal? (hash-ref info 'defaultMode) "browse")
  (check-equal? (hash-ref info 'defaultScope) "all")
  (check-true (string? (design-include-fragment "design/zengarden")))
  (check-true (string? (design-include-fragment "design/zen-garden")))

  (define alias-res
    (compile-lsl-source
     "#lang lsl\nInclude \"blog\".\nDesign is \"zen-garden\".\n"))
  (check-true (lsl-compile-result-ok? alias-res))
  (check-equal? (world-spec-design (lsl-compile-result-spec alias-res)) "zengarden")
  (check-equal? (world-spec-design-css (lsl-compile-result-spec alias-res)) "")

  (define bad-trav
    (compile-lsl-source
     "#lang lsl\nInclude \"blog\".\nDesign is \"zengarden\" using \"../secret.css\".\n"))
  (check-false (lsl-compile-result-ok? bad-trav))

  (define bad-abs
    (compile-lsl-source
     "#lang lsl\nInclude \"blog\".\nDesign is \"zengarden\" using \"/etc/style.css\".\n"))
  (check-false (lsl-compile-result-ok? bad-abs)))

(test-case "multi-level composable kind refinement inherits properties, traits, and rulebooks"
  (define src
    (string-append
     "#lang lsl\n"
     "Include \"blog\".\n"
     "A TechnicalPost is a kind of Post.\n"
     "A TechnicalPost has a text called tags.\n"
     "A DeepDive is a kind of TechnicalPost.\n"
     "A DeepDive has a text called repo-url.\n"
     "Instead of examining a Post: say \"Reading post: [title of target].\".\n"
     "Racket Notes is a DeepDive with title \"Portable IR\" and body \"Details.\" and tags \"racket,js\" and repo-url \"https://example.org/repo\".\n"))
  (define res (compile-lsl-source src))
  (check-true (lsl-compile-result-ok? res)
              (format "kind refinement failed: ~s" (lsl-compile-result-errors res)))
  (define spec (lsl-compile-result-spec res))
  (check-true (world-kind-is-a? spec 'deepdive 'deepdive))
  (check-true (world-kind-is-a? spec 'deepdive 'technicalpost))
  (check-true (world-kind-is-a? spec 'deepdive 'post))
  (check-true (world-kind-is-a? spec 'deepdive 'content))
  (check-true (world-kind-is-a? spec 'deepdive 'thing))
  (check-true (world-kind-is-content? spec 'deepdive))

  (define dd-props (map prop-def-name (world-kind-properties spec 'deepdive)))
  (for ([expected '(title slug body published-on published tags repo-url)])
    (check-not-false (member expected dd-props)
                     (format "Expected inherited/own property ~a in ~a" expected dd-props)))

  (define st (make-initial-state spec))
  (define rn (world-get-thing st 'racket-notes))
  (check-not-false rn)
  (check-equal? (thing-inst-room-id rn) 'blog-home)
  (define rn-props (thing-inst-properties rn))
  (check-equal? (hash-ref rn-props 'slug) "portable-ir")
  (check-true (hash-ref rn-props 'published))
  (check-equal? (hash-ref rn-props 'tags) "racket,js")
  (check-equal? (hash-ref rn-props 'repo-url) "https://example.org/repo")

  (define exam-res (execute-action st (action 'examine 'racket-notes #f (hasheq))))
  (check-true (action-result-ok? exam-res))
  (check-equal? (action-result-messages exam-res) '("Reading post: Portable IR."))

  ;; 20-level deep chain verifies arbitrary depth without old 16-level cap
  (define deep-kinds
    (cons (kind-def 'k0 'content (list (prop-def 'p0 'text "")))
          (for/list ([i (in-range 1 21)])
            (kind-def (string->symbol (format "k~a" i))
                      (string->symbol (format "k~a" (- i 1)))
                      (list (prop-def (string->symbol (format "p~a" i)) 'text ""))))))
  (define deep-spec (world-spec "Deep" "" deep-kinds '() '() '() '() #f (hasheq)))
  (check-true (world-kind-is-a? deep-spec 'k20 'k0))
  (check-equal? (length (world-kind-properties deep-spec 'k20)) 21))

(test-case "kind inheritance cycles produce compile error and core queries are cycle-safe"
  (define self-cyc
    (compile-lsl-source
     "#lang lsl\nInclude \"blog\".\nA Loop is a kind of Loop.\n"))
  (check-false (lsl-compile-result-ok? self-cyc))
  (check-true (ormap (lambda (e) (regexp-match? #rx"(?i:circular)" (lsl-compile-error-message e)))
                     (lsl-compile-result-errors self-cyc)))

  (define two-cyc
    (compile-lsl-source
     "#lang lsl\nInclude \"blog\".\nA Alpha is a kind of Beta.\nA Beta is a kind of Alpha.\n"))
  (check-false (lsl-compile-result-ok? two-cyc))
  (check-true (ormap (lambda (e) (regexp-match? #rx"(?i:circular)" (lsl-compile-error-message e)))
                     (lsl-compile-result-errors two-cyc)))

  (define cyc-spec
    (world-spec "Cyclic" ""
                (list (kind-def 'a 'b (list (prop-def 'pa 'text "")))
                      (kind-def 'b 'a (list (prop-def 'pb 'text ""))))
                '() '() '() '() #f (hasheq)))
  (check-false (world-kind-is-a? cyc-spec 'a 'content))
  (check-equal? (map prop-def-name (world-kind-properties cyc-spec 'a)) '(pb pa)))

(test-case "format-lsl-source round-trip idempotency for Design ... using ..."
  (define canonical
    (string-append
     "#lang lsl\n\n"
     "Include \"blog\".\n"
     "Design is \"zengarden\" using \"theme/style.css\".\n"
     "Welcome is a Post with title \"Hello World\" and body \"Four lines to a deployed static blog.\".\n"))
  (define messy
    (string-append
     "#lang lsl\n"
     "Include \"blog\".\n"
     "design is \"zengarden\" USING \"theme/style.css\".\n"
     "Welcome is a Post with title \"Hello World\" and body \"Four lines to a deployed static blog.\".\n"))
  (define f1 (format-lsl-source messy))
  (check-true (lsl-format-result-ok? f1) (format "Format failed: ~s" (lsl-format-result-errors f1)))
  (check-equal? (lsl-format-result-text f1) canonical)
  (define f2 (format-lsl-source (lsl-format-result-text f1)))
  (check-true (lsl-format-result-ok? f2))
  (check-equal? (lsl-format-result-text f2) (lsl-format-result-text f1))

  ;; Lossless highlight check on Design ... using ...
  (define toks (tokenize-lsl-source canonical))
  (check-equal? (apply string-append (map (lambda (t) (hash-ref t 'text)) toks)) canonical))

(test-case "all 12 examples/*.lsl compile cleanly"
  (define lsl-files
    (sort
     (for/list ([p (in-list (directory-list examples-dir))]
                #:when (equal? (path-get-extension p) #".lsl"))
       (path->string p))
     string<=?))
  (check-equal? (length lsl-files) 12)
  (for ([fname (in-list lsl-files)])
    (define src (file->string (build-path examples-dir fname)))
    (define res (compile-lsl-source src))
    (check-true (lsl-compile-result-ok? res)
                (format "Example ~a failed to compile: ~s" fname (lsl-compile-result-errors res)))))
