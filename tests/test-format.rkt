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

(test-case "markdown->excerpt strips markdown, wikilinks, and fenced code cleanly"
  (define md
    (string-append
     "# Portable Dispatches\n\n"
     "Compiling **interactive** worlds with `racks` and *zero* regex.\n"
     "```racket\n(displayln \"skip-code-fence\")\n```\n"
     "> Quoted note with ![Diagram](https://example.org/d.png) and [Docs](https://racket-lang.org).\n"
     "- Explore [[rulebook-lifecycle|Rulebook Lifecycle]]\n"
     "- Read [[portable-compiler-notes]] and ~~old~~ notes.\n"))
  (define full-ex (markdown->excerpt md 400))
  (check-false (string-contains? full-ex "##"))
  (check-false (string-contains? full-ex "[["))
  (check-false (string-contains? full-ex "]]"))
  (check-false (string-contains? full-ex "**"))
  (check-false (string-contains? full-ex "`"))
  (check-false (string-contains? full-ex "skip-code-fence"))
  (check-false (string-contains? full-ex "https://"))
  (check-true (string-contains? full-ex "Portable Dispatches"))
  (check-true (string-contains? full-ex "interactive"))
  (check-true (string-contains? full-ex "Rulebook Lifecycle"))
  (check-true (string-contains? full-ex "portable-compiler-notes"))
  (check-true (string-contains? full-ex "Docs"))
  (check-true (string-contains? full-ex "Diagram"))

  (define short-ex (markdown->excerpt md 55))
  (check-true (<= (string-length short-ex) 55))
  (check-true (string-suffix? short-ex "..."))
  (check-equal? (markdown->excerpt #f) "")
  (check-equal? (markdown->excerpt "   \n\n  ") ""))

(test-case "markdown->toc extracts headings, strips inline formatting, and deduplicates anchors"
  (define md
    (string-append
     "# Overview & `Core`\n"
     "```markdown\n# Not A Heading\n```\n"
     "## Setup [[guide|Guide]]\n"
     "### Setup Guide\n"
     "#### Deep *Detail*\n"))
  (check-equal? (markdown->toc md)
                '((1 "Overview & Core" "overview-core")
                  (2 "Setup Guide" "setup-guide")
                  (3 "Setup Guide" "setup-guide-2")
                  (4 "Deep Detail" "deep-detail")))
  (check-equal? (markdown->toc "Plain paragraph without headings.") '())
  (check-equal? (markdown->toc #f) '()))

(test-case "strip-inline-markdown preserves [non-link] before [link](url) and handles +inf.0 and 25KB inputs"
  (check-equal?
   (markdown->excerpt "See [first] and then [second](https://example.com)." 160)
   "See [first] and then second.")
  (check-equal?
   (markdown->excerpt "See ![first] and then ![second](https://example.com/a.png)." 160)
   "See ![first] and then second.")
  (check-equal? (markdown->excerpt "Hello world" +inf.0) "Hello world")
  (check-equal? (markdown->excerpt "Hello world" -inf.0) "Hello world")
  (check-equal? (markdown->excerpt "Hello world" +nan.0) "Hello world")
  (check-equal? (markdown->excerpt "Hello world" 10.7) "Hello...")

  (define large-chunk
    (string-append
     "## Section Heading\n\n"
     "Portable **compiler** notes with [ref] and [link](https://example.com) plus [[wiki|Wiki]].\n\n"))
  (define large-md
    (apply string-append
           (for/list ([_i (in-range 250)]) large-chunk)))
  (check-true (> (string-length large-md) 24000))
  (define ex (markdown->excerpt large-md 160))
  (check-true (<= (string-length ex) 160))
  (check-true (string-contains? ex "Section Heading"))
  (define toc (markdown->toc large-md))
  (check-equal? (length toc) 250)
  (check-equal? (caddr (car toc)) "section-heading")
  (check-equal? (caddr (cadr toc)) "section-heading-2"))

(test-case "markdown->excerpt handles 50,000 repeated unmatched sigils in linear time"
  (define t0 (current-inexact-milliseconds))
  (check-equal? (markdown->excerpt (make-string 50000 #\[) 160)
                (string-append (make-string 157 #\[) "..."))
  (check-equal? (markdown->excerpt (make-string 50000 #\*) 160) "")
  (check-equal? (markdown->excerpt (make-string 50000 #\`) 160) "")
  (check-equal? (markdown->excerpt (make-string 50000 #\~) 160) "")
  (define img-open (apply string-append (for/list ([_i (in-range 10000)]) "![a")))
  (check-true (> (string-length (markdown->excerpt img-open 160)) 0))
  (define link-open (apply string-append (for/list ([_i (in-range 10000)]) "[a](")))
  (check-true (> (string-length (markdown->excerpt link-open 160)) 0))
  (define elapsed (- (current-inexact-milliseconds) t0))
  (check-true (< elapsed 2000) (format "Elapsed ~a ms exceeded 2000 ms" elapsed)))

(test-case "GAP-11: markdown->excerpt matches JS parser on nested unclosed [[ and + bullets"
  (check-equal?
   (markdown->excerpt "[[unclosed and later [[real|Real]] and [unclosed link and ![unclosed img" 200)
   "[[unclosed and later Real and [unclosed link and ![unclosed img")
  (check-equal?
   (markdown->excerpt "+ plus bullet\n- dash bullet\n* star bullet" 200)
   "plus bullet dash bullet star bullet")
  (check-equal?
   (markdown->excerpt "[[]] and [[|label]] and [[target|]]" 200)
   "[[]] and [[|label]] and target"))
