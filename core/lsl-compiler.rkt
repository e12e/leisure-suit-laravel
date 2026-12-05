#lang racket/base

;; Portable Runtime #lang lsl Lexer, Parser & IR Compiler.
;; Compiles #lang lsl source strings into core/world.rkt `world-spec` structs
;; using strictly racket/base so both Racket CS and RacketScript execute it cleanly.

(require "world.rkt")

(provide
 (struct-out lsl-compile-error)
 (struct-out lsl-compile-result)
 compile-lsl-source)

(struct lsl-compile-error (line column message) #:transparent)
(struct lsl-compile-result (ok? spec errors) #:transparent)
(struct tok (type val line col) #:transparent)

;; ---------------------------------------------------------------------------
;; Small Portable Utilities
;; ---------------------------------------------------------------------------

(define (words->display words)
  (str-join words " "))

(define (words->id words)
  (normalize-id words))

(define (opposite-dir dir)
  (cond
    [(eq? dir 'east) 'west]
    [(eq? dir 'west) 'east]
    [(eq? dir 'north) 'south]
    [(eq? dir 'south) 'north]
    [(eq? dir 'in) 'out]
    [(eq? dir 'out) 'in]
    [else #f]))

(define (default-for-prop-type ptype)
  (cond
    [(eq? ptype 'text) ""]
    [(eq? ptype 'number) 0]
    [(eq? ptype 'boolean) #f]
    [(eq? ptype 'email) ""]
    [(eq? ptype 'url) ""]
    [(eq? ptype 'slug) ""]
    [(eq? ptype 'date) ""]
    [(eq? ptype 'markdown) ""]
    [else #f]))

(define (normalize-verb-gerund raw-verb)
  (define s (str-downcase (if (symbol? raw-verb) (symbol->string raw-verb) raw-verb)))
  (cond
    [(or (string=? s "ordering") (string=? s "order")) 'order]
    [(or (string=? s "examining") (string=? s "examine")) 'examine]
    [(or (string=? s "entering") (string=? s "enter")
         (string=? s "going") (string=? s "go")) 'go]
    [(or (string=? s "using") (string=? s "use")) 'use]
    [(or (string=? s "talking") (string=? s "talk")) 'talk]
    [(or (string=? s "deleting") (string=? s "delete")) 'delete]
    [(or (string=? s "taking") (string=? s "take")) 'take]
    [(or (string=? s "creating") (string=? s "create")) 'create]
    [(or (string=? s "dropping") (string=? s "drop")) 'drop]
    [(or (string=? s "looking") (string=? s "look")) 'look]
    [(or (string=? s "updating") (string=? s "update")
         (string=? s "editing") (string=? s "edit")) 'update]
    [(or (string=? s "searching") (string=? s "search")) 'search]
    [(or (string=? s "traveling") (string=? s "travelling") (string=? s "travel")) 'travel]
    [(or (string=? s "helping") (string=? s "help")) 'help]
    [(and (> (string-length s) 4)
          (string=? (substring s (- (string-length s) 3)) "ing"))
     (normalize-id (substring s 0 (- (string-length s) 3)))]
    [else (normalize-id s)]))

(define (word-start-char? c)
  (or (char-alphabetic? c) (char-numeric? c) (char=? c #\_)))

(define (word-tail-char? c)
  (or (char-alphabetic? c) (char-numeric? c) (char=? c #\_) (char=? c #\-) (char=? c #\')))

(define (classify-word-token w line col)
  (cond
    [(string=? w "Title") (tok 'TITLE w line col)]
    [(string=? w "Intro") (tok 'INTRO w line col)]
    [(string=? w "Before") (tok 'BEFORE w line col)]
    [(string=? w "Check") (tok 'CHECK w line col)]
    [(string=? w "Instead") (tok 'INSTEAD w line col)]
    [(string=? w "Carry") (tok 'CARRY w line col)]
    [(string=? w "Report") (tok 'REPORT w line col)]
    [(string=? w "A") (tok 'A_CAP w line col)]
    [(string=? w "An") (tok 'AN_CAP w line col)]
    [(string=? w "The") (tok 'THE_CAP w line col)]
    [(string=? w "true") (tok 'BOOL #t line col)]
    [(string=? w "false") (tok 'BOOL #f line col)]
    [(string=? w "is") (tok 'IS w line col)]
    [(string=? w "a") (tok 'A w line col)]
    [(string=? w "an") (tok 'AN w line col)]
    [(string=? w "the") (tok 'THE w line col)]
    [(string=? w "kind") (tok 'KIND w line col)]
    [(string=? w "of") (tok 'OF w line col)]
    [(string=? w "has") (tok 'HAS w line col)]
    [(string=? w "called") (tok 'CALLED w line col)]
    [(string=? w "and") (tok 'AND w line col)]
    [(string=? w "relates") (tok 'RELATES w line col)]
    [(string=? w "one") (tok 'ONE w line col)]
    [(string=? w "various") (tok 'VARIOUS w line col)]
    [(string=? w "to") (tok 'TO w line col)]
    [(string=? w "room") (tok 'ROOM w line col)]
    [(string=? w "at") (tok 'AT w line col)]
    [(or (string=? w "north") (string=? w "south") (string=? w "east") (string=? w "west"))
     (tok 'CARDINAL (string->symbol w) line col)]
    [(string=? w "in") (tok 'IN w line col)]
    [(string=? w "out") (tok 'OUT w line col)]
    [(string=? w "description") (tok 'DESCRIPTION w line col)]
    [(string=? w "backdrop") (tok 'BACKDROP w line col)]
    [(string=? w "hotspot") (tok 'HOTSPOT w line col)]
    [(string=? w "size") (tok 'SIZE w line col)]
    [(string=? w "by") (tok 'BY w line col)]
    [(string=? w "with") (tok 'WITH w line col)]
    [(string=? w "starts") (tok 'STARTS w line col)]
    [(string=? w "player") (tok 'PLAYER w line col)]
    [(string=? w "when") (tok 'WHEN w line col)]
    [(string=? w "not") (tok 'NOT w line col)]
    [(string=? w "carrying") (tok 'CARRYING w line col)]
    [(string=? w "refuse") (tok 'REFUSE w line col)]
    [(string=? w "say") (tok 'SAY w line col)]
    [(string=? w "set") (tok 'SET w line col)]
    [(string=? w "create") (tok 'CREATE w line col)]
    [(string=? w "delete") (tok 'DELETE w line col)]
    [(string=? w "on") (tok 'ON w line col)]
    [(string=? w "target") (tok 'TARGET w line col)]
    [(string=? w "required") (tok 'REQUIRED w line col)]
    [(string=? w "unique") (tok 'UNIQUE w line col)]
    [(string=? w "target's") (tok 'TARGET_POS w line col)]
    [(string=? w "greater") (tok 'GREATER w line col)]
    [(string=? w "less") (tok 'LESS w line col)]
    [(string=? w "than") (tok 'THAN w line col)]
    [(string=? w "owned") (tok 'OWNED w line col)]
    [(string=? w "relate") (tok 'RELATE w line col)]
    [(string=? w "unrelate") (tok 'UNRELATE w line col)]
    [(string=? w "via") (tok 'VIA w line col)]
    [(string=? w "from") (tok 'FROM w line col)]
    [(string=? w "record") (tok 'RECORD w line col)]
    [(string=? w "revision") (tok 'REVISION w line col)]
    [(or (string=? w "text") (string=? w "number") (string=? w "boolean")
         (string=? w "email") (string=? w "url") (string=? w "slug")
         (string=? w "date") (string=? w "markdown"))
     (tok 'TYPE (string->symbol w) line col)]
    [else (tok 'WORD w line col)]))

;; ---------------------------------------------------------------------------
;; Lexer (Tracks Exact 1-Based Line & Column)
;; ---------------------------------------------------------------------------

(define (lex-lsl src add-err!)
  (define len (string-length src))
  (let loop ([i 0] [line 1] [col 1] [acc '()])
    (cond
      [(>= i len) (reverse acc)]
      [else
       (define ch (string-ref src i))
       (cond
         ;; Newline
         [(char=? ch #\newline)
          (loop (+ i 1) (+ line 1) 1 acc)]
         ;; Whitespace
         [(char-whitespace? ch)
          (loop (+ i 1) line (+ col 1) acc)]
         ;; # Comment to end of line
         [(char=? ch #\#)
          (let skip ([j (+ i 1)])
            (cond
              [(>= j len) (loop j line (+ col (- j i)) acc)]
              [(char=? (string-ref src j) #\newline)
               (loop (+ j 1) (+ line 1) 1 acc)]
              [else (skip (+ j 1))]))]
         ;; Single-character punctuation
         [(char=? ch #\.)
          (loop (+ i 1) line (+ col 1) (cons (tok 'DOT "." line col) acc))]
         [(char=? ch #\:)
          (loop (+ i 1) line (+ col 1) (cons (tok 'COLON ":" line col) acc))]
         [(char=? ch #\,)
          (loop (+ i 1) line (+ col 1) (cons (tok 'COMMA "," line col) acc))]
         ;; Quoted String literal
         [(char=? ch #\")
          (let sloop ([j (+ i 1)] [sl line] [sc (+ col 1)] [chars '()])
            (cond
              [(>= j len)
               (add-err! line col "Unterminated string literal.")
               #f]
              [else
               (define c2 (string-ref src j))
               (cond
                 [(char=? c2 #\")
                  (define str (list->string (reverse chars)))
                  (loop (+ j 1) sl (+ sc 1) (cons (tok 'STRING str line col) acc))]
                 [(and (char=? c2 #\\) (< (+ j 1) len))
                  (define nxt (string-ref src (+ j 1)))
                  (define esc
                    (cond
                      [(char=? nxt #\n) #\newline]
                      [(char=? nxt #\r) #\return]
                      [(char=? nxt #\t) #\tab]
                      [(char=? nxt #\") #\"]
                      [(char=? nxt #\\) #\\]
                      [else nxt]))
                  (define next-line (if (char=? nxt #\newline) (+ sl 1) sl))
                  (define next-col (if (char=? nxt #\newline) 1 (+ sc 2)))
                  (sloop (+ j 2) next-line next-col (cons esc chars))]
                 [(char=? c2 #\newline)
                  (sloop (+ j 1) (+ sl 1) 1 (cons c2 chars))]
                 [else
                  (sloop (+ j 1) sl (+ sc 1) (cons c2 chars))])]))]
         ;; Number literal (optional leading '-' before digit, optional '.digits')
         [(or (char-numeric? ch)
              (and (char=? ch #\-)
                   (< (+ i 1) len)
                   (char-numeric? (string-ref src (+ i 1)))))
          (define neg? (char=? ch #\-))
          (define j0 (if neg? (+ i 1) i))
          (let nloop ([j j0])
            (cond
              [(and (< j len) (char-numeric? (string-ref src j)))
               (nloop (+ j 1))]
              [else
               ;; Optional fractional part only if '.' followed immediately by digit
               (define j-end
                 (if (and (< (+ j 1) len)
                          (char=? (string-ref src j) #\.)
                          (char-numeric? (string-ref src (+ j 1))))
                     (let floop ([k (+ j 1)])
                       (if (and (< k len) (char-numeric? (string-ref src k)))
                           (floop (+ k 1))
                           k))
                     j))
               ;; If immediately followed by word-tail (e.g. "2nd"), fall back to word when not negative
               (cond
                 [(and (not neg?)
                       (< j-end len)
                       (= j-end j)
                       (word-tail-char? (string-ref src j-end)))
                  (let wloop ([k j-end])
                    (if (and (< k len) (word-tail-char? (string-ref src k)))
                        (wloop (+ k 1))
                        (let ([word (substring src i k)])
                          (loop k line (+ col (- k i))
                                (cons (classify-word-token word line col) acc)))))]
                 [else
                  (define raw-num (substring src i j-end))
                  (define num (string->number raw-num))
                  (if num
                      (loop j-end line (+ col (- j-end i))
                            (cons (tok 'NUMBER num line col) acc))
                      (begin
                        (add-err! line col (string-append "Invalid number literal: " raw-num))
                        #f))])]))]
         ;; Word or keyword
         [(word-start-char? ch)
          (let wloop ([j (+ i 1)])
            (if (and (< j len) (word-tail-char? (string-ref src j)))
                (wloop (+ j 1))
                (let ([word (substring src i j)])
                  (loop j line (+ col (- j i))
                        (cons (classify-word-token word line col) acc)))))]
         [else
          (add-err! line col (string-append "Unexpected character '" (make-string 1 ch) "'."))
          #f])])))

;; ---------------------------------------------------------------------------
;; Cursor & Recursive-Descent Parser
;; ---------------------------------------------------------------------------

(define (parse-tokens tokens add-err!)
  ;; Store remaining token list in a single-element vector cursor
  (define cur (vector tokens))

  (define (peek [offset 0])
    (let loop ([ts (vector-ref cur 0)] [n offset])
      (cond
        [(null? ts) #f]
        [(= n 0) (car ts)]
        [else (loop (cdr ts) (- n 1))])))

  (define (at-eof?)
    (null? (vector-ref cur 0)))

  (define (eof-loc)
    (let loop ([ts tokens] [last-line 1] [last-col 1])
      (if (null? ts)
          (values last-line last-col)
          (loop (cdr ts) (tok-line (car ts)) (tok-col (car ts))))))

  (define (fail-at t msg)
    (if t
        (add-err! (tok-line t) (tok-col t) msg)
        (let-values ([(el ec) (eof-loc)])
          (add-err! el ec msg)))
    #f)

  (define (consume!)
    (define ts (vector-ref cur 0))
    (if (null? ts)
        #f
        (let ([t (car ts)])
          (vector-set! cur 0 (cdr ts))
          t)))

  (define (expect! expected-type [msg #f])
    (define t (peek))
    (cond
      [(and t (eq? (tok-type t) expected-type))
       (consume!)]
      [else
       (fail-at t (or msg
                      (string-append "Expected "
                                     (symbol->string expected-type)
                                     (if t
                                         (string-append " but found " (symbol->string (tok-type t)))
                                         " at end of input."))))]))

  (define (peek-is? type [offset 0])
    (define t (peek offset))
    (and t (eq? (tok-type t) type)))

  (define (token-wordlike? t)
    (and t (memq (tok-type t) '(WORD))))

  (define (token-prop-name? t)
    (and t (memq (tok-type t) '(WORD DESCRIPTION BACKDROP TYPE))))

  (define (prop-name-str t)
    (define v (tok-val t))
    (if (symbol? v) (symbol->string v) v))

  (define (consume-indef!)
    (if (or (peek-is? 'A) (peek-is? 'AN))
        (consume!)
        (fail-at (peek) "Expected 'a' or 'an'.")))

  (define (parse-name!)
    (define t0 (peek))
    (cond
      [(not (token-wordlike? t0))
       (fail-at t0 "Expected identifier words.")]
      [else
       (let loop ([acc '()])
         (define t (peek))
         (if (token-wordlike? t)
             (loop (cons (tok-val (consume!)) acc))
             (reverse acc)))]))

  (define (parse-ref-name!)
    (when (or (peek-is? 'THE_CAP) (peek-is? 'THE))
      (consume!))
    (parse-name!))

  (define (parse-literal!)
    (define t (peek))
    (cond
      [(and t (memq (tok-type t) '(STRING NUMBER BOOL)))
       (consume!)
       (values (tok-val t) #t)]
      [else
       (fail-at t "Expected string, number, or boolean literal.")
       (values #f #f)]))

  ;; Peek ahead across optional THE/THE_CAP and WORD+ to see token type following name
  (define (token-after-ref-name [start-offset 0])
    (define off0
      (if (or (peek-is? 'THE_CAP start-offset) (peek-is? 'THE start-offset))
          (+ start-offset 1)
          start-offset))
    (let loop ([i off0] [saw-word? #f])
      (define t (peek i))
      (cond
        [(and t (eq? (tok-type t) 'WORD))
         (loop (+ i 1) #t)]
        [saw-word? i]
        [else #f])))

  (define (parse-title-stmt!)
    (define st-tok (consume!))
    (and (expect! 'IS "Expected 'is' after 'Title'.")
         (let ([s (expect! 'STRING "Expected quoted title string.")])
           (and s
                (expect! 'DOT "Expected '.' after Title statement.")
                (list 'title-stmt st-tok (tok-val s))))))

  (define (parse-intro-stmt!)
    (define st-tok (consume!))
    (and (expect! 'IS "Expected 'is' after 'Intro'.")
         (let ([s (expect! 'STRING "Expected quoted intro string.")])
           (and s
                (expect! 'DOT "Expected '.' after Intro statement.")
                (list 'intro-stmt st-tok (tok-val s))))))

  (define (parse-prop-spec!)
    (and (consume-indef!)
         (let loop-mods ([req? #f] [uniq? #f])
           (cond
             [(peek-is? 'REQUIRED)
              (consume!)
              (loop-mods #t uniq?)]
             [(peek-is? 'UNIQUE)
              (consume!)
              (loop-mods req? #t)]
             [else
              (let ([ttok (expect! 'TYPE "Expected property type (text, number, boolean, email, url, slug, date, markdown).")])
                (and ttok
                     (expect! 'CALLED "Expected 'called' after property type.")
                     (let ([ntok (peek)])
                       (if (token-prop-name? ntok)
                           (begin
                             (consume!)
                             (list 'prop-spec (tok-val ttok) (prop-name-str ntok) req? uniq? ntok))
                           (fail-at ntok "Expected property name after 'called'.")))))]))))

  (define (parse-a-decl!)
    (define st-tok (consume!))
    (define kwords (parse-name!))
    (and kwords
         (cond
           [(peek-is? 'IS)
            (consume!)
            (and (consume-indef!)
                 (expect! 'KIND "Expected 'kind' in kind declaration.")
                 (expect! 'OF "Expected 'of' after 'kind'.")
                 (let ([pwords (parse-name!)])
                   (and pwords
                        (expect! 'DOT "Expected '.' after kind declaration.")
                        (list 'kind-decl st-tok kwords pwords))))]
           [(peek-is? 'HAS)
            (consume!)
            (define p0 (parse-prop-spec!))
            (and p0
                 (let loop ([acc (list p0)])
                   (cond
                     [(peek-is? 'AND)
                      (consume!)
                      (define pn (parse-prop-spec!))
                      (and pn (loop (cons pn acc)))]
                     [(expect! 'DOT "Expected '.' after 'has' property list.")
                      (list 'has-decl st-tok kwords (reverse acc))]
                     [else #f])))]
           [else
            (fail-at (peek) "Expected 'is' or 'has' after kind name.")])))

  (define (parse-relation-decl!)
    (define st-tok (peek))
    (define rwords (parse-name!))
    (and rwords
         (expect! 'RELATES "Expected 'relates'.")
         (let ([c1 (if (or (peek-is? 'ONE) (peek-is? 'VARIOUS))
                       (tok-val (consume!))
                       (fail-at (peek) "Expected 'one' or 'various' in relation."))])
           (and c1
                (let ([k1 (parse-name!)])
                  (and k1
                       (expect! 'TO "Expected 'to' in relation.")
                       (let ([c2 (if (or (peek-is? 'ONE) (peek-is? 'VARIOUS))
                                     (tok-val (consume!))
                                     (fail-at (peek) "Expected 'one' or 'various' in relation."))])
                         (and c2
                              (let ([k2 (parse-name!)])
                                (and k2
                                     (expect! 'DOT "Expected '.' after relation declaration.")
                                     (list 'relation-decl st-tok rwords c1 k1 c2 k2)))))))))))

  (define (parse-prop-assign!)
    (define st-tok (consume!)) ; THE_CAP
    (define ktok (consume!))  ; WORD | DESCRIPTION | BACKDROP | TYPE
    (and (expect! 'OF "Expected 'of' in property assignment.")
         (let ([twords (parse-ref-name!)])
           (and twords
                (expect! 'IS "Expected 'is' before property value.")
                (let-values ([(val ok?) (parse-literal!)])
                  (and ok?
                       (expect! 'DOT "Expected '.' after property assignment.")
                       (list 'prop-assign-stmt st-tok (prop-name-str ktok) twords val)))))))

  (define (parse-hotspot-stmt!)
    (define st-tok (consume!)) ; THE_CAP
    (consume!)                 ; HOTSPOT
    (and (expect! 'OF "Expected 'of' after 'hotspot'.")
         (let ([twords (parse-ref-name!)])
           (and twords
                (expect! 'IS "Expected 'is' in hotspot.")
                (expect! 'AT "Expected 'at' in hotspot.")
                (let ([x (expect! 'NUMBER "Expected x coordinate.")])
                  (and x
                       (expect! 'COMMA "Expected ',' between x and y.")
                       (let ([y (expect! 'NUMBER "Expected y coordinate.")])
                         (and y
                              (expect! 'SIZE "Expected 'size' in hotspot.")
                              (let ([w (expect! 'NUMBER "Expected width number.")])
                                (and w
                                     (expect! 'BY "Expected 'by' between width and height.")
                                     (let ([h (expect! 'NUMBER "Expected height number.")])
                                       (and h
                                            (expect! 'DOT "Expected '.' after hotspot.")
                                            (list 'hotspot-stmt st-tok twords
                                                  (tok-val x) (tok-val y)
                                                  (tok-val w) (tok-val h))))))))))))))

  (define (parse-player-start!)
    (define st-tok (consume!)) ; THE_CAP
    (consume!)                 ; PLAYER
    (consume!)                 ; STARTS
    (cond
      [(peek-is? 'IN)
       (consume!)
       (let ([rwords (parse-ref-name!)])
         (and rwords
              (expect! 'DOT "Expected '.' after 'The player starts in ...'.")
              (list 'player-start-room st-tok rwords)))]
      [(peek-is? 'NOT)
       (consume!)
       (let ([ftok (expect! 'WORD "Expected flag name after 'not'.")])
         (and ftok
              (expect! 'DOT "Expected '.' after player start flag.")
              (list 'player-start-flag st-tok #f (tok-val ftok))))]
      [(peek-is? 'WORD)
       (let ([ftok (consume!)])
         (and (expect! 'DOT "Expected '.' after player start flag.")
              (list 'player-start-flag st-tok #t (tok-val ftok))))]
      [else
       (fail-at (peek) "Expected 'in', 'not', or flag name after 'The player starts'.")]))

  (define (parse-room-decl-after-is st-tok subj-words)
    (consume!) ; A | AN
    (consume!) ; ROOM
    (define route-val
      (if (peek-is? 'AT)
          (begin
            (consume!)
            (let ([rtok (expect! 'STRING "Expected route string after 'at'.")])
              (if rtok (tok-val rtok) #f)))
          ""))
    (and route-val
         (expect! 'DOT "Expected '.' after room declaration.")
         (list 'room-decl st-tok subj-words (if (string=? route-val "") #f route-val))))

  (define (parse-room-exit-subj-first st-tok subj-words)
    (define ctok (consume!)) ; CARDINAL
    (and (expect! 'OF "Expected 'of' after direction.")
         (let ([dst-words (parse-ref-name!)])
           (and dst-words
                (expect! 'DOT "Expected '.' after room exit.")
                (list 'room-exit-stmt st-tok subj-words (tok-val ctok) dst-words #f)))))

  (define (parse-room-exit-dir-first!)
    (define ctok (consume!)) ; CARDINAL
    (and (expect! 'OF "Expected 'of' after direction.")
         (let ([base-words (parse-ref-name!)])
           (and base-words
                (expect! 'IS "Expected 'is' in directional exit.")
                (let ([target-words (parse-ref-name!)])
                  (and target-words
                       (expect! 'DOT "Expected '.' after room exit.")
                       (list 'room-exit-stmt ctok base-words (tok-val ctok) target-words #t)))))))

  (define (parse-prop-init!)
    (define ktok (peek))
    (cond
      [(not (token-prop-name? ktok))
       (fail-at ktok "Expected property name after 'with' or 'and'.")]
      [else
       (consume!)
       (when (peek-is? 'IS) (consume!))
       (let-values ([(val ok?) (parse-literal!)])
         (and ok? (cons (prop-name-str ktok) val)))]))

  (define (parse-thing-decl-after-is st-tok subj-words)
    (and (consume-indef!)
         (let ([kwords (parse-name!)])
           (and kwords
                (let ([room-words
                       (if (peek-is? 'IN)
                           (begin (consume!) (parse-ref-name!))
                           'none)])
                  (and room-words
                       (let ([inits
                              (if (peek-is? 'WITH)
                                  (begin
                                    (consume!)
                                    (let ([p0 (parse-prop-init!)])
                                      (and p0
                                           (let loop ([acc (list p0)])
                                             (if (peek-is? 'AND)
                                                 (begin
                                                   (consume!)
                                                   (let ([pn (parse-prop-init!)])
                                                     (and pn (loop (cons pn acc)))))
                                                 (reverse acc))))))
                                  '())])
                         (and inits
                              (expect! 'DOT "Expected '.' after object declaration.")
                              (list 'thing-decl
                                    st-tok
                                    subj-words
                                    kwords
                                    (if (eq? room-words 'none) #f room-words)
                                    inits)))))))))

  (define (parse-cond-atom!)
    (cond
      [(peek-is? 'TARGET_POS)
       (consume!)
       (let ([ftok (peek)])
         (if (not (token-prop-name? ftok))
             (fail-at ftok "Expected property name after target's.")
             (begin
               (consume!)
               (and (expect! 'IS "Expected 'is' after target's property.")
                    (let ([neg? (if (peek-is? 'NOT) (begin (consume!) #t) #f)]
                          [pname (prop-name-str ftok)])
                      (cond
                        [(and (peek-is? 'GREATER) (peek-is? 'THAN 1))
                         (consume!)
                         (consume!)
                         (let ([n (expect! 'NUMBER "Expected number after 'greater than'.")])
                           (and n
                                (let ([node (list 'cond-prop-gt pname (tok-val n))])
                                  (if neg? (list 'cond-not node) node))))]
                        [(and (peek-is? 'LESS) (peek-is? 'THAN 1))
                         (consume!)
                         (consume!)
                         (let ([n (expect! 'NUMBER "Expected number after 'less than'.")])
                           (and n
                                (let ([node (list 'cond-prop-lt pname (tok-val n))])
                                  (if neg? (list 'cond-not node) node))))]
                        [else
                         (let-values ([(val ok?) (parse-literal!)])
                           (and ok?
                                (let ([node (list 'cond-prop-is pname val)])
                                  (if neg? (list 'cond-not node) node))))]))))))]
      [(peek-is? 'TARGET)
       (consume!)
       (and (expect! 'IS "Expected 'is' after 'target'.")
            (let ([neg? (if (peek-is? 'NOT) (begin (consume!) #t) #f)])
              (and (expect! 'OWNED "Expected 'owned' after 'target is [not]'.")
                   (list 'cond-target-owned neg?))))]
      [else
       (when (peek-is? 'THE) (consume!))
       (and (expect! 'PLAYER "Expected 'player' or 'target' in 'when' condition.")
            (expect! 'IS "Expected 'is' after 'player' in condition.")
            (let ([neg? (if (peek-is? 'NOT) (begin (consume!) #t) #f)])
              (cond
                [(peek-is? 'CARRYING)
                 (consume!)
                 (let ([tw (parse-ref-name!)])
                   (and tw (list 'cond-carrying neg? tw)))]
                [(peek-is? 'IN)
                 (consume!)
                 (let ([rw (parse-ref-name!)])
                   (and rw (list 'cond-in neg? rw)))]
                [(peek-is? 'WORD)
                 (let ([ftok (consume!)])
                   (list 'cond-flag neg? (tok-val ftok)))]
                [else
                 (fail-at (peek) "Expected condition after 'player is'.")])))]))

  (define (parse-cond-expr!)
    (define a0 (parse-cond-atom!))
    (and a0
         (let loop ([acc (list a0)])
           (if (peek-is? 'AND)
               (begin
                 (consume!)
                 (let ([an (parse-cond-atom!)])
                   (and an (loop (cons an acc)))))
               (reverse acc)))))

  (define (parse-single-effect!)
    (define t (peek))
    (cond
      [(not t) (fail-at #f "Expected rule effect.")]
      [(eq? (tok-type t) 'REFUSE)
       (consume!)
       (let ([status (if (peek-is? 'NUMBER) (tok-val (consume!)) 403)])
         (and (expect! 'WITH "Expected 'with' in refuse effect.")
              (let ([msg (expect! 'STRING "Expected message string after 'with'.")])
                (and msg (list 'eff-refuse status (tok-val msg) t)))))]
      [(eq? (tok-type t) 'SAY)
       (consume!)
       (let ([msg (expect! 'STRING "Expected quoted message string after 'say'.")])
         (and msg (list 'eff-say (tok-val msg) t)))]
      [(eq? (tok-type t) 'SET)
       (consume!)
       (let ([ftok (peek)])
         (if (token-prop-name? ftok)
             (begin
               (consume!)
               (if (and (peek-is? 'OF) (peek-is? 'TARGET 1))
                   (begin
                     (consume!)
                     (consume!)
                     (and (expect! 'TO "Expected 'to' in 'set <prop> of target to ...'.")
                          (let-values ([(val ok?) (parse-literal!)])
                            (and ok? (list 'eff-set-prop (prop-name-str ftok) val t)))))
                   (and (expect! 'TO "Expected 'to' in set effect.")
                        (let-values ([(val ok?) (parse-literal!)])
                          (and ok? (list 'eff-set (prop-name-str ftok) val t))))))
             (fail-at ftok "Expected field or flag name after 'set'.")))]
      [(eq? (tok-type t) 'RELATE)
       (consume!)
       (and (expect! 'TARGET "Expected 'target' after 'relate'.")
            (expect! 'TO "Expected 'to' after 'relate target'.")
            (let ([other-words (parse-ref-name!)])
              (and other-words
                   (expect! 'VIA "Expected 'via' in relate effect.")
                   (let ([rel-words (parse-ref-name!)])
                     (and rel-words (list 'eff-relate other-words rel-words t))))))]
      [(eq? (tok-type t) 'UNRELATE)
       (consume!)
       (and (expect! 'TARGET "Expected 'target' after 'unrelate'.")
            (expect! 'FROM "Expected 'from' after 'unrelate target'.")
            (let ([other-words (parse-ref-name!)])
              (and other-words
                   (expect! 'VIA "Expected 'via' in unrelate effect.")
                   (let ([rel-words (parse-ref-name!)])
                     (and rel-words (list 'eff-unrelate other-words rel-words t))))))]
      [(eq? (tok-type t) 'RECORD)
       (consume!)
       (and (expect! 'REVISION "Expected 'revision' after 'record'.")
            (list 'eff-record-revision t))]
      [(eq? (tok-type t) 'CREATE)
       (consume!)
       (and (consume-indef!)
            (let ([kw (parse-name!)])
              (and kw
                   (let ([rw (if (peek-is? 'ON)
                                 (begin (consume!) (parse-name!))
                                 'none)])
                     (and rw (list 'eff-create kw (if (eq? rw 'none) #f rw) t))))))]
      [(eq? (tok-type t) 'DELETE)
       (consume!)
       (and (expect! 'TARGET "Expected 'target' after 'delete'.")
            (list 'eff-delete t))]
      [else
       (fail-at t "Expected rule effect (refuse, say, set, relate, unrelate, record revision, create, delete).")]))

  (define (parse-effect-list!)
    (define e0 (parse-single-effect!))
    (and e0
         (let loop ([acc (list e0)])
           (cond
             [(peek-is? 'AND)
              (consume!)
              (let ([en (parse-single-effect!)])
                (and en (loop (cons en acc))))]
             [(expect! 'DOT "Expected '.' at end of rule.")
              (reverse acc)]
             [else #f]))))

  (define (parse-rule-stmt!)
    (define ptok (consume!))
    (define ptype (tok-type ptok))
    (define phase
      (cond
        [(eq? ptype 'BEFORE) 'before]
        [(eq? ptype 'CHECK) 'check]
        [(eq? ptype 'INSTEAD) (when (peek-is? 'OF) (consume!)) 'instead]
        [(eq? ptype 'CARRY)
         (and (expect! 'OUT "Expected 'out' after 'Carry'.") 'carry-out)]
        [(eq? ptype 'REPORT) 'report]
        [else #f]))
    (and phase
         (let ([vtok (expect! 'WORD "Expected action verb after rule phase.")])
           (and vtok
                (let ([verb-raw (tok-val vtok)])
                  (define action-target
                    (cond
                      [(or (peek-is? 'WHEN) (peek-is? 'COLON)) 'any]
                      [(peek-is? 'CARDINAL) (list 'cardinal (tok-val (consume!)))]
                      [(peek-is? 'TO)
                       (consume!)
                       (let ([rn (parse-ref-name!)])
                         (and rn (list 'ref-name rn)))]
                      [(or (peek-is? 'A) (peek-is? 'AN))
                       (consume!)
                       (let ([kn (parse-name!)])
                         (when (or (peek-is? 'ON) (peek-is? 'TO) (peek-is? 'WITH))
                           (consume!)
                           (parse-ref-name!))
                         (and kn (list 'indef-name kn)))]
                      [else
                       (let ([rn (parse-ref-name!)])
                         (when (or (peek-is? 'ON) (peek-is? 'TO) (peek-is? 'WITH))
                           (consume!)
                           (parse-ref-name!))
                         (and rn (list 'ref-name rn)))]))
                  (and action-target
                       (let ([cond-atoms
                              (if (peek-is? 'WHEN)
                                  (begin (consume!) (parse-cond-expr!))
                                  '())])
                         (and cond-atoms
                              (expect! 'COLON "Expected ':' before rule effects.")
                              (let ([effects (parse-effect-list!)])
                                (and effects
                                     (list 'rule-stmt ptok phase verb-raw action-target cond-atoms effects)))))))))))

  (define (parse-next-stmt!)
    (define t0 (peek))
    (cond
      [(not t0) #f]
      [(eq? (tok-type t0) 'TITLE) (parse-title-stmt!)]
      [(eq? (tok-type t0) 'INTRO) (parse-intro-stmt!)]
      [(memq (tok-type t0) '(BEFORE CHECK INSTEAD CARRY REPORT)) (parse-rule-stmt!)]
      [(memq (tok-type t0) '(A_CAP AN_CAP)) (parse-a-decl!)]
      [(eq? (tok-type t0) 'CARDINAL) (parse-room-exit-dir-first!)]
      [(and (eq? (tok-type t0) 'THE_CAP)
            (peek-is? 'PLAYER 1)
            (peek-is? 'STARTS 2))
       (parse-player-start!)]
      [(and (eq? (tok-type t0) 'THE_CAP)
            (peek-is? 'HOTSPOT 1)
            (peek-is? 'OF 2))
       (parse-hotspot-stmt!)]
      [(and (eq? (tok-type t0) 'THE_CAP)
            (token-prop-name? (peek 1))
            (peek-is? 'OF 2))
       (parse-prop-assign!)]
      [else
       ;; <Rel> relates ... OR <ref-name> is ...
       (define after-idx (token-after-ref-name 0))
       (cond
         [(not after-idx)
          (fail-at t0 (string-append "Unexpected start of statement near '" (tok-val->str t0) "'."))]
         [(peek-is? 'RELATES after-idx)
          (parse-relation-decl!)]
         [(peek-is? 'IS after-idx)
          (define st-tok t0)
          (define subj (parse-ref-name!))
          (and subj
               (expect! 'IS "Expected 'is'.")
               (cond
                 [(peek-is? 'CARDINAL) (parse-room-exit-subj-first st-tok subj)]
                 [(and (or (peek-is? 'A) (peek-is? 'AN)) (peek-is? 'ROOM 1))
                  (parse-room-decl-after-is st-tok subj)]
                 [(or (peek-is? 'A) (peek-is? 'AN))
                  (parse-thing-decl-after-is st-tok subj)]
                 [else
                  (fail-at (peek) "Expected 'a <kind>', 'a room', or cardinal direction after 'is'.")]))]
         [else
          (fail-at (peek after-idx) "Expected 'is' or 'relates' in statement.")])]))

  (let loop ([acc '()])
    (cond
      [(at-eof?) (reverse acc)]
      [else
       (define st (parse-next-stmt!))
       (if st
           (loop (cons st acc))
           #f)])))

(define (tok-val->str t)
  (define v (tok-val t))
  (cond
    [(string? v) v]
    [(symbol? v) (symbol->string v)]
    [(number? v) (number->string v)]
    [(boolean? v) (if v "true" "false")]
    [else "<token>"]))

;; ---------------------------------------------------------------------------
;; Multi-Pass Semantics & World Spec Builder (Pure Functional Collector)
;; ---------------------------------------------------------------------------

(define (compile-ast stmts add-err!)
  (define title-val "")
  (define intro-val "")
  (define kinds-hash (hasheq))
  (define kind-order '())
  (define kind-props-hash (hasheq))
  (define relations-raw '())
  (define rooms-hash (hasheq))
  (define room-order '())
  (define exits-raw '())
  (define things-hash (hasheq))
  (define thing-order '())
  (define prop-assigns-raw '())
  (define hotspots-raw '())
  (define initial-room #f)
  (define initial-flags (hasheq))
  (define rules-raw '())

  (define (fail-tok t msg)
    (if t
        (add-err! (tok-line t) (tok-col t) msg)
        (add-err! 1 1 msg))
    #f)

  (define (reg-kind! kname parent st-tok)
    (unless (hash-has-key? kinds-hash kname)
      (set! kind-order (append kind-order (list kname))))
    (set! kinds-hash (hash-set kinds-hash kname (cons parent st-tok))))

  ;; Built-in root kinds
  (reg-kind! 'thing #f #f)
  (reg-kind! 'content 'thing #f)
  (reg-kind! 'person 'thing #f)
  (reg-kind! 'scenery 'thing #f)

  ;; Pass 1: Collect statements
  (define pass1-ok?
    (let loop ([rest stmts])
      (cond
        [(null? rest) #t]
        [else
         (define stmt (car rest))
         (define tag (car stmt))
         (cond
           [(eq? tag 'title-stmt)
            (set! title-val (list-ref stmt 2))
            (loop (cdr rest))]
           [(eq? tag 'intro-stmt)
            (set! intro-val (list-ref stmt 2))
            (loop (cdr rest))]
           [(eq? tag 'kind-decl)
            (reg-kind! (words->id (list-ref stmt 2))
                       (words->id (list-ref stmt 3))
                       (list-ref stmt 1))
            (loop (cdr rest))]
           [(eq? tag 'has-decl)
            (define kname (words->id (list-ref stmt 2)))
            (define new-props
              (map (lambda (ps)
                     (define base-type (list-ref ps 1))
                     (define pname (normalize-id (list-ref ps 2)))
                     (define req? (and (> (length ps) 3) (list-ref ps 3)))
                     (define uniq? (and (> (length ps) 4) (list-ref ps 4)))
                     (define stored-type (make-prop-type base-type req? uniq?))
                     (prop-def pname stored-type (default-for-prop-type base-type)))
                   (list-ref stmt 3)))
            (set! kind-props-hash
                  (hash-set kind-props-hash
                            kname
                            (append (hash-ref kind-props-hash kname '()) new-props)))
            (loop (cdr rest))]
           [(eq? tag 'relation-decl)
            (set! relations-raw (append relations-raw (list stmt)))
            (loop (cdr rest))]
           [(eq? tag 'room-decl)
            (define rid (words->id (list-ref stmt 2)))
            (define rname (words->display (list-ref stmt 2)))
            (define rroute (or (list-ref stmt 3) (string-append "/" (symbol->string rid))))
            (unless (hash-has-key? rooms-hash rid)
              (set! room-order (append room-order (list rid))))
            ;; #(name route desc backdrop exits-alist hotspots-alist tok)
            (set! rooms-hash (hash-set rooms-hash rid (vector rname rroute "" "" '() '() (list-ref stmt 1))))
            (loop (cdr rest))]
           [(eq? tag 'room-exit-stmt)
            ;; (list 'room-exit-stmt tok src-or-base dir dst-or-target dir-first?)
            (define st-tok (list-ref stmt 1))
            (define w1 (words->id (list-ref stmt 2)))
            (define dir (list-ref stmt 3))
            (define w2 (words->id (list-ref stmt 4)))
            (define dir-first? (list-ref stmt 5))
            (if dir-first?
                (set! exits-raw (append exits-raw (list (list w1 dir w2 st-tok))))
                (set! exits-raw (append exits-raw (list (list w2 dir w1 st-tok)))))
            (loop (cdr rest))]
           [(eq? tag 'prop-assign-stmt)
            (set! prop-assigns-raw
                  (append prop-assigns-raw
                          (list (list (words->id (list-ref stmt 3))
                                      (normalize-id (list-ref stmt 2))
                                      (list-ref stmt 4)
                                      (list-ref stmt 1)))))
            (loop (cdr rest))]
           [(eq? tag 'hotspot-stmt)
            (set! hotspots-raw
                  (append hotspots-raw
                          (list (list (words->id (list-ref stmt 2))
                                      (list-ref stmt 3)
                                      (list-ref stmt 4)
                                      (list-ref stmt 5)
                                      (list-ref stmt 6)
                                      (list-ref stmt 1)))))
            (loop (cdr rest))]
           [(eq? tag 'thing-decl)
            (define tid (words->id (list-ref stmt 2)))
            (define tname (words->display (list-ref stmt 2)))
            (define kname (words->id (list-ref stmt 3)))
            (define rid (and (list-ref stmt 4) (words->id (list-ref stmt 4))))
            (define prop-inits
              (map (lambda (p) (cons (normalize-id (car p)) (cdr p)))
                   (list-ref stmt 5)))
            (unless (hash-has-key? things-hash tid)
              (set! thing-order (append thing-order (list tid))))
            ;; #(kind name room-id props-alist desc portable-ov tok)
            (set! things-hash (hash-set things-hash tid (vector kname tname rid prop-inits "" 'unset (list-ref stmt 1))))
            (loop (cdr rest))]
           [(eq? tag 'player-start-room)
            (set! initial-room (words->id (list-ref stmt 2)))
            (loop (cdr rest))]
           [(eq? tag 'player-start-flag)
            (define val (list-ref stmt 2))
            (define flag-sym (normalize-id (list-ref stmt 3)))
            (set! initial-flags (hash-set initial-flags flag-sym val))
            (loop (cdr rest))]
           [(eq? tag 'rule-stmt)
            (set! rules-raw (append rules-raw (list stmt)))
            (loop (cdr rest))]
           [else (loop (cdr rest))])])))

  (define (resolve-kind words tok)
    (define raw (words->id words))
    (cond
      [(hash-has-key? kinds-hash raw) raw]
      [else
       (define sing (singularize-kind-token raw))
       (if (hash-has-key? kinds-hash sing)
           sing
           (fail-tok tok (string-append "Unknown kind: " (words->display words))))]))

  (define (pass-2-kinds!)
    (define kp-ok?
      (let loop ([pairs (hasheq->alist kind-props-hash)])
        (cond
          [(null? pairs) #t]
          [(not (hash-has-key? kinds-hash (caar pairs)))
           (fail-tok #f (string-append "Properties declared for unknown kind: "
                                       (symbol->string (caar pairs))))]
          [else (loop (cdr pairs))])))
    (and kp-ok?
         (let loop ([ks kind-order] [acc '()])
           (cond
             [(null? ks) (reverse acc)]
             [else
              (define kn (car ks))
              (define entry (hash-ref kinds-hash kn))
              (define parent (car entry))
              (cond
                [(and parent (not (hash-has-key? kinds-hash parent)))
                 (fail-tok (cdr entry)
                           (string-append "Unknown parent kind '"
                                          (symbol->string parent)
                                          "' for kind '"
                                          (symbol->string kn) "'"))]
                [else
                 (loop (cdr ks)
                       (cons (kind-def kn parent (hash-ref kind-props-hash kn '())) acc))])]))))

  (define (pass-3-relations!)
    (let loop ([rs relations-raw] [acc '()])
      (cond
        [(null? rs) (reverse acc)]
        [else
         (define r (car rs))
         (define rtok (list-ref r 1))
         (define rname (words->id (list-ref r 2)))
         (define c1 (list-ref r 3))
         (define k1 (resolve-kind (list-ref r 4) rtok))
         (define c2 (list-ref r 5))
         (define k2 (resolve-kind (list-ref r 6) rtok))
         (define card
           (cond
             [(and (equal? c1 "one") (equal? c2 "one")) 'one-to-one]
             [(and (equal? c1 "one") (equal? c2 "various")) 'one-to-many]
             [(and (equal? c1 "various") (equal? c2 "one")) 'many-to-one]
             [(and (equal? c1 "various") (equal? c2 "various")) 'many-to-many]
             [else
              (fail-tok rtok "Invalid relation cardinality (expected 'one' or 'various').")]))
         (if (and k1 k2 card)
             (loop (cdr rs) (cons (relation-def rname k1 k2 card) acc))
             #f)])))

  (define (pass-4-prop-assigns! compile-spec)
    (let loop-pa ([pas prop-assigns-raw])
      (cond
        [(null? pas) #t]
        [else
         (define pa (car pas))
         (define tid (list-ref pa 0))
         (define key-sym (list-ref pa 1))
         (define val (list-ref pa 2))
         (define ptok (list-ref pa 3))
         (cond
           [(hash-has-key? rooms-hash tid)
            (define vec (hash-ref rooms-hash tid))
            (cond
              [(eq? key-sym 'description)
               (if (string? val)
                   (begin (vector-set! vec 2 val) (loop-pa (cdr pas)))
                   (fail-tok ptok "Room description must be text."))]
              [(eq? key-sym 'backdrop)
               (if (string? val)
                   (begin (vector-set! vec 3 val) (loop-pa (cdr pas)))
                   (fail-tok ptok "Room backdrop must be text."))]
              [(eq? key-sym 'motif)
               (if (string? val)
                   (begin
                     (vector-set! vec 3 (if (str-prefix? val "motif:") val (string-append "motif:" val)))
                     (loop-pa (cdr pas)))
                   (fail-tok ptok "Room motif must be text."))]
              [(eq? key-sym 'route)
               (if (string? val)
                   (begin (vector-set! vec 1 val) (loop-pa (cdr pas)))
                   (fail-tok ptok "Room route must be text."))]
              [else
               (fail-tok ptok (string-append "Unknown room property: "
                                             (symbol->string key-sym)))])]
           [(hash-has-key? things-hash tid)
            (define vec (hash-ref things-hash tid))
            (define kprops (world-kind-properties compile-spec (vector-ref vec 0)))
            (define has-kprop? (ormap (lambda (pd) (eq? (prop-def-name pd) key-sym)) kprops))
            (cond
              [(and (eq? key-sym 'description) (not has-kprop?))
               (if (string? val)
                   (begin (vector-set! vec 4 val) (loop-pa (cdr pas)))
                   (fail-tok ptok "Thing description must be text."))]
              [(and (eq? key-sym 'portable) (not has-kprop?))
               (if (boolean? val)
                   (begin (vector-set! vec 5 val) (loop-pa (cdr pas)))
                   (fail-tok ptok "Thing portable must be boolean."))]
              [else
               (when (and (eq? key-sym 'name) (string? val))
                 (vector-set! vec 1 val))
               (vector-set! vec 3 (append (vector-ref vec 3) (list (cons key-sym val))))
               (loop-pa (cdr pas))])]
           [(eq? tid 'player)
            (set! initial-flags (hash-set initial-flags key-sym val))
            (loop-pa (cdr pas))]
           [else
            (fail-tok ptok (string-append "Unknown property target: "
                                          (symbol->string tid)))])])))

  (define (pass-5-exits-and-hotspots!)
    (define ex-ok?
      (let loop-ex ([exs exits-raw])
        (cond
          [(null? exs) #t]
          [else
           (define ex (car exs))
           (define src-id (list-ref ex 0))
           (define dir (list-ref ex 1))
           (define dst-id (list-ref ex 2))
           (define etok (list-ref ex 3))
           (cond
             [(not (hash-has-key? rooms-hash src-id))
              (fail-tok etok (string-append "Unknown room in exit: " (symbol->string src-id)))]
             [(not (hash-has-key? rooms-hash dst-id))
              (fail-tok etok (string-append "Unknown room in exit: " (symbol->string dst-id)))]
             [else
              (define (add-exit! rvec d dst)
                (define cur (vector-ref rvec 4))
                (unless (assq d cur)
                  (vector-set! rvec 4 (append cur (list (cons d dst))))))
              (add-exit! (hash-ref rooms-hash src-id) dir dst-id)
              (define opp (opposite-dir dir))
              (when opp
                (add-exit! (hash-ref rooms-hash dst-id) opp src-id))
              (loop-ex (cdr exs))])])))
    (and ex-ok?
         (let loop-hs ([hss hotspots-raw])
           (cond
             [(null? hss) #t]
             [else
              (define hs (car hss))
              (define tid (list-ref hs 0))
              (define htok (list-ref hs 5))
              (cond
                [(not (hash-has-key? things-hash tid))
                 (fail-tok htok (string-append "Unknown thing in hotspot: " (symbol->string tid)))]
                [else
                 (define rid (vector-ref (hash-ref things-hash tid) 2))
                 (cond
                   [(not (and rid (hash-has-key? rooms-hash rid)))
                    (fail-tok htok (string-append "Hotspot thing '" (symbol->string tid) "' is not in a valid room."))]
                   [else
                    (define rvec (hash-ref rooms-hash rid))
                    (vector-set! rvec 5
                                 (append (vector-ref rvec 5)
                                         (list (cons tid (hotspot-def (list-ref hs 1)
                                                                      (list-ref hs 2)
                                                                      (list-ref hs 3)
                                                                      (list-ref hs 4))))))
                    (loop-hs (cdr hss))])])]))))

  (define (pass-6-things! compile-spec)
    (let loop-t ([tids thing-order] [acc '()])
      (cond
        [(null? tids) (reverse acc)]
        [else
         (define tid (car tids))
         (define vec (hash-ref things-hash tid))
         (define kname (vector-ref vec 0))
         (define raw-name (vector-ref vec 1))
         (define rid (vector-ref vec 2))
         (define raw-props (vector-ref vec 3))
         (define final-desc (vector-ref vec 4))
         (define portable-ov (vector-ref vec 5))
         (define ttok (vector-ref vec 6))
         (cond
           [(not (world-kind-def compile-spec kname))
            (fail-tok ttok (string-append "Unknown kind '" (symbol->string kname) "' for '" (symbol->string tid) "'"))]
           [(and rid (not (hash-has-key? rooms-hash rid)))
            (fail-tok ttok (string-append "Unknown room '" (symbol->string rid) "' for '" (symbol->string tid) "'"))]
           [else
            (define kprops (world-kind-properties compile-spec kname))
            (define (has-kprop? sym)
              (ormap (lambda (pd) (eq? (prop-def-name pd) sym)) kprops))
            (define clean-props '())
            (define final-portable
              (if (eq? portable-ov 'unset)
                  (default-portable-for-kind? compile-spec kname)
                  portable-ov))
            (for-each
             (lambda (p)
               (define pk (car p))
               (define pv (cdr p))
               (cond
                 [(and (eq? pk 'description) (not (has-kprop? 'description)) (string? pv))
                  (set! final-desc pv)]
                 [(and (eq? pk 'portable) (not (has-kprop? 'portable)) (boolean? pv))
                  (set! final-portable pv)]
                 [else
                  (set! clean-props (append clean-props (list p)))]))
             raw-props)
            (define-values (validated-props err)
              (validate-props-for-kind compile-spec kname clean-props))
            (cond
              [err (fail-tok ttok err)]
              [else
               (define prop-name (hash-ref validated-props 'name #f))
               (define final-name
                 (if (and (string? prop-name) (> (string-length prop-name) 0))
                     prop-name
                     raw-name))
               (define final-props
                 (if (and (has-kprop? 'name)
                          (string=? (hash-ref validated-props 'name "") ""))
                     (hash-set validated-props 'name final-name)
                     validated-props))
               (loop-t (cdr tids)
                       (cons (thing-inst tid kname final-name rid #f final-props final-desc final-portable)
                             acc))])])])))

  (define (pass-7-rules!)
    (let loop-r ([rs rules-raw] [counter 0] [acc '()])
      (cond
        [(null? rs) (reverse acc)]
        [else
         (define r (car rs))
         (define next-c (+ counter 1))
         (define phase (list-ref r 2))
         (define verb (normalize-verb-gerund (list-ref r 3)))
         (define raw-target (list-ref r 4))
         (define target-spec
           (cond
             [(eq? raw-target 'any) 'any]
             [(eq? (car raw-target) 'cardinal)
              (list 'id (cadr raw-target))]
             [(memq (car raw-target) '(indef-name ref-name))
              (define sym (words->id (cadr raw-target)))
              (cond
                [(hash-has-key? kinds-hash sym) (list 'kind sym)]
                [(and (eq? (car raw-target) 'indef-name)
                      (hash-has-key? kinds-hash (singularize-kind-token sym)))
                 (list 'kind (singularize-kind-token sym))]
                [else (list 'id sym)])]
             [else 'any]))
         (define raw-conds (list-ref r 5))
         (define has-cond? (pair? raw-conds))
         (define cond-expr
           (if (null? raw-conds)
               #t
               (let ([atoms
                      (map (lambda (ca)
                             (define tag (car ca))
                             (cond
                               [(eq? tag 'cond-not)
                                (define inner (cadr ca))
                                (define inner-tag (car inner))
                                (list 'not
                                      (cond
                                        [(eq? inner-tag 'cond-prop-is)
                                         (list 'prop-is (normalize-id (cadr inner)) (caddr inner))]
                                        [(eq? inner-tag 'cond-prop-gt)
                                         (list 'prop-gt (normalize-id (cadr inner)) (caddr inner))]
                                        [(eq? inner-tag 'cond-prop-lt)
                                         (list 'prop-lt (normalize-id (cadr inner)) (caddr inner))]
                                        [else #t]))]
                               [(eq? tag 'cond-prop-is)
                                (list 'prop-is (normalize-id (cadr ca)) (caddr ca))]
                               [(eq? tag 'cond-prop-gt)
                                (list 'prop-gt (normalize-id (cadr ca)) (caddr ca))]
                               [(eq? tag 'cond-prop-lt)
                                (list 'prop-lt (normalize-id (cadr ca)) (caddr ca))]
                               [(eq? tag 'cond-target-owned)
                                (if (cadr ca) '(not (target-owned)) '(target-owned))]
                               [else
                                (define neg? (cadr ca))
                                (define base
                                  (cond
                                    [(eq? tag 'cond-carrying)
                                     (list 'carrying (words->id (caddr ca)))]
                                    [(eq? tag 'cond-in)
                                     (list 'in-room (words->id (caddr ca)))]
                                    [else
                                     (if neg?
                                         (list 'flag-not (normalize-id (caddr ca)))
                                         (list 'flag-is (normalize-id (caddr ca)) #t))]))
                                (if (and neg? (not (eq? (car base) 'flag-not)))
                                    (list 'not base)
                                    base)]))
                           raw-conds)])
                 (if (null? (cdr atoms))
                     (car atoms)
                     (cons 'and atoms)))))
         (define eff-expr
           (let loop-e ([es (list-ref r 6)] [eacc '()])
             (cond
               [(null? es)
                (define rev (reverse eacc))
                (if (null? (cdr rev)) (car rev) (cons 'seq rev))]
               [else
                (define e (car es))
                (define etag (car e))
                (cond
                  [(eq? etag 'eff-refuse)
                   (loop-e (cdr es) (cons (list 'refuse (list-ref e 1) (list-ref e 2)) eacc))]
                  [(eq? etag 'eff-say)
                   (loop-e (cdr es) (cons (list 'say (list-ref e 1)) eacc))]
                  [(eq? etag 'eff-set)
                   (loop-e (cdr es) (cons (list 'set-flag (normalize-id (list-ref e 1)) (list-ref e 2)) eacc))]
                  [(eq? etag 'eff-set-prop)
                   (loop-e (cdr es) (cons (list 'set-prop (normalize-id (list-ref e 1)) (list-ref e 2)) eacc))]
                  [(eq? etag 'eff-relate)
                   (loop-e (cdr es) (cons (list 'relate-target
                                                (words->id (list-ref e 2))
                                                (words->id (list-ref e 1)))
                                          eacc))]
                  [(eq? etag 'eff-unrelate)
                   (loop-e (cdr es) (cons (list 'unrelate-target
                                                (words->id (list-ref e 2))
                                                (words->id (list-ref e 1)))
                                          eacc))]
                  [(eq? etag 'eff-record-revision)
                   (loop-e (cdr es) (cons (list 'record-revision) eacc))]
                  [(eq? etag 'eff-create)
                   (define ksym (resolve-kind (list-ref e 1) (list-ref e 3)))
                   (define rsym (and (list-ref e 2) (words->id (list-ref e 2))))
                   (and ksym
                        (loop-e (cdr es) (cons (list 'create-entity ksym rsym) eacc)))]
                  [(eq? etag 'eff-delete)
                   (loop-e (cdr es) (cons (list 'delete-target) eacc))]
                  [else #f])])))
         (and eff-expr
              (let* ([score (cond
                              [(and (pair? target-spec) (eq? (car target-spec) 'id)) 10]
                              [(and (pair? target-spec) (eq? (car target-spec) 'kind)) 5]
                              [else 0])]
                     [rid (string->symbol (string-append "rule-" (number->string next-c)))])
                (loop-r (cdr rs)
                        next-c
                        (cons (rule-def rid phase verb target-spec cond-expr eff-expr
                                        (+ score (if has-cond? 1 0)))
                              acc))))])))

  (define kind-defs (and pass1-ok? (pass-2-kinds!)))
  (define compile-spec
    (and kind-defs
         (world-spec title-val intro-val kind-defs '() '() '() '() #f (hasheq))))
  (define rel-defs (and compile-spec (pass-3-relations!)))
  (define pa-ok? (and rel-defs (pass-4-prop-assigns! compile-spec)))
  (define eh-ok? (and pa-ok? (pass-5-exits-and-hotspots!)))
  (define thing-insts (and eh-ok? (pass-6-things! compile-spec)))
  (define rule-defs (and thing-insts (pass-7-rules!)))
  (define room-defs
    (and rule-defs
         (map (lambda (rid)
                (define rvec (hash-ref rooms-hash rid))
                (room-def rid
                          (vector-ref rvec 0)
                          (vector-ref rvec 1)
                          (vector-ref rvec 2)
                          (vector-ref rvec 3)
                          (alist->hasheq (vector-ref rvec 4))
                          (alist->hasheq (vector-ref rvec 5))))
              room-order)))
  (define resolved-init-room
    (and room-defs
         (cond
           [initial-room
            (if (hash-has-key? rooms-hash initial-room)
                initial-room
                (fail-tok #f (string-append "Player start room not found: "
                                            (symbol->string initial-room))))]
           [(pair? room-order) (car room-order)]
           [else
            (add-err! 1 1 "World must declare at least one room.")
            #f])))
  (and resolved-init-room
       (world-spec title-val
                   intro-val
                   kind-defs
                   rel-defs
                   room-defs
                   thing-insts
                   rule-defs
                   resolved-init-room
                   initial-flags)))

;; ---------------------------------------------------------------------------
;; Public Compiler Entry Point
;; ---------------------------------------------------------------------------

(define MAX-LSL-SOURCE-BYTES 262144)

(define (string-has-nul? s)
  (define len (string-length s))
  (let loop ([i 0])
    (cond
      [(>= i len) #f]
      [(char=? (string-ref s i) #\nul) #t]
      [else (loop (+ i 1))])))

(define (compile-lsl-source raw-src)
  (cond
    [(not (string? raw-src))
     (lsl-compile-result #f #f (list (lsl-compile-error 1 1 "Source must be a string.")))]
    [(> (string-length raw-src) MAX-LSL-SOURCE-BYTES)
     (lsl-compile-result #f #f (list (lsl-compile-error 1 1 "Source exceeds maximum size limit (256 KB).")))]
    [(string-has-nul? raw-src)
     (lsl-compile-result #f #f (list (lsl-compile-error 1 1 "Source contains disallowed NUL byte.")))]
    [else
     (define err-box (box '()))
     (define (add-err! line col msg)
       (set-box! err-box (append (unbox err-box) (list (lsl-compile-error line col msg)))))
     (define tokens (lex-lsl raw-src add-err!))
     (when (and (not tokens) (null? (unbox err-box)))
       (add-err! 1 1 "Lexer failed."))
     (define ast (and tokens (parse-tokens tokens add-err!)))
     (when (and tokens (not ast) (null? (unbox err-box)))
       (add-err! 1 1 "Parser failed."))
     (define spec (and ast (compile-ast ast add-err!)))
     (when (and ast (not spec) (null? (unbox err-box)))
       (add-err! 1 1 "Semantic pass failed."))
     (define errors (unbox err-box))
     (if (and spec (null? errors))
         (lsl-compile-result #t spec '())
         (lsl-compile-result #f #f errors))]))
