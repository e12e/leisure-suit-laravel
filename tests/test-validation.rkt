#lang racket/base

(require rackunit
         racket/string
         "../core/world.rkt"
         "../core/validation.rkt"
         "../core/lsl-compiler.rkt"
         "../core/actions.rkt"
         "../core/rulebooks.rkt")

(test-case "core/validation tracks required and unique modifiers without breaking base types"
  (define req-uniq (make-prop-type 'slug #t #t))
  (check-true (prop-type-required? req-uniq))
  (check-true (prop-type-unique? req-uniq))
  (check-equal? (prop-base-type req-uniq) 'slug)

  (define uniq-only (make-prop-type 'email #f #t))
  (check-false (prop-type-required? uniq-only))
  (check-true (prop-type-unique? uniq-only))
  (check-equal? (prop-base-type uniq-only) 'email))

(test-case "unique property constraint blocks duplicates across create and update with HTTP 422"
  (define src
    (string-append
     "#lang lsl\n"
     "Title is \"Unique Test\".\n"
     "A Page is a kind of content.\n"
     "A Page has a required unique slug called slug and a text called title.\n"
     "Lobby is a room at \"/lobby\".\n"
     "Home Page is a Page in Lobby with slug \"home\" and title \"Home\".\n"
     "The player starts in Lobby.\n"))
  (define res (compile-lsl-source src))
  (check-true (lsl-compile-result-ok? res) (format "~a" (lsl-compile-result-errors res)))
  (define s0 (make-initial-state (lsl-compile-result-spec res)))

  ;; Duplicate slug on create -> 422
  (define dup-create
    (execute-action s0 (action 'create 'page #f (hasheq 'slug "home" 'title "Clone"))))
  (check-false (action-result-ok? dup-create))
  (check-equal? (action-result-status dup-create) 422)
  (check-true (string-contains? (car (action-result-messages dup-create)) "unique"))

  ;; Unique slug on create -> 201
  (define ok-create
    (execute-action s0 (action 'create 'page #f (hasheq 'slug "about" 'title "About"))))
  (check-true (action-result-ok? ok-create))
  (check-equal? (action-result-status ok-create) 201)
  (define s1 (action-result-state ok-create))

  ;; Updating same record keeping its own slug "home" -> 200
  (define self-upd
    (execute-action s1 (action 'update 'home-page #f (hasheq 'slug "home" 'title "Home v2"))))
  (check-true (action-result-ok? self-upd))
  (check-equal? (action-result-status self-upd) 200)

  ;; Updating "home-page" to collide with "about" -> 422
  (define dup-upd
    (execute-action (action-result-state self-upd)
                    (action 'update 'home-page #f (hasheq 'slug "about"))))
  (check-false (action-result-ok? dup-upd))
  (check-equal? (action-result-status dup-upd) 422))
