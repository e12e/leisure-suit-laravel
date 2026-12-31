#lang racket/base

;; Pure portable natural-prose entity formatting and Inform-7-style
;; single-pass string template interpolation ([name of target], [room], etc.).

(require "strings.rkt"
         "world.rkt"
         "lsl-compiler.rkt")

(provide
 (struct-out lsl-format-result)
 (struct-out xanadu-transclude)
 (struct-out stage-link)
 format-lsl-source
 format-thing-prose
 interpolate-template
 markdown->plain-text
 markdown->excerpt
 markdown->toc
 escape-html-string
 normalize-lookup-key
 encode-uri-component
 safe-decode-uri-component
 safe-record-path-segment
 extract-wikilinks
 extract-xanadu-links
 parse-xanadu-wikilink
 compute-backlinks
 markdown->html)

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

(struct xanadu-transclude (handle site-slug record-slug version sha256) #:transparent)
(struct stage-link (handle site-slug room-slug label) #:transparent)

(define (parse-xanadu-wikilink raw)
  (if (not (string? raw))
      #f
      (let* ([trimmed0 (str-trim raw)]
             [inner (if (and (>= (string-length trimmed0) 4)
                             (str-prefix? trimmed0 "[[")
                             (string=? (substring trimmed0 (- (string-length trimmed0) 2)) "]]"))
                        (str-trim (substring trimmed0 2 (- (string-length trimmed0) 2)))
                        trimmed0)])
        (cond
          [(or (string=? inner "")
               (bounded-find-char inner #\[ 0)
               (bounded-find-char inner #\] 0)
               (bounded-find-char inner #\newline 0))
           #f]
          [(str-prefix? inner "transclude:")
           (let ([spec-str (str-trim (substring inner 11))])
             (if (bounded-find-char spec-str #\| 0)
                 #f
                 (let-values ([(h s r ver sha) (parse-xanadu-transclude-target spec-str)])
                   (and h s r ver (xanadu-transclude h s r ver sha)))))]
          [(str-prefix? inner "world:")
           (let* ([bar (bounded-find-char inner #\| 0)]
                  [target-raw (if bar (str-trim (substring inner 0 bar)) inner)]
                  [raw-lbl (if bar (str-trim (substring inner (+ bar 1))) "")]
                  [path-str (str-trim (substring target-raw 6))])
             (let-values ([(h s room) (parse-xanadu-world-link-target path-str)])
               (and h s room
                    (let ([fallback-lbl (string-append "@" h "/" s "/" room)])
                      (stage-link h s room (if (string=? raw-lbl "") fallback-lbl raw-lbl))))))]
          [else #f]))))

(define (resolve-wikilink-label inner)
  (define xnode (parse-xanadu-wikilink inner))
  (cond
    [(xanadu-transclude? xnode)
     (string-append "@"
                    (xanadu-transclude-handle xnode)
                    "/"
                    (xanadu-transclude-site-slug xnode)
                    "/p/"
                    (xanadu-transclude-record-slug xnode)
                    "@v"
                    (number->string (xanadu-transclude-version xnode)))]
    [(stage-link? xnode)
     (stage-link-label xnode)]
    [else
     (define trimmed (str-trim inner))
     (if (string=? trimmed "")
         #f
         (let ([bar (find-char-from trimmed #\| 0)])
           (if bar
               (let ([target (str-trim (substring trimmed 0 bar))]
                     [label (str-trim (substring trimmed (+ bar 1)))])
                 (and (not (string=? target ""))
                      (if (string=? label "") target label)))
               trimmed)))]))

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

(define (str-trim-left s)
  (define len (string-length s))
  (define start 0)
  (run-iterative
   (lambda () (and (< start len) (char-whitespace? (string-ref s start))))
   (lambda ()
     (let inner ([k 0])
       (when (and (< k 32) (< start len) (char-whitespace? (string-ref s start)))
         (set! start (+ start 1))
         (inner (+ k 1))))))
  (if (= start 0) s (substring s start len)))

(define (strip-block-prefix line)
  (define left-trimmed (str-trim-left line))
  (define len (string-length left-trimmed))
  (define-values (hlvl htext) (match-atx-heading line))
  (cond
    [hlvl htext]
    [(and (> len 0) (char=? (string-ref left-trimmed 0) #\>))
     (str-trim (substring left-trimmed 1))]
    [(and (>= len 2)
          (or (char=? (string-ref left-trimmed 0) #\-)
              (char=? (string-ref left-trimmed 0) #\*)
              (char=? (string-ref left-trimmed 0) #\+))
          (char-whitespace? (string-ref left-trimmed 1)))
     (str-trim (substring left-trimmed 2))]
    [else
     ;; Ordered list prefix: <digits>. <text>
     (define i 0)
     (run-iterative
      (lambda ()
        (and (< i len)
             (let ([c (char->integer (string-ref left-trimmed i))])
               (and (>= c 48) (<= c 57)))))
      (lambda ()
        (let d-inner ([m 0])
          (when (and (< m 32)
                     (< i len)
                     (let ([c (char->integer (string-ref left-trimmed i))])
                       (and (>= c 48) (<= c 57))))
            (set! i (+ i 1))
            (d-inner (+ m 1))))))
     (if (and (> i 0)
              (< (+ i 1) len)
              (char=? (string-ref left-trimmed i) #\.)
              (char-whitespace? (string-ref left-trimmed (+ i 1))))
         (str-trim (substring left-trimmed (+ i 2)))
         (str-trim left-trimmed))]))

(define (find-valid-wikilink-close-cached s find-wikiclose open-pos len)
  (define close (find-wikiclose (+ open-pos 2)))
  (and close
       (not (bounded-find-char s #\[ (+ open-pos 2) close))
       (not (bounded-find-char s #\] (+ open-pos 2) close))
       (not (bounded-find-char s #\newline (+ open-pos 2) close))
       close))

(define (has-unescaped-pipe? s)
  (if (not (bounded-find-char s #\| 0))
      #f
      (let* ([len (string-length s)]
             [find-wikiclose (make-cached-substr-finder s "]]" len)]
             [i 0]
             [hit? #f])
        (run-iterative
         (lambda () (and (not hit?) (< i len)))
         (lambda ()
           (let inner ([k 0])
             (when (and (< k 32) (not hit?) (< i len))
               (define ch (string-ref s i))
               (cond
                 [(and (char=? ch #\\)
                       (< (+ i 1) len)
                       (char=? (string-ref s (+ i 1)) #\|))
                  (set! i (+ i 2))
                  (inner (+ k 1))]
                 [(and (char=? ch #\[)
                       (< (+ i 1) len)
                       (char=? (string-ref s (+ i 1)) #\[))
                  (define close (find-valid-wikilink-close-cached s find-wikiclose i len))
                  (set! i (if close (+ close 2) (+ i 1)))
                  (inner (+ k 1))]
                 [(char=? ch #\|)
                  (set! hit? #t)]
                 [else
                  (set! i (+ i 1))
                  (inner (+ k 1))])))))
        hit?)))

(define (parse-table-row-cells line)
  (define trimmed (str-trim line))
  (define len (string-length trimmed))
  (cond
    [(= len 0) '()]
    [(and (= len 1) (char=? (string-ref trimmed 0) #\|)) '("")]
    [else
     (define find-wikiclose (make-cached-substr-finder trimmed "]]" len))
     (define i (if (char=? (string-ref trimmed 0) #\|) 1 0))
     (define buf '())
     (define cells '())
     (define trailing-outer-pipe? #f)
     (run-iterative
      (lambda () (< i len))
      (lambda ()
        (let inner ([k 0])
          (when (and (< k 32) (< i len))
            (define ch (string-ref trimmed i))
            (cond
              [(and (char=? ch #\\)
                    (< (+ i 1) len)
                    (char=? (string-ref trimmed (+ i 1)) #\|))
               (set! buf (cons "|" buf))
               (set! i (+ i 2))
               (inner (+ k 1))]
              [(and (char=? ch #\[)
                    (< (+ i 1) len)
                    (char=? (string-ref trimmed (+ i 1)) #\[))
               (define close (find-valid-wikilink-close-cached trimmed find-wikiclose i len))
               (cond
                 [close
                  (set! buf (cons (substring trimmed i (+ close 2)) buf))
                  (set! i (+ close 2))]
                 [else
                  (set! buf (cons "[" buf))
                  (set! i (+ i 1))])
               (inner (+ k 1))]
              [(char=? ch #\|)
               (set! cells (cons (str-trim (safe-string-append (safe-reverse buf))) cells))
               (set! buf '())
               (cond
                 [(= (+ i 1) len)
                  (set! trailing-outer-pipe? #t)
                  (set! i len)]
                 [else
                  (set! i (+ i 1))
                  (inner (+ k 1))])]
              [else
               (define j (+ i 1))
               (run-iterative
                (lambda ()
                  (and (< j len)
                       (let ([c (string-ref trimmed j)])
                         (not (or (char=? c #\\)
                                  (char=? c #\[)
                                  (char=? c #\|))))))
                (lambda ()
                  (let span-inner ([m 0])
                    (when (and (< m 32)
                               (< j len)
                               (let ([c (string-ref trimmed j)])
                                 (not (or (char=? c #\\)
                                          (char=? c #\[)
                                          (char=? c #\|)))))
                      (set! j (+ j 1))
                      (span-inner (+ m 1))))))
               (set! buf (cons (substring trimmed i j) buf))
               (set! i j)
               (inner (+ k 1))])))))
     (unless trailing-outer-pipe?
       (set! cells (cons (str-trim (safe-string-append (safe-reverse buf))) cells)))
     (safe-reverse cells)]))

(define (parse-table-separator-cell cell)
  (define s (str-trim cell))
  (define len (string-length s))
  (if (< len 3)
      #f
      (let* ([left? (char=? (string-ref s 0) #\:)]
             [right? (char=? (string-ref s (- len 1)) #\:)]
             [start (if left? 1 0)]
             [end (if right? (- len 1) len)])
        (if (< (- end start) 3)
            #f
            (let ([i start] [ok? #t])
              (run-iterative
               (lambda () (and ok? (< i end)))
               (lambda ()
                 (let inner ([k 0])
                   (when (and (< k 32) ok? (< i end))
                     (unless (char=? (string-ref s i) #\-)
                       (set! ok? #f))
                     (set! i (+ i 1))
                     (inner (+ k 1))))))
              (if (not ok?)
                  #f
                  (cond
                    [(and left? right?) 'center]
                    [right? 'right]
                    [left? 'left]
                    [else 'none])))))))

(define (table-separator-chars-only? s)
  (define len (string-length s))
  (define i 0)
  (define ok? #t)
  (run-iterative
   (lambda () (and ok? (< i len)))
   (lambda ()
     (let inner ([k 0])
       (when (and (< k 32) ok? (< i len))
         (define c (string-ref s i))
         (unless (or (char=? c #\-)
                     (char=? c #\:)
                     (char=? c #\|)
                     (char-whitespace? c))
           (set! ok? #f))
         (set! i (+ i 1))
         (inner (+ k 1))))))
  ok?)

(define (match-table-separator-line line)
  (define tline (str-trim line))
  (if (or (< (string-length tline) 3)
          (not (table-separator-chars-only? tline)))
      #f
      (let ([cells (parse-table-row-cells tline)])
        (if (and (pair? cells)
                 (or (bounded-find-char tline #\| 0)
                     (>= (safe-length cells) 2)))
            (let ([cur cells] [acc '()] [ok? #t])
              (run-iterative
               (lambda () (and ok? (pair? cur)))
               (lambda ()
                 (let inner ([k 0])
                   (when (and (< k 16) ok? (pair? cur))
                     (define al (parse-table-separator-cell (car cur)))
                     (if al
                         (begin
                           (set! acc (cons al acc))
                           (set! cur (cdr cur))
                           (inner (+ k 1)))
                         (set! ok? #f))))))
              (if ok? (safe-reverse acc) #f))
            #f))))

(define (match-hr-line line)
  (define tline (str-trim line))
  (define len (string-length tline))
  (if (< len 3)
      #f
      (let ([ch (string-ref tline 0)])
        (if (not (or (char=? ch #\-) (char=? ch #\*) (char=? ch #\_)))
            #f
            (let ([i 1] [ok? #t])
              (run-iterative
               (lambda () (and ok? (< i len)))
               (lambda ()
                 (let inner ([k 0])
                   (when (and (< k 32) ok? (< i len))
                     (unless (char=? (string-ref tline i) ch)
                       (set! ok? #f))
                     (set! i (+ i 1))
                     (inner (+ k 1))))))
              ok?)))))

(define (table-cells->plain-text cells)
  (define cur cells)
  (define parts '())
  (run-iterative
   (lambda () (pair? cur))
   (lambda ()
     (let inner ([k 0])
       (when (and (< k 16) (pair? cur))
         (define plain (normalize-ws (strip-inline-markdown (car cur))))
         (unless (string=? plain "")
           (set! parts (cons plain parts)))
         (set! cur (cdr cur))
         (inner (+ k 1))))))
  (str-join (safe-reverse parts) " "))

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
            [in-table? #f]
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
                  (set! in-code? (not in-code?))
                  (set! in-table? #f)]
                 [in-code? (void)]
                 [(string=? tline "")
                  (set! in-table? #f)]
                 [(and (not in-table?)
                       (has-unescaped-pipe? line)
                       (pair? cur)
                       (let* ([hdr (parse-table-row-cells line)]
                              [sep (match-table-separator-line (car cur))])
                         (and sep
                              (pair? hdr)
                              (= (safe-length hdr) (safe-length sep))
                              hdr)))
                  => (lambda (hdr-cells)
                       (set! cur (cdr cur))
                       (set! in-table? #t)
                       (define plain (table-cells->plain-text hdr-cells))
                       (unless (string=? plain "")
                         (set! parts (cons plain parts))))]
                 [(match-table-separator-line line)
                  (void)]
                 [(match-hr-line line)
                  (set! in-table? #f)]
                 [(and in-table?
                       (table-body-row? line))
                  (define plain (table-cells->plain-text (parse-table-row-cells line)))
                  (unless (string=? plain "")
                    (set! parts (cons plain parts)))]
                 [(and (str-prefix? tline "|")
                       (has-unescaped-pipe? line))
                  (set! in-table? #f)
                  (define plain (table-cells->plain-text (parse-table-row-cells line)))
                  (unless (string=? plain "")
                    (set! parts (cons plain parts)))]
                 [else
                  (set! in-table? #f)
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

(define (val->raw-text v)
  (cond
    [(not v) ""]
    [(string? v) v]
    [(symbol? v) (symbol->string v)]
    [(number? v) (number->string v)]
    [else (format "~a" v)]))

(define (escape-html-string v)
  (define s (val->raw-text v))
  (define len (string-length s))
  (define (html-special? c)
    (or (char=? c #\&)
        (char=? c #\<)
        (char=? c #\>)
        (char=? c #\")
        (char=? c #\')))
  (define i 0)
  (define chunks '())
  (run-iterative
   (lambda () (< i len))
   (lambda ()
     (let inner ([k 0])
       (when (and (< k 32) (< i len))
         (define c (string-ref s i))
         (cond
           [(char=? c #\&)
            (set! chunks (cons "&amp;" chunks))
            (set! i (+ i 1))
            (inner (+ k 1))]
           [(char=? c #\<)
            (set! chunks (cons "&lt;" chunks))
            (set! i (+ i 1))
            (inner (+ k 1))]
           [(char=? c #\>)
            (set! chunks (cons "&gt;" chunks))
            (set! i (+ i 1))
            (inner (+ k 1))]
           [(char=? c #\")
            (set! chunks (cons "&quot;" chunks))
            (set! i (+ i 1))
            (inner (+ k 1))]
           [(char=? c #\')
            (set! chunks (cons "&#39;" chunks))
            (set! i (+ i 1))
            (inner (+ k 1))]
           [else
            (define j (+ i 1))
            (run-iterative
             (lambda () (and (< j len) (not (html-special? (string-ref s j)))))
             (lambda ()
               (let span-inner ([m 0])
                 (when (and (< m 64) (< j len) (not (html-special? (string-ref s j))))
                   (set! j (+ j 1))
                   (span-inner (+ m 1))))))
            (set! chunks (cons (substring s i j) chunks))
            (set! i j)
            (inner (+ k 1))])))))
  (safe-string-append (safe-reverse chunks)))

(define (escape-html-md v)
  (escape-html-string v))

(define (slugify-ascii-alnum text)
  (define lower (str-downcase (str-trim (val->raw-text text))))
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
  (safe-string-append (safe-reverse chunks)))

(define (normalize-lookup-key text)
  (slugify-ascii-alnum text))

(define (slugify-heading-anchor text)
  (define slug (slugify-ascii-alnum text))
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

;; ---------------------------------------------------------------------------
;; Pure UTF-8 URI Percent-Encoding/Decoding & Safe Record Path Segments
;; ---------------------------------------------------------------------------

(define HEX-DIGITS "0123456789ABCDEF")

(define (uri-unreserved-cp? cp)
  (or (and (>= cp 65) (<= cp 90))
      (and (>= cp 97) (<= cp 122))
      (and (>= cp 48) (<= cp 57))
      (= cp 45)
      (= cp 95)
      (= cp 46)
      (= cp 33)
      (= cp 126)
      (= cp 42)
      (= cp 39)
      (= cp 40)
      (= cp 41)))

(define (pct-byte b)
  (string #\%
          (string-ref HEX-DIGITS (bitwise-and (arithmetic-shift b -4) #xF))
          (string-ref HEX-DIGITS (bitwise-and b #xF))))

(define (encode-uri-component v)
  (define s (val->raw-text v))
  (define len (string-length s))
  (define i 0)
  (define chunks '())
  (run-iterative
   (lambda () (< i len))
   (lambda ()
     (let inner ([k 0])
       (when (and (< k 32) (< i len))
         (define cp (char->integer (string-ref s i)))
         (cond
           [(uri-unreserved-cp? cp)
            (set! chunks (cons (substring s i (+ i 1)) chunks))]
           [(<= cp #x7F)
            (set! chunks (cons (pct-byte cp) chunks))]
           [(<= cp #x7FF)
            (set! chunks (cons (pct-byte (bitwise-ior #x80 (bitwise-and cp #x3F)))
                               (cons (pct-byte (bitwise-ior #xC0 (arithmetic-shift cp -6)))
                                     chunks)))]
           [(<= cp #xFFFF)
            (set! chunks (cons (pct-byte (bitwise-ior #x80 (bitwise-and cp #x3F)))
                               (cons (pct-byte (bitwise-ior #x80 (bitwise-and (arithmetic-shift cp -6) #x3F)))
                                     (cons (pct-byte (bitwise-ior #xE0 (arithmetic-shift cp -12)))
                                           chunks))))]
           [else
            (set! chunks (cons (pct-byte (bitwise-ior #x80 (bitwise-and cp #x3F)))
                               (cons (pct-byte (bitwise-ior #x80 (bitwise-and (arithmetic-shift cp -6) #x3F)))
                                     (cons (pct-byte (bitwise-ior #x80 (bitwise-and (arithmetic-shift cp -12) #x3F)))
                                           (cons (pct-byte (bitwise-ior #xF0 (arithmetic-shift cp -18)))
                                                 chunks)))))])
         (set! i (+ i 1))
         (inner (+ k 1))))))
  (safe-string-append (safe-reverse chunks)))

(define (hex-val c)
  (define code (char->integer c))
  (cond
    [(and (>= code 48) (<= code 57)) (- code 48)]
    [(and (>= code 65) (<= code 70)) (- code 55)]
    [(and (>= code 97) (<= code 102)) (- code 87)]
    [else #f]))

(define (read-pct-byte s pos len)
  (if (and (< (+ pos 2) len)
           (char=? (string-ref s pos) #\%))
      (let ([hi (hex-val (string-ref s (+ pos 1)))]
            [lo (hex-val (string-ref s (+ pos 2)))])
        (and hi lo (+ (* hi 16) lo)))
      #f))

(define (safe-decode-uri-component v)
  (define s (val->raw-text v))
  (define len (string-length s))
  (define i 0)
  (define bad? #f)
  (define chunks '())
  (run-iterative
   (lambda () (and (not bad?) (< i len)))
   (lambda ()
     (let inner ([k 0])
       (when (and (< k 32) (not bad?) (< i len))
         (define ch (string-ref s i))
         (cond
           [(not (char=? ch #\%))
            (set! chunks (cons (substring s i (+ i 1)) chunks))
            (set! i (+ i 1))
            (inner (+ k 1))]
           [else
            (define b0 (read-pct-byte s i len))
            (cond
              [(not b0)
               (set! bad? #t)]
              [(< b0 #x80)
               (set! chunks (cons (string (integer->char b0)) chunks))
               (set! i (+ i 3))
               (inner (+ k 1))]
              [(and (>= b0 #xC2) (<= b0 #xDF))
               (define b1 (read-pct-byte s (+ i 3) len))
               (if (and b1 (>= b1 #x80) (<= b1 #xBF))
                   (let ([cp (bitwise-ior (arithmetic-shift (bitwise-and b0 #x1F) 6)
                                          (bitwise-and b1 #x3F))])
                     (set! chunks (cons (string (integer->char cp)) chunks))
                     (set! i (+ i 6))
                     (inner (+ k 1)))
                   (set! bad? #t))]
              [(and (>= b0 #xE0) (<= b0 #xEF))
               (define b1 (read-pct-byte s (+ i 3) len))
               (define b2 (read-pct-byte s (+ i 6) len))
               (if (and b1 b2
                        (>= b1 #x80) (<= b1 #xBF)
                        (>= b2 #x80) (<= b2 #xBF))
                   (let ([cp (bitwise-ior (arithmetic-shift (bitwise-and b0 #x0F) 12)
                                          (arithmetic-shift (bitwise-and b1 #x3F) 6)
                                          (bitwise-and b2 #x3F))])
                     (if (and (>= cp #x800) (or (< cp #xD800) (> cp #xDFFF)))
                         (begin
                           (set! chunks (cons (string (integer->char cp)) chunks))
                           (set! i (+ i 9))
                           (inner (+ k 1)))
                         (set! bad? #t)))
                   (set! bad? #t))]
              [(and (>= b0 #xF0) (<= b0 #xF4))
               (define b1 (read-pct-byte s (+ i 3) len))
               (define b2 (read-pct-byte s (+ i 6) len))
               (define b3 (read-pct-byte s (+ i 9) len))
               (if (and b1 b2 b3
                        (>= b1 #x80) (<= b1 #xBF)
                        (>= b2 #x80) (<= b2 #xBF)
                        (>= b3 #x80) (<= b3 #xBF))
                   (let ([cp (bitwise-ior (arithmetic-shift (bitwise-and b0 #x07) 18)
                                          (arithmetic-shift (bitwise-and b1 #x3F) 12)
                                          (arithmetic-shift (bitwise-and b2 #x3F) 6)
                                          (bitwise-and b3 #x3F))])
                     (if (and (>= cp #x10000) (<= cp #x10FFFF))
                         (begin
                           (set! chunks (cons (string (integer->char cp)) chunks))
                           (set! i (+ i 12))
                           (inner (+ k 1)))
                         (set! bad? #t)))
                   (set! bad? #t))]
              [else
               (set! bad? #t)])])))))
  (if bad? #f (safe-string-append (safe-reverse chunks))))

(define (has-dot-dot-segment? s)
  (define len (string-length s))
  (define (sep? c) (or (char=? c #\/) (char=? c #\\)))
  (define i 0)
  (define hit? #f)
  (run-iterative
   (lambda () (and (not hit?) (< (+ i 1) len)))
   (lambda ()
     (let inner ([k 0])
       (when (and (< k 32) (not hit?) (< (+ i 1) len))
         (when (and (char=? (string-ref s i) #\.)
                    (char=? (string-ref s (+ i 1)) #\.)
                    (or (= i 0) (sep? (string-ref s (- i 1))))
                    (or (= (+ i 2) len) (sep? (string-ref s (+ i 2)))))
           (set! hit? #t))
         (set! i (+ i 1))
         (inner (+ k 1))))))
  hit?)

(define (safe-record-path-segment raw-slug [fallback-id "record"])
  (define str (str-trim (val->raw-text raw-slug)))
  (cond
    [(or (string=? str "")
         (string=? str ".")
         (string=? str "..")
         (has-dot-dot-segment? str))
     (define fb1 (normalize-lookup-key fallback-id))
     (define fb2 (normalize-lookup-key str))
     (define fb
       (cond
         [(not (string=? fb1 "")) fb1]
         [(not (string=? fb2 "")) fb2]
         [else "record"]))
     (encode-uri-component fb)]
    [else
     (encode-uri-component str)]))

;; ---------------------------------------------------------------------------
;; Portable Markdown -> HTML, Wikilink Extractor, and Backlink Engine
;; ---------------------------------------------------------------------------

(define (md-flex-ref h sym [default #f])
  (if (not (hash? h))
      default
      (cond
        [(hash-has-key? h sym) (hash-ref h sym)]
        [else
         (define s (symbol->string sym))
         (if (hash-has-key? h s) (hash-ref h s) default)])))

(define (md-non-empty-str v)
  (if (not v)
      #f
      (let ([s (str-trim (val->raw-text v))])
        (if (string=? s "") #f s))))

(define (md-rec-id r)
  (cond
    [(thing-inst? r) (thing-inst-id r)]
    [(hash? r) (md-flex-ref r 'id #f)]
    [else #f]))

(define (md-rec-props r)
  (cond
    [(thing-inst? r) (thing-inst-properties r)]
    [(hash? r)
     (define p1 (md-flex-ref r 'properties #f))
     (if (hash? p1)
         p1
         (let ([p2 (md-flex-ref r 'props #f)])
           (if (hash? p2) p2 (hasheq))))]
    [else (hasheq)]))

(define (md-rec-name r)
  (cond
    [(thing-inst? r) (thing-inst-name r)]
    [(hash? r) (val->raw-text (md-flex-ref r 'name ""))]
    [else ""]))

(define (md-rec-description r)
  (cond
    [(thing-inst? r) (thing-inst-description r)]
    [(hash? r) (val->raw-text (md-flex-ref r 'description ""))]
    [else ""]))

(define (md-rec-slug-prop r)
  (define props (md-rec-props r))
  (or (md-non-empty-str (md-flex-ref props 'slug #f))
      (and (hash? r) (md-non-empty-str (md-flex-ref r 'slug #f)))))

(define (md-rec-title-prop r)
  (define props (md-rec-props r))
  (or (md-non-empty-str (md-flex-ref props 'title #f))
      (and (hash? r) (md-non-empty-str (md-flex-ref r 'title #f)))))

(define (md-rec-body r)
  (define props (md-rec-props r))
  (or (md-non-empty-str (md-flex-ref props 'body #f))
      (and (hash? r) (md-non-empty-str (md-flex-ref r 'body #f)))
      (md-non-empty-str (md-rec-description r))
      ""))

(define (build-record-lookup-map records)
  (define by-key (hash))
  (when (list? records)
    (define cur records)
    (run-iterative
     (lambda () (pair? cur))
     (lambda ()
       (let inner ([k 0])
         (when (and (< k 16) (pair? cur))
           (define item (car cur))
           (set! cur (cdr cur))
           (define rid (md-rec-id item))
           (define rslug (md-rec-slug-prop item))
           (when (or rid rslug)
             (define props (md-rec-props item))
             (define candidates
               (list rid
                     (and (hash? item) (md-flex-ref item 'slug #f))
                     (md-flex-ref props 'slug #f)
                     (and (hash? item) (md-flex-ref item 'title #f))
                     (md-flex-ref props 'title #f)
                     (md-rec-name item)
                     (and (hash? item) (md-flex-ref item 'xanadu-source #f))
                     (and (hash? item) (md-flex-ref item 'xanaduSource #f))
                     (md-flex-ref props 'xanadu-source #f)
                     (md-flex-ref props 'xanaduSource #f)))
             (safe-for-each
              (lambda (c)
                (define nk (normalize-lookup-key c))
                (when (and (not (string=? nk ""))
                           (not (hash-has-key? by-key nk)))
                  (set! by-key (hash-set by-key nk item))))
              candidates))
           (inner (+ k 1)))))))
  by-key)

(define (encode-wiki-slug resolved)
  (define props (md-rec-props resolved))
  (define raw-slug
    (or (md-non-empty-str (md-flex-ref props 'slug #f))
        (and (hash? resolved) (md-non-empty-str (md-flex-ref resolved 'slug #f)))
        (md-non-empty-str (md-rec-id resolved))
        ""))
  (safe-record-path-segment raw-slug (md-rec-id resolved)))

(define (extract-wikilinks md)
  (if (not (string? md))
      '()
      (let* ([s (normalize-newlines md)]
             [len (string-length s)]
             [find-fence (make-cached-substr-finder s "```" len)]
             [find-open (make-cached-substr-finder s "[[" len)]
             [find-close (make-cached-substr-finder s "]]" len)]
             [i 0]
             [acc '()])
        (run-iterative
         (lambda () (< i len))
         (lambda ()
           (let inner ([k 0])
             (when (and (< k 32) (< i len))
               (define open-pos (find-open i))
               (cond
                 [(not open-pos)
                  (set! i len)]
                 [else
                  (define fence-pos (find-fence i))
                  (define fence-end (and fence-pos (< fence-pos open-pos) (find-fence (+ fence-pos 3))))
                  (cond
                    [fence-end
                     (set! i (+ fence-end 3))
                     (inner (+ k 1))]
                    [else
                     (define close-pos (find-close (+ open-pos 2)))
                     (cond
                       [(not close-pos)
                        (set! i len)]
                       [(or (bounded-find-char s #\[ (+ open-pos 2) close-pos)
                            (bounded-find-char s #\] (+ open-pos 2) close-pos))
                        (set! i (+ open-pos 1))
                        (inner (+ k 1))]
                       [else
                        (define raw-inner (str-trim (substring s (+ open-pos 2) close-pos)))
                        (unless (string=? raw-inner "")
                          (define bar (bounded-find-char raw-inner #\| 0))
                          (define target (if bar (str-trim (substring raw-inner 0 bar)) raw-inner))
                          (unless (string=? target "")
                            (set! acc (cons target acc))))
                        (set! i (+ close-pos 2))
                        (inner (+ k 1))])])])))))
        (safe-reverse acc))))

(define (extract-xanadu-links md)
  (if (not (string? md))
      '()
      (let* ([s (normalize-newlines md)]
             [len (string-length s)]
             [find-fence (make-cached-substr-finder s "```" len)]
             [find-open (make-cached-substr-finder s "[[" len)]
             [find-close (make-cached-substr-finder s "]]" len)]
             [i 0]
             [acc '()])
        (run-iterative
         (lambda () (< i len))
         (lambda ()
           (let inner ([k 0])
             (when (and (< k 32) (< i len))
               (define open-pos (find-open i))
               (cond
                 [(not open-pos)
                  (set! i len)]
                 [else
                  (define fence-pos (find-fence i))
                  (define fence-end (and fence-pos (< fence-pos open-pos) (find-fence (+ fence-pos 3))))
                  (cond
                    [fence-end
                     (set! i (+ fence-end 3))
                     (inner (+ k 1))]
                    [else
                     (define close-pos (find-close (+ open-pos 2)))
                     (cond
                       [(not close-pos)
                        (set! i len)]
                       [(or (bounded-find-char s #\[ (+ open-pos 2) close-pos)
                            (bounded-find-char s #\] (+ open-pos 2) close-pos))
                        (set! i (+ open-pos 1))
                        (inner (+ k 1))]
                       [else
                        (define raw-inner (str-trim (substring s (+ open-pos 2) close-pos)))
                        (define parsed (parse-xanadu-wikilink raw-inner))
                        (when parsed
                          (set! acc (cons parsed acc)))
                        (set! i (+ close-pos 2))
                        (inner (+ k 1))])])])))))
        (safe-reverse acc))))

(define (compute-backlinks things-list)
  (if (not (list? things-list))
      (hash)
      (let ([lookup (build-record-lookup-map things-list)]
            [backlinks (hash)]
            [cur things-list])
        (run-iterative
         (lambda () (pair? cur))
         (lambda ()
           (let inner ([k 0])
             (when (and (< k 16) (pair? cur))
               (define src (car cur))
               (set! cur (cdr cur))
               (define src-id (md-rec-id src))
               (when src-id
                 (define src-id-str (val->raw-text src-id))
                 (define body (md-rec-body src))
                 (define targets (extract-wikilinks body))
                 (define seen-targets (hash))
                 (define src-name
                   (or (md-non-empty-str (md-rec-name src)) src-id-str))
                 (define src-title
                   (or (md-rec-title-prop src) src-name))
                 (define src-slug
                   (or (md-rec-slug-prop src) src-id-str))
                 (define entry
                   (hasheq 'id src-id
                           'name src-name
                           'title src-title
                           'slug src-slug))
                 (safe-for-each
                  (lambda (raw-target)
                    (define resolved (hash-ref lookup (normalize-lookup-key raw-target) #f))
                    (define res-id (and resolved (md-rec-id resolved)))
                    (when res-id
                      (define res-id-str (val->raw-text res-id))
                      (unless (or (string=? res-id-str src-id-str)
                                  (hash-has-key? seen-targets res-id-str))
                        (set! seen-targets (hash-set seen-targets res-id-str #t))
                        (define existing (hash-ref backlinks res-id '()))
                        (set! backlinks (hash-set backlinks res-id (cons entry existing))))))
                  targets))
               (inner (+ k 1))))))
        ;; Reverse each bucket so source order is preserved
        (let ([keys (hash-map backlinks (lambda (k _v) k))]
              [out (hash)])
          (run-iterative
           (lambda () (pair? keys))
           (lambda ()
             (let inner ([k 0])
               (when (and (< k 32) (pair? keys))
                 (define key (car keys))
                 (set! keys (cdr keys))
                 (set! out (hash-set out key (safe-reverse (hash-ref backlinks key))))
                 (inner (+ k 1))))))
          out))))

(define (string-has-ws-or-ctrl? s)
  (define len (string-length s))
  (define i 0)
  (define hit? #f)
  (run-iterative
   (lambda () (and (not hit?) (< i len)))
   (lambda ()
     (let inner ([k 0])
       (when (and (< k 32) (not hit?) (< i len))
         (when (<= (char->integer (string-ref s i)) 32)
           (set! hit? #t))
         (set! i (+ i 1))
         (inner (+ k 1))))))
  hit?)

(define (find-url-scheme-colon s)
  (define len (string-length s))
  (define i 0)
  (define colon-pos #f)
  (define stop? #f)
  (run-iterative
   (lambda () (and (not stop?) (not colon-pos) (< i len)))
   (lambda ()
     (let inner ([k 0])
       (when (and (< k 32) (not stop?) (not colon-pos) (< i len))
         (define c (string-ref s i))
         (cond
           [(char=? c #\:) (set! colon-pos i)]
           [(or (char=? c #\/) (char=? c #\?) (char=? c #\#)) (set! stop? #t)]
           [else
            (set! i (+ i 1))
            (inner (+ k 1))])))))
  colon-pos)

(define (valid-world-id-str? s)
  (define len (string-length s))
  (and (> len 0)
       (let ([c0 (char->integer (string-ref s 0))])
         (or (and (>= c0 97) (<= c0 122))
             (and (>= c0 48) (<= c0 57))))
       (let ([i 1] [ok? #t])
         (run-iterative
          (lambda () (and ok? (< i len)))
          (lambda ()
            (let inner ([k 0])
              (when (and (< k 32) ok? (< i len))
                (define code (char->integer (string-ref s i)))
                (unless (or (and (>= code 97) (<= code 122))
                            (and (>= code 48) (<= code 57))
                            (= code 45))
                  (set! ok? #f))
                (set! i (+ i 1))
                (inner (+ k 1))))))
         ok?)))

(define (parse-world-teleport-href raw-url)
  (define trimmed (str-trim raw-url))
  (define low (str-downcase trimmed))
  (and (str-prefix? low "lsl://world/")
       (not (string-has-ws-or-ctrl? trimmed))
       (let* ([rest (substring low 12)]
              [slash (bounded-find-char rest #\/ 0)]
              [world-part (if slash (substring rest 0 slash) rest)]
              [room-part (if slash (substring trimmed (+ 12 slash)) "/")]
              [qpos (bounded-find-char room-part #\? 0)]
              [hpos (bounded-find-char room-part #\# 0)])
         (and (valid-world-id-str? world-part)
              (not qpos)
              (not hpos)
              (cons world-part room-part)))))

(define (safe-markdown-href? raw-url)
  (define trimmed (str-trim raw-url))
  (define len (string-length trimmed))
  (cond
    [(= len 0) #f]
    [(string-has-ws-or-ctrl? trimmed) #f]
    [(str-prefix? trimmed "//") #f]
    [(str-prefix? trimmed "/") #t]
    [(str-prefix? trimmed "#") #t]
    [(parse-world-teleport-href trimmed) #t]
    [(string=? (str-downcase trimmed) "lsl://tutorial") #t]
    [else
     (define colon-pos (find-url-scheme-colon trimmed))
     (cond
       [(not colon-pos) #t]
       [(= colon-pos 0) #f]
       [else
        (define scheme (str-downcase (substring trimmed 0 colon-pos)))
        (cond
          [(or (string=? scheme "http") (string=? scheme "https"))
           (and (> len (+ colon-pos 3))
                (string=? (substring trimmed colon-pos (+ colon-pos 3)) "://"))]
          [(string=? scheme "mailto")
           (> len (+ colon-pos 1))]
          [else #f])])]))

(define (safe-markdown-image-href? raw-url)
  (define trimmed (str-trim raw-url))
  (define len (string-length trimmed))
  (cond
    [(= len 0) #f]
    [(string-has-ws-or-ctrl? trimmed) #f]
    [(str-prefix? trimmed "//") #f]
    [(str-prefix? trimmed "/") #t]
    [else
     (define colon-pos (find-url-scheme-colon trimmed))
     (cond
       [(not colon-pos) #t]
       [(= colon-pos 0) #f]
       [else
        (define scheme (str-downcase (substring trimmed 0 colon-pos)))
        (and (or (string=? scheme "http") (string=? scheme "https"))
             (> len (+ colon-pos 3))
             (string=? (substring trimmed colon-pos (+ colon-pos 3)) "://"))])]))

(define (external-http-url? raw-url)
  (define low (str-downcase (str-trim raw-url)))
  (or (str-prefix? low "http:")
      (str-prefix? low "https:")))

(define (render-inline-md s lookup [depth 0])
  (define len (string-length s))
  (cond
    [(= len 0) ""]
    [else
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
          (when (and (< k 32) (< i len))
            (define ch (string-ref s i))
            (cond
              ;; Inline code: `...`
              [(char=? ch #\`)
               (define close (find-backtick (+ i 1)))
               (cond
                 [(and close
                       (> close (+ i 1))
                       (not (bounded-find-char s #\newline (+ i 1) close)))
                  (set! chunks
                        (cons (string-append "<code>"
                                             (escape-html-md (substring s (+ i 1) close))
                                             "</code>")
                              chunks))
                  (set! i (+ close 1))]
                 [else
                  (set! chunks (cons "`" chunks))
                  (set! i (+ i 1))])
               (inner (+ k 1))]
              ;; Wikilink or Xanadu directive: [[transclude:...]], [[world:...]], [[target|label]], [[target]]
              [(and (< (+ i 1) len)
                    (char=? ch #\[)
                    (char=? (string-ref s (+ i 1)) #\[))
               (define close (find-wikiclose (+ i 2)))
               (define matched? #f)
               (when (and close
                          (not (bounded-find-char s #\[ (+ i 2) close))
                          (not (bounded-find-char s #\] (+ i 2) close))
                          (not (bounded-find-char s #\newline (+ i 2) close)))
                 (define trimmed (str-trim (substring s (+ i 2) close)))
                 (unless (string=? trimmed "")
                   (define xnode (parse-xanadu-wikilink trimmed))
                   (cond
                     [(xanadu-transclude? xnode)
                      (set! matched? #t)
                      (define h (xanadu-transclude-handle xnode))
                      (define slug (xanadu-transclude-site-slug xnode))
                      (define rec-slug (xanadu-transclude-record-slug xnode))
                      (define ver (xanadu-transclude-version xnode))
                      (define sha (or (xanadu-transclude-sha256 xnode) ""))
                      (define base-src (string-append "@" h "/" slug "/p/" rec-slug))
                      (define ver-tag (string-append "v" (number->string ver)))
                      (define origin (string-append base-src "@" ver-tag))
                      (define origin-href (string-append "/u/@" h "/" slug "/p/" rec-slug))
                      (define resolved
                        (or (hash-ref lookup (normalize-lookup-key origin) #f)
                            (hash-ref lookup (normalize-lookup-key base-src) #f)))
                      (define res-status
                        (and resolved
                             (let ([st (or (md-flex-ref (md-rec-props resolved) 'status #f)
                                           (and (hash? resolved) (md-flex-ref resolved 'status #f)))])
                               (and (string? st) (str-downcase (str-trim st))))))
                      (define res-sha
                        (and resolved
                             (let ([sh (or (md-flex-ref (md-rec-props resolved) 'sha256 #f)
                                           (and (hash? resolved) (md-flex-ref resolved 'sha256 #f)))])
                               (and (string? sh) (str-downcase (str-trim sh))))))
                      (define latest-ver
                        (and resolved
                             (let ([lv (or (md-flex-ref (md-rec-props resolved) 'latest-version #f)
                                           (md-flex-ref (md-rec-props resolved) 'latestVersion #f)
                                           (and (hash? resolved) (md-flex-ref resolved 'latest-version #f))
                                           (and (hash? resolved) (md-flex-ref resolved 'latestVersion #f)))])
                               (and (integer? lv) lv))))
                      (define hash-mismatch?
                        (or (equal? res-status "hash-mismatch")
                            (and (not (string=? sha ""))
                                 res-sha
                                 (not (string=? res-sha ""))
                                 (not (string=? sha res-sha)))))
                      (define unavailable?
                        (or (equal? res-status "unavailable")
                            (equal? res-status "quarantined")
                            (equal? res-status "unpublished")))
                      (define update-btn-html
                        (if (and latest-ver (> latest-ver ver) (not unavailable?) (not hash-mismatch?))
                            (let ([next-v (string-append "v" (number->string latest-ver))])
                              (string-append " <button type=\"button\" class=\"xanadu-update-btn\" data-xanadu-update=\""
                                             (escape-html-md next-v)
                                             "\">Update to "
                                             (escape-html-md next-v)
                                             "</button>"))
                            ""))
                      (define body-text
                        (cond
                          [hash-mismatch?
                           "[Transclusion blocked: SHA-256 checksum mismatch]"]
                          [unavailable?
                           (string-append "[Transclusion unavailable: " base-src " quarantined or unpublished]")]
                          [resolved
                           (let ([b (md-rec-body resolved)])
                             (if (string=? b "")
                                 (string-append "[Transclusion: " origin "]")
                                 b))]
                          [else
                           (string-append "[Transclusion: " origin "]")]))
                      (define fig-class
                        (cond
                          [hash-mismatch? "xanadu-transclusion xanadu-tombstone xanadu-hash-mismatch"]
                          [unavailable? "xanadu-transclusion xanadu-tombstone"]
                          [else "xanadu-transclusion"]))
                      (define out-html
                        (string-append "<figure class=\"" fig-class "\""
                                       " data-xanadu-source=\"" (escape-html-md base-src) "\""
                                       " data-xanadu-version=\"" (escape-html-md ver-tag) "\""
                                       " data-xanadu-sha256=\"" (escape-html-md sha) "\">"
                                       "<figcaption class=\"xanadu-attribution\">"
                                       "<a class=\"xanadu-origin-badge\" href=\"" (escape-html-md origin-href) "\""
                                       " data-xanadu-origin=\"" (escape-html-md origin) "\">"
                                       (escape-html-md origin)
                                       "</a>"
                                       update-btn-html
                                       "</figcaption>"
                                       "<div class=\"xanadu-transclusion-body\">"
                                       (escape-html-md body-text)
                                       "</div>"
                                       "</figure>"))
                      (set! chunks (cons out-html chunks))
                      (set! i (+ close 2))]
                     [(stage-link? xnode)
                      (set! matched? #t)
                      (define out-html
                        (string-append "<button type=\"button\" class=\"stage-portal-link\""
                                       " data-stage-handle=\"" (escape-html-md (stage-link-handle xnode)) "\""
                                       " data-stage-slug=\"" (escape-html-md (stage-link-site-slug xnode)) "\""
                                       " data-stage-room=\"" (escape-html-md (stage-link-room-slug xnode)) "\">"
                                       (escape-html-md (stage-link-label xnode))
                                       "</button>"))
                      (set! chunks (cons out-html chunks))
                      (set! i (+ close 2))]
                     [else
                      (define bar (bounded-find-char trimmed #\| 0))
                      (define target (if bar (str-trim (substring trimmed 0 bar)) trimmed))
                      (define label
                        (if bar
                            (let ([raw-lbl (str-trim (substring trimmed (+ bar 1)))])
                              (if (string=? raw-lbl "") target raw-lbl))
                            target))
                      (unless (string=? target "")
                        (set! matched? #t)
                        (define resolved (hash-ref lookup (normalize-lookup-key target) #f))
                        (define out-html
                          (if resolved
                              (string-append "<a href=\"#wiki/"
                                             (escape-html-md (encode-wiki-slug resolved))
                                             "\">"
                                             (escape-html-md label)
                                             "</a>")
                              (string-append "<span class=\"wikilink-missing\">"
                                             (escape-html-md label)
                                             "</span>")))
                        (set! chunks (cons out-html chunks))
                        (set! i (+ close 2)))])))
               (unless matched?
                 (set! chunks (cons "[" chunks))
                 (set! i (+ i 1)))
               (inner (+ k 1))]
              ;; Image: ![alt](url)
              [(and (< (+ i 1) len)
                    (char=? ch #\!)
                    (char=? (string-ref s (+ i 1)) #\[))
               (define rb (find-rbracket (+ i 2)))
               (define close
                 (and rb
                      (< (+ rb 1) len)
                      (char=? (string-ref s (+ rb 1)) #\()
                      (find-rparen (+ rb 2))))
               (define alt (if close (substring s (+ i 2) rb) ""))
               (define url (if close (substring s (+ rb 2) close) ""))
               (cond
                 [(and close
                       (not (bounded-find-char alt #\newline 0))
                       (> (string-length url) 0)
                       (not (string-has-ws-or-ctrl? url)))
                  (define out-html
                    (if (safe-markdown-image-href? url)
                        (string-append "<img src=\""
                                       (escape-html-md (str-trim url))
                                       "\" alt=\""
                                       (escape-html-md alt)
                                       "\">")
                        (escape-html-md alt)))
                  (set! chunks (cons out-html chunks))
                  (set! i (+ close 1))]
                 [else
                  (set! chunks (cons "!" chunks))
                  (set! i (+ i 1))])
               (inner (+ k 1))]
              ;; Markdown link: [label](url)
              [(char=? ch #\[)
               (define rb (find-rbracket (+ i 1)))
               (define close
                 (and rb
                      (< (+ rb 1) len)
                      (char=? (string-ref s (+ rb 1)) #\()
                      (find-rparen (+ rb 2))))
               (define label (if close (substring s (+ i 1) rb) ""))
               (define url (if close (substring s (+ rb 2) close) ""))
               (cond
                 [(and close
                       (> (string-length label) 0)
                       (not (bounded-find-char label #\newline 0))
                       (not (bounded-find-char label #\[ 0))
                       (> (string-length url) 0)
                       (not (string-has-ws-or-ctrl? url)))
                  (define clean-url (str-trim url))
                  (define out-html
                    (if (safe-markdown-href? clean-url)
                        (let* ([inner-html (if (< depth 4)
                                               (render-inline-md label lookup (+ depth 1))
                                               (escape-html-md label))]
                               [rel (if (external-http-url? clean-url)
                                        " target=\"_blank\" rel=\"noopener noreferrer\""
                                        "")])
                          (string-append "<a href=\""
                                         (escape-html-md clean-url)
                                         "\""
                                         rel
                                         ">"
                                         inner-html
                                         "</a>"))
                        (escape-html-md label)))
                  (set! chunks (cons out-html chunks))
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
                 [(and close
                       (> close (+ i 2))
                       (not (bounded-find-char s #\newline (+ i 2) close)))
                  (define inner-txt (substring s (+ i 2) close))
                  (define inner-html (if (< depth 4)
                                         (render-inline-md inner-txt lookup (+ depth 1))
                                         (escape-html-md inner-txt)))
                  (set! chunks (cons (string-append "<strong>" inner-html "</strong>") chunks))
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
                 [(and close
                       (> close (+ i 2))
                       (not (bounded-find-char s #\newline (+ i 2) close)))
                  (define inner-txt (substring s (+ i 2) close))
                  (define inner-html (if (< depth 4)
                                         (render-inline-md inner-txt lookup (+ depth 1))
                                         (escape-html-md inner-txt)))
                  (set! chunks (cons (string-append "<del>" inner-html "</del>") chunks))
                  (set! i (+ close 2))]
                 [else
                  (set! chunks (cons "~" chunks))
                  (set! i (+ i 1))])
               (inner (+ k 1))]
              ;; Italic: *...*
              [(char=? ch #\*)
               (define close (find-star (+ i 1)))
               (cond
                 [(and close
                       (> close (+ i 1))
                       (not (bounded-find-char s #\newline (+ i 1) close)))
                  (define inner-txt (substring s (+ i 1) close))
                  (define inner-html (if (< depth 4)
                                         (render-inline-md inner-txt lookup (+ depth 1))
                                         (escape-html-md inner-txt)))
                  (set! chunks (cons (string-append "<em>" inner-html "</em>") chunks))
                  (set! i (+ close 1))]
                 [else
                  (set! chunks (cons "*" chunks))
                  (set! i (+ i 1))])
               (inner (+ k 1))]
              [else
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
               (set! chunks (cons (escape-html-md (substring s i j)) chunks))
               (set! i j)
               (inner (+ k 1))])))))
     (safe-string-append (safe-reverse chunks))]))

(define (sanitize-code-lang raw)
  (define s (str-trim raw))
  (define len (string-length s))
  (define i 0)
  (define chunks '())
  (run-iterative
   (lambda () (< i len))
   (lambda ()
     (let inner ([k 0])
       (when (and (< k 32) (< i len))
         (define c (string-ref s i))
         (define code (char->integer c))
         (when (or (and (>= code 97) (<= code 122))
                   (and (>= code 65) (<= code 90))
                   (and (>= code 48) (<= code 57))
                   (char=? c #\_)
                   (char=? c #\-))
           (set! chunks (cons (substring s i (+ i 1)) chunks)))
         (set! i (+ i 1))
         (inner (+ k 1))))))
  (safe-string-append (safe-reverse chunks)))

(define (match-blockquote-line line)
  (define len (string-length line))
  (define i 0)
  (let skip ([k 0])
    (when (and (< k 3) (< i len) (char=? (string-ref line i) #\space))
      (set! i (+ i 1))
      (skip (+ k 1))))
  (if (and (< i len) (char=? (string-ref line i) #\>))
      (let ([after (+ i 1)])
        (if (and (< after len) (char-whitespace? (string-ref line after)))
            (substring line (+ after 1))
            (substring line after)))
      #f))

(define (match-unordered-list-line line)
  (define trimmed (str-trim line))
  (define len (string-length trimmed))
  (if (and (>= len 3)
           (or (char=? (string-ref trimmed 0) #\-)
               (char=? (string-ref trimmed 0) #\*)
               (char=? (string-ref trimmed 0) #\+))
           (char-whitespace? (string-ref trimmed 1)))
      (let ([rest (str-trim (substring trimmed 2))])
        (if (string=? rest "") #f rest))
      #f))

(define (match-ordered-list-line line)
  (define trimmed (str-trim line))
  (define len (string-length trimmed))
  (define i 0)
  (run-iterative
   (lambda ()
     (and (< i len)
          (let ([c (char->integer (string-ref trimmed i))])
            (and (>= c 48) (<= c 57)))))
   (lambda ()
     (let inner ([m 0])
       (when (and (< m 32)
                  (< i len)
                  (let ([c (char->integer (string-ref trimmed i))])
                    (and (>= c 48) (<= c 57))))
         (set! i (+ i 1))
         (inner (+ m 1))))))
  (if (and (> i 0)
           (< (+ i 2) len)
           (char=? (string-ref trimmed i) #\.)
           (char-whitespace? (string-ref trimmed (+ i 1))))
      (let ([rest (str-trim (substring trimmed (+ i 2)))])
        (if (string=? rest "") #f rest))
      #f))

(define (table-body-row? line)
  (define tline (str-trim line))
  (cond
    [(string=? tline "") #f]
    [(str-prefix? tline "```") #f]
    [(match-hr-line line) #f]
    [(match-blockquote-line line) #f]
    [(match-unordered-list-line line) #f]
    [(match-ordered-list-line line) #f]
    [else
     (define-values (hlvl _htext) (match-atx-heading line))
     (and (not hlvl)
          (has-unescaped-pipe? line))]))

(define (table-align-attr align)
  (cond
    [(eq? align 'left) " style=\"text-align:left\""]
    [(eq? align 'center) " style=\"text-align:center\""]
    [(eq? align 'right) " style=\"text-align:right\""]
    [else ""]))

(define (normalize-table-row cells col-count)
  (define cur cells)
  (define i 0)
  (define acc '())
  (run-iterative
   (lambda () (< i col-count))
   (lambda ()
     (let inner ([k 0])
       (when (and (< k 16) (< i col-count))
         (cond
           [(pair? cur)
            (set! acc (cons (car cur) acc))
            (set! cur (cdr cur))]
           [else
            (set! acc (cons "" acc))])
         (set! i (+ i 1))
         (inner (+ k 1))))))
  (safe-reverse acc))

(define (render-table-cells-html tag cells aligns lookup)
  (define cur-c cells)
  (define cur-a aligns)
  (define acc '())
  (run-iterative
   (lambda () (pair? cur-c))
   (lambda ()
     (let inner ([k 0])
       (when (and (< k 16) (pair? cur-c))
         (define align (if (pair? cur-a) (car cur-a) 'none))
         (set! acc
               (cons (string-append "<" tag (table-align-attr align) ">"
                                    (render-inline-md (car cur-c) lookup)
                                    "</" tag ">")
                     acc))
         (set! cur-c (cdr cur-c))
         (when (pair? cur-a)
           (set! cur-a (cdr cur-a)))
         (inner (+ k 1))))))
  (safe-string-append (safe-reverse acc)))

(define (render-table-html header-cells aligns body-rows lookup)
  (define thead-html
    (string-append "<thead><tr>"
                   (render-table-cells-html "th" header-cells aligns lookup)
                   "</tr></thead>"))
  (define rows-html
    (safe-map (lambda (row)
                (string-append "<tr>"
                               (render-table-cells-html "td" row aligns lookup)
                               "</tr>"))
              body-rows))
  (string-append "<div class=\"md-table-wrap\"><table class=\"md-table\">"
                 thead-html
                 "<tbody>"
                 (safe-string-append rows-html)
                 "</tbody>"
                 "</table></div>"))

(define (markdown->html md [records '()])
  (if (not (string? md))
      ""
      (let ([src (normalize-newlines md)])
        (if (string=? (str-trim src) "")
            ""
            (let ([lookup (build-record-lookup-map records)]
                  [cur (str-split-char src #\newline)]
                  [blocks '()]
                  [para '()]
                  [list-kind #f]
                  [list-items '()]
                  [quote-lines '()]
                  [in-code? #f]
                  [code-lang ""]
                  [code-lines '()]
                  [seen-anchors (hash)])
              (define (flush-para!)
                (when (pair? para)
                  (define joined (str-join (safe-reverse para) " "))
                  (set! blocks (cons (string-append "<p>" (render-inline-md joined lookup) "</p>") blocks))
                  (set! para '())))
              (define (flush-list!)
                (when (pair? list-items)
                  (define tag (if (eq? list-kind 'ol) "ol" "ul"))
                  (define items-html
                    (safe-map (lambda (it)
                                (string-append "<li>" (render-inline-md it lookup) "</li>"))
                              (safe-reverse list-items)))
                  (set! blocks
                        (cons (string-append "<" tag ">" (safe-string-append items-html) "</" tag ">")
                              blocks))
                  (set! list-kind #f)
                  (set! list-items '())))
              (define (flush-quote!)
                (when (pair? quote-lines)
                  (define lines-html
                    (safe-map (lambda (ql) (render-inline-md ql lookup))
                              (safe-reverse quote-lines)))
                  (set! blocks
                        (cons (string-append "<blockquote><p>" (str-join lines-html "<br>") "</p></blockquote>")
                              blocks))
                  (set! quote-lines '())))
              (define (flush-code!)
                (define clean-lang (sanitize-code-lang code-lang))
                (define lang-attr
                  (if (string=? clean-lang "")
                      ""
                      (string-append " class=\"language-" (escape-html-md clean-lang) "\"")))
                (define code-str (str-join (safe-reverse code-lines) "\n"))
                (set! blocks
                      (cons (string-append "<pre><code" lang-attr ">" (escape-html-md code-str) "</code></pre>")
                            blocks))
                (set! in-code? #f)
                (set! code-lang "")
                (set! code-lines '()))
              (run-iterative
               (lambda () (pair? cur))
               (lambda ()
                 (let inner ([k 0])
                   (when (and (< k 16) (pair? cur))
                     (define line (car cur))
                     (set! cur (cdr cur))
                     (define tline (str-trim line))
                     (cond
                       [in-code?
                        (if (str-prefix? tline "```")
                            (flush-code!)
                            (set! code-lines (cons line code-lines)))]
                       [(str-prefix? tline "```")
                        (flush-para!)
                        (flush-list!)
                        (flush-quote!)
                        (set! in-code? #t)
                        (set! code-lang (str-trim (substring tline 3)))
                        (set! code-lines '())]
                       [(string=? tline "")
                        (flush-para!)
                        (flush-list!)
                        (flush-quote!)]
                       [(and (has-unescaped-pipe? line)
                             (pair? cur)
                             (let* ([hdr (parse-table-row-cells line)]
                                    [sep (match-table-separator-line (car cur))])
                               (and sep
                                    (pair? hdr)
                                    (= (safe-length hdr) (safe-length sep))
                                    (cons hdr sep))))
                        => (lambda (hdr+sep)
                             (flush-para!)
                             (flush-list!)
                             (flush-quote!)
                             (set! cur (cdr cur))
                             (define header-cells (car hdr+sep))
                             (define aligns (cdr hdr+sep))
                             (define col-count (safe-length header-cells))
                             (define body-rows '())
                             (run-iterative
                              (lambda () (and (pair? cur) (table-body-row? (car cur))))
                              (lambda ()
                                (let row-inner ([m 0])
                                  (when (and (< m 16) (pair? cur) (table-body-row? (car cur)))
                                    (define raw-row (car cur))
                                    (set! cur (cdr cur))
                                    (set! body-rows
                                          (cons (normalize-table-row (parse-table-row-cells raw-row) col-count)
                                                body-rows))
                                    (row-inner (+ m 1))))))
                             (set! blocks
                                   (cons (render-table-html header-cells aligns (safe-reverse body-rows) lookup)
                                         blocks)))]
                       [(match-hr-line line)
                        (flush-para!)
                        (flush-list!)
                        (flush-quote!)
                        (set! blocks (cons "<hr class=\"md-hr\">" blocks))]
                       [else
                        (define-values (hlvl htext) (match-atx-heading line))
                        (cond
                          [hlvl
                           (flush-para!)
                           (flush-list!)
                           (flush-quote!)
                           (define plain-heading (normalize-ws (strip-inline-markdown htext)))
                           (define base (slugify-heading-anchor plain-heading))
                           (define cnt (+ 1 (hash-ref seen-anchors base 0)))
                           (define anchor
                             (if (= cnt 1)
                                 base
                                 (string-append base "-" (number->string cnt))))
                           (set! seen-anchors (hash-set seen-anchors base cnt))
                           (define lvl-str (number->string hlvl))
                           (set! blocks
                                 (cons (string-append "<h" lvl-str " id=\"" (escape-html-md anchor) "\">"
                                                      (render-inline-md htext lookup)
                                                      "</h" lvl-str ">")
                                       blocks))]
                          [(match-blockquote-line line)
                           => (lambda (ql)
                                (flush-para!)
                                (flush-list!)
                                (set! quote-lines (cons ql quote-lines)))]
                          [(match-unordered-list-line line)
                           => (lambda (item-txt)
                                (flush-para!)
                                (flush-quote!)
                                (when (eq? list-kind 'ol)
                                  (flush-list!))
                                (set! list-kind 'ul)
                                (set! list-items (cons item-txt list-items)))]
                          [(match-ordered-list-line line)
                           => (lambda (item-txt)
                                (flush-para!)
                                (flush-quote!)
                                (when (eq? list-kind 'ul)
                                  (flush-list!))
                                (set! list-kind 'ol)
                                (set! list-items (cons item-txt list-items)))]
                          [else
                           (flush-list!)
                           (flush-quote!)
                           (set! para (cons tline para))])])
                     (inner (+ k 1))))))
              (when in-code? (flush-code!))
              (flush-para!)
              (flush-list!)
              (flush-quote!)
              (str-join (safe-reverse blocks) "\n"))))))
