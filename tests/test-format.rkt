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

(test-case "interpolate-template resolves [indirect], [<prop> of indirect], and player flags safely"
  (define s0 (bar:make-world-state))
  (define s1 (action-result-state (execute-action s0 (action 'go 'west #f (hasheq)))))
  (define s2
    (world-set-flag
     (world-set-flag
      (world-set-flag s1 '__rng 99999)
      'session-user-id "secret-uid")
     'health 85))
  (define ale (world-get-thing s2 'house-ale))
  (define lefty (world-get-thing s2 'lefty))
  (define act (action 'use 'house-ale 'lefty (hasheq)))

  (check-equal?
   (interpolate-template
    "Gave [name of target] ($[price of target]) to [indirect] ([kind of indirect]) with cash $[cash] and health [player's health]."
    s2 act ale lefty)
   "Gave House Ale ($6) to Lefty (person) with cash $25 and health 85.")

  ;; Internal RNG / session flags are never exposed via template interpolation
  (check-equal?
   (interpolate-template "Internal [__rng] [session-user-id] [__revisions]." s2 act ale lefty)
   "Internal [__rng] [session-user-id] [__revisions].")

  ;; Topic symbol indirect falls back to display string
  (check-equal?
   (interpolate-template "Asked [name of target] about [indirect]." s2 (action 'talk 'lefty 'paris (hasheq)) lefty 'paris)
   "Asked Lefty about paris."))

(test-case "format-lsl-source is deterministic, idempotent, and preserves comments, literals, and multi-line rules"
  ;; Empty, whitespace-only, and comment-only buffers succeed idempotently
  (for ([s (in-list '("" "   \n\t\r\n" "# header comment\n" "# line 1\n# line 2\n"))])
    (define r1 (format-lsl-source s))
    (check-true (lsl-format-result-ok? r1) (format "Failed on ~s: ~a" s (lsl-format-result-errors r1)))
    (define r2 (format-lsl-source (lsl-format-result-text r1)))
    (check-true (lsl-format-result-ok? r2))
    (check-equal? (lsl-format-result-text r2) (lsl-format-result-text r1)))

  ;; Messy spacing, CRLF, excessive blank lines, lowercase starters, inline & section comments, verbatim literals
  (define literal-str "  before:   hello   world  :  [title of target] ")
  (define comment-str "#   keep   this:   comment   verbatim")
  (define messy
    (string-append
     "#lang   lsl\r\n"
     "title   is   \"" literal-str "\"  .   # inline title note\r\n\r\n\r\n"
     comment-str "\r\n"
     "foyer   is   a   room   at   \"/foyer\"  .\r\n"
     "the description of foyer is \"Plain.\"  .\r\n"
     "the player starts in foyer .\r\n"))
  (define r-messy (format-lsl-source messy))
  (check-true (lsl-format-result-ok? r-messy) (format "Errs: ~a" (lsl-format-result-errors r-messy)))
  (define txt (lsl-format-result-text r-messy))
  (check-false (string-contains? txt "\r"))
  (check-false (string-contains? txt "\n\n\n"))
  (check-true (string-contains? txt (string-append "Title is \"" literal-str "\". # inline title note")))
  (check-true (string-contains? txt (string-append "\n\n" comment-str "\n")))
  (check-true (string-contains? txt "foyer is a room at \"/foyer\"."))
  (check-true (string-contains? txt "The description of foyer is \"Plain.\"."))
  (check-true (string-contains? txt "The player starts in foyer."))
  (check-equal? (lsl-format-result-text (format-lsl-source txt)) txt)

  ;; Multi-line 2-space indentation for >= 3 top-level 'and' effects (without splitting 'clamp between ... and ...' or 'if ... and ... then')
  (define multi-rule
    (string-append
     "#lang lsl\n"
     "Title is \"Multi\".\n"
     "Lobby is a room.\n"
     "Gizmo is a thing in Lobby.\n"
     "Instead of using Gizmo: clamp cash between 1 and 6 and if flag-a is 1 and flag-b is 2 then set c to true and say \"done\".\n"))
  (define r-multi (format-lsl-source multi-rule))
  (check-true (lsl-format-result-ok? r-multi) (format "Multi errs: ~a" (lsl-format-result-errors r-multi)))
  (define mtxt (lsl-format-result-text r-multi))
  (check-true (string-contains? mtxt "Instead of using Gizmo:\n  clamp cash between 1 and 6 and\n  if flag-a is 1 and flag-b is 2 then set c to true and\n  say \"done\".\n"))
  (check-equal? (lsl-format-result-text (format-lsl-source mtxt)) mtxt)

  ;; Syntax error and invalid input rejection
  (define r-bad1 (format-lsl-source "#lang lsl\nTitle is \"unterminated\n"))
  (check-false (lsl-format-result-ok? r-bad1))
  (check-false (lsl-format-result-text r-bad1))
  (check-true (pair? (lsl-format-result-errors r-bad1)))
  (check-equal? (lsl-compile-error-line (car (lsl-format-result-errors r-bad1))) 2)

  (define r-bad2 (format-lsl-source "Title is \"Okay\"\nLobby is a room.\n"))
  (check-false (lsl-format-result-ok? r-bad2))
  (check-true (pair? (lsl-format-result-errors r-bad2)))

  (define r-nul (format-lsl-source "Title is \"A\u0000B\".\n"))
  (check-false (lsl-format-result-ok? r-nul)))

(define (fmt-spec->comparable s)
  (list (world-spec-title s)
        (world-spec-intro s)
        (world-spec-subtitle s)
        (world-spec-default-mode s)
        (world-spec-default-scope s)
        (world-spec-theme s)
        (world-spec-map-title s)
        (world-spec-soundtrack s)
        (world-spec-status-kinds s)
        (map kind-def-name (world-spec-kinds s))
        (map relation-def-name (world-spec-relations s))
        (map room-def-id (world-spec-rooms s))
        (map room-def-route (world-spec-rooms s))
        (map thing-inst-id (world-spec-initial-things s))
        (map thing-inst-kind (world-spec-initial-things s))
        (map thing-inst-properties (world-spec-initial-things s))
        (map thing-inst-description (world-spec-initial-things s))
        (length (world-spec-rules s))
        (world-spec-initial-room s)
        (world-spec-initial-flags s)))

(test-case "format-lsl-source preserves capitalized keyword-colliding entity, room, and flag names"
  (define kw-entities-src
    (string-append
     "#lang lsl\n"
     "Title is \"Keyword Names\".\n"
     "Before entering Vault Room: say \"Locked.\".\n"
     "Vault Room is a room at \"/vault\".\n"
     "Inventory Room is a room at \"/inv\".\n"
     "Main Inventory Room is a room at \"/main-inv\".\n"
     "In Box is a thing in Vault Room.\n"
     "Say is a thing in Vault Room.\n"
     "Target is a thing in Vault Room.\n"
     "Lever is a thing in Vault Room.\n"
     "Player One is a thing in Vault Room.\n"
     "True Grit is a thing in Vault Room.\n"
     "Bed And Breakfast is a thing in Vault Room.\n"
     "If Box is a thing in Vault Room.\n"
     "When is a thing in Vault Room.\n"
     "The description of Target is \"old\".\n"
     "The description of True Grit is \"Novel.\".\n"
     "The description of Player One is \"Hero.\".\n"
     "The player starts in Vault Room.\n"
     "The player starts not Count.\n"
     "Instead of examining In Box: say \"Box.\".\n"
     "Before examining When: say \"W.\".\n"
     "Instead of using Say: move Say to inventory and say \"Moved\".\n"
     "Instead of using Lever: set description of Target to \"new\".\n"
     "Instead of using Player One: move Player One to Vault Room and say \"Moved.\".\n"
     "Instead of using Bed And Breakfast: move Bed And Breakfast to Main Inventory Room and say \"1\" and say \"2\".\n"
     "Instead of using If Box when player is in Inventory Room and Count is false: if If Box is in Vault Room then move If Box to inventory and say \"1\" and say \"2\".\n"))
  (define c-orig (compile-lsl-source kw-entities-src))
  (check-true (lsl-compile-result-ok? c-orig) (format "~a" (lsl-compile-result-errors c-orig)))

  (define f1 (format-lsl-source kw-entities-src))
  (check-true (lsl-format-result-ok? f1) (format "~a" (lsl-format-result-errors f1)))
  (define ftxt (lsl-format-result-text f1))
  (check-true (string-contains? ftxt "Vault Room is a room at \"/vault\"."))
  (check-true (string-contains? ftxt "Instead of examining In Box: say \"Box.\"."))
  (check-true (string-contains? ftxt "Before examining When: say \"W.\"."))
  (check-true (string-contains? ftxt "Instead of using Say: move Say to inventory and say \"Moved\"."))
  (check-true (string-contains? ftxt "Instead of using Lever: set description of Target to \"new\"."))
  (check-true (string-contains? ftxt "Instead of using Player One: move Player One to Vault Room and say \"Moved.\"."))
  (check-true (string-contains? ftxt "The description of True Grit is \"Novel.\"."))
  (check-true (string-contains? ftxt "The description of Player One is \"Hero.\"."))
  (check-true (string-contains? ftxt "  move Bed And Breakfast to Main Inventory Room and\n"))
  (check-true (string-contains? ftxt "Instead of using If Box when player is in Inventory Room and Count is false:\n"))
  (check-true (string-contains? ftxt "  if If Box is in Vault Room then move If Box to inventory and\n"))

  (define f2 (format-lsl-source ftxt))
  (check-true (lsl-format-result-ok? f2) (format "~a" (lsl-format-result-errors f2)))
  (check-equal? (lsl-format-result-text f2) ftxt)

  (define c-fmt (compile-lsl-source ftxt))
  (check-true (lsl-compile-result-ok? c-fmt) (format "~a" (lsl-compile-result-errors c-fmt)))
  (check-equal? (fmt-spec->comparable (lsl-compile-result-spec c-fmt))
                (fmt-spec->comparable (lsl-compile-result-spec c-orig)))

  ;; Semantic runtime check: Target vs target ('Lever')
  (define s0 (make-initial-state (lsl-compile-result-spec c-fmt)))
  (define res (execute-action s0 (action 'use 'lever #f (hasheq))))
  (check-true (action-result-ok? res))
  (define s1 (action-result-state res))
  (check-equal? (thing-inst-description (world-get-thing s1 'target)) "new")
  (check-equal? (thing-inst-description (world-get-thing s1 'lever)) ""))

(test-case "format-lsl-source preserves mid-statement # comments without swallowing code"
  (define cases
    (list
     (string-append
      "#lang lsl\n"
      "Title is \"Foo\" # inline\n"
      ".\n"
      "Lobby is a room.\n")
     (string-append
      "#lang lsl\n"
      "Title is \"Foo\".\n"
      "Lobby is a room # main room\n"
      "at \"/lobby\".\n")
     (string-append
      "#lang lsl\n"
      "Title is \"Foo\".\n"
      "Lobby is a room # first comment\n"
      "  # second comment\n"
      "  at \"/lobby\".\n")
     (string-append
      "#lang lsl\n"
      "Title is \"Post\".\n"
      "A Post is a kind of content.\n"
      "A Post has a text called title # title field\n"
      "  and a boolean called published.\n"
      "Desk is a room at \"/desk\".\n"
      "The player starts in Desk.\n")
     (string-append
      "#lang lsl\n"
      "Title is \"When Comment\".\n"
      "Lobby is a room.\n"
      "Key is a thing in Lobby.\n"
      "The player starts in Lobby.\n"
      "Instead of using Key when flag-a is 1 # cmt\n"
      "and flag-b is 2: say \"1\".\n")
     (string-append
      "#lang lsl\n"
      "Title is \"If Comment\".\n"
      "Desk is a room at \"/desk\".\n"
      "Key is a thing in Desk.\n"
      "The player starts in Desk.\n"
      "The player starts not unlocked.\n"
      "Instead of using Key:\n"
      "  if unlocked is true # already unlocked\n"
      "  then say \"Already.\" and set unlocked to true and record revision.\n")
     (string-append
      "#lang lsl\n"
      "Title is \"Rule Comment Shapes\".\n"
      "Lobby is a room.\n"
      "Key is a thing in Lobby.\n"
      "The player starts in Lobby.\n"
      "Instead of using Key:\n"
      "  say \"1\" # trailing before dot\n"
      ".\n"
      "Before using Key:\n"
      "  say \"A\" # before and\n"
      "  and # after and\n"
      "  say \"B\".\n")))
  (for ([src (in-list cases)]
        [idx (in-naturals)])
    (define c-orig (compile-lsl-source src))
    (check-true (lsl-compile-result-ok? c-orig)
                (format "Original case ~a failed compile: ~a" idx (lsl-compile-result-errors c-orig)))
    (define f1 (format-lsl-source src))
    (check-true (lsl-format-result-ok? f1)
                (format "Case ~a pass 1 failed: ~a" idx (lsl-format-result-errors f1)))
    (define txt1 (lsl-format-result-text f1))
    (define f2 (format-lsl-source txt1))
    (check-true (lsl-format-result-ok? f2)
                (format "Case ~a pass 2 failed: ~a\nFormatted:\n~a" idx (lsl-format-result-errors f2) txt1))
    (check-equal? (lsl-format-result-text f2) txt1
                  (format "Case ~a not idempotent:\n~a" idx txt1))
    (define c-fmt (compile-lsl-source txt1))
    (check-true (lsl-compile-result-ok? c-fmt)
                (format "Case ~a formatted failed compile: ~a\nFormatted:\n~a" idx (lsl-compile-result-errors c-fmt) txt1))
    (check-equal? (fmt-spec->comparable (lsl-compile-result-spec c-fmt))
                  (fmt-spec->comparable (lsl-compile-result-spec c-orig))
                  (format "Case ~a semantic drift" idx))))

(test-case "format-lsl-source preserves Allow targets starting with verb words (Create Post, Delete Log, Order)"
  (define allow-src
    (string-append
     "#lang lsl\n"
     "Title is \"Allow Target Boundary\".\n"
     "Lobby is a room at \"/lobby\".\n"
     "A Create Post is a kind of content.\n"
     "A Delete Log is a kind of content.\n"
     "An Order is a kind of content.\n"
     "Allow admins to manage Create Post and Delete Log.\n"
     "Allow admins to manage Order and Create Post.\n"
     "Allow admins to read Order.\n"
     "Allow admins to read, write, and delete Create Post.\n"
     "Allow admins to go to Order.\n"
     "The player starts in Lobby.\n"))
  (define c-orig (compile-lsl-source allow-src))
  (check-true (lsl-compile-result-ok? c-orig)
              (format "Allow original compile failed: ~a" (lsl-compile-result-errors c-orig)))

  (define f1 (format-lsl-source allow-src))
  (check-true (lsl-format-result-ok? f1)
              (format "Allow format pass 1 failed: ~a" (lsl-format-result-errors f1)))
  (define ftxt (lsl-format-result-text f1))
  (check-true (string-contains? ftxt "Allow admins to manage Create Post and Delete Log."))
  (check-true (string-contains? ftxt "Allow admins to manage Order and Create Post."))
  (check-true (string-contains? ftxt "Allow admins to read Order."))
  (check-true (string-contains? ftxt "Allow admins to read, write, and delete Create Post."))
  (check-true (string-contains? ftxt "Allow admins to go to Order."))

  (define f2 (format-lsl-source ftxt))
  (check-true (lsl-format-result-ok? f2)
              (format "Allow format pass 2 failed: ~a\nFormatted:\n~a" (lsl-format-result-errors f2) ftxt))
  (check-equal? (lsl-format-result-text f2) ftxt)

  (define c-fmt (compile-lsl-source ftxt))
  (check-true (lsl-compile-result-ok? c-fmt)
              (format "Allow formatted compile failed: ~a\nFormatted:\n~a" (lsl-compile-result-errors c-fmt) ftxt))
  (check-equal? (fmt-spec->comparable (lsl-compile-result-spec c-fmt))
                (fmt-spec->comparable (lsl-compile-result-spec c-orig))))

(test-case "format-lsl-source preserves consecutive # comments before '.' and 'and' in colon bodies"
  (define cases
    (list
     ;; 1-effect rule with 2 consecutive trailing comments before '.'
     (string-append
      "#lang lsl\n"
      "Title is \"Consec Dot 1\".\n"
      "Lobby is a room.\n"
      "Key is a thing in Lobby.\n"
      "The player starts in Lobby.\n"
      "Instead of using Key:\n"
      "  say \"1\" # cmt1\n"
      "  # cmt2\n"
      "  .\n")
     ;; 3-effect rule with 2 consecutive comments before 'and' and before '.'
     (string-append
      "#lang lsl\n"
      "Title is \"Consec 3 Eff\".\n"
      "Lobby is a room.\n"
      "Key is a thing in Lobby.\n"
      "The player starts in Lobby.\n"
      "Instead of using Key:\n"
      "  say \"1\" # c1\n"
      "  # c2\n"
      "  and say \"2\"\n"
      "  and say \"3\" # c3\n"
      "  # c4\n"
      "  .\n")
     ;; Every turn and To phrase with consecutive comments before 'and' and '.'
     (string-append
      "#lang lsl\n"
      "Title is \"Every And To Consec\".\n"
      "Lobby is a room.\n"
      "Key is a thing in Lobby.\n"
      "The player starts in Lobby.\n"
      "To ping (item):\n"
      "  say \"p1\" # t1\n"
      "  # t2\n"
      "  and say \"p2\" # t3\n"
      "  # t4\n"
      "  .\n"
      "Every turn:\n"
      "  say \"e1\" # e1a\n"
      "  # e1b\n"
      "  and # e-after\n"
      "  # e2-pre\n"
      "  say \"e2\" # e2a\n"
      "  # e2b\n"
      "  and say \"e3\" # e3a\n"
      "  # e3b\n"
      "  .\n")
     ;; Colon followed by 2 comments + trailing comment after '.'
     (string-append
      "#lang lsl\n"
      "Title is \"Colon And Trailing\".\n"
      "Lobby is a room.\n"
      "Key is a thing in Lobby.\n"
      "The player starts in Lobby.\n"
      "Instead of using Key: # col1\n"
      "  # col2\n"
      "  say \"1\" # end1\n"
      "  # end2\n"
      "  . # after-dot\n")))
  (for ([src (in-list cases)]
        [idx (in-naturals)])
    (define c-orig (compile-lsl-source src))
    (check-true (lsl-compile-result-ok? c-orig)
                (format "Consec case ~a original compile failed: ~a" idx (lsl-compile-result-errors c-orig)))
    (define f1 (format-lsl-source src))
    (check-true (lsl-format-result-ok? f1)
                (format "Consec case ~a pass 1 failed: ~a" idx (lsl-format-result-errors f1)))
    (define txt1 (lsl-format-result-text f1))
    (define f2 (format-lsl-source txt1))
    (check-true (lsl-format-result-ok? f2)
                (format "Consec case ~a pass 2 failed: ~a\nFormatted:\n~a" idx (lsl-format-result-errors f2) txt1))
    (check-equal? (lsl-format-result-text f2) txt1
                  (format "Consec case ~a not idempotent:\n~a" idx txt1))
    (define c-fmt (compile-lsl-source txt1))
    (check-true (lsl-compile-result-ok? c-fmt)
                (format "Consec case ~a formatted compile failed: ~a\nFormatted:\n~a" idx (lsl-compile-result-errors c-fmt) txt1))
    (check-equal? (fmt-spec->comparable (lsl-compile-result-spec c-fmt))
                  (fmt-spec->comparable (lsl-compile-result-spec c-orig))
                  (format "Consec case ~a semantic drift" idx))))

(test-case "markdown->html renders GFM pipe tables, alignment, escaped pipes, XSS escaping, <ol>/<ul> transitions, and <hr class=\"md-hr\">"
  (define md
    (string-append
     "## Comparison\n\n"
     "| Name | Align L | Align C | Align R |\n"
     "|---|:---|:---:|---:|\n"
     "| `A\\|B` | [[page-a|Page A]] | **bold** | 100 |\n"
     "| Short |\n"
     "| Over | 1 | 2 | 3 | extra |\n\n"
     "1. First step\n"
     "2. Second step\n"
     "- Bullet one\n"
     "+ Bullet two\n\n"
     "---\n\n"
     "***\n\n"
     "___\n\n"
     "```markdown\n"
     "| Code | Table |\n"
     "|---|---|\n"
     "| 1 | 2 |\n"
     "---\n"
     "```\n"))
  (define rec (hasheq 'id "page-a" 'name "Page A" 'properties (hasheq 'slug "page-a" 'title "Page A")))
  (define html (markdown->html md (list rec)))
  (check-true (string-contains? html "<div class=\"md-table-wrap\"><table class=\"md-table\"><thead><tr>"))
  (check-true (string-contains? html "<th>Name</th>"))
  (check-true (string-contains? html "<th style=\"text-align:left\">Align L</th>"))
  (check-true (string-contains? html "<th style=\"text-align:center\">Align C</th>"))
  (check-true (string-contains? html "<th style=\"text-align:right\">Align R</th>"))
  (check-true (string-contains? html "<td><code>A|B</code></td>"))
  (check-true (string-contains? html "<td style=\"text-align:left\"><a href=\"#wiki/page-a\">Page A</a></td>"))
  (check-true (string-contains? html "<td style=\"text-align:center\"><strong>bold</strong></td>"))
  (check-true (string-contains? html "<td style=\"text-align:right\">100</td>"))
  ;; Short row padded to 4 columns; extra column truncated
  (check-true (string-contains? html "<tr><td>Short</td><td style=\"text-align:left\"></td><td style=\"text-align:center\"></td><td style=\"text-align:right\"></td></tr>"))
  (check-true (string-contains? html "<tr><td>Over</td><td style=\"text-align:left\">1</td><td style=\"text-align:center\">2</td><td style=\"text-align:right\">3</td></tr>"))
  (check-false (string-contains? html "<td>extra</td>"))
  ;; Ordered/unordered list transitions
  (check-true (string-contains? html "<ol><li>First step</li><li>Second step</li></ol>"))
  (check-true (string-contains? html "<ul><li>Bullet one</li><li>Bullet two</li></ul>"))
  ;; Horizontal rules (3 outside fence, none from table separator or fenced block)
  (check-true (string-contains? html "<hr class=\"md-hr\">"))
  (check-true (string-contains? html "<pre><code class=\"language-markdown\">| Code | Table |"))

  ;; Zero body rows emits consistent empty <tbody></tbody>
  (define empty-body-html (markdown->html "| Only Header |\n|---|\n"))
  (check-equal? empty-body-html
                "<div class=\"md-table-wrap\"><table class=\"md-table\"><thead><tr><th>Only Header</th></tr></thead><tbody></tbody></table></div>")

  ;; XSS inside table cells is strictly escaped
  (define xss-md
    (string-append
     "| <script>alert(1)</script> | [Click](javascript:alert(1)) |\n"
     "|---|---|\n"
     "| <img src=x onerror=alert(1)> | [Link](https://example.com) |\n"))
  (define xss-html (markdown->html xss-md))
  (check-false (string-contains? xss-html "<script>"))
  (check-false (string-contains? xss-html "<img"))
  (check-false (string-contains? xss-html "javascript:"))
  (check-true (string-contains? xss-html "&lt;script&gt;alert(1)&lt;/script&gt;"))
  (check-true (string-contains? xss-html "&lt;img src=x onerror=alert(1)&gt;")))

(test-case "markdown->plain-text and markdown->excerpt strip <hr>, GFM table separators, and pipe syntax cleanly"
  (define md
    (string-append
     "## Telemetry\n\n"
     "---\n\n"
     "| Store | Static c=64 | Notes |\n"
     "|---|---:|:---:|\n"
     "| NSFW-LSL | 89,459 rps | `401\\|403` [[page-a|Alpha]] |\n\n"
     "***\n"))
  (define plain (markdown->plain-text md))
  (check-equal? plain "Telemetry Store Static c=64 Notes NSFW-LSL 89,459 rps 401|403 Alpha")
  (check-false (string-contains? plain "|---"))
  (check-false (string-contains? plain "---"))
  (check-equal? (markdown->excerpt md 200) plain))

(test-case "markdown->excerpt parity on inclusive max-cut space boundary and empty list markers"
  ;; Space at exact index 157 (limit - 3 for limit=160) keeps preceding word "bbbbbb"
  (define md-space-157 (string-append (make-string 150 #\a) " bbbbbb ccc dddd"))
  (check-equal? (string-length (markdown->excerpt md-space-157 160)) 160)
  (check-equal? (markdown->excerpt md-space-157 160)
                (string-append (make-string 150 #\a) " bbbbbb..."))

  ;; Space at exact min-cut (quotient limit 2 = 80) is honored
  (define md-space-80 (string-append (make-string 80 #\a) " " (make-string 90 #\b)))
  (check-equal? (markdown->excerpt md-space-80 160)
                (string-append (make-string 80 #\a) "..."))

  ;; Empty list markers with trailing whitespace strip cleanly without leaving "1. -"
  (check-equal? (markdown->plain-text "1. \n- \n2. real") "real")
  (check-equal? (markdown->excerpt "1. \n- \n2. real" 160) "real")
  (check-equal? (markdown->excerpt "Hello world" 2) "He"))
