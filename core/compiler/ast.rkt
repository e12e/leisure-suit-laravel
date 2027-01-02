#lang racket/base

;; Portable #lang lsl Stdlib Fragments, Parser State & Declaration AST Parsers.
;; Strictly #lang racket/base so both native Racket CS and RacketScript ES6 JS execute it cleanly.

(require "../world.rkt"
         "../design.rkt"
         "../stdlib.rkt"
         "lexer.rkt")

(provide
 registered-builtin-templates
 registered-slots
 registered-builtin-layouts
 stdlib-include-fragments
 tokenize-lsl-source

 ;; Parser state & combinators
 make-pstate
 ps-cur
 ps-set-cur!
 ps-tokens
 ps-add-err!
 ps-seen-includes
 ps-set-seen-includes!
 ps-in-rule-expr?
 ps-set-in-rule-expr!
 ps-in-rule-target?
 ps-set-in-rule-target!
 ps-in-clamp-target?
 ps-set-in-clamp-target!
 ps-in-to-body?
 ps-set-in-to-body!
 ps-to-param-syms
 ps-set-to-param-syms!
 ps-known-to-phrase-seqs
 ps-peek
 ps-at-eof?
 ps-eof-loc
 ps-fail-at
 ps-consume!
 ps-expect!
 ps-peek-is?
 ps-peek-word?
 ps-peek-word-ci?
 valid-exit-dirs
 token-exit-dir?
 ps-rule-stop-word?
 ps-token-wordlike?
 token-prop-name?
 prop-name-str
 to-param-token?
 to-name-token?
 scan-phrase-names-in-tokens
 ps-longest-known-phrase-len
 ps-consume-indef!
 ps-parse-name!
 ps-parse-ref-name!
 ps-parse-literal!
 split-possessive-word
 ps-in-to-param?
 ps-parse-to-param-literal!
 ps-token-after-ref-name

 ;; Declaration & metadata AST parsers
 parse-title-stmt!
 parse-intro-stmt!
 parse-string-stmt!
 parse-two-word-string-stmt!
 parse-splash-stmt!
 parse-splash-mode-stmt!
 parse-design-stmt!
 parse-template-stmt!
 parse-templates-live-in-stmt!
 parse-template-pack-stmt!
 parse-status-shows!
 parse-layout-stmt!
 parse-slot-stmt!
 parse-include-stmt!
 parse-link-exit-stmt!
 parse-transclude-stmt!
 parse-prop-spec!
 parse-trait-item!
 parse-a-decl!
 parse-relation-decl!
 parse-prop-assign!
 parse-exit-hotspot-stmt!
 parse-hotspot-stmt!
 parse-player-start!
 parse-room-decl-after-is
 parse-deploy-stmt!
 parse-room-exit-subj-first
 parse-room-exit-dir-first!
 parse-prop-init!
 parse-thing-decl-after-is

 ;; Kind/property/hotspot IR helpers
 merge-kind-prop-defs
 merge-kind-prop-defs/defaults
 valid-hotspot-bounds?)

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

(define (tokenize-lsl-source src)
  (tokenize-lsl-source/includes src stdlib-include-fragments))

;; ---------------------------------------------------------------------------
;; Parser Cursor State & Primitive Combinators
;; ---------------------------------------------------------------------------

