#lang racket/base

(require rackunit
         racket/file
         racket/port
         racket/runtime-path
         racket/string
         racket/system
         setup/dirs
         "../core/world.rkt"
         "../core/actions.rkt"
         "../core/rulebooks.rkt"
         "../core/parser.rkt"
         (prefix-in bar: "../examples/leftys-crud-bar.lsl")
         (prefix-in blog: "../examples/blog-wiki.lsl")
         (prefix-in linkedin: "../examples/tiny-linkedin.lsl"))

(define-runtime-path bar-lsl-path "../examples/leftys-crud-bar.lsl")
(define-runtime-path blog-lsl-path "../examples/blog-wiki.lsl")
(define-runtime-path linkedin-lsl-path "../examples/tiny-linkedin.lsl")
(define-runtime-path oregon-lsl-path "../examples/oregon-trail.lsl")
(define-runtime-path larry-lsl-path "../examples/where-in-the-world-is-larry.lsl")
(define-runtime-path chirper-lsl-path "../examples/chirper.lsl")
(define-runtime-path rss-lsl-path "../examples/rss-reader.lsl")
(define-runtime-path client-lsl-path "../examples/client-homepage.lsl")
(define-runtime-path workshop-lsl-path "../examples/webapp-tutorial.lsl")
(define-runtime-path nsfw-lsl-path "../examples/nsfw-catalog.lsl")

(define (run-cmd state text)
  (define parsed (parse-command state text))
  (check-pred parse-ok? parsed (format "Expected parse-ok for command ~s, got ~s" text parsed))
  (execute-action state (parse-ok-action parsed)))

