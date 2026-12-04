#lang racket/base

(require rackunit
         brag/support
         "../lang/lexer.rkt"
         "../lang/grammar.rkt")

(define (lex-string s)
  (apply-lexer lsl-lexer s))

(define (parse-string s)
  (syntax->datum (parse (lex-string s))))

(test-case "lexer skips comments and whitespace and preserves source locations"
  (define toks
    (lex-string "#lang lsl\n# a comment\nTitle is \"Bar\".\n"))
  (check-equal? (length toks) 4)
  (define first-tok (car toks))
  (check-true (srcloc-token? first-tok))
  (check-equal? (token-struct-type (srcloc-token-token first-tok)) 'TITLE)
  (check-equal? (srcloc-line (srcloc-token-srcloc first-tok)) 3)
  (check-equal? (srcloc-column (srcloc-token-srcloc first-tok)) 0))

(test-case "lexer handles literals, case-sensitive tokens, keywords, and words"
  (define toks
    (lex-string
     (string-append
      "Title Intro Before Check Instead Carry Report "
      "A An The a an the "
      "north south east west text number boolean "
      "true false 401 -3 12.5 "
      "\"hello \\\"world\\\"\\nline2\" "
      "Lefty's house-ale id_card West.")))
  (define pairs
    (map (lambda (st)
           (define t (srcloc-token-token st))
           (cons (token-struct-type t) (token-struct-val t)))
         toks))
  (check-equal?
   pairs
   '((TITLE . "Title")
     (INTRO . "Intro")
     (BEFORE . "Before")
     (CHECK . "Check")
     (INSTEAD . "Instead")
     (CARRY . "Carry")
     (REPORT . "Report")
     (A_CAP . "A")
     (AN_CAP . "An")
     (THE_CAP . "The")
     (A . "a")
     (AN . "an")
     (THE . "the")
     (CARDINAL . north)
     (CARDINAL . south)
     (CARDINAL . east)
     (CARDINAL . west)
     (TYPE . text)
     (TYPE . number)
     (TYPE . boolean)
     (BOOL . #t)
     (BOOL . #f)
     (NUMBER . 401)
     (NUMBER . -3)
     (NUMBER . 12.5)
     (STRING . "hello \"world\"\nline2")
     (WORD . "Lefty's")
     (WORD . "house-ale")
     (WORD . "id_card")
     (WORD . "West")
     (DOT . "."))))

(test-case "sentence family 1: scene metadata (title, intro, player start)"
  (define ast
    (parse-string
     (string-append
      "Title is \"Lefty's CRUD Bar\".\n"
      "Intro is \"Welcome to Lefty's.\".\n"
      "The player starts in The Back Alley.\n"
      "The player starts not authenticated.\n"
      "The player starts sober.\n")))
  (check-equal?
   ast
   '(program
     (title-stmt "Lefty's CRUD Bar")
     (intro-stmt "Welcome to Lefty's.")
     (player-start-room (ref-name (name "Back" "Alley")))
     (player-start-flag "not" "authenticated")
     (player-start-flag "sober"))))

(test-case "sentence family 2: kinds and typed properties"
  (define ast
    (parse-string
     (string-append
      "A Drink is a kind of thing.\n"
      "An Entry is a kind of thing.\n"
      "A Drink has a text called name and a number called price and a boolean called iced.\n")))
  (check-equal?
   ast
   '(program
     (kind-decl (name "Drink") (name "thing"))
     (kind-decl (name "Entry") (name "thing"))
     (has-decl (name "Drink")
               (prop-spec text "name")
               (prop-spec number "price")
               (prop-spec boolean "iced")))))

(test-case "sentence family 3: relations and cardinalities"
  (define ast
    (parse-string
     (string-append
      "Tab relates one Guest to various Drinks.\n"
      "Seat relates one Guest to one thing.\n"
      "Tags relates various things to various things.\n")))
  (check-equal?
   ast
   '(program
     (relation-decl (name "Tab") (cardinality "one") (name "Guest") (cardinality "various") (name "Drinks"))
     (relation-decl (name "Seat") (cardinality "one") (name "Guest") (cardinality "one") (name "thing"))
     (relation-decl (name "Tags") (cardinality "various") (name "things") (cardinality "various") (name "things")))))

