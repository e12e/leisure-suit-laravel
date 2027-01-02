#lang racket/base

;; Portable #lang lsl Lexer, Lossless Tokenizer & Semantic Highlighter.
;; Strictly #lang racket/base so both native Racket CS and RacketScript ES6 JS execute it cleanly.

(require "../world.rkt")

(provide
 (struct-out lsl-compile-error)
 (struct-out lsl-compile-result)
 (struct-out lsl-format-result)
 (struct-out tok)
 (struct-out rtok)
 MAX-LSL-SOURCE-BYTES
 string-has-nul?
 words->display
 words->id
 opposite-dir
 default-for-prop-type
 normalize-verb-gerund
 understand-verb-words
 understand-known-verb?
 word-start-char?
 word-tail-char?
 classify-word-token
 tok-val->str
 lex-lsl
 lex-lsl-lossless-raw
 hl-unambiguous-headers
 hl-stmt-starters
 hl-exit-dirs-list
 hl-cardinal-diag-list
 hl-prop-types-list
 hl-traits-list
 hl-role-words-list
 hl-allow-verb-words-list
 hl-allow-go-verbs-list
 hl-effect-head-words-list
 hl-to-name-words-list
 hl-control-words-list
 hl-strip-possessive
 hl-unquote-string
 hl-seq-map-add
 hl-segment-raw-stmts
 hl-build-next-nonws
 collect-lsl-highlight-symbols
 classify-lsl-highlight-tokens
 tokenize-lsl-source/includes)