(define (find-created-id res)
  (for/first ([d (in-list (action-result-diffs res))]
              #:when (equal? (hash-ref d "type" #f) "create"))
    (string->symbol (hash-ref d "id"))))

(define (find-racks-exe)
  (define user-bin (find-user-console-bin-dir))
  (define sys-bin (find-console-bin-dir))
  (or (and user-bin (file-exists? (build-path user-bin "racks")) (build-path user-bin "racks"))
      (and sys-bin (file-exists? (build-path sys-bin "racks")) (build-path sys-bin "racks"))
      (find-executable-path "racks")))

;; ---------------------------------------------------------------------------
;; 1. Leftys CRUD Bar (v2 Bar Map update + v1 compatibility)
;; ---------------------------------------------------------------------------

(test-case "leftys-crud-bar preserves v1 backdrops/rules and adds The Bar Map"
  (check-true (world-spec? bar:world-spec))
  (check-equal? (length (world-spec-rules bar:world-spec)) 81)

  (define alley (world-room bar:world-spec 'back-alley))
  (define bar (world-room bar:world-spec 'leftys-bar))
  (define vip (world-room bar:world-spec 'vip-lounge))
  (check-equal? (room-def-backdrop alley) "alley.svg")
  (check-equal? (room-def-backdrop bar) "bar.svg")
  (check-equal? (room-def-backdrop vip) "vip.svg")
  (check-equal? (hash-ref (room-def-hotspots alley) 'bar-map)
                (hotspot-def 78 38 12 16))

  (define s0 (bar:make-world-state))
  (define bar-map (world-get-thing s0 'bar-map))
  (check-not-false bar-map)
  (check-equal? (thing-inst-kind bar-map) 'map)
  (check-true (world-kind-is-a? bar:world-spec 'map 'thing))
  (check-equal? (world-spec-subtitle bar:world-spec) "Sierra AGI/SCI + RESTful CRUD Adventure")
  (check-equal? (world-spec-default-mode bar:world-spec) "adventure")
  (check-equal? (world-spec-default-scope bar:world-spec) "room")
  (check-equal? (world-spec-theme bar:world-spec) "sci")
  (check-equal? (world-spec-map-title bar:world-spec) "Bar Map")
  (check-equal? (world-spec-soundtrack bar:world-spec) "concorde-first-class")
  (check-equal? (world-spec-status-kinds bar:world-spec) '(guest drink))
  (check-equal? (room-def-soundtrack alley) "mach2-midnight")
  (check-equal? (hash-ref (room-def-exit-hotspots alley) 'west) (hotspot-def 3 32 11 46))
  (check-equal? (thing-inst-room-id bar-map) 'back-alley)
  (check-true (thing-inst-portable? bar-map))
  (check-true (string-contains? (thing-inst-description bar-map) "/alley"))
  (check-true (string-contains? (thing-inst-description bar-map) "/bar"))
  (check-true (string-contains? (thing-inst-description bar-map) "/vip"))

  (define r-exam (run-cmd s0 "examine bar map"))
  (check-true (action-result-ok? r-exam))
  (check-equal? (action-result-status r-exam) 200)
  (check-true (string-contains? (car (action-result-messages r-exam)) "/vip"))

  (define r-take (run-cmd (action-result-state r-exam) "take bar map"))
  (check-true (action-result-ok? r-take))
  (check-equal? (action-result-status r-take) 200)
  (check-equal? (thing-inst-owner-id (world-get-thing (action-result-state r-take) 'bar-map))
                'player)

  ;; Ensure existing ID Card parsing still resolves cleanly without ambiguity
  (define r-take-id (run-cmd (action-result-state r-take) "take ID card"))
  (check-true (action-result-ok? r-take-id))
  (check-equal? (thing-inst-owner-id (world-get-thing (action-result-state r-take-id) 'id-card))
                'player))

;; ---------------------------------------------------------------------------
;; 2. Blog & Wiki Example
;; ---------------------------------------------------------------------------

(test-case "blog-wiki compiles with /site /wiki /drafts, Table-of-Contents, auth guards, and CRUD"
  (check-true (world-spec? blog:world-spec))
  (check-equal? (world-spec-title blog:world-spec) "LSL Blog & Wiki")
  (check-true (> (string-length (world-spec-intro blog:world-spec)) 0))

  (check-true (world-kind-is-a? blog:world-spec 'post 'thing))
  (check-true (world-kind-is-a? blog:world-spec 'post 'content))
  (check-true (world-kind-is-a? blog:world-spec 'wikipage 'thing))
  (check-true (world-kind-is-a? blog:world-spec 'wikipage 'content))
  (check-true (world-kind-is-content? blog:world-spec 'post))
  (check-true (world-kind-is-content? blog:world-spec 'wikipage))
  (check-false (world-kind-is-content? blog:world-spec 'thing))
  (check-equal? (map prop-def-name (world-kind-properties blog:world-spec 'post))
                '(title slug body published))
  (check-equal? (map prop-def-type (world-kind-properties blog:world-spec 'post))
                '(text unique-slug markdown boolean))
  (check-equal? (map prop-def-name (world-kind-properties blog:world-spec 'wikipage))
                '(title slug body published))

  (define site-room (world-find-room-by-route blog:world-spec "/site"))
  (define wiki-room (world-find-room-by-route blog:world-spec "/wiki"))
  (define drafts-room (world-find-room-by-route blog:world-spec "/drafts"))
  (check-not-false site-room)
  (check-not-false wiki-room)
  (check-not-false drafts-room)
  (check-equal? (room-def-backdrop site-room) "site.svg")
  (check-equal? (room-def-backdrop wiki-room) "wiki.svg")
  (check-equal? (room-def-backdrop drafts-room) "drafts.svg")
  (check-equal? (hash-ref (room-def-exits site-room) 'east) (room-def-id wiki-room))
  (check-equal? (hash-ref (room-def-exits wiki-room) 'west) (room-def-id site-room))
  (check-equal? (hash-ref (room-def-exits site-room) 'north) (room-def-id drafts-room))
  (check-equal? (hash-ref (room-def-exits drafts-room) 'south) (room-def-id site-room))

  (define s0 (blog:make-world-state))
  (check-equal? (world-state-current-room s0) 'editorial-desk)
  (check-false (world-flag s0 'authenticated #t))

  (define toc (world-get-thing s0 'table-of-contents))
  (define badge (world-get-thing s0 'author-badge))
  (define ada (world-get-thing s0 'ada))
  (define post1 (world-get-thing s0 'racket-dispatch))
  (define wiki1 (world-get-thing s0 'rulebook-reference))
  (define draft1 (world-get-thing s0 'wasm-roadmap-draft))
  (check-not-false toc)
  (check-equal? (thing-inst-kind toc) 'map)
  (check-equal? (world-spec-default-mode blog:world-spec) "browse")
  (check-equal? (world-spec-default-scope blog:world-spec) "all")
  (check-equal? (world-spec-theme blog:world-spec) "editorial")
  (check-equal? (world-spec-map-title blog:world-spec) "Table of Contents")
  (check-equal? (world-spec-status-kinds blog:world-spec) '(post wikipage))
  (check-equal? (hash-ref (room-def-exit-hotspots site-room) 'east) (hotspot-def 87 34 11 40))
  (check-not-false badge)
  (check-not-false ada)
  (check-false (thing-inst-portable? ada))
  (check-not-false post1)
  (check-equal? (hash-ref (thing-inst-properties post1) 'published) #t)
  (check-not-false wiki1)
  (check-not-false draft1)
  (check-equal? (hash-ref (thing-inst-properties draft1) 'published) #f)

  ;; Map / TOC and unauthenticated NPC dialogue
  (define r-use-toc (run-cmd s0 "use table of contents"))
  (check-true (action-result-ok? r-use-toc))
  (check-true (string-contains? (car (action-result-messages r-use-toc)) "/wiki"))
  (check-true (string-contains? (car (action-result-messages r-use-toc)) "/drafts"))

  (define r-talk-pre (run-cmd s0 "talk to ada"))
  (check-true (action-result-ok? r-talk-pre))
  (check-true (string-contains? (car (action-result-messages r-talk-pre)) "Author Badge"))

  ;; Unauthenticated 401 guards
  (define r-drafts-denied (run-cmd s0 "north"))
  (check-false (action-result-ok? r-drafts-denied))
  (check-equal? (action-result-status r-drafts-denied) 401)

  (define r-http-drafts-denied (dispatch-http-intent s0 "GET" "/drafts"))
  (check-false (action-result-ok? r-http-drafts-denied))
  (check-equal? (action-result-status r-http-drafts-denied) 401)

  (define r-post-denied (run-cmd s0 "create post \"Blocked\""))
  (check-false (action-result-ok? r-post-denied))
  (check-equal? (action-result-status r-post-denied) 401)

  (define r-http-post-denied
    (dispatch-http-intent s0 "POST" "/site/posts" (hasheq 'title "Blocked")))
  (check-false (action-result-ok? r-http-post-denied))
  (check-equal? (action-result-status r-http-post-denied) 401)

  (define r-del-denied (run-cmd s0 "delete racket dispatch"))
  (check-false (action-result-ok? r-del-denied))
  (check-equal? (action-result-status r-del-denied) 401)

  ;; Unlock via Author Badge
  (define r-take-badge (run-cmd s0 "take author badge"))
  (check-true (action-result-ok? r-take-badge))
  (define r-use-badge (run-cmd (action-result-state r-take-badge) "use author badge"))
  (check-true (action-result-ok? r-use-badge))
  (define s-auth (action-result-state r-use-badge))
  (check-true (world-flag s-auth 'authenticated #f))

  ;; Drafts Archive unlocked + CRUD lifecycle via HTTP intents
  (define r-http-drafts-ok (dispatch-http-intent s-auth "GET" "/drafts"))
  (check-true (action-result-ok? r-http-drafts-ok))
  (check-equal? (action-result-status r-http-drafts-ok) 200)

  (define r-create-post
    (dispatch-http-intent s-auth
                          "POST"
                          "/site/posts"
                          (hasheq 'name "Release Dispatch"
                                  'title "Release Notes"
                                  'slug "release-notes"
                                  'body "Multi-world showcase live."
                                  'published #t)))
  (check-true (action-result-ok? r-create-post))
  (check-equal? (action-result-status r-create-post) 201)
  (define created-post-id (find-created-id r-create-post))
  (check-not-false created-post-id)
  (define s-post-created (action-result-state r-create-post))
  (check-equal? (hash-ref (thing-inst-properties (world-get-thing s-post-created created-post-id)) 'slug)
                "release-notes")

  (define r-update-post
    (dispatch-http-intent s-post-created
                          "PUT"
                          (string-append "/site/posts/" (symbol->string created-post-id))
                          (hasheq 'published #f)))
  (check-true (action-result-ok? r-update-post))
  (check-equal? (action-result-status r-update-post) 200)
  (define s-post-updated (action-result-state r-update-post))
  (check-false (hash-ref (thing-inst-properties (world-get-thing s-post-updated created-post-id)) 'published))

  (define r-delete-post
    (dispatch-http-intent s-post-updated
                          "DELETE"
                          (string-append "/site/posts/" (symbol->string created-post-id))))
  (check-true (action-result-ok? r-delete-post))
  (check-equal? (action-result-status r-delete-post) 200)
  (check-false (world-get-thing (action-result-state r-delete-post) created-post-id))

  ;; WikiPage create + delete
  (define r-create-wiki
    (dispatch-http-intent (action-result-state r-delete-post)
                          "POST"
                          "/wiki/wikipages"
                          (hasheq 'name "Deploy Notes"
                                  'title "Deployment Guide"
                                  'slug "deployment-guide"
                                  'body "Static ES6 bundle deployment."
                                  'published #t)))
  (check-true (action-result-ok? r-create-wiki))
  (check-equal? (action-result-status r-create-wiki) 201)
  (define created-wiki-id (find-created-id r-create-wiki))
  (define r-delete-wiki
    (dispatch-http-intent (action-result-state r-create-wiki)
                          "DELETE"
                          (string-append "/wiki/wikipages/" (symbol->string created-wiki-id))))
  (check-true (action-result-ok? r-delete-wiki))
  (check-equal? (action-result-status r-delete-wiki) 200)

  ;; Guided editorial loop (Feature #19): redlink in wasm-roadmap-draft + Ada quest progression
  (define draft-body (hash-ref (thing-inst-properties draft1) 'body))
  (check-true (string-contains? draft-body "[[Portable Compiler Notes]]"))
  (check-true (string-contains? draft-body "[[WASM Target Notes]]"))

  ;; Optionality: creating a WikiPage after badge unlock works without talking to Ada first
  (define r-opt-create
    (dispatch-http-intent s-auth
                          "POST"
                          "/wiki/wikipages"
                          (hasheq 'title "Direct Optional Page"
                                  'slug "direct-optional-page"
                                  'body "Created without Ada dialogue."
                                  'published #t)))
  (check-true (action-result-ok? r-opt-create))
  (check-equal? (action-result-status r-opt-create) 201)

  ;; Post-auth Ada guidance -> redlink resolution -> draft publish -> serialization -> unpublish
  (define r-talk-mid (run-cmd s-auth "talk to ada"))
  (check-true (action-result-ok? r-talk-mid))
  (define mid-msg (car (action-result-messages r-talk-mid)))
  (check-true (string-contains? mid-msg "/drafts"))
  (check-true (string-contains? (string-downcase mid-msg) "redlink"))

  (define r-resolve-redlink
    (dispatch-http-intent (action-result-state r-talk-mid)
                          "POST"
                          "/wiki/wikipages"
                          (hasheq 'title "WASM Target Notes"
                                  'slug "wasm-target-notes"
                                  'body "Target notes for WASM packaging."
                                  'published #t)))
  (check-true (action-result-ok? r-resolve-redlink))
  (check-true (world-flag (action-result-state r-resolve-redlink) 'redlink-resolved #f))
  (check-false (world-flag (action-result-state r-resolve-redlink) 'draft-published #f))

  ;; Duplicate slug 422 refusal must not alter quest flags
  (define r-dup-422
    (dispatch-http-intent s-auth
                          "POST"
                          "/wiki/wikipages"
                          (hasheq 'title "Duplicate"
                                  'slug "rulebook-lifecycle"
                                  'body "Duplicate slug."
                                  'published #t)))
  (check-false (action-result-ok? r-dup-422))
  (check-equal? (action-result-status r-dup-422) 422)
  (check-false (world-flag (action-result-state r-dup-422) 'redlink-resolved #f))

  (define r-publish-draft
    (dispatch-http-intent (action-result-state r-resolve-redlink)
                          "PUT"
                          "/drafts/posts/wasm-roadmap-draft"
                          (hasheq 'published #t)))
  (check-true (action-result-ok? r-publish-draft))
  (define s-quest-done (action-result-state r-publish-draft))
  (check-true (world-flag s-quest-done 'redlink-resolved #f))
  (check-true (world-flag s-quest-done 'draft-published #f))

  (define r-talk-done (run-cmd s-quest-done "talk to ada"))
  (check-true (action-result-ok? r-talk-done))
  (define done-msg (car (action-result-messages r-talk-done)))
  (check-true (string-contains? done-msg "published live"))
  (check-not-equal? done-msg mid-msg)

  ;; Serialization round-trip preserves quest flags and completion dialogue
  (define saved-data (world-state->data s-quest-done))
  (define restored-state (data->world-state blog:world-spec saved-data))
  (define r-talk-restored (run-cmd restored-state "talk to ada"))
  (check-equal? (car (action-result-messages r-talk-restored)) done-msg)

  ;; Unpublishing reverts draft-published
  (define r-unpublish-draft
    (dispatch-http-intent restored-state
                          "PUT"
                          "/drafts/posts/wasm-roadmap-draft"
                          (hasheq 'published #f)))
  (check-true (action-result-ok? r-unpublish-draft))
  (check-false (world-flag (action-result-state r-unpublish-draft) 'draft-published #f)))

;; ---------------------------------------------------------------------------
;; 3. Tiny LinkedIn Example
;; ---------------------------------------------------------------------------

(test-case "tiny-linkedin compiles with /lobby /rolodex /cv, Yellow Pages, relations, and CRUD"
  (check-true (world-spec? linkedin:world-spec))
  (check-equal? (world-spec-title linkedin:world-spec) "Tiny LinkedIn")
  (check-true (> (string-length (world-spec-intro linkedin:world-spec)) 0))

  (check-true (world-kind-is-a? linkedin:world-spec 'contact 'person))
  (check-true (world-kind-is-a? linkedin:world-spec 'webpage 'thing))
  (check-true (world-kind-is-a? linkedin:world-spec 'experience 'thing))
  (check-equal? (map prop-def-name (world-kind-properties linkedin:world-spec 'contact))
                '(name headline company website email photo))
  (check-true (prop-type-required?
               (prop-def-type
                (find-prop-def (world-kind-properties linkedin:world-spec 'contact) 'name))))
  (check-equal? (map prop-def-name (world-kind-properties linkedin:world-spec 'webpage))
                '(title url summary))
  (check-equal? (map prop-def-name (world-kind-properties linkedin:world-spec 'experience))
                '(role company years skills))
  (check-equal? (map prop-def-type (world-kind-properties linkedin:world-spec 'experience))
                '(text text number text))

  (define conn-rel (world-relation-def linkedin:world-spec 'connection))
  (define end-rel (world-relation-def linkedin:world-spec 'endorsement))
  (check-not-false conn-rel)
  (check-equal? (relation-def-from-kind conn-rel) 'contact)
  (check-equal? (relation-def-to-kind conn-rel) 'contact)
  (check-equal? (relation-def-cardinality conn-rel) 'many-to-many)
  (check-not-false end-rel)
  (check-equal? (relation-def-from-kind end-rel) 'contact)
  (check-equal? (relation-def-to-kind end-rel) 'experience)
  (check-equal? (relation-def-cardinality end-rel) 'one-to-many)

  (define lobby (world-find-room-by-route linkedin:world-spec "/lobby"))
  (define rolodex (world-find-room-by-route linkedin:world-spec "/rolodex"))
  (define cv (world-find-room-by-route linkedin:world-spec "/cv"))
  (check-not-false lobby)
  (check-not-false rolodex)
  (check-not-false cv)
  (check-equal? (room-def-backdrop lobby) "lobby.svg")
  (check-equal? (room-def-backdrop rolodex) "rolodex.svg")
  (check-equal? (room-def-backdrop cv) "cv.svg")
  (check-equal? (hash-ref (room-def-exits lobby) 'east) (room-def-id rolodex))
  (check-equal? (hash-ref (room-def-exits rolodex) 'west) (room-def-id lobby))
  (check-equal? (hash-ref (room-def-exits lobby) 'north) (room-def-id cv))
  (check-equal? (hash-ref (room-def-exits cv) 'south) (room-def-id lobby))

  (define s0 (linkedin:make-world-state))
  (check-equal? (world-state-current-room s0) 'networking-lobby)
  (check-true (world-flag s0 'authenticated #f))
  (check-not-false (world-get-thing s0 'yellow-pages))
  (check-equal? (thing-inst-kind (world-get-thing s0 'yellow-pages)) 'map)
  (check-equal? (world-spec-default-mode linkedin:world-spec) "browse")
  (check-equal? (world-spec-default-scope linkedin:world-spec) "all")
  (check-equal? (world-spec-theme linkedin:world-spec) "sci")
  (check-equal? (world-spec-map-title linkedin:world-spec) "Yellow Pages")
  (check-equal? (world-spec-status-kinds linkedin:world-spec) '(contact experience))
  (check-equal? (hash-ref (room-def-exit-hotspots lobby) 'east) (hotspot-def 87 34 11 40))
  (check-not-false (world-get-thing s0 'grace-hopper))
  (check-not-false (world-get-thing s0 'racket-manifesto))
  (check-not-false (world-get-thing s0 'elena-vance))
  (check-not-false (world-get-thing s0 'marcus-cole))
  (check-not-false (world-get-thing s0 'sqlite-reference))
  (check-not-false (world-get-thing s0 'compiler-lead))
  (check-not-false (world-get-thing s0 'database-maintainer))

  ;; Verify search-ready keywords across seeded entities
  (define all-corpus
    (string-downcase
     (string-join
      (for/list ([t (in-list (world-things-list s0))])
        (string-append (thing-inst-name t) " "
                       (thing-inst-description t) " "
                       (string-join (for/list ([(_k v) (in-hash (thing-inst-properties t))])
                                      (format "~a" v))
                                    " ")))
      " ")))
  (for ([kw (in-list '("compiler" "racket" "sqlite" "wasm"))])
    (check-true (string-contains? all-corpus kw)
                (format "Expected keyword ~a in seeded tiny-linkedin corpus" kw)))

  ;; Yellow Pages + Contact interaction
  (define r-yp (run-cmd s0 "use yellow pages"))
  (check-true (action-result-ok? r-yp))
  (check-true (string-contains? (car (action-result-messages r-yp)) "/rolodex"))
  (check-true (string-contains? (car (action-result-messages r-yp)) "/cv"))

  (define r-talk (run-cmd s0 "talk to grace hopper"))
  (check-true (action-result-ok? r-talk))
  (check-equal? (action-result-status r-talk) 200)

  (define r-take-person (run-cmd s0 "take grace hopper"))
  (check-false (action-result-ok? r-take-person))
  (check-equal? (action-result-status r-take-person) 409)

  (define r-exam-contact (run-cmd s0 "examine grace hopper"))
  (check-true (action-result-ok? r-exam-contact))
  (check-true (string-contains? (string-join (action-result-messages r-exam-contact) " ")
                                "Contact profile verified"))

  ;; Create Contact with empty or whitespace name fails with 422
  (define r-create-empty-contact
    (dispatch-http-intent s0
                          "POST"
                          "/rolodex/contacts"
                          (hasheq 'name ""
                                  'headline "Nameless")))
  (check-false (action-result-ok? r-create-empty-contact))
  (check-equal? (action-result-status r-create-empty-contact) 422)
  (check-false (find-created-id r-create-empty-contact))

  (define r-create-blank-contact
    (dispatch-http-intent s0
                          "POST"
                          "/rolodex/contacts"
                          (hasheq 'name "   "
                                  'headline "Whitespace")))
  (check-false (action-result-ok? r-create-blank-contact))
  (check-equal? (action-result-status r-create-blank-contact) 422)
  (check-false (find-created-id r-create-blank-contact))

  ;; Create Contact, WebPage, Experience + relations + cascade delete
  (define r-create-contact
    (dispatch-http-intent s0
                          "POST"
                          "/rolodex/contacts"
                          (hasheq 'name "Ada Lovelace"
                                  'headline "Analytical Engine Architect"
                                  'company "Lovelace Studio"
                                  'website "https://ada.example.org"
                                  'email "ada@lovelace.example.org")))
  (check-true (action-result-ok? r-create-contact))
  (check-equal? (action-result-status r-create-contact) 201)
  (define new-contact-id (find-created-id r-create-contact))

  (define r-create-exp
    (dispatch-http-intent (action-result-state r-create-contact)
                          "POST"
                          "/cv/experiences"
                          (hasheq 'name "Runtime Lead"
                                  'role "Lead Runtime Architect"
                                  'company "Lovelace Studio"
                                  'years 5
                                  'skills "Racket, WASM")))
  (check-true (action-result-ok? r-create-exp))
  (check-equal? (action-result-status r-create-exp) 201)
  (define new-exp-id (find-created-id r-create-exp))

  (define-values (s-conn conn-err)
    (world-relate (action-result-state r-create-exp) 'connection 'grace-hopper new-contact-id))
  (check-false conn-err)
  (check-equal? (world-related-to s-conn 'connection 'grace-hopper) (list new-contact-id))

  (define-values (s-end end-err)
    (world-relate s-conn 'endorsement new-contact-id new-exp-id))
  (check-false end-err)
  (check-equal? (world-related-to s-end 'endorsement new-contact-id) (list new-exp-id))

  (define r-update-exp
    (dispatch-http-intent s-end
                          "PUT"
                          (string-append "/cv/experiences/" (symbol->string new-exp-id))
                          (hasheq 'years 7)))
  (check-true (action-result-ok? r-update-exp))
  (check-equal? (hash-ref (thing-inst-properties (world-get-thing (action-result-state r-update-exp) new-exp-id))
                          'years)
                7)

  ;; Deleting contact cascades removal of both connection and endorsement links
  (define r-del-contact
    (dispatch-http-intent (action-result-state r-update-exp)
                          "DELETE"
                          (string-append "/rolodex/contacts/" (symbol->string new-contact-id))))
  (check-true (action-result-ok? r-del-contact))
  (check-equal? (action-result-status r-del-contact) 200)
  (define s-after-del (action-result-state r-del-contact))
  (check-false (world-get-thing s-after-del new-contact-id))
  (check-equal? (world-related-to s-after-del 'connection 'grace-hopper) '())
  (check-equal? (world-related-from s-after-del 'endorsement new-exp-id) '()))

;; ---------------------------------------------------------------------------
;; 4. RacketScript (`racks`) Portability Check Across All 3 Examples
;; ---------------------------------------------------------------------------

(test-case "all 10 .lsl examples compile cleanly via RacketScript (racks)"
  (define racks-exe (find-racks-exe))
  (check-not-false racks-exe "Could not locate racks executable")
  (define tmp-root (make-temporary-file "lsl-v2-racks-~a" 'directory))
  (dynamic-wind
    void
    (lambda ()
      (for ([entry (in-list (list (list "bar" bar-lsl-path "leftys-crud-bar.lsl.js")
                                  (list "blog" blog-lsl-path "blog-wiki.lsl.js")
                                  (list "linkedin" linkedin-lsl-path "tiny-linkedin.lsl.js")
                                  (list "oregon" oregon-lsl-path "oregon-trail.lsl.js")
                                  (list "larry" larry-lsl-path "where-in-the-world-is-larry.lsl.js")
                                  (list "chirper" chirper-lsl-path "chirper.lsl.js")
                                  (list "rss" rss-lsl-path "rss-reader.lsl.js")
                                  (list "client" client-lsl-path "client-homepage.lsl.js")
                                  (list "workshop" workshop-lsl-path "webapp-tutorial.lsl.js")
                                  (list "nsfw" nsfw-lsl-path "nsfw-catalog.lsl.js")))])
        (define sub (car entry))
        (define lsl-file (cadr entry))
        (define js-name (caddr entry))
        (define out-dir (build-path tmp-root sub))
        (make-directory* out-dir)
        (define out-port (open-output-string))
        (define err-port (open-output-string))
        (define ok?
          (parameterize ([current-output-port out-port]
                         [current-error-port err-port])
            (system* racks-exe "-t" "plain" "-n" "-d" (path->string out-dir) (path->string lsl-file))))
        (check-true ok?
                    (format "racks failed for ~a:\nstdout:\n~a\nstderr:\n~a"
                            lsl-file
                            (get-output-string out-port)
                            (get-output-string err-port)))
        (check-true (file-exists? (build-path out-dir "modules" js-name))
                    (format "Missing compiled module ~a in ~a" js-name out-dir))
        (check-true (file-exists? (build-path out-dir "core" "world.rkt.js"))
                    (format "Missing core/world.rkt.js in ~a (possible relative-path escape)" out-dir))))
    (lambda ()
      (when (directory-exists? tmp-root)
        (delete-directory/files tmp-root)))))
