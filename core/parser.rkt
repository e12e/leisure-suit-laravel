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

(define (sort-strings-asc strs)
  (define (insert s sorted)
    (cond
      [(null? sorted) (list s)]
      [(string<=? s (car sorted)) (cons s sorted)]
      [else (cons (car sorted) (insert s (cdr sorted)))]))
  (let loop ([xs strs] [acc '()])
    (if (null? xs)
        acc
        (loop (cdr xs) (insert (car xs) acc)))))

(define (sort-things-by-id ts)
  (define (insert t sorted)
    (cond
      [(null? sorted) (list t)]
      [(string<=? (symbol->string (thing-inst-id t))
                  (symbol->string (thing-inst-id (car sorted))))
       (cons t sorted)]
      [else (cons (car sorted) (insert t (cdr sorted)))]))
  (let loop ([xs ts] [acc '()])
    (if (null? xs)
        acc
        (loop (cdr xs) (insert (car xs) acc)))))

(define (sort-exits-by-dir exit-entries)
  (define (insert e sorted)
    (cond
      [(null? sorted) (list e)]
      [(string<=? (car e) (caar sorted)) (cons e sorted)]
      [else (cons (car sorted) (insert e (cdr sorted)))]))
  (let loop ([xs exit-entries] [acc '()])
    (if (null? xs)
        acc
        (loop (cdr xs) (insert (car xs) acc)))))

(define (pairs-from-hash-or-alist v)
  (cond
    [(not v) '()]
    [(hash? v) (hash-map v cons)]
    [(list? v) v]
    [else '()]))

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
  (define verbs (map symbol->string canonical-verbs))
  (define visible
    (map thing->vocab-entry (sort-things-by-id (world-visible-things state))))
  (define inv
    (map thing->vocab-entry (sort-things-by-id (world-inventory state))))
  (define cur-room (world-room spec (world-state-current-room state)))
  (define exit-pairs
    (if cur-room
        (pairs-from-hash-or-alist (room-def-exits cur-room))
        '()))
  (define exits
    (sort-exits-by-dir
     (map (lambda (p)
            (define dir-str (sym->str (car p)))
            (define dst-sym (if (symbol? (cdr p)) (cdr p) (as-sym (cdr p))))
            (define dst-str (sym->str (cdr p)))
            (define dst-room (and dst-sym (world-room spec dst-sym)))
            (define dst-name (if dst-room (room-def-name dst-room) dst-str))
            (list dir-str dst-str dst-name))
          exit-pairs)))
  (define kinds
    (sort-strings-asc
     (map (lambda (kd) (symbol->string (kind-def-name kd)))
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
  (define chars (string->list raw))
  (let loop ([cs chars] [in-quote? #f] [qbuf '()] [ubuf '()] [qlist '()])
    (cond
      [(null? cs)
       (if in-quote?
           (values #f '() "Unclosed quote in command.")
           (values (list->string (reverse ubuf))
                   (reverse qlist)
                   #f))]
      [in-quote?
       (define c (car cs))
       (cond
         [(and (char=? c #\\) (pair? (cdr cs)))
          (loop (cddr cs) #t (cons (cadr cs) qbuf) ubuf qlist)]
         [(char=? c #\")
          (loop (cdr cs)
                #f
                '()
                (cons #\space ubuf)
                (cons (list->string (reverse qbuf)) qlist))]
         [else
          (loop (cdr cs) #t (cons c qbuf) ubuf qlist)])]
      [else
       (define c (car cs))
       (if (char=? c #\")
           (loop (cdr cs) #t '() (cons #\space ubuf) qlist)
           (loop (cdr cs) #f '() (cons c ubuf) qlist))])))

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
  (let loop ([ts raw-toks] [acc '()])
    (if (null? ts)
        (reverse acc)
        (let ([cleaned (clean-token (car ts))])
          (if (string=? cleaned "")
              (loop (cdr ts) acc)
              (loop (cdr ts) (cons cleaned acc)))))))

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
    ("d" . down)
    ("down" . down)
    ("in" . in)
    ("out" . out)))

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
    ("pick" "up" . take)
    ("talk" "to" . talk)
    ("talk" "with" . talk)
    ("speak" "to" . talk)
    ("speak" "with" . talk)
    ("go" "to" . go)))

(define (match-multiword-verb tokens)
  (if (or (null? tokens) (null? (cdr tokens)))
      #f
      (let ([w1 (car tokens)]
            [w2 (cadr tokens)])
        (let loop ([entries multiword-verb-table])
          (cond
            [(null? entries) #f]
            [(and (string=? w1 (caar entries))
                  (string=? w2 (cadar entries)))
             (cons (cddar entries) (cddr tokens))]
            [else (loop (cdr entries))])))))

(define verb-alias-table
  '(("look" . look)
    ("l" . look)
    ("examine" . examine)
    ("x" . examine)
    ("inspect" . examine)
    ("read" . examine)
    ("check" . examine)
    ("go" . go)
    ("walk" . go)
    ("move" . go)
    ("enter" . go)
    ("take" . take)
    ("grab" . take)
    ("get" . take)
    ("drop" . drop)
    ("use" . use)
    ("flash" . use)
    ("show" . use)
    ("give" . use)
    ("talk" . talk)
    ("speak" . talk)
    ("order" . order)
    ("buy" . order)
    ("create" . create)
    ("post" . create)
    ("new" . create)
    ("add" . create)
    ("delete" . delete)
    ("void" . delete)
    ("cancel" . delete)
    ("del" . delete)
    ("remove" . delete)
    ("update" . update)
    ("edit" . update)
    ("patch" . update)
    ("rename" . update)
    ("inventory" . inventory)
    ("inv" . inventory)
    ("i" . inventory)
    ("tab" . inventory)
    ("status" . inventory)
    ("help" . help)
    ("h" . help)
    ("?" . help)))

(define (lookup-verb tok)
  (define entry (assoc tok verb-alias-table))
  (and entry (cdr entry)))

(define filler-words
  '("the" "a" "an" "my" "some" "please"))

(define (strip-fillers tokens)
  (let loop ([ts tokens] [acc '()])
    (cond
      [(null? ts) (reverse acc)]
      [(member (car ts) filler-words) (loop (cdr ts) acc)]
      [else (loop (cdr ts) (cons (car ts) acc))])))

(define preposition-words
  '("on" "to" "with" "at" "from" "in" "about"))

(define (split-on-preposition tokens)
  (let loop ([ts tokens] [direct-acc '()])
    (cond
      [(null? ts)
       (values (reverse direct-acc) #f '())]
      [(member (car ts) preposition-words)
       (values (reverse direct-acc) (car ts) (cdr ts))]
      [else
       (loop (cdr ts) (cons (car ts) direct-acc))])))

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
     (let loop ([xs names] [acc '()])
       (if (null? (cdr xs))
           (string-append (str-join (reverse acc) ", ") ", or " (car xs))
           (loop (cdr xs) (cons (car xs) acc))))]))

(define (ambiguous-result candidates-pairs)
  ;; candidates-pairs: list of (id-str . display-name)
  (define id-strs (map car candidates-pairs))
  (define names (map cdr candidates-pairs))
  (parse-ambiguous id-strs
                   (string-append "Which did you mean: " (format-or-list names) "?")))

(define (split-words-for-match s)
  (define chars (string->list (str-downcase s)))
  (let loop ([cs chars] [cur '()] [acc '()])
    (cond
      [(null? cs)
       (reverse (if (null? cur)
                    acc
                    (cons (list->string (reverse cur)) acc)))]
      [(or (char-alphabetic? (car cs)) (char-numeric? (car cs)))
       (loop (cdr cs) (cons (car cs) cur) acc)]
      [(null? cur)
       (loop (cdr cs) '() acc)]
      [else
       (loop (cdr cs) '() (cons (list->string (reverse cur)) acc))])))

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
  (define words (append (split-words-for-match name-lower)
                        (split-words-for-match id-str)))
  (define combined (string-append name-lower " " id-str))
  (all-tokens-match? tokens combined words))

;; Returns (values resolved-sym parse-err-or-ambig)
(define (resolve-thing-noun state tokens)
  (define phrase (str-join tokens " "))
  (define slug (normalize-id tokens))
  (define pool (sort-things-by-id (world-visible-things state)))
  (define exacts
    (let loop ([ts pool] [acc '()])
      (cond
        [(null? ts) (reverse acc)]
        [(thing-exact-match? (car ts) phrase slug)
         (loop (cdr ts) (cons (car ts) acc))]
        [else (loop (cdr ts) acc)])))
  (cond
    [(= (length exacts) 1)
     (values (thing-inst-id (car exacts)) #f)]
    [(> (length exacts) 1)
     (values #f
             (ambiguous-result
              (map (lambda (t) (cons (symbol->string (thing-inst-id t))
                                     (thing-inst-name t)))
                   exacts)))]
    [else
     (define partials
       (let loop ([ts pool] [acc '()])
         (cond
           [(null? ts) (reverse acc)]
           [(thing-partial-match? (car ts) tokens)
            (loop (cdr ts) (cons (car ts) acc))]
           [else (loop (cdr ts) acc)])))
     (cond
       [(= (length partials) 1)
        (values (thing-inst-id (car partials)) #f)]
       [(> (length partials) 1)
        (values #f
                (ambiguous-result
                 (map (lambda (t) (cons (symbol->string (thing-inst-id t))
                                        (thing-inst-name t)))
                      partials)))]
       [else
        (values #f #f)])]))

(define (sort-rooms-by-id rs)
  (define (insert r sorted)
    (cond
      [(null? sorted) (list r)]
      [(string<=? (symbol->string (room-def-id r))
                  (symbol->string (room-def-id (car sorted))))
       (cons r sorted)]
      [else (cons (car sorted) (insert r (cdr sorted)))]))
  (let loop ([xs rs] [acc '()])
    (if (null? xs)
        acc
        (loop (cdr xs) (insert (car xs) acc)))))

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
  (define words (append (split-words-for-match name-lower)
                        (split-words-for-match id-str)
                        (split-words-for-match route-lower)))
  (define combined (string-append name-lower " " id-str " " route-lower))
  (all-tokens-match? tokens combined words))

(define (resolve-rooms-in-pool rooms tokens)
  (define phrase (str-join tokens " "))
  (define slug (normalize-id tokens))
  (define sorted (sort-rooms-by-id rooms))
  (define exacts
    (let loop ([rs sorted] [acc '()])
      (cond
        [(null? rs) (reverse acc)]
        [(room-exact-match? (car rs) phrase slug)
         (loop (cdr rs) (cons (car rs) acc))]
        [else (loop (cdr rs) acc)])))
  (cond
    [(= (length exacts) 1)
     (values (room-def-id (car exacts)) #f)]
    [(> (length exacts) 1)
     (values #f
             (ambiguous-result
              (map (lambda (r) (cons (symbol->string (room-def-id r))
                                     (room-def-name r)))
                   exacts)))]
    [else
     (define partials
       (let loop ([rs sorted] [acc '()])
         (cond
           [(null? rs) (reverse acc)]
           [(room-partial-match? (car rs) tokens)
            (loop (cdr rs) (cons (car rs) acc))]
           [else (loop (cdr rs) acc)])))
     (cond
       [(= (length partials) 1)
        (values (room-def-id (car partials)) #f)]
       [(> (length partials) 1)
        (values #f
                (ambiguous-result
                 (map (lambda (r) (cons (symbol->string (room-def-id r))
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
       (let loop ([ps exit-pairs])
         (cond
           [(null? ps) #f]
           [(or (eq? (caar ps) slug)
                (string=? (sym->str (caar ps)) phrase))
            (caar ps)]
           [else (loop (cdr ps))])))
     (if dir-match
         (values dir-match #f)
         (let* ([adj-rooms
                 (let loop ([ps exit-pairs] [acc '()])
                   (if (null? ps)
                       (reverse acc)
                       (let* ([dst-sym (if (symbol? (cdar ps)) (cdar ps) (as-sym (cdar ps)))]
                              [rdef (and dst-sym (world-room spec dst-sym))])
                         (loop (cdr ps) (if rdef (cons rdef acc) acc)))))])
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
  (define (insert k sorted)
    (cond
      [(null? sorted) (list k)]
      [(string<=? (symbol->string (kind-def-name k))
                  (symbol->string (kind-def-name (car sorted))))
       (cons k sorted)]
      [else (cons (car sorted) (insert k (cdr sorted)))]))
  (let loop ([xs kds] [acc '()])
    (if (null? xs)
        acc
        (loop (cdr xs) (insert (car xs) acc)))))

(define (resolve-kind-noun state tokens)
  (define spec (world-state-spec state))
  (define phrase (str-join tokens " "))
  (define slug (normalize-id tokens))
  (define singular-slug (singularize-kind-token slug))
  (define kinds (sort-kinds-by-name (world-kinds-list spec)))
  (define exacts
    (let loop ([ks kinds] [acc '()])
      (cond
        [(null? ks) (reverse acc)]
        [(let ([kname (kind-def-name (car ks))])
           (or (eq? kname slug)
               (eq? kname singular-slug)
               (string=? (symbol->string kname) phrase)))
         (loop (cdr ks) (cons (car ks) acc))]
        [else (loop (cdr ks) acc)])))
  (cond
    [(= (length exacts) 1)
     (values (kind-def-name (car exacts)) #f)]
    [(> (length exacts) 1)
     (values #f
             (ambiguous-result
              (map (lambda (k)
                     (define ks (symbol->string (kind-def-name k)))
                     (cons ks ks))
                   exacts)))]
    [else
     (define partials
       (let loop ([ks kinds] [acc '()])
         (cond
           [(null? ks) (reverse acc)]
           [(let* ([kstr (symbol->string (kind-def-name (car ks)))]
                   [words (split-words-for-match kstr)])
              (all-tokens-match? tokens kstr words))
            (loop (cdr ks) (cons (car ks) acc))]
           [else (loop (cdr ks) acc)])))
     (cond
       [(= (length partials) 1)
        (values (kind-def-name (car partials)) #f)]
       [(> (length partials) 1)
        (values #f
                (ambiguous-result
                 (map (lambda (k)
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
    [(eq? verb 'talk) "Talk to whom?"]
    [(eq? verb 'order) "What do you want to order?"]
    [(eq? verb 'create) "What do you want to create?"]
    [else (string-append "What do you want to " (symbol->string verb) "?")]))

(define (verb-allows-empty-direct? verb)
  (or (eq? verb 'look)
      (eq? verb 'inventory)
      (eq? verb 'help)))

(define (resolve-direct-for-verb state verb tokens)
  (cond
    [(eq? verb 'go)
     (resolve-exit-noun state tokens)]
    [(or (eq? verb 'order) (eq? verb 'create))
     (define-values (ksym kambig) (resolve-kind-noun state tokens))
     (cond
       [(or ksym kambig) (values ksym kambig)]
       [else
        (define-values (tsym tambig) (resolve-thing-noun state tokens))
        (if (or tsym tambig)
            (values tsym tambig)
            (values (normalize-id tokens) #f))])]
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
           (define after-verb
             (if mw-match
                 (cdr mw-match)
                 (cdr tokens)))
           (cond
             [(not verb)
              (parse-error raw-str
                           (string-append "I don't understand \"" (car tokens) "\"."))]
             [else
              ;; Special case: "go in" where "in" is both a direction and a preposition
              (define-values (direct-raw prep indirect-raw)
                (if (and (eq? verb 'go)
                         (pair? after-verb)
                         (null? (cdr after-verb))
                         (lookup-direction state (car after-verb)))
                    (values after-verb #f '())
                    (split-on-preposition after-verb)))
              (define direct-tokens (strip-fillers direct-raw))
              (define indirect-tokens (strip-fillers indirect-raw))
              (cond
                [(and prep (null? indirect-tokens))
                 (parse-error raw-str
                              (string-append "Missing target after \"" prep "\"."))]
                [(and (null? direct-tokens)
                      (not prep)
                      (pair? quoted-list)
                      (not (verb-allows-empty-direct? verb))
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