(struct lsl-compile-error (line column message) #:transparent)
(struct lsl-compile-result (ok? spec errors) #:transparent)
(struct lsl-format-result (ok? text errors) #:transparent)
(struct tok (type val line col) #:transparent)
(struct rtok (kind text line col closed?) #:transparent)

(define MAX-LSL-SOURCE-BYTES 262144)

(define (string-has-nul? s)
  (if (bounded-find-char s #\nul 0) #t #f))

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
    [(eq? dir 'up) 'down]
    [(eq? dir 'down) 'up]
    [(eq? dir 'northeast) 'southwest]
    [(eq? dir 'southwest) 'northeast]
    [(eq? dir 'northwest) 'southeast]
    [(eq? dir 'southeast) 'northwest]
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
    [(or (string=? s "ordering") (string=? s "order")
         (string=? s "buying") (string=? s "buy")
         (string=? s "pouring") (string=? s "pour")
         (string=? s "serving") (string=? s "serve")
         (string=? s "requesting") (string=? s "request")) 'order]
    [(or (string=? s "examining") (string=? s "examine")
         (string=? s "reading") (string=? s "read")
         (string=? s "inspecting") (string=? s "inspect")
         (string=? s "checking") (string=? s "check")
         (string=? s "viewing") (string=? s "view")
         (string=? s "studying") (string=? s "study")) 'examine]
    [(or (string=? s "entering") (string=? s "enter")
         (string=? s "going") (string=? s "go")) 'go]
    [(or (string=? s "using") (string=? s "use")
         (string=? s "opening") (string=? s "open")
         (string=? s "closing") (string=? s "close")
         (string=? s "unlocking") (string=? s "unlock")
         (string=? s "locking") (string=? s "lock")
         (string=? s "giving") (string=? s "give")
         (string=? s "flashing") (string=? s "flash")
         (string=? s "showing") (string=? s "show")
         (string=? s "presenting") (string=? s "present")
         (string=? s "pushing") (string=? s "push")
         (string=? s "pulling") (string=? s "pull")
         (string=? s "activating") (string=? s "activate")
         (string=? s "drinking") (string=? s "drink")
         (string=? s "sipping") (string=? s "sip")
         (string=? s "wearing") (string=? s "wear")
         (string=? s "eating") (string=? s "eat")
         (string=? s "quaffing") (string=? s "quaff")
         (string=? s "pressing") (string=? s "press")
         (string=? s "flipping") (string=? s "flip")) 'use]
    [(or (string=? s "talking") (string=? s "talk")
         (string=? s "asking") (string=? s "ask")
         (string=? s "telling") (string=? s "tell")
         (string=? s "speaking") (string=? s "speak")
         (string=? s "chatting") (string=? s "chat")
         (string=? s "greeting") (string=? s "greet")) 'talk]
    [(or (string=? s "deleting") (string=? s "delete")) 'delete]
    [(or (string=? s "taking") (string=? s "take")
         (string=? s "grabbing") (string=? s "grab")
         (string=? s "getting") (string=? s "get")) 'take]
    [(or (string=? s "creating") (string=? s "create")) 'create]
    [(or (string=? s "dropping") (string=? s "drop")) 'drop]
    [(or (string=? s "looking") (string=? s "look")) 'look]
    [(or (string=? s "updating") (string=? s "update")
         (string=? s "editing") (string=? s "edit")) 'update]
    [(or (string=? s "publishing") (string=? s "publish")) 'publish]
    [(or (string=? s "unpublishing") (string=? s "unpublish")) 'unpublish]
    [(or (string=? s "archiving") (string=? s "archive")) 'archive]
    [(or (string=? s "rendering") (string=? s "render")) 'render]
    [(or (string=? s "saving") (string=? s "save")) 'save]
    [(or (string=? s "searching") (string=? s "search")) 'search]
    [(or (string=? s "traveling") (string=? s "travelling") (string=? s "travel")) 'travel]
    [(or (string=? s "helping") (string=? s "help")) 'help]
    [(or (string=? s "inventory")) 'inventory]
    [(and (> (string-length s) 4)
          (string=? (substring s (- (string-length s) 3)) "ing"))
     (normalize-id (substring s 0 (- (string-length s) 3)))]
    [else (normalize-id s)]))

(define understand-verb-words
  '("ordering" "order" "buying" "buy" "pouring" "pour" "serving" "serve" "requesting" "request"
    "examining" "examine" "reading" "read" "inspecting" "inspect" "checking" "check" "viewing" "view" "studying" "study"
    "entering" "enter" "going" "go"
    "using" "use" "opening" "open" "closing" "close" "unlocking" "unlock" "locking" "lock"
    "giving" "give" "flashing" "flash" "showing" "show" "presenting" "present"
    "pushing" "push" "pulling" "pull" "activating" "activate" "drinking" "drink" "sipping" "sip"
    "wearing" "wear" "eating" "eat" "quaffing" "quaff" "pressing" "press" "flipping" "flip"
    "talking" "talk" "asking" "ask" "telling" "tell" "speaking" "speak" "chatting" "chat" "greeting" "greet"
    "deleting" "delete" "taking" "take" "grabbing" "grab" "getting" "get"
    "creating" "create" "dropping" "drop" "looking" "look"
    "updating" "update" "editing" "edit" "searching" "search"
    "publishing" "publish" "unpublishing" "unpublish" "archiving" "archive"
    "traveling" "travelling" "travel" "helping" "help" "inventory"))

(define (understand-known-verb? w)
  (if (member (str-downcase w) understand-verb-words) #t #f))

(define (word-start-char? c)
  (or (char-alphabetic? c) (char-numeric? c) (char=? c #\_)))

(define (word-tail-char? c)
  (or (char-alphabetic? c) (char-numeric? c) (char=? c #\_) (char=? c #\-) (char=? c #\')))

(define (classify-word-token w line col)
  (cond
    [(string=? w "Title") (tok 'TITLE w line col)]
    [(string=? w "Intro") (tok 'INTRO w line col)]
    [(string=? w "Before") (tok 'BEFORE w line col)]
    [(string=? w "After") (tok 'AFTER w line col)]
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

(define (tok-val->str t)
  (define v (tok-val t))
  (cond
    [(string? v) v]
    [(symbol? v) (symbol->string v)]
    [(number? v) (number->string v)]
    [(boolean? v) (if v "true" "false")]
    [else "<token>"]))

;; ---------------------------------------------------------------------------
;; Lexer (Tracks Exact 1-Based Line & Column; O(log N) Stack-Safe)
;; ---------------------------------------------------------------------------

(define (lex-lsl src add-err!)
  (define len (string-length src))
  (define i 0)
  (define line 1)
  (define col 1)
  (define acc '())
  (define aborted? #f)

  (define (strip-triple-trailing-newline s)
    (define n (string-length s))
    (cond
      [(and (>= n 2)
            (char=? (string-ref s (- n 2)) #\return)
            (char=? (string-ref s (- n 1)) #\newline))
       (substring s 0 (- n 2))]
      [(and (>= n 1) (char=? (string-ref s (- n 1)) #\newline))
       (substring s 0 (- n 1))]
      [else s]))

  (define (lex-triple-string!)
    (define str-line line)
    (define str-col col)
    (define j (+ i 3))
    (define sl line)
    (define sc (+ col 3))
    (cond
      [(and (< (+ j 1) len)
            (char=? (string-ref src j) #\return)
            (char=? (string-ref src (+ j 1)) #\newline))
       (set! j (+ j 2))
       (set! sl (+ sl 1))
       (set! sc 1)]
      [(and (< j len) (char=? (string-ref src j) #\newline))
       (set! j (+ j 1))
       (set! sl (+ sl 1))
       (set! sc 1)])
    (define span-start j)
    (define str-done? #f)
    (run-iterative
     (lambda () (and (not aborted?) (not str-done?)))
     (lambda ()
       (let tinner ([k 0])
         (when (and (< k 32) (not aborted?) (not str-done?))
           (cond
             [(>= j len)
              (add-err! str-line str-col "Unterminated triple-quoted string literal.")
              (set! aborted? #t)]
             [(and (< (+ j 2) len)
                   (char=? (string-ref src j) #\")
                   (char=? (string-ref src (+ j 1)) #\")
                   (char=? (string-ref src (+ j 2)) #\"))
              (define raw-str (substring src span-start j))
              (define clean-str (strip-triple-trailing-newline raw-str))
              (set! acc (cons (tok 'STRING clean-str str-line str-col) acc))
              (set! i (+ j 3))
              (set! line sl)
              (set! col (+ sc 3))
              (set! str-done? #t)]
             [(char=? (string-ref src j) #\newline)
              (set! j (+ j 1))
              (set! sl (+ sl 1))
              (set! sc 1)
              (tinner (+ k 1))]
             [else
              (set! j (+ j 1))
              (set! sc (+ sc 1))
              (tinner (+ k 1))]))))))

  (define (lex-string!)
    (cond
      [(and (< (+ i 2) len)
            (char=? (string-ref src (+ i 1)) #\")
            (char=? (string-ref src (+ i 2)) #\"))
       (lex-triple-string!)]
      [else
       (define str-line line)
       (define str-col col)
       (define j (+ i 1))
       (define sl line)
       (define sc (+ col 1))
       (define span-start j)
       (define chunks '())
       (define str-done? #f)
       (run-iterative
        (lambda () (and (not aborted?) (not str-done?)))
        (lambda ()
          (let sinner ([k 0])
            (when (and (< k 32) (not aborted?) (not str-done?))
              (cond
                [(>= j len)
                 (add-err! str-line str-col "Unterminated string literal.")
                 (set! aborted? #t)]
                [else
                 (define c2 (string-ref src j))
                 (cond
                   [(char=? c2 #\")
                    (when (> j span-start)
                      (set! chunks (cons (substring src span-start j) chunks)))
                    (define str (safe-string-append (safe-reverse chunks)))
                    (set! acc (cons (tok 'STRING str str-line str-col) acc))
                    (set! i (+ j 1))
                    (set! line sl)
                    (set! col (+ sc 1))
                    (set! str-done? #t)]
                   [(and (char=? c2 #\\) (< (+ j 1) len))
                    (when (> j span-start)
                      (set! chunks (cons (substring src span-start j) chunks)))
                    (define nxt (string-ref src (+ j 1)))
                    (define esc-str
                      (cond
                        [(char=? nxt #\n) "\n"]
                        [(char=? nxt #\r) "\r"]
                        [(char=? nxt #\t) "\t"]
                        [(char=? nxt #\") "\""]
                        [(char=? nxt #\\) "\\"]
                        [else (substring src (+ j 1) (+ j 2))]))
                    (set! chunks (cons esc-str chunks))
                    (if (char=? nxt #\newline)
                        (begin
                          (set! sl (+ sl 1))
                          (set! sc 1))
                        (set! sc (+ sc 2)))
                    (set! j (+ j 2))
                    (set! span-start j)
                    (sinner (+ k 1))]
                   [(char=? c2 #\newline)
                    (set! j (+ j 1))
                    (set! sl (+ sl 1))
                    (set! sc 1)
                    (sinner (+ k 1))]
                   [else
                    (set! j (+ j 1))
                    (set! sc (+ sc 1))
                    (sinner (+ k 1))])])))))]))

  (define (advance-word-tail k0)
    (define k k0)
    (run-iterative
     (lambda () (and (< k len) (word-tail-char? (string-ref src k))))
     (lambda ()
       (let winner ([m 0])
         (when (and (< m 32) (< k len) (word-tail-char? (string-ref src k)))
           (set! k (+ k 1))
           (winner (+ m 1))))))
    k)

  (define (advance-digits k0)
    (define k k0)
    (run-iterative
     (lambda () (and (< k len) (char-numeric? (string-ref src k))))
     (lambda ()
       (let ninner ([m 0])
         (when (and (< m 32) (< k len) (char-numeric? (string-ref src k)))
           (set! k (+ k 1))
           (ninner (+ m 1))))))
    k)

  (run-iterative
   (lambda () (and (not aborted?) (< i len)))
   (lambda ()
     (let inner ([step 0])
       (when (and (< step 16) (not aborted?) (< i len))
         (define ch (string-ref src i))
         (cond
           ;; Newline
           [(char=? ch #\newline)
            (set! i (+ i 1))
            (set! line (+ line 1))
            (set! col 1)
            (inner (+ step 1))]
           ;; Non-newline whitespace
           [(char-whitespace? ch)
            (define j (+ i 1))
            (run-iterative
             (lambda ()
               (and (< j len)
                    (let ([c (string-ref src j)])
                      (and (char-whitespace? c) (not (char=? c #\newline))))))
             (lambda ()
               (let ws-inner ([m 0])
                 (when (and (< m 32)
                            (< j len)
                            (let ([c (string-ref src j)])
                              (and (char-whitespace? c) (not (char=? c #\newline)))))
                   (set! j (+ j 1))
                   (ws-inner (+ m 1))))))
            (set! col (+ col (- j i)))
            (set! i j)
            (inner (+ step 1))]
           ;; # Comment to end of line
           [(char=? ch #\#)
            (define nl (bounded-find-char src #\newline (+ i 1) len))
            (cond
              [nl
               (set! i (+ nl 1))
               (set! line (+ line 1))
               (set! col 1)]
              [else
               (set! col (+ col (- len i)))
               (set! i len)])
            (inner (+ step 1))]
           ;; Single-character punctuation
           [(char=? ch #\.)
            (set! acc (cons (tok 'DOT "." line col) acc))
            (set! i (+ i 1))
            (set! col (+ col 1))
            (inner (+ step 1))]
           [(char=? ch #\:)
            (set! acc (cons (tok 'COLON ":" line col) acc))
            (set! i (+ i 1))
            (set! col (+ col 1))
            (inner (+ step 1))]
           [(char=? ch #\,)
            (set! acc (cons (tok 'COMMA "," line col) acc))
            (set! i (+ i 1))
            (set! col (+ col 1))
            (inner (+ step 1))]
           [(char=? ch #\()
            (set! acc (cons (tok 'LPAREN "(" line col) acc))
            (set! i (+ i 1))
            (set! col (+ col 1))
            (inner (+ step 1))]
           [(char=? ch #\))
            (set! acc (cons (tok 'RPAREN ")" line col) acc))
            (set! i (+ i 1))
            (set! col (+ col 1))
            (inner (+ step 1))]
           ;; Quoted String literal
           [(char=? ch #\")
            (lex-string!)
            (inner (+ step 1))]
           ;; Number literal (optional leading '-' before digit, optional '.digits')
           [(or (char-numeric? ch)
                (and (char=? ch #\-)
                     (< (+ i 1) len)
                     (char-numeric? (string-ref src (+ i 1)))))
            (define neg? (char=? ch #\-))
            (define j0 (if neg? (+ i 1) i))
            (define j (advance-digits j0))
            (define j-end
              (if (and (< (+ j 1) len)
                       (char=? (string-ref src j) #\.)
                       (char-numeric? (string-ref src (+ j 1))))
                  (advance-digits (+ j 1))
                  j))
            (cond
              [(and (not neg?)
                    (< j-end len)
                    (= j-end j)
                    (word-tail-char? (string-ref src j-end)))
               (define k (advance-word-tail j-end))
               (define word (substring src i k))
               (set! acc (cons (classify-word-token word line col) acc))
               (set! col (+ col (- k i)))
               (set! i k)]
              [else
               (define raw-num (substring src i j-end))
               (define num (parse-lsl-number raw-num))
               (cond
                 [num
                  (set! acc (cons (tok 'NUMBER num line col) acc))
                  (set! col (+ col (- j-end i)))
                  (set! i j-end)]
                 [else
                  (add-err! line col (string-append "Invalid number literal: " raw-num))
                  (set! aborted? #t)])])
            (inner (+ step 1))]
           ;; Word or keyword
           [(word-start-char? ch)
            (define j (advance-word-tail (+ i 1)))
            (define word (substring src i j))
            (set! acc (cons (classify-word-token word line col) acc))
            (set! col (+ col (- j i)))
            (set! i j)
            (inner (+ step 1))]
           [else
            (add-err! line col (string-append "Unexpected character '" (make-string 1 ch) "'."))
            (set! aborted? #t)])))))

  (if aborted? #f (safe-reverse acc)))

;; ---------------------------------------------------------------------------
;; Two-Pass Lossless Semantic Highlighter Tokenizer (15 Exact Categories)
;; ---------------------------------------------------------------------------

(define (lex-lsl-lossless-raw input)
  (define len (string-length input))
  (define i 0)
  (define line 1)
  (define col 1)
  (define acc '())

  (define (push-rtok! kind start-idx end-idx start-line start-col [closed? #t])
    (when (> end-idx start-idx)
      (set! acc
            (cons (rtok kind (substring input start-idx end-idx) start-line start-col closed?)
                  acc))))

  (define (advance-word-tail k0)
    (define k k0)
    (run-iterative
     (lambda () (and (< k len) (word-tail-char? (string-ref input k))))
     (lambda ()
       (let inner ([m 0])
         (when (and (< m 32) (< k len) (word-tail-char? (string-ref input k)))
           (set! k (+ k 1))
           (inner (+ m 1))))))
    k)

  (define (advance-digits k0)
    (define k k0)
    (run-iterative
     (lambda () (and (< k len) (char-numeric? (string-ref input k))))
     (lambda ()
       (let inner ([m 0])
         (when (and (< m 32) (< k len) (char-numeric? (string-ref input k)))
           (set! k (+ k 1))
           (inner (+ m 1))))))
    k)

  (run-iterative
   (lambda () (< i len))
   (lambda ()
     (let outer ([step 0])
       (when (and (< step 16) (< i len))
         (define ch (string-ref input i))
         (define start-i i)
         (define start-line line)
         (define start-col col)
         (cond
           [(char=? ch #\newline)
            (set! i (+ i 1))
            (push-rtok! 'NEWLINE start-i i start-line start-col)
            (set! line (+ line 1))
            (set! col 1)
            (outer (+ step 1))]
           [(or (char=? ch #\return) (char-whitespace? ch))
            (define j (+ i 1))
            (run-iterative
             (lambda ()
               (and (< j len)
                    (let ([c (string-ref input j)])
                      (and (not (char=? c #\newline))
                           (or (char=? c #\return) (char-whitespace? c))))))
             (lambda ()
               (let inner ([m 0])
                 (when (and (< m 32)
                            (< j len)
                            (let ([c (string-ref input j)])
                              (and (not (char=? c #\newline))
                                   (or (char=? c #\return) (char-whitespace? c)))))
                   (set! j (+ j 1))
                   (inner (+ m 1))))))
            (push-rtok! 'SPACE start-i j start-line start-col)
            (set! col (+ col (- j start-i)))
            (set! i j)
            (outer (+ step 1))]
           [(char=? ch #\#)
            (define nl (bounded-find-char input #\newline (+ i 1) len))
            (define raw-end (if nl nl len))
            (define end-idx
              (if (and (> raw-end (+ start-i 1))
                       (char=? (string-ref input (- raw-end 1)) #\return))
                  (- raw-end 1)
                  raw-end))
            (define line-text (substring input start-i end-idx))
            (define is-directive?
              (and (>= (string-length line-text) 5)
                   (string=? (substring line-text 0 5) "#lang")
                   (or (= (string-length line-text) 5)
                       (char-whitespace? (string-ref line-text 5)))))
            (push-rtok! (if is-directive? 'DIRECTIVE 'COMMENT) start-i end-idx start-line start-col)
            (set! col (+ col (- end-idx start-i)))
            (set! i end-idx)
            (outer (+ step 1))]
           [(char=? ch #\.)
            (set! i (+ i 1))
            (push-rtok! 'DOT start-i i start-line start-col)
            (set! col (+ col 1))
            (outer (+ step 1))]
           [(char=? ch #\:)
            (set! i (+ i 1))
            (push-rtok! 'COLON start-i i start-line start-col)
            (set! col (+ col 1))
            (outer (+ step 1))]
           [(char=? ch #\,)
            (set! i (+ i 1))
            (push-rtok! 'COMMA start-i i start-line start-col)
            (set! col (+ col 1))
            (outer (+ step 1))]
           [(char=? ch #\()
            (set! i (+ i 1))
            (push-rtok! 'LPAREN start-i i start-line start-col)
            (set! col (+ col 1))
            (outer (+ step 1))]
           [(char=? ch #\))
            (set! i (+ i 1))
            (push-rtok! 'RPAREN start-i i start-line start-col)
            (set! col (+ col 1))
            (outer (+ step 1))]
           [(char=? ch #\")
            (cond
              [(and (< (+ i 2) len)
                    (char=? (string-ref input (+ i 1)) #\")
                    (char=? (string-ref input (+ i 2)) #\"))
               (define j (+ i 3))
               (define sl line)
               (define sc (+ col 3))
               (define closed? #f)
               (run-iterative
                (lambda () (and (< j len) (not closed?)))
                (lambda ()
                  (let dinner ([m 0])
                    (when (and (< m 32) (< j len) (not closed?))
                      (cond
                        [(and (< (+ j 2) len)
                              (char=? (string-ref input j) #\")
                              (char=? (string-ref input (+ j 1)) #\")
                              (char=? (string-ref input (+ j 2)) #\"))
                         (set! j (+ j 3))
                         (set! sc (+ sc 3))
                         (set! closed? #t)]
                        [(char=? (string-ref input j) #\newline)
                         (set! j (+ j 1))
                         (set! sl (+ sl 1))
                         (set! sc 1)
                         (dinner (+ m 1))]
                        [else
                         (set! j (+ j 1))
                         (set! sc (+ sc 1))
                         (dinner (+ m 1))])))))
               (push-rtok! (if closed? 'STRING 'ERROR) start-i j start-line start-col closed?)
               (set! i j)
               (set! line sl)
               (set! col sc)
               (outer (+ step 1))]
              [else
               (define j (+ i 1))
               (define sl line)
               (define sc (+ col 1))
               (define closed? #f)
               (run-iterative
                (lambda () (and (< j len) (not closed?)))
                (lambda ()
                  (let inner ([m 0])
                    (when (and (< m 32) (< j len) (not closed?))
                      (define c2 (string-ref input j))
                      (cond
                        [(char=? c2 #\")
                         (set! j (+ j 1))
                         (set! sc (+ sc 1))
                         (set! closed? #t)]
                        [(and (char=? c2 #\\) (< (+ j 1) len))
                         (define nxt (string-ref input (+ j 1)))
                         (if (char=? nxt #\newline)
                             (begin
                               (set! sl (+ sl 1))
                               (set! sc 1))
                             (set! sc (+ sc 2)))
                         (set! j (+ j 2))
                         (inner (+ m 1))]
                        [(char=? c2 #\newline)
                         (set! j (+ j 1))
                         (set! sl (+ sl 1))
                         (set! sc 1)
                         (inner (+ m 1))]
                        [else
                         (set! j (+ j 1))
                         (set! sc (+ sc 1))
                         (inner (+ m 1))])))))
               (push-rtok! (if closed? 'STRING 'ERROR) start-i j start-line start-col closed?)
               (set! i j)
               (set! line sl)
               (set! col sc)
               (outer (+ step 1))])]
           [(or (char-numeric? ch)
                (and (char=? ch #\-)
                     (< (+ i 1) len)
                     (char-numeric? (string-ref input (+ i 1)))))
            (define neg? (char=? ch #\-))
            (define j0 (if neg? (+ i 1) i))
            (define j (advance-digits j0))
            (define j-end
              (if (and (< (+ j 1) len)
                       (char=? (string-ref input j) #\.)
                       (char-numeric? (string-ref input (+ j 1))))
                  (advance-digits (+ j 1))
                  j))
            (cond
              [(and (not neg?)
                    (< j-end len)
                    (= j-end j)
                    (word-tail-char? (string-ref input j-end)))
               (define k (advance-word-tail j-end))
               (push-rtok! 'WORD start-i k start-line start-col)
               (set! col (+ col (- k start-i)))
               (set! i k)]
              [else
               (define raw-num (substring input start-i j-end))
               (push-rtok! (if (parse-lsl-number raw-num) 'NUMBER 'ERROR) start-i j-end start-line start-col)
               (set! col (+ col (- j-end start-i)))
               (set! i j-end)])
            (outer (+ step 1))]
           [(word-start-char? ch)
            (define j (advance-word-tail (+ i 1)))
            (push-rtok! 'WORD start-i j start-line start-col)
            (set! col (+ col (- j start-i)))
            (set! i j)
            (outer (+ step 1))]
           [else
            (set! i (+ i 1))
            (push-rtok! 'ERROR start-i i start-line start-col #f)
            (set! col (+ col 1))
            (outer (+ step 1))])))))

  (safe-reverse acc))

(define hl-unambiguous-headers
  '("title" "subtitle" "intro" "splash" "default" "deploy" "template" "layout" "slot" "theme" "design" "companion" "map" "soundtrack" "status"
    "include" "transclude" "understand" "every" "allow" "before" "after" "check" "instead" "carry" "report"))

(define hl-stmt-starters
  '("title" "subtitle" "intro" "splash" "default" "deploy" "template" "layout" "slot" "theme" "design" "companion" "map" "soundtrack" "status"
    "include" "transclude" "understand" "every" "allow" "before" "after" "check" "instead" "carry" "report"
    "to" "a" "an" "the"))

(define hl-exit-dirs-list
  '("north" "south" "east" "west" "in" "out" "up" "down"
    "northeast" "northwest" "southeast" "southwest"))

(define hl-cardinal-diag-list
  '("north" "south" "east" "west" "northeast" "northwest" "southeast" "southwest"))

(define hl-prop-types-list
  '("text" "number" "boolean" "email" "url" "slug" "date" "markdown"))

(define hl-traits-list
  '("publishable" "versioned" "archivable" "talkable"))

(define hl-role-words-list
  '("anyone" "everyone" "public" "guest" "guests" "anonymous"
    "users" "user" "authenticated" "member" "members"
    "owners" "owner" "author" "authors" "creator" "creators"
    "editors" "editor"
    "admins" "admin" "administrator" "administrators"
    "super-admins" "super-admin" "super_admins" "super_admin" "superadmins" "superadmin"))

(define hl-allow-verb-words-list
  '("read" "reading" "write" "writing" "manage" "managing"
    "look" "looking" "list" "listing"
    "examine" "examining" "view" "viewing" "inspect" "inspecting"
    "search" "searching" "create" "creating" "update" "updating" "edit" "editing"
    "delete" "deleting" "remove" "removing"
    "go" "going" "enter" "entering" "visit" "visiting" "travel" "traveling" "travelling"
    "use" "using" "take" "taking" "drop" "dropping" "talk" "talking" "order" "ordering"
    "publish" "publishing" "unpublish" "unpublishing" "archive" "archiving"))

(define hl-allow-go-verbs-list
  '("go" "going" "enter" "entering" "visit" "visiting" "travel" "traveling" "travelling"))

(define hl-effect-head-words-list
  '("refuse" "say" "set" "create" "delete" "relate" "unrelate" "record"
    "teleport" "open" "increase" "decrease" "clamp" "roll" "move" "remove" "consume" "if"))

(define hl-to-name-words-list
  '("and" "a" "an" "the" "to" "is" "not" "in" "out" "on" "at" "from" "with" "by" "of" "create" "delete"))

(define hl-control-words-list
  '("is" "a" "an" "the" "kind" "of" "has" "called" "and" "or" "not"
    "relates" "one" "various" "to" "room" "at" "in" "out" "by" "with"
    "starts" "player" "player's" "when" "carrying" "carries" "on" "from" "about"
    "via" "as" "between" "up" "down" "than" "greater" "less" "least" "most"
    "required" "unique" "if" "then" "otherwise" "else" "now" "hotspot" "exit"
    "stage" "link" "transclude" "sha256"
    "size" "everything" "all" "anything" "inventory" "count" "target" "target's" "owned"
    "refuse" "say" "set" "create" "delete" "relate" "unrelate" "record" "revision"
    "teleport" "world" "open" "screen" "mode" "for" "increase" "decrease" "clamp" "roll" "move" "remove" "consume"))

(define (hl-strip-possessive w)
  (if (and (string? w)
           (> (string-length w) 2)
           (string=? (substring w (- (string-length w) 2)) "'s"))
      (substring w 0 (- (string-length w) 2))
      #f))

(define (hl-unquote-string raw-txt)
  (define len (string-length raw-txt))
  (if (>= len 2)
      (substring raw-txt 1 (- len 1))
      ""))

(define (hl-seq-map-add seq-map raw-words)
  (define clean-words
    (safe-map (lambda (w) (str-downcase w))
              (safe-filter (lambda (w) (not (string=? w ""))) raw-words)))
  (if (null? clean-words)
      seq-map
      (let* ([key (string->symbol (car clean-words))]
             [existing (hash-ref seq-map key '())])
        (if (member clean-words existing)
            seq-map
            (hash-set seq-map key (cons clean-words existing))))))

(define (hl-segment-raw-stmts vec next-nonws)
  (define len (vector-length vec))
  (define stmts '())
  (define cur '())
  (define saw-colon? #f)
  (define stmt-start-set (hasheq))
  (define i 0)

  (define (flush-cur!)
    (when (pair? cur)
      (define ordered (safe-reverse cur))
      (set! stmts (cons ordered stmts))
      (set! stmt-start-set (hash-set stmt-start-set (car ordered) #t))
      (set! cur '())
      (set! saw-colon? #f)))

  (run-iterative
   (lambda () (< i len))
   (lambda ()
     (let inner ([k 0])
       (when (and (< k 32) (< i len))
         (define rt (vector-ref vec i))
         (define kind (rtok-kind rt))
         (cond
           [(memq kind '(SPACE NEWLINE COMMENT DIRECTIVE))
            (set! i (+ i 1))
            (inner (+ k 1))]
           [(eq? kind 'DOT)
            (flush-cur!)
            (set! i (+ i 1))
            (inner (+ k 1))]
           [(and (eq? kind 'WORD)
                 (pair? cur)
                 (= (rtok-col rt) 1)
                 (let ([lw (str-downcase (rtok-text rt))])
                   (or (member lw hl-unambiguous-headers)
                       (and (not saw-colon?) (member lw hl-stmt-starters)))))
            (flush-cur!)
            (set! cur (cons i cur))
            (set! i (+ i 1))
            (inner (+ k 1))]
           [else
            (when (eq? kind 'COLON)
              (set! saw-colon? #t))
            (set! cur (cons i cur))
            (set! i (+ i 1))
            (inner (+ k 1))])))))
  (flush-cur!)
  (values (safe-reverse stmts) stmt-start-set))

(define (hl-build-next-nonws vec)
  (define len (vector-length vec))
  (define next-nonws (make-vector len #f))
  (define cur-next #f)
  (define i (- len 1))
  (run-iterative
   (lambda () (>= i 0))
   (lambda ()
     (let inner ([k 0])
       (when (and (< k 32) (>= i 0))
         (vector-set! next-nonws i cur-next)
         (define kind (rtok-kind (vector-ref vec i)))
         (unless (memq kind '(SPACE NEWLINE COMMENT DIRECTIVE))
           (set! cur-next i))
         (set! i (- i 1))
         (inner (+ k 1))))))
  next-nonws)

(define (collect-lsl-highlight-symbols vec stmts [include-fragments '()])
  (define kind-seq-map (hasheq))
  (define subject-seq-map (hasheq))
  (define prop-syms (hasheq))
  (define flag-syms (hasheq))
  (define to-phrase-map (hasheq))
  (define to-body-params (hasheq))
  (define seen-includes '())

  ;; Pre-seed built-in kinds and properties
  (safe-for-each
   (lambda (kw) (set! kind-seq-map (hl-seq-map-add kind-seq-map (list kw))))
   '("thing" "content" "person" "scenery" "map"))
  (safe-for-each
   (lambda (ps) (set! prop-syms (hash-set prop-syms ps #t)))
   '(description backdrop soundtrack route motif portable visual-prompt splash splash-mode name title))

  (define (collect-into! cur-vec cur-stmts)
    (define (rt-at idx) (vector-ref cur-vec idx))
    (define (lw-at idx) (str-downcase (rtok-text (rt-at idx))))
    (define (word-at idx) (rtok-text (rt-at idx)))
    (define (kind-at idx) (rtok-kind (rt-at idx)))

    (define (slice-words idxs start end)
      (define acc '())
      (let loop ([j start])
        (cond
          [(>= j end) (safe-reverse acc)]
          [else
           (define ridx (list-ref idxs j))
           (when (eq? (kind-at ridx) 'WORD)
             (set! acc (cons (word-at ridx) acc)))
           (loop (+ j 1))])))

    (define (strip-the-words ws)
      (if (and (pair? ws) (string=? (str-downcase (car ws)) "the"))
          (cdr ws)
          ws))

    (define (find-word-idx idxs start end target-lw)
      (let loop ([j start])
        (cond
          [(>= j end) #f]
          [(let ([ridx (list-ref idxs j)])
             (and (eq? (kind-at ridx) 'WORD)
                  (string=? (lw-at ridx) target-lw)))
           j]
          [else (loop (+ j 1))])))

    (define (find-kind-idx idxs start end target-kind)
      (let loop ([j start])
        (cond
          [(>= j end) #f]
          [(eq? (kind-at (list-ref idxs j)) target-kind) j]
          [else (loop (+ j 1))])))

    (define (add-subj-words! ws)
      (define clean (strip-the-words ws))
      (when (pair? clean)
        (set! subject-seq-map (hl-seq-map-add subject-seq-map clean))))

    (define (add-kind-words! ws)
      (when (pair? ws)
        (set! kind-seq-map (hl-seq-map-add kind-seq-map ws))))

    (define (add-prop! pstr)
      (set! prop-syms (hash-set prop-syms (normalize-id pstr) #t)))

    (define (add-flag! fstr)
      (set! flag-syms (hash-set flag-syms (normalize-id fstr) #t)))

    (define (process-stmt! idxs)
      (define n (length idxs))
      (when (> n 0)
        (define r0 (list-ref idxs 0))
        (define k0 (kind-at r0))
        (define lw0 (if (eq? k0 'WORD) (lw-at r0) ""))

        ;; Pattern 0: Include "<lib>"
        (when (and (eq? k0 'WORD)
                   (string=? lw0 "include")
                   (>= n 2)
                   (eq? (kind-at (list-ref idxs 1)) 'STRING))
          (define inc-name (hl-unquote-string (word-at (list-ref idxs 1))))
          (unless (member inc-name seen-includes)
            (define entry (assoc inc-name include-fragments))
            (when entry
              (set! seen-includes (cons inc-name seen-includes))
              (define frag-vec-list (lex-lsl-lossless-raw (cdr entry)))
              (define frag-vec (list->vector frag-vec-list))
              (define frag-next (hl-build-next-nonws frag-vec))
              (define-values (frag-stmts _frag-starts) (hl-segment-raw-stmts frag-vec frag-next))
              (collect-into! frag-vec frag-stmts))))

        ;; Pattern 10: To|to <phrase...> [(<p1>, ...)] : ...
        (when (and (eq? k0 'WORD)
                   (string=? lw0 "to")
                   (or (= n 1)
                       (let ([r1 (list-ref idxs 1)])
                         (not (and (eq? (kind-at r1) 'WORD)
                                   (member (lw-at r1) '("is" "relates")))))))
          (define phrase-words '())
          (define pos 1)
          (let loop-ph ()
            (when (< pos n)
              (define r (list-ref idxs pos))
              (when (and (eq? (kind-at r) 'WORD)
                         (or (word-start-char? (string-ref (word-at r) 0))
                             (member (lw-at r) hl-to-name-words-list)))
                (set! phrase-words (cons (lw-at r) phrase-words))
                (set! pos (+ pos 1))
                (loop-ph))))
          (when (pair? phrase-words)
            (set! to-phrase-map (hl-seq-map-add to-phrase-map (safe-reverse phrase-words))))
          (when (and (< pos n) (eq? (kind-at (list-ref idxs pos)) 'LPAREN))
            (define pset (hasheq))
            (set! pos (+ pos 1))
            (let loop-pm ()
              (when (< pos n)
                (define r (list-ref idxs pos))
                (define rk (kind-at r))
                (cond
                  [(eq? rk 'RPAREN) (void)]
                  [(eq? rk 'WORD)
                   (set! pset (hash-set pset (normalize-id (word-at r)) #t))
                   (set! pos (+ pos 1))
                   (loop-pm)]
                  [else
                   (set! pos (+ pos 1))
                   (loop-pm)])))
            (set! to-body-params (hash-set to-body-params r0 pset))))

        ;; Pattern 1, 2, 3: A|An <K...> is ... / has ...
        (when (and (eq? k0 'WORD) (member lw0 '("a" "an")) (>= n 3))
          (define is-pos (find-word-idx idxs 1 n "is"))
          (define has-pos (find-word-idx idxs 1 n "has"))
          (cond
            [has-pos
             (add-kind-words! (slice-words idxs 1 has-pos))
             (let loop-c ([j (+ has-pos 1)])
               (when (< (+ j 1) n)
                 (define rj (list-ref idxs j))
                 (when (and (eq? (kind-at rj) 'WORD) (string=? (lw-at rj) "called"))
                   (define rn (list-ref idxs (+ j 1)))
                   (when (eq? (kind-at rn) 'WORD)
                     (add-prop! (word-at rn))))
                 (loop-c (+ j 1))))]
            [(and is-pos (< (+ is-pos 1) n))
             (define kws (slice-words idxs 1 is-pos))
             (define r-after (list-ref idxs (+ is-pos 1)))
             (cond
               [(and (eq? (kind-at r-after) 'WORD)
                     (member (lw-at r-after) '("a" "an"))
                     (< (+ is-pos 4) n)
                     (eq? (kind-at (list-ref idxs (+ is-pos 2))) 'WORD)
                     (string=? (lw-at (list-ref idxs (+ is-pos 2))) "kind")
                     (eq? (kind-at (list-ref idxs (+ is-pos 3))) 'WORD)
                     (string=? (lw-at (list-ref idxs (+ is-pos 3))) "of"))
                (add-kind-words! kws)
                (add-kind-words! (slice-words idxs (+ is-pos 4) n))]
               [else
                (define trait-words (slice-words idxs (+ is-pos 1) n))
                (define traits-ok?
                  (and (pair? trait-words)
                       (let loop-tr ([ws trait-words] [saw-trait? #f])
                         (cond
                           [(null? ws) saw-trait?]
                           [(member (str-downcase (car ws)) hl-traits-list)
                            (loop-tr (cdr ws) #t)]
                           [(string=? (str-downcase (car ws)) "and")
                            (loop-tr (cdr ws) saw-trait?)]
                           [else #f]))))
                (when traits-ok?
                  (add-kind-words! kws)
                  (when (member "publishable" (safe-map str-downcase trait-words))
                    (add-prop! "slug")
                    (add-prop! "published"))
                  (when (member "archivable" (safe-map str-downcase trait-words))
                    (add-prop! "archived")))])]))

        ;; Pattern 4: <Rel...> relates (one|various) <K1> to (one|various) <K2>
        (let ([rel-pos (find-word-idx idxs 1 n "relates")])
          (when rel-pos
            (add-subj-words! (slice-words idxs 0 rel-pos))))

        ;; Pattern 6a: <dir> of <Room1> is <Room2>
        (when (and (eq? k0 'WORD)
                   (member lw0 hl-exit-dirs-list)
                   (>= n 4)
                   (eq? (kind-at (list-ref idxs 1)) 'WORD)
                   (string=? (lw-at (list-ref idxs 1)) "of"))
          (define is-pos (find-word-idx idxs 2 n "is"))
          (when is-pos
            (add-subj-words! (slice-words idxs 2 is-pos))
            (add-subj-words! (slice-words idxs (+ is-pos 1) n))))

        ;; Pattern 9 & 8: The player starts ... / The <prop> of <target> is ...
        (when (and (eq? k0 'WORD) (string=? lw0 "the") (>= n 4))
          (define r1 (list-ref idxs 1))
          (define r2 (list-ref idxs 2))
          (define lw1 (if (eq? (kind-at r1) 'WORD) (lw-at r1) ""))
          (define lw2 (if (eq? (kind-at r2) 'WORD) (lw-at r2) ""))
          (cond
            [(and (string=? lw1 "player") (string=? lw2 "starts"))
             (define r3 (list-ref idxs 3))
             (define lw3 (if (eq? (kind-at r3) 'WORD) (lw-at r3) ""))
             (cond
               [(and (string=? lw3 "in") (>= n 5))
                (add-subj-words! (slice-words idxs 4 n))]
               [(and (string=? lw3 "not") (>= n 5) (eq? (kind-at (list-ref idxs 4)) 'WORD))
                (add-flag! (word-at (list-ref idxs 4)))]
               [(eq? (kind-at r3) 'WORD)
                (add-flag! (word-at r3))])]
            [(not (member lw1 '("player" "hotspot" "exit")))
             (define of-pos (find-word-idx idxs 1 n "of"))
             (define is-pos (and of-pos (find-word-idx idxs (+ of-pos 1) n "is")))
             (when (and of-pos is-pos (> is-pos (+ of-pos 1)))
               (cond
                 [(and (= of-pos 3) (string=? lw1 "visual") (string=? lw2 "prompt"))
                  (add-prop! "visual-prompt")]
                 [(and (= of-pos 3) (string=? lw1 "splash") (string=? lw2 "mode"))
                  (add-prop! "splash-mode")]
                 [(= of-pos 2)
                  (add-prop! (word-at r1))])
               (define targ-ws (strip-the-words (slice-words idxs (+ of-pos 1) is-pos)))
               (if (and (pair? targ-ws) (null? (cdr targ-ws)) (string=? (str-downcase (car targ-ws)) "player"))
                   (when (= of-pos 2)
                     (add-flag! (word-at r1)))
                   (add-subj-words! targ-ws)))]))

        ;; Pattern 5, 6b, 7: [The] <Subj...> is (a|an room | <dir> of | a|an <Kind> ...)
        (when (not (and (eq? k0 'WORD) (member lw0 hl-unambiguous-headers)))
          (define subj-start (if (and (eq? k0 'WORD) (string=? lw0 "the")) 1 0))
          (define is-pos (find-word-idx idxs (+ subj-start 1) n "is"))
          (when (and is-pos (< (+ is-pos 1) n))
            (define ra (list-ref idxs (+ is-pos 1)))
            (define lwa (if (eq? (kind-at ra) 'WORD) (lw-at ra) ""))
            (cond
              ;; <Room2> is <dir> of <Room1>
              [(and (member lwa hl-exit-dirs-list)
                    (< (+ is-pos 2) n)
                    (eq? (kind-at (list-ref idxs (+ is-pos 2))) 'WORD)
                    (string=? (lw-at (list-ref idxs (+ is-pos 2))) "of"))
               (add-subj-words! (slice-words idxs subj-start is-pos))
               (add-subj-words! (slice-words idxs (+ is-pos 3) n))]
              ;; [The] <Room> is a|an room [at "..."]
              [(and (member lwa '("a" "an"))
                    (< (+ is-pos 2) n)
                    (eq? (kind-at (list-ref idxs (+ is-pos 2))) 'WORD)
                    (string=? (lw-at (list-ref idxs (+ is-pos 2))) "room"))
               (add-subj-words! (slice-words idxs subj-start is-pos))]
              ;; [The] <Thing> is a|an <Kind> [in <Room>] [with ...]
              [(and (member lwa '("a" "an"))
                    (< (+ is-pos 2) n)
                    (eq? (kind-at (list-ref idxs (+ is-pos 2))) 'WORD)
                    (not (string=? (lw-at (list-ref idxs (+ is-pos 2))) "kind"))
                    (not (and (eq? k0 'WORD) (member lw0 '("a" "an")))))
               (add-subj-words! (slice-words idxs subj-start is-pos))
               (define with-pos (find-word-idx idxs (+ is-pos 3) n "with"))
               (define in-limit (or with-pos n))
               (define in-pos (find-word-idx idxs (+ is-pos 3) in-limit "in"))
               (when in-pos
                 (add-subj-words! (slice-words idxs (+ in-pos 1) in-limit)))
               (when with-pos
                 (let loop-w ([j (+ with-pos 1)] [expect-prop? #t])
                   (when (< j n)
                     (define rj (list-ref idxs j))
                     (define kj (kind-at rj))
                     (cond
                       [(and expect-prop? (eq? kj 'WORD))
                        (define lwj (lw-at rj))
                        (cond
                          [(and (string=? lwj "visual")
                                (< (+ j 1) n)
                                (eq? (kind-at (list-ref idxs (+ j 1))) 'WORD)
                                (string=? (lw-at (list-ref idxs (+ j 1))) "prompt"))
                           (add-prop! "visual-prompt")
                           (loop-w (+ j 2) #f)]
                          [else
                           (add-prop! (word-at rj))
                           (loop-w (+ j 1) #f)])]
                       [(and (not expect-prop?) (eq? kj 'WORD) (string=? (lw-at rj) "and"))
                        (loop-w (+ j 1) #t)]
                       [else
                        (loop-w (+ j 1) expect-prop?)]))))])))

        ;; Pattern 11: Rule/To/Every body flag collection (set/roll/increase/decrease/clamp)
        (let ([col-pos (find-kind-idx idxs 0 n 'COLON)])
          (when col-pos
            (let loop-b ([j (+ col-pos 1)])
              (when (< (+ j 2) n)
                (define rj (list-ref idxs j))
                (when (eq? (kind-at rj) 'WORD)
                  (define lwj (lw-at rj))
                  (define r1 (list-ref idxs (+ j 1)))
                  (define r2 (list-ref idxs (+ j 2)))
                  (when (and (eq? (kind-at r1) 'WORD) (eq? (kind-at r2) 'WORD))
                    (define lw1 (lw-at r1))
                    (define lw2 (lw-at r2))
                    (cond
                      [(and (string=? lwj "set")
                            (string=? lw2 "to")
                            (not (hl-strip-possessive lw1))
                            (not (string=? lw1 "target")))
                       (add-flag! (word-at r1))]
                      [(and (string=? lwj "roll") (string=? lw2 "from"))
                       (add-flag! (word-at r1))]
                      [(and (member lwj '("increase" "decrease")) (string=? lw2 "by")
                            (not (hl-strip-possessive lw1)))
                       (add-flag! (word-at r1))]
                      [(and (string=? lwj "clamp") (string=? lw2 "between")
                            (not (hl-strip-possessive lw1)))
                       (add-flag! (word-at r1))])))
                (loop-b (+ j 1))))))))

    (define cur cur-stmts)
    (run-iterative
     (lambda () (pair? cur))
     (lambda ()
       (let inner ([k 0])
         (when (and (< k 16) (pair? cur))
           (process-stmt! (car cur))
           (set! cur (cdr cur))
           (inner (+ k 1)))))))

  (collect-into! vec stmts)
  (values kind-seq-map subject-seq-map prop-syms flag-syms to-phrase-map to-body-params))

(define (classify-lsl-highlight-tokens vec next-nonws stmt-start-set
                                       kind-seq-map subject-seq-map prop-syms flag-syms
                                       to-phrase-map to-body-params)
  (define len (vector-length vec))
  (define acc '())

  (define (push-out! cat text line col)
    (when (> (string-length text) 0)
      (set! acc (cons (hasheq 'type cat 'text text 'line line 'col col) acc))))

  (define (emit-string-with-slots! text sline scol)
    (define tlen (string-length text))
    (define k 1)
    (define seg-start 0)
    (define seg-line sline)
    (define seg-col scol)
    (define cur-line sline)
    (define cur-col (+ scol 1))

    (define (find-slot-end start-k)
      (define m (+ start-k 1))
      (define found #f)
      (define stop? #f)
      (cond
        [(>= m (- tlen 1)) #f]
        [(char=? (string-ref text m) #\[) 'wikilink]
        [else
         (run-iterative
          (lambda () (and (not stop?) (not found) (< m (- tlen 1))))
          (lambda ()
            (let inner ([step 0])
              (when (and (< step 32) (not stop?) (not found) (< m (- tlen 1)))
                (define cm (string-ref text m))
                (cond
                  [(char=? cm #\])
                   (if (> m (+ start-k 1))
                       (set! found m)
                       (set! stop? #t))]
                  [(or (char=? cm #\newline) (char=? cm #\[))
                   (set! stop? #t)]
                  [else
                   (set! m (+ m 1))
                   (inner (+ step 1))])))))
         found]))

    (run-iterative
     (lambda () (< k (- tlen 1)))
     (lambda ()
       (let inner ([step 0])
         (when (and (< step 32) (< k (- tlen 1)))
           (define c (string-ref text k))
           (cond
             [(and (char=? c #\\) (< (+ k 1) (- tlen 1)))
              (define nxt (string-ref text (+ k 1)))
              (if (char=? nxt #\newline)
                  (begin (set! cur-line (+ cur-line 1)) (set! cur-col 1))
                  (set! cur-col (+ cur-col 2)))
              (set! k (+ k 2))
              (inner (+ step 1))]
             [(char=? c #\newline)
              (set! cur-line (+ cur-line 1))
              (set! cur-col 1)
              (set! k (+ k 1))
              (inner (+ step 1))]
             [(char=? c #\[)
              (define sl-end (find-slot-end k))
              (cond
                [(eq? sl-end 'wikilink)
                 (set! k (+ k 2))
                 (set! cur-col (+ cur-col 2))
                 (inner (+ step 1))]
                [sl-end
                 (when (> k seg-start)
                   (push-out! "string" (substring text seg-start k) seg-line seg-col))
                 (define slot-end (+ sl-end 1))
                 (push-out! "slot" (substring text k slot-end) cur-line cur-col)
                 (set! cur-col (+ cur-col (- slot-end k)))
                 (set! k slot-end)
                 (set! seg-start k)
                 (set! seg-line cur-line)
                 (set! seg-col cur-col)
                 (inner (+ step 1))]
                [else
                 (set! k (+ k 1))
                 (set! cur-col (+ cur-col 1))
                 (inner (+ step 1))])]
             [else
              (set! k (+ k 1))
              (set! cur-col (+ cur-col 1))
              (inner (+ step 1))])))))
    (when (< seg-start tlen)
      (push-out! "string" (substring text seg-start tlen) seg-line seg-col)))

  (define (next-nw idx)
    (if (and idx (< idx len)) (vector-ref next-nonws idx) #f))

  (define (lw-at idx)
    (if (and idx (< idx len))
        (str-downcase (rtok-text (vector-ref vec idx)))
        ""))

  (define (kind-at idx)
    (if (and idx (< idx len))
        (rtok-kind (vector-ref vec idx))
        #f))

  ;; Longest prefix match returning (values match-word-count last-tok-idx)
  (define (longest-seq-match start-idx seq-map [allow-singular-kind? #f])
    (define rt0 (vector-ref vec start-idx))
    (define lw0 (str-downcase (rtok-text rt0)))
    (define k0-sym (string->symbol lw0))
    (define cand-lists (hash-ref seq-map k0-sym '()))
    (when (and allow-singular-kind? (null? cand-lists))
      (set! cand-lists (hash-ref seq-map (singularize-kind-token k0-sym) '())))
    (define best-len 0)
    (define best-end start-idx)
    (safe-for-each
     (lambda (seq)
       (define slen (length seq))
       (when (> slen best-len)
         (let loop ([ws seq] [cur-i start-idx] [last-i start-idx])
           (cond
             [(null? ws)
              (set! best-len slen)
              (set! best-end last-i)]
             [(not cur-i) (void)]
             [(not (eq? (kind-at cur-i) 'WORD)) (void)]
             [else
              (define cw (lw-at cur-i))
              (define target-w (car ws))
              (define matches?
                (or (string=? cw target-w)
                    (and allow-singular-kind?
                         (null? (cdr ws))
                         (string=? (symbol->string (singularize-kind-token (string->symbol cw))) target-w))))
              (when matches?
                (loop (cdr ws) (next-nw cur-i) cur-i))]))))
     cand-lists)
    (values best-len best-end))

  (define (emit-span-cat! start-idx end-idx cat)
    (let loop ([j start-idx])
      (when (<= j end-idx)
        (define rt (vector-ref vec j))
        (define k (rtok-kind rt))
        (cond
          [(memq k '(SPACE NEWLINE))
           (push-out! "whitespace" (rtok-text rt) (rtok-line rt) (rtok-col rt))]
          [else
           (push-out! cat (rtok-text rt) (rtok-line rt) (rtok-col rt))])
        (loop (+ j 1)))))

  ;; Statement & clause state
  (define stmt-kind 'normal)
  (define at-stmt-start? #t)
  (define active-to-params #f)
  (define expect-rule-verb? #f)
  (define rule-verb-was-go? #f)
  (define saw-rule-target-word? #f)
  (define saw-rule-prep? #f)
  (define expect-understand-verb? #f)
  (define expect-called-prop? #f)
  (define in-with-props? #f)
  (define with-expect-prop? #f)
  (define at-effect-head? #f)
  (define in-teleport? #f)
  (define in-if-cond? #f)
  (define saw-allow-go? #f)
  (define allow-expect-verb? #f)
  (define allow-after-comma? #f)
  (define splash-after-is? #f)
  (define splash-expect-mode? #f)
  (define force-next-count 0)
  (define force-next-cat "control")

  (define (reset-stmt-state! [start-idx #f])
    (set! stmt-kind 'normal)
    (set! at-stmt-start? #t)
    (set! active-to-params (and start-idx (hash-ref to-body-params start-idx #f)))
    (set! expect-rule-verb? #f)
    (set! rule-verb-was-go? #f)
    (set! saw-rule-target-word? #f)
    (set! saw-rule-prep? #f)
    (set! expect-understand-verb? #f)
    (set! expect-called-prop? #f)
    (set! in-with-props? #f)
    (set! with-expect-prop? #f)
    (set! at-effect-head? #f)
    (set! in-teleport? #f)
    (set! in-if-cond? #f)
    (set! saw-allow-go? #f)
    (set! allow-expect-verb? #f)
    (set! allow-after-comma? #f)
    (set! splash-after-is? #f)
    (set! splash-expect-mode? #f)
    (set! force-next-count 0))

  (define (is-active-param? w)
    (and active-to-params
         (let ([base (or (hl-strip-possessive w) w)])
           (hash-has-key? active-to-params (normalize-id base)))))

  (define (is-declared-subj-possessive? w)
    (define base (hl-strip-possessive w))
    (and base
         (let ([sym (string->symbol (str-downcase base))])
           (pair? (hash-ref subject-seq-map sym '())))))

  (define (is-prop-ctx? idx)
    (define prev-i
      (let loop ([j (- idx 1)])
        (cond
          [(< j 0) #f]
          [(memq (kind-at j) '(SPACE NEWLINE COMMENT DIRECTIVE)) (loop (- j 1))]
          [else j])))
    (define n1 (next-nw idx))
    (define prev-lw (if (and prev-i (eq? (kind-at prev-i) 'WORD)) (lw-at prev-i) ""))
    (define next-lw (if (and n1 (eq? (kind-at n1) 'WORD)) (lw-at n1) ""))
    (or expect-called-prop?
        (and in-with-props? with-expect-prop?)
        (string=? prev-lw "target's")
        (string=? prev-lw "player's")
        (and (hl-strip-possessive prev-lw) #t)
        (string=? next-lw "of")
        (member prev-lw '("set" "roll" "increase" "decrease" "clamp"))))

  (define (is-cond-pos?)
    (or (eq? stmt-kind 'rule-cond)
        in-if-cond?))

  (define (classify-general-word! idx)
    (define rt (vector-ref vec idx))
    (define raw-w (rtok-text rt))
    (define lw (str-downcase raw-w))
    (define n1 (next-nw idx))
    (define n2 (next-nw n1))
    (define lw1 (lw-at n1))
    (define lw2 (lw-at n2))
    (cond
      [(or (string=? lw "true") (string=? lw "false"))
       (push-out! "boolean" raw-w (rtok-line rt) (rtok-col rt))
       (+ idx 1)]
      [(is-active-param? raw-w)
       (push-out! "subject" raw-w (rtok-line rt) (rtok-col rt))
       (+ idx 1)]
      [(is-declared-subj-possessive? raw-w)
       (push-out! "subject" raw-w (rtok-line rt) (rtok-col rt))
       (+ idx 1)]
      [else
       (define-values (subj-len subj-end) (longest-seq-match idx subject-seq-map #f))
       (define-values (kind-len kind-end) (longest-seq-match idx kind-seq-map #t))
       (cond
         ;; Longer subject always beats single-word kind/direction/prop/control
         [(and (> subj-len 1) (>= subj-len kind-len))
          (emit-span-cat! idx subj-end "subject")
          (+ subj-end 1)]
         [(> kind-len 1)
          (emit-span-cat! idx kind-end "type")
          (+ kind-end 1)]
         ;; Exit direction in explicit directional context
         [(and (member lw hl-exit-dirs-list)
               (or (string=? lw1 "of")
                   (and rule-verb-was-go?
                        (or (eq? (kind-at n1) 'COLON) (string=? lw1 "when")))))
          (when (and (memq stmt-kind '(rule-header understand-target))
                     (not expect-rule-verb?)
                     (not expect-understand-verb?))
            (set! saw-rule-target-word? #t))
          (push-out! "direction" raw-w (rtok-line rt) (rtok-col rt))
          (+ idx 1)]
         ;; 2-word visual prompt / splash mode in property position
         [(and (string=? lw "visual") (string=? lw1 "prompt")
               (or (is-prop-ctx? idx) (string=? lw2 "of")))
          (emit-span-cat! idx n1 "subject")
          (+ n1 1)]
         [(and (string=? lw "splash") (string=? lw1 "mode")
               (or (is-prop-ctx? idx) (string=? lw2 "of")))
          (emit-span-cat! idx n1 "subject")
          (+ n1 1)]
         ;; Property name in property context
         [(and (is-prop-ctx? idx)
               (or expect-called-prop?
                   (and in-with-props? with-expect-prop?)
                   (hash-has-key? prop-syms (normalize-id raw-w))
                   (hash-has-key? flag-syms (normalize-id raw-w))))
          (set! expect-called-prop? #f)
          (when in-with-props? (set! with-expect-prop? #f))
          (push-out! "subject" raw-w (rtok-line rt) (rtok-col rt))
          (+ idx 1)]
         ;; Preposition 'about' in two-noun rule/understand target position
         [(and (memq stmt-kind '(rule-header understand-target))
               (not expect-rule-verb?)
               (not expect-understand-verb?)
               saw-rule-target-word?
               (not saw-rule-prep?)
               (string=? lw "about"))
          (set! saw-rule-prep? #t)
          (push-out! "control" raw-w (rtok-line rt) (rtok-col rt))
          (+ idx 1)]
         ;; Single-word declared subject
         [(= subj-len 1)
          (when (and (memq stmt-kind '(rule-header understand-target))
                     (not expect-rule-verb?)
                     (not expect-understand-verb?))
            (set! saw-rule-target-word? #t))
          (push-out! "subject" raw-w (rtok-line rt) (rtok-col rt))
          (+ idx 1)]
         ;; Built-in property type
         [(member lw hl-prop-types-list)
          (push-out! "type" raw-w (rtok-line rt) (rtok-col rt))
          (+ idx 1)]
         ;; Traits in kind-decl (A Post is publishable and versioned)
         [(and (eq? stmt-kind 'kind-decl) (member lw hl-traits-list))
          (push-out! "type" raw-w (rtok-line rt) (rtok-col rt))
          (+ idx 1)]
         ;; Declared kind (single-word)
         [(= kind-len 1)
          (when (and (memq stmt-kind '(rule-header understand-target))
                     (not expect-rule-verb?)
                     (not expect-understand-verb?))
            (set! saw-rule-target-word? #t))
          (push-out! "type" raw-w (rtok-line rt) (rtok-col rt))
          (+ idx 1)]
         ;; 8 cardinal/diagonal directions
         [(member lw hl-cardinal-diag-list)
          (push-out! "direction" raw-w (rtok-line rt) (rtok-col rt))
          (+ idx 1)]
         ;; Declared flag in condition or player-flag context
         [(and (hash-has-key? flag-syms (normalize-id raw-w))
               (or (is-cond-pos?)
                   (eq? stmt-kind 'normal)))
          (push-out! "subject" raw-w (rtok-line rt) (rtok-col rt))
          (+ idx 1)]
         ;; Structural / control words
         [(member lw hl-control-words-list)
          (when (string=? lw "called")
            (set! expect-called-prop? #t))
          (when (and (eq? stmt-kind 'normal) (string=? lw "with"))
            (set! in-with-props? #t)
            (set! with-expect-prop? #t))
          (when (and in-with-props? (string=? lw "and"))
            (set! with-expect-prop? #t))
          (when (and (eq? stmt-kind 'rule-header) (string=? lw "when"))
            (set! stmt-kind 'rule-cond))
          (when (and (eq? stmt-kind 'every-header) (string=? lw "when"))
            (set! stmt-kind 'rule-cond))
          (when (and (memq stmt-kind '(rule-header understand-target))
                     (not expect-rule-verb?)
                     (not expect-understand-verb?)
                     (member lw '("to" "on" "with" "at" "from" "in" "about")))
            (set! saw-rule-prep? #t))
          (when (and (memq stmt-kind '(rule-body every-body to-body))
                     (or (string=? lw "and") (string=? lw "otherwise") (string=? lw "else")))
            (unless in-if-cond?
              (set! at-effect-head? #t)
              (set! in-teleport? #f)))
          (when (and in-if-cond? (string=? lw "then"))
            (set! in-if-cond? #f)
            (set! at-effect-head? #t))
          (push-out! "control" raw-w (rtok-line rt) (rtok-col rt))
          (+ idx 1)]
         [else
          (when (and (memq stmt-kind '(rule-header understand-target))
                     (not expect-rule-verb?)
                     (not expect-understand-verb?))
            (set! saw-rule-target-word? #t))
          (push-out! "identifier" raw-w (rtok-line rt) (rtok-col rt))
          (+ idx 1)])]))

  (define i 0)
  (run-iterative
   (lambda () (< i len))
   (lambda ()
     (let outer ([step 0])
       (when (and (< step 16) (< i len))
         (when (hash-has-key? stmt-start-set i)
           (reset-stmt-state! i))
         (define rt (vector-ref vec i))
         (define kind (rtok-kind rt))
         (define raw-w (rtok-text rt))
         (define rline (rtok-line rt))
         (define rcol (rtok-col rt))
         (cond
           [(memq kind '(SPACE NEWLINE))
            (push-out! "whitespace" raw-w rline rcol)
            (set! i (+ i 1))
            (outer (+ step 1))]
           [(eq? kind 'DIRECTIVE)
            (push-out! "directive" raw-w rline rcol)
            (set! i (+ i 1))
            (outer (+ step 1))]
           [(eq? kind 'COMMENT)
            (push-out! "comment" raw-w rline rcol)
            (set! i (+ i 1))
            (outer (+ step 1))]
           [(eq? kind 'ERROR)
            (push-out! "error" raw-w rline rcol)
            (set! i (+ i 1))
            (outer (+ step 1))]
           [(eq? kind 'NUMBER)
            (when in-with-props? (set! with-expect-prop? #f))
            (push-out! "number" raw-w rline rcol)
            (set! i (+ i 1))
            (outer (+ step 1))]
           [(eq? kind 'STRING)
            (when in-with-props? (set! with-expect-prop? #f))
            (emit-string-with-slots! raw-w rline rcol)
            (set! i (+ i 1))
            (outer (+ step 1))]
           [(eq? kind 'DOT)
            (push-out! "punctuation" raw-w rline rcol)
            (reset-stmt-state! #f)
            (set! i (+ i 1))
            (outer (+ step 1))]
           [(eq? kind 'COMMA)
            (when (eq? stmt-kind 'allow-verbs)
              (set! allow-expect-verb? #t)
              (set! allow-after-comma? #t))
            (push-out! "punctuation" raw-w rline rcol)
            (set! i (+ i 1))
            (outer (+ step 1))]
           [(eq? kind 'LPAREN)
            (when (eq? stmt-kind 'to-header)
              (set! stmt-kind 'to-params))
            (push-out! "punctuation" raw-w rline rcol)
            (set! i (+ i 1))
            (outer (+ step 1))]
           [(eq? kind 'RPAREN)
            (push-out! "punctuation" raw-w rline rcol)
            (set! i (+ i 1))
            (outer (+ step 1))]
           [(eq? kind 'COLON)
            (push-out! "punctuation" raw-w rline rcol)
            (cond
              [(memq stmt-kind '(rule-header rule-cond))
               (set! stmt-kind 'rule-body)
               (set! at-effect-head? #t)]
              [(eq? stmt-kind 'every-header)
               (set! stmt-kind 'every-body)
               (set! at-effect-head? #t)]
              [(memq stmt-kind '(to-header to-params))
               (set! stmt-kind 'to-body)
               (set! at-effect-head? #t)]
              [else
               (set! at-effect-head? #t)])
            (set! expect-rule-verb? #f)
            (set! rule-verb-was-go? #f)
            (set! i (+ i 1))
            (outer (+ step 1))]
           ;; Forced category from previous multi-token header
           [(> force-next-count 0)
            (set! force-next-count (- force-next-count 1))
            (push-out! force-next-cat raw-w rline rcol)
            (set! i (+ i 1))
            (outer (+ step 1))]
           ;; Statement-start dispatch
           [at-stmt-start?
            (set! at-stmt-start? #f)
            (define lw (str-downcase raw-w))
            (define n1 (next-nw i))
            (define n2 (next-nw n1))
            (define lw1 (lw-at n1))
            (define lw2 (lw-at n2))
            (cond
              [(and (string=? lw "design") (string=? lw1 "is"))
               (push-out! "control" raw-w rline rcol)
               (set! stmt-kind 'design-stmt)
               (set! i (+ i 1))]
              [(and (member lw '("title" "intro" "subtitle" "theme" "soundtrack" "template"))
                    (string=? lw1 "is"))
               (push-out! "control" raw-w rline rcol)
               (set! i (+ i 1))]
              [(and (string=? lw "splash")
                    (string=? lw1 "is")
                    (not (member lw2 '("a" "an")))
                    (not (and (member lw2 hl-exit-dirs-list)
                              (string=? (lw-at (next-nw n2)) "of"))))
               (push-out! "control" raw-w rline rcol)
               (set! stmt-kind 'splash-stmt)
               (set! i (+ i 1))]
              [(and (string=? lw "splash")
                    (string=? lw1 "mode")
                    (string=? lw2 "is")
                    (let ([n3 (next-nw n2)])
                      (and (not (member (lw-at n3) '("a" "an")))
                           (not (member (lw-at n3) '("north" "south" "east" "west"))))))
               (push-out! "control" raw-w rline rcol)
               (set! force-next-count 1)
               (set! force-next-cat "control")
               (set! stmt-kind 'splash-mode-stmt)
               (set! i (+ i 1))]
              [(and (string=? lw "layout") (eq? (kind-at n1) 'STRING))
               (push-out! "control" raw-w rline rcol)
               (set! stmt-kind 'layout-stmt)
               (set! i (+ i 1))]
              [(and (string=? lw "slot") (eq? (kind-at n1) 'STRING))
               (push-out! "control" raw-w rline rcol)
               (set! stmt-kind 'slot-stmt)
               (set! i (+ i 1))]
              [(and (string=? lw "deploy") (string=? lw1 "as"))
               (push-out! "control" raw-w rline rcol)
               (set! force-next-count 1)
               (set! force-next-cat "control")
               (set! i (+ i 1))]
              [(and (string=? lw "companion") (string=? lw1 "prompt"))
               (push-out! "control" raw-w rline rcol)
               (set! force-next-count 1)
               (set! force-next-cat "control")
               (set! i (+ i 1))]
              [(and (string=? lw "default") (member lw1 '("mode" "scope")))
               (push-out! "control" raw-w rline rcol)
               (set! force-next-count 1)
               (set! force-next-cat "control")
               (set! i (+ i 1))]
              [(and (string=? lw "map") (string=? lw1 "title"))
               (push-out! "control" raw-w rline rcol)
               (set! force-next-count 1)
               (set! force-next-cat "control")
               (set! i (+ i 1))]
              [(and (string=? lw "status") (string=? lw1 "shows"))
               (push-out! "control" raw-w rline rcol)
               (set! force-next-count 1)
               (set! force-next-cat "control")
               (set! i (+ i 1))]
              [(and (string=? lw "include") (string=? lw1 "stage"))
               (push-out! "control" raw-w rline rcol)
               (set! force-next-count 1)
               (set! force-next-cat "control")
               (set! stmt-kind 'include-stage)
               (set! i (+ i 1))]
              [(and (string=? lw "include") (not (member lw1 '("is" "relates"))))
               (push-out! "control" raw-w rline rcol)
               (set! i (+ i 1))]
              [(and (string=? lw "link") (string=? lw1 "exit"))
               (push-out! "control" raw-w rline rcol)
               (set! force-next-count 1)
               (set! force-next-cat "control")
               (set! stmt-kind 'link-exit)
               (set! i (+ i 1))]
              [(and (string=? lw "transclude") (not (member lw1 '("is" "relates"))))
               (push-out! "control" raw-w rline rcol)
               (set! stmt-kind 'transclude)
               (set! i (+ i 1))]
              [(and (string=? lw "understand") (not (member lw1 '("is" "relates"))))
               (push-out! "control" raw-w rline rcol)
               (set! stmt-kind 'understand-pat)
               (set! i (+ i 1))]
              [(and (string=? lw "every") (string=? lw1 "turn"))
               (push-out! "control" raw-w rline rcol)
               (set! force-next-count 1)
               (set! force-next-cat "control")
               (set! stmt-kind 'every-header)
               (set! i (+ i 1))]
              [(and (string=? lw "allow") (not (member lw1 '("is" "relates"))))
               (push-out! "control" raw-w rline rcol)
               (set! stmt-kind 'allow-roles)
               (set! i (+ i 1))]
              [(and (string=? lw "to") (not (member lw1 '("is" "relates"))))
               (push-out! "control" raw-w rline rcol)
               (set! stmt-kind 'to-header)
               (set! i (+ i 1))]
              [(and (member lw '("before" "after" "check" "instead" "carry" "report"))
                    (not (member lw1 '("is" "relates"))))
               (push-out! "control" raw-w rline rcol)
               (set! stmt-kind 'rule-header)
               (set! expect-rule-verb? #t)
               (cond
                 [(and (string=? lw "instead") (string=? lw1 "of"))
                  (set! force-next-count 1)
                  (set! force-next-cat "control")]
                 [(and (string=? lw "carry") (string=? lw1 "out"))
                  (set! force-next-count 1)
                  (set! force-next-cat "control")])
               (set! i (+ i 1))]
              [(member lw '("a" "an"))
               (push-out! "control" raw-w rline rcol)
               (set! stmt-kind 'kind-decl)
               (set! i (+ i 1))]
              [(string=? lw "the")
               (push-out! "control" raw-w rline rcol)
               (cond
                 [(and (string=? lw1 "player") (string=? lw2 "starts"))
                  (set! force-next-count 2)
                  (set! force-next-cat "control")]
                 [(and (string=? lw1 "exit") (member lw2 hl-exit-dirs-list))
                  (set! force-next-count 1)
                  (set! force-next-cat "control")]
                 [(string=? lw1 "hotspot")
                  (set! force-next-count 1)
                  (set! force-next-cat "control")]
                 [(and (string=? lw1 "splash") (string=? lw2 "of"))
                  (set! stmt-kind 'the-splash-target)]
                 [(and (string=? lw1 "splash") (string=? lw2 "mode")
                       (string=? (lw-at (next-nw n2)) "of"))
                  (set! stmt-kind 'the-splash-mode)])
               (set! i (+ i 1))]
              [else
               (set! i (classify-general-word! i))])
            (outer (+ step 1))]
           [(eq? stmt-kind 'design-stmt)
            (define lw (str-downcase raw-w))
            (if (member lw '("is" "using"))
                (push-out! "control" raw-w rline rcol)
                (set! i (- (classify-general-word! i) 1)))
            (set! i (+ i 1))
            (outer (+ step 1))]
           [(eq? stmt-kind 'layout-stmt)
            (define lw (str-downcase raw-w))
            (if (member lw '("uses" "template"))
                (push-out! "control" raw-w rline rcol)
                (push-out! "identifier" raw-w rline rcol))
            (set! i (+ i 1))
            (outer (+ step 1))]
           [(eq? stmt-kind 'splash-stmt)
            (define lw (str-downcase raw-w))
            (cond
              [(string=? lw "is")
               (push-out! "control" raw-w rline rcol)]
              [(string=? lw "showing")
               (set! splash-expect-mode? #t)
               (push-out! "control" raw-w rline rcol)]
              [(and splash-expect-mode? (member lw '("once" "always" "guest")))
               (set! splash-expect-mode? #f)
               (push-out! "type" raw-w rline rcol)]
              [else
               (set! i (- (classify-general-word! i) 1))])
            (set! i (+ i 1))
            (outer (+ step 1))]
           [(eq? stmt-kind 'splash-mode-stmt)
            (define lw (str-downcase raw-w))
            (cond
              [(string=? lw "is")
               (set! splash-expect-mode? #t)
               (push-out! "control" raw-w rline rcol)]
              [(and splash-expect-mode? (member lw '("once" "always" "guest")))
               (set! splash-expect-mode? #f)
               (push-out! "type" raw-w rline rcol)]
              [else
               (set! i (- (classify-general-word! i) 1))])
            (set! i (+ i 1))
            (outer (+ step 1))]
           [(eq? stmt-kind 'the-splash-target)
            (define lw (str-downcase raw-w))
            (cond
              [(and (not splash-after-is?) (string=? lw "is"))
               (set! splash-after-is? #t)
               (push-out! "control" raw-w rline rcol)
               (set! i (+ i 1))]
              [(and splash-after-is? (string=? lw "showing"))
               (set! splash-expect-mode? #t)
               (push-out! "control" raw-w rline rcol)
               (set! i (+ i 1))]
              [(and splash-expect-mode? (member lw '("once" "always" "guest")))
               (set! splash-expect-mode? #f)
               (push-out! "type" raw-w rline rcol)
               (set! i (+ i 1))]
              [else
               (set! i (classify-general-word! i))])
            (outer (+ step 1))]
           [(eq? stmt-kind 'the-splash-mode)
            (define lw (str-downcase raw-w))
            (cond
              [(and (not splash-expect-mode?) (string=? lw "is"))
               (set! splash-expect-mode? #t)
               (push-out! "control" raw-w rline rcol)
               (set! i (+ i 1))]
              [(and splash-expect-mode? (member lw '("once" "always" "guest")))
               (set! splash-expect-mode? #f)
               (push-out! "type" raw-w rline rcol)
               (set! i (+ i 1))]
              [else
               (set! i (classify-general-word! i))])
            (outer (+ step 1))]
           [(eq? stmt-kind 'slot-stmt)
            (define lw (str-downcase raw-w))
            (if (string=? lw "is")
                (push-out! "control" raw-w rline rcol)
                (push-out! "identifier" raw-w rline rcol))
            (set! i (+ i 1))
            (outer (+ step 1))]
           [(eq? stmt-kind 'include-stage)
            (define lw (str-downcase raw-w))
            (cond
              [(member lw '("at" "of"))
               (push-out! "control" raw-w rline rcol)
               (set! i (+ i 1))]
              [(member lw hl-exit-dirs-list)
               (push-out! "direction" raw-w rline rcol)
               (set! i (+ i 1))]
              [else
               (set! i (classify-general-word! i))])
            (outer (+ step 1))]
           [(eq? stmt-kind 'link-exit)
            (define lw (str-downcase raw-w))
            (cond
              [(member lw '("to" "of"))
               (push-out! "control" raw-w rline rcol)
               (set! i (+ i 1))]
              [(member lw hl-exit-dirs-list)
               (push-out! "direction" raw-w rline rcol)
               (set! i (+ i 1))]
              [else
               (set! i (classify-general-word! i))])
            (outer (+ step 1))]
           [(eq? stmt-kind 'transclude)
            (define lw (str-downcase raw-w))
            (cond
              [(member lw '("from" "sha256" "in"))
               (push-out! "control" raw-w rline rcol)
               (set! i (+ i 1))]
              [(member lw '("kinds" "room"))
               (push-out! "type" raw-w rline rcol)
               (set! i (+ i 1))]
              [else
               (set! i (classify-general-word! i))])
            (outer (+ step 1))]
           ;; Allow clause states
           [(eq? stmt-kind 'allow-roles)
            (define lw (str-downcase raw-w))
            (define n1 (next-nw i))
            (define lw1 (lw-at n1))
            (cond
              [(string=? lw "to")
               (push-out! "control" raw-w rline rcol)
               (set! stmt-kind 'allow-verbs)
               (set! allow-expect-verb? #t)
               (set! allow-after-comma? #f)]
              [(string=? lw "and")
               (push-out! "control" raw-w rline rcol)]
              [(and (string=? lw "super") (member lw1 '("admin" "admins")))
               (push-out! "type" raw-w rline rcol)
               (set! force-next-count 1)
               (set! force-next-cat "type")]
              [(member lw hl-role-words-list)
               (push-out! "type" raw-w rline rcol)]
              [else
               (push-out! "identifier" raw-w rline rcol)])
            (set! i (+ i 1))
            (outer (+ step 1))]
           [(eq? stmt-kind 'allow-verbs)
            (define lw (str-downcase raw-w))
            (cond
              [allow-expect-verb?
               (cond
                 [(and allow-after-comma? (string=? raw-w "and"))
                  (push-out! "control" raw-w rline rcol)
                  (set! allow-after-comma? #f)
                  (set! i (+ i 1))]
                 [(member lw hl-allow-verb-words-list)
                  (set! allow-expect-verb? #f)
                  (set! allow-after-comma? #f)
                  (when (member lw hl-allow-go-verbs-list)
                    (set! saw-allow-go? #t))
                  (push-out! "verb" raw-w rline rcol)
                  (set! i (+ i 1))]
                 [else
                  (set! allow-expect-verb? #f)
                  (set! allow-after-comma? #f)
                  (set! stmt-kind 'allow-targets)
                  (set! i (classify-general-word! i))])]
              [(and (string=? raw-w "and")
                    (let ([n1 (next-nw i)])
                      (and n1
                           (eq? (kind-at n1) 'WORD)
                           (member (lw-at n1) hl-allow-verb-words-list))))
               (push-out! "control" raw-w rline rcol)
               (set! allow-expect-verb? #t)
               (set! allow-after-comma? #f)
               (set! i (+ i 1))]
              [(and saw-allow-go? (string=? raw-w "to"))
               (push-out! "control" raw-w rline rcol)
               (set! stmt-kind 'allow-targets)
               (set! i (+ i 1))]
              [else
               (set! stmt-kind 'allow-targets)
               (set! i (classify-general-word! i))])
            (outer (+ step 1))]
           [(eq? stmt-kind 'allow-targets)
            (define lw (str-downcase raw-w))
            (cond
              [(member lw '("a" "an" "the" "and" "everything" "all" "anything"))
               (push-out! "control" raw-w rline rcol)
               (set! i (+ i 1))]
              [else
               (set! i (classify-general-word! i))])
            (outer (+ step 1))]
           ;; Understand clause
           [(eq? stmt-kind 'understand-pat)
            (define lw (str-downcase raw-w))
            (cond
              [(string=? lw "as")
               (push-out! "control" raw-w rline rcol)
               (set! stmt-kind 'understand-target)
               (set! expect-understand-verb? #t)
               (set! i (+ i 1))]
              [else
               (set! i (classify-general-word! i))])
            (outer (+ step 1))]
           [(eq? stmt-kind 'understand-target)
            (cond
              [(and expect-understand-verb? (understand-known-verb? raw-w))
               (set! expect-understand-verb? #f)
               (push-out! "verb" raw-w rline rcol)
               (set! i (+ i 1))]
              [else
               (set! expect-understand-verb? #f)
               (set! i (classify-general-word! i))])
            (outer (+ step 1))]
           ;; Rule header verb
           [(and (eq? stmt-kind 'rule-header) expect-rule-verb?)
            (define lw (str-downcase raw-w))
            (set! expect-rule-verb? #f)
            (set! rule-verb-was-go? (member lw '("going" "entering" "go" "enter")))
            (push-out! "verb" raw-w rline rcol)
            (set! i (+ i 1))
            (outer (+ step 1))]
           ;; To header phrase name
           [(eq? stmt-kind 'to-header)
            (define-values (plen pend) (longest-seq-match i to-phrase-map #f))
            (cond
              [(> plen 0)
               (emit-span-cat! i pend "verb")
               (set! i (+ pend 1))]
              [else
               (push-out! "verb" raw-w rline rcol)
               (set! i (+ i 1))])
            (outer (+ step 1))]
           ;; To parameters inside (...)
           [(eq? stmt-kind 'to-params)
            (cond
              [(is-active-param? raw-w)
               (push-out! "subject" raw-w rline rcol)]
              [else
               (push-out! "identifier" raw-w rline rcol)])
            (set! i (+ i 1))
            (outer (+ step 1))]
           ;; Effect head inside :, and, then, otherwise, else
           [(and (memq stmt-kind '(rule-body every-body to-body)) at-effect-head?)
            (set! at-effect-head? #f)
            (define lw (str-downcase raw-w))
            (cond
              [(member lw hl-effect-head-words-list)
               (when (string=? lw "teleport") (set! in-teleport? #t))
               (when (string=? lw "if") (set! in-if-cond? #t))
               (push-out! "control" raw-w rline rcol)
               (set! i (+ i 1))]
              [else
               (define-values (plen pend) (longest-seq-match i to-phrase-map #f))
               (if (> plen 0)
                   (begin
                     (emit-span-cat! i pend "verb")
                     (set! i (+ pend 1)))
                   (set! i (classify-general-word! i)))])
            (outer (+ step 1))]
           ;; Teleport clause keywords
           [in-teleport?
            (define lw (str-downcase raw-w))
            (cond
              [(member lw '("to" "world" "at"))
               (push-out! "control" raw-w rline rcol)
               (set! i (+ i 1))]
              [else
               (set! in-teleport? #f)
               (set! i (classify-general-word! i))])
            (outer (+ step 1))]
           [else
            (set! i (classify-general-word! i))
            (outer (+ step 1))])))))

  (safe-reverse acc))

(define (tokenize-lsl-source/includes src [include-fragments '()])
  (define input (if (string? src) src ""))
  (cond
    [(string=? input "") '()]
    [else
     (define vec (list->vector (lex-lsl-lossless-raw input)))
     (define next-nonws (hl-build-next-nonws vec))
     (define-values (stmts stmt-start-set) (hl-segment-raw-stmts vec next-nonws))
     (define-values (kind-seq-map subject-seq-map prop-syms flag-syms to-phrase-map to-body-params)
       (collect-lsl-highlight-symbols vec stmts include-fragments))
     (classify-lsl-highlight-tokens vec next-nonws stmt-start-set
                                    kind-seq-map subject-seq-map prop-syms flag-syms
                                    to-phrase-map to-body-params)]))
