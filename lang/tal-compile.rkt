#lang racket/base

;; Native Racket server/CLI TAL/METAL -> coalesced direct-to-bytes-port compiler
;; and startup static-shell partial evaluator.
;;
;; NOTE: This module is native-Racket-only and must NEVER be required at Phase 0
;; by lang/tal.rkt, core/, packs/, or adapters/browser/entry.rkt so that
;; racketscript-compiler ES6 targets remain 100% portable.

(require racket/bytes
         racket/format
         racket/list
         racket/match
         racket/port
         racket/string
         (for-syntax racket/base
                     syntax/parse)
         "../core/tal-html-parse.rkt"
         "../core/tal-metal.rkt")

(provide fold-static-shell-sxml
         compile-tal-sxml->bytes-writer
         compile-tal-sxml->bytes
         make-tal-bytes-renderer
         make-tal-string-renderer
         compile-tales-expr
         compile-path-expr
         define-tal-bytes-renderer)

;; ---------------------------------------------------------------------------
;; Static Shell Folding (Startup Partial Evaluation)
;; ---------------------------------------------------------------------------

(define (sxml-attrs-of elem)
  (define rest (cdr elem))
  (if (and (pair? rest) (pair? (car rest)) (eq? (caar rest) '@))
      (cdar rest)
      '()))

(define (sxml-attr-val attrs sym)
  (define hit (assq sym attrs))
  (and hit (pair? (cdr hit)) (cadr hit)))

(define (default-nav-selector tag attrs)
  (and (eq? tag 'ul)
       (equal? (sxml-attr-val attrs 'class) "wfw-sidebar-list")))

(define (normalize-inline-style-node inline-style-raw)
  (cond
    [(not inline-style-raw) #f]
    [(string? inline-style-raw)
     (list '*RAW* (sxml->html-string (list 'style inline-style-raw)))]
    [else inline-style-raw]))

(define (build-nav-fold-ctx nav-list-raw)
  (if (hash? nav-list-raw)
      (hasheq 'site (hasheq 'nav nav-list-raw) 'nav nav-list-raw)
      (hasheq 'site (hasheq 'nav nav-list-raw))))

(define (fold-static-shell-sxml node
                                inline-style-raw
                                nav-list-raw
                                #:nav-selector [nav-selector default-nav-selector])
  (define style-node (normalize-inline-style-node inline-style-raw))
  (define nav-ctx (and nav-list-raw (build-nav-fold-ctx nav-list-raw)))
  (let loop ([cur node])
    (cond
      [(not (pair? cur)) cur]
      [(memq (car cur) '(*DECL* *COMMENT* *PI* *RAW* & @)) cur]
      [(eq? (car cur) '*TOP*)
       (cons '*TOP* (for/list ([c (in-list (cdr cur))]) (loop c)))]
      [(symbol? (car cur))
       (define tag (car cur))
       (define attrs (sxml-attrs-of cur))
       (cond
         [(and style-node
               (eq? tag 'style)
               (equal? (sxml-attr-val attrs 'tal:content) "site/inlineCss"))
          style-node]
         [(and nav-ctx
               (nav-selector tag attrs))
          (define rendered-nav
            (sxml->html-string (render-tal-metal-sxml cur nav-ctx)))
          (list '*RAW* rendered-nav)]
         [else
          (define rest (cdr cur))
          (if (and (pair? rest) (pair? (car rest)) (eq? (caar rest) '@))
              (cons tag
                    (cons (car rest)
                          (for/list ([c (in-list (cdr rest))]) (loop c))))
              (cons tag
                    (for/list ([c (in-list rest)]) (loop c))))])]
      [else
       (for/list ([c (in-list cur)]) (loop c))])))

(define (normalize-static-slots slot-overrides [allow-scripts? #f])
  (if (not (hash? slot-overrides))
      (hash)
      (for/hash ([(k v) (in-hash slot-overrides)]
                 #:when (or (string? v) (pair? v)))
        (define kstr
          (string-downcase
           (string-trim (if (symbol? k) (symbol->string k) (format "~a" k)))))
        (define sxml
          (cond
            [(string? v)
             (parse-html->sxml
              (sanitize-structure-html v #:allow-scripts? allow-scripts?)
              #:allow-scripts? allow-scripts?)]
            [else v]))
        (values kstr sxml))))

;; ---------------------------------------------------------------------------
;; Constants, Sentinels & Fast Helpers
;; Semantics match core/tal-metal.rkt + core/tal-html-parse.rkt byte-for-byte.
;; ---------------------------------------------------------------------------

(define VOID-ELEMENTS
  '(area base br col embed hr img input link meta param source track wbr))

(define URL-ATTR-SYMS
  '(href src action formaction))

(define FORBIDDEN-PATH-KEYS
  '("__proto__" "constructor" "prototype"))

(define SPECIAL-SXML-HEADS
  '(*TOP* *DECL* *COMMENT* *PI* *RAW* &))

(define TALES-DEFAULT (gensym 'tales-default))
(define TALES-UNDEF (gensym 'tales-undef))
(define ATTR-MISSING (gensym 'attr-missing))
(define HASH-MISS (gensym 'hash-miss))

(define (forbidden-key? s)
  (if (member s FORBIDDEN-PATH-KEYS) #t #f))

(define (on-event-lower? lower-name)
  (define len (string-length lower-name))
  (and (>= len 2)
       (char=? (string-ref lower-name 0) #\o)
       (char=? (string-ref lower-name 1) #\n)
       (let loop ([i 2])
         (cond
           [(>= i len) #t]
           [else
            (define c (char->integer (string-ref lower-name i)))
            (if (or (and (>= c 97) (<= c 122))
                    (and (>= c 48) (<= c 57))
                    (= c 95)
                    (= c 45))
                (loop (+ i 1))
                #f)]))))

(define (tales-val->string v)
  (cond
    [(string? v) v]
    [(or (eq? v 'null) (eq? v TALES-UNDEF) (eq? v TALES-DEFAULT) (void? v) (null? v)) ""]
    [(eq? v #t) "true"]
    [(eq? v #f) "false"]
    [(number? v) (number->string v)]
    [(symbol? v) (symbol->string v)]
    [else (format "~a" v)]))

(define (tales-truthy? val)
  (cond
    [(eq? val TALES-DEFAULT) #t]
    [(or (eq? val TALES-UNDEF)
         (eq? val 'null)
         (eq? val #f)
         (void? val)
         (null? val)
         (equal? val "")
         (and (number? val) (= val 0)))
     #f]
    [else #t]))

(define (tales-alt-present? exists? val)
  (and exists?
       (not (eq? val TALES-UNDEF))
       (not (eq? val 'null))
       (not (eq? val #f))
       (not (equal? val ""))))

(define (write-html-escaped-str! s out)
  (define len (string-length s))
  (let loop ([i 0] [seg-start 0])
    (cond
      [(>= i len)
       (when (> len seg-start)
         (write-string s out seg-start len))]
      [else
       (define ch (string-ref s i))
       (define esc
         (case ch
           [(#\&) #"&amp;"]
           [(#\<) #"&lt;"]
           [(#\>) #"&gt;"]
           [(#\") #"&quot;"]
           [(#\') #"&#39;"]
           [else #f]))
       (if esc
           (begin
             (when (> i seg-start)
               (write-string s out seg-start i))
             (write-bytes esc out)
             (loop (+ i 1) (+ i 1)))
           (loop (+ i 1) seg-start))])))

(define (fast-safe-template-url? s)
  (define len (string-length s))
  (cond
    [(= len 0) #t]
    [(and (char=? (string-ref s 0) #\/)
          (or (= len 1) (not (char=? (string-ref s 1) #\/))))
     (let loop ([i 1])
       (cond
         [(>= i len) #t]
         [else
          (define c (char->integer (string-ref s i)))
          (if (and (>= c 32) (not (= c 127)))
              (loop (+ i 1))
              (is-safe-template-url? s))]))]
    [else (is-safe-template-url? s)]))

;; ---------------------------------------------------------------------------
;; Runtime Scope & TALES Compilation
;; Runtime scope representation: (cons local-alist root-hash)
;; where local-alist maps symbol -> value (or TALES-UNDEF for deleted binding).
;; ---------------------------------------------------------------------------

(define (env-lookup-root env sym str)
  (define hit (assq sym (car env)))
  (cond
    [hit
     (define v (cdr hit))
     (if (eq? v TALES-UNDEF)
         (values #f TALES-UNDEF)
         (values #t v))]
    [(eq? sym 'nothing) (values #t 'null)]
    [(eq? sym 'default) (values #t TALES-DEFAULT)]
    [else
     (define root (cdr env))
     (cond
       [(not (hash? root)) (values #f TALES-UNDEF)]
       [else
        (define v1 (hash-ref root sym HASH-MISS))
        (if (not (eq? v1 HASH-MISS))
            (values #t v1)
            (let ([v2 (hash-ref root str HASH-MISS)])
              (if (not (eq? v2 HASH-MISS))
                  (values #t v2)
                  (values #f TALES-UNDEF))))])]))

(define (hash-lookup-fast h sym str)
  (define v1 (hash-ref h sym HASH-MISS))
  (if (not (eq? v1 HASH-MISS))
      (values #t v1)
      (let ([v2 (hash-ref h str HASH-MISS)])
        (if (not (eq? v2 HASH-MISS))
            (values #t v2)
            (values #f TALES-UNDEF)))))

(define (all-ascii-digits? s)
  (define len (string-length s))
  (and (> len 0)
       (for/and ([ch (in-string s)])
         (define c (char->integer ch))
         (and (>= c 48) (<= c 57)))))

;; Compile a TALES path into (lambda (env) -> (values exists? val))
(define (compile-path-expr raw-path)
  (define parts
    (filter (lambda (p) (not (string=? p "")))
            (string-split (string-trim raw-path) "/")))
  (cond
    [(null? parts)
     (lambda (_env) (values #f TALES-UNDEF))]
    [(ormap forbidden-key? parts)
     (lambda (_env) (values #f TALES-UNDEF))]
    [else
     (define seg0-str (car parts))
     (define seg0-sym (string->symbol seg0-str))
     (define rest-specs
       (for/list ([p (in-list (cdr parts))])
         (list p
               (string->symbol p)
               (and (all-ascii-digits? p) (string->number p)))))
     (cond
       [(null? rest-specs)
        (lambda (env) (env-lookup-root env seg0-sym seg0-str))]
       [(null? (cdr rest-specs))
        (define r0 (car rest-specs))
        (define s1 (car r0))
        (define sym1 (cadr r0))
        (define idx1 (caddr r0))
        (lambda (env)
          (define-values (ok0? v0) (env-lookup-root env seg0-sym seg0-str))
          (cond
            [(not ok0?) (values #f TALES-UNDEF)]
            [(hash? v0) (hash-lookup-fast v0 sym1 s1)]
            [(list? v0)
             (cond
               [(eq? sym1 'length) (values #t (length v0))]
               [(and idx1 (< idx1 (length v0))) (values #t (list-ref v0 idx1))]
               [else (values #f TALES-UNDEF)])]
            [(vector? v0)
             (cond
               [(eq? sym1 'length) (values #t (vector-length v0))]
               [(and idx1 (< idx1 (vector-length v0))) (values #t (vector-ref v0 idx1))]
               [else (values #f TALES-UNDEF)])]
            [else (values #f TALES-UNDEF)]))]
       [else
        (lambda (env)
          (define-values (ok0? v0) (env-lookup-root env seg0-sym seg0-str))
          (if (not ok0?)
              (values #f TALES-UNDEF)
              (let loop ([cur v0] [specs rest-specs])
                (cond
                  [(null? specs) (values #t cur)]
                  [(or (eq? cur 'null) (eq? cur TALES-UNDEF) (void? cur))
                   (values #f TALES-UNDEF)]
                  [(hash? cur)
                   (define sp (car specs))
                   (define-values (ok? nv) (hash-lookup-fast cur (cadr sp) (car sp)))
                   (if ok? (loop nv (cdr specs)) (values #f TALES-UNDEF))]
                  [(list? cur)
                   (define sp (car specs))
                   (define idx (caddr sp))
                   (cond
                     [(eq? (cadr sp) 'length) (loop (length cur) (cdr specs))]
                     [(and idx (< idx (length cur))) (loop (list-ref cur idx) (cdr specs))]
                     [else (values #f TALES-UNDEF)])]
                  [(vector? cur)
                   (define sp (car specs))
                   (define idx (caddr sp))
                   (cond
                     [(eq? (cadr sp) 'length) (loop (vector-length cur) (cdr specs))]
                     [(and idx (< idx (vector-length cur))) (loop (vector-ref cur idx) (cdr specs))]
                     [else (values #f TALES-UNDEF)])]
                  [else (values #f TALES-UNDEF)]))))])]))

(define (tales-var-char? ch)
  (define c (char->integer ch))
  (or (and (>= c 65) (<= c 90))
      (and (>= c 97) (<= c 122))
      (and (>= c 48) (<= c 57))
      (char=? ch #\_)
      (char=? ch #\.)
      (char=? ch #\/)
      (char=? ch #\-)))

(define (find-char-from s target start len)
  (let loop ([i start])
    (cond
      [(>= i len) #f]
      [(char=? (string-ref s i) target) i]
      [else (loop (+ i 1))])))

;; Parse TALES string: template into list of string literals and compiled path thunks.
(define (parse-tales-string-parts s)
  (define len (string-length s))
  (define parts-rev '())
  (define (emit-lit! str)
    (unless (string=? str "")
      (if (and (pair? parts-rev) (string? (car parts-rev)))
          (set! parts-rev (cons (string-append (car parts-rev) str) (cdr parts-rev)))
          (set! parts-rev (cons str parts-rev)))))
  (let loop ([i 0] [seg-start 0])
    (define dollar (find-char-from s #\$ i len))
    (cond
      [(or (not dollar) (>= (+ dollar 1) len))
       (when (> len seg-start)
         (emit-lit! (substring s seg-start len)))]
      [(char=? (string-ref s (+ dollar 1)) #\$)
       (when (> dollar seg-start)
         (emit-lit! (substring s seg-start dollar)))
       (emit-lit! "$")
       (loop (+ dollar 2) (+ dollar 2))]
      [(char=? (string-ref s (+ dollar 1)) #\{)
       (define close-b (find-char-from s #\} (+ dollar 2) len))
       (cond
         [(and close-b (> close-b (+ dollar 2)))
          (when (> dollar seg-start)
            (emit-lit! (substring s seg-start dollar)))
          (define path-fn (compile-path-expr (substring s (+ dollar 2) close-b)))
          (set! parts-rev (cons path-fn parts-rev))
          (loop (+ close-b 1) (+ close-b 1))]
         [else
          (loop (+ dollar 1) seg-start)])]
      [(tales-var-char? (string-ref s (+ dollar 1)))
       (define end-p
         (let vloop ([j (+ dollar 1)])
           (if (and (< j len) (tales-var-char? (string-ref s j)))
               (vloop (+ j 1))
               j)))
       (when (> dollar seg-start)
         (emit-lit! (substring s seg-start dollar)))
       (define path-fn (compile-path-expr (substring s (+ dollar 1) end-p)))
       (set! parts-rev (cons path-fn parts-rev))
       (loop end-p end-p)]
      [else
       (loop (+ dollar 1) seg-start)]))
  (reverse parts-rev))

(define (compile-string-expr tmpl)
  (define parts (parse-tales-string-parts tmpl))
  (cond
    [(null? parts)
     (lambda (_env) (values #t ""))]
    [(and (null? (cdr parts)) (string? (car parts)))
     (define lit (car parts))
     (lambda (_env) (values #t lit))]
    [else
     (lambda (env)
       (define out (open-output-string))
       (for ([p (in-list parts)])
         (if (string? p)
             (write-string p out)
             (let-values ([(ex? val) (p env)])
               (when (and ex? (not (eq? val 'null)) (not (eq? val TALES-UNDEF)))
                 (write-string (tales-val->string val) out)))))
       (values #t (get-output-string out)))]))

(define (split-tales-alternatives raw-expr)
  (define s raw-expr)
  (define len (string-length s))
  (let loop ([i 0] [start 0] [quote-ch #f] [acc '()])
    (cond
      [(>= i len)
       (define tail (string-trim (substring s start len)))
       (reverse (if (string=? tail "") acc (cons tail acc)))]
      [else
       (define ch (string-ref s i))
       (cond
         [quote-ch
          (loop (+ i 1) start (if (char=? ch quote-ch) #f quote-ch) acc)]
         [(or (char=? ch #\') (char=? ch #\"))
          (loop (+ i 1) start ch acc)]
         [(char=? ch #\|)
          (define piece (string-trim (substring s start i)))
          (loop (+ i 1) (+ i 1) #f (if (string=? piece "") acc (cons piece acc)))]
         [else
          (loop (+ i 1) start #f acc)])])))

(define (parse-simple-number s)
  (define len (string-length s))
  (and (> len 0)
       (let ([start (if (char=? (string-ref s 0) #\-) 1 0)])
         (and (< start len)
              (let loop ([i start] [seen-dot? #f] [seen-digit? #f])
                (cond
                  [(>= i len) (and seen-digit? (string->number s))]
                  [else
                   (define ch (string-ref s i))
                   (define c (char->integer ch))
                   (cond
                     [(and (>= c 48) (<= c 57))
                      (loop (+ i 1) seen-dot? #t)]
                     [(and (char=? ch #\.) (not seen-dot?))
                      (loop (+ i 1) #t seen-digit?)]
                     [else #f])]))))))

(define (compile-single-tales raw-expr)
  (define expr (string-trim raw-expr))
  (define len (string-length expr))
  (cond
    [(string=? expr "") (lambda (_env) (values #f TALES-UNDEF))]
    [(string=? expr "nothing") (lambda (_env) (values #t 'null))]
    [(string=? expr "default") (lambda (_env) (values #t TALES-DEFAULT))]
    [(string=? expr "true") (lambda (_env) (values #t #t))]
    [(string=? expr "false") (lambda (_env) (values #t #f))]
    [(parse-simple-number expr)
     => (lambda (num) (lambda (_env) (values #t num)))]
    [(and (>= len 2)
          (or (and (char=? (string-ref expr 0) #\') (char=? (string-ref expr (- len 1)) #\'))
              (and (char=? (string-ref expr 0) #\") (char=? (string-ref expr (- len 1)) #\"))))
     (define lit (substring expr 1 (- len 1)))
     (lambda (_env) (values #t lit))]
    [(string-prefix? expr "string:")
     (compile-string-expr (substring expr 7))]
    [(string-prefix? expr "not:")
     (define inner (compile-tales-expr (substring expr 4)))
     (lambda (env)
       (define-values (_ex? v) (inner env))
       (values #t (not (tales-truthy? v))))]
    [(string-prefix? expr "exists:")
     (define pfn (compile-path-expr (string-trim (substring expr 7))))
     (lambda (env)
       (define-values (ex? v) (pfn env))
       (values #t (and ex? (not (eq? v TALES-UNDEF)))))]
    [(string-prefix? expr "path:")
     (compile-path-expr (string-trim (substring expr 5)))]
    [else
     (define lower (string-downcase expr))
     (when (or (string-prefix? lower "python:")
               (string-prefix? lower "nocall:")
               (string-prefix? lower "js:"))
       (error 'compile-tales-expr "Unsupported or unsafe TALES prefix in expression: ~a" expr))
     (compile-path-expr expr)]))

(define (compile-tales-expr raw-expr)
  (define alts (split-tales-alternatives (string-trim raw-expr)))
  (cond
    [(null? alts) (lambda (_env) (values #f TALES-UNDEF))]
    [(null? (cdr alts)) (compile-single-tales (car alts))]
    [else
     (define fns (map compile-single-tales alts))
     (lambda (env)
       (let loop ([cur fns] [last-ex? #f] [last-val TALES-UNDEF])
         (cond
           [(null? cur) (values last-ex? last-val)]
           [else
            (define-values (ex? val) ((car cur) env))
            (if (tales-alt-present? ex? val)
                (values ex? val)
                (loop (cdr cur) ex? val))])))]))

;; ---------------------------------------------------------------------------
;; TAL Statement Parsers (Startup)
;; ---------------------------------------------------------------------------

(define (split-semicolon-statements raw)
  (define len (string-length raw))
  (define out-rev '())
  (define cur (open-output-string))
  (define (flush!)
    (define s (string-trim (get-output-string cur)))
    (set! cur (open-output-string))
    (unless (string=? s "")
      (set! out-rev (cons s out-rev))))
  (let loop ([i 0])
    (cond
      [(>= i len) (flush!)]
      [(and (char=? (string-ref raw i) #\;)
            (< (+ i 1) len)
            (char=? (string-ref raw (+ i 1)) #\;))
       (write-char #\; cur)
       (loop (+ i 2))]
      [(char=? (string-ref raw i) #\;)
       (flush!)
       (loop (+ i 1))]
      [else
       (write-char (string-ref raw i) cur)
       (loop (+ i 1))]))
  (reverse out-rev))

(define (ident-start-char? ch)
  (define c (char->integer ch))
  (or (and (>= c 65) (<= c 90)) (and (>= c 97) (<= c 122)) (= c 95)))

(define (ident-rest-char? ch)
  (define c (char->integer ch))
  (or (ident-start-char? ch) (and (>= c 48) (<= c 57)) (= c 45)))

(define (attr-name-start-char? ch)
  (or (ident-start-char? ch) (char=? ch #\:) (char=? ch #\@) (char=? ch #\-)))

(define (attr-name-rest-char? ch)
  (or (attr-name-start-char? ch)
      (let ([c (char->integer ch)]) (and (>= c 48) (<= c 57)))
      (char=? ch #\.)))

(define (skip-ws-idx s i len)
  (let loop ([idx i])
    (if (and (< idx len) (char-whitespace? (string-ref s idx)))
        (loop (+ idx 1))
        idx)))

(define (parse-define-statement stmt)
  (define len (string-length stmt))
  (define after-kw
    (cond
      [(and (string-prefix? stmt "local") (> len 5) (char-whitespace? (string-ref stmt 5)))
       (skip-ws-idx stmt 5 len)]
      [(and (string-prefix? stmt "global") (> len 6) (char-whitespace? (string-ref stmt 6)))
       (skip-ws-idx stmt 6 len)]
      [else 0]))
  (if (and (< after-kw len) (ident-start-char? (string-ref stmt after-kw)))
      (let loop ([i (+ after-kw 1)])
        (if (and (< i len) (ident-rest-char? (string-ref stmt i)))
            (loop (+ i 1))
            (let ([ws-end (skip-ws-idx stmt i len)])
              (if (and (> ws-end i) (< ws-end len))
                  (values (substring stmt after-kw i) (substring stmt ws-end len))
                  (values #f #f)))))
      (values #f #f)))

(define (parse-repeat-statement raw)
  (define stmt (string-trim raw))
  (define len (string-length stmt))
  (if (and (> len 0) (ident-start-char? (string-ref stmt 0)))
      (let loop ([i 1])
        (if (and (< i len) (ident-rest-char? (string-ref stmt i)))
            (loop (+ i 1))
            (let ([ws-end (skip-ws-idx stmt i len)])
              (if (and (> ws-end i) (< ws-end len))
                  (values (substring stmt 0 i) (substring stmt ws-end len))
                  (values #f #f)))))
      (values #f #f)))

(define (parse-attribute-statement stmt)
  (define len (string-length stmt))
  (if (and (> len 0) (attr-name-start-char? (string-ref stmt 0)))
      (let loop ([i 1])
        (if (and (< i len) (attr-name-rest-char? (string-ref stmt i)))
            (loop (+ i 1))
            (let ([ws-end (skip-ws-idx stmt i len)])
              (if (and (> ws-end i) (< ws-end len))
                  (values (substring stmt 0 i) (substring stmt ws-end len))
                  (values #f #f)))))
      (values #f #f)))

(define (parse-modifier-and-expr raw)
  (define trimmed (string-trim raw))
  (define lower (string-downcase trimmed))
  (define len (string-length trimmed))
  (cond
    [(and (string-prefix? lower "structure") (> len 9) (char-whitespace? (string-ref trimmed 9)))
     (values 'structure (substring trimmed (skip-ws-idx trimmed 9 len)))]
    [(and (string-prefix? lower "text") (> len 4) (char-whitespace? (string-ref trimmed 4)))
     (values 'text (substring trimmed (skip-ws-idx trimmed 4 len)))]
    [else
     (values 'text trimmed)]))

;; ---------------------------------------------------------------------------
;; SXML -> Coalesced Byte-Port Ops Compiler
;; Each op is either a `bytes?` literal OR a `(lambda (env out) ...)` closure.
;; ---------------------------------------------------------------------------

(define (coalesce-ops ops)
  (let loop ([rest ops] [lit-rev '()] [out-rev '()])
    (define (flush-lit)
      (if (null? lit-rev)
          out-rev
          (cons (apply bytes-append (reverse lit-rev)) out-rev)))
    (cond
      [(null? rest) (reverse (flush-lit))]
      [(bytes? (car rest))
       (if (= (bytes-length (car rest)) 0)
           (loop (cdr rest) lit-rev out-rev)
           (loop (cdr rest) (cons (car rest) lit-rev) out-rev))]
      [else
       (loop (cdr rest) '() (cons (car rest) (flush-lit)))])))

(define (ops->writer ops)
  (define c-ops (coalesce-ops ops))
  (cond
    [(null? c-ops) (lambda (_env _out) (void))]
    [(and (null? (cdr c-ops)) (bytes? (car c-ops)))
     (define bs (car c-ops))
     (lambda (_env out) (write-bytes bs out))]
    [(null? (cdr c-ops))
     (car c-ops)]
    [else
     (define vec (list->vector c-ops))
     (define n (vector-length vec))
     (lambda (env out)
       (let loop ([i 0])
         (when (< i n)
           (define op (vector-ref vec i))
           (if (bytes? op)
               (write-bytes op out)
               (op env out))
           (loop (+ i 1)))))]))

(define (normalize-sxml-elem elem)
  (define tag-sym (string->symbol (string-downcase (symbol->string (car elem)))))
  (define rest (cdr elem))
  (define-values (raw-attrs children)
    (if (and (pair? rest) (pair? (car rest)) (eq? (caar rest) '@))
        (values (cdar rest) (cdr rest))
        (values '() rest)))
  (define norm-attrs
    (for/list ([a (in-list raw-attrs)]
               #:when (and (pair? a) (symbol? (car a))))
      (define lower-sym (string->symbol (string-downcase (symbol->string (car a)))))
      (if (null? (cdr a))
          (list lower-sym #t)
          (list lower-sym (cadr a)))))
  (values tag-sym norm-attrs children))

(define (get-attr attrs sym)
  (define hit (assq sym attrs))
  (cond
    [(not hit) ATTR-MISSING]
    [(null? (cdr hit)) #t]
    [else (cadr hit)]))

(define (static-attr->bytes attr-sym val)
  (define name (symbol->string attr-sym))
  (cond
    [(eq? val #t) (string->bytes/utf-8 (string-append " " name))]
    [(or (eq? val #f) (null? val) (void? val)) #""]
    [else
     (string->bytes/utf-8
      (string-append " " name "=\"" (escape-html-text val) "\""))]))

(define (node-uses-repeat? node)
  (cond
    [(string? node) (string-contains? node "repeat/")]
    [(pair? node) (or (node-uses-repeat? (car node)) (node-uses-repeat? (cdr node)))]
    [else #f]))

(define (compile-attr-ops static-attrs attrs-attr)
  ;; Filter out template and on* attributes from static baseline, preserving order.
  (define base-attrs
    (for/list ([a (in-list static-attrs)]
               #:when (let ([s (symbol->string (car a))])
                        (and (not (string-prefix? s "tal:"))
                             (not (string-prefix? s "metal:"))
                             (not (on-event-lower? s)))))
      a))
  (define dyn-specs
    (if (string? attrs-attr)
        (for/list ([stmt (in-list (split-semicolon-statements attrs-attr))]
                   #:when #t
                   #:do [(define-values (aname expr) (parse-attribute-statement stmt))]
                   #:when (and aname
                               (let ([la (string-downcase aname)])
                                 (and (not (on-event-lower? la))
                                      (not (forbidden-key? la))))))
          (define la (string-downcase aname))
          (list (string->symbol la)
                la
                (compile-tales-expr expr)))
        '()))
  (cond
    [(null? dyn-specs)
     (for/list ([a (in-list base-attrs)])
       (static-attr->bytes (car a) (cadr a)))]
    [else
     ;; Build ordered slots: existing static attrs updated in-place, new dyn attrs appended.
     (define dyn-map (make-hasheq))
     (define dyn-order-rev '())
     (for ([sp (in-list dyn-specs)])
       (define sym (car sp))
       (unless (hash-has-key? dyn-map sym)
         (set! dyn-order-rev (cons sym dyn-order-rev)))
       ;; Later statement for same attr overrides earlier one
       (hash-set! dyn-map sym sp))
     (define seen-static (make-hasheq))
     (define ops-rev '())
     (define (make-dyn-attr-op sym name-str expr-fn default-bs)
       (define prefix-bs (string->bytes/utf-8 (string-append " " name-str "=\"")))
       (define bool-bs (string->bytes/utf-8 (string-append " " name-str)))
       (define url-attr? (if (memq sym URL-ATTR-SYMS) #t #f))
       (lambda (env out)
         (define-values (ex? val) (expr-fn env))
         (cond
           [(eq? val TALES-DEFAULT)
            (when (and default-bs (> (bytes-length default-bs) 0))
              (write-bytes default-bs out))]
           [(or (not ex?) (eq? val TALES-UNDEF) (eq? val 'null) (eq? val #f))
            (void)]
           [(eq? val #t)
            (write-bytes bool-bs out)]
           [else
            (define s (tales-val->string val))
            (write-bytes prefix-bs out)
            (if (and url-attr? (not (fast-safe-template-url? s)))
                (write-bytes #"#blocked" out)
                (write-html-escaped-str! s out))
            (write-bytes #"\"" out)])))
     (for ([a (in-list base-attrs)])
       (define sym (car a))
       (define default-bs (static-attr->bytes sym (cadr a)))
       (hash-set! seen-static sym #t)
       (define sp (hash-ref dyn-map sym #f))
       (if sp
           (set! ops-rev (cons (make-dyn-attr-op sym (cadr sp) (caddr sp) default-bs) ops-rev))
           (set! ops-rev (cons default-bs ops-rev))))
     (for ([sym (in-list (reverse dyn-order-rev))])
       (unless (hash-has-key? seen-static sym)
         (define sp (hash-ref dyn-map sym))
         (set! ops-rev (cons (make-dyn-attr-op sym (cadr sp) (caddr sp) #f) ops-rev))))
     (reverse ops-rev)]))

(define (compile-content-writer content-attr children raw-text? allow-scripts?)
  (cond
    [(string? content-attr)
     (define-values (mode expr) (parse-modifier-and-expr content-attr))
     (define expr-fn (compile-tales-expr expr))
     (define default-writer (ops->writer (compile-node-list children raw-text? allow-scripts?)))
     (cond
       [(eq? mode 'structure)
        (lambda (env out)
          (define-values (ex? val) (expr-fn env))
          (cond
            [(eq? val TALES-DEFAULT) (default-writer env out)]
            [(or (not ex?) (eq? val TALES-UNDEF) (eq? val 'null)) (void)]
            [else
             (write-string (sanitize-structure-html (tales-val->string val)
                                                    #:allow-scripts? allow-scripts?)
                           out)]))]
       [raw-text?
        (lambda (env out)
          (define-values (ex? val) (expr-fn env))
          (cond
            [(eq? val TALES-DEFAULT) (default-writer env out)]
            [(or (not ex?) (eq? val TALES-UNDEF) (eq? val 'null)) (void)]
            [else (write-string (tales-val->string val) out)]))]
       [else
        (lambda (env out)
          (define-values (ex? val) (expr-fn env))
          (cond
            [(eq? val TALES-DEFAULT) (default-writer env out)]
            [(or (not ex?) (eq? val TALES-UNDEF) (eq? val 'null)) (void)]
            [else (write-html-escaped-str! (tales-val->string val) out)]))])]
    [(pair? children)
     (compile-node-list children raw-text? allow-scripts?)]
    [else '()]))

(define (compile-after-repeat-ops tag-sym attrs children allow-scripts?)
  (define replace-attr (get-attr attrs 'tal:replace))
  (define attrs-attr (get-attr attrs 'tal:attributes))
  (define content-attr (get-attr attrs 'tal:content))
  (define omit-attr (get-attr attrs 'tal:omit-tag))
  (define tag-str (symbol->string tag-sym))
  (define void? (if (memq tag-sym VOID-ELEMENTS) #t #f))
  (define raw-text? (if (memq tag-sym '(style script)) #t #f))
  (define attr-ops (compile-attr-ops attrs attrs-attr))
  (define inner-ops-or-fn (compile-content-writer content-attr children raw-text? allow-scripts?))
  (define inner-ops (if (list? inner-ops-or-fn) inner-ops-or-fn (list inner-ops-or-fn)))

  (define elem-ops
    (cond
      [(eq? omit-attr #t) inner-ops]
      [(and (string? omit-attr) (string=? (string-trim omit-attr) "")) inner-ops]
      [(string? omit-attr)
       (define omit-fn (compile-tales-expr (string-trim omit-attr)))
       (define open-w (ops->writer (append (list (string->bytes/utf-8 (string-append "<" tag-str)))
                                           attr-ops
                                           (list #">"))))
       (define close-bs (if void? #"" (string->bytes/utf-8 (string-append "</" tag-str ">"))))
       (define body-w (ops->writer inner-ops))
       (list (lambda (env out)
               (define-values (_ex? v) (omit-fn env))
               (if (tales-truthy? v)
                   (body-w env out)
                   (begin
                     (open-w env out)
                     (unless void?
                       (body-w env out)
                       (write-bytes close-bs out))))))]
      [void?
       (append (list (string->bytes/utf-8 (string-append "<" tag-str)))
               attr-ops
               (list #">"))]
      [else
       (append (list (string->bytes/utf-8 (string-append "<" tag-str)))
               attr-ops
               (list #">")
               inner-ops
               (list (string->bytes/utf-8 (string-append "</" tag-str ">"))))]))

  (cond
    [(string? replace-attr)
     (define-values (mode expr) (parse-modifier-and-expr replace-attr))
     (define expr-fn (compile-tales-expr expr))
     (define fallback-w (ops->writer elem-ops))
     (list (lambda (env out)
             (define-values (ex? val) (expr-fn env))
             (cond
               [(eq? val TALES-DEFAULT) (fallback-w env out)]
               [(or (not ex?) (eq? val TALES-UNDEF) (eq? val 'null)) (void)]
               [(eq? mode 'structure)
                (write-string (sanitize-structure-html (tales-val->string val)
                                                       #:allow-scripts? allow-scripts?)
                              out)]
               [else
                (write-html-escaped-str! (tales-val->string val) out)])))]
    [else
     elem-ops]))

(define (compile-element-ops node allow-scripts?)
  (define-values (tag-sym attrs children) (normalize-sxml-elem node))
  (cond
    [(and (not allow-scripts?) (eq? tag-sym 'script)) '()]
    [else
     (define def-attr (get-attr attrs 'tal:define))
     (define cond-attr (get-attr attrs 'tal:condition))
     (define repeat-attr (get-attr attrs 'tal:repeat))

     (define def-specs
       (if (string? def-attr)
           (for/list ([stmt (in-list (split-semicolon-statements def-attr))]
                      #:when #t
                      #:do [(define-values (vname expr) (parse-define-statement stmt))]
                      #:when (and vname (not (forbidden-key? vname))))
             (cons (string->symbol vname) (compile-tales-expr expr)))
           '()))

     (define (wrap-define ops)
       (if (null? def-specs)
           ops
           (let ([inner-w (ops->writer ops)])
             (list (lambda (env out)
                     (define next-env
                       (for/fold ([e env]) ([sp (in-list def-specs)])
                         (define-values (_ex? val) ((cdr sp) e))
                         (if (eq? val TALES-DEFAULT)
                             e
                             (cons (cons (cons (car sp) val) (car e)) (cdr e)))))
                     (inner-w next-env out))))))

     (define (wrap-cond ops)
       (cond
         [(eq? cond-attr ATTR-MISSING) ops]
         [(eq? cond-attr #t) '()]
         [else
          (define cond-fn (compile-tales-expr cond-attr))
          (define inner-w (ops->writer ops))
          (list (lambda (env out)
                  (define-values (_ex? v) (cond-fn env))
                  (when (tales-truthy? v)
                    (inner-w env out))))]))

     (define body-ops
       (cond
         [(and (not (eq? repeat-attr ATTR-MISSING)) (string? repeat-attr))
          (define-values (loop-var seq-expr) (parse-repeat-statement repeat-attr))
          (cond
            [(or (not loop-var) (forbidden-key? loop-var)) '()]
            [else
             (define loop-sym (string->symbol loop-var))
             (define seq-fn (compile-tales-expr seq-expr))
             (define stripped-attrs
               (filter (lambda (a) (not (memq (car a) '(tal:define tal:condition tal:repeat))))
                       attrs))
             (define iter-w
               (ops->writer (compile-after-repeat-ops tag-sym stripped-attrs children allow-scripts?)))
             (define uses-rep? (or (node-uses-repeat? stripped-attrs) (node-uses-repeat? children)))
             (if uses-rep?
                 (list (lambda (env out)
                         (define-values (_ex? raw-seq) (seq-fn env))
                         (define items
                           (cond
                             [(list? raw-seq) raw-seq]
                             [(vector? raw-seq) (vector->list raw-seq)]
                             [else '()]))
                         (define total (length items))
                         (when (> total 0)
                           (define-values (_hr? prev-rep) (env-lookup-root env 'repeat "repeat"))
                           (define base-rep (if (hash? prev-rep) prev-rep (hasheq)))
                           (define bindings (car env))
                           (define root (cdr env))
                           (for ([item (in-list items)]
                                 [idx (in-naturals 0)])
                             (define rinfo
                               (hasheq 'index idx
                                       'number (+ idx 1)
                                       'even (even? idx)
                                       'odd (odd? idx)
                                       'start (= idx 0)
                                       'end (= idx (- total 1))
                                       'length total))
                             (define iter-env
                               (cons (cons (cons 'repeat (hash-set base-rep loop-sym rinfo))
                                           (cons (cons loop-sym item) bindings))
                                     root))
                             (iter-w iter-env out)))))
                 (list (lambda (env out)
                         (define-values (_ex? raw-seq) (seq-fn env))
                         (define bindings (car env))
                         (define root (cdr env))
                         (cond
                           [(list? raw-seq)
                            (for ([item (in-list raw-seq)])
                              (iter-w (cons (cons (cons loop-sym item) bindings) root) out))]
                           [(vector? raw-seq)
                            (for ([item (in-vector raw-seq)])
                              (iter-w (cons (cons (cons loop-sym item) bindings) root) out))]))))])]
         [(not (eq? repeat-attr ATTR-MISSING)) '()]
         [else
          (compile-after-repeat-ops tag-sym attrs children allow-scripts?)]))

     (wrap-define (wrap-cond body-ops))]))

(define (compile-node-ops node raw-text? allow-scripts?)
  (cond
    [(string? node)
     (list (string->bytes/utf-8 (if raw-text? node (escape-html-text node))))]
    [(or (eq? node #f) (null? node) (void? node)) '()]
    [(number? node) (list (string->bytes/utf-8 (number->string node)))]
    [(symbol? node) (list (string->bytes/utf-8 (escape-html-text (symbol->string node))))]
    [(not (pair? node)) (list (string->bytes/utf-8 (escape-html-text (format "~a" node))))]
    [(eq? (car node) '*TOP*) (compile-node-list (cdr node) #f allow-scripts?)]
    [(eq? (car node) '*DECL*) (list (string->bytes/utf-8 (sxml->html-string node)))]
    [(or (eq? (car node) '*COMMENT*) (eq? (car node) '*PI*)) '()]
    [(eq? (car node) '*RAW*)
     (if (pair? (cdr node))
         (list (string->bytes/utf-8 (let ([v (cadr node)]) (if (string? v) v (format "~a" v)))))
         '())]
    [(eq? (car node) '&) (list (string->bytes/utf-8 (sxml->html-string node)))]
    [(symbol? (car node)) (compile-element-ops node allow-scripts?)]
    [else (compile-node-list node raw-text? allow-scripts?)]))

(define (compile-node-list nodes raw-text? allow-scripts?)
  (append-map (lambda (n) (compile-node-ops n raw-text? allow-scripts?)) nodes))

(define (compile-tal-sxml->bytes-writer sxml #:allow-scripts? [allow-scripts? #f])
  (define writer (ops->writer (compile-node-ops sxml #f allow-scripts?)))
  (lambda (ctx out)
    (writer (cons '() ctx) out)))

(define (compile-tal-sxml->bytes sxml #:allow-scripts? [allow-scripts? #f])
  (define writer (compile-tal-sxml->bytes-writer sxml #:allow-scripts? allow-scripts?))
  (lambda (ctx)
    (define out (open-output-bytes))
    (writer ctx out)
    (get-output-bytes out)))

;; ---------------------------------------------------------------------------
;; Public Renderer Constructors & Native Compile-Time Macro
;; ---------------------------------------------------------------------------

(define (lookup-compiled-fallback compiled-map template-id)
  (define raw-name
    (cond
      [(string? template-id) template-id]
      [(symbol? template-id) (symbol->string template-id)]
      [else #f]))
  (and raw-name
       (or (hash-ref compiled-map raw-name #f)
           (let ([lc (string-downcase raw-name)])
             (and (not (string-suffix? lc ".html"))
                  (hash-ref compiled-map (string-append raw-name ".html") #f))))))

(define (make-tal-bytes-renderer templates-sxml
                                 [macros-map #f]
                                 #:slot-overrides [slot-overrides (hash)]
                                 #:inline-css [inline-css #f]
                                 #:nav-items [nav-items #f]
                                 #:nav-selector [nav-selector default-nav-selector]
                                 #:allow-scripts? [allow-scripts? #f])
  (define resolved-macros
    (or macros-map
        (for/hash ([(k v) (in-hash templates-sxml)])
          (define kstr (if (symbol? k) (symbol->string k) (format "~a" k)))
          (values kstr (extract-metal-macros-sxml v)))))
  (define norm-slots (normalize-static-slots slot-overrides allow-scripts?))
  (define inline-style-raw
    (and (string? inline-css)
         (list '*RAW* (sxml->html-string (list 'style inline-css)))))
  (define compiled-map
    (for/hash ([(k tmpl) (in-hash templates-sxml)])
      (define kstr (if (symbol? k) (symbol->string k) (format "~a" k)))
      (define local-macros
        (or (hash-ref resolved-macros k #f)
            (hash-ref resolved-macros kstr #f)
            (hash)))
      (define expanded
        (expand-metal-sxml tmpl local-macros resolved-macros norm-slots))
      (define folded
        (if (or inline-style-raw nav-items)
            (fold-static-shell-sxml expanded
                                    inline-style-raw
                                    nav-items
                                    #:nav-selector nav-selector)
            expanded))
      (values kstr (compile-tal-sxml->bytes folded #:allow-scripts? allow-scripts?))))
  (lambda (template-id ctx)
    (define renderer
      (or (hash-ref compiled-map template-id #f)
          (lookup-compiled-fallback compiled-map template-id)))
    (unless renderer
      (error 'make-tal-bytes-renderer "Unknown template id: ~a" template-id))
    (renderer ctx)))

(define (make-tal-string-renderer templates-sxml
                                  [macros-map #f]
                                  #:slot-overrides [slot-overrides (hash)]
                                  #:inline-css [inline-css #f]
                                  #:nav-items [nav-items #f]
                                  #:nav-selector [nav-selector default-nav-selector]
                                  #:allow-scripts? [allow-scripts? #f])
  (define bytes-renderer
    (make-tal-bytes-renderer templates-sxml
                             macros-map
                             #:slot-overrides slot-overrides
                             #:inline-css inline-css
                             #:nav-items nav-items
                             #:nav-selector nav-selector
                             #:allow-scripts? allow-scripts?))
  (lambda (template-id ctx)
    (bytes->string/utf-8 (bytes-renderer template-id ctx))))

(define-syntax (define-tal-bytes-renderer stx)
  (syntax-parse stx
    [(_ id:id arg ...)
     #'(define id (make-tal-bytes-renderer arg ...))]))
