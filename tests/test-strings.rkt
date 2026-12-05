#lang racket/base

(require rackunit
         "../core/strings.rkt")

(test-case "core/strings handles trim, downcase, splitting, joining, and contains"
  (check-equal? (str-trim "  hello world \t\n") "hello world")
  (check-equal? (str-downcase "House ALE") "house ale")
  (check-equal? (str-split-ws "  order  a   drink ") '("order" "a" "drink"))
  (check-equal? (str-split-char "/bar/drinks/house-ale" #\/) '("" "bar" "drinks" "house-ale"))
  (check-equal? (str-join '("a" "b" "c") ", ") "a, b, c")
  (check-true (str-contains? "Lefty's CRUD Bar" "CRUD"))
  (check-true (str-prefix? "motif:noir" "motif:")))

(test-case "core/strings normalizes slugs and handles English -ies plurals"
  (check-equal? (normalize-id "House Ale!") 'house-ale)
  (check-equal? (pluralize-kind-token 'supply) "supplies")
  (check-equal? (pluralize-kind-token 'journalentry) "journalentries")
  (check-equal? (pluralize-kind-token 'key) "keys")
  (check-equal? (singularize-kind-token 'supplies) 'supply)
  (check-equal? (singularize-kind-token 'drinks) 'drink))