(test-case "sentence family 4: rooms, exits, things, properties, and hotspot coordinates"
  (define ast
    (parse-string
     (string-append
      "The Back Alley is a room at \"/alley\".\n"
      "Leftys Bar is a room at \"/bar\".\n"
      "The Void is a room.\n"
      "Leftys Bar is west of The Back Alley.\n"
      "east of Leftys Bar is The Back Alley.\n"
      "The description of The Back Alley is \"A damp alley.\".\n"
      "The backdrop of The Back Alley is \"alley.svg\".\n"
      "The ID Card is a thing in The Back Alley.\n"
      "The hotspot of The ID Card is at 72, 78 size 14 by 12.\n"
      "House Ale is a Drink in Leftys Bar with name \"House Ale\" and price 6 and iced false.\n"
      "The price of House Ale is 7.\n")))
  (check-equal?
   ast
   '(program
     (room-decl (ref-name (name "Back" "Alley")) "/alley")
     (room-decl (ref-name (name "Leftys" "Bar")) "/bar")
     (room-decl (ref-name (name "Void")))
     (room-exit-decl (ref-name (name "Leftys" "Bar")) west (ref-name (name "Back" "Alley")))
     (room-exit-decl east (ref-name (name "Leftys" "Bar")) (ref-name (name "Back" "Alley")))
     (prop-assign-stmt (prop-key "description") (ref-name (name "Back" "Alley")) "A damp alley.")
     (prop-assign-stmt (prop-key "backdrop") (ref-name (name "Back" "Alley")) "alley.svg")
     (thing-decl (ref-name (name "ID" "Card")) (name "thing") (ref-name (name "Back" "Alley")))
     (hotspot-stmt (ref-name (name "ID" "Card")) 72 78 14 12)
     (thing-decl (ref-name (name "House" "Ale"))
                 (name "Drink")
                 (ref-name (name "Leftys" "Bar"))
                 (prop-init "name" "House Ale")
                 (prop-init "price" 6)
                 (prop-init "iced" #f))
     (prop-assign-stmt (prop-key "price") (ref-name (name "House" "Ale")) 7))))

(test-case "sentence family 5: rulebooks, HTTP status refusals, conditions, and effects"
  (define ast
    (parse-string
     (string-append
      "Before ordering a Drink when the player is not authenticated: refuse 401 with \"Show some ID.\".\n"
      "Check entering The VIP Lounge when player is not carrying The ID Card: refuse 401 with \"Need ID.\".\n"
      "Instead of talking to Lefty when the player is in Leftys Bar: say \"Lefty polishes a glass.\".\n"
      "Before taking Lefty: refuse with \"Lefty refuses.\".\n"
      "Carry out using The ID Card: set authenticated to true and say \"You flash your ID card.\".\n"
      "Carry out ordering a Drink: create a Drink on Tab and say \"Fresh pour.\".\n"
      "Carry out creating an Ale: create an Ale.\n"
      "Carry out deleting a Drink: delete target and say \"Cleared.\".\n"
      "Report looking when player is authenticated and player is in Leftys Bar: say \"All clear.\".\n"
      "Before going north: say \"Heading north.\".\n"
      "Carry out using The ID Card on The Scanner: set scanned to true.\n")))
  (check-equal?
   ast
   '(program
     (rule-stmt
      (phase-head "Before")
      (rule-action "ordering" (name "Drink"))
      (cond-expr (cond-atom "not" "authenticated"))
      (effect-list (refuse-effect 401 "Show some ID.")))
     (rule-stmt
      (phase-head "Check")
      (rule-action "entering" (ref-name (name "VIP" "Lounge")))
      (cond-expr (cond-atom "not" "carrying" (ref-name (name "ID" "Card"))))
      (effect-list (refuse-effect 401 "Need ID.")))
     (rule-stmt
      (phase-head "Instead")
      (rule-action "talking" (ref-name (name "Lefty")))
      (cond-expr (cond-atom "in" (ref-name (name "Leftys" "Bar"))))
      (effect-list (say-effect "Lefty polishes a glass.")))
     (rule-stmt
      (phase-head "Before")
      (rule-action "taking" (ref-name (name "Lefty")))
      (effect-list (refuse-effect "Lefty refuses.")))
     (rule-stmt
      (phase-head "Carry" "out")
      (rule-action "using" (ref-name (name "ID" "Card")))
      (effect-list (set-effect "authenticated" #t)
                   (say-effect "You flash your ID card.")))
     (rule-stmt
      (phase-head "Carry" "out")
      (rule-action "ordering" (name "Drink"))
      (effect-list (create-effect (name "Drink") (name "Tab"))
                   (say-effect "Fresh pour.")))
     (rule-stmt
      (phase-head "Carry" "out")
      (rule-action "creating" (name "Ale"))
      (effect-list (create-effect (name "Ale"))))
     (rule-stmt
      (phase-head "Carry" "out")
      (rule-action "deleting" (name "Drink"))
      (effect-list (delete-effect)
                   (say-effect "Cleared.")))
     (rule-stmt
      (phase-head "Report")
      (rule-action "looking")
      (cond-expr (cond-atom "authenticated")
                 (cond-atom "in" (ref-name (name "Leftys" "Bar"))))
      (effect-list (say-effect "All clear.")))
     (rule-stmt
      (phase-head "Before")
      (rule-action "going" north)
      (effect-list (say-effect "Heading north.")))
     (rule-stmt
      (phase-head "Carry" "out")
      (rule-action "using" (ref-name (name "ID" "Card")) (ref-name (name "Scanner")))
      (effect-list (set-effect "scanned" #t))))))

(test-case "syntax and lex error detection on invalid inputs"
  ;; Missing trailing dot
  (check-exn exn:fail:parsing?
             (lambda () (parse-string "Title is \"Missing Dot\"")))
  ;; Missing colon in rule
  (check-exn exn:fail:parsing?
             (lambda () (parse-string "Before ordering a Drink say \"Oops\".")))
  ;; Invalid hotspot syntax (missing size)
  (check-exn exn:fail:parsing?
             (lambda () (parse-string "The hotspot of The ID Card is at 72, 78.")))
  ;; Invalid refuse without 'with'
  (check-exn exn:fail:parsing?
             (lambda () (parse-string "Before ordering a Drink: refuse 401 \"Bad\".")))
  ;; Invalid condition
  (check-exn exn:fail:parsing?
             (lambda () (parse-string "Before ordering a Drink when the moon is full: say \"No\".")))
  ;; Unrecognized token / punctuation
  (check-exn exn:fail:read?
             (lambda () (parse-string "Title is @invalid."))))
