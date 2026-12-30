#lang racket/base

(require rackunit
         racket/file
         racket/runtime-path
         racket/string
         "../core/world.rkt"
         "../core/actions.rkt"
         "../core/rulebooks.rkt"
         "../core/parser.rkt"
         "../core/search.rkt"
         "../core/lsl-compiler.rkt"
         (prefix-in rss: "../examples/rss-reader.lsl"))

(define-runtime-path rss-lsl-path "../examples/rss-reader.lsl")

(define (run-cmd state text)
  (define parsed (parse-command state text))
  (check-pred parse-ok? parsed (format "Expected parse-ok for ~s, got ~s" text parsed))
  (execute-action state (parse-ok-action parsed)))

(test-case "rss-reader compiles via #lang lsl and runtime compiler with ADR 0017 metadata"
  (check-true (world-spec? rss:world-spec))
  (check-equal? (world-spec-title rss:world-spec) "LSL Wire Reader")
  (check-equal? (world-spec-subtitle rss:world-spec)
                "LSL Wire Reader — RSS Feeds, Reading Queue & Saved Vault")
  (check-equal? (world-spec-default-mode rss:world-spec) "browse")
  (check-equal? (world-spec-default-scope rss:world-spec) "all")
  (check-equal? (world-spec-theme rss:world-spec) "editorial")
  (check-equal? (world-spec-map-title rss:world-spec) "Feed Index")
  (check-equal? (world-spec-soundtrack rss:world-spec) "pina-colada-cove")
  (check-equal? (world-spec-status-kinds rss:world-spec) '(feed article))

  (define compiled (compile-lsl-source (file->string rss-lsl-path)))
  (check-true (lsl-compile-result-ok? compiled))
  (check-equal? (world-spec-title (lsl-compile-result-spec compiled)) "LSL Wire Reader")

  ;; Models & relations
  (check-true (world-kind-is-a? rss:world-spec 'feed 'thing))
  (check-false (world-kind-is-content? rss:world-spec 'feed))
  (check-true (world-kind-is-a? rss:world-spec 'article 'content))
  (check-true (world-kind-is-content? rss:world-spec 'article))

  (check-equal? (map prop-def-name (world-kind-properties rss:world-spec 'feed))
                '(title feed-url category subscribed))
  (check-equal? (map prop-def-name (world-kind-properties rss:world-spec 'article))
                '(title slug link body published-on read starred))

  (define rel-feed-item (world-relation-def rss:world-spec 'feeditem))
  (check-not-false rel-feed-item)
  (check-equal? (relation-def-from-kind rel-feed-item) 'feed)
  (check-equal? (relation-def-to-kind rel-feed-item) 'article)
  (check-equal? (relation-def-cardinality rel-feed-item) 'one-to-many)

  ;; Routes & backdrops
  (define inbox (world-find-room-by-route rss:world-spec "/inbox"))
  (define feeds (world-find-room-by-route rss:world-spec "/feeds"))
  (define saved (world-find-room-by-route rss:world-spec "/saved"))
  (check-not-false inbox)
  (check-not-false feeds)
  (check-not-false saved)
  (check-equal? (room-def-backdrop inbox) "motif:office")
  (check-equal? (room-def-backdrop feeds) "motif:archive")
  (check-equal? (room-def-backdrop saved) "motif:studio")
  (check-true (> (string-length (room-def-visual-prompt inbox)) 0)))

(test-case "rss-reader enforces 401 Reader Pass guards, unlocks /saved, validates uniqueness, and searches"
  (define s0 (rss:make-world-state))
  (check-equal? (world-state-current-room s0) 'inbox-desk)
  (check-false (world-flag s0 'authenticated))

  (define feed-index (world-get-thing s0 'feed-index))
  (check-not-false feed-index)
  (check-equal? (thing-inst-kind feed-index) 'map)

  ;; Unauthenticated entry to /saved and CRUD mutations return 401
  (define denied-saved (run-cmd s0 "go north"))
  (check-false (action-result-ok? denied-saved))
  (check-equal? (action-result-status denied-saved) 401)
  (check-true (string-contains? (car (action-result-messages denied-saved)) "Reader Pass"))

  (define denied-create-feed
    (dispatch-http-intent s0
                          "POST"
                          "/inbox/feeds"
                          (hasheq 'title "Planet Racket"
                                  'feed-url "https://planet.racket-lang.org/rss.xml"
                                  'category "languages"
                                  'subscribed #t)))
  (check-false (action-result-ok? denied-create-feed))
  (check-equal? (action-result-status denied-create-feed) 401)

  ;; Take and use The Reader Pass
  (define s1 (action-result-state (run-cmd s0 "take reader pass")))
  (define r-auth (run-cmd s1 "use reader pass"))
  (check-true (action-result-ok? r-auth))
  (define s2 (action-result-state r-auth))
  (check-true (world-flag s2 'authenticated))

  ;; Authenticated entry to /saved succeeds (200)
  (define r-saved (run-cmd s2 "go north"))
  (check-true (action-result-ok? r-saved))
  (check-equal? (action-result-status r-saved) 200)
  (check-equal? (world-state-current-room (action-result-state r-saved)) 'saved-vault)

  ;; Creating Feed succeeds (201) and duplicate unique feed-url is rejected (422)
  (define r-create-feed
    (dispatch-http-intent (action-result-state r-saved)
                          "POST"
                          "/inbox/feeds"
                          (hasheq 'title "Planet Racket"
                                  'feed-url "https://planet.racket-lang.org/rss.xml"
                                  'category "languages"
                                  'subscribed #t)))
  (check-true (action-result-ok? r-create-feed))
  (check-equal? (action-result-status r-create-feed) 201)

  (define r-dup-feed
    (dispatch-http-intent (action-result-state r-create-feed)
                          "POST"
                          "/inbox/feeds"
                          (hasheq 'title "Duplicate Racket News"
                                  'feed-url "https://blog.racket-lang.org/feeds/all.atom.xml"
                                  'category "languages"
                                  'subscribed #t)))
  (check-false (action-result-ok? r-dup-feed))
  (check-equal? (action-result-status r-dup-feed) 422)
  (check-true (string-contains? (car (action-result-messages r-dup-feed)) "must be unique"))

  ;; Duplicate unique article slug is rejected (422)
  (define r-dup-article
    (dispatch-http-intent (action-result-state r-create-feed)
                          "POST"
                          "/inbox/articles"
                          (hasheq 'title "Clone"
                                  'slug "opml-import-guide"
                                  'link "https://example.org/clone"
                                  'body "Duplicate slug test."
                                  'published-on "2026-01-20"
                                  'read #f
                                  'starred #f)))
  (check-false (action-result-ok? r-dup-article))
  (check-equal? (action-result-status r-dup-article) 422)
  (check-true (string-contains? (car (action-result-messages r-dup-article)) "must be unique"))

  ;; Search across seeded records and newly created feed
  (define feed-hits (search-world (action-result-state r-create-feed) "Planet" 'feed))
  (check-equal? (length feed-hits) 1)
  (define article-hits (search-world (action-result-state r-create-feed) "OPML" 'article))
  (check-equal? (length article-hits) 3)
  (define release-hits (search-world (action-result-state r-create-feed) "Portable Dispatches" 'article))
  (check-equal? (length release-hits) 1))
