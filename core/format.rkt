#lang racket/base

;; Pure portable natural-prose entity formatting and Inform-7-style
;; single-pass string template interpolation ([name of target], [room], etc.).

(require "strings.rkt"
         "world.rkt"
         "lsl-compiler.rkt")

(provide
 (struct-out lsl-format-result)
 format-lsl-source
 format-thing-prose
 interpolate-template
 markdown->plain-text
 markdown->excerpt
 markdown->toc)

(define (val->display v)
  (cond
    [(eq? v #t) "true"]
    [(eq? v #f) "false"]
    [(string? v) v]
    [(symbol? v) (symbol->string v)]
    [(number? v) (number->string v)]
    [else (format "~a" v)]))

(define (resolve-thing-name-in state id-or-sym)
  (define t (and state (world-get-thing state id-or-sym)))
  (if t
      (thing-inst-name t)
      (symbol->string id-or-sym)))

(define (format-thing-prose t [state #f])
  (define props (thing-inst-properties t))
  (define tname (thing-inst-name t))
  (define tkind (symbol->string (thing-inst-kind t)))
  (define tdesc (str-trim (thing-inst-description t)))
  (define prop-keys
    (sort-strings-asc
     (hash-map props (lambda (k _v) (symbol->string k)))))
  (define prop-parts
    (let ([ks prop-keys] [acc '()])
      (run-iterative
       (lambda () (pair? ks))
       (lambda ()
         (let inner ([k 0])
           (when (and (< k 16) (pair? ks))
             (define kstr (car ks))
             (set! ks (cdr ks))
             (define sym (string->symbol kstr))
             (define raw-v (hash-ref props sym ""))
             (define val-str (if (string? raw-v) (str-trim raw-v) (val->display raw-v)))
             ;; Skip redundant 'name' when identical to object display name
             (define redundant-name?
               (and (string=? kstr "name")
                    (string=? val-str tname)))
             (define empty-val?
               (and (string? raw-v) (string=? val-str "")))
             (unless (or redundant-name? empty-val?)
               (set! acc (cons (string-append kstr ": " val-str) acc)))
             (inner (+ k 1))))))
      (safe-reverse acc)))
  (define rel-notes
    (if (not state)
        '()
        (let* ([rel-names (sort-strings-asc
                           (hash-map (world-state-relations state)
                                     (lambda (k _v) (symbol->string k))))]
               [rns rel-names]
               [acc '()])
          (run-iterative
           (lambda () (pair? rns))
           (lambda ()
             (let inner ([k 0])
               (when (and (< k 16) (pair? rns))
                 (define rn-str (car rns))
                 (set! rns (cdr rns))
                 (define rn (string->symbol rn-str))
                 (define tos (world-related-to state rn (thing-inst-id t)))
                 (define froms (world-related-from state rn (thing-inst-id t)))
                 (define note
                   (cond
                     [(pair? tos)
                      (string-append rn-str ": "
                                     (str-join (safe-map (lambda (id) (resolve-thing-name-in state id)) tos) ", "))]
                     [(pair? froms)
                      (string-append "on " rn-str " from "
                                     (str-join (safe-map (lambda (id) (resolve-thing-name-in state id)) froms) ", "))]
                     [else #f]))
                 (when note (set! acc (cons note acc)))
                 (inner (+ k 1))))))
          (safe-reverse acc))))
  (define lead
    (if (string=? tdesc "")
        (string-append tname " (" tkind ").")
        (string-append tname " (" tkind ") — " tdesc)))
  (define details (safe-append prop-parts rel-notes))
  (if (null? details)
      lead
      (string-append lead " (" (str-join details "; ") ")")))

(define (strip-suffix-ci expr suffix)
  (define elen (string-length expr))
  (define slen (string-length suffix))
  (if (and (> elen slen)
           (string=? (substring expr (- elen slen)) suffix))
      (str-trim (substring expr 0 (- elen slen)))
      #f))

(define (strip-player-flag-prefix expr)
  (cond
    [(str-prefix? expr "the player's ")
     (str-trim (substring expr 13))]
    [(str-prefix? expr "player's ")
     (str-trim (substring expr 9))]
    [else #f]))

(define (split-last-of expr)
  (define len (string-length expr))
  (let loop ([i (- len 4)])
    (cond
      [(<= i 0) #f]
      [(string=? (substring expr i (+ i 4)) " of ")
       (cons (str-trim (substring expr 0 i))
             (str-trim (substring expr (+ i 4))))]
      [else (loop (- i 1))])))

(define (split-possessive-expr expr)
  (define len (string-length expr))
  (let loop ([i 1])
    (cond
      [(>= (+ i 3) len) #f]
      [(string=? (substring expr i (+ i 3)) "'s ")
       (cons (str-trim (substring expr 0 i))
             (str-trim (substring expr (+ i 3))))]
      [else (loop (+ i 1))])))

(define (safe-template-flag-key? sym)
  (and sym
       (not (memq sym '(__revisions __rng session-user-id session-handle session-role session-auth-enforced)))
       (not (str-prefix? (symbol->string sym) "session-"))))

(define (resolve-thing-prop-display inst prop-sym raw-expr)
  (cond
    [(and inst (hash-has-key? (thing-inst-properties inst) prop-sym))
     (val->display (hash-ref (thing-inst-properties inst) prop-sym))]
    [(and inst (eq? prop-sym 'name))
     (thing-inst-name inst)]
    [(and inst (eq? prop-sym 'description))
     (thing-inst-description inst)]
    [(and inst (eq? prop-sym 'kind))
     (symbol->string (thing-inst-kind inst))]
    [(and inst (eq? prop-sym 'id))
     (symbol->string (thing-inst-id inst))]
    [else
     (string-append "[" raw-expr "]")]))

(define (resolve-template-token raw-expr state act target-inst [indirect-arg #f])
  (define expr (str-downcase (str-trim raw-expr)))
  (define spec (world-state-spec state))
  (define cur-room-id (world-state-current-room state))
  (define rdef (world-room spec cur-room-id))
  (define ind-inst (and (thing-inst? indirect-arg) indirect-arg))
  (cond
    [(string=? expr "room")
     (if rdef (room-def-name rdef) (symbol->string cur-room-id))]
    [(string=? expr "route")
     (if rdef (room-def-route rdef) "/")]
    [(string=? expr "player")
     "Player"]
    [(or (string=? expr "name") (string=? expr "name of target"))
     (if target-inst
         (thing-inst-name target-inst)
         (format "~a" (or act "")))]
    [(or (string=? expr "kind") (string=? expr "kind of target"))
     (if target-inst
         (symbol->string (thing-inst-kind target-inst))
         "thing")]
    [(or (string=? expr "id") (string=? expr "id of target"))
     (if target-inst
         (symbol->string (thing-inst-id target-inst))
         "")]
    [(or (string=? expr "description") (string=? expr "description of target"))
     (if target-inst
         (thing-inst-description target-inst)
         "")]
    [(or (string=? expr "indirect") (string=? expr "name of indirect"))
     (cond
       [ind-inst (thing-inst-name ind-inst)]
       [indirect-arg (val->display indirect-arg)]
       [else ""])]
    [(string=? expr "id of indirect")
     (cond
       [ind-inst (symbol->string (thing-inst-id ind-inst))]
       [indirect-arg (val->display indirect-arg)]
       [else ""])]
    [(string=? expr "kind of indirect")
     (if ind-inst
         (symbol->string (thing-inst-kind ind-inst))
         "thing")]
    [(string=? expr "description of indirect")
     (if ind-inst
         (thing-inst-description ind-inst)
         "")]
    [(strip-suffix-ci expr " of indirect")
     => (lambda (prop-key-str)
          (define prop-sym (normalize-id prop-key-str))
          (cond
            [ind-inst (resolve-thing-prop-display ind-inst prop-sym raw-expr)]
            [(and indirect-arg (memq prop-sym '(name id))) (val->display indirect-arg)]
            [else (string-append "[" raw-expr "]")]))]
    [(strip-suffix-ci expr " of target")
     => (lambda (prop-key-str)
          (resolve-thing-prop-display target-inst (normalize-id prop-key-str) raw-expr))]
    [(strip-player-flag-prefix expr)
     => (lambda (flag-key-str)
          (define flag-sym (normalize-id flag-key-str))
          (define flags (world-state-flags state))
          (if (and (safe-template-flag-key? flag-sym)
                   (hash-has-key? flags flag-sym))
              (val->display (hash-ref flags flag-sym))
              (string-append "[" raw-expr "]")))]
    [(split-possessive-expr expr)
     => (lambda (parts)
          (define owner-str (car parts))
          (define prop-sym (normalize-id (cdr parts)))
          (cond
            [(string=? owner-str "target")
             (resolve-thing-prop-display target-inst prop-sym raw-expr)]
            [(string=? owner-str "indirect")
             (if ind-inst
                 (resolve-thing-prop-display ind-inst prop-sym raw-expr)
                 (string-append "[" raw-expr "]"))]
            [else
             (define inst (world-get-thing state (normalize-id owner-str)))
             (if inst
                 (resolve-thing-prop-display inst prop-sym raw-expr)
                 (string-append "[" raw-expr "]"))]))]
    [(split-last-of expr)
     => (lambda (parts)
          (define prop-sym (normalize-id (car parts)))
          (define owner-str (cdr parts))
          (define inst (world-get-thing state (normalize-id owner-str)))
          (if inst
              (resolve-thing-prop-display inst prop-sym raw-expr)
              (string-append "[" raw-expr "]")))]
    [else
     (define prop-sym (normalize-id expr))
     (define flags (world-state-flags state))
     (cond
       [(and target-inst (hash-has-key? (thing-inst-properties target-inst) prop-sym))
        (val->display (hash-ref (thing-inst-properties target-inst) prop-sym))]
       [(and target-inst (eq? prop-sym 'name))
        (thing-inst-name target-inst)]
       [(and target-inst (eq? prop-sym 'description))
        (thing-inst-description target-inst)]
       [(and target-inst (eq? prop-sym 'kind))
        (symbol->string (thing-inst-kind target-inst))]
       [(and (safe-template-flag-key? prop-sym)
             (hash-has-key? flags prop-sym))
        (val->display (hash-ref flags prop-sym))]
       [else
        (string-append "[" raw-expr "]")])]))

;; Single-pass non-recursive template expansion.
;; Values substituted from entity properties are appended verbatim without re-scanning.
(define (interpolate-template tmpl state [act #f] [target-inst #f] [indirect-arg #f])
  (if (not (string? tmpl))
      (format "~a" tmpl)
      (let ([len (string-length tmpl)]
            [i 0]
            [chunks '()])
        (run-iterative
         (lambda () (< i len))
         (lambda ()
           (let inner ([k 0])
             (when (and (< k 16) (< i len))
               (define ch (string-ref tmpl i))
               (cond
                 ;; Escaped \[ -> literal [
                 [(and (char=? ch #\\)
                       (< (+ i 1) len)
                       (char=? (string-ref tmpl (+ i 1)) #\[))
                  (set! chunks (cons "[" chunks))
                  (set! i (+ i 2))
                  (inner (+ k 1))]
                 ;; [...] substitution expression
                 [(char=? ch #\[)
                  (define close (bounded-find-char tmpl #\] (+ i 1) len))
                  (cond
                    [close
                     (define inner-str (substring tmpl (+ i 1) close))
                     (define val (resolve-template-token inner-str state act target-inst indirect-arg))
                     (set! chunks (cons val chunks))
                     (set! i (+ close 1))
                     (inner (+ k 1))]
                    [else
                     (set! chunks (cons (substring tmpl i len) chunks))
                     (set! i len)])]
                 [else
                  ;; Accumulate literal span until next '[' or '\'
                  (define j (+ i 1))
                  (run-iterative
                   (lambda ()
                     (and (< j len)
                          (not (char=? (string-ref tmpl j) #\[))
                          (not (char=? (string-ref tmpl j) #\\))))
                   (lambda ()
                     (let lit-inner ([m 0])
                       (when (and (< m 32)
                                  (< j len)
                                  (not (char=? (string-ref tmpl j) #\[))
                                  (not (char=? (string-ref tmpl j) #\\)))
                         (set! j (+ j 1))
                         (lit-inner (+ m 1))))))
                  (set! chunks (cons (substring tmpl i j) chunks))
                  (set! i j)
                  (inner (+ k 1))])))))
        (safe-string-append (safe-reverse chunks)))))

;; ---------------------------------------------------------------------------
;; Portable Markdown Excerpt & Table of Contents (Zero Regex / RacketScript)
;; ---------------------------------------------------------------------------

(define (normalize-newlines s)
  (define len (string-length s))
  (define first-cr (bounded-find-char s #\return 0 len))
  (if (not first-cr)
      s
      (let ([start 0]
            [chunks '()])
        (run-iterative
         (lambda () (< start len))
         (lambda ()
           (let inner ([k 0])
             (when (and (< k 16) (< start len))
               (define pos (bounded-find-char s #\return start len))
               (cond
                 [pos
                  (when (> pos start)
                    (set! chunks (cons (substring s start pos) chunks)))
                  (set! chunks (cons "\n" chunks))
                  (set! start
                        (if (and (< (+ pos 1) len) (char=? (string-ref s (+ pos 1)) #\newline))
                            (+ pos 2)
                            (+ pos 1)))
                  (inner (+ k 1))]
                 [else
                  (set! chunks (cons (substring s start len) chunks))
                  (set! start len)])))))
        (safe-string-append (safe-reverse chunks)))))

(define (normalize-ws s)
  (define len (string-length s))
  (define i 0)
  (define word-start #f)
  (define need-space? #f)
  (define chunks '())
  (run-iterative
   (lambda () (< i len))
   (lambda ()
     (let inner ([k 0])
       (when (and (< k 128) (< i len))
         (cond
           [(char-whitespace? (string-ref s i))
            (when word-start
              (set! chunks (cons (substring s word-start i) chunks))
              (set! word-start #f)
              (set! need-space? #t))]
           [else
            (unless word-start
              (when need-space?
                (set! chunks (cons " " chunks))
                (set! need-space? #f))
              (set! word-start i))])
         (set! i (+ i 1))
         (inner (+ k 1))))))
  (when word-start
    (set! chunks (cons (substring s word-start len) chunks)))
  (safe-string-append (safe-reverse chunks)))

(define (find-char-from s ch start)
  (bounded-find-char s ch start))

(define (find-substr-from s needle start)
  (bounded-find-substr s needle start))

(define (resolve-wikilink-label inner)
  (define trimmed (str-trim inner))
  (if (string=? trimmed "")
      #f
      (let ([bar (find-char-from trimmed #\| 0)])
        (if bar
            (let ([target (str-trim (substring trimmed 0 bar))]
                  [label (str-trim (substring trimmed (+ bar 1)))])
              (and (not (string=? target ""))
                   (if (string=? label "") target label)))
            trimmed))))

(define (inline-special-char? c)
  (or (char=? c #\`)
      (char=? c #\[)
      (char=? c #\!)
      (char=? c #\*)
      (char=? c #\~)))

(define (make-cached-char-finder s ch len)
  (define cached-from (+ len 1))
  (define cached-res #f)
  (lambda (pos)
    (cond
      [(>= pos len) #f]
      [(and (>= pos cached-from)
            (or (not cached-res) (<= pos cached-res)))
       cached-res]
      [else
       (define res (bounded-find-char s ch pos len))
       (set! cached-from pos)
       (set! cached-res res)
       res])))

(define (make-cached-substr-finder s needle len)
  (define nlen (string-length needle))
  (define cached-from (+ len 1))
  (define cached-res #f)
  (lambda (pos)
    (cond
      [(> (+ pos nlen) len) #f]
      [(and (>= pos cached-from)
            (or (not cached-res) (<= pos cached-res)))
       cached-res]
      [else
       (define res (bounded-find-substr s needle pos len))
       (set! cached-from pos)
       (set! cached-res res)
       res])))

(define (strip-inline-markdown s)
  (define len (string-length s))
  (define find-backtick (make-cached-char-finder s #\` len))
  (define find-wikiclose (make-cached-substr-finder s "]]" len))
  (define find-rbracket (make-cached-char-finder s #\] len))
  (define find-rparen (make-cached-char-finder s #\) len))
  (define find-boldclose (make-cached-substr-finder s "**" len))
  (define find-strikeclose (make-cached-substr-finder s "~~" len))
  (define find-star (make-cached-char-finder s #\* len))
  (define i 0)
  (define chunks '())
  (run-iterative
   (lambda () (< i len))
   (lambda ()
     (let inner ([k 0])
       (when (and (< k 64) (< i len))
         (define ch (string-ref s i))
         (cond
           ;; Inline code: `...`
           [(char=? ch #\`)
            (define close (find-backtick (+ i 1)))
            (cond
              [close
               (set! chunks (cons (substring s (+ i 1) close) chunks))
               (set! i (+ close 1))]
              [else
               (set! chunks (cons "`" chunks))
               (set! i (+ i 1))])
            (inner (+ k 1))]
           ;; Wikilink: [[target|label]] or [[target]]
           [(and (< (+ i 1) len)
                 (char=? ch #\[)
                 (char=? (string-ref s (+ i 1)) #\[))
            (define close (find-wikiclose (+ i 2)))
            (define label
              (and close
                   (not (bounded-find-char s #\[ (+ i 2) close))
                   (not (bounded-find-char s #\] (+ i 2) close))
                   (not (bounded-find-char s #\newline (+ i 2) close))
                   (resolve-wikilink-label (substring s (+ i 2) close))))
            (cond
              [label
               (set! chunks (cons label chunks))
               (set! i (+ close 2))]
              [else
               (set! chunks (cons "[" chunks))
               (set! i (+ i 1))])
            (inner (+ k 1))]
           ;; Image: ![alt](url) — label span cannot cross ']'
           [(and (< (+ i 1) len)
                 (char=? ch #\!)
                 (char=? (string-ref s (+ i 1)) #\[))
            (define rb (find-rbracket (+ i 2)))
            (define close
              (and rb
                   (< (+ rb 1) len)
                   (char=? (string-ref s (+ rb 1)) #\()
                   (find-rparen (+ rb 2))))
            (cond
              [close
               (set! chunks (cons (substring s (+ i 2) rb) chunks))
               (set! i (+ close 1))]
              [else
               (set! chunks (cons "!" chunks))
               (set! i (+ i 1))])
            (inner (+ k 1))]
           ;; Markdown link: [label](url) — label span cannot cross ']'
           [(char=? ch #\[)
            (define rb (find-rbracket (+ i 1)))
            (define close
              (and rb
                   (< (+ rb 1) len)
                   (char=? (string-ref s (+ rb 1)) #\()
                   (find-rparen (+ rb 2))))
            (cond
              [close
               (set! chunks (cons (strip-inline-markdown (substring s (+ i 1) rb)) chunks))
               (set! i (+ close 1))]
              [else
               (set! chunks (cons "[" chunks))
               (set! i (+ i 1))])
            (inner (+ k 1))]
           ;; Bold: **...**
           [(and (< (+ i 1) len)
                 (char=? ch #\*)
                 (char=? (string-ref s (+ i 1)) #\*))
            (define close (find-boldclose (+ i 2)))
            (cond
              [close
               (set! chunks (cons (strip-inline-markdown (substring s (+ i 2) close)) chunks))
               (set! i (+ close 2))]
              [else
               (set! chunks (cons "*" chunks))
               (set! i (+ i 1))])
            (inner (+ k 1))]
           ;; Strikethrough: ~~...~~
           [(and (< (+ i 1) len)
                 (char=? ch #\~)
                 (char=? (string-ref s (+ i 1)) #\~))
            (define close (find-strikeclose (+ i 2)))
            (cond
              [close
               (set! chunks (cons (strip-inline-markdown (substring s (+ i 2) close)) chunks))
               (set! i (+ close 2))]
              [else
               (set! chunks (cons "~" chunks))
               (set! i (+ i 1))])
            (inner (+ k 1))]
           ;; Italic: *...*
           [(char=? ch #\*)
            (define close (find-star (+ i 1)))
            (cond
              [close
               (set! chunks (cons (strip-inline-markdown (substring s (+ i 1) close)) chunks))
               (set! i (+ close 1))]
              [else
               (set! chunks (cons "*" chunks))
               (set! i (+ i 1))])
            (inner (+ k 1))]
           [else
            ;; Plain character span until next inline sigil
            (define j (+ i 1))
            (run-iterative
             (lambda ()
               (and (< j len)
                    (not (inline-special-char? (string-ref s j)))))
             (lambda ()
               (let plain-inner ([m 0])
                 (when (and (< m 32)
                            (< j len)
                            (not (inline-special-char? (string-ref s j))))
                   (set! j (+ j 1))
                   (plain-inner (+ m 1))))))
            (set! chunks (cons (substring s i j) chunks))
            (set! i j)
            (inner (+ k 1))])))))
  (safe-string-append (safe-reverse chunks)))

(define (match-atx-heading line)
  (define trimmed-left
    (let ([len (string-length line)])
      (let skip ([i 0])
        (if (and (< i len) (< i 3) (char=? (string-ref line i) #\space))
            (skip (+ i 1))
            (substring line i)))))
  (define len (string-length trimmed-left))
  (let count-hash ([i 0])
    (cond
      [(and (< i len) (< i 6) (char=? (string-ref trimmed-left i) #\#))
       (count-hash (+ i 1))]
      [(and (>= i 1)
            (<= i 6)
            (< i len)
            (or (char=? (string-ref trimmed-left i) #\space)
                (char=? (string-ref trimmed-left i) #\tab)))
       ;; Strip optional trailing " ###"
       (define raw-rest (str-trim (substring trimmed-left (+ i 1))))
       (define rlen (string-length raw-rest))
       (define j rlen)
       (run-iterative
        (lambda () (and (> j 0) (char=? (string-ref raw-rest (- j 1)) #\#)))
        (lambda ()
          (let strip-inner ([m 0])
            (when (and (< m 32) (> j 0) (char=? (string-ref raw-rest (- j 1)) #\#))
              (set! j (- j 1))
              (strip-inner (+ m 1))))))
       (define stripped-trail
         (if (and (< j rlen)
                  (or (= j 0) (char-whitespace? (string-ref raw-rest (- j 1)))))
             (str-trim (substring raw-rest 0 j))
             raw-rest))
       (values i stripped-trail)]
      [else (values #f #f)])))

(define (strip-block-prefix line)
  (define trimmed (str-trim line))
  (define len (string-length trimmed))
  (define-values (hlvl htext) (match-atx-heading line))
  (cond
    [hlvl htext]
    [(and (> len 0) (char=? (string-ref trimmed 0) #\>))
     (str-trim (substring trimmed 1))]
    [(and (>= len 2)
          (or (char=? (string-ref trimmed 0) #\-)
              (char=? (string-ref trimmed 0) #\*)
              (char=? (string-ref trimmed 0) #\+))
          (char-whitespace? (string-ref trimmed 1)))
     (str-trim (substring trimmed 2))]
    [else
     ;; Ordered list prefix: <digits>. <text>
     (define i 0)
     (run-iterative
      (lambda ()
        (and (< i len)
             (let ([c (char->integer (string-ref trimmed i))])
               (and (>= c 48) (<= c 57)))))
      (lambda ()
        (let d-inner ([m 0])
          (when (and (< m 32)
                     (< i len)
                     (let ([c (char->integer (string-ref trimmed i))])
                       (and (>= c 48) (<= c 57))))
            (set! i (+ i 1))
            (d-inner (+ m 1))))))
     (if (and (> i 0)
              (< (+ i 1) len)
              (char=? (string-ref trimmed i) #\.)
              (char-whitespace? (string-ref trimmed (+ i 1))))
         (str-trim (substring trimmed (+ i 2)))
         trimmed)]))

(define (truncate-at-word s limit)
  (define len (string-length s))
  (cond
    [(<= len limit) s]
    [(<= limit 3) (substring s 0 limit)]
    [else
     (define max-cut (- limit 3))
     (define min-cut (quotient limit 2))
     (define i max-cut)
     (define space-pos #f)
     (run-iterative
      (lambda () (and (not space-pos) (>= i min-cut)))
      (lambda ()
        (let inner ([m 0])
          (when (and (< m 32) (not space-pos) (>= i min-cut))
            (if (char=? (string-ref s i) #\space)
                (set! space-pos i)
                (begin
                  (set! i (- i 1))
                  (inner (+ m 1))))))))
     (define cut (if (and space-pos (> space-pos 0)) space-pos max-cut))
     (string-append (str-trim (substring s 0 cut)) "...")]))

(define (markdown->plain-text md)
  (if (not (string? md))
      ""
      (let ([cur (str-split-char (normalize-newlines md) #\newline)]
            [in-code? #f]
            [parts '()])
        (run-iterative
         (lambda () (pair? cur))
         (lambda ()
           (let inner ([k 0])
             (when (and (< k 16) (pair? cur))
               (define line (car cur))
               (set! cur (cdr cur))
               (define tline (str-trim line))
               (cond
                 [(str-prefix? tline "```")
                  (set! in-code? (not in-code?))]
                 [in-code? (void)]
                 [(string=? tline "") (void)]
                 [else
                  (define plain (normalize-ws (strip-inline-markdown (strip-block-prefix line))))
                  (unless (string=? plain "")
                    (set! parts (cons plain parts)))])
               (inner (+ k 1))))))
        (normalize-ws (str-join (safe-reverse parts) " ")))))

(define (markdown->excerpt md [max-len 160])
  (if (not (string? md))
      ""
      (let ([limit (if (and (number? max-len) (> max-len 0) (< max-len +inf.0))
                       (inexact->exact (floor max-len))
                       160)])
        (truncate-at-word (markdown->plain-text md) limit))))

(define (slugify-heading-anchor text)
  (define lower (str-downcase (str-trim text)))
  (define len (string-length lower))
  (define (alnum? c)
    (define code (char->integer c))
    (or (and (>= code 97) (<= code 122))
        (and (>= code 48) (<= code 57))))
  (define i 0)
  (define run-start #f)
  (define need-dash? #f)
  (define chunks '())
  (run-iterative
   (lambda () (< i len))
   (lambda ()
     (let inner ([k 0])
       (when (and (< k 32) (< i len))
         (define c (string-ref lower i))
         (cond
           [(alnum? c)
            (unless run-start
              (when need-dash?
                (set! chunks (cons "-" chunks))
                (set! need-dash? #f))
              (set! run-start i))]
           [else
            (when run-start
              (set! chunks (cons (substring lower run-start i) chunks))
              (set! run-start #f)
              (set! need-dash? #t))])
         (set! i (+ i 1))
         (inner (+ k 1))))))
  (when run-start
    (set! chunks (cons (substring lower run-start len) chunks)))
  (define slug (safe-string-append (safe-reverse chunks)))
  (if (string=? slug "") "section" slug))

(define (markdown->toc md)
  (if (not (string? md))
      '()
      (let ([cur (str-split-char (normalize-newlines md) #\newline)]
            [in-code? #f]
            [seen (hash)]
            [acc '()])
        (run-iterative
         (lambda () (pair? cur))
         (lambda ()
           (let inner ([k 0])
             (when (and (< k 16) (pair? cur))
               (define line (car cur))
               (set! cur (cdr cur))
               (define tline (str-trim line))
               (cond
                 [(str-prefix? tline "```")
                  (set! in-code? (not in-code?))]
                 [in-code? (void)]
                 [else
                  (define-values (lvl raw-txt) (match-atx-heading line))
                  (when lvl
                    (define txt (normalize-ws (strip-inline-markdown raw-txt)))
                    (unless (string=? txt "")
                      (define base (slugify-heading-anchor txt))
                      (define cnt (+ 1 (hash-ref seen base 0)))
                      (define anchor
                        (if (= cnt 1)
                            base
                            (string-append base "-" (number->string cnt))))
                      (set! seen (hash-set seen base cnt))
                      (set! acc (cons (list lvl txt anchor) acc))))])
               (inner (+ k 1))))))
        (safe-reverse acc))))
