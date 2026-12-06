#lang racket/base

(require rackunit
         "../core/world.rkt"
         "../core/actions.rkt"
         "../core/effects.rkt"
         "../core/rulebooks.rkt"
         "../core/lsl-compiler.rkt")

(define validation-world-src #<<LSL
Title is "Validation & Ownership Test World".
Intro is "Testing field validators and owner guards.".

A post is a kind of thing.
A post has a required text called name
  and a required email called author-email
  and a url called website
  and a slug called permalink
  and a date called published-on
  and a markdown called body.

The newsroom is a room at "/newsroom".
The player starts in the newsroom.

Before updating a post when the player is not owner:
  refuse 403 with "Only the owner can edit this post.".

Before deleting a post when the player is not owner:
  refuse 403 with "Only the owner can delete this post.".
LSL
)

(test-case "Validated field types and required modifier enforce 422 and accept valid values"
  (define res (compile-lsl-source validation-world-src))
  (check-true (lsl-compile-result-ok? res) (format "~a" (lsl-compile-result-errors res)))
  (define st0 (make-initial-state (lsl-compile-result-spec res)))

  ;; Verify scene kind schema includes base types and required flags
  (define scene (build-scene-data st0))
  (define post-kind (hash-ref (hash-ref scene "kinds") "post"))
  (define prop-list (hash-ref post-kind "properties"))
  (define email-meta
    (car (filter (lambda (p) (string=? (hash-ref p "name") "author-email")) prop-list)))
  (check-equal? (hash-ref email-meta "type") "email")
  (check-true (hash-ref email-meta "required"))

  ;; Missing required field -> 422
  (define missing-req
    (execute-action st0
                    (action 'create 'post #f
                            (hasheq 'name "Draft 1"))))
  (check-false (action-result-ok? missing-req))
  (check-equal? (action-result-status missing-req) 422)

  ;; Invalid email -> 422
  (define bad-email
    (execute-action st0
                    (action 'create 'post #f
                            (hasheq 'name "Draft 1"
                                    'author-email "not-an-email"))))
  (check-false (action-result-ok? bad-email))
  (check-equal? (action-result-status bad-email) 422)

  ;; Invalid URL -> 422
  (define bad-url
    (execute-action st0
                    (action 'create 'post #f
                            (hasheq 'name "Draft 1"
                                    'author-email "ada@example.org"
                                    'website "javascript:alert(1)"))))
  (check-false (action-result-ok? bad-url))
  (check-equal? (action-result-status bad-url) 422)

  ;; Invalid slug -> 422
  (define bad-slug
    (execute-action st0
                    (action 'create 'post #f
                            (hasheq 'name "Draft 1"
                                    'author-email "ada@example.org"
                                    'permalink "Upper Case Slug"))))
  (check-false (action-result-ok? bad-slug))
  (check-equal? (action-result-status bad-slug) 422)

  ;; Invalid date -> 422
  (define bad-date
    (execute-action st0
                    (action 'create 'post #f
                            (hasheq 'name "Draft 1"
                                    'author-email "ada@example.org"
                                    'published-on "2026-13-40"))))
  (check-false (action-result-ok? bad-date))
  (check-equal? (action-result-status bad-date) 422)

  ;; Valid payload succeeds with 201 and keeps optional blanks valid
  (define ok-minimal
    (execute-action st0
                    (action 'create 'post #f
                            (hasheq 'name "Minimal Valid"
                                    'author-email "ada@example.org"))))
  (check-true (action-result-ok? ok-minimal))
  (check-equal? (action-result-status ok-minimal) 201)

  ;; Full valid payload
  (define st-alice (world-set-flag (world-set-flag st0 'session-user-id "user-alice") 'session-handle "alice"))
  (define ok-full
    (execute-action st-alice
                    (action 'create 'post #f
                            (hasheq 'id "post-valid"
                                    'name "All Fields Valid"
                                    'author-email "ada@example.org"
                                    'website "https://example.org/docs"
                                    'permalink "all-fields-valid"
                                    'published-on "2026-12-05"
                                    'body "# Hello\nValid markdown body."))))
  (check-true (action-result-ok? ok-full))
  (check-equal? (action-result-status ok-full) 201)

  ;; Verify owner-id was stamped and post remains visible in room
  (define created (world-get-thing (action-result-state ok-full) 'post-valid))
  (check-equal? (thing-inst-owner-id created) 'user-alice)
  (check-true (and (memf (lambda (t) (eq? (thing-inst-id t) 'post-valid))
                         (world-room-things (action-result-state ok-full) 'newsroom))
                   #t))

  ;; Unauthenticated / wrong user cannot update or delete -> 403
  (define st-created (action-result-state ok-full))
  (define st-bob (world-set-flag (world-set-flag st-created 'session-user-id "user-bob") 'session-handle "bob"))
  (define bob-del (execute-action st-bob (action 'delete 'post-valid #f (hasheq))))
  (check-false (action-result-ok? bob-del))
  (check-equal? (action-result-status bob-del) 403)

  (define bob-upd (execute-action st-bob (action 'update 'post-valid #f (hasheq 'name "Hijacked"))))
  (check-false (action-result-ok? bob-upd))
  (check-equal? (action-result-status bob-upd) 403)

  ;; Owner (Alice) can update and delete -> 200
  (define alice-upd (execute-action st-created (action 'update 'post-valid #f (hasheq 'name "Edited by Alice"))))
  (check-true (action-result-ok? alice-upd))
  (check-equal? (action-result-status alice-upd) 200)

  (define alice-del (execute-action (action-result-state alice-upd) (action 'delete 'post-valid #f (hasheq))))
  (check-true (action-result-ok? alice-del))
  (check-equal? (action-result-status alice-del) 200)
  (check-false (world-get-thing (action-result-state alice-del) 'post-valid)))

(define role-world-src #<<LSL
Title is "Role & Session Enforcement Test".
Intro is "Testing admin, editor, and session-auth-enforced predicates.".

A badge is a kind of thing.
The keycard is a badge in the lobby.
The lobby is a room at "/lobby".
The secret-vault is a room at "/vault".
secret-vault is north of lobby.
The player starts in the lobby.

Before entering secret-vault when the player is not admin:
  refuse 403 with "Admins only.".

Before updating a badge when the player is not editor:
  refuse 403 with "Editors or admins only.".

Instead of using keycard:
  set authenticated to true and
  set admin to true and
  say "Badge swiped.".
LSL
)

(test-case "Admin/editor predicates and session-auth-enforced prevent in-world role spoofing"
  (define res (compile-lsl-source role-world-src))
  (check-true (lsl-compile-result-ok? res) (format "~a" (lsl-compile-result-errors res)))
  (define st0 (make-initial-state (lsl-compile-result-spec res)))

  ;; Offline sandbox mode (session-auth-enforced unset): demo badge unlocks admin flag
  (define go-denied (execute-action st0 (action 'go 'north #f (hasheq))))
  (check-equal? (action-result-status go-denied) 403)
  (define swipe-ok (execute-action st0 (action 'use 'keycard #f (hasheq))))
  (check-true (action-result-ok? swipe-ok))
  (define go-unlocked (execute-action (action-result-state swipe-ok) (action 'go 'north #f (hasheq))))
  (check-true (action-result-ok? go-unlocked))

  ;; Server-enforced guest session: badge swipe cannot spoof authenticated/admin
  (define st-enforced-guest
    (world-set-flag (world-set-flag st0 'session-role "guest") 'session-auth-enforced #t))
  (define spoof-try (execute-action st-enforced-guest (action 'use 'keycard #f (hasheq))))
  (check-false (action-result-ok? spoof-try))
  (check-equal? (action-result-status spoof-try) 403)
  (check-false (player-is-admin? st-enforced-guest))
  (check-false (player-is-editor? st-enforced-guest))

  ;; Enforced editor can update badge, cannot enter admin vault
  (define st-editor
    (world-set-flag (world-set-flag st0 'session-role "editor") 'session-auth-enforced #t))
  (check-true (player-is-editor? st-editor))
  (check-false (player-is-admin? st-editor))
  (define ed-upd (execute-action st-editor (action 'update 'keycard #f (hasheq 'description "Checked"))))
  (check-true (action-result-ok? ed-upd))
  (define ed-vault (execute-action st-editor (action 'go 'north #f (hasheq))))
  (check-equal? (action-result-status ed-vault) 403)

  ;; Enforced admin can enter admin vault
  (define st-admin
    (world-set-flag (world-set-flag st0 'session-role "admin") 'session-auth-enforced #t))
  (check-true (player-is-admin? st-admin))
  (check-true (player-is-editor? st-admin))
  (define admin-vault (execute-action st-admin (action 'go 'north #f (hasheq))))
  (check-true (action-result-ok? admin-vault)))
