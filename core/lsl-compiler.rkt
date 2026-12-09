#lang racket/base

;; Portable Runtime #lang lsl Lexer, Parser & IR Compiler.
;; Compiles #lang lsl source strings into core/world.rkt `world-spec` structs
;; using strictly racket/base so both Racket CS and RacketScript execute it cleanly.

(require "world.rkt"
         "design.rkt")

(provide
 (struct-out lsl-compile-error)
 (struct-out lsl-compile-result)
 (struct-out lsl-format-result)
 tokenize-lsl-source
 format-lsl-source
 compile-lsl-source)

(struct lsl-compile-error (line column message) #:transparent)
(struct lsl-compile-result (ok? spec errors) #:transparent)
(struct lsl-format-result (ok? text errors) #:transparent)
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

(struct rtok (kind text line col closed?) #:transparent)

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
  '("title" "subtitle" "intro" "default" "deploy" "template" "layout" "slot" "theme" "design" "companion" "map" "soundtrack" "status"
    "include" "understand" "every" "allow" "before" "after" "check" "instead" "carry" "report"))

(define hl-stmt-starters
  '("title" "subtitle" "intro" "default" "deploy" "template" "layout" "slot" "theme" "design" "companion" "map" "soundtrack" "status"
    "include" "understand" "every" "allow" "before" "after" "check" "instead" "carry" "report"
    "to" "a" "an" "the"))

(define hl-exit-dirs-list
  '("north" "south" "east" "west" "in" "out" "up" "down"
    "northeast" "northwest" "southeast" "southwest"))

