#lang racket/base

;; Portable Runtime #lang lsl Lexer, Parser & IR Compiler.
;; Compiles #lang lsl source strings into core/world.rkt `world-spec` structs
;; using strictly racket/base so both Racket CS and RacketScript execute it cleanly.

(require "world.rkt")

(provide
 (struct-out lsl-compile-error)
 (struct-out lsl-compile-result)
 tokenize-lsl-source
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
;; Lexer (Tracks Exact 1-Based Line & Column; O(log N) Stack-Safe)
;; ---------------------------------------------------------------------------

(define (lex-lsl src add-err!)
  (define len (string-length src))
  (define i 0)
  (define line 1)
  (define col 1)
  (define acc '())
  (define aborted? #f)

  (define (lex-string!)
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
                 (sinner (+ k 1))])]))))))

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
;; Lossless Syntax Highlighter Tokenizer (100% Source Reconstruction)
;; ---------------------------------------------------------------------------

(define (tok-highlight-category t raw-word)
  (define ty (tok-type t))
  (cond
    [(eq? ty 'CARDINAL) "direction"]
    [(eq? ty 'TYPE) "type"]
    [(eq? ty 'BOOL) "boolean"]
    [(eq? ty 'DOT) "punctuation"]
    [(eq? ty 'COLON) "punctuation"]
    [(eq? ty 'COMMA) "punctuation"]
    [(eq? ty 'STRING) "string"]
    [(eq? ty 'NUMBER) "number"]
    [(eq? ty 'WORD)
     (define lw (str-downcase raw-word))
     (cond
       [(or (string=? lw "north")
            (string=? lw "south")
            (string=? lw "east")
            (string=? lw "west"))
        "direction"]
       [(or (string=? lw "include")
            (string=? lw "default")
            (string=? lw "mode")
            (string=? lw "route")
            (string=? lw "now")
            (string=? lw "say"))
        "keyword"]
       [else "identifier"])]
    [else "keyword"]))

(define (tokenize-lsl-source src)
  (define input (if (string? src) src ""))
  (define len (string-length input))
  (define i 0)
  (define line 1)
  (define col 1)
  (define acc '())

  (define (push-tok! cat start-idx end-idx start-line start-col)
    (when (> end-idx start-idx)
      (set! acc
            (cons (hasheq 'type cat
                          'text (substring input start-idx end-idx)
                          'line start-line
                          'col start-col)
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
            (push-tok! "whitespace" start-i i start-line start-col)
            (set! line (+ line 1))
            (set! col 1)
            (outer (+ step 1))]
           [(char-whitespace? ch)
            (define j (+ i 1))
            (run-iterative
             (lambda ()
               (and (< j len)
                    (let ([c (string-ref input j)])
                      (and (char-whitespace? c) (not (char=? c #\newline))))))
             (lambda ()
               (let inner ([m 0])
                 (when (and (< m 32)
                            (< j len)
                            (let ([c (string-ref input j)])
                              (and (char-whitespace? c) (not (char=? c #\newline)))))
                   (set! j (+ j 1))
                   (inner (+ m 1))))))
            (push-tok! "whitespace" start-i j start-line start-col)
            (set! col (+ col (- j start-i)))
            (set! i j)
            (outer (+ step 1))]
           [(char=? ch #\#)
            (define nl (bounded-find-char input #\newline (+ i 1) len))
            (define end-idx (if nl nl len))
            (define line-text (substring input start-i end-idx))
            (define cat
              (if (and (>= (string-length line-text) 5)
                       (string=? (substring line-text 0 5) "#lang"))
                  "directive"
                  "comment"))
            (push-tok! cat start-i end-idx start-line start-col)
            (set! col (+ col (- end-idx start-i)))
            (set! i end-idx)
            (outer (+ step 1))]
           [(or (char=? ch #\.) (char=? ch #\:) (char=? ch #\,))
            (set! i (+ i 1))
            (push-tok! "punctuation" start-i i start-line start-col)
            (set! col (+ col 1))
            (outer (+ step 1))]
           [(char=? ch #\")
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
            (push-tok! (if closed? "string" "error") start-i j start-line start-col)
            (set! i j)
            (set! line sl)
            (set! col sc)
            (outer (+ step 1))]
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
               (define word (substring input start-i k))
               (define t (classify-word-token word start-line start-col))
               (push-tok! (tok-highlight-category t word) start-i k start-line start-col)
               (set! col (+ col (- k start-i)))
               (set! i k)]
              [else
               (define raw-num (substring input start-i j-end))
               (define cat (if (parse-lsl-number raw-num) "number" "error"))
               (push-tok! cat start-i j-end start-line start-col)
               (set! col (+ col (- j-end start-i)))
               (set! i j-end)])
            (outer (+ step 1))]
           [(word-start-char? ch)
            (define j (advance-word-tail (+ i 1)))
            (define word (substring input start-i j))
            (define t (classify-word-token word start-line start-col))
            (push-tok! (tok-highlight-category t word) start-i j start-line start-col)
            (set! col (+ col (- j start-i)))
            (set! i j)
            (outer (+ step 1))]
           [else
            (set! i (+ i 1))
            (push-tok! "error" start-i i start-line start-col)
            (set! col (+ col 1))
            (outer (+ step 1))])))))

  (safe-reverse acc))

;; ---------------------------------------------------------------------------
;; Deterministic Compile-Time Standard Library Fragments (Zero Runtime IO)
;; ---------------------------------------------------------------------------

(define stdlib-include-fragments
  (list
   (cons "wiki"
         (string-append
          "A WikiPage is a kind of content.\n"
          "A WikiPage has a text called title and a unique slug called slug and a markdown called body and a boolean called published.\n"
          "Carry out creating a WikiPage: create a WikiPage and say \"Added a new WikiPage to the archive.\".\n"
          "Carry out updating a WikiPage: record revision and say \"Saved new revision of [title of target].\".\n"
          "Carry out deleting a WikiPage: delete target and say \"Removed WikiPage from the archive.\".\n"))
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
          "Instead of using a KeyItem: set authenticated to true and say \"You use [name of target]. Access is now unlocked.\".\n"))))

;; ---------------------------------------------------------------------------
;; Cursor & Recursive-Descent Parser
;; ---------------------------------------------------------------------------

(define (parse-tokens tokens add-err!)
  ;; Store remaining token list in a single-element vector cursor
  (define cur (vector tokens))
  (define seen-includes '())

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

  (define valid-exit-dirs
    '(north south east west in out up down northeast northwest southeast southwest))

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
        [(and (pair? xs) (eq? (tok-type (car xs)) 'WORD) (< words 32))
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
                                       "\" (expected \"wiki\", \"directory\", or \"adventure\")."))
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
    (define pname
      (if (and (peek-word? 0 "visual") (peek-word? 1 "prompt"))
          (begin
            (consume!)
            (consume!)
            "visual-prompt")
          (prop-name-str (consume!))))
    (and (expect! 'OF "Expected 'of' in property assignment.")
         (let ([twords (parse-ref-name!)])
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
    (cond
      [(and (peek-word? 0 "visual") (peek-word? 1 "prompt"))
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
      [(and (peek-word? 0 "Subtitle")
            (peek-is? 'IS 1)
            (not (peek-is? 'A 2))
            (not (peek-is? 'AN 2))
            (not (peek-is? 'CARDINAL 2)))
       (parse-string-stmt! 'subtitle-stmt "Subtitle")]
      [(and (peek-word? 0 "Default") (peek-word? 1 "mode"))
       (parse-two-word-string-stmt! 'default-mode-stmt "Default mode" '("adventure" "browse"))]
      [(and (peek-word? 0 "Default") (peek-word? 1 "scope"))
       (parse-two-word-string-stmt! 'default-scope-stmt "Default scope" '("room" "all"))]
      [(and (peek-word? 0 "Theme")
            (peek-is? 'IS 1)
            (not (peek-is? 'A 2))
            (not (peek-is? 'AN 2))
            (not (peek-is? 'CARDINAL 2)))
       (parse-string-stmt! 'theme-stmt "Theme" '("sci" "noir" "parchment" "editorial"))]
      [(and (peek-word? 0 "Map") (peek-word? 1 "title"))
       (parse-two-word-string-stmt! 'map-title-stmt "Map title")]
      [(and (peek-word? 0 "Soundtrack")
            (peek-is? 'IS 1)
            (not (peek-is? 'A 2))
            (not (peek-is? 'AN 2))
            (not (peek-is? 'CARDINAL 2)))
       (parse-string-stmt! 'soundtrack-stmt "Soundtrack")]
      [(and (peek-word? 0 "Status") (peek-word? 1 "shows"))
       (parse-status-shows!)]
      [(and (peek-word? 0 "Include")
            (not (peek-is? 'IS 1))
            (not (peek-is? 'RELATES 1)))
       (parse-include-stmt!)]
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
            (peek-word? 1 "exit")
            (or (peek-is? 'CARDINAL 2) (peek-is? 'IN 2) (peek-is? 'OUT 2) (peek-is? 'WORD 2))
            (peek-is? 'OF 3))
       (parse-exit-hotspot-stmt!)]
      [(and (eq? (tok-type t0) 'THE_CAP)
            (peek-word? 1 "visual")
            (peek-word? 2 "prompt")
            (peek-is? 'OF 3))
       (parse-prop-assign!)]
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

(define (compile-ast stmts add-err!)
  (define title-val "")
  (define intro-val "")
  (define subtitle-val "")
  (define default-mode-val "adventure")
  (define default-scope-val #f)
  (define theme-val "sci")
  (define map-title-val "")
  (define soundtrack-val "")
  (define status-kinds-raw #f)
  (define user-set-subtitle? #f)
  (define user-set-default-mode? #f)
  (define user-set-default-scope? #f)
  (define user-set-theme? #f)
  (define user-set-map-title? #f)
  (define user-set-soundtrack? #f)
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
              (unless (hash-has-key? rooms-hash rid)
                (set! room-order-rev (cons rid room-order-rev)))
              ;; #(name route desc backdrop exits-alist hotspots-alist tok soundtrack visual-prompt exit-hotspots-alist)
              (set! rooms-hash (hash-set rooms-hash rid (vector rname rroute "" "" '() '() (list-ref stmt 1) #f #f '())))]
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
             [else (void)])
           (inner (+ k 1))))))
    #t)

  (walk-includes! stmts)
  (define pass1-ok? (walk-stmts! stmts #f))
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

  (define (pass-7-rules!)
    (define rs rules-raw)
    (define counter 0)
    (define acc '())
    (define ok? #t)
    (run-iterative
     (lambda () (and ok? (pair? rs)))
     (lambda ()
       (let inner ([k 0])
         (when (and (< k 16) ok? (pair? rs))
           (define r (car rs))
           (set! rs (cdr rs))
           (set! counter (+ counter 1))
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
                                  (define inner-c (cadr ca))
                                  (define inner-tag (car inner-c))
                                  (list 'not
                                        (cond
                                          [(eq? inner-tag 'cond-prop-is)
                                           (list 'prop-is (normalize-id (cadr inner-c)) (caddr inner-c))]
                                          [(eq? inner-tag 'cond-prop-gt)
                                           (list 'prop-gt (normalize-id (cadr inner-c)) (caddr inner-c))]
                                          [(eq? inner-tag 'cond-prop-lt)
                                           (list 'prop-lt (normalize-id (cadr inner-c)) (caddr inner-c))]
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
           (cond
             [eff-expr
              (define score
                (cond
                  [(and (pair? target-spec) (eq? (car target-spec) 'id)) 10]
                  [(and (pair? target-spec) (eq? (car target-spec) 'kind)) 5]
                  [else 0]))
              (define rid (string->symbol (string-append "rule-" (number->string counter))))
              (set! acc (cons (rule-def rid phase verb target-spec cond-expr eff-expr
                                        (+ score (if has-cond? 1 0)))
                              acc))
              (inner (+ k 1))]
             [else (set! ok? #f)])))))
    (and ok? (safe-reverse acc)))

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
                               (alist->hasheq (vector-ref rvec 9))))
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
                   resolved-status-kinds)))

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