(define valid-exit-dirs
  '(north south east west in out up down northeast northwest southeast southwest))

(define (token-exit-dir? t)
  (and t
       (or (eq? (tok-type t) 'CARDINAL)
           (and (eq? (tok-type t) 'WORD)
                (memq (normalize-id (tok-val t)) valid-exit-dirs)))))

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

(define (scan-custom-templates-flag tokens)
  (define at-stmt-start? #t)
  (define found? #f)
  (define ts tokens)
  (run-iterative
   (lambda () (and (not found?) (pair? ts)))
   (lambda ()
     (let inner ([k 0])
       (when (and (< k 32) (not found?) (pair? ts))
         (define t0 (car ts))
         (define t1 (and (pair? (cdr ts)) (cadr ts)))
         (define t2 (and t1 (pair? (cddr ts)) (caddr ts)))
         (define t3 (and t2 (pair? (cdddr ts)) (cadddr ts)))
         (cond
           [(eq? (tok-type t0) 'DOT)
            (set! at-stmt-start? #t)
            (set! ts (cdr ts))
            (inner (+ k 1))]
           [(and at-stmt-start?
                 (eq? (tok-type t0) 'WORD)
                 (string=? (str-downcase (tok-val t0)) "templates")
                 t1 (eq? (tok-type t1) 'WORD)
                 (string=? (str-downcase (tok-val t1)) "live")
                 t2 (eq? (tok-type t2) 'IN)
                 t3 (eq? (tok-type t3) 'STRING))
            (set! found? #t)]
           [(and at-stmt-start?
                 (eq? (tok-type t0) 'WORD)
                 (string=? (str-downcase (tok-val t0)) "template")
                 t1 (eq? (tok-type t1) 'WORD)
                 (string=? (str-downcase (tok-val t1)) "pack")
                 t2 (eq? (tok-type t2) 'IS)
                 t3 (eq? (tok-type t3) 'STRING))
            (set! found? #t)]
           [else
            (set! at-stmt-start? #f)
            (set! ts (cdr ts))
            (inner (+ k 1))])))))
  found?)

;; Parser state vector:
;; #(cur tokens add-err! seen-includes in-rule-expr? in-rule-target?
;;   in-clamp-target? in-to-body? to-param-syms known-to-phrase-seqs has-custom-templates?)
(define (make-pstate tokens add-err!)
  (vector tokens
          tokens
          add-err!
          '()
          #f
          #f
          #f
          #f
          '()
          (scan-phrase-names-in-tokens tokens '())
          (scan-custom-templates-flag tokens)))

(define (ps-cur ps) (vector-ref ps 0))
(define (ps-set-cur! ps v) (vector-set! ps 0 v))
(define (ps-tokens ps) (vector-ref ps 1))
(define (ps-add-err! ps) (vector-ref ps 2))
(define (ps-seen-includes ps) (vector-ref ps 3))
(define (ps-set-seen-includes! ps v) (vector-set! ps 3 v))
(define (ps-in-rule-expr? ps) (vector-ref ps 4))
(define (ps-set-in-rule-expr! ps v) (vector-set! ps 4 v))
(define (ps-in-rule-target? ps) (vector-ref ps 5))
(define (ps-set-in-rule-target! ps v) (vector-set! ps 5 v))
(define (ps-in-clamp-target? ps) (vector-ref ps 6))
(define (ps-set-in-clamp-target! ps v) (vector-set! ps 6 v))
(define (ps-in-to-body? ps) (vector-ref ps 7))
(define (ps-set-in-to-body! ps v) (vector-set! ps 7 v))
(define (ps-to-param-syms ps) (vector-ref ps 8))
(define (ps-set-to-param-syms! ps v) (vector-set! ps 8 v))
(define (ps-known-to-phrase-seqs ps) (vector-ref ps 9))
(define (ps-has-custom-templates? ps) (vector-ref ps 10))

(define (ps-peek ps [offset 0])
  (let loop ([ts (ps-cur ps)] [n offset])
    (cond
      [(null? ts) #f]
      [(= n 0) (car ts)]
      [else (loop (cdr ts) (- n 1))])))

(define (ps-at-eof? ps)
  (null? (ps-cur ps)))

(define (ps-eof-loc ps)
  (define ts (ps-tokens ps))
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

(define (ps-fail-at ps t msg)
  (define add-err! (ps-add-err! ps))
  (if t
      (add-err! (tok-line t) (tok-col t) msg)
      (let-values ([(el ec) (ps-eof-loc ps)])
        (add-err! el ec msg)))
  #f)

(define (ps-consume! ps)
  (define ts (ps-cur ps))
  (if (null? ts)
      #f
      (let ([t (car ts)])
        (ps-set-cur! ps (cdr ts))
        t)))

(define (ps-expect! ps expected-type [msg #f])
  (define t (ps-peek ps))
  (cond
    [(and t (eq? (tok-type t) expected-type))
     (ps-consume! ps)]
    [else
     (ps-fail-at ps t (or msg
                          (string-append "Expected "
                                         (symbol->string expected-type)
                                         (if t
                                             (string-append " but found " (symbol->string (tok-type t)))
                                             " at end of input."))))]))

(define (ps-peek-is? ps type [offset 0])
  (define t (ps-peek ps offset))
  (and t (eq? (tok-type t) type)))

(define (ps-peek-word? ps offset str)
  (define t (ps-peek ps offset))
  (and t (eq? (tok-type t) 'WORD) (string=? (tok-val t) str)))

(define (ps-peek-word-ci? ps offset str)
  (define t (ps-peek ps offset))
  (and t (eq? (tok-type t) 'WORD) (string=? (str-downcase (tok-val t)) (str-downcase str))))

(define (ps-rule-stop-word? ps t)
  (and (ps-in-rule-expr? ps)
       t
       (eq? (tok-type t) 'WORD)
       (let ([lw (str-downcase (tok-val t))])
         (or (string=? lw "or")
             (string=? lw "then")
             (string=? lw "otherwise")
             (string=? lw "else")))))

(define (ps-token-wordlike? ps t)
  (and t
       (memq (tok-type t) '(WORD))
       (not (ps-rule-stop-word? ps t))))

(define (ps-longest-known-phrase-len ps)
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
              (define tk (ps-peek ps idx))
              (and tk
                   (to-name-token? tk)
                   (string=? (str-downcase (prop-name-str tk)) (car ws))
                   (loop (cdr ws) (+ idx 1)))])))
       (when ok?
         (set! best slen))))
   (ps-known-to-phrase-seqs ps))
  best)

(define (ps-consume-indef! ps)
  (if (or (ps-peek-is? ps 'A) (ps-peek-is? ps 'AN))
      (ps-consume! ps)
      (ps-fail-at ps (ps-peek ps) "Expected 'a' or 'an'.")))

(define (ps-parse-name! ps)
  (define t0 (ps-peek ps))
  (cond
    [(not (ps-token-wordlike? ps t0))
     (ps-fail-at ps t0 "Expected identifier words.")]
    [else
     (let loop ([acc '()])
       (define t (ps-peek ps))
       (if (and (ps-token-wordlike? ps t)
                (not (and (ps-in-rule-target? ps)
                          (pair? acc)
                          (eq? (tok-type t) 'WORD)
                          (string=? (str-downcase (tok-val t)) "about")))
                (not (and (ps-in-clamp-target? ps)
                          (pair? acc)
                          (eq? (tok-type t) 'WORD)
                          (string=? (str-downcase (tok-val t)) "between"))))
           (loop (cons (tok-val (ps-consume! ps)) acc))
           (reverse acc)))]))

(define (split-possessive-word w)
  (if (and (string? w)
           (> (string-length w) 2)
           (string=? (substring w (- (string-length w) 2)) "'s"))
      (substring w 0 (- (string-length w) 2))
      #f))

(define (ps-in-to-param? ps tk)
  (and (ps-in-to-body? ps)
       tk
       (to-param-token? tk)
       (memq (normalize-id (prop-name-str tk)) (ps-to-param-syms ps))
       #t))

(define (ps-parse-ref-name! ps)
  (cond
    [(and (ps-in-to-param? ps (ps-peek ps))
          (not (and (memq (tok-type (ps-peek ps)) '(THE_CAP THE))
                    (ps-token-wordlike? ps (ps-peek ps 1)))))
     (list (prop-name-str (ps-consume! ps)))]
    [else
     (when (or (ps-peek-is? ps 'THE_CAP) (ps-peek-is? ps 'THE))
       (ps-consume! ps))
     (ps-parse-name! ps)]))

(define (ps-parse-literal! ps)
  (define t (ps-peek ps))
  (cond
    [(and t (memq (tok-type t) '(STRING NUMBER BOOL)))
     (ps-consume! ps)
     (values (tok-val t) #t)]
    [else
     (ps-fail-at ps t "Expected string, number, or boolean literal.")
     (values #f #f)]))

(define (ps-parse-to-param-literal! ps)
  (if (ps-in-to-param? ps (ps-peek ps))
      (values (list 'param-ref (normalize-id (tok-val (ps-consume! ps)))) #t)
      (ps-parse-literal! ps)))

;; Peek ahead across optional THE/THE_CAP and bounded WORD+ in O(N) pointer steps
(define (ps-token-after-ref-name ps [start-offset 0])
  (define ts0
    (let skip ([xs (ps-cur ps)] [n start-offset])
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
      [(and (pair? xs) (ps-token-wordlike? ps (car xs)) (< words 32))
       (loop (cdr xs) (+ i 1) (+ words 1))]
      [(> words 0) i]
      [else #f])))

;; ---------------------------------------------------------------------------
;; Declaration & Metadata AST Parsers
;; ---------------------------------------------------------------------------

(define (parse-title-stmt! ps)
  (define st-tok (ps-consume! ps))
  (and (ps-expect! ps 'IS "Expected 'is' after 'Title'.")
       (let ([s (ps-expect! ps 'STRING "Expected quoted title string.")])
         (and s
              (ps-expect! ps 'DOT "Expected '.' after Title statement.")
              (list 'title-stmt st-tok (tok-val s))))))

(define (parse-intro-stmt! ps)
  (define st-tok (ps-consume! ps))
  (and (ps-expect! ps 'IS "Expected 'is' after 'Intro'.")
       (let ([s (ps-expect! ps 'STRING "Expected quoted intro string.")])
         (and s
              (ps-expect! ps 'DOT "Expected '.' after Intro statement.")
              (list 'intro-stmt st-tok (tok-val s))))))

(define (parse-string-stmt! ps stmt-tag label [allowed-vals #f])
  (define st-tok (ps-consume! ps))
  (and (ps-expect! ps 'IS (string-append "Expected 'is' after '" label "'."))
       (let ([s (ps-expect! ps 'STRING (string-append "Expected quoted string after '" label " is'."))])
         (and s
              (or (not allowed-vals)
                  (member (tok-val s) allowed-vals)
                  (ps-fail-at ps s (string-append label " must be one of: " (str-join allowed-vals ", ") ".")))
              (ps-expect! ps 'DOT (string-append "Expected '.' after " label " statement."))
              (list stmt-tag st-tok (tok-val s))))))

(define (parse-two-word-string-stmt! ps stmt-tag label [allowed-vals #f])
  (define st-tok (ps-consume! ps))
  (ps-consume! ps)
  (and (ps-expect! ps 'IS (string-append "Expected 'is' after '" label "'."))
       (let ([s (ps-expect! ps 'STRING (string-append "Expected quoted string after '" label " is'."))])
         (and s
              (or (not allowed-vals)
                  (member (tok-val s) allowed-vals)
                  (ps-fail-at ps s (string-append label " must be one of: " (str-join allowed-vals ", ") ".")))
              (ps-expect! ps 'DOT (string-append "Expected '.' after " label " statement."))
              (list stmt-tag st-tok (tok-val s))))))

(define (parse-splash-mode-value! ps [msg "Expected splash mode (once, always, or guest) after 'showing'."])
  (define mtok (ps-peek ps))
  (cond
    [(and mtok (memq (tok-type mtok) '(STRING WORD)))
     (ps-consume! ps)
     (str-downcase (str-trim (if (eq? (tok-type mtok) 'STRING)
                                 (tok-val mtok)
                                 (tok-val->str mtok))))]
    [else
     (ps-fail-at ps mtok msg)]))

(define (parse-splash-stmt! ps)
  (define st-tok (ps-consume! ps)) ; Splash
  (and (ps-expect! ps 'IS "Expected 'is' after 'Splash'.")
       (let ([s (ps-expect! ps 'STRING "Expected quoted splash target string after 'Splash is'.")])
         (and s
              (let ([mode-val
                     (if (ps-peek-word-ci? ps 0 "showing")
                         (begin
                           (ps-consume! ps)
                           (parse-splash-mode-value! ps))
                         'none)])
                (and mode-val
                     (ps-expect! ps 'DOT "Expected '.' after Splash statement.")
                     (list 'splash-stmt
                           st-tok
                           (tok-val s)
                           (if (eq? mode-val 'none) #f mode-val))))))))

(define (parse-splash-mode-stmt! ps)
  (define st-tok (ps-consume! ps)) ; Splash
  (ps-consume! ps)                 ; mode
  (and (ps-expect! ps 'IS "Expected 'is' after 'Splash mode'.")
       (let ([mode-val (parse-splash-mode-value!
                        ps
                        "Expected quoted splash mode (\"once\", \"always\", or \"guest\") after 'Splash mode is'.")])
         (and mode-val
              (ps-expect! ps 'DOT "Expected '.' after Splash mode statement.")
              (list 'splash-mode-stmt st-tok mode-val)))))

(define (safe-design-css-path? raw-p)
  (define trimmed (str-trim raw-p))
  (and (> (string-length trimmed) 0)
       (not (bounded-find-char trimmed #\\ 0))
       (not (bounded-find-char trimmed #\: 0))
       (not (str-prefix? trimmed "/"))
       (not (member ".." (str-split-char trimmed #\/)))
       (not (str-contains? trimmed ".."))))

(define (parse-design-stmt! ps)
  (define st-tok (ps-consume! ps)) ; Design
  (and (ps-expect! ps 'IS "Expected 'is' after 'Design'.")
       (let ([s (ps-expect! ps 'STRING "Expected quoted string after 'Design is'.")])
         (and s
              (let* ([raw-d (tok-val s)]
                     [canon (canonical-design-key raw-d)])
                (and (or canon
                         (ps-fail-at ps st-tok
                                     (string-append "Unknown Design preset \"" raw-d
                                                    "\" (expected one of: "
                                                    (str-join canonical-design-keys ", ")
                                                    ").")))
                     (let ([css-path
                            (if (ps-peek-word-ci? ps 0 "using")
                                (begin
                                  (ps-consume! ps)
                                  (let ([ctok (ps-expect! ps 'STRING "Expected quoted CSS path after 'using'.")])
                                    (and ctok
                                         (let ([p (str-trim (tok-val ctok))])
                                           (and (or (safe-design-css-path? p)
                                                    (ps-fail-at ps ctok
                                                                "Design CSS path must be a safe relative path without '..' or absolute prefixes."))
                                                p)))))
                                "")])
                       (and css-path
                            (ps-expect! ps 'DOT "Expected '.' after Design statement.")
                            (list 'design-stmt st-tok canon css-path)))))))))

(define (safe-custom-template-name? raw-t)
  (define trimmed (str-trim raw-t))
  (and (> (string-length trimmed) 0)
       (not (bounded-find-char trimmed #\\ 0))
       (not (bounded-find-char trimmed #\: 0))
       (not (str-contains? trimmed ".."))
       (not (str-prefix? trimmed "/"))))

(define (safe-relative-templates-dir? raw-d)
  (define trimmed (str-trim raw-d))
  (and (> (string-length trimmed) 0)
       (not (bounded-find-char trimmed #\\ 0))
       (not (bounded-find-char trimmed #\: 0))
       (not (str-prefix? trimmed "/"))
       (not (member ".." (str-split-char trimmed #\/)))
       (not (str-contains? trimmed ".."))))

(define (parse-templates-live-in-stmt! ps)
  (define st-tok (ps-consume! ps)) ; Templates
  (ps-consume! ps)                 ; live
  (and (ps-expect! ps 'IN "Expected 'in' after 'Templates live'.")
       (let ([s (ps-expect! ps 'STRING "Expected quoted directory path after 'Templates live in'.")])
         (and s
              (let ([dir-str (str-trim (tok-val s))])
                (and (or (safe-relative-templates-dir? dir-str)
                         (ps-fail-at ps s
                                     "Templates live in path must be a safe relative directory without '..' or absolute prefixes."))
                     (ps-expect! ps 'DOT "Expected '.' after Templates live in statement.")
                     (list 'templates-live-in-stmt st-tok dir-str)))))))

(define (parse-template-pack-stmt! ps)
  (define st-tok (ps-consume! ps)) ; Template
  (ps-consume! ps)                 ; pack
  (and (ps-expect! ps 'IS "Expected 'is' after 'Template pack'.")
       (let ([s (ps-expect! ps 'STRING "Expected quoted pack name after 'Template pack is'.")])
         (and s
              (let ([pack-str (str-downcase (str-trim (tok-val s)))])
                (and (or (and (> (string-length pack-str) 0)
                              (not (bounded-find-char pack-str #\/ 0))
                              (not (bounded-find-char pack-str #\\ 0))
                              (not (bounded-find-char pack-str #\: 0))
                              (not (str-contains? pack-str "..")))
                         (ps-fail-at ps s
                                     "Template pack name must be a non-empty pack identifier."))
                     (ps-expect! ps 'DOT "Expected '.' after Template pack statement.")
                     (list 'template-pack-stmt st-tok pack-str)))))))

(define (parse-template-stmt! ps)
  (let ([parsed (parse-string-stmt! ps 'template-stmt "Template")])
    (and parsed
         (let* ([st-tok (list-ref parsed 1)]
                [raw-t (list-ref parsed 2)]
                [norm-t (str-downcase (str-trim raw-t))])
           (if (or (member norm-t registered-builtin-templates)
                   (and (ps-has-custom-templates? ps)
                        (safe-custom-template-name? raw-t)))
               (list 'template-stmt st-tok norm-t)
               (ps-fail-at ps st-tok
                           (string-append "Unknown template \"" raw-t
                                          "\" (expected one of: "
                                          (str-join registered-builtin-templates ", ")
                                          ").")))))))

(define (parse-status-shows! ps)
  (define st-tok (ps-consume! ps))
  (ps-consume! ps) ; shows
  (define k1 (ps-parse-name! ps))
  (and k1
       (if (ps-peek-is? ps 'AND)
           (begin
             (ps-consume! ps)
             (let ([k2 (ps-parse-name! ps)])
               (and k2
                    (ps-expect! ps 'DOT "Status shows supports at most two kinds and must end with '.'.")
                    (list 'status-shows-stmt st-tok (list k1 k2)))))
           (and (ps-expect! ps 'DOT "Expected '.' after Status shows statement.")
                (list 'status-shows-stmt st-tok (list k1))))))

(define (parse-layout-stmt! ps)
  (define st-tok (ps-consume! ps)) ; Layout
  (define ltok (ps-expect! ps 'STRING "Expected quoted layout name after 'Layout'."))
  (and ltok
       (if (ps-peek-word-ci? ps 0 "uses")
           (ps-consume! ps)
           (ps-fail-at ps (ps-peek ps) "Expected 'uses' after layout name."))
       (begin
         (when (ps-peek-word-ci? ps 0 "template")
           (ps-consume! ps))
         (let ([ttok (ps-expect! ps 'STRING "Expected quoted template name after 'uses'.")])
           (and ttok
                (let ([lname (str-downcase (str-trim (tok-val ltok)))]
                      [tname (str-downcase (str-trim (tok-val ttok)))])
                  (and (or (not (string=? lname ""))
                           (ps-fail-at ps ltok "Layout name cannot be empty."))
                       (or (member tname registered-builtin-templates)
                           (and (ps-has-custom-templates? ps)
                                (safe-custom-template-name? (tok-val ttok)))
                           (ps-fail-at ps ttok
                                       (string-append "Unknown template \"" (tok-val ttok)
                                                      "\" (expected one of: "
                                                      (str-join registered-builtin-templates ", ")
                                                      ").")))
                       (ps-expect! ps 'DOT "Expected '.' after Layout statement.")
                       (list 'layout-stmt st-tok lname tname))))))))

(define (parse-slot-stmt! ps)
  (define st-tok (ps-consume! ps)) ; Slot
  (define ntok (ps-expect! ps 'STRING "Expected quoted slot name after 'Slot'."))
  (and ntok
       (let ([sname (str-downcase (str-trim (tok-val ntok)))])
         (and (or (member sname registered-slots)
                  (ps-fail-at ps ntok
                              (string-append "Unknown slot \"" (tok-val ntok)
                                             "\" (expected one of: "
                                             (str-join registered-slots ", ")
                                             ").")))
              (ps-expect! ps 'IS "Expected 'is' after slot name.")
              (let ([ctok (ps-expect! ps 'STRING "Expected quoted HTML or text content after 'is'.")])
                (and ctok
                     (ps-expect! ps 'DOT "Expected '.' after Slot statement.")
                     (list 'slot-stmt st-tok sname (tok-val ctok))))))))

(define (parse-include-stage-stmt! ps st-tok)
  (ps-consume! ps) ; stage
  (define target-tok (ps-expect! ps 'STRING "Expected quoted stage path \"@handle/slug/room\" after 'Include stage'."))
  (and target-tok
       (let-values ([(handle site-slug target-room) (parse-xanadu-stage-path (tok-val target-tok))])
         (and (or (and handle site-slug target-room)
                  (ps-fail-at ps target-tok "Invalid stage path (expected \"@handle/slug/room\")."))
              (ps-expect! ps 'AT "Expected 'at' after stage path in Include stage.")
              (let ([route-tok (ps-expect! ps 'STRING "Expected quoted mount route \"/route\" after 'at'.")])
                (and route-tok
                     (let ([route-str (str-trim (tok-val route-tok))])
                       (and (or (valid-xanadu-mount-route? route-str)
                                (ps-fail-at ps route-tok "Invalid stage mount route (expected safe \"/route\")."))
                            (let ([dir-tok (ps-peek ps)])
                              (and (or (token-exit-dir? dir-tok)
                                       (ps-fail-at ps dir-tok "Expected exit direction after mount route in Include stage."))
                                   (begin
                                     (ps-consume! ps)
                                     (let ([dir-sym (normalize-id (prop-name-str dir-tok))])
                                       (and (ps-expect! ps 'OF "Expected 'of' after exit direction in Include stage.")
                                            (let ([room-words (ps-parse-ref-name! ps)])
                                              (and room-words
                                                   (ps-expect! ps 'DOT "Expected '.' after Include stage statement.")
                                                   (list 'include-stage-stmt st-tok handle site-slug target-room route-str dir-sym room-words))))))))))))))))

(define (parse-include-stmt! ps parse-tokens-fn)
  (define st-tok (ps-consume! ps))
  (cond
    [(ps-peek-word-ci? ps 0 "stage")
     (parse-include-stage-stmt! ps st-tok)]
    [else
     (define str-tok (ps-expect! ps 'STRING "Expected quoted library name after 'Include'."))
     (define add-err! (ps-add-err! ps))
     (and str-tok
          (ps-expect! ps 'DOT "Expected '.' after Include statement.")
          (let* ([inc-name (tok-val str-tok)]
                 [frag-src (lookup-stdlib-fragment inc-name)])
            (if (not frag-src)
                (ps-fail-at ps str-tok
                            (string-append "Unknown Include library \""
                                           inc-name
                                           "\" (expected \"wiki\", \"corporate-site\", \"blog\", \"directory\", \"adventure\", \"auth\", \"passkey-auth\", \"crud\", \"publishing\", \"terminal\", or \"design/<preset>\")."))
                (if (member inc-name (ps-seen-includes ps))
                    (list 'include-stmt st-tok inc-name '())
                    (let* ([_mark (ps-set-seen-includes! ps (cons inc-name (ps-seen-includes ps)))]
                           [frag-tokens (lex-lsl frag-src add-err!)]
                           [frag-ast (and frag-tokens (parse-tokens-fn frag-tokens add-err!))])
                      (and frag-ast
                           (list 'include-stmt st-tok inc-name frag-ast)))))))]))

(define (parse-link-exit-stmt! ps)
  (define st-tok (ps-consume! ps)) ; Link
  (ps-consume! ps)                 ; exit
  (define dir-tok (ps-peek ps))
  (and (or (token-exit-dir? dir-tok)
           (ps-fail-at ps dir-tok "Expected exit direction after 'Link exit'."))
       (begin
         (ps-consume! ps)
         (let* ([dir-sym (normalize-id (prop-name-str dir-tok))]
                [pre-room (if (ps-peek-is? ps 'OF)
                              (begin (ps-consume! ps) (ps-parse-ref-name! ps))
                              'none)])
           (and pre-room
                (ps-expect! ps 'TO "Expected 'to' in Link exit statement.")
                (let ([target-tok (ps-expect! ps 'STRING "Expected quoted stage path \"@handle/slug/room\" after 'to'.")])
                  (and target-tok
                       (let-values ([(handle site-slug target-room) (parse-xanadu-stage-path (tok-val target-tok))])
                         (and (or (and handle site-slug target-room)
                                  (ps-fail-at ps target-tok "Invalid stage path (expected \"@handle/slug/room\")."))
                              (let ([post-room (if (and (eq? pre-room 'none) (ps-peek-is? ps 'OF))
                                                   (begin (ps-consume! ps) (ps-parse-ref-name! ps))
                                                   'none)])
                                (and post-room
                                     (ps-expect! ps 'DOT "Expected '.' after Link exit statement.")
                                     (let ([room-words
                                            (cond
                                              [(not (eq? pre-room 'none)) pre-room]
                                              [(not (eq? post-room 'none)) post-room]
                                              [else #f])])
                                       (list 'link-exit-stmt st-tok dir-sym handle site-slug target-room room-words)))))))))))))

(define (parse-transclude-scope! ps)
  (define t (ps-peek ps))
  (cond
    [(not t)
     (ps-fail-at ps #f "Expected transclusion scope (<kinds|room> or quoted name) after 'Transclude'.")]
    [(eq? (tok-type t) 'STRING)
     (ps-consume! ps)
     (define trimmed (str-trim (tok-val t)))
     (if (string=? trimmed "")
         (ps-fail-at ps t "Transclusion scope cannot be empty.")
         (let ([low (str-downcase trimmed)])
           (if (or (string=? low "kinds") (string=? low "room"))
               low
               trimmed)))]
    [(eq? (tok-type t) 'ROOM)
     (ps-consume! ps)
     "room"]
    [(ps-peek-word-ci? ps 0 "kinds")
     (ps-consume! ps)
     "kinds"]
    [else
     (let ([ws (ps-parse-name! ps)])
       (and ws (words->display ws)))]))

(define (parse-transclude-stmt! ps)
  (define st-tok (ps-consume! ps)) ; Transclude
  (define scope-str (parse-transclude-scope! ps))
  (and scope-str
       (ps-expect! ps 'FROM "Expected 'from' after transclusion scope.")
       (let ([src-tok (ps-expect! ps 'STRING "Expected quoted source \"@handle/slug@vN\" after 'from'.")])
         (and src-tok
              (let-values ([(handle site-slug ver) (parse-xanadu-source-version (tok-val src-tok))])
                (and (or (and handle site-slug ver)
                         (ps-fail-at ps src-tok "Invalid transclusion source (expected \"@handle/slug@vN\" with vN >= 1)."))
                     (let ([sha256-val
                            (if (ps-peek-word-ci? ps 0 "sha256")
                                (begin
                                  (ps-consume! ps)
                                  (let ([htok (ps-expect! ps 'STRING "Expected quoted 64-char lowercase hex sha256 digest.")])
                                    (and htok
                                         (let ([hstr (str-trim (tok-val htok))])
                                           (if (valid-sha256-hex? hstr)
                                               hstr
                                               (ps-fail-at ps htok "Invalid sha256 digest (expected 64 lowercase hex characters)."))))))
                                'none)])
                       (and sha256-val
                            (let ([room-words
                                   (if (ps-peek-is? ps 'IN)
                                       (begin (ps-consume! ps) (ps-parse-ref-name! ps))
                                       'none)])
                              (and room-words
                                   (ps-expect! ps 'DOT "Expected '.' after Transclude statement.")
                                   (list 'transclude-stmt
                                         st-tok
                                         scope-str
                                         handle
                                         site-slug
                                         ver
                                         (if (eq? sha256-val 'none) #f sha256-val)
                                         (if (eq? room-words 'none) #f room-words))))))))))))

(define (parse-prop-spec! ps)
  (and (ps-consume-indef! ps)
       (let loop-mods ([req? #f] [uniq? #f])
         (cond
           [(ps-peek-is? ps 'REQUIRED)
            (ps-consume! ps)
            (loop-mods #t uniq?)]
           [(ps-peek-is? ps 'UNIQUE)
            (ps-consume! ps)
            (loop-mods req? #t)]
           [else
            (let ([ttok (ps-expect! ps 'TYPE "Expected property type (text, number, boolean, email, url, slug, date, markdown).")])
              (and ttok
                   (ps-expect! ps 'CALLED "Expected 'called' after property type.")
                   (let ([ntok (ps-peek ps)])
                     (if (token-prop-name? ntok)
                         (begin
                           (ps-consume! ps)
                           (list 'prop-spec (tok-val ttok) (prop-name-str ntok) req? uniq? ntok))
                         (ps-fail-at ps ntok "Expected property name after 'called'.")))))]))))

(define (parse-trait-item! ps kwords)
  (define ttok (ps-peek ps))
  (cond
    [(and ttok (eq? (tok-type ttok) 'WORD))
     (define lw (str-downcase (tok-val ttok)))
     (cond
       [(string=? lw "publishable") (ps-consume! ps) 'publishable]
       [(string=? lw "versioned") (ps-consume! ps) 'versioned]
       [(string=? lw "archivable") (ps-consume! ps) 'archivable]
       [(string=? lw "talkable") (ps-consume! ps) 'talkable]
       [else
        (ps-fail-at ps ttok
                    (string-append "Unknown trait '" (tok-val ttok) "' for kind '" (words->display kwords) "'."))])]
    [else
     (ps-fail-at ps ttok "Expected trait name (publishable, versioned, archivable, talkable).")]))

(define (parse-a-decl! ps)
  (define st-tok (ps-consume! ps))
  (define kwords (ps-parse-name! ps))
  (and kwords
       (cond
         [(ps-peek-is? ps 'IS)
          (ps-consume! ps)
          (if (or (ps-peek-is? ps 'A) (ps-peek-is? ps 'AN))
              (and (ps-consume-indef! ps)
                   (ps-expect! ps 'KIND "Expected 'kind' in kind declaration.")
                   (ps-expect! ps 'OF "Expected 'of' after 'kind'.")
                   (let ([pwords (ps-parse-name! ps)])
                     (and pwords
                          (ps-expect! ps 'DOT "Expected '.' after kind declaration.")
                          (list 'kind-decl st-tok kwords pwords))))
              (let ([t0 (parse-trait-item! ps kwords)])
                (and t0
                     (let loop-tr ([acc (list t0)])
                       (cond
                         [(ps-peek-is? ps 'COMMA)
                          (ps-consume! ps)
                          (when (ps-peek-is? ps 'AND) (ps-consume! ps))
                          (let ([tn (parse-trait-item! ps kwords)])
                            (and tn (loop-tr (cons tn acc))))]
                         [(ps-peek-is? ps 'AND)
                          (ps-consume! ps)
                          (let ([tn (parse-trait-item! ps kwords)])
                            (and tn (loop-tr (cons tn acc))))]
                         [(ps-expect! ps 'DOT "Expected '.' after trait declaration.")
                          (list 'trait-decl st-tok kwords (reverse acc))]
                         [else #f])))))]
         [(ps-peek-is? ps 'HAS)
          (ps-consume! ps)
          (define p0 (parse-prop-spec! ps))
          (and p0
               (let loop ([acc (list p0)])
                 (cond
                   [(ps-peek-is? ps 'AND)
                    (ps-consume! ps)
                    (define pn (parse-prop-spec! ps))
                    (and pn (loop (cons pn acc)))]
                   [(ps-expect! ps 'DOT "Expected '.' after 'has' property list.")
                    (list 'has-decl st-tok kwords (reverse acc))]
                   [else #f])))]
         [else
          (ps-fail-at ps (ps-peek ps) "Expected 'is' or 'has' after kind name.")])))

(define (parse-relation-decl! ps)
  (define st-tok (ps-peek ps))
  (define rwords (ps-parse-name! ps))
  (and rwords
       (ps-expect! ps 'RELATES "Expected 'relates'.")
       (let ([c1 (if (or (ps-peek-is? ps 'ONE) (ps-peek-is? ps 'VARIOUS))
                     (tok-val (ps-consume! ps))
                     (ps-fail-at ps (ps-peek ps) "Expected 'one' or 'various' in relation."))])
         (and c1
              (let ([k1 (ps-parse-name! ps)])
                (and k1
                     (ps-expect! ps 'TO "Expected 'to' in relation.")
                     (let ([c2 (if (or (ps-peek-is? ps 'ONE) (ps-peek-is? ps 'VARIOUS))
                                   (tok-val (ps-consume! ps))
                                   (ps-fail-at ps (ps-peek ps) "Expected 'one' or 'various' in relation."))])
                       (and c2
                            (let ([k2 (ps-parse-name! ps)])
                              (and k2
                                   (ps-expect! ps 'DOT "Expected '.' after relation declaration.")
                                   (list 'relation-decl st-tok rwords c1 k1 c2 k2)))))))))))

(define (parse-splash-unquoted-ref-name! ps)
  (when (or (ps-peek-is? ps 'THE_CAP) (ps-peek-is? ps 'THE))
    (ps-consume! ps))
  (define t0 (ps-peek ps))
  (cond
    [(not (ps-token-wordlike? ps t0))
     (ps-fail-at ps t0 "Expected splash target string or entity name.")]
    [else
     (let loop ([acc '()])
       (define t (ps-peek ps))
       (if (and (ps-token-wordlike? ps t)
                (not (and (pair? acc)
                          (eq? (tok-type t) 'WORD)
                          (string=? (str-downcase (tok-val t)) "showing")
                          (let ([nxt (ps-peek ps 1)])
                            (and nxt (memq (tok-type nxt) '(WORD STRING DOT)))))))
           (loop (cons (tok-val (ps-consume! ps)) acc))
           (reverse acc)))]))

(define (parse-prop-assign! ps)
  (define st-tok (ps-consume! ps)) ; THE_CAP
  (define pname
    (cond
      [(and (ps-peek-word-ci? ps 0 "visual") (ps-peek-word-ci? ps 1 "prompt"))
       (ps-consume! ps)
       (ps-consume! ps)
       "visual-prompt"]
      [(and (ps-peek-word-ci? ps 0 "splash") (ps-peek-word-ci? ps 1 "mode"))
       (ps-consume! ps)
       (ps-consume! ps)
       "splash-mode"]
      [else
       (prop-name-str (ps-consume! ps))]))
  (define pname-low (str-downcase pname))
  (and (ps-expect! ps 'OF "Expected 'of' in property assignment.")
       (let ([twords
              (cond
                [(ps-peek-is? ps 'PLAYER) (ps-consume! ps) '("player")]
                [(and (ps-peek-is? ps 'THE) (ps-peek-is? ps 'PLAYER 1)) (ps-consume! ps) (ps-consume! ps) '("player")]
                [else (ps-parse-ref-name! ps)])])
         (and twords
              (ps-expect! ps 'IS "Expected 'is' before property value.")
              (cond
                [(string=? pname-low "splash")
                 (define target-val
                   (cond
                     [(ps-peek-is? ps 'STRING)
                      (tok-val (ps-consume! ps))]
                     [(or (ps-peek-is? ps 'NUMBER) (ps-peek-is? ps 'BOOL))
                      (let-values ([(v ok?) (ps-parse-literal! ps)])
                        (if ok? v 'err))]
                     [else
                      (define rwords (parse-splash-unquoted-ref-name! ps))
                      (if rwords (symbol->string (words->id rwords)) 'err)]))
                 (and (not (eq? target-val 'err))
                      (let ([mode-val
                             (if (ps-peek-word-ci? ps 0 "showing")
                                 (begin
                                   (ps-consume! ps)
                                   (parse-splash-mode-value! ps))
                                 'none)])
                        (and mode-val
                             (ps-expect! ps 'DOT "Expected '.' after property assignment.")
                             (list 'prop-assign-stmt
                                   st-tok
                                   pname
                                   twords
                                   (if (eq? mode-val 'none)
                                       target-val
                                       (cons target-val mode-val))))))]
                [(string=? pname-low "splash-mode")
                 (define mtok (ps-peek ps))
                 (define mode-val
                   (if (and mtok (memq (tok-type mtok) '(STRING WORD)))
                       (begin
                         (ps-consume! ps)
                         (str-downcase (str-trim (if (eq? (tok-type mtok) 'STRING)
                                                     (tok-val mtok)
                                                     (tok-val->str mtok)))))
                       (let-values ([(v ok?) (ps-parse-literal! ps)])
                         (if ok? v 'err))))
                 (and (not (eq? mode-val 'err))
                      (ps-expect! ps 'DOT "Expected '.' after property assignment.")
                      (list 'prop-assign-stmt st-tok pname twords mode-val))]
                [else
                 (let-values ([(val ok?) (ps-parse-literal! ps)])
                   (and ok?
                        (ps-expect! ps 'DOT "Expected '.' after property assignment.")
                        (list 'prop-assign-stmt st-tok pname twords val)))])))))

(define (parse-exit-hotspot-stmt! ps)
  (define st-tok (ps-consume! ps)) ; THE_CAP
  (ps-consume! ps)                 ; "exit"
  (define dtok (ps-consume! ps))   ; direction token
  (define dir-sym (normalize-id (prop-name-str dtok)))
  (and (or (memq dir-sym valid-exit-dirs)
           (ps-fail-at ps dtok (string-append "Unknown exit direction '" (prop-name-str dtok) "'.")))
       (ps-expect! ps 'OF "Expected 'of' after exit direction.")
       (let ([rwords (ps-parse-ref-name! ps)])
         (and rwords
              (ps-expect! ps 'IS "Expected 'is' in exit hotspot.")
              (ps-expect! ps 'AT "Expected 'at' in exit hotspot.")
              (let ([x (ps-expect! ps 'NUMBER "Expected x coordinate.")])
                (and x
                     (ps-expect! ps 'COMMA "Expected ',' between x and y.")
                     (let ([y (ps-expect! ps 'NUMBER "Expected y coordinate.")])
                       (and y
                            (ps-expect! ps 'SIZE "Expected 'size' in exit hotspot.")
                            (let ([w (ps-expect! ps 'NUMBER "Expected width number.")])
                              (and w
                                   (ps-expect! ps 'BY "Expected 'by' between width and height.")
                                   (let ([h (ps-expect! ps 'NUMBER "Expected height number.")])
                                     (and h
                                          (ps-expect! ps 'DOT "Expected '.' after exit hotspot.")
                                          (list 'exit-hotspot-stmt st-tok dir-sym rwords
                                                (tok-val x) (tok-val y)
                                                (tok-val w) (tok-val h))))))))))))))

(define (parse-hotspot-stmt! ps)
  (define st-tok (ps-consume! ps)) ; THE_CAP
  (ps-consume! ps)                 ; HOTSPOT
  (and (ps-expect! ps 'OF "Expected 'of' after 'hotspot'.")
       (let ([twords (ps-parse-ref-name! ps)])
         (and twords
              (ps-expect! ps 'IS "Expected 'is' in hotspot.")
              (ps-expect! ps 'AT "Expected 'at' in hotspot.")
              (let ([x (ps-expect! ps 'NUMBER "Expected x coordinate.")])
                (and x
                     (ps-expect! ps 'COMMA "Expected ',' between x and y.")
                     (let ([y (ps-expect! ps 'NUMBER "Expected y coordinate.")])
                       (and y
                            (ps-expect! ps 'SIZE "Expected 'size' in hotspot.")
                            (let ([w (ps-expect! ps 'NUMBER "Expected width number.")])
                              (and w
                                   (ps-expect! ps 'BY "Expected 'by' between width and height.")
                                   (let ([h (ps-expect! ps 'NUMBER "Expected height number.")])
                                     (and h
                                          (ps-expect! ps 'DOT "Expected '.' after hotspot.")
                                          (list 'hotspot-stmt st-tok twords
                                                (tok-val x) (tok-val y)
                                                (tok-val w) (tok-val h))))))))))))))

(define (parse-player-start! ps)
  (define st-tok (ps-consume! ps)) ; THE_CAP
  (ps-consume! ps)                 ; PLAYER
  (ps-consume! ps)                 ; STARTS
  (cond
    [(ps-peek-is? ps 'IN)
     (ps-consume! ps)
     (let ([rwords (ps-parse-ref-name! ps)])
       (and rwords
            (ps-expect! ps 'DOT "Expected '.' after 'The player starts in ...'.")
            (list 'player-start-room st-tok rwords)))]
    [(ps-peek-is? ps 'NOT)
     (ps-consume! ps)
     (let ([ftok (ps-expect! ps 'WORD "Expected flag name after 'not'.")])
       (and ftok
            (ps-expect! ps 'DOT "Expected '.' after player start flag.")
            (list 'player-start-flag st-tok #f (tok-val ftok))))]
    [(ps-peek-is? ps 'WORD)
     (let ([ftok (ps-consume! ps)])
       (and (ps-expect! ps 'DOT "Expected '.' after player start flag.")
            (list 'player-start-flag st-tok #t (tok-val ftok))))]
    [else
     (ps-fail-at ps (ps-peek ps) "Expected 'in', 'not', or flag name after 'The player starts'.")]))

(define (parse-room-decl-after-is ps st-tok subj-words)
  (ps-consume! ps) ; A | AN
  (define kind-tok (ps-consume! ps)) ; ROOM | SECTION
  (define is-section? (string=? (str-downcase (tok-val->str kind-tok)) "section"))
  (define route-val
    (if (ps-peek-is? ps 'AT)
        (begin
          (ps-consume! ps)
          (let ([rtok (ps-expect! ps 'STRING "Expected route string after 'at'.")])
            (if rtok (tok-val rtok) #f)))
        ""))
  (define layout-val
    (cond
      [(not route-val) #f]
      [(or (ps-peek-word-ci? ps 0 "using") (ps-peek-is? ps 'WITH))
       (ps-consume! ps)
       (when (ps-peek-word-ci? ps 0 "layout") (ps-consume! ps))
       (let ([ltok (ps-peek ps)])
         (cond
           [(and ltok (memq (tok-type ltok) '(STRING WORD)))
            (ps-consume! ps)
            (when (ps-peek-word-ci? ps 0 "layout") (ps-consume! ps))
            (str-downcase (str-trim (if (eq? (tok-type ltok) 'STRING)
                                        (tok-val ltok)
                                        (tok-val->str ltok))))]
           [else
            (ps-fail-at ps ltok "Expected layout name after 'using'.")]))]
      [else ""]))
  (and route-val
       layout-val
       (ps-expect! ps 'DOT (if is-section?
                               "Expected '.' after section declaration."
                               "Expected '.' after room declaration."))
       (list 'room-decl st-tok subj-words (if (string=? route-val "") #f route-val) layout-val is-section?)))

(define (parse-deploy-stmt! ps)
  (define st-tok (ps-consume! ps)) ; Deploy
  (cond
    [(not (ps-peek-word-ci? ps 0 "as"))
     (ps-fail-at ps (ps-peek ps) "Expected 'as' after 'Deploy'.")]
    [else
     (ps-consume! ps)
     (define surface-tok (ps-peek ps))
     (define surface-raw
       (and surface-tok
            (memq (tok-type surface-tok) '(WORD STRING))
            (str-downcase (str-trim (if (eq? (tok-type surface-tok) 'STRING)
                                        (tok-val surface-tok)
                                        (tok-val->str surface-tok))))))
     (define surface
       (cond
         [(not surface-raw)
          (ps-fail-at ps surface-tok "Expected 'web', 'game', or 'hybrid' after 'Deploy as'.")]
         [(or (string=? surface-raw "web") (string=? surface-raw "web-only"))
          (ps-consume! ps)
          (when (ps-peek-word-ci? ps 0 "only") (ps-consume! ps))
          "web"]
         [(or (string=? surface-raw "game") (string=? surface-raw "game-only"))
          (ps-consume! ps)
          (when (ps-peek-word-ci? ps 0 "only") (ps-consume! ps))
          "game"]
         [(string=? surface-raw "hybrid")
          (ps-consume! ps)
          (when (ps-peek-word-ci? ps 0 "only") (ps-consume! ps))
          "hybrid"]
         [else
          (ps-fail-at ps surface-tok
                      (string-append "Unknown deploy surface \"" surface-raw
                                     "\" (expected \"web\", \"game\", or \"hybrid\")."))]))
     (define design-canon
       (cond
         [(not surface) 'err]
         [(or (ps-peek-is? ps 'WITH) (ps-peek-word-ci? ps 0 "using"))
          (ps-consume! ps)
          (when (or (ps-peek-word-ci? ps 0 "design") (ps-peek-word-ci? ps 0 "layout"))
            (ps-consume! ps))
          (define dtok (ps-peek ps))
          (define raw-d
            (and dtok
                 (memq (tok-type dtok) '(STRING WORD))
                 (str-trim (if (eq? (tok-type dtok) 'STRING)
                               (tok-val dtok)
                               (tok-val->str dtok)))))
          (cond
            [(not raw-d)
             (ps-fail-at ps dtok "Expected design preset string after 'with design'.")]
            [else
             (ps-consume! ps)
             (define canon (canonical-design-key raw-d))
             (if canon
                 canon
                 (begin
                   (ps-fail-at ps dtok
                               (string-append "Unknown Design preset \"" raw-d
                                              "\" (expected one of: "
                                              (str-join canonical-design-keys ", ")
                                              ")."))
                   'err))])]
         [else #f]))
     (and surface
          (not (eq? design-canon 'err))
          (ps-expect! ps 'DOT "Expected '.' after Deploy statement.")
          (list 'deploy-stmt st-tok surface design-canon))]))

(define (parse-room-exit-subj-first ps st-tok subj-words)
  (define ctok (ps-consume! ps)) ; exit dir token
  (define dir-sym (if (symbol? (tok-val ctok)) (tok-val ctok) (normalize-id (prop-name-str ctok))))
  (and (ps-expect! ps 'OF "Expected 'of' after direction.")
       (let ([dst-words (ps-parse-ref-name! ps)])
         (and dst-words
              (ps-expect! ps 'DOT "Expected '.' after room exit.")
              (list 'room-exit-stmt st-tok subj-words dir-sym dst-words #f)))))

(define (parse-room-exit-dir-first! ps)
  (define ctok (ps-consume! ps)) ; exit dir token
  (define dir-sym (if (symbol? (tok-val ctok)) (tok-val ctok) (normalize-id (prop-name-str ctok))))
  (and (ps-expect! ps 'OF "Expected 'of' after direction.")
       (let ([base-words (ps-parse-ref-name! ps)])
         (and base-words
              (ps-expect! ps 'IS "Expected 'is' in directional exit.")
              (let ([target-words (ps-parse-ref-name! ps)])
                (and target-words
                     (ps-expect! ps 'DOT "Expected '.' after room exit.")
                     (list 'room-exit-stmt ctok base-words dir-sym target-words #t)))))))

(define (parse-prop-init! ps)
  (cond
    [(and (ps-peek-word-ci? ps 0 "visual") (ps-peek-word-ci? ps 1 "prompt"))
     (ps-consume! ps)
     (ps-consume! ps)
     (when (ps-peek-is? ps 'IS) (ps-consume! ps))
     (let-values ([(val ok?) (ps-parse-literal! ps)])
       (and ok? (cons "visual-prompt" val)))]
    [else
     (define ktok (ps-peek ps))
     (cond
       [(not (token-prop-name? ktok))
        (ps-fail-at ps ktok "Expected property name after 'with' or 'and'.")]
       [else
        (ps-consume! ps)
        (when (ps-peek-is? ps 'IS) (ps-consume! ps))
        (let-values ([(val ok?) (ps-parse-literal! ps)])
          (and ok? (cons (prop-name-str ktok) val)))])]))

(define (parse-thing-decl-after-is ps st-tok subj-words)
  (and (ps-consume-indef! ps)
       (let ([kwords (ps-parse-name! ps)])
         (and kwords
              (let ([room-words
                     (if (ps-peek-is? ps 'IN)
                         (begin (ps-consume! ps) (ps-parse-ref-name! ps))
                         'none)])
                (and room-words
                     (let ([inits
                            (if (ps-peek-is? ps 'WITH)
                                (begin
                                  (ps-consume! ps)
                                  (let ([p0 (parse-prop-init! ps)])
                                    (and p0
                                         (let loop ([acc (list p0)])
                                           (if (ps-peek-is? ps 'AND)
                                               (begin
                                                 (ps-consume! ps)
                                                 (let ([pn (parse-prop-init! ps)])
                                                   (and pn (loop (cons pn acc)))))
                                               (reverse acc))))))
                                '())])
                       (and inits
                            (ps-expect! ps 'DOT "Expected '.' after object declaration.")
                            (list 'thing-decl
                                  st-tok
                                  subj-words
                                  kwords
                                  (if (eq? room-words 'none) #f room-words)
                                  inits)))))))))

;; ---------------------------------------------------------------------------
;; Kind / Property / Hotspot IR Helpers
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

(define (valid-hotspot-bounds? x y w h)
  (and (number? x) (number? y) (number? w) (number? h)
       (>= x 0) (<= x 100)
       (>= y 0) (<= y 100)
       (> w 0) (<= w 100)
       (> h 0) (<= h 100)
       (<= (+ x w) 100)
       (<= (+ y h) 100)))