(define hl-cardinal-diag-list
  '("north" "south" "east" "west" "northeast" "northwest" "southeast" "southwest"))

(define hl-prop-types-list
  '("text" "number" "boolean" "email" "url" "slug" "date" "markdown"))

(define hl-traits-list
  '("publishable" "versioned" "archivable"))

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

(define (collect-lsl-highlight-symbols vec stmts)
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
   '(description backdrop soundtrack route motif portable visual-prompt name title))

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
            (define entry (assoc inc-name stdlib-include-fragments))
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
         ;; 2-word visual prompt in property position
         [(and (string=? lw "visual") (string=? lw1 "prompt")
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
              [(and (member lw '("title" "intro" "subtitle" "theme" "soundtrack" "design" "template"))
                    (string=? lw1 "is"))
               (push-out! "control" raw-w rline rcol)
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
              [(and (string=? lw "include") (not (member lw1 '("is" "relates"))))
               (push-out! "control" raw-w rline rcol)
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
                  (set! force-next-cat "control")])
               (set! i (+ i 1))]
              [else
               (set! i (classify-general-word! i))])
            (outer (+ step 1))]
           [(eq? stmt-kind 'layout-stmt)
            (define lw (str-downcase raw-w))
            (if (member lw '("uses" "template"))
                (push-out! "control" raw-w rline rcol)
                (push-out! "identifier" raw-w rline rcol))
            (set! i (+ i 1))
            (outer (+ step 1))]
           [(eq? stmt-kind 'slot-stmt)
            (define lw (str-downcase raw-w))
            (if (string=? lw "is")
                (push-out! "control" raw-w rline rcol)
                (push-out! "identifier" raw-w rline rcol))
            (set! i (+ i 1))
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

(define (tokenize-lsl-source src)
  (define input (if (string? src) src ""))
  (cond
    [(string=? input "") '()]
    [else
     (define vec (list->vector (lex-lsl-lossless-raw input)))
     (define next-nonws (hl-build-next-nonws vec))
     (define-values (stmts stmt-start-set) (hl-segment-raw-stmts vec next-nonws))
     (define-values (kind-seq-map subject-seq-map prop-syms flag-syms to-phrase-map to-body-params)
       (collect-lsl-highlight-symbols vec stmts))
     (classify-lsl-highlight-tokens vec next-nonws stmt-start-set
                                    kind-seq-map subject-seq-map prop-syms flag-syms
                                    to-phrase-map to-body-params)]))

;; ---------------------------------------------------------------------------
;; Deterministic Compile-Time Standard Library Fragments (Zero Runtime IO)
;; ---------------------------------------------------------------------------

(define registered-builtin-templates
  '("corporate-shell" "corporate-shell.html"
    "corporate-page" "corporate-page.html"
    "wiki-handbook" "wiki-handbook.html"
    "handbook" "docs-handbook" "corporate" "custom"))

(define registered-slots
  '("main" "head-extra" "footer-extra"))

(define registered-builtin-layouts
  '("landing" "sidebar-toc" "sidebar" "directory-grid" "corporate-page" "handbook" ""))

(define stdlib-include-fragments
  (append
   (list
    (cons "wiki"
          (string-append
           "A WikiPage is a kind of content.\n"
           "A WikiPage has a text called title and a unique slug called slug and a markdown called body and a boolean called published.\n"
           "Carry out creating a WikiPage: create a WikiPage and say \"Added a new WikiPage to the archive.\".\n"
           "Carry out updating a WikiPage: record revision and say \"Saved new revision of [title of target].\".\n"
           "Carry out deleting a WikiPage: delete target and say \"Removed WikiPage from the archive.\".\n"))
    (cons "corporate-site"
          (string-append
           "A Page is a kind of content.\n"
           "A Page has a text called title and a unique slug called slug and a markdown called body and a boolean called published.\n"
           "Carry out creating a Page: create a Page and say \"Added a new Page.\".\n"
           "Carry out updating a Page: record revision and say \"Saved new revision of [title of target].\".\n"
           "Carry out deleting a Page: delete target and say \"Removed Page.\".\n"
           "A Service is a kind of content.\n"
           "A Service has a text called title and a unique slug called slug and a text called summary and a text called price-note and a boolean called published.\n"
           "Carry out creating a Service: create a Service and say \"Added a new Service.\".\n"
           "Carry out updating a Service: record revision and say \"Saved new revision of [title of target].\".\n"
           "Carry out deleting a Service: delete target and say \"Removed Service.\".\n"))
    (cons "blog"
          (string-append
           "A Post is a kind of content.\n"
           "A Post has a text called title and a unique slug called slug and a markdown called body and a date called published-on and a boolean called published.\n"
           "Carry out creating a Post: create a Post and say \"Published a new Post.\".\n"
           "Carry out updating a Post: record revision and say \"Saved new revision of [title of target].\".\n"
           "Carry out deleting a Post: delete target and say \"Removed Post.\".\n"))
    (cons "directory"
          (string-append
           "A Contact is a kind of person.\n"
           "A Contact has a text called name and a text called headline and a text called company and a text called website and a text called email.\n"
           "A WebPage is a kind of thing.\n"
           "A WebPage has a text called title and a text called url and a text called summary.\n"
           "Connection relates various Contacts to various Contacts.\n"
           "Carry out creating a Contact: create a Contact and say \"Added Contact to the directory.\".\n"
           "Carry out creating a WebPage: create a WebPage and say \"Indexed WebPage bookmark.\".\n"
           "Carry out deleting a Contact: delete target and say \"Removed Contact from the directory.\".\n"
           "Carry out deleting a WebPage: delete target and say \"Removed WebPage bookmark.\".\n"))
    (cons "adventure"
          (string-append
           "Default mode is \"adventure\".\n"
           "A KeyItem is a kind of thing.\n"
           "A KeyItem has a text called purpose.\n"
           "A Clue is a kind of thing.\n"
           "A Clue has a text called summary.\n"
           "Instead of using a KeyItem: set authenticated to true and say \"You use [name of target]. Access is now unlocked.\".\n"))
    (cons "auth"
          (string-append
           "The player starts not authenticated.\n"
           "To sign in: set authenticated to true and say \"Session authenticated.\".\n"
           "To sign out: set authenticated to false and say \"Signed out.\".\n"))
    (cons "passkey-auth"
          (string-append
           "The player starts not authenticated.\n"
           "To sign in: set authenticated to true and say \"Session authenticated.\".\n"
           "To sign out: set authenticated to false and say \"Signed out.\".\n"))
    (cons "crud"
          (string-append
           "To snapshot (item): record revision and say \"Saved revision of [name of item].\".\n"
           "To mark published (item): set item's published to true and record revision and say \"Published [name of item].\".\n"
           "To mark unpublished (item): set item's published to false and record revision and say \"Unpublished [name of item].\".\n"
           "To mark archived (item): set item's archived to true and record revision and say \"Archived [name of item].\".\n"))
    (cons "publishing"
          (string-append
           "A Post is a kind of content.\n"
           "A Post has a text called title and a unique slug called slug and a markdown called body and a boolean called published.\n"
           "A WikiPage is a kind of content.\n"
           "A WikiPage has a text called title and a unique slug called slug and a markdown called body and a boolean called published.\n")))
   design-include-fragments))

;; ---------------------------------------------------------------------------
;; Cursor & Recursive-Descent Parser
;; ---------------------------------------------------------------------------

(define (parse-tokens tokens add-err!)
  ;; Store remaining token list in a single-element vector cursor
  (define cur (vector tokens))
  (define seen-includes '())
  (define in-rule-expr? #f)
  (define in-rule-target? #f)
  (define in-clamp-target? #f)
  (define in-to-body? #f)
  (define to-param-syms '())

  (define (peek [offset 0])
    (let loop ([ts (vector-ref cur 0)] [n offset])
      (cond
        [(null? ts) #f]
        [(= n 0) (car ts)]
        [else (loop (cdr ts) (- n 1))])))

  (define (at-eof?)
    (null? (vector-ref cur 0)))

  (define (eof-loc)
    (define ts tokens)
    (define last-line 1)
    (define last-col 1)
    (run-iterative
     (lambda () (pair? ts))
     (lambda ()
       (let inner ([k 0])
         (when (and (< k 32) (pair? ts))
           (set! last-line (tok-line (car ts)))
           (set! last-col (tok-col (car ts)))
           (set! ts (cdr ts))
           (inner (+ k 1))))))
    (values last-line last-col))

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

  (define (peek-word? offset str)
    (define t (peek offset))
    (and t (eq? (tok-type t) 'WORD) (string=? (tok-val t) str)))

  (define (peek-word-ci? offset str)
    (define t (peek offset))
    (and t (eq? (tok-type t) 'WORD) (string=? (str-downcase (tok-val t)) (str-downcase str))))

  (define valid-exit-dirs
    '(north south east west in out up down northeast northwest southeast southwest))

  (define (token-exit-dir? t)
    (and t
         (or (eq? (tok-type t) 'CARDINAL)
             (and (eq? (tok-type t) 'WORD)
                  (memq (normalize-id (tok-val t)) valid-exit-dirs)))))

  (define (rule-stop-word? t)
    (and in-rule-expr?
         t
         (eq? (tok-type t) 'WORD)
         (let ([lw (str-downcase (tok-val t))])
           (or (string=? lw "or")
               (string=? lw "then")
               (string=? lw "otherwise")
               (string=? lw "else")))))

  (define (token-wordlike? t)
    (and t
         (memq (tok-type t) '(WORD))
         (not (rule-stop-word? t))))

  (define (token-prop-name? t)
    (and t (memq (tok-type t) '(WORD DESCRIPTION BACKDROP TYPE))))

  (define (prop-name-str t)
    (define v (tok-val t))
    (if (symbol? v) (symbol->string v) v))

  (define (to-param-token? t)
    (and t
         (not (memq (tok-type t)
                    '(STRING NUMBER BOOL DOT COMMA COLON LPAREN RPAREN TARGET TARGET_POS)))))

  (define (to-name-token? t)
    (and t
         (memq (tok-type t)
               '(WORD AND A AN THE TO IS NOT IN OUT ON AT FROM WITH BY OF CREATE DELETE))))

  (define (scan-phrase-names-in-tokens toks seen-inc)
    (define acc '())
    (define at-stmt-start? #t)
    (define ts toks)
    (run-iterative
     (lambda () (pair? ts))
     (lambda ()
       (let inner ([k 0])
         (when (and (< k 32) (pair? ts))
           (define t0 (car ts))
           (define t1 (and (pair? (cdr ts)) (cadr ts)))
           (define t2 (and t1 (pair? (cddr ts)) (caddr ts)))
           (cond
             [(eq? (tok-type t0) 'DOT)
              (set! at-stmt-start? #t)
              (set! ts (cdr ts))
              (inner (+ k 1))]
             [(and at-stmt-start?
                   (or (eq? (tok-type t0) 'TO)
                       (and (eq? (tok-type t0) 'WORD)
                            (string=? (str-downcase (tok-val t0)) "to")))
                   (not (and t1 (memq (tok-type t1) '(IS RELATES)))))
              (set! at-stmt-start? #f)
              (let loop-nm ([rest (cdr ts)] [nacc '()])
                (cond
                  [(and (pair? rest) (to-name-token? (car rest)))
                   (loop-nm (cdr rest) (cons (str-downcase (prop-name-str (car rest))) nacc))]
                  [else
                   (when (pair? nacc)
                     (set! acc (cons (reverse nacc) acc)))
                   (set! ts rest)]))
              (inner (+ k 1))]
             [(and at-stmt-start?
                   (eq? (tok-type t0) 'WORD)
                   (string=? (str-downcase (tok-val t0)) "include")
                   t1 (eq? (tok-type t1) 'STRING)
                   t2 (eq? (tok-type t2) 'DOT))
              (set! at-stmt-start? #f)
              (define inc-name (tok-val t1))
              (unless (member inc-name seen-inc)
                (define entry (assoc inc-name stdlib-include-fragments))
                (when entry
                  (define frag-toks (lex-lsl (cdr entry) (lambda (_l _c _m) (void))))
                  (when frag-toks
                    (set! acc (append (scan-phrase-names-in-tokens frag-toks (cons inc-name seen-inc)) acc)))))
              (set! ts (cdr ts))
              (inner (+ k 1))]
             [else
              (set! at-stmt-start? #f)
              (set! ts (cdr ts))
              (inner (+ k 1))])))))
    acc)

  (define known-to-phrase-seqs (scan-phrase-names-in-tokens tokens '()))

  (define (longest-known-phrase-len)
    (define best 0)
    (for-each
     (lambda (seq)
       (define slen (length seq))
       (when (> slen best)
         (define ok?
           (let loop ([ws seq] [idx 0])
             (cond
               [(null? ws) #t]
               [else
                (define tk (peek idx))
                (and tk
                     (to-name-token? tk)
                     (string=? (str-downcase (prop-name-str tk)) (car ws))
                     (loop (cdr ws) (+ idx 1)))])))
         (when ok?
           (set! best slen))))
     known-to-phrase-seqs)
    best)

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
         (if (and (token-wordlike? t)
                  (not (and in-rule-target?
                            (pair? acc)
                            (eq? (tok-type t) 'WORD)
                            (string=? (str-downcase (tok-val t)) "about")))
                  (not (and in-clamp-target?
                            (pair? acc)
                            (eq? (tok-type t) 'WORD)
                            (string=? (str-downcase (tok-val t)) "between"))))
             (loop (cons (tok-val (consume!)) acc))
             (reverse acc)))]))

  (define (parse-ref-name!)
    (cond
      [(and (in-to-param? (peek))
            (not (and (memq (tok-type (peek)) '(THE_CAP THE))
                      (token-wordlike? (peek 1)))))
       (list (prop-name-str (consume!)))]
      [else
       (when (or (peek-is? 'THE_CAP) (peek-is? 'THE))
         (consume!))
       (parse-name!)]))

  (define (parse-literal!)
    (define t (peek))
    (cond
      [(and t (memq (tok-type t) '(STRING NUMBER BOOL)))
       (consume!)
       (values (tok-val t) #t)]
      [else
       (fail-at t "Expected string, number, or boolean literal.")
       (values #f #f)]))

  (define (split-possessive-word w)
    (if (and (string? w)
             (> (string-length w) 2)
             (string=? (substring w (- (string-length w) 2)) "'s"))
        (substring w 0 (- (string-length w) 2))
        #f))

  (define (in-to-param? tok)
    (and in-to-body?
         tok
         (to-param-token? tok)
         (memq (normalize-id (prop-name-str tok)) to-param-syms)
         #t))

  (define (parse-to-param-literal!)
    (if (in-to-param? (peek))
        (values (list 'param-ref (normalize-id (tok-val (consume!)))) #t)
        (parse-literal!)))

  ;; Peek ahead across optional THE/THE_CAP and bounded WORD+ in O(N) pointer steps
  (define (token-after-ref-name [start-offset 0])
    (define ts0
      (let skip ([xs (vector-ref cur 0)] [n start-offset])
        (cond
          [(or (null? xs) (<= n 0)) xs]
          [else (skip (cdr xs) (- n 1))])))
    (define has-the?
      (and (pair? ts0)
           (or (eq? (tok-type (car ts0)) 'THE_CAP)
               (eq? (tok-type (car ts0)) 'THE))))
    (define ts1 (if has-the? (cdr ts0) ts0))
    (define off0 (if has-the? (+ start-offset 1) start-offset))
    (let loop ([xs ts1] [i off0] [words 0])
      (cond
        [(and (pair? xs) (token-wordlike? (car xs)) (< words 32))
         (loop (cdr xs) (+ i 1) (+ words 1))]
        [(> words 0) i]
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

  (define (parse-string-stmt! stmt-tag label [allowed-vals #f])
    (define st-tok (consume!))
    (and (expect! 'IS (string-append "Expected 'is' after '" label "'."))
         (let ([s (expect! 'STRING (string-append "Expected quoted string after '" label " is'."))])
           (and s
                (or (not allowed-vals)
                    (member (tok-val s) allowed-vals)
                    (fail-at s (string-append label " must be one of: " (str-join allowed-vals ", ") ".")))
                (expect! 'DOT (string-append "Expected '.' after " label " statement."))
                (list stmt-tag st-tok (tok-val s))))))

  (define (parse-two-word-string-stmt! stmt-tag label [allowed-vals #f])
    (define st-tok (consume!))
    (consume!)
    (and (expect! 'IS (string-append "Expected 'is' after '" label "'."))
         (let ([s (expect! 'STRING (string-append "Expected quoted string after '" label " is'."))])
           (and s
                (or (not allowed-vals)
                    (member (tok-val s) allowed-vals)
                    (fail-at s (string-append label " must be one of: " (str-join allowed-vals ", ") ".")))
                (expect! 'DOT (string-append "Expected '.' after " label " statement."))
                (list stmt-tag st-tok (tok-val s))))))

  (define (parse-status-shows!)
    (define st-tok (consume!))
    (consume!) ; shows
    (define k1 (parse-name!))
    (and k1
         (if (peek-is? 'AND)
             (begin
               (consume!)
               (let ([k2 (parse-name!)])
                 (and k2
                      (expect! 'DOT "Status shows supports at most two kinds and must end with '.'.")
                      (list 'status-shows-stmt st-tok (list k1 k2)))))
             (and (expect! 'DOT "Expected '.' after Status shows statement.")
                  (list 'status-shows-stmt st-tok (list k1))))))

  (define (parse-layout-stmt!)
    (define st-tok (consume!)) ; Layout
    (define ltok (expect! 'STRING "Expected quoted layout name after 'Layout'."))
    (and ltok
         (if (peek-word-ci? 0 "uses")
             (consume!)
             (fail-at (peek) "Expected 'uses' after layout name."))
         (begin
           (when (peek-word-ci? 0 "template")
             (consume!))
           (let ([ttok (expect! 'STRING "Expected quoted template name after 'uses'.")])
             (and ttok
                  (let ([lname (str-downcase (str-trim (tok-val ltok)))]
                        [tname (str-downcase (str-trim (tok-val ttok)))])
                    (and (or (not (string=? lname ""))
                             (fail-at ltok "Layout name cannot be empty."))
                         (or (member tname registered-builtin-templates)
                             (fail-at ttok
                                      (string-append "Unknown template \"" (tok-val ttok)
                                                     "\" (expected one of: "
                                                     (str-join registered-builtin-templates ", ")
                                                     ").")))
                         (expect! 'DOT "Expected '.' after Layout statement.")
                         (list 'layout-stmt st-tok lname tname))))))))

  (define (parse-slot-stmt!)
    (define st-tok (consume!)) ; Slot
    (define ntok (expect! 'STRING "Expected quoted slot name after 'Slot'."))
    (and ntok
         (let ([sname (str-downcase (str-trim (tok-val ntok)))])
           (and (or (member sname registered-slots)
                    (fail-at ntok
                             (string-append "Unknown slot \"" (tok-val ntok)
                                            "\" (expected one of: "
                                            (str-join registered-slots ", ")
                                            ").")))
                (expect! 'IS "Expected 'is' after slot name.")
                (let ([ctok (expect! 'STRING "Expected quoted HTML or text content after 'is'.")])
                  (and ctok
                       (expect! 'DOT "Expected '.' after Slot statement.")
                       (list 'slot-stmt st-tok sname (tok-val ctok))))))))

  (define (parse-include-stmt!)
    (define st-tok (consume!))
    (define str-tok (expect! 'STRING "Expected quoted library name after 'Include'."))
    (and str-tok
         (expect! 'DOT "Expected '.' after Include statement.")
         (let* ([inc-name (tok-val str-tok)]
                [entry (assoc inc-name stdlib-include-fragments)])
           (if (not entry)
               (fail-at str-tok
                        (string-append "Unknown Include library \""
                                       inc-name
                                       "\" (expected \"wiki\", \"corporate-site\", \"blog\", \"directory\", \"adventure\", \"auth\", \"passkey-auth\", \"crud\", \"publishing\", or \"design/<preset>\")."))
               (if (member inc-name seen-includes)
                   (list 'include-stmt st-tok inc-name '())
                   (let* ([_mark (set! seen-includes (cons inc-name seen-includes))]
                          [frag-tokens (lex-lsl (cdr entry) add-err!)]
                          [frag-ast (and frag-tokens (parse-tokens frag-tokens add-err!))])
                     (and frag-ast
                          (list 'include-stmt st-tok inc-name frag-ast))))))))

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

  (define (parse-trait-item! kwords)
    (define ttok (peek))
    (cond
      [(and ttok (eq? (tok-type ttok) 'WORD))
       (define lw (str-downcase (tok-val ttok)))
       (cond
         [(string=? lw "publishable") (consume!) 'publishable]
         [(string=? lw "versioned") (consume!) 'versioned]
         [(string=? lw "archivable") (consume!) 'archivable]
         [else
          (fail-at ttok
                   (string-append "Unknown trait '" (tok-val ttok) "' for kind '" (words->display kwords) "'."))])]
      [else
       (fail-at ttok "Expected trait name (publishable, versioned, archivable).")]))

  (define (parse-a-decl!)
    (define st-tok (consume!))
    (define kwords (parse-name!))
    (and kwords
         (cond
           [(peek-is? 'IS)
            (consume!)
            (if (or (peek-is? 'A) (peek-is? 'AN))
                (and (consume-indef!)
                     (expect! 'KIND "Expected 'kind' in kind declaration.")
                     (expect! 'OF "Expected 'of' after 'kind'.")
                     (let ([pwords (parse-name!)])
                       (and pwords
                            (expect! 'DOT "Expected '.' after kind declaration.")
                            (list 'kind-decl st-tok kwords pwords))))
                (let ([t0 (parse-trait-item! kwords)])
                  (and t0
                       (let loop-tr ([acc (list t0)])
                         (cond
                           [(peek-is? 'COMMA)
                            (consume!)
                            (when (peek-is? 'AND) (consume!))
                            (let ([tn (parse-trait-item! kwords)])
                              (and tn (loop-tr (cons tn acc))))]
                           [(peek-is? 'AND)
                            (consume!)
                            (let ([tn (parse-trait-item! kwords)])
                              (and tn (loop-tr (cons tn acc))))]
                           [(expect! 'DOT "Expected '.' after trait declaration.")
                            (list 'trait-decl st-tok kwords (reverse acc))]
                           [else #f])))))]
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
    (define pname
      (if (and (peek-word-ci? 0 "visual") (peek-word-ci? 1 "prompt"))
          (begin
            (consume!)
            (consume!)
            "visual-prompt")
          (prop-name-str (consume!))))
    (and (expect! 'OF "Expected 'of' in property assignment.")
         (let ([twords
                (cond
                  [(peek-is? 'PLAYER) (consume!) '("player")]
                  [(and (peek-is? 'THE) (peek-is? 'PLAYER 1)) (consume!) (consume!) '("player")]
                  [else (parse-ref-name!)])])
           (and twords
                (expect! 'IS "Expected 'is' before property value.")
                (let-values ([(val ok?) (parse-literal!)])
                  (and ok?
                       (expect! 'DOT "Expected '.' after property assignment.")
                       (list 'prop-assign-stmt st-tok pname twords val)))))))

  (define (parse-exit-hotspot-stmt!)
    (define st-tok (consume!)) ; THE_CAP
    (consume!)                 ; "exit"
    (define dtok (consume!))   ; direction token
    (define dir-sym (normalize-id (prop-name-str dtok)))
    (and (or (memq dir-sym valid-exit-dirs)
             (fail-at dtok (string-append "Unknown exit direction '" (prop-name-str dtok) "'.")))
         (expect! 'OF "Expected 'of' after exit direction.")
         (let ([rwords (parse-ref-name!)])
           (and rwords
                (expect! 'IS "Expected 'is' in exit hotspot.")
                (expect! 'AT "Expected 'at' in exit hotspot.")
                (let ([x (expect! 'NUMBER "Expected x coordinate.")])
                  (and x
                       (expect! 'COMMA "Expected ',' between x and y.")
                       (let ([y (expect! 'NUMBER "Expected y coordinate.")])
                         (and y
                              (expect! 'SIZE "Expected 'size' in exit hotspot.")
                              (let ([w (expect! 'NUMBER "Expected width number.")])
                                (and w
                                     (expect! 'BY "Expected 'by' between width and height.")
                                     (let ([h (expect! 'NUMBER "Expected height number.")])
                                       (and h
                                            (expect! 'DOT "Expected '.' after exit hotspot.")
                                            (list 'exit-hotspot-stmt st-tok dir-sym rwords
                                                  (tok-val x) (tok-val y)
                                                  (tok-val w) (tok-val h))))))))))))))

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
    (define kind-tok (consume!)) ; ROOM | SECTION
    (define is-section? (string=? (str-downcase (tok-val->str kind-tok)) "section"))
    (define route-val
      (if (peek-is? 'AT)
          (begin
            (consume!)
            (let ([rtok (expect! 'STRING "Expected route string after 'at'.")])
              (if rtok (tok-val rtok) #f)))
          ""))
    (define layout-val
      (cond
        [(not route-val) #f]
        [(or (peek-word-ci? 0 "using") (peek-is? 'WITH))
         (consume!)
         (when (peek-word-ci? 0 "layout") (consume!))
         (let ([ltok (peek)])
           (cond
             [(and ltok (memq (tok-type ltok) '(STRING WORD)))
              (consume!)
              (when (peek-word-ci? 0 "layout") (consume!))
              (str-downcase (str-trim (if (eq? (tok-type ltok) 'STRING)
                                          (tok-val ltok)
                                          (tok-val->str ltok))))]
             [else
              (fail-at ltok "Expected layout name after 'using'.")]))]
        [else ""]))
    (and route-val
         layout-val
         (expect! 'DOT (if is-section?
                           "Expected '.' after section declaration."
                           "Expected '.' after room declaration."))
         (list 'room-decl st-tok subj-words (if (string=? route-val "") #f route-val) layout-val is-section?)))

  (define (parse-deploy-stmt!)
    (define st-tok (consume!)) ; Deploy
    (cond
      [(not (peek-word-ci? 0 "as"))
       (fail-at (peek) "Expected 'as' after 'Deploy'.")]
      [else
       (consume!)
       (define surface-tok (peek))
       (define surface-raw
         (and surface-tok
              (memq (tok-type surface-tok) '(WORD STRING))
              (str-downcase (str-trim (if (eq? (tok-type surface-tok) 'STRING)
                                          (tok-val surface-tok)
                                          (tok-val->str surface-tok))))))
       (define surface
         (cond
           [(not surface-raw)
            (fail-at surface-tok "Expected 'web', 'game', or 'hybrid' after 'Deploy as'.")]
           [(or (string=? surface-raw "web") (string=? surface-raw "web-only"))
            (consume!)
            (when (peek-word-ci? 0 "only") (consume!))
            "web"]
           [(or (string=? surface-raw "game") (string=? surface-raw "game-only"))
            (consume!)
            (when (peek-word-ci? 0 "only") (consume!))
            "game"]
           [(string=? surface-raw "hybrid")
            (consume!)
            (when (peek-word-ci? 0 "only") (consume!))
            "hybrid"]
           [else
            (fail-at surface-tok
                     (string-append "Unknown deploy surface \"" surface-raw
                                    "\" (expected \"web\", \"game\", or \"hybrid\")."))]))
       (define design-canon
         (cond
           [(not surface) 'err]
           [(or (peek-is? 'WITH) (peek-word-ci? 0 "using"))
            (consume!)
            (when (or (peek-word-ci? 0 "design") (peek-word-ci? 0 "layout"))
              (consume!))
            (define dtok (peek))
            (define raw-d
              (and dtok
                   (memq (tok-type dtok) '(STRING WORD))
                   (str-trim (if (eq? (tok-type dtok) 'STRING)
                                 (tok-val dtok)
                                 (tok-val->str dtok)))))
            (cond
              [(not raw-d)
               (fail-at dtok "Expected design preset string after 'with design'.")]
              [else
               (consume!)
               (define canon (canonical-design-key raw-d))
               (if canon
                   canon
                   (begin
                     (fail-at dtok
                              (string-append "Unknown Design preset \"" raw-d
                                             "\" (expected one of: "
                                             (str-join canonical-design-keys ", ")
                                             ")."))
                     'err))])]
           [else #f]))
       (and surface
            (not (eq? design-canon 'err))
            (expect! 'DOT "Expected '.' after Deploy statement.")
            (list 'deploy-stmt st-tok surface design-canon))]))

  (define (parse-room-exit-subj-first st-tok subj-words)
    (define ctok (consume!)) ; exit dir token
    (define dir-sym (if (symbol? (tok-val ctok)) (tok-val ctok) (normalize-id (prop-name-str ctok))))
    (and (expect! 'OF "Expected 'of' after direction.")
         (let ([dst-words (parse-ref-name!)])
           (and dst-words
                (expect! 'DOT "Expected '.' after room exit.")
                (list 'room-exit-stmt st-tok subj-words dir-sym dst-words #f)))))

  (define (parse-room-exit-dir-first!)
    (define ctok (consume!)) ; exit dir token
    (define dir-sym (if (symbol? (tok-val ctok)) (tok-val ctok) (normalize-id (prop-name-str ctok))))
    (and (expect! 'OF "Expected 'of' after direction.")
         (let ([base-words (parse-ref-name!)])
           (and base-words
                (expect! 'IS "Expected 'is' in directional exit.")
                (let ([target-words (parse-ref-name!)])
                  (and target-words
                       (expect! 'DOT "Expected '.' after room exit.")
                       (list 'room-exit-stmt ctok base-words dir-sym target-words #t)))))))

  (define (parse-prop-init!)
    (cond
      [(and (peek-word-ci? 0 "visual") (peek-word-ci? 1 "prompt"))
       (consume!)
       (consume!)
       (when (peek-is? 'IS) (consume!))
       (let-values ([(val ok?) (parse-literal!)])
         (and ok? (cons "visual-prompt" val)))]
      [else
       (define ktok (peek))
       (cond
         [(not (token-prop-name? ktok))
          (fail-at ktok "Expected property name after 'with' or 'and'.")]
         [else
          (consume!)
          (when (peek-is? 'IS) (consume!))
          (let-values ([(val ok?) (parse-literal!)])
            (and ok? (cons (prop-name-str ktok) val)))])]))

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

  (define (parse-num-operand!)
    (cond
      [(peek-is? 'NUMBER)
       (tok-val (consume!))]
      [(and (peek-is? 'TARGET_POS) (token-prop-name? (peek 1)))
       (consume!)
       (let ([ptok (consume!)])
         (list 'prop-ref (prop-name-str ptok)))]
      [(and (token-prop-name? (peek 0)) (peek-is? 'OF 1) (peek-is? 'TARGET 2))
       (let ([ptok (consume!)])
         (consume!)
         (consume!)
         (list 'prop-ref (prop-name-str ptok)))]
      [(and (peek-is? 'THE 0) (peek-word-ci? 1 "player's") (token-prop-name? (peek 2)))
       (consume!)
       (consume!)
       (let ([ftok (consume!)])
         (list 'flag-ref (prop-name-str ftok)))]
      [(and (peek-word-ci? 0 "player's") (token-prop-name? (peek 1)))
       (consume!)
       (let ([ftok (consume!)])
         (list 'flag-ref (prop-name-str ftok)))]
      [(and (peek-is? 'WORD)
            (split-possessive-word (tok-val (peek 0)))
            (token-prop-name? (peek 1)))
       (let* ([otok (consume!)]
              [owner-str (split-possessive-word (tok-val otok))]
              [ptok (consume!)])
         (list 'thing-prop-ref-raw (list owner-str) (prop-name-str ptok)))]
      [(in-to-param? (peek))
       (list 'param-ref (normalize-id (tok-val (consume!))))]
      [else
       (fail-at (peek) "Expected number or 'target's <prop>' operand.")]))

  (define (parse-cmp-rhs!)
    (cond
      [(and (peek-is? 'GREATER) (peek-is? 'THAN 1))
       (consume!)
       (consume!)
       (let ([rhs (parse-num-operand!)])
         (values 'gt rhs (and rhs #t)))]
      [(and (peek-is? 'LESS) (peek-is? 'THAN 1))
       (consume!)
       (consume!)
       (let ([rhs (parse-num-operand!)])
         (values 'lt rhs (and rhs #t)))]
      [(and (peek-is? 'AT) (peek-word-ci? 1 "least"))
       (consume!)
       (consume!)
       (let ([rhs (parse-num-operand!)])
         (values 'gte rhs (and rhs #t)))]
      [(and (peek-is? 'AT) (peek-word-ci? 1 "most"))
       (consume!)
       (consume!)
       (let ([rhs (parse-num-operand!)])
         (values 'lte rhs (and rhs #t)))]
      [else
       (let-values ([(val ok?) (parse-to-param-literal!)])
         (values 'eq val ok?))]))

  (define (parse-prop-cond-after-name! pname)
    (and (expect! 'IS "Expected 'is' after target's property.")
         (let ([neg? (if (peek-is? 'NOT) (begin (consume!) #t) #f)])
           (let-values ([(op rhs ok?) (parse-cmp-rhs!)])
             (and ok?
                  (let ([node
                         (cond
                           [(eq? op 'gt) (list 'cond-prop-gt pname rhs)]
                           [(eq? op 'lt) (list 'cond-prop-lt pname rhs)]
                           [(eq? op 'gte) (list 'cond-prop-gte pname rhs)]
                           [(eq? op 'lte) (list 'cond-prop-lte pname rhs)]
                           [else (list 'cond-prop-is pname rhs)])])
                    (if neg? (list 'cond-not node) node)))))))

  (define (parse-thing-prop-cond-after-name! owner-str pname)
    (and (expect! 'IS "Expected 'is' after property.")
         (let ([neg? (if (peek-is? 'NOT) (begin (consume!) #t) #f)])
           (let-values ([(op rhs ok?) (parse-cmp-rhs!)])
             (and ok?
                  (let ([node (list 'cond-thing-prop owner-str pname op rhs)])
                    (if neg? (list 'cond-not node) node)))))))

  (define (parse-cond-atom!)
    (cond
      [(peek-is? 'TARGET_POS)
       (consume!)
       (let ([ftok (peek)])
         (if (not (token-prop-name? ftok))
             (fail-at ftok "Expected property name after target's.")
             (begin
               (consume!)
               (parse-prop-cond-after-name! (prop-name-str ftok)))))]
      [(and (peek-is? 'WORD)
            (split-possessive-word (tok-val (peek 0)))
            (not (string=? (str-downcase (tok-val (peek 0))) "player's"))
            (token-prop-name? (peek 1)))
       (let* ([otok (consume!)]
              [owner-str (split-possessive-word (tok-val otok))]
              [ptok (consume!)])
         (parse-thing-prop-cond-after-name! owner-str (prop-name-str ptok)))]
      [(and (token-prop-name? (peek 0)) (peek-is? 'OF 1) (peek-is? 'TARGET 2))
       (let ([ftok (consume!)])
         (consume!) ; OF
         (consume!) ; TARGET
         (parse-prop-cond-after-name! (prop-name-str ftok)))]
      [(and (peek-is? 'THE 0)
            (not (peek-word-ci? 1 "player's"))
            (token-prop-name? (peek 1))
            (peek-is? 'OF 2)
            (peek-is? 'TARGET 3))
       (consume!) ; THE
       (let ([ftok (consume!)])
         (consume!) ; OF
         (consume!) ; TARGET
         (parse-prop-cond-after-name! (prop-name-str ftok)))]
      [(peek-is? 'TARGET)
       (consume!)
       (and (expect! 'IS "Expected 'is' after 'target'.")
            (let ([neg? (if (peek-is? 'NOT) (begin (consume!) #t) #f)])
              (and (expect! 'OWNED "Expected 'owned' after 'target is [not]'.")
                   (list 'cond-target-owned neg?))))]
      [(and (peek-word-ci? 0 "count") (peek-is? 'OF 1))
       (define ctok (consume!))
       (consume!) ; OF
       (let ([kwords (parse-name!)])
         (and kwords
              (let ([scope
                     (cond
                       [(and (peek-is? 'IN 0) (peek-word-ci? 1 "inventory"))
                        (consume!)
                        (consume!)
                        'inventory]
                       [(peek-is? 'IN 0)
                        (consume!)
                        (let ([rw (parse-ref-name!)])
                          (and rw (list 'room rw)))]
                       [else 'world])])
                (and scope
                     (expect! 'IS "Expected 'is' in count condition.")
                     (let ([neg? (if (peek-is? 'NOT) (begin (consume!) #t) #f)])
                       (let-values ([(op rhs ok?) (parse-cmp-rhs!)])
                         (and ok?
                              (or (not (eq? op 'eq))
                                  (number? rhs)
                                  (fail-at (peek) "Count comparison requires a number."))
                              (let ([node (list 'cond-count-kind ctok kwords scope op rhs)])
                                (if neg? (list 'cond-not node) node)))))))))]
      [(or (and (peek-is? 'THE 0) (peek-word-ci? 1 "player's"))
           (peek-word-ci? 0 "player's"))
       (when (peek-is? 'THE) (consume!))
       (consume!) ; player's
       (let ([ftok (peek)])
         (if (not (token-prop-name? ftok))
             (fail-at ftok "Expected flag name after \"player's\".")
             (begin
               (consume!)
               (and (expect! 'IS "Expected 'is' after player's flag.")
                    (let ([neg? (if (peek-is? 'NOT) (begin (consume!) #t) #f)]
                          [fname (prop-name-str ftok)])
                      (let-values ([(op rhs ok?) (parse-cmp-rhs!)])
                        (and ok?
                             (let ([node (if (eq? op 'eq)
                                             (list 'cond-flag-is fname rhs)
                                             (list 'cond-flag-cmp op fname rhs))])
                               (if neg? (list 'cond-not node) node)))))))))]
      [(or (and (peek-is? 'THE 0) (peek-is? 'PLAYER 1))
           (peek-is? 'PLAYER 0))
       (when (peek-is? 'THE) (consume!))
       (consume!) ; PLAYER
       (cond
         [(or (peek-is? 'HAS) (peek-word-ci? 0 "carries"))
          (consume!)
          (let ([tw (parse-ref-name!)])
            (and tw (list 'cond-carrying #f tw)))]
         [else
          (and (expect! 'IS "Expected 'is', 'has', or 'carries' after 'player' in condition.")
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
                    (fail-at (peek) "Expected condition after 'player is'.")])))] )]
      [else
       (define after-idx (token-after-ref-name 0))
       (cond
         [(and after-idx (peek-is? 'IS after-idx))
          (define st-tok (peek))
          (define ref-words (parse-ref-name!))
          (and ref-words
               (expect! 'IS "Expected 'is' in condition.")
               (let ([neg? (if (peek-is? 'NOT) (begin (consume!) #t) #f)])
                 (cond
                   [(peek-is? 'IN)
                    (consume!)
                    (let ([rw (parse-ref-name!)])
                      (and rw (list 'cond-thing-in st-tok neg? ref-words rw)))]
                   [(null? (cdr ref-words))
                    (let-values ([(op rhs ok?) (parse-cmp-rhs!)])
                      (and ok?
                           (let ([node (if (eq? op 'eq)
                                           (list 'cond-flag-is (car ref-words) rhs)
                                           (list 'cond-flag-cmp op (car ref-words) rhs))])
                             (if neg? (list 'cond-not node) node))))]
                   [else
                    (fail-at (peek) "Expected 'in <room>' after reference in condition.")])))]
         [else
          (fail-at (peek) "Expected condition expression.")])]))

  (define (parse-cond-and!)
    (define a0 (parse-cond-atom!))
    (and a0
         (let loop ([acc (list a0)])
           (if (peek-is? 'AND)
               (begin
                 (consume!)
                 (let ([an (parse-cond-atom!)])
                   (and an (loop (cons an acc)))))
               (if (null? (cdr acc))
                   (car acc)
                   (cons 'cond-and (reverse acc)))))))

  (define (parse-cond-expr!)
    (define prev in-rule-expr?)
    (set! in-rule-expr? #t)
    (define res
      (let ([c0 (parse-cond-and!)])
        (and c0
             (let loop ([acc (list c0)])
               (if (peek-word-ci? 0 "or")
                   (begin
                     (consume!)
                     (let ([cn (parse-cond-and!)])
                       (and cn (loop (cons cn acc)))))
                   (if (null? (cdr acc))
                       (car acc)
                       (cons 'cond-or (reverse acc))))))))
    (set! in-rule-expr? prev)
    res)

  (define (parse-arith-target!)
    (cond
      [(or (and (peek-is? 'THE 0) (peek-word-ci? 1 "player's"))
           (peek-word-ci? 0 "player's"))
       (when (peek-is? 'THE) (consume!))
       (consume!)
       (let ([ftok (peek)])
         (if (token-prop-name? ftok)
             (begin (consume!) (values 'flag (prop-name-str ftok) #f #t))
             (begin (fail-at ftok "Expected flag name after \"player's\".")
                    (values #f #f #f #f))))]
      [(and (peek-is? 'TARGET_POS) (token-prop-name? (peek 1)))
       (consume!)
       (let ([ptok (consume!)])
         (values 'prop (prop-name-str ptok) 'target #t))]
      [(and (peek-is? 'WORD)
            (split-possessive-word (tok-val (peek 0)))
            (token-prop-name? (peek 1)))
       (let* ([otok (consume!)]
              [owner-str (split-possessive-word (tok-val otok))]
              [ptok (consume!)])
         (if (string=? (str-downcase owner-str) "player")
             (values 'flag (prop-name-str ptok) #f #t)
             (values 'prop (prop-name-str ptok) (list owner-str) #t)))]
      [else
       (let ([ftok (peek)])
         (if (not (token-prop-name? ftok))
             (begin (fail-at ftok "Expected flag or property name.")
                    (values #f #f #f #f))
             (begin
               (consume!)
               (if (peek-is? 'OF)
                   (begin
                     (consume!)
                     (if (peek-is? 'TARGET)
                         (begin (consume!) (values 'prop (prop-name-str ftok) 'target #t))
                         (let ([rw (parse-ref-name!)])
                           (if rw
                               (values 'prop (prop-name-str ftok) rw #t)
                               (values #f #f #f #f)))))
                   (values 'flag (prop-name-str ftok) #f #t)))))]))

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
         (cond
           [(and (peek-is? 'TARGET_POS) (token-prop-name? (peek 1)))
            (consume!)
            (let ([ptok (consume!)])
              (and (expect! 'TO "Expected 'to' in 'set target's <prop> to ...'.")
                   (let-values ([(val ok?) (parse-to-param-literal!)])
                     (and ok? (list 'eff-set-prop (prop-name-str ptok) val t)))))]
           [(and (peek-is? 'WORD)
                 (split-possessive-word (tok-val ftok))
                 (token-prop-name? (peek 1)))
            (consume!)
            (let ([owner-str (split-possessive-word (tok-val ftok))]
                  [ptok (consume!)])
              (and (expect! 'TO "Expected 'to' in 'set <owner>'s <prop> to ...'.")
                   (let-values ([(val ok?) (parse-to-param-literal!)])
                     (and ok?
                          (if (string=? (str-downcase owner-str) "player")
                              (list 'eff-set (prop-name-str ptok) val t)
                              (list 'eff-set-thing-prop (prop-name-str ptok) (list owner-str) val t))))))]
           [(token-prop-name? ftok)
            (consume!)
            (cond
              [(and (peek-is? 'OF) (peek-is? 'TARGET 1))
               (consume!)
               (consume!)
               (and (expect! 'TO "Expected 'to' in 'set <prop> of target to ...'.")
                    (let-values ([(val ok?) (parse-to-param-literal!)])
                      (and ok? (list 'eff-set-prop (prop-name-str ftok) val t))))]
              [(peek-is? 'OF)
               (consume!)
               (let ([rw (parse-ref-name!)])
                 (and rw
                      (expect! 'TO "Expected 'to' in 'set <prop> of <thing> to ...'.")
                      (let-values ([(val ok?) (parse-to-param-literal!)])
                        (and ok? (list 'eff-set-thing-prop (prop-name-str ftok) rw val t)))))]
              [else
               (and (expect! 'TO "Expected 'to' in set effect.")
                    (let-values ([(val ok?) (parse-to-param-literal!)])
                      (and ok? (list 'eff-set (prop-name-str ftok) val t))))])]
           [else
            (fail-at ftok "Expected field or flag name after 'set'.")]))]
      [(eq? (tok-type t) 'RELATE)
       (consume!)
       (let ([subj (cond
                     [(peek-is? 'TARGET) (consume!) 'target]
                     [(in-to-param? (peek)) (list (tok-val (consume!)))]
                     [else (fail-at (peek) "Expected 'target' after 'relate'.")])])
         (and subj
              (expect! 'TO "Expected 'to' after 'relate target'.")
              (let ([other-words (parse-ref-name!)])
                (and other-words
                     (expect! 'VIA "Expected 'via' in relate effect.")
                     (let ([rel-words (parse-ref-name!)])
                       (and rel-words
                            (if (eq? subj 'target)
                                (list 'eff-relate other-words rel-words t)
                                (list 'eff-relate-ref subj other-words rel-words t))))))))]
      [(eq? (tok-type t) 'UNRELATE)
       (consume!)
       (let ([subj (cond
                     [(peek-is? 'TARGET) (consume!) 'target]
                     [(in-to-param? (peek)) (list (tok-val (consume!)))]
                     [else (fail-at (peek) "Expected 'target' after 'unrelate'.")])])
         (and subj
              (expect! 'FROM "Expected 'from' after 'unrelate target'.")
              (let ([other-words (parse-ref-name!)])
                (and other-words
                     (expect! 'VIA "Expected 'via' in unrelate effect.")
                     (let ([rel-words (parse-ref-name!)])
                       (and rel-words
                            (if (eq? subj 'target)
                                (list 'eff-unrelate other-words rel-words t)
                                (list 'eff-unrelate-ref subj other-words rel-words t))))))))]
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
       (cond
         [(peek-is? 'TARGET)
          (consume!)
          (list 'eff-delete t)]
         [(in-to-param? (peek))
          (list 'eff-delete-ref (list (tok-val (consume!))) t)]
         [else
          (fail-at (peek) "Expected 'target' after 'delete'.")])]
      [(peek-word-ci? 0 "teleport")
       (consume!)
       (and (expect! 'TO "Expected 'to' after 'teleport'.")
            (if (peek-word-ci? 0 "world")
                (consume!)
                (fail-at (peek) "Expected 'world' after 'teleport to'."))
            (let ([wtok (expect! 'STRING "Expected quoted world ID after 'teleport to world'.")])
              (and wtok
                   (let ([wid (str-trim (tok-val wtok))])
                     (and (or (not (string=? wid ""))
                              (fail-at wtok "Teleport target world ID cannot be empty."))
                          (if (peek-is? 'AT)
                              (begin
                                (consume!)
                                (let ([rtok (expect! 'STRING "Expected quoted room route after 'at'.")])
                                  (and rtok
                                       (let ([route (str-trim (tok-val rtok))])
                                         (and (or (not (string=? route ""))
                                                  (fail-at rtok "Teleport target room route cannot be empty."))
                                              (list 'eff-teleport wid route t))))))
                              (list 'eff-teleport wid "" t)))))))]
      [(peek-word-ci? 0 "open")
       (consume!)
       (and (if (peek-word-ci? 0 "screen")
                (consume!)
                (fail-at (peek) "Expected 'screen' after 'open'."))
            (let ([ttok (expect! 'STRING "Expected quoted screen tab name (form, datasheet, modern, vintage, vault, publish, self-host, admin, media) after 'open screen'.")])
              (and ttok
                   (let ([tab (str-downcase (str-trim (tok-val ttok)))])
                     (and (or (member tab '("form" "datasheet" "modern" "vintage" "vault" "publish" "self-host" "admin" "media"))
                              (fail-at ttok "open screen tab must be one of: form, datasheet, modern, vintage, vault, publish, self-host, admin, media."))
                          (let* ([mode-str
                                  (if (and (peek-is? 'WITH) (peek-word-ci? 1 "mode"))
                                      (begin
                                        (consume!)
                                        (consume!)
                                        (let ([mtok (expect! 'STRING "Expected quoted mode string after 'with mode'.")])
                                          (and mtok (str-downcase (str-trim (tok-val mtok))))))
                                      "")]
                                 [ok-mode? (string? mode-str)]
                                 [kind-words
                                  (and ok-mode?
                                       (if (peek-word-ci? 0 "for")
                                           (begin
                                             (consume!)
                                             (when (or (peek-is? 'A) (peek-is? 'AN))
                                               (consume!))
                                             (parse-name!))
                                           'none))])
                            (and ok-mode? kind-words
                                 (list 'eff-open-screen tab mode-str (if (eq? kind-words 'none) #f kind-words) t))))))))]
      [(or (peek-word-ci? 0 "increase") (peek-word-ci? 0 "decrease"))
       (define inc? (peek-word-ci? 0 "increase"))
       (consume!)
       (let-values ([(kind-tag fname target-ref ok?) (parse-arith-target!)])
         (and ok?
              (expect! 'BY (string-append "Expected 'by' in '" (if inc? "increase" "decrease") "' effect."))
              (let ([delta (parse-num-operand!)])
                (and delta
                     (let ([bound
                            (cond
                              [(and inc? (peek-word-ci? 0 "up") (peek-is? 'TO 1))
                               (consume!)
                               (consume!)
                               (parse-num-operand!)]
                              [(and (not inc?) (peek-word-ci? 0 "down") (peek-is? 'TO 1))
                               (consume!)
                               (consume!)
                               (parse-num-operand!)]
                              [else 'none])])
                       (and bound
                            (let ([final-bound (if (eq? bound 'none) #f bound)])
                              (if (eq? kind-tag 'flag)
                                  (list (if inc? 'eff-inc-flag 'eff-dec-flag) fname delta final-bound t)
                                  (list (if inc? 'eff-inc-prop 'eff-dec-prop) target-ref fname delta final-bound t)))))))))]
      [(peek-word-ci? 0 "clamp")
       (consume!)
       (let-values ([(kind-tag fname target-ref ok?)
                     (let ([prev-clamp in-clamp-target?])
                       (set! in-clamp-target? #t)
                       (let-values ([(kt fn tr ok) (parse-arith-target!)])
                         (set! in-clamp-target? prev-clamp)
                         (values kt fn tr ok)))])
         (and ok?
              (if (peek-word-ci? 0 "between")
                  (consume!)
                  (fail-at (peek) "Expected 'between' in 'clamp' effect."))
              (let ([lo (parse-num-operand!)])
                (and lo
                     (expect! 'AND "Expected 'and' in 'clamp ... between <min> and <max>'.")
                     (let ([hi (parse-num-operand!)])
                       (and hi
                            (if (eq? kind-tag 'flag)
                                (list 'eff-clamp-flag fname lo hi t)
                                (list 'eff-clamp-prop target-ref fname lo hi t))))))))]
      [(peek-word-ci? 0 "roll")
       (consume!)
       (let ([ftok (peek)])
         (if (not (token-prop-name? ftok))
             (fail-at ftok "Expected flag name after 'roll'.")
             (begin
               (consume!)
               (and (expect! 'FROM "Expected 'from' in 'roll <flag> from <min> to <max>'.")
                    (let ([min-tok (expect! 'NUMBER "Expected minimum integer after 'from'.")])
                      (and min-tok
                           (expect! 'TO "Expected 'to' in 'roll <flag> from <min> to <max>'.")
                           (let ([max-tok (expect! 'NUMBER "Expected maximum integer after 'to'.")])
                             (and max-tok
                                  (let ([min-v (tok-val min-tok)]
                                        [max-v (tok-val max-tok)])
                                    (and (or (and (integer? min-v) (integer? max-v))
                                             (fail-at min-tok "'roll' bounds must be integers."))
                                         (or (<= min-v max-v)
                                             (fail-at max-tok "'roll' minimum bound cannot exceed maximum."))
                                         (list 'eff-roll (prop-name-str ftok)
                                               (inexact->exact min-v)
                                               (inexact->exact max-v)
                                               t)))))))))))]
      [(peek-word-ci? 0 "move")
       (consume!)
       (cond
         [(or (peek-is? 'PLAYER) (and (peek-is? 'THE) (peek-is? 'PLAYER 1)))
          (when (peek-is? 'THE) (consume!))
          (consume!)
          (and (expect! 'TO "Expected 'to' after 'move player'.")
               (let ([rw (parse-ref-name!)])
                 (and rw (list 'eff-move-player rw t))))]
         [else
          (let ([subj (if (peek-is? 'TARGET)
                          (begin (consume!) 'target)
                          (parse-ref-name!))])
            (and subj
                 (expect! 'TO "Expected 'to' in 'move' effect.")
                 (cond
                   [(or (peek-is? 'PLAYER) (and (peek-is? 'THE) (peek-is? 'PLAYER 1)))
                    (when (peek-is? 'THE) (consume!))
                    (consume!)
                    (list 'eff-move-thing subj 'inventory #f t)]
                   [(or (peek-word-ci? 0 "inventory") (and (peek-is? 'THE) (peek-word-ci? 1 "inventory")))
                    (when (peek-is? 'THE) (consume!))
                    (consume!)
                    (list 'eff-move-thing subj 'inventory #f t)]
                   [else
                    (let ([rw (parse-ref-name!)])
                      (and rw (list 'eff-move-thing subj 'room rw t)))])))])]
      [(or (peek-word-ci? 0 "remove") (peek-word-ci? 0 "consume"))
       (consume!)
       (let ([subj (if (peek-is? 'TARGET)
                       (begin (consume!) 'target)
                       (parse-ref-name!))])
         (and subj (list 'eff-move-thing subj 'nowhere #f t)))]
      [(peek-word-ci? 0 "if")
       (consume!)
       (let ([cond-node (parse-cond-expr!)])
         (and cond-node
              (if (peek-word-ci? 0 "then")
                  (consume!)
                  (fail-at (peek) "Expected 'then' in 'if <cond> then <effect>'."))
              (let ([then-eff (parse-single-effect!)])
                (and then-eff
                     (if (or (peek-word-ci? 0 "otherwise") (peek-word-ci? 0 "else"))
                         (begin
                           (consume!)
                           (let ([else-eff (parse-single-effect!)])
                             (and else-eff (list 'eff-if cond-node then-eff else-eff t))))
                         (list 'eff-if cond-node then-eff #f t))))))]
      [(or (eq? (tok-type t) 'WORD)
           (and (to-name-token? t) (> (longest-known-phrase-len) 0)))
       (define k-prefix (longest-known-phrase-len))
       (define init-acc
         (if (> k-prefix 0)
             (let loop-p ([n k-prefix] [pacc '()])
               (if (<= n 0)
                   pacc
                   (loop-p (- n 1) (cons (consume!) pacc))))
             (list (consume!))))
       (let loop-call ([acc init-acc] [paren-depth 0])
         (define nxt (peek))
         (cond
           [(or (not nxt)
                (eq? (tok-type nxt) 'DOT)
                (and (= paren-depth 0)
                     (or (eq? (tok-type nxt) 'AND)
                         (and (eq? (tok-type nxt) 'WORD)
                              (let ([lw (str-downcase (tok-val nxt))])
                                (or (string=? lw "otherwise")
                                    (string=? lw "else")))))))
            (list 'eff-call-raw t (reverse acc))]
           [else
            (define nt (tok-type nxt))
            (define next-depth
              (cond
                [(eq? nt 'LPAREN) (+ paren-depth 1)]
                [(and (eq? nt 'RPAREN) (> paren-depth 0)) (- paren-depth 1)]
                [else paren-depth]))
            (loop-call (cons (consume!) acc) next-depth)]))]
      [else
       (fail-at t "Expected rule effect (refuse, say, set, relate, unrelate, record revision, create, delete, teleport, increase, decrease, clamp, roll, move, remove, if).")]))

  (define (parse-effect-list!)
    (define prev in-rule-expr?)
    (set! in-rule-expr? #t)
    (define res
      (let ([e0 (parse-single-effect!)])
        (and e0
             (let loop ([acc (list e0)])
               (cond
                 [(peek-is? 'AND)
                  (consume!)
                  (let ([en (parse-single-effect!)])
                    (and en (loop (cons en acc))))]
                 [(expect! 'DOT "Expected '.' at end of rule.")
                  (reverse acc)]
                 [else #f])))))
    (set! in-rule-expr? prev)
    res)

  (define (peek-rule-prep?)
    (or (peek-is? 'ON)
        (peek-is? 'TO)
        (peek-is? 'WITH)
        (peek-is? 'AT)
        (peek-is? 'FROM)
        (peek-is? 'IN)
        (peek-word-ci? 0 "about")))

  (define (parse-rule-target-spec!)
    (cond
      [(or (peek-is? 'A) (peek-is? 'AN))
       (consume!)
       (let ([kn (parse-name!)])
         (and kn (list 'indef-name kn)))]
      [else
       (let ([rn (parse-ref-name!)])
         (and rn (list 'ref-name rn)))]))

  (define (parse-rule-stmt!)
    (define ptok (consume!))
    (define ptype (tok-type ptok))
    (define base-phase
      (let ([lw (if (eq? ptype 'WORD) (str-downcase (tok-val ptok)) "")])
        (cond
          [(or (eq? ptype 'BEFORE) (string=? lw "before")) 'before]
          [(or (eq? ptype 'AFTER) (string=? lw "after")) 'after]
          [(or (eq? ptype 'CHECK) (string=? lw "check")) 'check]
          [(or (eq? ptype 'INSTEAD) (string=? lw "instead"))
           (when (or (peek-is? 'OF) (peek-word-ci? 0 "of")) (consume!))
           'instead]
          [(or (eq? ptype 'CARRY) (string=? lw "carry"))
           (if (or (peek-is? 'OUT) (peek-word-ci? 0 "out"))
               (begin (consume!) 'carry-out)
               (fail-at (peek) "Expected 'out' after 'Carry'."))]
          [(or (eq? ptype 'REPORT) (string=? lw "report")) 'report]
          [else #f])))
    (and base-phase
         (let ([vtok (expect! 'WORD "Expected action verb after rule phase.")])
           (and vtok
                (let* ([verb-raw (tok-val vtok)]
                       [verb-norm (normalize-verb-gerund verb-raw)]
                       [phase
                        (cond
                          [(and (eq? base-phase 'before) (eq? verb-norm 'render)) 'before-render]
                          [(and (eq? base-phase 'after) (eq? verb-norm 'save)) 'after-save]
                          [(eq? base-phase 'after)
                           (fail-at vtok "After rules only support 'After saving ...'.")]
                          [else base-phase])])
                  (and phase
                       (let ()
                         (define action-target
                           (let ([prev-t in-rule-target?])
                             (set! in-rule-target? #t)
                             (define res
                               (cond
                                 [(or (peek-is? 'WHEN) (peek-is? 'COLON)) 'any]
                                 [(peek-is? 'CARDINAL) (list 'cardinal (tok-val (consume!)))]
                                 [(peek-is? 'TO)
                                  (consume!)
                                  (parse-rule-target-spec!)]
                                 [else
                                  (parse-rule-target-spec!)]))
                             (set! in-rule-target? prev-t)
                             res))
                         (define indirect-target
                           (cond
                             [(not action-target) 'err]
                             [(and (not (eq? action-target 'any)) (peek-rule-prep?))
                              (consume!)
                              (or (parse-rule-target-spec!) 'err)]
                             [else #f]))
                         (and action-target
                              (not (eq? indirect-target 'err))
                              (let ([cond-atoms
                                     (if (peek-is? 'WHEN)
                                         (begin
                                           (consume!)
                                           (let ([ce (parse-cond-expr!)])
                                             (and ce (list ce))))
                                         '())])
                                (and cond-atoms
                                     (expect! 'COLON "Expected ':' before rule effects.")
                                     (let ([effects (parse-effect-list!)])
                                       (and effects
                                            (list 'rule-stmt ptok phase verb-raw action-target cond-atoms effects indirect-target)))))))))))))

  (define (parse-every-turn-stmt!)
    (define ptok (consume!)) ; Every
    (consume!)               ; turn
    (define cond-atoms
      (if (peek-is? 'WHEN)
          (begin
            (consume!)
            (let ([ce (parse-cond-expr!)])
              (and ce (list ce))))
          '()))
    (and cond-atoms
         (expect! 'COLON "Expected ':' after Every turn condition.")
         (let ([effects (parse-effect-list!)])
           (and effects
                (list 'rule-stmt ptok 'every-turn '* 'any cond-atoms effects #f)))))

  (define (parse-understand-stmt!)
    (define st-tok (consume!)) ; Understand
    (define ptok (expect! 'STRING "Expected quoted phrase pattern after 'Understand'."))
    (and ptok
         (let ([pat (str-trim (tok-val ptok))])
           (and (or (not (string=? pat ""))
                    (fail-at ptok "Understand phrase pattern cannot be empty."))
                (if (peek-word-ci? 0 "as")
                    (consume!)
                    (fail-at (peek) "Expected 'as' after Understand phrase pattern."))
                (cond
                  [(and (peek-is? 'WORD) (understand-known-verb? (tok-val (peek))))
                   (define vtok (consume!))
                   (define vraw (tok-val vtok))
                   (define direct-raw
                     (let ([prev-t in-rule-target?])
                       (set! in-rule-target? #t)
                       (define res
                         (cond
                           [(peek-is? 'DOT) 'none]
                           [(peek-is? 'CARDINAL) (list 'cardinal (tok-val (consume!)))]
                           [(peek-is? 'TO)
                            (consume!)
                            (parse-rule-target-spec!)]
                           [else
                            (parse-rule-target-spec!)]))
                       (set! in-rule-target? prev-t)
                       res))
                   (define indirect-raw
                     (cond
                       [(not direct-raw) 'err]
                       [(and (not (eq? direct-raw 'none)) (peek-rule-prep?))
                        (consume!)
                        (or (parse-rule-target-spec!) 'err)]
                       [else #f]))
                   (and direct-raw
                        (not (eq? indirect-raw 'err))
                        (expect! 'DOT "Expected '.' after Understand rule.")
                        (list 'understand-stmt st-tok pat vraw
                              (if (eq? direct-raw 'none) #f direct-raw)
                              indirect-raw))]
                  [else
                   (define rn (parse-ref-name!))
                   (and rn
                        (expect! 'DOT "Expected '.' after Understand rule.")
                        (list 'understand-stmt st-tok pat #f (list 'ref-name rn) #f))])))))

  (define (allow-role-symbol rtok)
    (and rtok
         (eq? (tok-type rtok) 'WORD)
         (let ([lw (str-downcase (tok-val rtok))])
           (cond
             [(member lw '("anyone" "everyone" "public" "guest" "guests" "anonymous")) 'anyone]
             [(member lw '("users" "user" "authenticated" "member" "members")) 'users]
             [(member lw '("owners" "owner" "author" "authors" "creator" "creators")) 'owners]
             [(member lw '("editors" "editor")) 'editors]
             [(member lw '("admins" "admin" "administrator" "administrators")) 'admins]
             [(member lw '("super-admins" "super-admin" "super_admins" "super_admin" "superadmins" "superadmin")) 'super-admins]
             [else #f]))))

  (define (parse-allow-role!)
    (define rtok (peek))
    (cond
      [(and (peek-word-ci? 0 "super")
            (or (peek-word-ci? 1 "admin") (peek-word-ci? 1 "admins")))
       (consume!)
       (consume!)
       'super-admins]
      [(allow-role-symbol rtok)
       => (lambda (sym) (consume!) sym)]
      [else
       (fail-at rtok
                (if rtok
                    (string-append "Unknown role '" (tok-val->str rtok) "' in Allow policy.")
                    "Expected role in Allow policy."))]))

  (define (allow-verb-symbols vtok)
    (and vtok
         (memq (tok-type vtok) '(WORD CREATE DELETE))
         (let ([lw (str-downcase (tok-val vtok))])
           (cond
             [(or (string=? lw "read") (string=? lw "reading")) '(look examine search)]
             [(or (string=? lw "write") (string=? lw "writing")) '(create update)]
             [(or (string=? lw "manage") (string=? lw "managing")) '(create update delete)]
             [(or (string=? lw "look") (string=? lw "looking")
                  (string=? lw "list") (string=? lw "listing")) '(look)]
             [(or (string=? lw "examine") (string=? lw "examining")
                  (string=? lw "view") (string=? lw "viewing")
                  (string=? lw "inspect") (string=? lw "inspecting")) '(examine)]
             [(or (string=? lw "search") (string=? lw "searching")) '(search)]
             [(or (string=? lw "create") (string=? lw "creating")) '(create)]
             [(or (string=? lw "update") (string=? lw "updating")
                  (string=? lw "edit") (string=? lw "editing")) '(update)]
             [(or (string=? lw "delete") (string=? lw "deleting")
                  (string=? lw "remove") (string=? lw "removing")) '(delete)]
             [(or (string=? lw "go") (string=? lw "going")
                  (string=? lw "enter") (string=? lw "entering")
                  (string=? lw "visit") (string=? lw "visiting")
                  (string=? lw "travel") (string=? lw "traveling") (string=? lw "travelling")) '(go)]
             [(or (string=? lw "use") (string=? lw "using")) '(use)]
             [(or (string=? lw "take") (string=? lw "taking")) '(take)]
             [(or (string=? lw "drop") (string=? lw "dropping")) '(drop)]
             [(or (string=? lw "talk") (string=? lw "talking")) '(talk)]
             [(or (string=? lw "order") (string=? lw "ordering")) '(order)]
             [(or (string=? lw "publish") (string=? lw "publishing")) '(publish)]
             [(or (string=? lw "unpublish") (string=? lw "unpublishing")) '(unpublish)]
             [(or (string=? lw "archive") (string=? lw "archiving")) '(archive)]
             [else #f]))))

  (define (parse-allow-target!)
    (when (or (peek-is? 'A) (peek-is? 'AN) (peek-is? 'THE))
      (consume!))
    (cond
      [(or (peek-word-ci? 0 "everything")
           (peek-word-ci? 0 "all")
           (peek-word-ci? 0 "anything"))
       (consume!)
       'any-target]
      [else
       (define ttok (peek))
       (define ws (parse-name!))
       (and ws (cons ttok ws))]))

  (define (parse-allow-stmt!)
    (define st-tok (consume!)) ; Allow
    (define r0 (parse-allow-role!))
    (and r0
         (let loop-roles ([racc (list r0)])
           (cond
             [(peek-is? 'COMMA)
              (consume!)
              (when (peek-is? 'AND) (consume!))
              (define rn (parse-allow-role!))
              (and rn (loop-roles (cons rn racc)))]
             [(peek-is? 'AND)
              (consume!)
              (define rn (parse-allow-role!))
              (and rn (loop-roles (cons rn racc)))]
             [(expect! 'TO "Expected 'to' after role list in Allow policy.")
              (define vtok0 (peek))
              (define vs0 (allow-verb-symbols vtok0))
              (if (not vs0)
                  (fail-at vtok0
                           (if vtok0
                               (string-append "Unknown verb '" (tok-val->str vtok0) "' in Allow policy.")
                               "Expected verb after 'to' in Allow policy."))
                  (begin
                    (consume!)
                    (let loop-verbs ([vacc vs0])
                      (cond
                        [(peek-is? 'COMMA)
                         (consume!)
                         (when (peek-is? 'AND) (consume!))
                         (let* ([vt (peek)]
                                [vs (allow-verb-symbols vt)])
                           (if (not vs)
                               (fail-at vt
                                        (if vt
                                            (string-append "Unknown verb '" (tok-val->str vt) "' in Allow policy.")
                                            "Expected verb in Allow policy."))
                               (begin
                                 (consume!)
                                 (loop-verbs (append vacc vs)))))]
                        [(and (peek-is? 'AND) (allow-verb-symbols (peek 1)))
                         (consume!)
                         (let* ([vt (peek)]
                                [vs (allow-verb-symbols vt)])
                           (consume!)
                           (loop-verbs (append vacc vs)))]
                        [else
                         (when (and (memq 'go vacc) (peek-is? 'TO))
                           (consume!))
                         (define t0 (parse-allow-target!))
                         (and t0
                              (let loop-targets ([tacc (list t0)])
                                (cond
                                  [(peek-is? 'COMMA)
                                   (consume!)
                                   (when (peek-is? 'AND) (consume!))
                                   (define tn (parse-allow-target!))
                                   (and tn (loop-targets (cons tn tacc)))]
                                  [(peek-is? 'AND)
                                   (consume!)
                                   (define tn (parse-allow-target!))
                                   (and tn (loop-targets (cons tn tacc)))]
                                  [(expect! 'DOT "Expected '.' after Allow policy.")
                                   (list 'allow-stmt st-tok (reverse racc) vacc (reverse tacc))]
                                  [else #f])))]))))]
             [else #f]))))

  (define (parse-to-decl!)
    (define st-tok (consume!)) ; To / to
    (define name-words
      (let loop-nm ([acc '()])
        (define t (peek))
        (if (to-name-token? t)
            (loop-nm (cons (prop-name-str (consume!)) acc))
            (reverse acc))))
    (if (null? name-words)
        (fail-at (peek) "Expected phrase name after 'To'.")
        (let ([params
               (if (peek-is? 'LPAREN)
                   (begin
                     (consume!)
                     (if (peek-is? 'RPAREN)
                         (begin (consume!) '())
                         (let loop-p ([acc '()])
                           (define ptok (peek))
                           (if (not (to-param-token? ptok))
                               (fail-at ptok "Expected parameter name in 'To' phrase.")
                               (begin
                                 (consume!)
                                 (let* ([pstr (prop-name-str ptok)]
                                        [psym (normalize-id pstr)])
                                   (if (memq psym acc)
                                       (fail-at ptok
                                                (string-append "Duplicate parameter '" pstr "' in 'To' phrase."))
                                       (let ([next-acc (cons psym acc)])
                                         (cond
                                           [(peek-is? 'COMMA)
                                            (consume!)
                                            (loop-p next-acc)]
                                           [(expect! 'RPAREN "Expected ')' after 'To' phrase parameters.")
                                            (reverse next-acc)]
                                           [else #f])))))))))
                   '())])
          (and params
               (expect! 'COLON "Expected ':' before 'To' phrase effects.")
               (let ([prev-in-to in-to-body?]
                     [prev-params to-param-syms])
                 (set! in-to-body? #t)
                 (set! to-param-syms params)
                 (define body-effects (parse-effect-list!))
                 (set! in-to-body? prev-in-to)
                 (set! to-param-syms prev-params)
                 (and body-effects
                      (list 'to-decl st-tok name-words params body-effects)))))))

  (define (parse-next-stmt!)
    (define t0 (peek))
    (cond
      [(not t0) #f]
      [(or (eq? (tok-type t0) 'TITLE)
           (and (peek-word-ci? 0 "title")
                (peek-is? 'IS 1)
                (not (peek-is? 'A 2))
                (not (peek-is? 'AN 2))
                (not (peek-is? 'CARDINAL 2))))
       (parse-title-stmt!)]
      [(or (eq? (tok-type t0) 'INTRO)
           (and (peek-word-ci? 0 "intro")
                (peek-is? 'IS 1)
                (not (peek-is? 'A 2))
                (not (peek-is? 'AN 2))
                (not (peek-is? 'CARDINAL 2))))
       (parse-intro-stmt!)]
      [(and (peek-word-ci? 0 "subtitle")
            (peek-is? 'IS 1)
            (not (peek-is? 'A 2))
            (not (peek-is? 'AN 2))
            (not (peek-is? 'CARDINAL 2)))
       (parse-string-stmt! 'subtitle-stmt "Subtitle")]
      [(and (peek-word-ci? 0 "default") (peek-word-ci? 1 "mode"))
       (parse-two-word-string-stmt! 'default-mode-stmt "Default mode" '("adventure" "browse"))]
      [(and (peek-word-ci? 0 "default") (peek-word-ci? 1 "scope"))
       (parse-two-word-string-stmt! 'default-scope-stmt "Default scope" '("room" "all"))]
      [(and (peek-word-ci? 0 "theme")
            (peek-is? 'IS 1)
            (not (peek-is? 'A 2))
            (not (peek-is? 'AN 2))
            (not (peek-is? 'CARDINAL 2)))
       (parse-string-stmt! 'theme-stmt "Theme" '("sci" "noir" "parchment" "editorial"))]
      [(and (peek-word-ci? 0 "map") (peek-word-ci? 1 "title"))
       (parse-two-word-string-stmt! 'map-title-stmt "Map title")]
      [(and (peek-word-ci? 0 "soundtrack")
            (peek-is? 'IS 1)
            (not (peek-is? 'A 2))
            (not (peek-is? 'AN 2))
            (not (peek-is? 'CARDINAL 2)))
       (parse-string-stmt! 'soundtrack-stmt "Soundtrack")]
      [(and (peek-word-ci? 0 "design")
            (peek-is? 'IS 1)
            (not (peek-is? 'A 2))
            (not (peek-is? 'AN 2))
            (not (peek-is? 'CARDINAL 2)))
       (let ([parsed (parse-string-stmt! 'design-stmt "Design")])
         (and parsed
              (let* ([st-tok (list-ref parsed 1)]
                     [raw-d (list-ref parsed 2)]
                     [canon (canonical-design-key raw-d)])
                (if canon
                    (list 'design-stmt st-tok canon)
                    (fail-at st-tok
                             (string-append "Unknown Design preset \"" raw-d
                                            "\" (expected one of: "
                                            (str-join canonical-design-keys ", ")
                                            ")."))))))]
      [(and (peek-word-ci? 0 "template")
            (peek-is? 'IS 1)
            (not (peek-is? 'A 2))
            (not (peek-is? 'AN 2))
            (not (peek-is? 'CARDINAL 2)))
       (let ([parsed (parse-string-stmt! 'template-stmt "Template")])
         (and parsed
              (let* ([st-tok (list-ref parsed 1)]
                     [raw-t (list-ref parsed 2)]
                     [norm-t (str-downcase (str-trim raw-t))])
                (if (member norm-t registered-builtin-templates)
                    (list 'template-stmt st-tok norm-t)
                    (fail-at st-tok
                             (string-append "Unknown template \"" raw-t
                                            "\" (expected one of: "
                                            (str-join registered-builtin-templates ", ")
                                            ")."))))))]
      [(and (peek-word-ci? 0 "layout")
            (not (peek-is? 'IS 1))
            (not (peek-is? 'RELATES 1))
            (or (peek-is? 'STRING 1) (peek-word-ci? 1 "uses")))
       (parse-layout-stmt!)]
      [(and (peek-word-ci? 0 "slot")
            (not (peek-is? 'IS 1))
            (not (peek-is? 'RELATES 1))
            (or (peek-is? 'STRING 1) (peek-is? 'IS 2)))
       (parse-slot-stmt!)]
      [(and (peek-word-ci? 0 "deploy") (peek-word-ci? 1 "as"))
       (parse-deploy-stmt!)]
      [(and (peek-word-ci? 0 "companion") (peek-word-ci? 1 "prompt"))
       (parse-two-word-string-stmt! 'companion-prompt-stmt "Companion prompt")]
      [(and (peek-word-ci? 0 "status") (peek-word-ci? 1 "shows"))
       (parse-status-shows!)]
      [(and (peek-word-ci? 0 "include")
            (not (peek-is? 'IS 1))
            (not (peek-is? 'RELATES 1)))
       (parse-include-stmt!)]
      [(and (peek-word-ci? 0 "Understand")
            (not (peek-is? 'IS 1))
            (not (peek-is? 'RELATES 1)))
       (parse-understand-stmt!)]
      [(and (peek-word-ci? 0 "Every")
            (peek-word-ci? 1 "turn")
            (or (peek-is? 'WHEN 2) (peek-is? 'COLON 2)))
       (parse-every-turn-stmt!)]
      [(and (peek-word-ci? 0 "allow")
            (not (peek-is? 'IS 1))
            (not (peek-is? 'RELATES 1)))
       (parse-allow-stmt!)]
      [(and (or (peek-is? 'TO 0) (peek-word-ci? 0 "to"))
            (not (peek-is? 'IS 1))
            (not (peek-is? 'RELATES 1)))
       (parse-to-decl!)]
      [(or (memq (tok-type t0) '(BEFORE AFTER CHECK INSTEAD CARRY REPORT))
           (and (eq? (tok-type t0) 'WORD)
                (member (str-downcase (tok-val t0)) '("before" "after" "check" "instead" "report"))
                (not (peek-is? 'IS 1))
                (not (peek-is? 'RELATES 1)))
           (and (peek-word-ci? 0 "carry")
                (or (peek-is? 'OUT 1) (peek-word-ci? 1 "out"))))
       (parse-rule-stmt!)]
      [(memq (tok-type t0) '(A_CAP AN_CAP A AN)) (parse-a-decl!)]
      [(or (eq? (tok-type t0) 'CARDINAL)
           (and (token-exit-dir? t0) (peek-is? 'OF 1)))
       (parse-room-exit-dir-first!)]
      [(and (memq (tok-type t0) '(THE_CAP THE))
            (peek-is? 'PLAYER 1)
            (peek-is? 'STARTS 2))
       (parse-player-start!)]
      [(and (memq (tok-type t0) '(THE_CAP THE))
            (peek-is? 'HOTSPOT 1)
            (peek-is? 'OF 2))
       (parse-hotspot-stmt!)]
      [(and (memq (tok-type t0) '(THE_CAP THE))
            (peek-word-ci? 1 "exit")
            (or (peek-is? 'CARDINAL 2) (peek-is? 'IN 2) (peek-is? 'OUT 2) (peek-is? 'WORD 2))
            (peek-is? 'OF 3))
       (parse-exit-hotspot-stmt!)]
      [(and (memq (tok-type t0) '(THE_CAP THE))
            (peek-word-ci? 1 "visual")
            (peek-word-ci? 2 "prompt")
            (peek-is? 'OF 3))
       (parse-prop-assign!)]
      [(and (memq (tok-type t0) '(THE_CAP THE))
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
                 [(or (peek-is? 'CARDINAL)
                      (and (token-exit-dir? (peek)) (peek-is? 'OF 1)))
                  (parse-room-exit-subj-first st-tok subj)]
                 [(and (or (peek-is? 'A) (peek-is? 'AN))
                       (or (peek-is? 'ROOM 1) (peek-word-ci? 1 "section")))
                  (parse-room-decl-after-is st-tok subj)]
                 [(or (peek-is? 'A) (peek-is? 'AN))
                  (parse-thing-decl-after-is st-tok subj)]
                 [else
                  (fail-at (peek) "Expected 'a <kind>', 'a room', or cardinal direction after 'is'.")]))]
         [else
          (fail-at (peek after-idx) "Expected 'is' or 'relates' in statement.")])]))

  (define acc '())
  (define failed? #f)
  (run-iterative
   (lambda () (and (not failed?) (not (at-eof?))))
   (lambda ()
     (let inner ([k 0])
       (when (and (< k 16) (not failed?) (not (at-eof?)))
         (define st (parse-next-stmt!))
         (if st
             (begin
               (set! acc (cons st acc))
               (inner (+ k 1)))
             (set! failed? #t))))))
  (if failed? #f (safe-reverse acc)))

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

(define (merge-kind-prop-defs existing new-props)
  (define (replace-or-append acc pd)
    (define pname (prop-def-name pd))
    (define found? #f)
    (define updated
      (map (lambda (cur)
             (if (eq? (prop-def-name cur) pname)
                 (begin (set! found? #t) pd)
                 cur))
           acc))
    (if found? updated (append updated (list pd))))
  (let loop ([ps new-props] [acc existing])
    (if (null? ps)
        acc
        (loop (cdr ps) (replace-or-append acc (car ps))))))

(define (merge-kind-prop-defs/defaults existing new-props [has-in-chain? #f])
  (let loop ([ps new-props] [acc existing])
    (if (null? ps)
        acc
        (let* ([pd (car ps)]
               [pname (prop-def-name pd)]
               [exists? (or (ormap (lambda (cur) (eq? (prop-def-name cur) pname)) acc)
                            (and has-in-chain? (has-in-chain? pname)))])
          (loop (cdr ps)
                (if exists? acc (append acc (list pd))))))))

(define (compile-ast stmts add-err!)
  (define title-val "")
  (define intro-val "")
  (define subtitle-val "")
  (define default-mode-val "adventure")
  (define default-scope-val #f)
  (define theme-val "sci")
  (define map-title-val "")
  (define soundtrack-val "")
  (define design-val "")
  (define companion-prompt-val "")
  (define deploy-surface-val "hybrid")
  (define template-val "")
  (define slot-overrides-val (hash))
  (define layout-bindings-val (hash))
  (define status-kinds-raw #f)
  (define user-set-subtitle? #f)
  (define user-set-default-mode? #f)
  (define user-set-default-scope? #f)
  (define user-set-theme? #f)
  (define user-set-map-title? #f)
  (define user-set-soundtrack? #f)
  (define user-set-design? #f)
  (define user-set-companion-prompt? #f)
  (define user-set-deploy-surface? #f)
  (define user-set-template? #f)
  (define user-set-status-kinds? #f)
  (define seen-includes '())
  (define kinds-hash (hasheq))
  (define kind-order-rev '())
  (define kind-props-hash (hasheq))
  (define relations-raw-rev '())
  (define rooms-hash (hasheq))
  (define room-order-rev '())
  (define exits-raw-rev '())
  (define things-hash (hasheq))
  (define thing-order-rev '())
  (define prop-assigns-raw-rev '())
  (define hotspots-raw-rev '())
  (define exit-hotspots-raw-rev '())
  (define initial-room #f)
  (define initial-flags (hasheq))
  (define user-rules-raw-rev '())
  (define include-rules-raw-rev '())
  (define user-understand-raw-rev '())
  (define include-understand-raw-rev '())
  (define trait-decls-raw-rev '())
  (define allow-stmts-raw-rev '())
  (define include-to-decls-raw-rev '())
  (define user-to-decls-raw-rev '())

  (define (fail-tok t msg)
    (if t
        (add-err! (tok-line t) (tok-col t) msg)
        (add-err! 1 1 msg))
    #f)

  (define (reg-kind! kname parent st-tok)
    (unless (hash-has-key? kinds-hash kname)
      (set! kind-order-rev (cons kname kind-order-rev)))
    (set! kinds-hash (hash-set kinds-hash kname (cons parent st-tok))))

  ;; Built-in root kinds
  (reg-kind! 'thing #f #f)
  (reg-kind! 'content 'thing #f)
  (reg-kind! 'person 'thing #f)
  (reg-kind! 'scenery 'thing #f)
  (reg-kind! 'map 'thing #f)

  ;; Pass 1: Apply Include stdlib fragments as baseline defaults first, then user statements
  ;; (preserving user has-decl modifiers and world properties regardless of statement order).
  (define (walk-includes! stmt-list)
    (define cur stmt-list)
    (run-iterative
     (lambda () (pair? cur))
     (lambda ()
       (let inner ([k 0])
         (when (and (< k 16) (pair? cur))
           (define stmt (car cur))
           (set! cur (cdr cur))
           (when (eq? (car stmt) 'include-stmt)
             (define inc-name (list-ref stmt 2))
             (define frag-stmts (list-ref stmt 3))
             (unless (member inc-name seen-includes)
               (set! seen-includes (cons inc-name seen-includes))
               (walk-includes! frag-stmts)
               (walk-stmts! frag-stmts #t)))
           (inner (+ k 1)))))))

  (define (walk-stmts! stmt-list in-include?)
    (define cur stmt-list)
    (run-iterative
     (lambda () (pair? cur))
     (lambda ()
       (let inner ([k 0])
         (when (and (< k 16) (pair? cur))
           (define stmt (car cur))
           (set! cur (cdr cur))
           (define tag (car stmt))
           (cond
             [(eq? tag 'include-stmt) (void)]
             [(eq? tag 'title-stmt)
              (set! title-val (list-ref stmt 2))]
             [(eq? tag 'intro-stmt)
              (set! intro-val (list-ref stmt 2))]
             [(eq? tag 'subtitle-stmt)
              (when (or (not in-include?) (not user-set-subtitle?))
                (set! subtitle-val (list-ref stmt 2))
                (unless in-include? (set! user-set-subtitle? #t)))]
             [(eq? tag 'default-mode-stmt)
              (when (or (not in-include?) (not user-set-default-mode?))
                (set! default-mode-val (list-ref stmt 2))
                (unless in-include? (set! user-set-default-mode? #t)))]
             [(eq? tag 'default-scope-stmt)
              (when (or (not in-include?) (not user-set-default-scope?))
                (set! default-scope-val (list-ref stmt 2))
                (unless in-include? (set! user-set-default-scope? #t)))]
             [(eq? tag 'theme-stmt)
              (when (or (not in-include?) (not user-set-theme?))
                (set! theme-val (list-ref stmt 2))
                (unless in-include? (set! user-set-theme? #t)))]
             [(eq? tag 'map-title-stmt)
              (when (or (not in-include?) (not user-set-map-title?))
                (set! map-title-val (list-ref stmt 2))
                (unless in-include? (set! user-set-map-title? #t)))]
             [(eq? tag 'soundtrack-stmt)
              (when (or (not in-include?) (not user-set-soundtrack?))
                (set! soundtrack-val (list-ref stmt 2))
                (unless in-include? (set! user-set-soundtrack? #t)))]
             [(eq? tag 'design-stmt)
              (when (or (not in-include?) (not user-set-design?))
                (set! design-val (list-ref stmt 2))
                (unless in-include? (set! user-set-design? #t)))]
             [(eq? tag 'companion-prompt-stmt)
              (when (or (not in-include?) (not user-set-companion-prompt?))
                (set! companion-prompt-val (list-ref stmt 2))
                (unless in-include? (set! user-set-companion-prompt? #t)))]
             [(eq? tag 'template-stmt)
              (when (or (not in-include?) (not user-set-template?))
                (set! template-val (list-ref stmt 2))
                (unless in-include? (set! user-set-template? #t)))]
             [(eq? tag 'layout-stmt)
              (define lname (list-ref stmt 2))
              (define tname (list-ref stmt 3))
              (when (or (not in-include?) (not (hash-has-key? layout-bindings-val lname)))
                (set! layout-bindings-val (hash-set layout-bindings-val lname tname)))]
             [(eq? tag 'slot-stmt)
              (define sname (list-ref stmt 2))
              (define scontent (list-ref stmt 3))
              (when (or (not in-include?) (not (hash-has-key? slot-overrides-val sname)))
                (set! slot-overrides-val (hash-set slot-overrides-val sname scontent)))]
             [(eq? tag 'deploy-stmt)
              (define surf (list-ref stmt 2))
              (define d-canon (and (> (length stmt) 3) (list-ref stmt 3)))
              (when (or (not in-include?) (not user-set-deploy-surface?))
                (set! deploy-surface-val surf)
                (unless in-include? (set! user-set-deploy-surface? #t))
                (when (and (or (not in-include?) (not user-set-default-mode?))
                           (not user-set-default-mode?))
                  (cond
                    [(string=? surf "web") (set! default-mode-val "browse")]
                    [(string=? surf "game") (set! default-mode-val "adventure")])))
              (when (and d-canon (or (not in-include?) (not user-set-design?)))
                (set! design-val d-canon)
                (unless in-include? (set! user-set-design? #t)))]
             [(eq? tag 'status-shows-stmt)
              (when (or (not in-include?) (not user-set-status-kinds?))
                (set! status-kinds-raw (list (list-ref stmt 1) (list-ref stmt 2)))
                (unless in-include? (set! user-set-status-kinds? #t)))]
             [(eq? tag 'kind-decl)
              (reg-kind! (words->id (list-ref stmt 2))
                         (words->id (list-ref stmt 3))
                         (list-ref stmt 1))]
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
                              (merge-kind-prop-defs (hash-ref kind-props-hash kname '()) new-props)))]
             [(eq? tag 'relation-decl)
              (set! relations-raw-rev (cons stmt relations-raw-rev))]
             [(eq? tag 'room-decl)
              (define rid (words->id (list-ref stmt 2)))
              (define rname (words->display (list-ref stmt 2)))
              (define rroute (or (list-ref stmt 3) (string-append "/" (symbol->string rid))))
              (define rlayout (if (> (length stmt) 4) (list-ref stmt 4) ""))
              (define rsection? (and (> (length stmt) 5) (list-ref stmt 5)))
              (unless (hash-has-key? rooms-hash rid)
                (set! room-order-rev (cons rid room-order-rev)))
              ;; #(name route desc backdrop exits-alist hotspots-alist tok soundtrack visual-prompt exit-hotspots-alist layout section?)
              (set! rooms-hash (hash-set rooms-hash rid (vector rname rroute "" "" '() '() (list-ref stmt 1) #f #f '() rlayout rsection?)))]
             [(eq? tag 'room-exit-stmt)
              (define st-tok (list-ref stmt 1))
              (define w1 (words->id (list-ref stmt 2)))
              (define dir (list-ref stmt 3))
              (define w2 (words->id (list-ref stmt 4)))
              (define dir-first? (list-ref stmt 5))
              (if dir-first?
                  (set! exits-raw-rev (cons (list w1 dir w2 st-tok) exits-raw-rev))
                  (set! exits-raw-rev (cons (list w2 dir w1 st-tok) exits-raw-rev)))]
             [(eq? tag 'prop-assign-stmt)
              (set! prop-assigns-raw-rev
                    (cons (list (words->id (list-ref stmt 3))
                                (normalize-id (list-ref stmt 2))
                                (list-ref stmt 4)
                                (list-ref stmt 1))
                          prop-assigns-raw-rev))]
             [(eq? tag 'hotspot-stmt)
              (set! hotspots-raw-rev
                    (cons (list (words->id (list-ref stmt 2))
                                (list-ref stmt 3)
                                (list-ref stmt 4)
                                (list-ref stmt 5)
                                (list-ref stmt 6)
                                (list-ref stmt 1))
                          hotspots-raw-rev))]
             [(eq? tag 'exit-hotspot-stmt)
              (set! exit-hotspots-raw-rev
                    (cons (list (list-ref stmt 2)
                                (words->id (list-ref stmt 3))
                                (list-ref stmt 4)
                                (list-ref stmt 5)
                                (list-ref stmt 6)
                                (list-ref stmt 7)
                                (list-ref stmt 1))
                          exit-hotspots-raw-rev))]
             [(eq? tag 'thing-decl)
              (define tid (words->id (list-ref stmt 2)))
              (define tname (words->display (list-ref stmt 2)))
              (define kname (words->id (list-ref stmt 3)))
              (define rid (and (list-ref stmt 4) (words->id (list-ref stmt 4))))
              (define prop-inits
                (map (lambda (p) (cons (normalize-id (car p)) (cdr p)))
                     (list-ref stmt 5)))
              (unless (hash-has-key? things-hash tid)
                (set! thing-order-rev (cons tid thing-order-rev)))
              ;; #(kind name room-id props-alist desc portable-ov tok visual-prompt)
              (set! things-hash (hash-set things-hash tid (vector kname tname rid prop-inits "" 'unset (list-ref stmt 1) #f)))]
             [(eq? tag 'player-start-room)
              (set! initial-room (words->id (list-ref stmt 2)))]
             [(eq? tag 'player-start-flag)
              (define val (list-ref stmt 2))
              (define flag-sym (normalize-id (list-ref stmt 3)))
              (set! initial-flags (hash-set initial-flags flag-sym val))]
             [(eq? tag 'rule-stmt)
              (if in-include?
                  (set! include-rules-raw-rev (cons stmt include-rules-raw-rev))
                  (set! user-rules-raw-rev (cons stmt user-rules-raw-rev)))]
             [(eq? tag 'understand-stmt)
              (if in-include?
                  (set! include-understand-raw-rev (cons stmt include-understand-raw-rev))
                  (set! user-understand-raw-rev (cons stmt user-understand-raw-rev)))]
             [(eq? tag 'trait-decl)
              (define kname (words->id (list-ref stmt 2)))
              (define st-tok (list-ref stmt 1))
              (unless (hash-has-key? kinds-hash kname)
                (reg-kind! kname 'content st-tok))
              (set! trait-decls-raw-rev (cons stmt trait-decls-raw-rev))]
             [(eq? tag 'allow-stmt)
              (set! allow-stmts-raw-rev (cons stmt allow-stmts-raw-rev))]
             [(eq? tag 'to-decl)
              (if in-include?
                  (set! include-to-decls-raw-rev (cons stmt include-to-decls-raw-rev))
                  (set! user-to-decls-raw-rev (cons stmt user-to-decls-raw-rev)))]
             [else (void)])
           (inner (+ k 1))))))
    #t)

  (walk-includes! stmts)
  (define pass1-ok? (walk-stmts! stmts #f))
  ;; Synthesize implicit Home section for web-only worlds with zero explicit rooms/sections
  (when (and pass1-ok?
             (null? room-order-rev)
             (string=? deploy-surface-val "web"))
    (set! room-order-rev (list 'home))
    (set! rooms-hash
          (hash-set rooms-hash
                    'home
                    (vector "Home" "/" "" "" '() '() #f #f #f '() "landing" #t))))
  (define kind-order (safe-reverse kind-order-rev))
  (define relations-raw (safe-reverse relations-raw-rev))
  (define room-order (safe-reverse room-order-rev))
  (define exits-raw (safe-reverse exits-raw-rev))
  (define prop-assigns-raw (safe-reverse prop-assigns-raw-rev))
  (define hotspots-raw (safe-reverse hotspots-raw-rev))
  (define exit-hotspots-raw (safe-reverse exit-hotspots-raw-rev))
  (define thing-order (safe-reverse thing-order-rev))
  (define rules-raw
    (safe-append (safe-reverse user-rules-raw-rev)
                 (safe-reverse include-rules-raw-rev)))
  (define understand-raw
    (safe-append (safe-reverse user-understand-raw-rev)
                 (safe-reverse include-understand-raw-rev)))
  (define trait-decls-raw (safe-reverse trait-decls-raw-rev))
  (define allow-stmts-raw (safe-reverse allow-stmts-raw-rev))
  (define include-to-decls-raw (safe-reverse include-to-decls-raw-rev))
  (define user-to-decls-raw (safe-reverse user-to-decls-raw-rev))
  (define versioned-kinds '())

  (define (kind-has-prop-in-chain? kname pname)
    (let loop ([cur kname] [visited '()] [depth 0])
      (cond
        [(or (not cur) (> depth 16) (memq cur visited)) #f]
        [(ormap (lambda (pd) (eq? (prop-def-name pd) pname))
                (hash-ref kind-props-hash cur '()))
         #t]
        [else
         (define entry (hash-ref kinds-hash cur #f))
         (loop (and entry (car entry)) (cons cur visited) (+ depth 1))])))

  (define (apply-trait-defaults!)
    (for-each
     (lambda (td)
       (define kname (words->id (list-ref td 2)))
       (define traits (list-ref td 3))
       (for-each
        (lambda (tr)
          (cond
            [(eq? tr 'publishable)
             (define def-props
               (list (prop-def 'slug (make-prop-type 'slug #f #t) "")
                     (prop-def 'published 'boolean #f)))
             (set! kind-props-hash
                   (hash-set kind-props-hash
                             kname
                             (merge-kind-prop-defs/defaults
                              (hash-ref kind-props-hash kname '())
                              def-props
                              (lambda (pn) (kind-has-prop-in-chain? kname pn)))))]
            [(eq? tr 'archivable)
             (define def-props
               (list (prop-def 'archived 'boolean #f)))
             (set! kind-props-hash
                   (hash-set kind-props-hash
                             kname
                             (merge-kind-prop-defs/defaults
                              (hash-ref kind-props-hash kname '())
                              def-props
                              (lambda (pn) (kind-has-prop-in-chain? kname pn)))))]
            [(eq? tr 'versioned)
             (unless (memq kname versioned-kinds)
               (set! versioned-kinds (append versioned-kinds (list kname))))]))
        traits))
     trait-decls-raw)
    #t)

  (define phrases-hash (hasheq))

  (define (phrase-prefix-match raw-toks)
    (define n (length raw-toks))
    (define (take-n xs k)
      (let loop ([rest xs] [i k] [acc '()])
        (if (or (<= i 0) (null? rest))
            (reverse acc)
            (loop (cdr rest) (- i 1) (cons (car rest) acc)))))
    (define (drop-n xs k)
      (let loop ([rest xs] [i k])
        (if (or (<= i 0) (null? rest))
            rest
            (loop (cdr rest) (- i 1)))))
    (define (phrase-tok-ok? t)
      (memq (tok-type t)
            '(WORD AND A AN THE TO IS NOT IN OUT ON AT FROM WITH BY OF CREATE DELETE)))
    (let loop-len ([l n])
      (cond
        [(<= l 0) (values #f #f #f)]
        [else
         (define p-toks (take-n raw-toks l))
         (if (andmap phrase-tok-ok? p-toks)
             (let ([psym (words->id (map (lambda (t)
                                           (define v (tok-val t))
                                           (if (symbol? v) (symbol->string v) v))
                                         p-toks))])
               (if (hash-has-key? phrases-hash psym)
                   (values psym (hash-ref phrases-hash psym) (drop-n raw-toks l))
                   (loop-len (- l 1))))
             (loop-len (- l 1)))])))

  (define (tok-last xs)
    (if (null? (cdr xs)) (car xs) (tok-last (cdr xs))))

  (define (tok-drop-last xs)
    (if (null? (cdr xs)) '() (cons (car xs) (tok-drop-last (cdr xs)))))

  (define (parse-call-args rem-toks call-tok)
    (define trimmed-toks
      (if (and (pair? rem-toks)
               (eq? (tok-type (car rem-toks)) 'LPAREN)
               (pair? (cdr rem-toks))
               (eq? (tok-type (tok-last rem-toks)) 'RPAREN))
          (tok-drop-last (cdr rem-toks))
          rem-toks))
    (cond
      [(null? trimmed-toks) (values '() #t)]
      [else
       (define segments-rev '())
       (define cur-rev '())
       (define comma-err? #f)
       (for-each
        (lambda (tk)
          (cond
            [(eq? (tok-type tk) 'COMMA)
             (if (null? cur-rev)
                 (set! comma-err? #t)
                 (begin
                   (set! segments-rev (cons (reverse cur-rev) segments-rev))
                   (set! cur-rev '())))]
            [else
             (set! cur-rev (cons tk cur-rev))]))
        trimmed-toks)
       (cond
         [(or comma-err? (null? cur-rev))
          (fail-tok call-tok "Invalid empty argument in phrase call.")
          (values '() #f)]
         [else
          (define segs (reverse (cons (reverse cur-rev) segments-rev)))
          (define args-rev '())
          (define arg-ok? #t)
          (for-each
           (lambda (seg)
             (when arg-ok?
               (cond
                 [(and (= (length seg) 1) (eq? (tok-type (car seg)) 'TARGET))
                  (set! args-rev (cons 'target args-rev))]
                 [(and (= (length seg) 1) (memq (tok-type (car seg)) '(STRING NUMBER BOOL)))
                  (set! args-rev (cons (list 'arg-lit (tok-val (car seg))) args-rev))]
                 [else
                  (define seg2
                    (if (and (pair? (cdr seg))
                             (memq (tok-type (car seg)) '(THE A AN)))
                        (cdr seg)
                        seg))
                  (if (andmap (lambda (t)
                                (not (memq (tok-type t)
                                           '(STRING NUMBER BOOL DOT COMMA COLON LPAREN RPAREN TARGET TARGET_POS))))
                              seg2)
                      (set! args-rev (cons (list 'arg-words
                                                 (map (lambda (t)
                                                        (define v (tok-val t))
                                                        (if (symbol? v) (symbol->string v) v))
                                                      seg2))
                                           args-rev))
                      (begin
                        (fail-tok (car seg) "Invalid argument in phrase call.")
                        (set! arg-ok? #f)))])))
           segs)
          (if arg-ok?
              (values (reverse args-rev) #t)
              (values '() #f))])]))

  (define (build-and-validate-phrases!)
    (define ok? #t)
    (for-each
     (lambda (td)
       (define key (words->id (list-ref td 2)))
       (set! phrases-hash (hash-set phrases-hash key td)))
     include-to-decls-raw)
    (define user-seen (hasheq))
    (for-each
     (lambda (td)
       (when ok?
         (define st-tok (list-ref td 1))
         (define key (words->id (list-ref td 2)))
         (cond
           [(hash-has-key? user-seen key)
            (fail-tok st-tok
                      (string-append "Duplicate 'To' phrase definition: '"
                                     (words->display (list-ref td 2)) "'."))
            (set! ok? #f)]
           [else
            (set! user-seen (hash-set user-seen key #t))
            (set! phrases-hash (hash-set phrases-hash key td))])))
     user-to-decls-raw)
    (define call-graph (hasheq))
    (define (collect-calls-from-eff e edges-rev)
      (cond
        [(not (pair? e)) edges-rev]
        [(eq? (car e) 'eff-call-raw)
         (define ctok (list-ref e 1))
         (define raw-toks (list-ref e 2))
         (define-values (callee-sym callee-td rem-toks) (phrase-prefix-match raw-toks))
         (cond
           [(not callee-sym)
            (fail-tok ctok (string-append "Unknown rule effect or phrase: '" (tok-val->str ctok) "'."))
            (set! ok? #f)
            edges-rev]
           [else
            (define-values (args args-ok?) (parse-call-args rem-toks ctok))
            (cond
              [(not args-ok?)
               (set! ok? #f)
               edges-rev]
              [(not (= (length args) (length (list-ref callee-td 3))))
               (fail-tok ctok
                         (string-append "Phrase '" (words->display (list-ref callee-td 2))
                                        "' expects " (number->string (length (list-ref callee-td 3)))
                                        " argument(s), got " (number->string (length args)) "."))
               (set! ok? #f)
               edges-rev]
              [else
               (cons (cons callee-sym ctok) edges-rev)])])]
        [(eq? (car e) 'eff-if)
         (define e1 (collect-calls-from-eff (list-ref e 2) edges-rev))
         (if (list-ref e 3)
             (collect-calls-from-eff (list-ref e 3) e1)
             e1)]
        [else edges-rev]))
    (when ok?
      (for-each
       (lambda (pair)
         (when ok?
           (define psym (car pair))
           (define td (cdr pair))
           (define edges-rev '())
           (for-each
            (lambda (eff)
              (when ok?
                (set! edges-rev (collect-calls-from-eff eff edges-rev))))
            (list-ref td 4))
           (set! call-graph (hash-set call-graph psym (reverse edges-rev)))))
       (hasheq->alist phrases-hash)))
    (when ok?
      (define visited (hasheq))
      (define (dfs-cycle psym visiting)
        (cond
          [(hash-has-key? visited psym) #t]
          [else
           (define edges (hash-ref call-graph psym '()))
           (define next-visiting (cons psym visiting))
           (define sub-ok? #t)
           (for-each
            (lambda (edge)
              (when sub-ok?
                (define callee (car edge))
                (define ctok (cdr edge))
                (cond
                  [(memq callee next-visiting)
                   (fail-tok ctok
                             (string-append "Recursive 'To' phrase call detected for '"
                                            (symbol->string callee) "'."))
                   (set! sub-ok? #f)]
                  [(not (dfs-cycle callee next-visiting))
                   (set! sub-ok? #f)])))
            edges)
           (when sub-ok?
             (set! visited (hash-set visited psym #t)))
           sub-ok?]))
      (for-each
       (lambda (pair)
         (when ok?
           (unless (dfs-cycle (car pair) '())
             (set! ok? #f))))
       (hasheq->alist phrases-hash)))
    ok?)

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
    (define kp-ok? #t)
    (define pairs (hasheq->alist kind-props-hash))
    (run-iterative
     (lambda () (and kp-ok? (pair? pairs)))
     (lambda ()
       (let inner ([k 0])
         (when (and (< k 16) kp-ok? (pair? pairs))
           (define p (car pairs))
           (set! pairs (cdr pairs))
           (unless (hash-has-key? kinds-hash (car p))
             (fail-tok #f (string-append "Properties declared for unknown kind: "
                                         (symbol->string (car p))))
             (set! kp-ok? #f))
           (inner (+ k 1))))))
    (and kp-ok?
         (let ([ks kind-order]
               [acc '()]
               [ok? #t])
           (run-iterative
            (lambda () (and ok? (pair? ks)))
            (lambda ()
              (let inner ([k 0])
                (when (and (< k 16) ok? (pair? ks))
                  (define kn (car ks))
                  (set! ks (cdr ks))
                  (define entry (hash-ref kinds-hash kn))
                  (define parent (car entry))
                  (cond
                    [(and parent (not (hash-has-key? kinds-hash parent)))
                     (fail-tok (cdr entry)
                               (string-append "Unknown parent kind '"
                                              (symbol->string parent)
                                              "' for kind '"
                                              (symbol->string kn) "'"))
                     (set! ok? #f)]
                    [(let cycle-loop ([cur-p parent] [visited (list kn)] [depth 0])
                       (cond
                         [(not cur-p) #f]
                         [(or (> depth 16) (memq cur-p visited)) #t]
                         [else
                          (define p-entry (hash-ref kinds-hash cur-p #f))
                          (cycle-loop (and p-entry (car p-entry)) (cons cur-p visited) (+ depth 1))]))
                     (fail-tok (cdr entry)
                               (string-append "Circular kind inheritance detected for '"
                                              (symbol->string kn) "'."))
                     (set! ok? #f)]
                    [else
                     (set! acc (cons (kind-def kn parent (hash-ref kind-props-hash kn '())) acc))
                     (inner (+ k 1))])))))
           (and ok? (safe-reverse acc)))))

  (define (pass-3-relations!)
    (define rs relations-raw)
    (define acc '())
    (define ok? #t)
    (run-iterative
     (lambda () (and ok? (pair? rs)))
     (lambda ()
       (let inner ([k 0])
         (when (and (< k 16) ok? (pair? rs))
           (define r (car rs))
           (set! rs (cdr rs))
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
           (cond
             [(and k1 k2 card)
              (set! acc (cons (relation-def rname k1 k2 card) acc))
              (inner (+ k 1))]
             [else (set! ok? #f)])))))
    (and ok? (safe-reverse acc)))

  (define (pass-4-prop-assigns! compile-spec)
    (define pas prop-assigns-raw)
    (define ok? #t)
    (run-iterative
     (lambda () (and ok? (pair? pas)))
     (lambda ()
       (let inner ([k 0])
         (when (and (< k 16) ok? (pair? pas))
           (define pa (car pas))
           (set! pas (cdr pas))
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
                     (begin (vector-set! vec 2 val) (inner (+ k 1)))
                     (begin (fail-tok ptok "Room description must be text.") (set! ok? #f)))]
                [(eq? key-sym 'backdrop)
                 (if (string? val)
                     (begin (vector-set! vec 3 val) (inner (+ k 1)))
                     (begin (fail-tok ptok "Room backdrop must be text.") (set! ok? #f)))]
                [(eq? key-sym 'motif)
                 (if (string? val)
                     (begin
                       (vector-set! vec 3 (if (str-prefix? val "motif:") val (string-append "motif:" val)))
                       (inner (+ k 1)))
                     (begin (fail-tok ptok "Room motif must be text.") (set! ok? #f)))]
                [(eq? key-sym 'route)
                 (if (string? val)
                     (begin (vector-set! vec 1 val) (inner (+ k 1)))
                     (begin (fail-tok ptok "Room route must be text.") (set! ok? #f)))]
                [(eq? key-sym 'soundtrack)
                 (if (string? val)
                     (begin (vector-set! vec 7 val) (inner (+ k 1)))
                     (begin (fail-tok ptok "Room soundtrack must be text.") (set! ok? #f)))]
                [(eq? key-sym 'visual-prompt)
                 (if (string? val)
                     (begin (vector-set! vec 8 val) (inner (+ k 1)))
                     (begin (fail-tok ptok "Room visual prompt must be text.") (set! ok? #f)))]
                [(eq? key-sym 'layout)
                 (if (string? val)
                     (let ([norm-l (str-downcase (str-trim val))])
                       (if (or (member norm-l registered-builtin-layouts)
                               (hash-has-key? layout-bindings-val norm-l))
                           (begin (vector-set! vec 10 norm-l) (inner (+ k 1)))
                           (begin
                             (fail-tok ptok (string-append "Unknown layout \"" val "\" on room/section '" (symbol->string tid) "'."))
                             (set! ok? #f))))
                     (begin (fail-tok ptok "Room layout must be text.") (set! ok? #f)))]
                [else
                 (fail-tok ptok (string-append "Unknown room property: "
                                               (symbol->string key-sym)))
                 (set! ok? #f)])]
             [(hash-has-key? things-hash tid)
              (define vec (hash-ref things-hash tid))
              (define kprops (world-kind-properties compile-spec (vector-ref vec 0)))
              (define has-kprop? (ormap (lambda (pd) (eq? (prop-def-name pd) key-sym)) kprops))
              (cond
                [(and (eq? key-sym 'description) (not has-kprop?))
                 (if (string? val)
                     (begin (vector-set! vec 4 val) (inner (+ k 1)))
                     (begin (fail-tok ptok "Thing description must be text.") (set! ok? #f)))]
                [(and (eq? key-sym 'portable) (not has-kprop?))
                 (if (boolean? val)
                     (begin (vector-set! vec 5 val) (inner (+ k 1)))
                     (begin (fail-tok ptok "Thing portable must be boolean.") (set! ok? #f)))]
                [(and (eq? key-sym 'visual-prompt) (not has-kprop?))
                 (if (string? val)
                     (begin (vector-set! vec 7 val) (inner (+ k 1)))
                     (begin (fail-tok ptok "Thing visual prompt must be text.") (set! ok? #f)))]
                [else
                 (when (and (eq? key-sym 'name) (string? val))
                   (vector-set! vec 1 val))
                 (vector-set! vec 3 (append (vector-ref vec 3) (list (cons key-sym val))))
                 (inner (+ k 1))])]
             [(eq? tid 'player)
              (set! initial-flags (hash-set initial-flags key-sym val))
              (inner (+ k 1))]
             [else
              (fail-tok ptok (string-append "Unknown property target: "
                                            (symbol->string tid)))
              (set! ok? #f)])))))
    ok?)

  (define (valid-hotspot-bounds? x y w h)
    (and (number? x) (number? y) (number? w) (number? h)
         (>= x 0) (<= x 100)
         (>= y 0) (<= y 100)
         (> w 0) (<= w 100)
         (> h 0) (<= h 100)
         (<= (+ x w) 100)
         (<= (+ y h) 100)))

  (define (pass-5-exits-and-hotspots!)
    (define ex-ok? #t)
    (define exs exits-raw)
    (run-iterative
     (lambda () (and ex-ok? (pair? exs)))
     (lambda ()
       (let inner ([k 0])
         (when (and (< k 16) ex-ok? (pair? exs))
           (define ex (car exs))
           (set! exs (cdr exs))
           (define src-id (list-ref ex 0))
           (define dir (list-ref ex 1))
           (define dst-id (list-ref ex 2))
           (define etok (list-ref ex 3))
           (cond
             [(not (hash-has-key? rooms-hash src-id))
              (fail-tok etok (string-append "Unknown room in exit: " (symbol->string src-id)))
              (set! ex-ok? #f)]
             [(not (hash-has-key? rooms-hash dst-id))
              (fail-tok etok (string-append "Unknown room in exit: " (symbol->string dst-id)))
              (set! ex-ok? #f)]
             [else
              (define (add-exit! rvec d dst)
                (define cur (vector-ref rvec 4))
                (unless (assq d cur)
                  (vector-set! rvec 4 (append cur (list (cons d dst))))))
              (add-exit! (hash-ref rooms-hash src-id) dir dst-id)
              (define opp (opposite-dir dir))
              (when opp
                (add-exit! (hash-ref rooms-hash dst-id) opp src-id))
              (inner (+ k 1))])))))
    (define hs-ok? ex-ok?)
    (define hss hotspots-raw)
    (run-iterative
     (lambda () (and hs-ok? (pair? hss)))
     (lambda ()
       (let inner ([k 0])
         (when (and (< k 16) hs-ok? (pair? hss))
           (define hs (car hss))
           (set! hss (cdr hss))
           (define tid (list-ref hs 0))
           (define hx (list-ref hs 1))
           (define hy (list-ref hs 2))
           (define hw (list-ref hs 3))
           (define hh (list-ref hs 4))
           (define htok (list-ref hs 5))
           (cond
             [(not (hash-has-key? things-hash tid))
              (fail-tok htok (string-append "Unknown thing in hotspot: " (symbol->string tid)))
              (set! hs-ok? #f)]
             [else
              (define rid (vector-ref (hash-ref things-hash tid) 2))
              (cond
                [(not (and rid (hash-has-key? rooms-hash rid)))
                 (fail-tok htok (string-append "Hotspot thing '" (symbol->string tid) "' is not in a valid room."))
                 (set! hs-ok? #f)]
                [(not (valid-hotspot-bounds? hx hy hw hh))
                 (fail-tok htok "Hotspot bounds must satisfy 0 <= x,y <= 100, w,h > 0, and x+w,y+h <= 100.")
                 (set! hs-ok? #f)]
                [else
                 (define rvec (hash-ref rooms-hash rid))
                 (vector-set! rvec 5
                              (append (vector-ref rvec 5)
                                      (list (cons tid (hotspot-def hx hy hw hh)))))
                 (inner (+ k 1))])])))))
    (define ehs-ok? hs-ok?)
    (define ehs exit-hotspots-raw)
    (run-iterative
     (lambda () (and ehs-ok? (pair? ehs)))
     (lambda ()
       (let inner ([k 0])
         (when (and (< k 16) ehs-ok? (pair? ehs))
           (define eh (car ehs))
           (set! ehs (cdr ehs))
           (define dir-sym (list-ref eh 0))
           (define rid (list-ref eh 1))
           (define ehx (list-ref eh 2))
           (define ehy (list-ref eh 3))
           (define ehw (list-ref eh 4))
           (define ehh (list-ref eh 5))
           (define ehtok (list-ref eh 6))
           (cond
             [(not (hash-has-key? rooms-hash rid))
              (fail-tok ehtok (string-append "Unknown room in exit hotspot: " (symbol->string rid)))
              (set! ehs-ok? #f)]
             [else
              (define rvec (hash-ref rooms-hash rid))
              (cond
                [(not (assq dir-sym (vector-ref rvec 4)))
                 (fail-tok ehtok
                           (string-append "Room '"
                                          (symbol->string rid)
                                          "' has no exit '"
                                          (symbol->string dir-sym)
                                          "'."))
                 (set! ehs-ok? #f)]
                [(not (valid-hotspot-bounds? ehx ehy ehw ehh))
                 (fail-tok ehtok "Exit hotspot bounds must satisfy 0 <= x,y <= 100, w,h > 0, and x+w,y+h <= 100.")
                 (set! ehs-ok? #f)]
                [else
                 (vector-set! rvec 9
                              (append (vector-ref rvec 9)
                                      (list (cons dir-sym (hotspot-def ehx ehy ehw ehh)))))
                 (inner (+ k 1))])])))))
    ehs-ok?)

  (define (pass-6-things! compile-spec)
    (define tids thing-order)
    (define acc '())
    (define ok? #t)
    (run-iterative
     (lambda () (and ok? (pair? tids)))
     (lambda ()
       (let inner ([k 0])
         (when (and (< k 16) ok? (pair? tids))
           (define tid (car tids))
           (set! tids (cdr tids))
           (define vec (hash-ref things-hash tid))
           (define kname (vector-ref vec 0))
           (define raw-name (vector-ref vec 1))
           (define rid (vector-ref vec 2))
           (define raw-props (vector-ref vec 3))
           (define final-desc (vector-ref vec 4))
           (define portable-ov (vector-ref vec 5))
           (define ttok (vector-ref vec 6))
           (define final-visual-prompt (vector-ref vec 7))
           (cond
             [(not (world-kind-def compile-spec kname))
              (fail-tok ttok (string-append "Unknown kind '" (symbol->string kname) "' for '" (symbol->string tid) "'"))
              (set! ok? #f)]
             [(and rid (not (hash-has-key? rooms-hash rid)))
              (fail-tok ttok (string-append "Unknown room '" (symbol->string rid) "' for '" (symbol->string tid) "'"))
              (set! ok? #f)]
             [else
              (define kprops (world-kind-properties compile-spec kname))
              (define (has-kprop? sym)
                (ormap (lambda (pd) (eq? (prop-def-name pd) sym)) kprops))
              (define clean-props-rev '())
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
                   [(and (eq? pk 'visual-prompt) (not (has-kprop? 'visual-prompt)) (string? pv))
                    (set! final-visual-prompt pv)]
                   [else
                    (set! clean-props-rev (cons p clean-props-rev))]))
               raw-props)
              (define-values (validated-props err)
                (validate-props-for-kind compile-spec kname (safe-reverse clean-props-rev)))
              (cond
                [err
                 (fail-tok ttok err)
                 (set! ok? #f)]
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
                 (set! acc (cons (thing-inst tid kname final-name rid #f final-props final-desc final-portable final-visual-prompt)
                                 acc))
                 (inner (+ k 1))])])))))
    (and ok? (safe-reverse acc)))

  (define (lower-num-operand op [env '()])
    (cond
      [(number? op) op]
      [(and (pair? op) (eq? (car op) 'param-ref))
       (define b (assq (cadr op) env))
       (if (and b (pair? (cdr b)) (eq? (cadr b) 'arg-lit))
           (caddr b)
           op)]
      [(and (pair? op) (eq? (car op) 'prop-ref))
       (list 'prop-ref (normalize-id (cadr op)))]
      [(and (pair? op) (eq? (car op) 'thing-prop-ref-raw))
       (define ws (cadr op))
       (define p (normalize-id (caddr op)))
       (define b (and (= (length ws) 1) (assq (normalize-id (car ws)) env)))
       (cond
         [(and b (eq? (cdr b) 'target))
          (list 'prop-ref p)]
         [(and b (pair? (cdr b)) (eq? (cadr b) 'arg-ref))
          (list 'thing-prop-ref (words->id (caddr b)) p)]
         [else
          (list 'thing-prop-ref (words->id ws) p)])]
      [(and (pair? op) (eq? (car op) 'flag-ref))
       (list 'flag-ref (normalize-id (cadr op)))]
      [else op]))

  (define (pass-7-rules! compile-spec)
    (define rs rules-raw)
    (define counter 0)
    (define acc '())
    (define ok? #t)

    (define (resolve-param-val v env etok)
      (cond
        [(and (pair? v) (eq? (car v) 'param-ref))
         (define b (assq (cadr v) env))
         (cond
           [(and b (pair? (cdr b)) (eq? (cadr b) 'arg-lit)) (caddr b)]
           [else
            (fail-tok etok "Expected literal value for phrase parameter.")
            #f])]
        [else v]))

    (define (resolve-param-thing-ref ref-words env)
      (cond
        [(eq? ref-words 'target) 'target]
        [(and (list? ref-words) (= (length ref-words) 1)
              (assq (normalize-id (car ref-words)) env))
         => (lambda (b)
              (define arg (cdr b))
              (cond
                [(eq? arg 'target) 'target]
                [(and (pair? arg) (eq? (car arg) 'arg-ref)) (cadr arg)]
                [(and (pair? arg) (eq? (car arg) 'arg-lit)) (list (format "~a" (cadr arg)))]
                [else ref-words]))]
        [else ref-words]))

    (define (subst-template-params tmpl env)
      (if (or (null? env) (not (string? tmpl)))
          tmpl
          (let ([len (string-length tmpl)]
                [i 0]
                [chunks '()])
            (define (strip-of-suffix expr suffix)
              (define elen (string-length expr))
              (define slen (string-length suffix))
              (if (and (> elen slen) (string=? (substring expr (- elen slen)) suffix))
                  (str-trim (substring expr 0 (- elen slen)))
                  #f))
            (define (strip-pos-prefix expr prefix)
              (define plen (string-length prefix))
              (if (and (> (string-length expr) plen) (str-prefix? expr prefix))
                  (str-trim (substring expr plen))
                  #f))
            (define (rewrite-slot inner-str)
              (define expr (str-downcase (str-trim inner-str)))
              (let loop-env ([es env])
                (cond
                  [(null? es) (string-append "[" inner-str "]")]
                  [else
                   (define psym (caar es))
                   (define arg (cdar es))
                   (define pstr (symbol->string psym))
                   (cond
                     [(or (string=? expr pstr)
                          (string=? expr (string-append "name of " pstr)))
                      (cond
                        [(eq? arg 'target) "[name of target]"]
                        [(and (pair? arg) (eq? (car arg) 'arg-lit))
                         (let ([v (cadr arg)])
                           (cond [(eq? v #t) "true"]
                                 [(eq? v #f) "false"]
                                 [else (format "~a" v)]))]
                        [(and (pair? arg) (eq? (car arg) 'arg-ref))
                         (let* ([tid (words->id (cadr arg))]
                                [vec (hash-ref things-hash tid #f)])
                           (if vec (vector-ref vec 1) (words->display (cadr arg))))]
                        [else (string-append "[" inner-str "]")])]
                     [(string=? expr (string-append "id of " pstr))
                      (cond
                        [(eq? arg 'target) "[id of target]"]
                        [(and (pair? arg) (eq? (car arg) 'arg-ref))
                         (symbol->string (words->id (cadr arg)))]
                        [else (string-append "[" inner-str "]")])]
                     [(string=? expr (string-append "kind of " pstr))
                      (cond
                        [(eq? arg 'target) "[kind of target]"]
                        [(and (pair? arg) (eq? (car arg) 'arg-ref))
                         (let* ([tid (words->id (cadr arg))]
                                [vec (hash-ref things-hash tid #f)])
                           (if vec (symbol->string (vector-ref vec 0)) "thing"))]
                        [else (string-append "[" inner-str "]")])]
                     [(strip-of-suffix expr (string-append " of " pstr))
                      => (lambda (prop-part)
                           (cond
                             [(eq? arg 'target) (string-append "[" prop-part " of target]")]
                             [(and (pair? arg) (eq? (car arg) 'arg-ref))
                              (string-append "[" prop-part " of " (symbol->string (words->id (cadr arg))) "]")]
                             [else (string-append "[" inner-str "]")]))]
                     [(strip-pos-prefix expr (string-append pstr "'s "))
                      => (lambda (prop-part)
                           (cond
                             [(eq? arg 'target) (string-append "[" prop-part " of target]")]
                             [(and (pair? arg) (eq? (car arg) 'arg-ref))
                              (string-append "[" prop-part " of " (symbol->string (words->id (cadr arg))) "]")]
                             [else (string-append "[" inner-str "]")]))]
                     [else (loop-env (cdr es))])])))
            (run-iterative
             (lambda () (< i len))
             (lambda ()
               (let inner ([k 0])
                 (when (and (< k 16) (< i len))
                   (define ch (string-ref tmpl i))
                   (cond
                     [(and (char=? ch #\\)
                           (< (+ i 1) len)
                           (char=? (string-ref tmpl (+ i 1)) #\[))
                      (set! chunks (cons "\\[" chunks))
                      (set! i (+ i 2))
                      (inner (+ k 1))]
                     [(char=? ch #\[)
                      (define close (bounded-find-char tmpl #\] (+ i 1) len))
                      (if close
                          (begin
                            (set! chunks (cons (rewrite-slot (substring tmpl (+ i 1) close)) chunks))
                            (set! i (+ close 1))
                            (inner (+ k 1)))
                          (begin
                            (set! chunks (cons "[" chunks))
                            (set! i (+ i 1))
                            (inner (+ k 1))))]
                     [else
                      (set! chunks (cons (substring tmpl i (+ i 1)) chunks))
                      (set! i (+ i 1))
                      (inner (+ k 1))])))))
            (safe-string-append (safe-reverse chunks)))))

    (define (param-bound-false? raw-v env)
      (and (pair? raw-v)
           (eq? (car raw-v) 'param-ref)
           (let ([b (assq (cadr raw-v) env)])
             (and b
                  (pair? (cdr b))
                  (eq? (cadr b) 'arg-lit)
                  (eq? (caddr b) #f)))))

    (define (param-val-ok? raw-v v env)
      (or (not (and (pair? raw-v) (eq? (car raw-v) 'param-ref)))
          (not (eq? v #f))
          (param-bound-false? raw-v env)))

    (define (lower-cond ca rtok [env '()])
      (define tag (car ca))
      (cond
        [(eq? tag 'cond-and)
         (define subs (map (lambda (sub) (lower-cond sub rtok env)) (cdr ca)))
         (and (not (memq #f subs)) (cons 'and subs))]
        [(eq? tag 'cond-or)
         (define subs (map (lambda (sub) (lower-cond sub rtok env)) (cdr ca)))
         (and (not (memq #f subs)) (cons 'or subs))]
        [(eq? tag 'cond-not)
         (define sub (lower-cond (cadr ca) rtok env))
         (and sub (list 'not sub))]
        [(eq? tag 'cond-prop-is)
         (define raw-v (caddr ca))
         (define v (resolve-param-val raw-v env rtok))
         (and (param-val-ok? raw-v v env)
              (list 'prop-is (normalize-id (cadr ca)) v))]
        [(eq? tag 'cond-prop-gt)
         (list 'prop-gt (normalize-id (cadr ca)) (lower-num-operand (caddr ca) env))]
        [(eq? tag 'cond-prop-lt)
         (list 'prop-lt (normalize-id (cadr ca)) (lower-num-operand (caddr ca) env))]
        [(eq? tag 'cond-prop-gte)
         (list 'prop-gte (normalize-id (cadr ca)) (lower-num-operand (caddr ca) env))]
        [(eq? tag 'cond-prop-lte)
         (list 'prop-lte (normalize-id (cadr ca)) (lower-num-operand (caddr ca) env))]
        [(eq? tag 'cond-thing-prop)
         (define owner-str (list-ref ca 1))
         (define psym (normalize-id (list-ref ca 2)))
         (define op (list-ref ca 3))
         (define raw-rhs (list-ref ca 4))
         (define resolved-owner (resolve-param-thing-ref (list owner-str) env))
         (cond
           [(eq? resolved-owner 'target)
            (cond
              [(eq? op 'eq)
               (define v (resolve-param-val raw-rhs env rtok))
               (and (param-val-ok? raw-rhs v env)
                    (list 'prop-is psym v))]
              [(eq? op 'gt) (list 'prop-gt psym (lower-num-operand raw-rhs env))]
              [(eq? op 'lt) (list 'prop-lt psym (lower-num-operand raw-rhs env))]
              [(eq? op 'gte) (list 'prop-gte psym (lower-num-operand raw-rhs env))]
              [(eq? op 'lte) (list 'prop-lte psym (lower-num-operand raw-rhs env))]
              [else (fail-tok rtok "Unsupported property comparison.")])]
           [else
            (define tsym (words->id resolved-owner))
            (if (not (hash-has-key? things-hash tsym))
                (fail-tok rtok (string-append "Unknown thing in condition: " (symbol->string tsym)))
                (if (eq? op 'eq)
                    (let ([v (resolve-param-val raw-rhs env rtok)])
                      (and (param-val-ok? raw-rhs v env)
                           (list 'thing-prop-is tsym psym v)))
                    (list 'thing-prop-cmp op tsym psym (lower-num-operand raw-rhs env))))])]
        [(eq? tag 'cond-flag-is)
         (define raw-v (caddr ca))
         (define v (resolve-param-val raw-v env rtok))
         (and (param-val-ok? raw-v v env)
              (list 'flag-is (normalize-id (cadr ca)) v))]
        [(eq? tag 'cond-flag-cmp)
         (list 'flag-cmp (cadr ca) (normalize-id (caddr ca)) (lower-num-operand (cadddr ca) env))]
        [(eq? tag 'cond-count-kind)
         (define ctok (list-ref ca 1))
         (define ksym (resolve-kind (list-ref ca 2) ctok))
         (define raw-scope (list-ref ca 3))
         (define op (list-ref ca 4))
         (define rhs (lower-num-operand (list-ref ca 5) env))
         (define scope
           (cond
             [(and (pair? raw-scope) (eq? (car raw-scope) 'room))
              (define rsym (words->id (cadr raw-scope)))
              (if (hash-has-key? rooms-hash rsym)
                  (list 'room rsym)
                  (fail-tok ctok (string-append "Unknown room in count condition: " (symbol->string rsym))))]
             [else raw-scope]))
         (and ksym scope (list 'count-kind-cmp op ksym scope rhs))]
        [(eq? tag 'cond-thing-in)
         (define st-tok (list-ref ca 1))
         (define neg? (list-ref ca 2))
         (define twords (resolve-param-thing-ref (list-ref ca 3) env))
         (define tsym (if (eq? twords 'target) #f (words->id twords)))
         (define rsym (words->id (list-ref ca 4)))
         (cond
           [(not (hash-has-key? rooms-hash rsym))
            (fail-tok st-tok (string-append "Unknown room in condition: " (symbol->string rsym)))]
           [(not tsym)
            (fail-tok st-tok "Expected thing reference in room condition.")]
           [else
            (define base (list 'thing-in-room tsym rsym))
            (if neg? (list 'not base) base)])]
        [(eq? tag 'cond-target-owned)
         (if (cadr ca) '(not (target-owned)) '(target-owned))]
        [(eq? tag 'cond-carrying)
         (define neg? (cadr ca))
         (define base (list 'carrying (words->id (caddr ca))))
         (if neg? (list 'not base) base)]
        [(eq? tag 'cond-in)
         (define neg? (cadr ca))
         (define base (list 'in-room (words->id (caddr ca))))
         (if neg? (list 'not base) base)]
        [(eq? tag 'cond-flag)
         (define neg? (cadr ca))
         (if neg?
             (list 'flag-not (normalize-id (caddr ca)))
             (list 'flag-is (normalize-id (caddr ca)) #t))]
        [else
         (fail-tok rtok "Unsupported condition form.")]))

    (define (lower-eff e [env '()] [stack '()])
      (define etag (car e))
      (cond
        [(eq? etag 'eff-refuse)
         (list 'refuse (list-ref e 1) (subst-template-params (list-ref e 2) env))]
        [(eq? etag 'eff-say)
         (list 'say (subst-template-params (list-ref e 1) env))]
        [(eq? etag 'eff-set)
         (define etok (list-ref e 3))
         (define raw-v (list-ref e 2))
         (define has-param-val? (and (pair? raw-v) (eq? (car raw-v) 'param-ref)))
         (define v (resolve-param-val raw-v env etok))
         (and (or (not has-param-val?) (not (null? (errors-unchanged-ok? v raw-v env))))
              (list 'set-flag (normalize-id (list-ref e 1)) v))]
        [(eq? etag 'eff-set-prop)
         (define etok (list-ref e 3))
         (define raw-v (list-ref e 2))
         (define v (resolve-param-val raw-v env etok))
         (and (param-val-ok? raw-v v env)
              (list 'set-prop (normalize-id (list-ref e 1)) v))]
        [(eq? etag 'eff-set-thing-prop)
         (define etok (list-ref e 4))
         (define resolved-ref (resolve-param-thing-ref (list-ref e 2) env))
         (define raw-v (list-ref e 3))
         (define v (resolve-param-val raw-v env etok))
         (and (param-val-ok? raw-v v env)
              (cond
                [(eq? resolved-ref 'target)
                 (list 'set-prop (normalize-id (list-ref e 1)) v)]
                [else
                 (define tsym (words->id resolved-ref))
                 (if (hash-has-key? things-hash tsym)
                     (list 'set-thing-prop tsym (normalize-id (list-ref e 1)) v)
                     (fail-tok etok (string-append "Unknown thing in set effect: " (symbol->string tsym))))]))]
        [(eq? etag 'eff-relate)
         (define resolved-other (resolve-param-thing-ref (list-ref e 1) env))
         (if (eq? resolved-other 'target)
             (fail-tok (list-ref e 3) "Cannot relate target to target.")
             (list 'relate-target (words->id (list-ref e 2)) (words->id resolved-other)))]
        [(eq? etag 'eff-relate-ref)
         (define resolved-subj (resolve-param-thing-ref (list-ref e 1) env))
         (define resolved-other (resolve-param-thing-ref (list-ref e 2) env))
         (if (eq? resolved-subj 'target)
             (if (eq? resolved-other 'target)
                 (fail-tok (list-ref e 4) "Cannot relate target to target.")
                 (list 'relate-target (words->id (list-ref e 3)) (words->id resolved-other)))
             (fail-tok (list-ref e 4) "Relate subject must resolve to target."))]
        [(eq? etag 'eff-unrelate)
         (define resolved-other (resolve-param-thing-ref (list-ref e 1) env))
         (if (eq? resolved-other 'target)
             (fail-tok (list-ref e 3) "Cannot unrelate target from target.")
             (list 'unrelate-target (words->id (list-ref e 2)) (words->id resolved-other)))]
        [(eq? etag 'eff-unrelate-ref)
         (define resolved-subj (resolve-param-thing-ref (list-ref e 1) env))
         (define resolved-other (resolve-param-thing-ref (list-ref e 2) env))
         (if (eq? resolved-subj 'target)
             (if (eq? resolved-other 'target)
                 (fail-tok (list-ref e 4) "Cannot unrelate target from target.")
                 (list 'unrelate-target (words->id (list-ref e 3)) (words->id resolved-other)))
             (fail-tok (list-ref e 4) "Unrelate subject must resolve to target."))]
        [(eq? etag 'eff-record-revision)
         (list 'record-revision)]
        [(eq? etag 'eff-create)
         (define ksym (resolve-kind (list-ref e 1) (list-ref e 3)))
         (define rsym (and (list-ref e 2) (words->id (list-ref e 2))))
         (and ksym (list 'create-entity ksym rsym))]
        [(eq? etag 'eff-delete)
         (list 'delete-target)]
        [(eq? etag 'eff-delete-ref)
         (define resolved-subj (resolve-param-thing-ref (list-ref e 1) env))
         (define etok (list-ref e 2))
         (if (eq? resolved-subj 'target)
             (list 'delete-target)
             (let ([tsym (words->id resolved-subj)])
               (if (hash-has-key? things-hash tsym)
                   (list 'delete-thing tsym)
                   (fail-tok etok (string-append "Unknown thing in delete effect: " (symbol->string tsym))))))]
        [(eq? etag 'eff-teleport)
         (list 'teleport (list-ref e 1) (list-ref e 2))]
        [(eq? etag 'eff-open-screen)
         (define kind-words (list-ref e 3))
         (define etok (list-ref e 4))
         (define resolved-kind (and kind-words (resolve-kind kind-words etok)))
         (if (and kind-words (not resolved-kind))
             #f
             (list 'open-screen
                   (list-ref e 1)
                   (list-ref e 2)
                   (if resolved-kind (symbol->string resolved-kind) "")))]
        [(or (eq? etag 'eff-inc-flag) (eq? etag 'eff-dec-flag))
         (list (if (eq? etag 'eff-inc-flag) 'inc-flag 'dec-flag)
               (normalize-id (list-ref e 1))
               (lower-num-operand (list-ref e 2) env)
               (and (list-ref e 3) (lower-num-operand (list-ref e 3) env)))]
        [(eq? etag 'eff-clamp-flag)
         (list 'clamp-flag
               (normalize-id (list-ref e 1))
               (lower-num-operand (list-ref e 2) env)
               (lower-num-operand (list-ref e 3) env))]
        [(or (eq? etag 'eff-inc-prop) (eq? etag 'eff-dec-prop))
         (define raw-target (resolve-param-thing-ref (list-ref e 1) env))
         (define etok (list-ref e 5))
         (define tsym (if (eq? raw-target 'target) #f (words->id raw-target)))
         (if (and tsym (not (hash-has-key? things-hash tsym)))
             (fail-tok etok (string-append "Unknown thing in arithmetic effect: " (symbol->string tsym)))
             (list (if (eq? etag 'eff-inc-prop) 'inc-prop 'dec-prop)
                   tsym
                   (normalize-id (list-ref e 2))
                   (lower-num-operand (list-ref e 3) env)
                   (and (list-ref e 4) (lower-num-operand (list-ref e 4) env))))]
        [(eq? etag 'eff-clamp-prop)
         (define raw-target (resolve-param-thing-ref (list-ref e 1) env))
         (define etok (list-ref e 5))
         (define tsym (if (eq? raw-target 'target) #f (words->id raw-target)))
         (if (and tsym (not (hash-has-key? things-hash tsym)))
             (fail-tok etok (string-append "Unknown thing in clamp effect: " (symbol->string tsym)))
             (list 'clamp-prop
                   tsym
                   (normalize-id (list-ref e 2))
                   (lower-num-operand (list-ref e 3) env)
                   (lower-num-operand (list-ref e 4) env)))]
        [(eq? etag 'eff-roll)
         (list 'roll-flag (normalize-id (list-ref e 1)) (list-ref e 2) (list-ref e 3))]
        [(eq? etag 'eff-move-player)
         (define rsym (words->id (list-ref e 1)))
         (define etok (list-ref e 2))
         (if (hash-has-key? rooms-hash rsym)
             (list 'move-player rsym)
             (fail-tok etok (string-append "Unknown room in move player effect: " (symbol->string rsym))))]
        [(eq? etag 'eff-move-thing)
         (define raw-subj (resolve-param-thing-ref (list-ref e 1) env))
         (define dest-type (list-ref e 2))
         (define raw-room (list-ref e 3))
         (define etok (list-ref e 4))
         (define tsym (if (eq? raw-subj 'target) #f (words->id raw-subj)))
         (define rsym (and raw-room (words->id raw-room)))
         (cond
           [(and tsym (not (hash-has-key? things-hash tsym)))
            (fail-tok etok (string-append "Unknown thing in move/remove effect: " (symbol->string tsym)))]
           [(and (eq? dest-type 'room) (not (and rsym (hash-has-key? rooms-hash rsym))))
            (fail-tok etok (string-append "Unknown destination room in move effect: " (if rsym (symbol->string rsym) "")))]
           [else
            (list 'move-thing tsym dest-type rsym)])]
        [(eq? etag 'eff-if)
         (define etok (list-ref e 4))
         (define lc (lower-cond (list-ref e 1) etok env))
         (define lt (and lc (lower-eff (list-ref e 2) env stack)))
         (define le (if (and lt (list-ref e 3)) (lower-eff (list-ref e 3) env stack) #f))
         (and lc lt (or (not (list-ref e 3)) le) (list 'if-eff lc lt le))]
        [(eq? etag 'eff-call-raw)
         (define ctok (list-ref e 1))
         (define raw-toks (list-ref e 2))
         (define-values (psym td rem-toks) (phrase-prefix-match raw-toks))
         (cond
           [(not psym)
            (fail-tok ctok (string-append "Unknown rule effect or phrase: '" (tok-val->str ctok) "'."))]
           [(or (memq psym stack) (>= (length stack) 16))
            (fail-tok ctok (string-append "Recursive 'To' phrase call detected for '" (symbol->string psym) "'."))]
           [else
            (define-values (raw-args args-ok?) (parse-call-args rem-toks ctok))
            (define params (list-ref td 3))
            (cond
              [(not args-ok?) #f]
              [(not (= (length raw-args) (length params)))
               (fail-tok ctok
                         (string-append "Phrase '" (words->display (list-ref td 2))
                                        "' expects " (number->string (length params))
                                        " argument(s), got " (number->string (length raw-args)) "."))]
              [else
               (define resolved-args
                 (map (lambda (arg)
                        (cond
                          [(and (pair? arg) (eq? (car arg) 'arg-words))
                           (define ws (cadr arg))
                           (define b (and (= (length ws) 1) (assq (normalize-id (car ws)) env)))
                           (if b (cdr b) (list 'arg-ref ws))]
                          [else arg]))
                      raw-args))
               (define sub-env (map cons params resolved-args))
               (define next-stack (cons psym stack))
               (let loop-body ([es (list-ref td 4)] [eacc '()])
                 (cond
                   [(null? es)
                    (define rev (reverse eacc))
                    (if (null? (cdr rev)) (car rev) (cons 'seq rev))]
                   [else
                    (define sub-eff (lower-eff (car es) sub-env next-stack))
                    (and sub-eff (loop-body (cdr es) (cons sub-eff eacc)))]))])])]
        [else #f]))

    (define (errors-unchanged-ok? v raw-v env)
      (if (and (pair? raw-v) (eq? (car raw-v) 'param-ref))
          (let ([b (assq (cadr raw-v) env)])
            (if (and b (pair? (cdr b)) (eq? (cadr b) 'arg-lit))
                '(#t)
                '()))
          '(#t)))

    (run-iterative
     (lambda () (and ok? (pair? rs)))
     (lambda ()
       (let inner ([k 0])
         (when (and (< k 16) ok? (pair? rs))
           (define r (car rs))
           (set! rs (cdr rs))
           (set! counter (+ counter 1))
           (define rtok (list-ref r 1))
           (define phase (list-ref r 2))
           (define raw-v (list-ref r 3))
           (define verb (if (or (eq? raw-v '*) (eq? raw-v 'any)) raw-v (normalize-verb-gerund raw-v)))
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
           (define raw-indirect (if (> (length r) 7) (list-ref r 7) #f))
           (define-values (ind-cond ind-bonus)
             (cond
               [(not raw-indirect) (values #f 0)]
               [(memq (car raw-indirect) '(indef-name ref-name))
                (define sym (words->id (cadr raw-indirect)))
                (cond
                  [(hash-has-key? kinds-hash sym)
                   (values (list 'indirect-is-kind sym) 2)]
                  [(and (eq? (car raw-indirect) 'indef-name)
                        (hash-has-key? kinds-hash (singularize-kind-token sym)))
                   (values (list 'indirect-is-kind (singularize-kind-token sym)) 2)]
                  [else
                   (values (list 'indirect-is sym) 3)])]
               [else (values #f 0)]))
           (define raw-conds (list-ref r 5))
           (define has-cond? (pair? raw-conds))
           (define base-cond-expr
             (if (null? raw-conds)
                 #t
                 (lower-cond (car raw-conds) rtok)))
           (define cond-expr
             (and base-cond-expr
                  (cond
                    [(not ind-cond) base-cond-expr]
                    [(eq? base-cond-expr #t) ind-cond]
                    [(and (pair? base-cond-expr) (eq? (car base-cond-expr) 'and))
                     (cons 'and (cons ind-cond (cdr base-cond-expr)))]
                    [else (list 'and ind-cond base-cond-expr)])))
           (define eff-expr
             (and cond-expr
                  (let loop-e ([es (list-ref r 6)] [eacc '()])
                    (cond
                      [(null? es)
                       (define rev (reverse eacc))
                       (if (null? (cdr rev)) (car rev) (cons 'seq rev))]
                      [else
                       (define lowered (lower-eff (car es)))
                       (and lowered (loop-e (cdr es) (cons lowered eacc)))]))))
           (cond
             [eff-expr
              (define score
                (cond
                  [(and (pair? target-spec) (eq? (car target-spec) 'id)) 10]
                  [(and (pair? target-spec) (eq? (car target-spec) 'kind)) 5]
                  [else 0]))
              (define rid (string->symbol (string-append "rule-" (number->string counter))))
              (set! acc (cons (rule-def rid phase verb target-spec cond-expr eff-expr
                                        (+ score (if has-cond? 1 0) ind-bonus))
                              acc))
              (inner (+ k 1))]
             [else (set! ok? #f)])))))
    (define (effect-has-record-revision? eff)
      (cond
        [(not (pair? eff)) #f]
        [(eq? (car eff) 'record-revision) #t]
        [(eq? (car eff) 'seq) (ormap effect-has-record-revision? (cdr eff))]
        [(eq? (car eff) 'if-eff)
         (or (effect-has-record-revision? (caddr eff))
             (and (pair? (cdddr eff)) (cadddr eff) (effect-has-record-revision? (cadddr eff))))]
        [else #f]))
    (define (rule-covers-versioned-kind? r vk)
      (and (eq? (rule-def-phase r) 'carry-out)
           (memq (rule-def-verb r) '(update * any))
           (effect-has-record-revision? (rule-def-effect r))
           (let ([ts (rule-def-target-spec r)])
             (or (eq? ts 'any)
                 (eq? ts '*)
                 (and (pair? ts)
                      (eq? (car ts) 'kind)
                      (world-kind-is-a? compile-spec vk (normalize-id (cadr ts))))))))
    (when ok?
      (for-each
       (lambda (vk)
         (unless (ormap (lambda (r) (rule-covers-versioned-kind? r vk)) acc)
           (set! counter (+ counter 1))
           (define rid (string->symbol (string-append "rule-" (number->string counter))))
           (set! acc (cons (rule-def rid 'carry-out 'update (list 'kind vk) #t '(record-revision) 0) acc))))
       versioned-kinds))
    (define (resolve-allow-target raw-t)
      (cond
        [(eq? raw-t 'any-target) (values 'any "everything" #t)]
        [else
         (define ttok (car raw-t))
         (define ws (cdr raw-t))
         (define sym (words->id ws))
         (define sing (singularize-kind-token sym))
         (define disp (words->display ws))
         (cond
           [(hash-has-key? kinds-hash sym) (values (list 'kind sym) disp #t)]
           [(hash-has-key? kinds-hash sing) (values (list 'kind sing) disp #t)]
           [(hash-has-key? rooms-hash sym) (values (list 'id sym) disp #t)]
           [(hash-has-key? things-hash sym) (values (list 'id sym) disp #t)]
           [else
            (fail-tok ttok (string-append "Unknown target '" disp "' in Allow policy."))
            (values #f #f #f)])]))
    (define (target-spec-key ts)
      (cond
        [(eq? ts 'any) "any"]
        [(and (pair? ts) (eq? (car ts) 'kind)) (string-append "kind:" (symbol->string (cadr ts)))]
        [(and (pair? ts) (eq? (car ts) 'id)) (string-append "id:" (symbol->string (cadr ts)))]
        [else "other"]))
    (define (union-role-syms existing incoming)
      (let loop ([rs incoming] [acc existing])
        (if (null? rs)
            acc
            (loop (cdr rs)
                  (if (memq (car rs) acc) acc (append acc (list (car rs))))))))
    (define (role->cond rsym)
      (cond
        [(eq? rsym 'owners) '(flag-is owner #t)]
        [(eq? rsym 'editors) '(flag-is editor #t)]
        [(eq? rsym 'admins) '(flag-is admin #t)]
        [(eq? rsym 'super-admins) '(flag-is super-admin #t)]
        [else #f]))
    (when ok?
      (define policy-map (hash))
      (define policy-order-rev '())
      (define (add-policy! verb ts label roles)
        (define tkey (target-spec-key ts))
        (define pkey (string-append (symbol->string verb) "|" tkey))
        (if (hash-has-key? policy-map pkey)
            (let ([entry (hash-ref policy-map pkey)])
              (vector-set! entry 3 (union-role-syms (vector-ref entry 3) roles)))
            (begin
              (set! policy-order-rev (cons pkey policy-order-rev))
              (set! policy-map (hash-set policy-map pkey (vector verb ts label roles))))))
      (for-each
       (lambda (stmt)
         (when ok?
           (define roles (list-ref stmt 2))
           (define verbs (list-ref stmt 3))
           (define targets (list-ref stmt 4))
           (for-each
            (lambda (raw-t)
              (when ok?
                (define-values (ts label t-ok?) (resolve-allow-target raw-t))
                (if (not t-ok?)
                    (set! ok? #f)
                    (for-each (lambda (v) (add-policy! v ts label roles)) verbs))))
            targets)))
       allow-stmts-raw)
      (when ok?
        (define policy-keys (reverse policy-order-rev))
        (for-each
         (lambda (pkey)
           (define entry (hash-ref policy-map pkey))
           (when (eq? (vector-ref entry 0) 'update)
             (define ts (vector-ref entry 1))
             (define label (vector-ref entry 2))
             (define roles (vector-ref entry 3))
             (define tkey (target-spec-key ts))
             (for-each
              (lambda (pv)
                (define pv-key (string-append (symbol->string pv) "|" tkey))
                (unless (hash-has-key? policy-map pv-key)
                  (add-policy! pv ts label roles)))
              '(publish unpublish archive))))
         policy-keys)
        (define all-policy-keys (reverse policy-order-rev))
        (define (policy-excluded-preds verb ts)
          (define acc-rev '())
          (for-each
           (lambda (other-pkey)
             (define other-entry (hash-ref policy-map other-pkey))
             (define other-verb (vector-ref other-entry 0))
             (define other-ts (vector-ref other-entry 1))
             (when (eq? other-verb verb)
               (cond
                 [(eq? ts 'any)
                  (cond
                    [(and (pair? other-ts) (eq? (car other-ts) 'kind))
                     (set! acc-rev (cons (list 'target-is-kind (cadr other-ts)) acc-rev))]
                    [(and (pair? other-ts) (eq? (car other-ts) 'id))
                     (set! acc-rev (cons (list 'target-is (cadr other-ts)) acc-rev))])]
                 [(and (pair? ts) (eq? (car ts) 'kind))
                  (define k1 (cadr ts))
                  (cond
                    [(and (pair? other-ts) (eq? (car other-ts) 'kind)
                          (not (eq? (cadr other-ts) k1))
                          (world-kind-is-a? compile-spec (cadr other-ts) k1))
                     (set! acc-rev (cons (list 'target-is-kind (cadr other-ts)) acc-rev))]
                    [(and (pair? other-ts) (eq? (car other-ts) 'id))
                     (define oid (cadr other-ts))
                     (define tvec (hash-ref things-hash oid #f))
                     (when (or (not tvec)
                               (world-kind-is-a? compile-spec (vector-ref tvec 0) k1))
                       (set! acc-rev (cons (list 'target-is oid) acc-rev)))])])))
           all-policy-keys)
          (reverse acc-rev))
        (define (wrap-policy-cond base-cond verb ts excl-preds)
          (define c1
            (if (null? excl-preds)
                base-cond
                (let ([excl-or (if (null? (cdr excl-preds))
                                   (car excl-preds)
                                   (cons 'or excl-preds))])
                  (list 'and base-cond (list 'not excl-or)))))
          (if (and (eq? verb 'search) (eq? ts 'any) (pair? excl-preds))
              (list 'and '(action-has-target) c1)
              c1))
        (for-each
         (lambda (pkey)
           (define entry (hash-ref policy-map pkey))
           (define verb (vector-ref entry 0))
           (define ts (vector-ref entry 1))
           (define label (vector-ref entry 2))
           (define roles (vector-ref entry 3))
           (unless (memq 'anyone roles)
             (define excl-preds (policy-excluded-preds verb ts))
             (define cond-401 (wrap-policy-cond '(flag-not authenticated) verb ts excl-preds))
             (set! counter (+ counter 1))
             (define rid-401 (string->symbol (string-append "rule-" (number->string counter))))
             (define msg-401 (string-append "Authentication required to " (symbol->string verb) " " label "."))
             (set! acc (cons (rule-def rid-401 'before verb ts cond-401 (list 'refuse 401 msg-401) 15) acc))
             (unless (memq 'users roles)
               (define preds
                 (let loop-p ([rs roles] [pacc '()])
                   (if (null? rs)
                       (reverse pacc)
                       (let ([c (role->cond (car rs))])
                         (loop-p (cdr rs) (if c (cons c pacc) pacc))))))
               (when (pair? preds)
                 (define allowed-pred (if (null? (cdr preds)) (car preds) (cons 'or preds)))
                 (define cond-403 (wrap-policy-cond (list 'and '(flag-is authenticated #t) (list 'not allowed-pred))
                                                    verb ts excl-preds))
                 (define msg-403 (string-append "Insufficient permissions to " (symbol->string verb) " " label "."))
                 (set! counter (+ counter 1))
                 (define rid-403 (string->symbol (string-append "rule-" (number->string counter))))
                 (set! acc (cons (rule-def rid-403 'before verb ts cond-403 (list 'refuse 403 msg-403) 14) acc))))))
         all-policy-keys)))
    (and ok? (safe-reverse acc)))

  (define (validate-understand-pattern pat utok)
    (define len (string-length pat))
    (let loop ([i 0] [slots 0])
      (cond
        [(>= i len) #t]
        [(char=? (string-ref pat i) #\[)
         (define close (bounded-find-char pat #\] (+ i 1) len))
         (cond
           [(not close)
            (fail-tok utok "Unclosed '[' in Understand pattern.")
            #f]
           [(>= slots 2)
            (fail-tok utok "Understand pattern supports at most two [...] slots.")
            #f]
           [else
            (define sname (str-downcase (str-trim (substring pat (+ i 1) close))))
            (if (member sname '("something" "thing" "someone" "person" "room" "noun" "text"))
                (loop (+ close 1) (+ slots 1))
                (begin
                  (fail-tok utok (string-append "Unknown slot '[" sname "]' in Understand pattern."))
                  #f))])]
        [else (loop (+ i 1) slots)])))

  (define (lower-understand-target raw-t)
    (cond
      [(not raw-t) #f]
      [(eq? (car raw-t) 'cardinal) (cadr raw-t)]
      [(memq (car raw-t) '(indef-name ref-name))
       (define sym (words->id (cadr raw-t)))
       (cond
         [(hash-has-key? kinds-hash sym) sym]
         [(and (eq? (car raw-t) 'indef-name)
               (hash-has-key? kinds-hash (singularize-kind-token sym)))
          (singularize-kind-token sym)]
         [else sym])]
      [else #f]))

  (define (pass-8-understand!)
    (define us understand-raw)
    (define acc '())
    (define ok? #t)
    (run-iterative
     (lambda () (and ok? (pair? us)))
     (lambda ()
       (let inner ([k 0])
         (when (and (< k 16) ok? (pair? us))
           (define u (car us))
           (set! us (cdr us))
           (define utok (list-ref u 1))
           (define pat (list-ref u 2))
           (define vraw (list-ref u 3))
           (define dir-raw (list-ref u 4))
           (define ind-raw (list-ref u 5))
           (cond
             [(not (validate-understand-pattern pat utok))
              (set! ok? #f)]
             [vraw
              (define verb (normalize-verb-gerund vraw))
              (define direct (lower-understand-target dir-raw))
              (define indirect (lower-understand-target ind-raw))
              (set! acc (cons (understand-def pat verb direct indirect) acc))
              (inner (+ k 1))]
             [else
              (define sym (lower-understand-target dir-raw))
              (if (or (hash-has-key? things-hash sym)
                      (hash-has-key? rooms-hash sym)
                      (hash-has-key? kinds-hash sym))
                  (begin
                    (set! acc (cons (understand-def pat #f sym #f) acc))
                    (inner (+ k 1)))
                  (begin
                    (fail-tok utok (string-append "Unknown Understand target: " (symbol->string sym)))
                    (set! ok? #f)))])))))
    (and ok? (safe-reverse acc)))

  (define (validate-room-layouts!)
    (define l-ok? #t)
    (for-each
     (lambda (rid)
       (when l-ok?
         (define rvec (hash-ref rooms-hash rid))
         (define rlayout (vector-ref rvec 10))
         (define norm-l (str-downcase (str-trim (if (string? rlayout) rlayout ""))))
         (unless (or (member norm-l registered-builtin-layouts)
                     (hash-has-key? layout-bindings-val norm-l))
           (fail-tok (vector-ref rvec 6)
                     (string-append "Unknown layout \"" rlayout "\" on room/section '" (symbol->string rid) "'."))
           (set! l-ok? #f))))
     room-order)
    l-ok?)

  (define traits-ok? (and pass1-ok? (apply-trait-defaults!)))
  (define phrases-ok? (and traits-ok? (build-and-validate-phrases!)))
  (define kind-defs (and phrases-ok? (pass-2-kinds!)))
  (define compile-spec
    (and kind-defs
         (world-spec title-val intro-val kind-defs '() '() '() '() #f (hasheq))))
  (define rel-defs (and compile-spec (pass-3-relations!)))
  (define pa-ok? (and rel-defs (pass-4-prop-assigns! compile-spec)))
  (define layouts-ok? (and pa-ok? (validate-room-layouts!)))
  (define eh-ok? (and layouts-ok? (pass-5-exits-and-hotspots!)))
  (define thing-insts (and eh-ok? (pass-6-things! compile-spec)))
  (define rule-defs (and thing-insts (pass-7-rules! compile-spec)))
  (define understand-defs (and rule-defs (pass-8-understand!)))
  (define room-defs
    (and understand-defs
         (safe-map (lambda (rid)
                     (define rvec (hash-ref rooms-hash rid))
                     (room-def rid
                               (vector-ref rvec 0)
                               (vector-ref rvec 1)
                               (vector-ref rvec 2)
                               (vector-ref rvec 3)
                               (alist->hasheq (vector-ref rvec 4))
                               (alist->hasheq (vector-ref rvec 5))
                               (vector-ref rvec 7)
                               (vector-ref rvec 8)
                               (alist->hasheq (vector-ref rvec 9))
                               (vector-ref rvec 10)
                               (vector-ref rvec 11)))
                   room-order)))
  (define resolved-status-kinds
    (and room-defs
         (if status-kinds-raw
             (let ([st-tok (car status-kinds-raw)]
                   [kw-list (cadr status-kinds-raw)])
               (let loop-sk ([kws kw-list] [acc '()])
                 (cond
                   [(null? kws) (reverse acc)]
                   [else
                    (define rk (resolve-kind (car kws) st-tok))
                    (and rk (loop-sk (cdr kws) (cons rk acc)))])))
             (let loop-uk ([ks kind-order] [acc '()])
               (cond
                 [(or (null? ks) (= (length acc) 2)) (reverse acc)]
                 [(memq (car ks) '(thing content person scenery map))
                  (loop-uk (cdr ks) acc)]
                 [else
                  (loop-uk (cdr ks) (cons (car ks) acc))])))))
  (define has-content-kind?
    (and compile-spec
         (safe-ormap (lambda (kn)
                       (and (not (eq? kn 'content))
                            (world-kind-is-content? compile-spec kn)))
                     kind-order)))
  (define resolved-default-scope
    (or default-scope-val (if has-content-kind? "all" "room")))
  (define resolved-init-room
    (and resolved-status-kinds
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
                   initial-flags
                   subtitle-val
                   default-mode-val
                   resolved-default-scope
                   theme-val
                   map-title-val
                   soundtrack-val
                   resolved-status-kinds
                   understand-defs
                   design-val
                   companion-prompt-val
                   deploy-surface-val
                   template-val
                   slot-overrides-val
                   layout-bindings-val)))

;; ---------------------------------------------------------------------------
;; Public Compiler Entry Point
;; ---------------------------------------------------------------------------

(define MAX-LSL-SOURCE-BYTES 262144)

(define (string-has-nul? s)
  (if (bounded-find-char s #\nul 0) #t #f))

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

;; ---------------------------------------------------------------------------
;; Deterministic #lang lsl Source Formatter (F12)
;; ---------------------------------------------------------------------------

(struct fmt-item (kind data blank-before? trailing-comment) #:transparent)

(define (fmt-normalize-newlines raw-src)
  (define len (string-length raw-src))
  (define i 0)
  (define span-start 0)
  (define chunks '())
  (define has-cr? #f)
  (run-iterative
   (lambda () (< i len))
   (lambda ()
     (let inner ([k 0])
       (when (and (< k 32) (< i len))
         (define ch (string-ref raw-src i))
         (cond
           [(char=? ch #\return)
            (set! has-cr? #t)
            (when (> i span-start)
              (set! chunks (cons (substring raw-src span-start i) chunks)))
            (set! chunks (cons "\n" chunks))
            (if (and (< (+ i 1) len) (char=? (string-ref raw-src (+ i 1)) #\newline))
                (set! i (+ i 2))
                (set! i (+ i 1)))
            (set! span-start i)
            (inner (+ k 1))]
           [else
            (set! i (+ i 1))
            (inner (+ k 1))])))))
  (cond
    [(not has-cr?) raw-src]
    [else
     (when (> len span-start)
       (set! chunks (cons (substring raw-src span-start len) chunks)))
     (safe-string-append (safe-reverse chunks))]))

(define (fmt-trim-right-ws s)
  (define len (string-length s))
  (define end len)
  (run-iterative
   (lambda () (and (> end 0) (let ([c (string-ref s (- end 1))])
                               (or (char=? c #\space) (char=? c #\tab)))))
   (lambda ()
     (let inner ([k 0])
       (when (and (< k 32) (> end 0)
                  (let ([c (string-ref s (- end 1))])
                    (or (char=? c #\space) (char=? c #\tab))))
         (set! end (- end 1))
         (inner (+ k 1))))))
  (if (= end len) s (substring s 0 end)))

(define (fmt-capitalize-word w)
  (define len (string-length w))
  (if (= len 0)
      w
      (string-append (string-upcase (substring w 0 1))
                     (str-downcase (substring w 1 len)))))

(define (fmt-normalize-directive raw-text)
  (define trimmed (fmt-trim-right-ws raw-text))
  (define parts (str-split-ws trimmed))
  (if (and (= (length parts) 2)
           (string=? (car parts) "#lang")
           (string=? (str-downcase (cadr parts)) "lsl"))
      "#lang lsl"
      trimmed))

(define (fmt-group-raw-items raw-toks)
  (define vec (list->vector raw-toks))
  (define len (vector-length vec))
  (define items '())
  (define nl-count 0)
  (define i 0)

  (run-iterative
   (lambda () (< i len))
   (lambda ()
     (let outer ([step 0])
       (when (and (< step 16) (< i len))
         (define rt (vector-ref vec i))
         (define kind (rtok-kind rt))
         (cond
           [(eq? kind 'NEWLINE)
            (set! nl-count (+ nl-count 1))
            (set! i (+ i 1))
            (outer (+ step 1))]
           [(eq? kind 'SPACE)
            (set! i (+ i 1))
            (outer (+ step 1))]
           [(eq? kind 'DIRECTIVE)
            (set! items (cons (fmt-item 'directive (fmt-normalize-directive (rtok-text rt)) (>= nl-count 2) #f) items))
            (set! nl-count 0)
            (set! i (+ i 1))
            (outer (+ step 1))]
           [(eq? kind 'COMMENT)
            (set! items (cons (fmt-item 'comment (fmt-trim-right-ws (rtok-text rt)) (>= nl-count 2) #f) items))
            (set! nl-count 0)
            (set! i (+ i 1))
            (outer (+ step 1))]
           [else
            (define blank? (>= nl-count 2))
            (define stmt-acc '())
            (define done-stmt? #f)
            (run-iterative
             (lambda () (and (not done-stmt?) (< i len)))
             (lambda ()
               (let sinner ([m 0])
                 (when (and (< m 32) (not done-stmt?) (< i len))
                   (define cur (vector-ref vec i))
                   (define ck (rtok-kind cur))
                   (cond
                     [(memq ck '(SPACE NEWLINE))
                      (set! i (+ i 1))
                      (sinner (+ m 1))]
                     [(eq? ck 'COMMENT)
                      (set! stmt-acc
                            (cons (rtok 'INLINE-COMMENT
                                        (fmt-trim-right-ws (rtok-text cur))
                                        (rtok-line cur)
                                        (rtok-col cur)
                                        #t)
                                  stmt-acc))
                      (set! i (+ i 1))
                      (sinner (+ m 1))]
                     [(eq? ck 'DOT)
                      (set! stmt-acc (cons cur stmt-acc))
                      (set! i (+ i 1))
                      (set! done-stmt? #t)]
                     [else
                      (set! stmt-acc (cons cur stmt-acc))
                      (set! i (+ i 1))
                      (sinner (+ m 1))])))))
            ;; Check for trailing inline comment on the same line after '.'
            (define trailing #f)
            (let skip-sp ()
              (when (and (< i len) (eq? (rtok-kind (vector-ref vec i)) 'SPACE))
                (set! i (+ i 1))
                (skip-sp)))
            (when (and (< i len) (eq? (rtok-kind (vector-ref vec i)) 'COMMENT))
              (set! trailing (fmt-trim-right-ws (rtok-text (vector-ref vec i))))
              (set! i (+ i 1)))
            (set! items (cons (fmt-item 'stmt (safe-reverse stmt-acc) blank? trailing) items))
            (set! nl-count 0)
            (outer (+ step 1))])))))
  (safe-reverse items))

(define (fmt-join-line-tokens toks [cont-indent "  "])
  (define acc '())
  (define prev #f)
  (define cur toks)
  (run-iterative
   (lambda () (pair? cur))
   (lambda ()
     (let inner ([k 0])
       (when (and (< k 32) (pair? cur))
         (define rt (car cur))
         (define kind (rtok-kind rt))
         (define txt (rtok-text rt))
         (define prev-kind (and prev (rtok-kind prev)))
         (define sep
           (cond
             [(not prev) ""]
             [(eq? prev-kind 'INLINE-COMMENT)
              (string-append "\n" cont-indent)]
             [(memq kind '(DOT COLON COMMA RPAREN)) ""]
             [(eq? prev-kind 'LPAREN) ""]
             [(eq? kind 'INLINE-COMMENT) " "]
             [(eq? kind 'LPAREN) (if (eq? prev-kind 'LPAREN) "" " ")]
             [else " "]))
         (unless (string=? sep "")
           (set! acc (cons sep acc)))
         (set! acc (cons txt acc))
         (set! prev rt)
         (set! cur (cdr cur))
         (inner (+ k 1))))))
  (safe-string-append (safe-reverse acc)))

(define (fmt-normalize-stmt-tokens stmt-toks)
  (define words-only
    (safe-filter (lambda (rt) (not (eq? (rtok-kind rt) 'INLINE-COMMENT))) stmt-toks))
  (define n (length words-only))
  (define (w-at idx) (if (and (>= idx 0) (< idx n)) (rtok-text (list-ref words-only idx)) ""))
  (define (lw-at idx) (str-downcase (w-at idx)))
  (define (k-at idx) (if (and (>= idx 0) (< idx n)) (rtok-kind (list-ref words-only idx)) #f))

  (define lw0 (lw-at 0))
  (define lw1 (lw-at 1))
  (define lw2 (lw-at 2))

  (define stmt-cat
    (cond
      [(and (member lw0 '("title" "intro" "subtitle" "theme" "soundtrack" "design" "template"))
            (string=? (w-at 1) "is")
            (eq? (k-at 2) 'STRING))
       'meta-str]
      [(and (string=? lw0 "layout") (eq? (k-at 1) 'STRING) (string=? lw2 "uses"))
       'layout-stmt]
      [(and (string=? lw0 "slot") (eq? (k-at 1) 'STRING) (string=? lw2 "is"))
       'slot-stmt]
      [(and (string=? lw0 "deploy") (string=? lw1 "as"))
       'meta-two]
      [(and (string=? lw0 "default") (member lw1 '("mode" "scope")) (string=? (w-at 2) "is"))
       'meta-two]
      [(and (string=? lw0 "map") (string=? lw1 "title") (string=? (w-at 2) "is"))
       'meta-two]
      [(and (string=? lw0 "companion") (string=? lw1 "prompt") (string=? (w-at 2) "is"))
       'meta-two]
      [(and (string=? lw0 "status") (string=? lw1 "shows"))
       'status-shows]
      [(and (string=? lw0 "include") (not (member (w-at 1) '("is" "relates"))))
       'include]
      [(and (string=? lw0 "understand") (not (member (w-at 1) '("is" "relates"))))
       'understand]
      [(and (string=? lw0 "every") (string=? lw1 "turn") (member (w-at 2) '("when" ":")))
       'every]
      [(and (string=? lw0 "allow") (not (member (w-at 1) '("is" "relates"))))
       'allow]
      [(and (string=? lw0 "to") (not (member (w-at 1) '("is" "relates"))))
       'to]
      [(and (member lw0 '("before" "after" "check" "instead" "carry" "report"))
            (not (member (w-at 1) '("is" "relates"))))
       'rule]
      [(member (w-at 0) '("A" "An" "a" "an"))
       'a-decl]
      [(member (w-at 0) '("The" "the"))
       'the-stmt]
      [(and (member lw0 hl-exit-dirs-list) (string=? (w-at 1) "of"))
       'dir-exit]
      [else 'general]))

  ;; Collect To params if To statement so they stay verbatim in To body
  (define to-param-set
    (if (eq? stmt-cat 'to)
        (let ([pset (hasheq)] [in-p? #f])
          (let loop ([ts words-only])
            (cond
              [(null? ts) pset]
              [(eq? (rtok-kind (car ts)) 'COLON) pset]
              [(eq? (rtok-kind (car ts)) 'LPAREN) (set! in-p? #t) (loop (cdr ts))]
              [(eq? (rtok-kind (car ts)) 'RPAREN) pset]
              [(and in-p? (eq? (rtok-kind (car ts)) 'WORD))
               (set! pset (hash-set pset (normalize-id (rtok-text (car ts))) #t))
               (loop (cdr ts))]
              [else (loop (cdr ts))])))
        (hasheq)))

  (define (with-text rt new-txt)
    (rtok (rtok-kind rt) new-txt (rtok-line rt) (rtok-col rt) (rtok-closed? rt)))

  ;; State machine over stmt-toks (preserving INLINE-COMMENTs in place)
  (define seen-non-comment 0)
  (define in-body? #f)
  (define body-paren-depth 0)
  (define body-at-effect-head? #f)
  (define body-in-if-cond? #f)
  (define body-eff-kind #f)
  (define in-when? #f)
  (define in-count-cond? #f)
  (define expect-rule-verb? #f)
  (define saw-rule-target-word? #f)
  (define saw-rule-prep? #f)
  (define allow-stage 'roles)
  (define saw-allow-go? #f)
  (define allow-expect-verb? #f)
  (define allow-after-comma? #f)
  (define after-as? #f)
  (define expect-und-verb? #f)
  (define saw-und-target-word? #f)
  (define saw-und-prep? #f)
  (define in-with-props? #f)
  (define with-expect-prop? #f)
  (define is-prop-assign?
    (and (eq? stmt-cat 'the-stmt)
         (not (member (w-at 1) '("player" "hotspot")))
         (or (string=? (w-at 2) "of")
             (and (string=? lw1 "visual") (string=? lw2 "prompt") (string=? (w-at 3) "of")))))
  (define in-trait-decl? #f)
  (define is-rel-decl?
    (let loop ([ts words-only])
      (cond
        [(null? ts) #f]
        [(and (eq? (rtok-kind (car ts)) 'WORD)
              (string=? (rtok-text (car ts)) "relates"))
         #t]
        [else (loop (cdr ts))])))

  (define (normalize-cond-word idx txt lw)
    (cond
      [(string=? lw "or")
       (set! in-count-cond? #f)
       "or"]
      [(or (string=? txt "and") (string=? txt "is"))
       (set! in-count-cond? #f)
       txt]
      [(string=? lw "player's") "player's"]
      [(and (string=? lw "carries") (> idx 0) (string=? (w-at (- idx 1)) "player"))
       "carries"]
      [(and (string=? lw "count") (string=? (w-at (+ idx 1)) "of"))
       (set! in-count-cond? #t)
       "count"]
      [(and in-count-cond? (string=? lw "inventory") (> idx 0) (string=? (w-at (- idx 1)) "in"))
       "inventory"]
      [(and (member lw '("least" "most")) (> idx 0) (string=? (w-at (- idx 1)) "at"))
       lw]
      [else txt]))

  (define (normalize-allow-target-word idx txt lw)
    (if (and (member lw '("everything" "all" "anything"))
             (or (eq? (k-at (+ idx 1)) 'DOT)
                 (eq? (k-at (+ idx 1)) 'COMMA)
                 (string=? (w-at (+ idx 1)) "and")))
        lw
        txt))

  (define out-rev '())
  (define cur stmt-toks)
  (run-iterative
   (lambda () (pair? cur))
   (lambda ()
     (let inner ([k 0])
       (when (and (< k 32) (pair? cur))
         (define rt (car cur))
         (define kind (rtok-kind rt))
         (define txt (rtok-text rt))
         (cond
           [(eq? kind 'INLINE-COMMENT)
            (set! out-rev (cons rt out-rev))]
           [(eq? kind 'COLON)
            (set! in-body? #t)
            (set! body-paren-depth 0)
            (set! body-at-effect-head? #t)
            (set! body-in-if-cond? #f)
            (set! body-eff-kind #f)
            (set! in-when? #f)
            (set! in-count-cond? #f)
            (set! expect-rule-verb? #f)
            (set! seen-non-comment (+ seen-non-comment 1))
            (set! out-rev (cons rt out-rev))]
           [(not (eq? kind 'WORD))
            (when in-body?
              (cond
                [(eq? kind 'LPAREN)
                 (set! body-paren-depth (+ body-paren-depth 1))
                 (set! body-at-effect-head? #f)]
                [(eq? kind 'RPAREN)
                 (when (> body-paren-depth 0)
                   (set! body-paren-depth (- body-paren-depth 1)))
                 (set! body-at-effect-head? #f)]
                [else
                 (set! body-at-effect-head? #f)]))
            (when (and in-with-props? (memq kind '(STRING NUMBER)))
              (set! with-expect-prop? #f))
            (when (and (eq? stmt-cat 'allow) (eq? allow-stage 'verbs) (eq? kind 'COMMA))
              (set! allow-expect-verb? #t)
              (set! allow-after-comma? #t))
            (set! seen-non-comment (+ seen-non-comment 1))
            (set! out-rev (cons rt out-rev))]
           [else
            (define idx seen-non-comment)
            (set! seen-non-comment (+ seen-non-comment 1))
            (define lw (str-downcase txt))
            (define new-txt
              (cond
                ;; Starter token 0
                [(= idx 0)
                 (cond
                   [(not (eq? stmt-cat 'general))
                    (when (eq? stmt-cat 'rule)
                      (set! expect-rule-verb? #t))
                    (fmt-capitalize-word txt)]
                   [else txt])]
                ;; After ':' body (rule / every / to)
                [in-body?
                 (cond
                   [(and (not body-at-effect-head?)
                         (hash-has-key? to-param-set (normalize-id txt))
                         (not (member txt '("true" "false"))))
                    txt]
                   [(> body-paren-depth 0)
                    txt]
                   [body-at-effect-head?
                    (set! body-at-effect-head? #f)
                    (cond
                      [(string=? lw "if")
                       (set! body-in-if-cond? #t)
                       (set! in-count-cond? #f)
                       (set! body-eff-kind #f)
                       "if"]
                      [(string=? lw "teleport")
                       (set! body-eff-kind 'teleport)
                       "teleport"]
                      [(string=? lw "increase")
                       (set! body-eff-kind 'increase)
                       "increase"]
                      [(string=? lw "decrease")
                       (set! body-eff-kind 'decrease)
                       "decrease"]
                      [(string=? lw "clamp")
                       (set! body-eff-kind 'clamp)
                       "clamp"]
                      [(string=? lw "move")
                       (set! body-eff-kind 'move)
                       "move"]
                      [(member lw '("roll" "remove" "consume" "open"))
                       (set! body-eff-kind #f)
                       lw]
                      [else
                       (set! body-eff-kind #f)
                       txt])]
                   [body-in-if-cond?
                    (cond
                      [(string=? lw "then")
                       (set! body-in-if-cond? #f)
                       (set! in-count-cond? #f)
                       (set! body-at-effect-head? #t)
                       (set! body-eff-kind #f)
                       "then"]
                      [else
                       (normalize-cond-word idx txt lw)])]
                   [(and (eq? body-eff-kind 'clamp-between) (string=? txt "and"))
                    (set! body-eff-kind #f)
                    "and"]
                   [(string=? txt "and")
                    (set! body-at-effect-head? #t)
                    (set! body-eff-kind #f)
                    "and"]
                   [(member lw '("otherwise" "else"))
                    (set! body-at-effect-head? #t)
                    (set! body-eff-kind #f)
                    lw]
                   [(and (eq? body-eff-kind 'teleport) (string=? txt "to"))
                    (set! body-eff-kind 'teleport-to)
                    "to"]
                   [(and (eq? body-eff-kind 'teleport-to) (string=? lw "world"))
                    (set! body-eff-kind #f)
                    "world"]
                   [(and (eq? body-eff-kind 'increase) (string=? lw "up") (string=? (w-at (+ idx 1)) "to"))
                    "up"]
                   [(and (eq? body-eff-kind 'decrease) (string=? lw "down") (string=? (w-at (+ idx 1)) "to"))
                    "down"]
                   [(and (eq? body-eff-kind 'clamp) (string=? lw "between"))
                    (set! body-eff-kind 'clamp-between)
                    "between"]
                   [(and (eq? body-eff-kind 'move) (string=? txt "to"))
                    (set! body-eff-kind 'move-to)
                    "to"]
                   [(and (eq? body-eff-kind 'move-to)
                         (string=? lw "inventory")
                         (or (eq? (k-at (+ idx 1)) 'DOT)
                             (string=? (w-at (+ idx 1)) "and")
                             (member (lw-at (+ idx 1)) '("otherwise" "else"))))
                    (set! body-eff-kind #f)
                    "inventory"]
                   [(string=? lw "player's") "player's"]
                   [else txt])]
                ;; meta-str / meta-two / include / status-shows
                [(eq? stmt-cat 'meta-str) txt]
                [(eq? stmt-cat 'layout-stmt)
                 (cond
                   [(and (= idx 2) (string=? lw "uses")) "uses"]
                   [(and (= idx 3) (string=? lw "template")) "template"]
                   [else txt])]
                [(eq? stmt-cat 'slot-stmt)
                 (if (and (= idx 2) (string=? lw "is")) "is" txt)]
                [(eq? stmt-cat 'meta-two)
                 (if (and (= idx 1) (member lw '("mode" "scope" "title" "prompt"))) lw txt)]
                [(eq? stmt-cat 'status-shows)
                 (if (and (= idx 1) (string=? lw "shows")) "shows" txt)]
                [(eq? stmt-cat 'include) txt]
                ;; Allow clause
                [(eq? stmt-cat 'allow)
                 (cond
                   [(eq? allow-stage 'roles)
                    (cond
                      [(string=? txt "to")
                       (set! allow-stage 'verbs)
                       (set! allow-expect-verb? #t)
                       (set! allow-after-comma? #f)
                       "to"]
                      [(string=? txt "and") "and"]
                      [(member lw (cons "super" hl-role-words-list)) lw]
                      [else txt])]
                   [(eq? allow-stage 'verbs)
                    (cond
                      [allow-expect-verb?
                       (cond
                         [(and allow-after-comma? (string=? txt "and"))
                          (set! allow-after-comma? #f)
                          "and"]
                         [(member lw hl-allow-verb-words-list)
                          (set! allow-expect-verb? #f)
                          (set! allow-after-comma? #f)
                          (when (member lw hl-allow-go-verbs-list)
                            (set! saw-allow-go? #t))
                          lw]
                         [else
                          (set! allow-expect-verb? #f)
                          (set! allow-after-comma? #f)
                          (set! allow-stage 'targets)
                          (normalize-allow-target-word idx txt lw)])]
                      [(and (string=? txt "and")
                            (eq? (k-at (+ idx 1)) 'WORD)
                            (member (lw-at (+ idx 1)) hl-allow-verb-words-list))
                       (set! allow-expect-verb? #t)
                       (set! allow-after-comma? #f)
                       "and"]
                      [(and saw-allow-go? (string=? txt "to"))
                       (set! allow-stage 'targets)
                       "to"]
                      [else
                       (set! allow-stage 'targets)
                       (normalize-allow-target-word idx txt lw)])]
                   [else
                    (normalize-allow-target-word idx txt lw)])]
                ;; Understand clause
                [(eq? stmt-cat 'understand)
                 (cond
                   [(and (not after-as?) (string=? lw "as"))
                    (set! after-as? #t)
                    (set! expect-und-verb? #t)
                    "as"]
                   [after-as?
                    (cond
                      [(and expect-und-verb? (understand-known-verb? txt))
                       (set! expect-und-verb? #f)
                       lw]
                      [(and (not expect-und-verb?)
                            saw-und-target-word?
                            (not saw-und-prep?)
                            (or (string=? lw "about")
                                (member txt '("to" "on" "with" "at" "from" "in"))))
                       (set! saw-und-prep? #t)
                       (if (string=? lw "about") "about" txt)]
                      [else
                       (set! expect-und-verb? #f)
                       (set! saw-und-target-word? #t)
                       txt])]
                   [else txt])]
                ;; To header
                [(eq? stmt-cat 'to) txt]
                ;; Every turn header
                [(eq? stmt-cat 'every)
                 (cond
                   [(and (= idx 1) (string=? lw "turn")) "turn"]
                   [(string=? txt "when")
                    (set! in-when? #t)
                    (set! in-count-cond? #f)
                    "when"]
                   [in-when? (normalize-cond-word idx txt lw)]
                   [else txt])]
                ;; Rule header (Before / Check / Instead / Carry out / Report)
                [(eq? stmt-cat 'rule)
                 (cond
                   [(and (= idx 1) (string=? lw0 "instead") (string=? lw "of")) "of"]
                   [(and (= idx 1) (string=? lw0 "carry") (string=? lw "out")) "out"]
                   [expect-rule-verb?
                    (set! expect-rule-verb? #f)
                    lw]
                   [(string=? txt "when")
                    (set! in-when? #t)
                    (set! in-count-cond? #f)
                    "when"]
                   [in-when? (normalize-cond-word idx txt lw)]
                   [(and saw-rule-target-word?
                         (not saw-rule-prep?)
                         (or (string=? lw "about")
                             (member txt '("to" "on" "with" "at" "from" "in"))))
                    (set! saw-rule-prep? #t)
                    (if (string=? lw "about") "about" txt)]
                   [else
                    (set! saw-rule-target-word? #t)
                    txt])]
                ;; A/An kind/has/trait decl
                [(eq? stmt-cat 'a-decl)
                 (cond
                   [(and (string=? txt "is") (not (member (w-at (+ idx 1)) '("a" "an"))))
                    (set! in-trait-decl? #t)
                    "is"]
                   [in-trait-decl?
                    (if (member lw hl-traits-list) lw txt)]
                   [else txt])]
                ;; The ... statements
                [(eq? stmt-cat 'the-stmt)
                 (cond
                   [(and (= idx 1)
                         (string=? lw "exit")
                         (member (lw-at 2) hl-exit-dirs-list)
                         (string=? (w-at 3) "of"))
                    "exit"]
                   [(and (= idx 2)
                         (string=? lw1 "exit")
                         (member lw hl-exit-dirs-list)
                         (string=? (w-at 3) "of"))
                    lw]
                   [(and is-prop-assign?
                         (= idx 1)
                         (string=? lw1 "visual")
                         (string=? lw2 "prompt"))
                    "visual"]
                   [(and is-prop-assign?
                         (= idx 2)
                         (string=? lw1 "visual")
                         (string=? lw2 "prompt"))
                    "prompt"]
                   [else txt])]
                ;; Dir of Room is Room2 & Relations stay verbatim after starter
                [(or (eq? stmt-cat 'dir-exit) is-rel-decl?) txt]
                ;; General Room/Thing declarations: only normalize 'visual prompt' in 'with' prop init
                [else
                 (cond
                   [(and in-with-props? with-expect-prop?)
                    (cond
                      [(and (string=? lw "visual") (string=? (lw-at (+ idx 1)) "prompt"))
                       "visual"]
                      [(and (> idx 0)
                            (string=? (lw-at (- idx 1)) "visual")
                            (string=? lw "prompt"))
                       (set! with-expect-prop? #f)
                       "prompt"]
                      [else
                       (set! with-expect-prop? #f)
                       txt])]
                   [(string=? txt "with")
                    (set! in-with-props? #t)
                    (set! with-expect-prop? #t)
                    "with"]
                   [(and in-with-props? (string=? txt "and"))
                    (set! with-expect-prop? #t)
                    "and"]
                   [else txt])]))
            (set! out-rev (cons (with-text rt new-txt) out-rev))])
         (set! cur (cdr cur))
         (inner (+ k 1))))))
  (values (safe-reverse out-rev) (memq stmt-cat '(rule every to))))

(define (fmt-split-body-effects body-toks)
  (define effects '())
  (define cur-eff '())
  (define paren-depth 0)
  (define at-eff-head? #t)
  (define in-if-cond? #f)
  (define in-clamp? #f)
  (define in-clamp-between? #f)
  (define has-inline-comment? #f)
  (define colon-comments '())
  (define seen-eff-tok? #f)

  (define cur body-toks)
  (run-iterative
   (lambda () (pair? cur))
   (lambda ()
     (let inner ([k 0])
       (when (and (< k 32) (pair? cur))
         (define rt (car cur))
         (define kind (rtok-kind rt))
         (define txt (rtok-text rt))
         (cond
           [(eq? kind 'INLINE-COMMENT)
            (set! has-inline-comment? #t)
            (if (not seen-eff-tok?)
                (set! colon-comments (cons rt colon-comments))
                (set! cur-eff (cons rt cur-eff)))]
           [(eq? kind 'LPAREN)
            (set! seen-eff-tok? #t)
            (set! at-eff-head? #f)
            (set! paren-depth (+ paren-depth 1))
            (set! cur-eff (cons rt cur-eff))]
           [(eq? kind 'RPAREN)
            (set! seen-eff-tok? #t)
            (set! at-eff-head? #f)
            (when (> paren-depth 0)
              (set! paren-depth (- paren-depth 1)))
            (set! cur-eff (cons rt cur-eff))]
           [(and (eq? kind 'WORD) (= paren-depth 0))
            (set! seen-eff-tok? #t)
            (define lw (str-downcase txt))
            (cond
              [at-eff-head?
               (set! at-eff-head? #f)
               (when (string=? lw "if")
                 (set! in-if-cond? #t))
               (when (string=? lw "clamp")
                 (set! in-clamp? #t))
               (set! cur-eff (cons rt cur-eff))]
              [in-if-cond?
               (when (string=? lw "then")
                 (set! in-if-cond? #f)
                 (set! at-eff-head? #t))
               (set! cur-eff (cons rt cur-eff))]
              [(and in-clamp? (string=? lw "between"))
               (set! in-clamp? #f)
               (set! in-clamp-between? #t)
               (set! cur-eff (cons rt cur-eff))]
              [(and (string=? txt "and") in-clamp-between?)
               (set! in-clamp-between? #f)
               (set! cur-eff (cons rt cur-eff))]
              [(string=? txt "and")
               (set! in-clamp? #f)
               (set! in-clamp-between? #f)
               (set! at-eff-head? #t)
               ;; Check if immediate next token in cur is INLINE-COMMENT (attach to this effect's 'and' line)
               (define post-and-comment #f)
               (when (and (pair? (cdr cur)) (eq? (rtok-kind (cadr cur)) 'INLINE-COMMENT))
                 (set! post-and-comment (cadr cur))
                 (set! has-inline-comment? #t)
                 (set! cur (cdr cur)))
               (set! effects (cons (cons (safe-reverse cur-eff) post-and-comment) effects))
               (set! cur-eff '())]
              [(member lw '("otherwise" "else"))
               (set! in-clamp? #f)
               (set! in-clamp-between? #f)
               (set! at-eff-head? #t)
               (set! cur-eff (cons rt cur-eff))]
              [else
               (set! cur-eff (cons rt cur-eff))])]
           [else
            (set! seen-eff-tok? #t)
            (set! at-eff-head? #f)
            (set! cur-eff (cons rt cur-eff))])
         (set! cur (cdr cur))
         (inner (+ k 1))))))
  (when (or (pair? cur-eff) (null? effects))
    (set! effects (cons (cons (safe-reverse cur-eff) #f) effects)))
  (values (safe-reverse colon-comments) (safe-reverse effects) has-inline-comment?))

(define (fmt-drop-trailing-body-comment norm-toks)
  ;; Remove the single INLINE-COMMENT immediately preceding the final DOT
  (define rev (safe-reverse norm-toks))
  (if (and (pair? rev)
           (eq? (rtok-kind (car rev)) 'DOT)
           (pair? (cdr rev))
           (eq? (rtok-kind (cadr rev)) 'INLINE-COMMENT))
      (safe-reverse (cons (car rev) (cddr rev)))
      norm-toks))

(define (fmt-format-stmt stmt-toks trailing-comment)
  (define-values (norm-toks has-colon-stmt?) (fmt-normalize-stmt-tokens stmt-toks))
  (define colon-split
    (if has-colon-stmt?
        (let loop ([ts norm-toks] [hdr '()])
          (cond
            [(null? ts) #f]
            [(eq? (rtok-kind (car ts)) 'COLON)
             (cons (safe-reverse (cons (car ts) hdr)) (cdr ts))]
            [else (loop (cdr ts) (cons (car ts) hdr))]))
        #f))
  (define eff-trailing trailing-comment)
  (define base-str
    (cond
      [(not colon-split)
       (fmt-join-line-tokens norm-toks)]
      [else
       (define hdr-toks (car colon-split))
       (define rest-toks (cdr colon-split))
       ;; Strip final DOT from rest-toks
       (define body-without-dot
         (let ([rev (safe-reverse rest-toks)])
           (if (and (pair? rev) (eq? (rtok-kind (car rev)) 'DOT))
               (safe-reverse (cdr rev))
               rest-toks)))
       (define-values (colon-comments effects has-inline-comment?)
         (fmt-split-body-effects body-without-dot))
       (define n-eff (length effects))
       ;; If < 3 effects and the only body inline comment is right before '.', hoist it past '.' so Pass 1 === Pass 2
       (define single-end-body-cmt
         (and (< n-eff 3)
              (null? colon-comments)
              (let ([rb (safe-reverse body-without-dot)])
                (and (pair? rb)
                     (eq? (rtok-kind (car rb)) 'INLINE-COMMENT)
                     (not (ormap (lambda (rt) (eq? (rtok-kind rt) 'INLINE-COMMENT)) (cdr rb)))
                     (car rb)))))
       (cond
         [(and (< n-eff 3) (not has-inline-comment?))
          (fmt-join-line-tokens norm-toks)]
         [single-end-body-cmt
          (set! eff-trailing
                (if trailing-comment
                    (string-append (rtok-text single-end-body-cmt) " " trailing-comment)
                    (rtok-text single-end-body-cmt)))
          (fmt-join-line-tokens (fmt-drop-trailing-body-comment norm-toks))]
         [else
          (define hdr-str
            (fmt-join-line-tokens (safe-append hdr-toks colon-comments)))
          (define line-chunks (list hdr-str))
          (let loop-e ([es effects])
            (when (pair? es)
              (define e-pair (car es))
              (define e-toks (car e-pair))
              (define e-cmt (cdr e-pair))
              (define last? (null? (cdr es)))
              ;; Strip all consecutive trailing INLINE-COMMENT tokens from e-toks
              (define-values (clean-e-toks end-cmts)
                (let loop-end ([r (safe-reverse e-toks)] [cmts '()])
                  (if (and (pair? r) (eq? (rtok-kind (car r)) 'INLINE-COMMENT))
                      (loop-end (cdr r) (cons (rtok-text (car r)) cmts))
                      (values (safe-reverse r) cmts))))
              (define eff-core (fmt-join-line-tokens clean-e-toks "  "))
              (define end-cmt-count (length end-cmts))
              (cond
                [(and (= end-cmt-count 1)
                      (not e-cmt)
                      (not (and last? trailing-comment)))
                 (define end-cmt (car end-cmts))
                 (set! line-chunks
                       (cons (string-append "\n  " eff-core (if last? "." " and") " " end-cmt)
                             line-chunks))]
                [(> end-cmt-count 0)
                 (define cmt-lines
                   (safe-string-append
                    (safe-map (lambda (c) (string-append "\n  " c)) end-cmts)))
                 (define end-line
                   (string-append "\n  "
                                  (if last? "." "and")
                                  (if e-cmt (string-append " " (rtok-text e-cmt)) "")))
                 (set! line-chunks
                       (cons (string-append "\n  " eff-core cmt-lines end-line)
                             line-chunks))]
                [else
                 (define line-end (if last? "." " and"))
                 (define cmt-str
                   (if e-cmt (string-append " " (rtok-text e-cmt)) ""))
                 (set! line-chunks
                       (cons (string-append "\n  " eff-core line-end cmt-str) line-chunks))])
              (loop-e (cdr es))))
          (safe-string-append (safe-reverse line-chunks))])]))
  (if eff-trailing
      (string-append base-str " " eff-trailing)
      base-str))

(define (format-lsl-source raw-src)
  (cond
    [(not (string? raw-src))
     (lsl-format-result #f #f (list (lsl-compile-error 1 1 "Source must be a string.")))]
    [(> (string-length raw-src) MAX-LSL-SOURCE-BYTES)
     (lsl-format-result #f #f (list (lsl-compile-error 1 1 "Source exceeds maximum size limit (256 KB).")))]
    [(string-has-nul? raw-src)
     (lsl-format-result #f #f (list (lsl-compile-error 1 1 "Source contains disallowed NUL byte.")))]
    [else
     (define norm-src (fmt-normalize-newlines raw-src))
     (define err-box (box '()))
     (define (add-err! line col msg)
       (set-box! err-box (append (unbox err-box) (list (lsl-compile-error line col msg)))))
     (define tokens (lex-lsl norm-src add-err!))
     (when (and (not tokens) (null? (unbox err-box)))
       (add-err! 1 1 "Lexer failed."))
     (define ast (and tokens (parse-tokens tokens add-err!)))
     (when (and tokens (not ast) (null? (unbox err-box)))
       (add-err! 1 1 "Parser failed."))
     (define errors (unbox err-box))
     (cond
       [(or (not tokens) (not ast) (pair? errors))
        (lsl-format-result #f #f errors)]
       [else
        (define raw-toks (lex-lsl-lossless-raw norm-src))
        (define items (fmt-group-raw-items raw-toks))
        (cond
          [(null? items)
           (lsl-format-result #t "" '())]
          [else
           (define out-chunks '())
           (define prev-kind #f)
           (define cur items)
           (run-iterative
            (lambda () (pair? cur))
            (lambda ()
              (let inner ([k 0])
                (when (and (< k 16) (pair? cur))
                  (define it (car cur))
                  (define kind (fmt-item-kind it))
                  (define blank-before? (fmt-item-blank-before? it))
                  (define sep
                    (cond
                      [(not prev-kind) ""]
                      [(eq? prev-kind 'directive) "\n\n"]
                      [(and (eq? kind 'comment) (eq? prev-kind 'stmt)) "\n\n"]
                      [blank-before? "\n\n"]
                      [else "\n"]))
                  (define rendered
                    (cond
                      [(or (eq? kind 'directive) (eq? kind 'comment))
                       (fmt-item-data it)]
                      [else
                       (fmt-format-stmt (fmt-item-data it) (fmt-item-trailing-comment it))]))
                  (set! out-chunks (cons rendered (cons sep out-chunks)))
                  (set! prev-kind kind)
                  (set! cur (cdr cur))
                  (inner (+ k 1))))))
           (set! out-chunks (cons "\n" out-chunks))
           (lsl-format-result #t (safe-string-append (safe-reverse out-chunks)) '())])])]))
