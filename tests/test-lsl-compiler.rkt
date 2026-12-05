#lang racket/base

(require rackunit
         racket/file
         racket/path
         racket/runtime-path
         "../core/world.rkt"
         "../core/actions.rkt"
         "../core/rulebooks.rkt"
         "../core/lsl-compiler.rkt"
         (prefix-in bar: "../examples/leftys-crud-bar.lsl")
         (prefix-in blog: "../examples/blog-wiki.lsl")
         (prefix-in linkedin: "../examples/tiny-linkedin.lsl")
         (prefix-in oregon: "../examples/oregon-trail.lsl")
         (prefix-in larryhunt: "../examples/where-in-the-world-is-larry.lsl"))

(define-runtime-path examples-dir "../examples")

(define (spec->comparable s)
  (list (world-spec-title s)
        (world-spec-intro s)
        (map kind-def-name (world-spec-kinds s))
        (map relation-def-name (world-spec-relations s))
        (map room-def-id (world-spec-rooms s))
        (map room-def-route (world-spec-rooms s))
        (map thing-inst-id (world-spec-initial-things s))
        (length (world-spec-rules s))
        (world-spec-initial-room s)
        (world-spec-initial-flags s)))

(test-case "Runtime compiler matches compile-time expander on all 5 examples/*.lsl"
  (for ([pair (list (cons "leftys-crud-bar.lsl" bar:world-spec)
                    (cons "blog-wiki.lsl" blog:world-spec)
                    (cons "tiny-linkedin.lsl" linkedin:world-spec)
                    (cons "oregon-trail.lsl" oregon:world-spec)
                    (cons "where-in-the-world-is-larry.lsl" larryhunt:world-spec))])
    (define src (file->string (build-path examples-dir (car pair))))
    (define res (compile-lsl-source src))
    (check-true (lsl-compile-result-ok? res) (format "Compile failed for ~a: ~a" (car pair) (lsl-compile-result-errors res)))
    (check-equal? (lsl-compile-result-errors res) '())
    (check-equal? (spec->comparable (lsl-compile-result-spec res))
                  (spec->comparable (cdr pair))
                  (format "Structural mismatch for ~a" (car pair)))))

(test-case "Runtime compiler builds playable custom diner world with rules and exits"
  (define src
    (string-append
     "#lang lsl\n"
     "Title is \"Night Owl Diner\".\n"
     "Intro is \"Rain-slick neon booth.\".\n"
     "A Plate is a kind of thing.\n"
     "A Plate has a text called name and a number called price.\n"
     "The Diner is a room at \"/diner\".\n"
     "The Kitchen is a room at \"/kitchen\".\n"
     "The Kitchen is north of The Diner.\n"
     "The description of The Diner is \"Chrome stools and hot coffee.\".\n"
     "The backdrop of The Diner is \"motif:diner\".\n"
     "Pie is a Plate in The Diner with name \"Cherry Pie\" and price 4.\n"
     "The player starts in The Diner.\n"
     "The player starts not authenticated.\n"
     "Check entering The Kitchen when the player is not authenticated: refuse 401 with \"Employees only.\".\n"))
  (define res (compile-lsl-source src))
  (check-true (lsl-compile-result-ok? res))
  (define spec (lsl-compile-result-spec res))
  (check-equal? (world-spec-title spec) "Night Owl Diner")
  (define st (make-initial-state spec))
  (define denied (execute-action st (action 'travel 'kitchen #f (hasheq))))
  (check-false (action-result-ok? denied))
  (check-equal? (action-result-status denied) 401))

(test-case "Runtime compiler reports line and column on syntax/semantic errors"
  (define bad-syntax "Title is \"Okay\".\nMissingDot is a room at \"/x\"\n")
  (define r1 (compile-lsl-source bad-syntax))
  (check-false (lsl-compile-result-ok? r1))
  (check-true (pair? (lsl-compile-result-errors r1)))
  (check-equal? (lsl-compile-error-line (car (lsl-compile-result-errors r1))) 2)

  (define bad-sem "Title is \"Bad\".\nA Dog is a kind of wolf.\nR is a room.\n")
  (define r2 (compile-lsl-source bad-sem))
  (check-false (lsl-compile-result-ok? r2))
  (check-true (pair? (lsl-compile-result-errors r2)))
  (check-equal? (lsl-compile-error-line (car (lsl-compile-result-errors r2))) 2)

  (define unterminated "Title is \"Oops.\n")
  (define r3 (compile-lsl-source unterminated))
  (check-false (lsl-compile-result-ok? r3))
  (check-equal? (lsl-compile-error-line (car (lsl-compile-result-errors r3))) 1))
