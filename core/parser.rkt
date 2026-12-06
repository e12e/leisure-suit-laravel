#lang racket/base

(require "world.rkt"
         "actions.rkt")

(provide
 (struct-out parse-ok)
 (struct-out parse-ambiguous)
 (struct-out parse-error)
 valid-vocabulary
 parse-command)

;; ---------------------------------------------------------------------------
;; Parse Result Structs
;; ---------------------------------------------------------------------------

(struct parse-ok (action) #:transparent)
(struct parse-ambiguous (candidates prompt) #:transparent)
(struct parse-error (raw message) #:transparent)

;; ---------------------------------------------------------------------------
;; Sorting & Collection Helpers (RacketScript-safe)
;; ---------------------------------------------------------------------------

(define (sort-exits-by-dir exit-entries)
  (safe-merge-sort
   exit-entries
   (lambda (a b) (string<=? (car a) (car b)))))

(define (sym->str v)
  (if (symbol? v)
      (symbol->string v)
      (format "~a" v)))

;; ---------------------------------------------------------------------------
;; Bounded Vocabulary Snapshot
;; ---------------------------------------------------------------------------

(define (thing->vocab-entry t)
  (list (symbol->string (thing-inst-id t))
        (thing-inst-name t)
        (symbol->string (thing-inst-kind t))))

(define (valid-vocabulary state)
  (define spec (world-state-spec state))
  (define verbs (safe-map symbol->string canonical-verbs))
  (define visible
    (safe-map thing->vocab-entry (sort-things-by-id (world-visible-things state))))
  (define inv
    (safe-map thing->vocab-entry (sort-things-by-id (world-inventory state))))
  (define cur-room (world-room spec (world-state-current-room state)))
  (define exit-pairs
    (if cur-room
        (pairs-from-hash-or-alist (room-def-exits cur-room))
        '()))
  (define exits
    (sort-exits-by-dir
     (safe-map (lambda (p)
                 (define dir-str (sym->str (car p)))
                 (define dst-sym (if (symbol? (cdr p)) (cdr p) (as-sym (cdr p))))
                 (define dst-str (sym->str (cdr p)))
                 (define dst-room (and dst-sym (world-room spec dst-sym)))
                 (define dst-name (if dst-room (room-def-name dst-room) dst-str))
                 (list dir-str dst-str dst-name))
               exit-pairs)))
  (define kinds
    (sort-strings-asc
     (safe-map (lambda (kd) (symbol->string (kind-def-name kd)))
               (world-kinds-list spec))))
  (hasheq 'verbs verbs
          'visible-things visible
          'inventory inv
          'exits exits
          'kinds kinds))

;; ---------------------------------------------------------------------------
;; Lexical Preprocessing & Quote Extraction
;; ---------------------------------------------------------------------------

(define (extract-quoted-strings raw)
  (define len (string-length raw))
  (define i 0)
  (define in-quote? #f)
  (define span-start 0)
  (define uchunks '())
  (define qchunks '())
  (define qlist '())
  (run-iterative
   (lambda () (< i len))
   (lambda ()
     (let inner ([k 0])
       (when (and (< k 32) (< i len))
         (define c (string-ref raw i))
         (cond
           [in-quote?
            (cond
              [(and (char=? c #\\) (< (+ i 1) len))
               (when (> i span-start)
                 (set! qchunks (cons (substring raw span-start i) qchunks)))
               (set! qchunks (cons (substring raw (+ i 1) (+ i 2)) qchunks))
               (set! i (+ i 2))
               (set! span-start i)
               (inner (+ k 1))]
              [(char=? c #\")
               (when (> i span-start)
                 (set! qchunks (cons (substring raw span-start i) qchunks)))
               (set! qlist (cons (safe-string-append (safe-reverse qchunks)) qlist))
               (set! qchunks '())
               (set! uchunks (cons " " uchunks))
               (set! in-quote? #f)
               (set! i (+ i 1))
               (set! span-start i)
               (inner (+ k 1))]
              [else
               (set! i (+ i 1))
               (inner (+ k 1))])]
           [else
            (cond
              [(char=? c #\")
               (when (> i span-start)
                 (set! uchunks (cons (substring raw span-start i) uchunks)))
               (set! uchunks (cons " " uchunks))
               (set! in-quote? #t)
               (set! qchunks '())
               (set! i (+ i 1))
               (set! span-start i)
               (inner (+ k 1))]
              [else
               (set! i (+ i 1))
               (inner (+ k 1))])])))))
  (if in-quote?
      (values #f '() "Unclosed quote in command.")
      (begin
        (when (> len span-start)
          (set! uchunks (cons (substring raw span-start len) uchunks)))
        (values (safe-string-append (safe-reverse uchunks))
                (safe-reverse qlist)
                #f))))

(define (punct-char? c)
  (or (char=? c #\.)
      (char=? c #\,)
      (char=? c #\!)
      (char=? c #\?)
      (char=? c #\;)
      (char=? c #\:)))

(define (clean-token tok)
  (if (string=? tok "?")
      "?"
      (let* ([len (string-length tok)]
             [start (let find-s ([i 0])
                      (if (and (< i len) (punct-char? (string-ref tok i)))
                          (find-s (+ i 1))
                          i))]
             [end (let find-e ([i len])
                    (if (and (> i start) (punct-char? (string-ref tok (- i 1))))
                        (find-e (- i 1))
                        i))])
        (if (<= end start)
            ""
            (substring tok start end)))))

(define (tokenize-unquoted str)
  (define raw-toks (str-split-ws (str-downcase str)))
  (define ts raw-toks)
  (define acc '())
  (run-iterative
   (lambda () (pair? ts))
   (lambda ()
     (let inner ([k 0])
       (when (and (< k 32) (pair? ts))
         (define cleaned (clean-token (car ts)))
         (unless (string=? cleaned "")
           (set! acc (cons cleaned acc)))
         (set! ts (cdr ts))
         (inner (+ k 1))))))
  (safe-reverse acc))

;; ---------------------------------------------------------------------------
;; Vocabulary Tables: Directions, Multi-word Verbs, Aliases, Fillers, Preps
;; ---------------------------------------------------------------------------

(define direction-table
  '(("n" . north)
    ("north" . north)
    ("s" . south)
    ("south" . south)
    ("e" . east)
    ("east" . east)
    ("w" . west)
    ("west" . west)
    ("u" . up)
    ("up" . up)
    ("upstairs" . up)
    ("d" . down)
    ("down" . down)
    ("downstairs" . down)
    ("in" . in)
    ("inside" . in)
    ("out" . out)
    ("outside" . out)))

(define (lookup-direction state tok)
  (define entry (assoc tok direction-table))
  (if (not entry)
      #f
      (let* ([spec (world-state-spec state)]
             [rdef (world-room spec (world-state-current-room state))]
             [exits (if rdef (pairs-from-hash-or-alist (room-def-exits rdef)) '())]
             [raw-sym (string->symbol tok)])
        (if (assq raw-sym exits)
            raw-sym
            (cdr entry)))))

(define multiword-verb-table
  '(("look" "at" . examine)
    ("check" "out" . examine)
    ("pick" "up" . take)
    ("put" "down" . drop)
    ("talk" "to" . talk)
    ("talk" "with" . talk)
    ("speak" "to" . talk)
    ("speak" "with" . talk)
    ("chat" "with" . talk)
    ("chat" "to" . talk)
    ("go" "to" . go)
    ("walk" "to" . go)
    ("head" "to" . go)
    ("get" "in" . go)
    ("get" "out" . go)
    ("fast" "travel" . travel)
    ("travel" "to" . travel)
    ("warp" "to" . travel)
    ("look" "up" . search)))

(define (match-multiword-verb tokens)
  (if (or (null? tokens) (null? (cdr tokens)))
      #f
      (let ([w1 (car tokens)]
            [w2 (cadr tokens)])
        (cond
          [(and (string=? w1 "get")
                (or (string=? w2 "in") (string=? w2 "out")))
           (if (null? (strip-fillers (cddr tokens)))
               (cons 'go (list w2))
               (cons 'go (cddr tokens)))]
          [else
           (let loop ([entries multiword-verb-table])
             (cond
               [(null? entries) #f]
               [(and (string=? w1 (caar entries))
                     (string=? w2 (cadr (car entries))))
                (cons (cddr (car entries)) (cddr tokens))]
               [else (loop (cdr entries))]))]))))

(define verb-alias-table
  '(("look" . look)
    ("l" . look)
    ("examine" . examine)
    ("x" . examine)
    ("inspect" . examine)
    ("read" . examine)
    ("check" . examine)
    ("view" . examine)
    ("study" . examine)
    ("go" . go)
    ("walk" . go)
    ("head" . go)
    ("move" . go)
    ("enter" . go)
    ("step" . go)
    ("exit" . go)
    ("climb" . go)
    ("travel" . travel)
    ("warp" . travel)
    ("sitemap" . travel)
    ("map" . travel)
    ("goto" . travel)
    ("take" . take)
    ("grab" . take)
    ("get" . take)
    ("pickup" . take)
    ("collect" . take)
    ("acquire" . take)
    ("snag" . take)
    ("fetch" . take)
    ("drop" . drop)
    ("discard" . drop)
    ("toss" . drop)
    ("leave" . drop)
    ("use" . use)
    ("flash" . use)
    ("show" . use)
    ("give" . use)
    ("present" . use)
    ("open" . use)
    ("close" . use)
    ("push" . use)
    ("pull" . use)
    ("activate" . use)
    ("drink" . use)
    ("sip" . use)
    ("wear" . use)
    ("talk" . talk)
    ("speak" . talk)
    ("ask" . talk)
    ("chat" . talk)
    ("greet" . talk)
    ("hello" . talk)
    ("hail" . talk)
    ("order" . order)
    ("buy" . order)
    ("pour" . order)
    ("serve" . order)
    ("request" . order)
    ("create" . create)
    ("post" . create)
    ("new" . create)
    ("add" . create)
    ("delete" . delete)
    ("void" . delete)
    ("cancel" . delete)
    ("del" . delete)
    ("remove" . delete)
    ("erase" . delete)
    ("trash" . delete)
    ("update" . update)
    ("edit" . update)
    ("patch" . update)
    ("rename" . update)
    ("modify" . update)
    ("change" . update)
    ("revise" . update)
    ("search" . search)
    ("find" . search)
    ("lookup" . search)
    ("query" . search)
    ("filter" . search)
    ("inventory" . inventory)
    ("inv" . inventory)
    ("i" . inventory)
    ("tab" . inventory)
    ("status" . inventory)
    ("help" . help)
    ("h" . help)
    ("?" . help)
    ("verbs" . help)
    ("commands" . help)))

(define (lookup-verb tok)
  (define entry (assoc tok verb-alias-table))
  (and entry (cdr entry)))

(define filler-words
  '("the" "a" "an" "my" "some" "please"))

(define (strip-fillers tokens)
  (safe-filter (lambda (t) (not (member t filler-words))) tokens))

(define preposition-words
  '("on" "to" "with" "at" "from" "in" "about"))

(define (split-on-preposition tokens)
  (define ts tokens)
  (define direct-acc '())
  (define prep #f)
  (define rest-ts '())
  (run-iterative
   (lambda () (and (not prep) (pair? ts)))
   (lambda ()
     (let inner ([k 0])
       (when (and (< k 32) (not prep) (pair? ts))
         (if (member (car ts) preposition-words)
             (begin
               (set! prep (car ts))
               (set! rest-ts (cdr ts)))
             (begin
               (set! direct-acc (cons (car ts) direct-acc))
               (set! ts (cdr ts))
               (inner (+ k 1))))))))
  (values (safe-reverse direct-acc) prep rest-ts))

;; ---------------------------------------------------------------------------
;; Ambiguity & Noun Resolution
;; ---------------------------------------------------------------------------

(define (format-or-list names)
  (cond
    [(null? names) ""]
    [(null? (cdr names)) (car names)]
    [(null? (cddr names))
     (string-append (car names) " or " (cadr names))]
    [else
     (define xs names)
     (define acc '())
     (run-iterative
      (lambda () (and (pair? xs) (pair? (cdr xs))))
      (lambda ()
        (let inner ([k 0])
          (when (and (< k 32) (pair? xs) (pair? (cdr xs)))
            (set! acc (cons (car xs) acc))
            (set! xs (cdr xs))
            (inner (+ k 1))))))
     (string-append (str-join (safe-reverse acc) ", ") ", or " (car xs))]))

(define (ambiguous-result candidates-pairs)
  ;; candidates-pairs: list of (id-str . display-name)
  (define id-strs (safe-map car candidates-pairs))
  (define names (safe-map cdr candidates-pairs))
  (parse-ambiguous id-strs
                   (string-append "Which did you mean: " (format-or-list names) "?")))

(define (split-words-for-match s)
  (define lower (str-downcase s))
  (define len (string-length lower))
  (define i 0)
  (define run-start #f)
  (define acc '())
  (run-iterative
   (lambda () (< i len))
   (lambda ()
     (let inner ([k 0])
       (when (and (< k 32) (< i len))
         (define c (string-ref lower i))
         (cond
           [(or (char-alphabetic? c) (char-numeric? c))
            (unless run-start (set! run-start i))]
           [else
            (when run-start
              (set! acc (cons (substring lower run-start i) acc))
              (set! run-start #f))])
         (set! i (+ i 1))
         (inner (+ k 1))))))
  (when run-start
    (set! acc (cons (substring lower run-start len) acc)))
  (safe-reverse acc))

(define (token-matches-text? tok text words)
  (if (= (string-length tok) 1)
      (if (member tok words) #t #f)
      (str-contains? text tok)))

(define (all-tokens-match? tokens text words)
  (let loop ([ts tokens])
    (cond
      [(null? ts) #t]
      [(token-matches-text? (car ts) text words) (loop (cdr ts))]
      [else #f])))

(define (thing-exact-match? t phrase slug)
  (define id-sym (thing-inst-id t))
  (define id-str (symbol->string id-sym))
  (define name-lower (str-downcase (thing-inst-name t)))
  (or (eq? id-sym slug)
      (string=? id-str phrase)
      (string=? name-lower phrase)))

(define (thing-partial-match? t tokens)
  (define id-str (symbol->string (thing-inst-id t)))
  (define name-lower (str-downcase (thing-inst-name t)))
  (define words (safe-append (split-words-for-match name-lower)
                             (split-words-for-match id-str)))
  (define combined (string-append name-lower " " id-str))
  (all-tokens-match? tokens combined words))

;; Returns (values resolved-thing-or-#f parse-err-or-ambig)
(define (resolve-thing-inst-in-pool pool tokens)
  (define phrase (str-join tokens " "))
  (define slug (normalize-id tokens))
  (define exacts
    (safe-filter (lambda (t) (thing-exact-match? t phrase slug)) pool))
  (cond
    [(and (pair? exacts) (null? (cdr exacts)))
     (values (car exacts) #f)]
    [(pair? exacts)
     (values #f
             (ambiguous-result
              (safe-map (lambda (t) (cons (symbol->string (thing-inst-id t))
                                          (thing-inst-name t)))
                        exacts)))]
    [else
     (define partials
       (safe-filter (lambda (t) (thing-partial-match? t tokens)) pool))
     (cond
       [(and (pair? partials) (null? (cdr partials)))
        (values (car partials) #f)]
       [(pair? partials)
        (values #f
                (ambiguous-result
                 (safe-map (lambda (t) (cons (symbol->string (thing-inst-id t))
                                             (thing-inst-name t)))
                           partials)))]
       [else
        (values #f #f)])]))

;; Returns (values resolved-sym parse-err-or-ambig)
(define (resolve-thing-noun-in-pool pool tokens)
  (define-values (inst err) (resolve-thing-inst-in-pool pool tokens))
  (if inst
      (values (thing-inst-id inst) #f)
      (values #f err)))

(define (resolve-thing-noun state tokens)
  (resolve-thing-noun-in-pool (sort-things-by-id (world-visible-things state)) tokens))

(define (resolve-thing-inst-visible-or-all state tokens)
  (define-values (vis-inst vis-err)
    (resolve-thing-inst-in-pool (sort-things-by-id (world-visible-things state)) tokens))
  (if (or vis-inst vis-err)
      (values vis-inst vis-err)
      (resolve-thing-inst-in-pool (sort-things-by-id (world-things-list state)) tokens)))

(define (sort-rooms-by-id rs)
  (safe-merge-sort
   rs
   (lambda (a b)
     (string<=? (symbol->string (room-def-id a))
                (symbol->string (room-def-id b))))))

(define (room-exact-match? rdef phrase slug)
  (define rid (room-def-id rdef))
  (define id-str (symbol->string rid))
  (define name-lower (str-downcase (room-def-name rdef)))
  (define route-lower (str-downcase (room-def-route rdef)))
  (or (eq? rid slug)
      (string=? id-str phrase)
      (string=? name-lower phrase)
      (string=? route-lower phrase)
      (string=? route-lower (string-append "/" phrase))))

(define (room-partial-match? rdef tokens)
  (define id-str (symbol->string (room-def-id rdef)))
  (define name-lower (str-downcase (room-def-name rdef)))
  (define route-lower (str-downcase (room-def-route rdef)))
  (define words (safe-append (split-words-for-match name-lower)
                             (safe-append (split-words-for-match id-str)
                                          (split-words-for-match route-lower))))
  (define combined (string-append name-lower " " id-str " " route-lower))
  (all-tokens-match? tokens combined words))

(define (resolve-rooms-in-pool rooms tokens)
  (define phrase (str-join tokens " "))
  (define slug (normalize-id tokens))
  (define sorted (sort-rooms-by-id rooms))
  (define exacts
    (safe-filter (lambda (r) (room-exact-match? r phrase slug)) sorted))
  (cond
    [(and (pair? exacts) (null? (cdr exacts)))
     (values (room-def-id (car exacts)) #f)]
    [(pair? exacts)
     (values #f
             (ambiguous-result
              (safe-map (lambda (r) (cons (symbol->string (room-def-id r))
                                          (room-def-name r)))
                        exacts)))]
    [else
     (define partials
       (safe-filter (lambda (r) (room-partial-match? r tokens)) sorted))
     (cond
       [(and (pair? partials) (null? (cdr partials)))
        (values (room-def-id (car partials)) #f)]
       [(pair? partials)
        (values #f
                (ambiguous-result
                 (safe-map (lambda (r) (cons (symbol->string (room-def-id r))
                                             (room-def-name r)))
                           partials)))]
       [else
        (values #f #f)])]))

(define (resolve-exit-noun state tokens)
  (define spec (world-state-spec state))
  (define phrase (str-join tokens " "))
  (define slug (normalize-id tokens))
  (define cur-room (world-room spec (world-state-current-room state)))
  (define dir-sym (and (null? (cdr tokens)) (lookup-direction state (car tokens))))
  (cond
    [dir-sym
     (values dir-sym #f)]
    [else
     (define exit-pairs
       (if cur-room
           (pairs-from-hash-or-alist (room-def-exits cur-room))
           '()))
     ;; Check exact match on exit direction key first
     (define dir-match
       (let ([ps exit-pairs] [hit #f])
         (run-iterative
          (lambda () (and (not hit) (pair? ps)))
          (lambda ()
            (let inner ([k 0])
              (when (and (< k 32) (not hit) (pair? ps))
                (if (or (eq? (caar ps) slug)
                        (string=? (sym->str (caar ps)) phrase))
                    (set! hit (caar ps))
                    (begin
                      (set! ps (cdr ps))
                      (inner (+ k 1))))))))
         hit))
     (if dir-match
         (values dir-match #f)
         (let* ([adj-rooms
                 (let ([ps exit-pairs] [acc '()])
                   (run-iterative
                    (lambda () (pair? ps))
                    (lambda ()
                      (let inner ([k 0])
                        (when (and (< k 32) (pair? ps))
                          (define dst-sym (if (symbol? (cdar ps)) (cdar ps) (as-sym (cdar ps))))
                          (define rdef (and dst-sym (world-room spec dst-sym)))
                          (when rdef (set! acc (cons rdef acc)))
                          (set! ps (cdr ps))
                          (inner (+ k 1))))))
                   (safe-reverse acc))])
           (define-values (adj-sym adj-ambig) (resolve-rooms-in-pool adj-rooms tokens))
           (cond
             [(or adj-sym adj-ambig) (values adj-sym adj-ambig)]
             [else
              (define-values (all-sym all-ambig)
                (resolve-rooms-in-pool (world-rooms-list spec) tokens))
              (if (or all-sym all-ambig)
                  (values all-sym all-ambig)
                  (values slug #f))])))]))

(define (sort-kinds-by-name kds)
  (safe-merge-sort
   kds
   (lambda (a b)
     (string<=? (symbol->string (kind-def-name a))
                (symbol->string (kind-def-name b))))))

(define (resolve-kind-noun state tokens)
  (define spec (world-state-spec state))
  (define phrase (str-join tokens " "))
  (define slug (normalize-id tokens))
  (define singular-slug (singularize-kind-token slug))
  (define kinds (sort-kinds-by-name (world-kinds-list spec)))
  (define exacts
    (safe-filter
     (lambda (kd)
       (define kname (kind-def-name kd))
       (or (eq? kname slug)
           (eq? kname singular-slug)
           (string=? (symbol->string kname) phrase)))
     kinds))
  (cond
    [(and (pair? exacts) (null? (cdr exacts)))
     (values (kind-def-name (car exacts)) #f)]
    [(pair? exacts)
     (values #f
             (ambiguous-result
              (safe-map (lambda (k)
                          (define ks (symbol->string (kind-def-name k)))
                          (cons ks ks))
                        exacts)))]
    [else
     (define partials
       (safe-filter
        (lambda (kd)
          (define kstr (symbol->string (kind-def-name kd)))
          (define words (split-words-for-match kstr))
          (all-tokens-match? tokens kstr words))
        kinds))
     (cond
       [(and (pair? partials) (null? (cdr partials)))
        (values (kind-def-name (car partials)) #f)]
       [(pair? partials)
        (values #f
                (ambiguous-result
                 (safe-map (lambda (k)
                             (define ks (symbol->string (kind-def-name k)))
                             (cons ks ks))
                           partials)))]
       [else
        (values #f #f)])]))

;; ---------------------------------------------------------------------------
;; Command Parsing Entry Point
;; ---------------------------------------------------------------------------

(define (missing-direct-message verb)
  (cond
    [(eq? verb 'go) "Go where?"]
    [(eq? verb 'travel) "Travel where?"]
    [(eq? verb 'talk) "Talk to whom?"]
    [(eq? verb 'order) "What do you want to order?"]
    [(eq? verb 'create) "What do you want to create?"]
    [(eq? verb 'search) "What do you want to search?"]
    [else (string-append "What do you want to " (symbol->string verb) "?")]))

(define (verb-allows-empty-direct? verb)
  (or (eq? verb 'look)
      (eq? verb 'travel)
      (eq? verb 'inventory)
      (eq? verb 'help)))

(define (list-last xs)
  (if (null? (cdr xs))
      (car xs)
      (list-last (cdr xs))))

(define (list-drop-last xs)
  (if (null? (cdr xs))
      '()
      (cons (car xs) (list-drop-last (cdr xs)))))

(define (find-update-prop-def spec kind-sym prop-sym)
  (let loop ([ds (world-kind-properties spec kind-sym)])
    (cond
      [(null? ds) #f]
      [(eq? (prop-def-name (car ds)) prop-sym) (car ds)]
      [else (loop (cdr ds))])))

(define (valid-update-prop-key? spec kind-sym prop-sym)
  (or (eq? prop-sym 'name)
      (eq? prop-sym 'description)
      (eq? prop-sym 'portable)
      (if (find-update-prop-def spec kind-sym prop-sym) #t #f)))

(define (coerce-update-prop-value spec kind-sym prop-sym val-str)
  (define pd (find-update-prop-def spec kind-sym prop-sym))
  (define lower (str-downcase (str-trim val-str)))
  (define base-type (and pd (prop-base-type (prop-def-type pd))))
  (cond
    [(eq? base-type 'number)
     (or (parse-lsl-number (str-trim val-str)) val-str)]
    [(or (eq? base-type 'boolean)
         (eq? prop-sym 'portable))
     (cond
       [(or (string=? lower "true") (string=? lower "yes")) #t]
       [(or (string=? lower "false") (string=? lower "no")) #f]
       [else val-str])]
    [else val-str]))

(define (resolve-update-command state raw-str direct-tokens quoted-list raw-payload)
  (define spec (world-state-spec state))
  (cond
    [(and (null? direct-tokens) (>= (length quoted-list) 2))
     (define q-tokens (strip-fillers (tokenize-unquoted (car quoted-list))))
     (if (null? q-tokens)
         (parse-error raw-str (missing-direct-message 'update))
         (let-values ([(inst err) (resolve-thing-inst-visible-or-all state q-tokens)])
           (cond
             [err err]
             [inst (parse-ok (action 'update (thing-inst-id inst) #f (hasheq 'name (cadr quoted-list))))]
             [else (parse-ok (action 'update (normalize-id q-tokens) #f (hasheq 'name (cadr quoted-list))))])))]
    [else
     (define-values (full-inst full-err)
       (resolve-thing-inst-visible-or-all state direct-tokens))
     (cond
       [full-err full-err]
       [full-inst
        (parse-ok (action 'update (thing-inst-id full-inst) #f raw-payload))]
       [(and (pair? quoted-list) (>= (length direct-tokens) 2))
        (define prefix (list-drop-last direct-tokens))
        (define prop-sym (normalize-id (list-last direct-tokens)))
        (define-values (p-inst p-err) (resolve-thing-inst-visible-or-all state prefix))
        (cond
          [p-err p-err]
          [(and p-inst (valid-update-prop-key? spec (thing-inst-kind p-inst) prop-sym))
           (parse-ok (action 'update (thing-inst-id p-inst) #f (hasheq prop-sym (car quoted-list))))]
          [else
           (parse-ok (action 'update (normalize-id direct-tokens) #f raw-payload))])]
       [(and (null? quoted-list) (>= (length direct-tokens) 3))
        (define drop-1 (list-drop-last direct-tokens))
        (define prefix (list-drop-last drop-1))
        (define prop-sym (normalize-id (list-last drop-1)))
        (define val-str (list-last direct-tokens))
        (define-values (p-inst p-err) (resolve-thing-inst-visible-or-all state prefix))
        (cond
          [p-err p-err]
          [(and p-inst (valid-update-prop-key? spec (thing-inst-kind p-inst) prop-sym))
           (define coerced (coerce-update-prop-value spec (thing-inst-kind p-inst) prop-sym val-str))
           (parse-ok (action 'update (thing-inst-id p-inst) #f (hasheq prop-sym coerced)))]
          [else
           (parse-ok (action 'update (normalize-id direct-tokens) #f raw-payload))])]
       [else
        (parse-ok (action 'update (normalize-id direct-tokens) #f raw-payload))])]))

(define (resolve-direct-for-verb state verb tokens)
  (cond
    [(eq? verb 'go)
     (resolve-exit-noun state tokens)]
    [(eq? verb 'travel)
     (define-values (rsym rambig)
       (resolve-rooms-in-pool (world-rooms-list (world-state-spec state)) tokens))
     (if (or rsym rambig)
         (values rsym rambig)
         (resolve-exit-noun state tokens))]
    [(or (eq? verb 'order) (eq? verb 'create))
     (define-values (ksym kambig) (resolve-kind-noun state tokens))
     (cond
       [(or ksym kambig) (values ksym kambig)]
       [else
        (define-values (tsym tambig) (resolve-thing-noun state tokens))
        (if (or tsym tambig)
            (values tsym tambig)
            (values (normalize-id tokens) #f))])]
    [(eq? verb 'update)
     (define-values (inst err) (resolve-thing-inst-visible-or-all state tokens))
     (if inst
         (values (thing-inst-id inst) #f)
         (values (if err #f (normalize-id tokens)) err))]
    [(eq? verb 'look)
     (define phrase (str-join tokens " "))
     (if (or (string=? phrase "room")
             (string=? phrase "here")
             (string=? phrase "around"))
         (values #f #f)
         (let-values ([(tsym tambig) (resolve-thing-noun state tokens)])
           (if (or tsym tambig)
               (values tsym tambig)
               (let-values ([(ksym kambig) (resolve-kind-noun state tokens)])
                 (if (or ksym kambig)
                     (values ksym kambig)
                     (values (normalize-id tokens) #f))))))]
    [else
     (define-values (tsym tambig) (resolve-thing-noun state tokens))
     (if (or tsym tambig)
         (values tsym tambig)
         (values (normalize-id tokens) #f))]))

(define (resolve-indirect state tokens)
  (define-values (tsym tambig) (resolve-thing-noun state tokens))
  (if (or tsym tambig)
      (values tsym tambig)
      (values (normalize-id tokens) #f)))

(define (parse-command state raw-text)
  (define raw-str (if (string? raw-text) raw-text (format "~a" raw-text)))
  (cond
    [(string=? (str-trim raw-str) "")
     (parse-error raw-str "Please enter a command.")]
    [else
     (define-values (unquoted quoted-list q-err) (extract-quoted-strings raw-str))
     (cond
       [q-err (parse-error raw-str q-err)]
       [else
        (define payload
          (if (pair? quoted-list)
              (hasheq 'name (car quoted-list))
              (hasheq)))
        (define raw-tokens (tokenize-unquoted unquoted))
        (define tokens
          (if (and (pair? raw-tokens)
                   (string=? (car raw-tokens) "please")
                   (pair? (cdr raw-tokens)))
              (cdr raw-tokens)
              raw-tokens))
        (cond
          [(null? tokens)
           (parse-error raw-str "Please enter a command.")]
          ;; Direction shortcut (e.g., "n", "west", "in", "out")
          [(and (null? (cdr tokens)) (lookup-direction state (car tokens)))
           (parse-ok (action 'go (lookup-direction state (car tokens)) #f payload))]
          [else
           (define mw-match (match-multiword-verb tokens))
           (define verb
             (if mw-match
                 (car mw-match)
                 (lookup-verb (car tokens))))
           (define raw-after-verb
             (if mw-match
                 (cdr mw-match)
                 (cdr tokens)))
           (define after-verb
             (cond
               [(and (or (eq? verb 'travel) (eq? verb 'go))
                     (pair? raw-after-verb)
                     (string=? (car raw-after-verb) "to")
                     (or (pair? (cdr raw-after-verb)) (pair? quoted-list)))
                (cdr raw-after-verb)]
               [(and (eq? verb 'go)
                     (pair? raw-after-verb)
                     (or (string=? (car raw-after-verb) "in")
                         (string=? (car raw-after-verb) "out"))
                     (or (pair? (cdr raw-after-verb)) (pair? quoted-list)))
                (cdr raw-after-verb)]
               [else raw-after-verb]))
           (cond
             [(not verb)
              (parse-error raw-str
                           (string-append "I don't understand \"" (car tokens) "\"."))]
             [(eq? verb 'search)
              (define search-tokens
                (if (and (pair? after-verb)
                         (string=? (car after-verb) "for"))
                    (cdr after-verb)
                    after-verb))
              (define stripped-tokens
                (let ([s (strip-fillers search-tokens)])
                  (if (null? s) search-tokens s)))
              (define raw-q
                (cond
                  [(and (pair? stripped-tokens) (pair? quoted-list))
                   (str-trim (string-append (str-join stripped-tokens " ")
                                            " "
                                            (str-join quoted-list " ")))]
                  [(pair? stripped-tokens)
                   (str-trim (str-join stripped-tokens " "))]
                  [(pair? quoted-list)
                   (str-trim (str-join quoted-list " "))]
                  [else ""]))
              (if (string=? raw-q "")
                  (parse-error raw-str (missing-direct-message 'search))
                  (parse-ok (action 'search raw-q #f (hasheq))))]
             [else
              ;; Special case: "go in" where "in" is both a direction and a preposition
              ;; Also "rename <thing> to \"New Name\""
              (define-values (direct-raw raw-prep indirect-raw)
                (if (and (eq? verb 'go)
                         (pair? after-verb)
                         (null? (cdr after-verb))
                         (lookup-direction state (car after-verb)))
                    (values after-verb #f '())
                    (split-on-preposition after-verb)))
              (define prep
                (if (and (eq? verb 'update)
                         (equal? raw-prep "to")
                         (null? indirect-raw)
                         (pair? quoted-list))
                    #f
                    raw-prep))
              (define direct-tokens (strip-fillers direct-raw))
              (define indirect-tokens (strip-fillers indirect-raw))
              (cond
                [(and prep (null? indirect-tokens))
                 (parse-error raw-str
                              (string-append "Missing target after \"" prep "\"."))]
                [(and (eq? verb 'update)
                      (not prep)
                      (or (pair? direct-tokens) (>= (length quoted-list) 2)))
                 (resolve-update-command state raw-str direct-tokens quoted-list payload)]
                [(and (null? direct-tokens)
                      (not prep)
                      (pair? quoted-list)
                      (not (or (eq? verb 'look)
                               (eq? verb 'inventory)
                               (eq? verb 'help)))
                      (not (or (eq? verb 'order) (eq? verb 'create))))
                 (define q-tokens (strip-fillers (tokenize-unquoted (car quoted-list))))
                 (if (null? q-tokens)
                     (parse-error raw-str (missing-direct-message verb))
                     (let-values ([(direct-sym direct-err)
                                   (resolve-direct-for-verb state verb q-tokens)])
                       (if direct-err
                           direct-err
                           (parse-ok (action verb direct-sym #f (hasheq))))))]
                [(and (null? direct-tokens)
                      (or prep
                          (and (not (verb-allows-empty-direct? verb))
                               (not (and (or (eq? verb 'order) (eq? verb 'create))
                                         (pair? quoted-list))))))
                 (parse-error raw-str (missing-direct-message verb))]
                [(null? direct-tokens)
                 (parse-ok (action verb #f #f payload))]
                [else
                 (define-values (direct-sym direct-err)
                   (resolve-direct-for-verb state verb direct-tokens))
                 (cond
                   [direct-err direct-err]
                   [(null? indirect-tokens)
                    (parse-ok (action verb direct-sym #f payload))]
                   [else
                    (define-values (indirect-sym indirect-err)
                      (resolve-indirect state indirect-tokens))
                    (if indirect-err
                        indirect-err
                        (parse-ok (action verb direct-sym indirect-sym payload)))])])])])])]))
