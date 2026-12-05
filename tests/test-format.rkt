#lang racket/base

(require rackunit
         racket/string
         "../core/world.rkt"
         "../core/actions.rkt"
         "../core/rulebooks.rkt"
         "../core/format.rkt"
         "../core/lsl-compiler.rkt"
         (prefix-in bar: "../examples/leftys-crud-bar.lsl"))

(test-case "format-thing-prose renders readable prose without bracket or brace sigils"
  (define s0 (bar:make-world-state))
  (define house-ale (world-get-thing s0 'house-ale))
  (check-not-false house-ale)

  ;; Simulate Drink linked on Tab to Larry
  (define-values (s1 _err) (world-relate s0 'tab 'larry 'house-ale))
  (check-not-false s1)

  (define prose (format-thing-prose house-ale s1))
  (check-true (string-contains? prose "House Ale"))
  (check-true (string-contains? prose "drink"))
  (check-true (string-contains? prose "crisp amber pint"))
  (check-true (string-contains? prose "price: 6"))
  (check-true (string-contains? prose "Larry"))
  (check-false (string-contains? prose "[name:"))
  (check-false (string-contains? prose "{tab <-"))
  (check-false (string-contains? prose "tab ->")))

(test-case "interpolate-template expands Inform-style tokens in a single safe pass"
  (define s0 (bar:make-world-state))
  (define go-bar (execute-action s0 (action 'go 'west #f (hasheq))))
  (define s1 (action-result-state go-bar))
  (define ale (world-get-thing s1 'house-ale))

  (define rendered
    (interpolate-template
     "[name of target] ([kind of target]) costs $[price of target] at [room] ([route])."
     s1
     (action 'examine 'house-ale #f (hasheq))
     ale))
  (check-equal? rendered "House Ale (drink) costs $6 at Leftys Bar (/bar).")

  ;; Escaped bracket stays literal
  (check-equal?
   (interpolate-template "Literal \\[room] in [room]." s1 (action 'look #f #f (hasheq)))
   "Literal [room] in Leftys Bar.")

  ;; Single-pass safety: a malicious property containing [room] or [player] must NOT recursively expand
  (define-values (s2 _uerr)
    (world-update-thing s1 'house-ale (hasheq 'name "[room] Injection") #f #f))
  (define evil-ale (world-get-thing s2 'house-ale))
  (define safe-out
    (interpolate-template
     "Ordered [name of target] in [room]."
     s2
     (action 'examine 'house-ale #f (hasheq))
     evil-ale))
  (check-equal? safe-out "Ordered [room] Injection in Leftys Bar."))

(test-case "rule say effects interpolate templates at runtime"
  (define src
    (string-append
     "#lang lsl\n"
     "Title is \"Template Diner\".\n"
     "A Plate is a kind of thing.\n"
     "A Plate has a text called name and a number called price.\n"
     "Diner is a room at \"/diner\".\n"
     "Cherry Pie is a Plate in Diner with name \"Cherry Pie\" and price 5.\n"
     "The player starts in Diner.\n"
     "Report examining a Plate: say \"[name of target] sells for $[price of target] at [room].\".\n"))
  (define cr (compile-lsl-source src))
  (check-true (lsl-compile-result-ok? cr))
  (define s0 (make-initial-state (lsl-compile-result-spec cr)))
  (define res (execute-action s0 (action 'examine 'cherry-pie #f (hasheq))))
  (check-true (action-result-ok? res))
  (check-true
   (for/or ([m (in-list (action-result-messages res))])
     (string-contains? m "Cherry Pie sells for $5 at Diner."))))
