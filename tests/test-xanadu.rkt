#lang racket/base

(require rackunit
         racket/string
         "../core/world.rkt"
         "../core/stdlib.rkt"
         "../core/lsl-compiler.rkt"
         "../core/format.rkt"
         "../core/waf.rkt")

(define sample-sha256
  "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef")

(define other-sha256
  "fedcba9876543210fedcba9876543210fedcba9876543210fedcba9876543210")

(test-case "LSL Include stage, Link exit, Transclude + sha256, and format-lsl-source round-trip"
  (define src
    (string-append
     "#lang lsl\n\n"
     "Title is \"Xanadu Hub\".\n"
     "Lobby is a room at \"/lobby\".\n"
     "Library is a room at \"/library\".\n"
     "The player starts in Lobby.\n"
     "Include stage \"@ada/garden-world/courtyard\" at \"/portal/garden\" east of Lobby.\n"
     "Link exit west to \"@bob/tea-house/parlor\" of Lobby.\n"
     "Link exit north to \"@carol/vault/reading-room\".\n"
     "Transclude kinds from \"@ada/garden-world@v2\".\n"
     "Transclude \"Field Notes\" from \"@bob/tea-house@v3\" sha256 \"" sample-sha256 "\" in Library.\n"))

  (define res (compile-lsl-source src))
  (check-true (lsl-compile-result-ok? res) (format "Compile failed: ~s" (lsl-compile-result-errors res)))
  (define spec (lsl-compile-result-spec res))
  (check-true (world-spec? spec))

  (define sls (world-spec-stage-links spec))
  (check-equal? (length sls) 3)

  (define sl0 (list-ref sls 0))
  (check-equal? (stage-link-def-kind sl0) 'include-stage)
  (check-equal? (stage-link-def-handle sl0) "ada")
  (check-equal? (stage-link-def-site-slug sl0) "garden-world")
  (check-equal? (stage-link-def-target-room sl0) "courtyard")
  (check-equal? (stage-link-def-mount-route sl0) "/portal/garden")
  (check-equal? (stage-link-def-direction sl0) 'east)
  (check-equal? (stage-link-def-from-room-id sl0) 'lobby)

  (define sl1 (list-ref sls 1))
  (check-equal? (stage-link-def-kind sl1) 'link-exit)
  (check-equal? (stage-link-def-direction sl1) 'west)
  (check-equal? (stage-link-def-from-room-id sl1) 'lobby)
  (check-equal? (stage-link-def-mount-route sl1) #f)
  (check-equal? (stage-link-def-handle sl1) "bob")
  (check-equal? (stage-link-def-site-slug sl1) "tea-house")
  (check-equal? (stage-link-def-target-room sl1) "parlor")

  ;; Link exit without explicit `of <Room>` binds to current room context (Library)
  (define sl2 (list-ref sls 2))
  (check-equal? (stage-link-def-kind sl2) 'link-exit)
  (check-equal? (stage-link-def-direction sl2) 'north)
  (check-equal? (stage-link-def-from-room-id sl2) 'library)

  ;; Directional exit registration on Lobby and Library
  (define lobby-exits (room-def-exits (world-room spec 'lobby)))
  (check-equal? (hash-ref lobby-exits 'east) "/portal/garden")
  (check-equal? (hash-ref lobby-exits 'west) "@bob/tea-house/parlor")
  (define lib-exits (room-def-exits (world-room spec 'library)))
  (check-equal? (hash-ref lib-exits 'north) "@carol/vault/reading-room")

  ;; Transclusion references
  (define trs (world-spec-transclusions spec))
  (check-equal? (length trs) 2)
  (define tr0 (list-ref trs 0))
  (check-equal? (transclusion-ref-scope tr0) "kinds")
  (check-equal? (transclusion-ref-handle tr0) "ada")
  (check-equal? (transclusion-ref-site-slug tr0) "garden-world")
  (check-equal? (transclusion-ref-version tr0) 2)
  (check-false (transclusion-ref-sha256 tr0))
  (check-false (transclusion-ref-room-id tr0))

  (define tr1 (list-ref trs 1))
  (check-equal? (transclusion-ref-scope tr1) "Field Notes")
  (check-equal? (transclusion-ref-handle tr1) "bob")
  (check-equal? (transclusion-ref-site-slug tr1) "tea-house")
  (check-equal? (transclusion-ref-version tr1) 3)
  (check-equal? (transclusion-ref-sha256 tr1) sample-sha256)
  (check-equal? (transclusion-ref-room-id tr1) 'library)

  ;; format-lsl-source round-trip preserves Xanadu statements & compiles identically
  (define messy-src
    (string-append
     "#lang   lsl\n"
     "Title   is   \"Xanadu Hub\" .\n"
     "Lobby   is   a   room   at   \"/lobby\" .\n"
     "The   player   starts   in   Lobby .\n"
     "Include   stage   \"@ada/garden-world/courtyard\"   at   \"/portal/garden\"   east   of   Lobby .\n"
     "Link   exit   west   to   \"@bob/tea-house/parlor\"   of   Lobby .\n"
     "Transclude   kinds   from   \"@ada/garden-world@v2\"   sha256   \"" sample-sha256 "\" .\n"))
  (define fmt1 (format-lsl-source messy-src))
  (check-true (lsl-format-result-ok? fmt1) (format "Format failed: ~s" (lsl-format-result-errors fmt1)))
  (define fmt-text (lsl-format-result-text fmt1))
  (check-true (string-contains? fmt-text "Include stage \"@ada/garden-world/courtyard\" at \"/portal/garden\" east of Lobby."))
  (check-true (string-contains? fmt-text "Link exit west to \"@bob/tea-house/parlor\" of Lobby."))
  (check-true (string-contains? fmt-text (string-append "Transclude kinds from \"@ada/garden-world@v2\" sha256 \"" sample-sha256 "\".")))
  ;; Idempotent on second format pass and compiles cleanly
  (define fmt2 (format-lsl-source fmt-text))
  (check-true (lsl-format-result-ok? fmt2))
  (check-equal? (lsl-format-result-text fmt2) fmt-text)
  (check-true (lsl-compile-result-ok? (compile-lsl-source fmt-text)))

  ;; Invalid Xanadu syntax rejected cleanly
  (define bad-sha
    (compile-lsl-source
     (string-append
      "Title is \"Bad\".\nLobby is a room at \"/lobby\".\n"
      "Transclude kinds from \"@ada/garden-world@v0\".\n")))
  (check-false (lsl-compile-result-ok? bad-sha))
  (define bad-mount
    (compile-lsl-source
     (string-append
      "Title is \"Bad Mount\".\nLobby is a room at \"/lobby\".\n"
      "Include stage \"@ada/garden-world/courtyard\" at \"//evil.example/x\" east of Lobby.\n")))
  (check-false (lsl-compile-result-ok? bad-mount)))

(test-case "core/format.rkt parses and safely renders [[transclude:...]] and [[world:...]]"
  (define x-tr (parse-xanadu-wikilink (string-append "[[transclude:@ada/wiki/p/hello-world@v2#sha256=" sample-sha256 "]]")))
  (check-pred xanadu-transclude? x-tr)
  (check-equal? (xanadu-transclude-handle x-tr) "ada")
  (check-equal? (xanadu-transclude-site-slug x-tr) "wiki")
  (check-equal? (xanadu-transclude-record-slug x-tr) "hello-world")
  (check-equal? (xanadu-transclude-version x-tr) 2)
  (check-equal? (xanadu-transclude-sha256 x-tr) sample-sha256)

  (define x-wr (parse-xanadu-wikilink "[[world:@bob/tea-house/parlor|Visit Tea House]]"))
  (check-pred stage-link? x-wr)
  (check-equal? (stage-link-handle x-wr) "bob")
  (check-equal? (stage-link-site-slug x-wr) "tea-house")
  (check-equal? (stage-link-room-slug x-wr) "parlor")
  (check-equal? (stage-link-label x-wr) "Visit Tea House")

  (define md
    (string-append
     "See [[transclude:@ada/wiki/p/hello-world@v2#sha256=" sample-sha256 "]] "
     "and [[transclude:@ada/wiki/p/secret-note@v1]] "
     "and [[transclude:@ada/wiki/p/tampered@v1#sha256=" sample-sha256 "]] "
     "plus [[world:@bob/tea-house/parlor|Enter Parlor]].\n\n"
     "```lsl\n[[transclude:@ignored/in-code/p/x@v1]]\n```"))
  (define extracted (extract-xanadu-links md))
  (check-equal? (length extracted) 4)

  (define recs
    (list
     (hasheq 'id "x1"
             'xanadu-source "@ada/wiki/p/hello-world@v2"
             'body "Clean <script>alert(1)</script> prose."
             'sha256 sample-sha256
             'latest-version 3)
     (hasheq 'id "x2"
             'xanadu-source "@ada/wiki/p/secret-note@v1"
             'status "quarantined"
             'body "Should never be shown.")
     (hasheq 'id "x3"
             'xanadu-source "@ada/wiki/p/tampered@v1"
             'sha256 other-sha256
             'body "Should be blocked on hash mismatch.")))

  (define html (markdown->html md recs))
  (check-true (string-contains? html "class=\"xanadu-transclusion\""))
  (check-true (string-contains? html "data-xanadu-source=\"@ada/wiki/p/hello-world\""))
  (check-true (string-contains? html "data-xanadu-version=\"v2\""))
  (check-true (string-contains? html (string-append "data-xanadu-sha256=\"" sample-sha256 "\"")))
  (check-true (string-contains? html "data-xanadu-update=\"v3\""))
  (check-true (string-contains? html "Update to v3"))
  (check-false (string-contains? html "<script>"))
  (check-true (string-contains? html "&lt;script&gt;alert(1)&lt;/script&gt;"))

  ;; Quarantine tombstone & sha256 mismatch
  (check-true (string-contains? html "[Transclusion unavailable: @ada/wiki/p/secret-note quarantined or unpublished]"))
  (check-false (string-contains? html "Should never be shown."))
  (check-true (string-contains? html "[Transclusion blocked: SHA-256 checksum mismatch]"))
  (check-false (string-contains? html "Should be blocked on hash mismatch."))

  ;; Stage link button without javascript: URL
  (check-true (string-contains? html "<button type=\"button\" class=\"stage-portal-link\""))
  (check-true (string-contains? html "data-stage-handle=\"bob\""))
  (check-true (string-contains? html "data-stage-slug=\"tea-house\""))
  (check-true (string-contains? html "data-stage-room=\"parlor\""))
  (check-true (string-contains? html ">Enter Parlor</button>")))

(test-case "core/waf.rkt derives Xanadu stage-link and transclusion routes"
  (define src
    (string-append
     "Title is \"WAF Xanadu\".\n"
     "Lobby is a room at \"/lobby\".\n"
     "Include stage \"@ada/garden-world/courtyard\" at \"/portal/garden\" east of Lobby.\n"
     "Transclude kinds from \"@ada/garden-world@v1\".\n"))
  (define res (compile-lsl-source src))
  (check-true (lsl-compile-result-ok? res))
  (define policy (compile-waf-policy (lsl-compile-result-spec res) #:mode "enforce"))
  (define patterns (map waf-route-rule-pattern (waf-policy-routes policy)))
  (check-not-false (member "/portal/garden" patterns))
  (check-not-false (member "/api/sites/public/:handle/:slug/stage" patterns))
  (check-not-false (member "/api/sites/public/:handle/:slug/transclude/:record" patterns))

  (define d-mount (waf-evaluate-request policy (make-waf-request #:method "GET" #:raw-path "/portal/garden")))
  (check-true (waf-decision-allow? d-mount))

  (define d-stage
    (waf-evaluate-request policy (make-waf-request #:method "GET" #:raw-path "/api/sites/public/ada/garden-world/stage?room=courtyard")))
  (check-true (waf-decision-allow? d-stage))

  (define d-tr
    (waf-evaluate-request policy (make-waf-request #:method "GET" #:raw-path (string-append "/api/sites/public/ada/garden-world/transclude/welcome?version=1&sha256=" sample-sha256))))
  (check-true (waf-decision-allow? d-tr))

  ;; Disallowed query param on transclude endpoint still blocked
  (define d-bad-q
    (waf-evaluate-request policy (make-waf-request #:method "GET" #:raw-path "/api/sites/public/ada/garden-world/transclude/welcome?evil=1")))
  (check-false (waf-decision-allow? d-bad-q))
  (check-equal? (waf-decision-status d-bad-q) 400))

(test-case "core/stdlib.rkt terminal fragment places Terminal in start room while preserving off-stage items"
  (check-not-false (member "terminal" (stdlib-fragment-names)))
  (check-true (string? (lookup-stdlib-fragment "terminal")))

  (define src
    (string-append
     "Title is \"Terminal Placement Test\".\n"
     "Include \"terminal\".\n"
     "Lobby is a room at \"/lobby\".\n"
     "Backroom is a room at \"/back\".\n"
     "Secret Key is a thing.\n"
     "The player starts in Backroom.\n"))
  (define res (compile-lsl-source src))
  (check-true (lsl-compile-result-ok? res) (format "Compile failed: ~s" (lsl-compile-result-errors res)))
  (define spec (lsl-compile-result-spec res))
  (define st (make-initial-state spec))
  (define term (world-get-thing st 'terminal))
  (define secret-key (world-get-thing st 'secret-key))
  (check-not-false term)
  (check-equal? (thing-inst-room-id term) 'backroom)
  (check-false (thing-inst-portable? term))
  (check-not-false secret-key)
  (check-false (thing-inst-room-id secret-key))

  ;; Host world defining Terminal explicitly overrides/merges without duplicate error
  (define src-custom
    (string-append
     "Title is \"Custom Terminal\".\n"
     "Include \"terminal\".\n"
     "Lobby is a room at \"/lobby\".\n"
     "Terminal is a scenery in Lobby.\n"
     "The description of Terminal is \"Custom host terminal.\".\n"
     "The player starts in Lobby.\n"))
  (define res-custom (compile-lsl-source src-custom))
  (check-true (lsl-compile-result-ok? res-custom))
  (define st-custom (make-initial-state (lsl-compile-result-spec res-custom)))
  (check-equal? (thing-inst-description (world-get-thing st-custom 'terminal)) "Custom host terminal."))
