#lang racket/base

(require brag/support
         br-parser-tools/lex
         (prefix-in : br-parser-tools/lex-sre))

(provide lsl-lexer)

(define (unescape-lsl-string raw)
  (define inner (substring raw 1 (- (string-length raw) 1)))
  (define len (string-length inner))
  (let loop ([i 0] [acc '()])
    (cond
      [(>= i len) (list->string (reverse acc))]
      [(and (char=? (string-ref inner i) #\\)
            (< (+ i 1) len))
       (define nxt (string-ref inner (+ i 1)))
       (define ch
         (case nxt
           [(#\n) #\newline]
           [(#\r) #\return]
           [(#\t) #\tab]
           [(#\") #\"]
           [(#\\) #\\]
           [else nxt]))
       (loop (+ i 2) (cons ch acc))]
      [else
       (loop (+ i 1) (cons (string-ref inner i) acc))])))

(define lsl-lexer
  (lexer-srcloc
   ;; Skip # ... comments and whitespace
   [(:seq "#" (:* (:~ #\newline #\return)))
    (return-without-srcloc (lsl-lexer input-port))]
   [(:+ whitespace)
    (return-without-srcloc (lsl-lexer input-port))]

   ;; End of file
   [(eof)
    (return-without-srcloc eof)]

   ;; Punctuation
   ["." (token 'DOT lexeme)]
   [":" (token 'COLON lexeme)]
   ["," (token 'COMMA lexeme)]

   ;; Literals
   [(:seq "\"" (:* (:or (:seq "\\" any-char) (:~ "\"" "\\"))) "\"")
    (token 'STRING (unescape-lsl-string lexeme))]
   [(:seq (:? "-") (:+ numeric) (:? (:seq "." (:+ numeric))))
    (token 'NUMBER (string->number lexeme))]
   ["true" (token 'BOOL #t)]
   ["false" (token 'BOOL #f)]

   ;; Case-sensitive sentence / capitalized tokens
   ["Title" (token 'TITLE lexeme)]
   ["Intro" (token 'INTRO lexeme)]
   ["Before" (token 'BEFORE lexeme)]
   ["Check" (token 'CHECK lexeme)]
   ["Instead" (token 'INSTEAD lexeme)]
   ["Carry" (token 'CARRY lexeme)]
   ["Report" (token 'REPORT lexeme)]
   ["A" (token 'A_CAP lexeme)]
   ["An" (token 'AN_CAP lexeme)]
   ["The" (token 'THE_CAP lexeme)]

   ;; Lowercase keywords
   ["is" (token 'IS lexeme)]
   ["a" (token 'A lexeme)]
   ["an" (token 'AN lexeme)]
   ["the" (token 'THE lexeme)]
   ["kind" (token 'KIND lexeme)]
   ["of" (token 'OF lexeme)]
   ["has" (token 'HAS lexeme)]
   ["called" (token 'CALLED lexeme)]
   ["and" (token 'AND lexeme)]
   ["relates" (token 'RELATES lexeme)]
   ["one" (token 'ONE lexeme)]
   ["various" (token 'VARIOUS lexeme)]
   ["to" (token 'TO lexeme)]
   ["room" (token 'ROOM lexeme)]
   ["at" (token 'AT lexeme)]
   [(:or "north" "south" "east" "west")
    (token 'CARDINAL (string->symbol lexeme))]
   ["in" (token 'IN lexeme)]
   ["out" (token 'OUT lexeme)]
   ["description" (token 'DESCRIPTION lexeme)]
   ["backdrop" (token 'BACKDROP lexeme)]
   ["hotspot" (token 'HOTSPOT lexeme)]
   ["size" (token 'SIZE lexeme)]
   ["by" (token 'BY lexeme)]
   ["with" (token 'WITH lexeme)]
   ["starts" (token 'STARTS lexeme)]
   ["player" (token 'PLAYER lexeme)]
   ["when" (token 'WHEN lexeme)]
   ["not" (token 'NOT lexeme)]
   ["carrying" (token 'CARRYING lexeme)]
   ["refuse" (token 'REFUSE lexeme)]
   ["say" (token 'SAY lexeme)]
   ["set" (token 'SET lexeme)]
   ["create" (token 'CREATE lexeme)]
   ["delete" (token 'DELETE lexeme)]
   ["on" (token 'ON lexeme)]
   ["target" (token 'TARGET lexeme)]
   ["required" (token 'REQUIRED lexeme)]
   [(:or "text" "number" "boolean" "email" "url" "slug" "date" "markdown")
    (token 'TYPE (string->symbol lexeme))]

   ;; Words (allowing internal _, -, ')
   [(:seq (:or alphabetic numeric "_")
          (:* (:or alphabetic numeric "_" "-" "'")))
    (token 'WORD lexeme)]))
