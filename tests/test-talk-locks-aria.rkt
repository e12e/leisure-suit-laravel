#lang racket/base

(require rackunit
         racket/file
         racket/path
         racket/runtime-path
         racket/string
         "../core/world.rkt"
         "../core/actions.rkt"
         "../core/rulebooks.rkt"
         "../core/lsl-compiler.rkt"
         "../core/waf.rkt"
         "../core/tal-html-parse.rkt"
         "../core/tal-metal.rkt"
         "../core/tal-context.rkt"
         "../core/tal-builtins.rkt"
         "../core/aria-audit.rkt"
         (prefix-in lsl: "../lang/reader.rkt"))

(define-runtime-path examples-dir "../examples")
(define-runtime-path templates-dir "../adapters/browser/web/templates")

(define (compile-ok! src)
  (define res (compile-lsl-source src))
  (unless (lsl-compile-result-ok? res)
    (fail (format "Expected valid LSL compilation, got errors: ~s"
                  (lsl-compile-result-errors res))))
  (lsl-compile-result-spec res))

;; ---------------------------------------------------------------------------
;; 1. talkable trait + TalkNote relation + TAL/METAL Talk links
;; ---------------------------------------------------------------------------

(test-case "Include \"wiki\" declares talkable WikiPage, TalkNote kind, and Discussion relation"
  (define src
    (string-append
     "#lang lsl\n"
     "Title is \"Team Handbook\".\n"
     "Include \"wiki\".\n"
     "Home is a room at \"/\".\n"
     "Docs is a room at \"/docs\".\n"
     "Deploy Guide is a WikiPage in Docs with title \"Deploy Guide\" and slug \"deploy-guide\" and body \"Ship steps.\" and published true.\n"
     "Note One is a TalkNote in Docs with target-slug \"deploy-guide\" and author \"Alice\" and body \"Add rollback steps.\" and created-at \"2027-01-01T10:00Z\".\n"
     "Note Two is a TalkNote in Docs with target-slug \"deploy-guide\" and author \"Bob\" and body \"Added.\" and created-at \"2027-01-01T11:00Z\".\n"
     "Other Note is a TalkNote in Docs with target-slug \"other-page\" and author \"Cara\" and body \"Unrelated.\" and created-at \"2027-01-01T12:00Z\".\n"))
  (define spec (compile-ok! src))
  (check-true (world-kind-talkable? spec 'wikipage))
  (check-false (world-kind-talkable? spec 'talknote))
  (check-not-false (world-kind-def spec 'talknote))
  (define rel (world-relation-def spec 'discussion))
  (check-not-false rel)
  (check-equal? (relation-def-from-kind rel) 'wikipage)
  (check-equal? (relation-def-to-kind rel) 'talknote)
  (check-equal? (relation-def-cardinality rel) 'one-to-many)

  (define st0 (make-initial-state spec))
  (define page (world-get-thing st0 'deploy-guide))
  (define notes-by-slug (thing-talk-notes st0 page))
  (check-equal? (length notes-by-slug) 2)
  (check-equal? (map thing-inst-id notes-by-slug) '(note-one note-two))

  ;; Relation-linked TalkNote is also discovered even without matching target-slug
  (define-values (st1 rel-note)
    (world-create-thing st0 'rel-note 'talknote "Rel Note" 'docs #f
                        (hasheq 'target-slug "" 'author "Dana" 'body "Linked via relation." 'created-at "2027-01-01T13:00Z")
                        "" #f))
  (check-not-false st1)
  (define-values (st2 rel-err) (world-relate st1 'discussion 'deploy-guide 'rel-note))
  (check-false rel-err)
  (define notes-with-rel (thing-talk-notes st2 page))
  (check-equal? (length notes-with-rel) 3)
  (check-equal? (map thing-inst-id notes-with-rel) '(note-one note-two rel-note))

  ;; TAL/METAL context & wiki-handbook.html render accessible Talk link + count + notes
  (define ctx-built
    (build-tal-context
     (hasheq 'spec spec
             'title "Team Handbook"
             'baseSitePath "/u/team/hb"
             'things (world-things-list st0)
             'allThings (world-things-list st0)
             'routes (world-rooms-list spec)
             'record page
             'staticMode #f
             'isHome #f)))
  (define page-ctx (hash-ref (hash-ref ctx-built 'context) 'page))
  (check-true (hash-ref page-ctx 'talkable))
  (check-equal? (hash-ref page-ctx 'talkHref) "/u/team/hb/p/deploy-guide/talk")
  (check-equal? (hash-ref page-ctx 'talkCount) 2)
  (check-equal? (hash-ref page-ctx 'talkLabel) "Talk (2)")
  (check-true (hash-ref page-ctx 'hasTalkNotes))

  ;; Render updated wiki-handbook.html directly and check Talk link + zero TAL leaks
  (define wiki-tpl (parse-html->sxml (file->string (build-path templates-dir "wiki-handbook.html"))))
  (define rendered
    (sxml->html-string
     (render-tal-metal-sxml wiki-tpl (hash-ref ctx-built 'context) #:templates-sxml builtin-tal-templates)))
  (check-true (string-contains? rendered "href=\"/u/team/hb/p/deploy-guide/talk\""))
  (check-true (string-contains? rendered "Talk (2)"))
  (check-true (string-contains? rendered "Add rollback steps."))
  (check-false (string-contains? rendered "tal:"))
  (check-false (string-contains? rendered "metal:")))

(test-case "Explicit 'A WikiPage is talkable.' trait marks kind and child kinds talkable"
  (define src
    (string-append
     "#lang lsl\n"
     "Title is \"Custom Talk\".\n"
     "A WikiPage is a kind of content.\n"
     "A WikiPage is talkable.\n"
     "A Runbook is a kind of WikiPage.\n"
     "A Note is a kind of content.\n"
     "Desk is a room at \"/desk\".\n"
     "Allow editors to update WikiPage.\n"))
  (define spec (compile-ok! src))
  (check-true (world-kind-talkable? spec 'wikipage))
  (check-true (world-kind-talkable? spec 'runbook))
  (check-false (world-kind-talkable? spec 'note))

  ;; lang/reader.rkt round-trip preserves kind-def traits
  (define stx (lsl:read-syntax 'talk-test (open-input-string src)))
  (define parent-ns (current-namespace))
  (define ns (make-base-namespace))
  (define reader-spec
    (parameterize ([current-namespace ns])
      (namespace-attach-module parent-ns "../core/world.rkt")
      (eval stx)
      (dynamic-require ''lsl-world 'world-spec)))
  (check-true (world-kind-talkable? reader-spec 'wikipage))
  (check-true (world-kind-talkable? reader-spec 'runbook))
  (check-false (world-kind-talkable? reader-spec 'note)))

;; ---------------------------------------------------------------------------
;; 2. Partial room & route glob edit locks
;; ---------------------------------------------------------------------------

(test-case "Partial room lock ('in Runbooks') and route glob lock ('on \"/ops/*\"')"
  (define src
    (string-append
     "#lang lsl\n"
     "Title is \"Ops Portal\".\n"
     "Include \"wiki\".\n"
     "Lobby is a room at \"/lobby\".\n"
     "Runbooks is a room at \"/runbooks\".\n"
     "Ops is a room at \"/ops\".\n"
     "Welcome Doc is a WikiPage in Lobby with title \"Welcome\" and slug \"welcome\" and body \"Open.\" and published true.\n"
     "Prod Runbook is a WikiPage in Runbooks with title \"Prod\" and slug \"prod\" and body \"Locked.\" and published true.\n"
     "Incident Doc is a WikiPage in Ops with title \"Incident\" and slug \"incident\" and body \"Ops only.\" and published true.\n"
     "The player starts in Lobby.\n"
     "Allow editors to update WikiPage in Runbooks.\n"
     "Allow editors to update on \"/ops/*\".\n"))
  (define spec (compile-ok! src))
  (define policies (world-spec-allow-policies spec))
  (check-true (pair? (filter (lambda (p) (equal? (allow-policy-def-scope p) '(room runbooks))) policies)))
  (check-true (pair? (filter (lambda (p) (equal? (allow-policy-def-scope p) '(route "/ops/*"))) policies)))

  ;; Backward-compatible 4-arg allow-policy-def constructor defaults scope to #f
  (define legacy-ap (allow-policy-def 'update '(kind wikipage) "WikiPage" '(editors)))
  (check-false (allow-policy-def-scope legacy-ap))

  (define base-state (make-initial-state spec))
  (define user-state (world-set-flag base-state 'authenticated #t))
  (define editor-state (world-set-flag user-state 'editor #t))

  ;; Unlocked room/route: allowed even for unauthenticated guest
  (define lobby-ok (execute-action base-state (action 'update 'welcome-doc #f (hasheq 'body "Edited welcome."))))
  (check-true (action-result-ok? lobby-ok))

  ;; Room lock (Runbooks): denied 401 unauthenticated, 403 non-editor, allowed for editor
  (define rb-401 (execute-action base-state (action 'update 'prod-runbook #f (hasheq 'body "Hack"))))
  (check-false (action-result-ok? rb-401))
  (check-equal? (action-result-status rb-401) 401)

  (define rb-403 (execute-action user-state (action 'update 'prod-runbook #f (hasheq 'body "Hack"))))
  (check-false (action-result-ok? rb-403))
  (check-equal? (action-result-status rb-403) 403)

  (define rb-ok (execute-action editor-state (action 'update 'prod-runbook #f (hasheq 'body "Approved edit."))))
  (check-true (action-result-ok? rb-ok))

  ;; Route glob lock (on "/ops/*"): denied 401 unauthenticated, 403 non-editor, allowed for editor
  (define ops-401 (execute-action base-state (action 'update 'incident-doc #f (hasheq 'body "Hack"))))
  (check-false (action-result-ok? ops-401))
  (check-equal? (action-result-status ops-401) 401)

  (define ops-403 (execute-action user-state (action 'update 'incident-doc #f (hasheq 'body "Hack"))))
  (check-false (action-result-ok? ops-403))
  (check-equal? (action-result-status ops-403) 403)

  (define ops-ok (execute-action editor-state (action 'update 'incident-doc #f (hasheq 'body "Approved ops edit."))))
  (check-true (action-result-ok? ops-ok))

  ;; HTTP dispatch enforces route glob lock on nested route paths
  (define http-403 (dispatch-http-intent user-state 'PUT "/ops/wikipages/incident-doc" (hasheq 'body "Nope")))
  (check-false (action-result-ok? http-403))
  (check-equal? (action-result-status http-403) 403)

  (define http-ok (dispatch-http-intent editor-state 'PUT "/ops/wikipages/incident-doc" (hasheq 'body "Updated via HTTP")))
  (check-true (action-result-ok? http-ok))

  ;; Explicit route payload matching glob lock triggers denial even on Lobby entity
  (define explicit-403
    (execute-action user-state (action 'update 'welcome-doc #f (hasheq 'route "/ops/sub/item" 'body "No"))))
  (check-false (action-result-ok? explicit-403))
  (check-equal? (action-result-status explicit-403) 403)

  ;; WAF policy includes scoped route patterns cleanly
  (define waf-pol (compile-waf-policy spec))
  (define waf-pats (map waf-route-rule-pattern (waf-policy-routes waf-pol)))
  (check-not-false (member "/ops/:path*" waf-pats))
  (check-not-false (member "/p/:slug/talk" waf-pats))
  (check-true (string-contains? (waf-policy->caddy-snippet waf-pol) "/ops/*"))
  (define cf-json (waf-policy->cf-ruleset-json waf-pol))
  (define positive-rule
    (findf (lambda (r) (equal? (hash-ref r "ref") "lsl_waf_positive_routes"))
           (hash-ref cf-json "rules")))
  (check-not-false positive-rule)
  (check-true (string-contains? (hash-ref positive-rule "expression") "starts_with(http.request.uri.path, \"/ops/\")"))

  ;; Unknown room in Allow scope fails compilation cleanly
  (define bad-scope (compile-lsl-source "Title is \"Bad\".\nLobby is a room.\nAllow editors to update everything in GhostRoom.\n"))
  (check-false (lsl-compile-result-ok? bad-scope))

  ;; Invalid route glob fails compilation cleanly
  (define bad-glob (compile-lsl-source "Title is \"Bad\".\nLobby is a room.\nAllow editors to update on \"../secret/*\".\n"))
  (check-false (lsl-compile-result-ok? bad-glob))

  ;; lang/reader.rkt round-trip preserves allow-policy-def scope
  (define stx (lsl:read-syntax 'scope-test (open-input-string src)))
  (define parent-ns (current-namespace))
  (define ns (make-base-namespace))
  (define reader-spec
    (parameterize ([current-namespace ns])
      (namespace-attach-module parent-ns "../core/world.rkt")
      (eval stx)
      (dynamic-require ''lsl-world 'world-spec)))
  (define reader-scopes (map allow-policy-def-scope (world-spec-allow-policies reader-spec)))
  (check-not-false (member '(room runbooks) reader-scopes))
  (check-not-false (member '(route "/ops/*") reader-scopes)))

;; ---------------------------------------------------------------------------
;; 3. Portable SXML ARIA Auditor
;; ---------------------------------------------------------------------------

(test-case "audit-sxml-aria passes clean rendered wiki HTML with 0 errors and 0 warnings"
  (define rendered-wiki
    (sxml->html-string
     (render-tal-metal-sxml
      (parse-html->sxml (file->string (build-path templates-dir "wiki-handbook.html")))
      (hasheq 'site (hasheq 'title "Northwind"
                            'subtitle "Handbook"
                            'footerNote "Public docs"
                            'hideAudio #f
                            'homeHref "/index.html")
              'nav (hasheq 'primary (list (hasheq 'label "Home" 'href "/index.html" 'ariaCurrent "page"))
                           'sections (list (hasheq 'label "Docs"
                                                   'items (list (hasheq 'title "Intro"
                                                                        'href "/p/intro"
                                                                        'ariaCurrent "page")))))
              'page (hasheq 'docTitle "Intro — Northwind"
                            'title "Intro"
                            'sectionName "Docs"
                            'bodyHtml "<h2>Overview</h2><p>Accessible page.</p>"
                            'versionLabel "v1"
                            'updatedLabel ""
                            'showSearch #t
                            'hasCards #f
                            'cards '()
                            'hasBacklinks #f
                            'backlinks '()
                            'hasToc #f
                            'toc '()
                            'hasGallery #t
                            'gallery (list (hasheq 'id "shot-1"
                                                   'href "#shot-1"
                                                   'src "./assets/plate.webp"
                                                   'alt "Main workspace"
                                                   'caption "Workspace"
                                                   'hasCaption #t
                                                   'prevHref "#shot-1"
                                                   'nextHref "#shot-1"
                                                   'closeHref "#tal-gallery"
                                                   'indexLabel "1 / 1"
                                                   'hasNav #f))
                            'hasRevisions #f
                            'revisionCount 0
                            'revisions '()
                            'talkable #t
                            'talkHref "/p/intro/talk"
                            'talkCount 1
                            'talkLabel "Talk (1)"
                            'hasTalkNotes #f
                            'talkNotes '())
              'xfa (hasheq 'signIn "" 'edit "" 'sponsor "" 'sponsorLabel ""))
      #:templates-sxml builtin-tal-templates)))
  (define clean-sxml (parse-html->sxml rendered-wiki))
  (define report (audit-sxml-aria clean-sxml))
  (check-true (hash-ref report 'ok) (format "Unexpected findings: ~s" (hash-ref report 'findings)))
  (check-equal? (hash-ref report 'errorCount) 0)
  (check-equal? (hash-ref report 'warningCount) 0)
  (check-equal? (aria-report->spoken-text report)
                "ARIA audit passed with 0 errors and 0 warnings.")
  (define js (aria-report->jsexpr report))
  (check-true (hash-ref js 'ok))
  (check-equal? (hash-ref js 'errorCount) 0))

(test-case "audit-sxml-aria detects missing main, skipped heading, missing alt, unlabeled input, empty button, and unlabeled lightbox-close"
  (define broken-sxml
    '(*TOP*
      (html
       (body
        (h1 "Title")
        (h3 "Skipped heading")
        (img (@ (src "photo.png")))
        (img (@ (src "decor.png") (alt "") (role "presentation")))
        (input (@ (id "orphan") (type "text")))
        (button (@ (type "button")))
        (a (@ (href "/empty")))
        (a (@ (class "lightbox-close") (href "#gallery")) "×")))))
  (define report (audit-sxml-aria broken-sxml))
  (check-false (hash-ref report 'ok))
  (define codes (map (lambda (f) (hash-ref f 'code)) (hash-ref report 'findings)))
  (check-not-false (member "missing-landmark-main" codes))
  (check-not-false (member "heading-skip" codes))
  (check-not-false (member "img-missing-alt" codes))
  (check-not-false (member "form-control-unlabeled" codes))
  (check-not-false (member "button-empty-name" codes))
  (check-not-false (member "link-empty-name" codes))
  (check-not-false (member "lightbox-close-unlabeled" codes))
  ;; Decorative image with empty alt and role="presentation" must NOT warn
  (check-false (member "img-empty-alt" codes))
  (define spoken (aria-report->spoken-text report))
  (check-true (string-contains? spoken "ARIA audit found"))
  (check-true (string-contains? spoken "First error:")))

;; ---------------------------------------------------------------------------
;; 4. All 12 examples/*.lsl compile cleanly
;; ---------------------------------------------------------------------------

(test-case "All 12 examples/*.lsl compile cleanly"
  (define lsl-files
    (sort
     (filter (lambda (p) (string-suffix? (path->string p) ".lsl"))
             (directory-list examples-dir))
     string<?
     #:key path->string))
  (check-equal? (length lsl-files) 12)
  (for ([f (in-list lsl-files)])
    (define src (file->string (build-path examples-dir f)))
    (define res (compile-lsl-source src))
    (check-true (lsl-compile-result-ok? res)
                (format "Example ~a failed to compile: ~s" f (lsl-compile-result-errors res)))))
