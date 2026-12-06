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
         (prefix-in chirper: "../examples/chirper.lsl"))

(define-runtime-path chirper-lsl-path "../examples/chirper.lsl")

(define (run-cmd state text)
  (define parsed (parse-command state text))
  (check-pred parse-ok? parsed (format "Expected parse-ok for ~s, got ~s" text parsed))
  (execute-action state (parse-ok-action parsed)))

(test-case "chirper compiles via #lang lsl and runtime compiler with expected schemas and routes"
  (check-true (world-spec? chirper:world-spec))
  (check-equal? (world-spec-title chirper:world-spec) "Chirper")
  (check-equal? (world-spec-default-mode chirper:world-spec) "browse")
  (check-equal? (world-spec-default-scope chirper:world-spec) "all")
  (check-equal? (world-spec-status-kinds chirper:world-spec) '(author chirp))

  (define compiled (compile-lsl-source (file->string chirper-lsl-path)))
  (check-true (lsl-compile-result-ok? compiled))

  (check-true (world-kind-is-a? chirper:world-spec 'author 'person))
  (check-true (world-kind-is-a? chirper:world-spec 'chirp 'content))
  (check-true (world-kind-is-content? chirper:world-spec 'chirp))

  (define rel (world-relation-def chirper:world-spec 'authorship))
  (check-not-false rel)
  (check-equal? (relation-def-from-kind rel) 'author)
  (check-equal? (relation-def-to-kind rel) 'chirp)
  (check-equal? (relation-def-cardinality rel) 'one-to-many)

  (check-not-false (world-find-room-by-route chirper:world-spec "/chirps"))
  (check-not-false (world-find-room-by-route chirper:world-spec "/authors")))

(test-case "chirper enforces 401 auth, 422 validation, 403 ownership policies, and revision tracking"
  (define s0 (chirper:make-world-state))
  (check-equal? (world-state-current-room s0) 'chirp-feed)
  (check-false (world-flag s0 'authenticated))

  ;; Unauthenticated POST fails with 401
  (define unauth-post
    (dispatch-http-intent s0
                          "POST"
                          "/chirps/chirps"
                          (hasheq 'title "Unauth Chirp"
                                  'slug "unauth-chirp"
                                  'message "Should be refused."
                                  'posted-on "2026-01-22")))
  (check-false (action-result-ok? unauth-post))
  (check-equal? (action-result-status unauth-post) 401)

  ;; Authenticate as Alice via The Login Pass
  (define s1 (action-result-state (run-cmd s0 "take login pass")))
  (define s2 (action-result-state (run-cmd s1 "use login pass")))
  (check-true (world-flag s2 'authenticated))
  (define s-alice
    (world-set-flag (world-set-flag s2 'session-user-id "user-alice") 'session-handle "alice"))

  ;; Missing required message -> 422
  (define missing-msg
    (dispatch-http-intent s-alice
                          "POST"
                          "/chirps/chirps"
                          (hasheq 'title "Empty Message"
                                  'slug "empty-message"
                                  'posted-on "2026-01-22")))
  (check-false (action-result-ok? missing-msg))
  (check-equal? (action-result-status missing-msg) 422)

  ;; Duplicate unique slug -> 422
  (define dup-slug
    (dispatch-http-intent s-alice
                          "POST"
                          "/chirps/chirps"
                          (hasheq 'title "Clone"
                                  'slug "hello-chirper"
                                  'message "Duplicate slug check."
                                  'posted-on "2026-01-22")))
  (check-false (action-result-ok? dup-slug))
  (check-equal? (action-result-status dup-slug) 422)

  ;; Valid POST by Alice succeeds with 201 and notification report
  (define created-res
    (dispatch-http-intent s-alice
                          "POST"
                          "/chirps/chirps"
                          (hasheq 'id "alice-chirp"
                                  'title "Alice First Chirp"
                                  'slug "alice-first-chirp"
                                  'message "Hello from Alice."
                                  'posted-on "2026-01-22")))
  (check-true (action-result-ok? created-res))
  (check-equal? (action-result-status created-res) 201)
  (check-true (for/or ([m (in-list (action-result-messages created-res))])
                (string-contains? m "Notification queued")))
  (define s-created (action-result-state created-res))
  (check-equal? (thing-inst-owner-id (world-get-thing s-created 'alice-chirp)) 'user-alice)

  ;; Bob cannot update or delete Alice's chirp -> 403
  (define s-bob
    (world-set-flag (world-set-flag s-created 'session-user-id "user-bob") 'session-handle "bob"))
  (define bob-upd
    (dispatch-http-intent s-bob
                          "PUT"
                          "/chirps/chirps/alice-chirp"
                          (hasheq 'message "Hijacked message.")))
  (check-false (action-result-ok? bob-upd))
  (check-equal? (action-result-status bob-upd) 403)
  (check-true (string-contains? (car (action-result-messages bob-upd)) "Only the Chirp author"))

  (define bob-del
    (dispatch-http-intent s-bob "DELETE" "/chirps/chirps/alice-chirp"))
  (check-false (action-result-ok? bob-del))
  (check-equal? (action-result-status bob-del) 403)

  ;; Alice can update (recording revision) and delete her own chirp -> 200
  (define alice-upd
    (dispatch-http-intent s-created
                          "PUT"
                          "/chirps/chirps/alice-chirp"
                          (hasheq 'message "Edited by Alice.")))
  (check-true (action-result-ok? alice-upd))
  (check-equal? (action-result-status alice-upd) 200)
  (check-true (>= (length (world-entity-revisions (action-result-state alice-upd) 'alice-chirp)) 1))

  (define alice-del
    (dispatch-http-intent (action-result-state alice-upd)
                          "DELETE"
                          "/chirps/chirps/alice-chirp"))
  (check-true (action-result-ok? alice-del))
  (check-equal? (action-result-status alice-del) 200)
  (check-false (world-get-thing (action-result-state alice-del) 'alice-chirp))

  ;; Search seeded chirps and authors
  (check-equal? (length (search-world s0 "Lovelace" 'author)) 1)
  (check-equal? (length (search-world s0 "Policy Guards" 'chirp)) 2)
  (check-equal? (length (search-world s0 "Short engineering note" 'chirp)) 1))
