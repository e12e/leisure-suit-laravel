#lang racket/base

;; Safe Zero-Dependency Zope Page Templates (TAL + METAL + TALES) Renderer.
;; Strictly #lang racket/base for identical Racket CS and RacketScript execution.

(require "strings.rkt"
         "tal-html-parse.rkt")

(provide
 extract-metal-macros-sxml
 expand-metal-sxml
 evaluate-tales
 evaluate-tales-with-presence
 render-tal-metal-sxml
 render-tal-metal-html)

;; ---------------------------------------------------------------------------
;; Sentinels & Security Constants
;; ---------------------------------------------------------------------------

(struct tales-sentinel (kind) #:transparent)

(define TALES-DEFAULT (tales-sentinel 'default))
(define TALES-UNDEF (tales-sentinel 'undef))
(define ATTR-MISSING (tales-sentinel 'attr-missing))

(define FORBIDDEN-PATH-KEYS
  '("__proto__" "constructor" "prototype"))

(define URL-ATTR-SYMS
  '(href src action formaction))

(define (forbidden-key? s)
  (if (member s FORBIDDEN-PATH-KEYS) #t #f))

(define (on-event-lower? lower-name)
  (define len (string-length lower-name))
  (and (>= len 2)
       (string=? (substring lower-name 0 2) "on")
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

(define (any->str v)
  (cond
    [(string? v) v]
    [(symbol? v) (symbol->string v)]
    [(number? v) (number->string v)]
    [(or (eq? v #f) (eq? v 'null) (null? v) (void? v)) ""]
    [(eq? v #t) "true"]
    [else (format "~a" v)]))

;; ---------------------------------------------------------------------------
;; Hash Compatibility Helpers (String & Symbol Keys, Mutable & Immutable)
;; ---------------------------------------------------------------------------

(define (hash->imm-equal-hash h)
  (cond
    [(not (hash? h)) (hash)]
    [else
     (define pairs (hash-map h cons))
     (define acc (hash))
     (define cur pairs)
     (run-iterative
      (lambda () (pair? cur))
      (lambda ()
        (let inner ([k 0])
          (when (and (< k 32) (pair? cur))
            (set! acc (hash-set acc (caar cur) (cdar cur)))
            (set! cur (cdr cur))
            (inner (+ k 1))))))
     acc]))

(define (lookup-hash-str-or-sym h key-str)
  (cond
    [(not (hash? h)) (values #f TALES-UNDEF)]
    [(hash-has-key? h key-str) (values #t (hash-ref h key-str))]
    [else
     (define sym (string->symbol key-str))
     (if (hash-has-key? h sym)
         (values #t (hash-ref h sym))
         (values #f TALES-UNDEF))]))

(define (scope-bind scope var-name val)
  (define sym (string->symbol var-name))
  (define base (hash-remove scope var-name))
  (if (eq? val TALES-UNDEF)
      (hash-remove base sym)
      (hash-set base sym val)))

;; ---------------------------------------------------------------------------
;; SXML Element Helpers
;; ---------------------------------------------------------------------------

(define SPECIAL-SXML-HEADS
  '(*TOP* *DECL* *COMMENT* *PI* *RAW* &))

(define (sxml-element? node)
  (and (pair? node)
       (symbol? (car node))
       (not (memq (car node) SPECIAL-SXML-HEADS))))

(define (normalize-attr-entry attr)
  (cond
    [(not (pair? attr)) #f]
    [(not (symbol? (car attr))) #f]
    [else
     (define lower-sym (string->symbol (str-downcase (symbol->string (car attr)))))
     (if (null? (cdr attr))
         (list lower-sym #t)
         (list lower-sym (cadr attr)))]))

(define (sxml-elem-parts elem)
  (define tag-sym (string->symbol (str-downcase (symbol->string (car elem)))))
  (define rest (cdr elem))
  (if (and (pair? rest) (pair? (car rest)) (eq? (caar rest) '@))
      (let ([norm-attrs
             (safe-filter (lambda (x) (if x #t #f))
                          (safe-map normalize-attr-entry (cdar rest)))])
        (values tag-sym norm-attrs (cdr rest)))
      (values tag-sym '() rest)))

(define (make-sxml-elem tag-sym attrs children)
  (if (null? attrs)
      (cons tag-sym children)
      (cons tag-sym (cons (cons '@ attrs) children))))

(define (get-elem-attr attrs attr-sym)
  (define hit
    (safe-ormap (lambda (a) (and (pair? a) (eq? (car a) attr-sym) a)) attrs))
  (cond
    [(not hit) ATTR-MISSING]
    [(null? (cdr hit)) #t]
    [else (cadr hit)]))

(define (set-elem-attr attrs attr-sym val)
  (define replaced? #f)
  (define updated
    (safe-map
     (lambda (a)
       (if (and (pair? a) (eq? (car a) attr-sym))
           (begin
             (set! replaced? #t)
             (list attr-sym val))
           a))
     attrs))
  (if replaced?
      updated
      (safe-append updated (list (list attr-sym val)))))

(define (remove-elem-attr attrs attr-sym)
  (safe-filter (lambda (a) (not (and (pair? a) (eq? (car a) attr-sym)))) attrs))

(define (strip-metal-attrs attrs)
  (safe-filter
   (lambda (a)
     (not (and (pair? a)
               (memq (car a)
                     '(metal:define-macro metal:use-macro metal:define-slot metal:fill-slot)))))
   attrs))

(define (strip-template-and-unsafe-attrs attrs)
  (safe-filter
   (lambda (a)
     (if (and (pair? a) (symbol? (car a)))
         (let ([s (str-downcase (symbol->string (car a)))])
           (and (not (str-prefix? s "tal:"))
                (not (str-prefix? s "metal:"))
                (not (on-event-lower? s))))
         #f))
   attrs))

;; ---------------------------------------------------------------------------
;; METAL Macro Extraction & Expansion
;; ---------------------------------------------------------------------------

(define (extract-metal-macros-sxml sxml-nodes)
  (define initial-nodes
    (cond
      [(and (pair? sxml-nodes) (eq? (car sxml-nodes) '*TOP*)) (cdr sxml-nodes)]
      [(sxml-element? sxml-nodes) (list sxml-nodes)]
      [(list? sxml-nodes) sxml-nodes]
      [else '()]))
  (define macros (hash))
  (define (visit-list nodes)
    (safe-for-each
     (lambda (node)
       (when (sxml-element? node)
         (define-values (tag-sym attrs children) (sxml-elem-parts node))
         (define macro-val (get-elem-attr attrs 'metal:define-macro))
         (when (string? macro-val)
           (define trimmed (str-trim macro-val))
           (unless (string=? trimmed "")
             (define cleaned-elem
               (make-sxml-elem tag-sym (remove-elem-attr attrs 'metal:define-macro) children))
             (set! macros (hash-set macros trimmed cleaned-elem))))
         (when (pair? children)
           (visit-list children))))
     nodes))
  (visit-list initial-nodes)
  macros)

(define (collect-fill-slots caller-elem)
  (define slots (hash))
  (define-values (_t _a root-children) (sxml-elem-parts caller-elem))
  (define (visit-list nodes)
    (safe-for-each
     (lambda (node)
       (when (sxml-element? node)
         (define-values (tag-sym attrs children) (sxml-elem-parts node))
         (define slot-val (get-elem-attr attrs 'metal:fill-slot))
         (if (and (string? slot-val) (not (string=? (str-trim slot-val) "")))
             (let ([cleaned-elem
                    (make-sxml-elem tag-sym (remove-elem-attr attrs 'metal:fill-slot) children)])
               (set! slots (hash-set slots (str-trim slot-val) cleaned-elem)))
             (when (pair? children)
               (visit-list children)))))
     nodes))
  (visit-list root-children)
  slots)

(define (list-take-prefix lst n)
  (define cur lst)
  (define acc '())
  (define i 0)
  (run-iterative
   (lambda () (and (< i n) (pair? cur)))
   (lambda ()
     (let inner ([k 0])
       (when (and (< k 32) (< i n) (pair? cur))
         (set! acc (cons (car cur) acc))
         (set! cur (cdr cur))
         (set! i (+ i 1))
         (inner (+ k 1))))))
  (safe-reverse acc))

(define (list-last lst)
  (define cur lst)
  (define last-val #f)
  (run-iterative
   (lambda () (pair? cur))
   (lambda ()
     (let inner ([k 0])
       (when (and (< k 64) (pair? cur))
         (set! last-val (car cur))
         (set! cur (cdr cur))
         (inner (+ k 1))))))
  last-val)

(define (resolve-macro-ref ref-expr local-macros templates-by-name)
  (define clean (str-trim (any->str ref-expr)))
  (cond
    [(string=? clean "") #f]
    [else
     (define parts (str-split-char clean #\/))
     (define n (safe-length parts))
     (define found #f)
     (when (and (>= n 3) (string=? (list-ref parts (- n 2)) "macros"))
       (define macro-name (list-ref parts (- n 1)))
       (define tmpl-key (str-join (list-take-prefix parts (- n 2)) "/"))
       (define-values (has-t? tmap) (lookup-hash-str-or-sym templates-by-name tmpl-key))
       (when (and has-t? (hash? tmap))
         (define-values (has-m? m) (lookup-hash-str-or-sym tmap macro-name))
         (when has-m? (set! found m)))
       (unless found
         (define base-name (list-last (str-split-char tmpl-key #\/)))
         (when (and (string? base-name) (not (string=? base-name "")))
           (define-values (has-b? bmap) (lookup-hash-str-or-sym templates-by-name base-name))
           (when (and has-b? (hash? bmap))
             (define-values (has-m? m) (lookup-hash-str-or-sym bmap macro-name))
             (when has-m? (set! found m))))))
     (cond
       [found found]
       [else
        (define short-name (list-last parts))
        (define-values (has-l? lm) (lookup-hash-str-or-sym local-macros short-name))
        (if has-l?
            lm
            (let ([tvals (if (hash? templates-by-name) (hash-map templates-by-name (lambda (_k v) v)) '())])
              (safe-ormap
               (lambda (tmap)
                 (and (hash? tmap)
                      (let-values ([(ok? m) (lookup-hash-str-or-sym tmap short-name)])
                        (and ok? m))))
               tvals)))])]))

(define (merge-string-hashes base overlay)
  (define acc (hash->imm-equal-hash base))
  (when (hash? overlay)
    (safe-for-each
     (lambda (kv)
       (define kstr (if (symbol? (car kv)) (symbol->string (car kv)) (car kv)))
       (set! acc (hash-set acc kstr (cdr kv))))
     (hash-map overlay cons)))
  acc)

(define (expand-metal-node-list nodes local-macros templates-by-name active-slots depth)
  (cond
    [(> depth 16) nodes]
    [else
     (define norm-slots (if (hash? active-slots) active-slots (hash)))
     (define out-rev '())
     (safe-for-each
      (lambda (node)
        (cond
          [(not (sxml-element? node))
           (set! out-rev (cons node out-rev))]
          [else
           (define-values (tag-sym attrs children) (sxml-elem-parts node))
           (define slot-def (get-elem-attr attrs 'metal:define-slot))
           (define slot-key (if (string? slot-def) (str-trim slot-def) ""))
           (define-values (has-slot? filled-slot)
             (if (not (string=? slot-key ""))
                 (lookup-hash-str-or-sym norm-slots slot-key)
                 (values #f #f)))
           (cond
             [has-slot?
              (define next-slots
                (hash-remove (hash-remove (hash->imm-equal-hash norm-slots) slot-key)
                             (string->symbol slot-key)))
              (define slot-nodes
                (if (and (pair? filled-slot) (eq? (car filled-slot) '*TOP*))
                    (cdr filled-slot)
                    (list filled-slot)))
              (define expanded
                (expand-metal-node-list slot-nodes
                                        local-macros
                                        templates-by-name
                                        next-slots
                                        (+ depth 1)))
              (safe-for-each (lambda (x) (set! out-rev (cons x out-rev))) expanded)]
             [else
              (define use-macro (get-elem-attr attrs 'metal:use-macro))
              (define target-macro
                (and (string? use-macro)
                     (resolve-macro-ref use-macro local-macros templates-by-name)))
              (cond
                [target-macro
                 (define caller-slots (collect-fill-slots node))
                 (define merged-slots (merge-string-hashes caller-slots norm-slots))
                 (define expanded
                   (expand-metal-node-list (list target-macro)
                                           local-macros
                                           templates-by-name
                                           merged-slots
                                           (+ depth 1)))
                 (safe-for-each (lambda (x) (set! out-rev (cons x out-rev))) expanded)]
                [else
                 (define clean-attrs (strip-metal-attrs attrs))
                 (define expanded-children
                   (if (pair? children)
                       (expand-metal-node-list children
                                               local-macros
                                               templates-by-name
                                               norm-slots
                                               depth)
                       '()))
                 (set! out-rev
                       (cons (make-sxml-elem tag-sym clean-attrs expanded-children)
                             out-rev))])])]))
      nodes)
     (safe-reverse out-rev)]))

(define (expand-metal-sxml nodes local-macros templates-by-name [active-slots (hash)] [depth 0])
  (define lm (if (hash? local-macros) local-macros (hash)))
  (define tb (if (hash? templates-by-name) templates-by-name (hash)))
  (cond
    [(and (pair? nodes) (eq? (car nodes) '*TOP*))
     (cons '*TOP* (expand-metal-node-list (cdr nodes) lm tb active-slots depth))]
    [(sxml-element? nodes)
     (define res (expand-metal-node-list (list nodes) lm tb active-slots depth))
     (if (and (pair? res) (null? (cdr res))) (car res) res)]
    [(list? nodes)
     (expand-metal-node-list nodes lm tb active-slots depth)]
    [else nodes]))

;; ---------------------------------------------------------------------------
;; Safe TALES Expression Evaluator
;; ---------------------------------------------------------------------------

(define (all-ascii-digits? s)
  (define len (string-length s))
  (and (> len 0)
       (let loop ([i 0])
         (cond
           [(>= i len) #t]
           [else
            (define c (char->integer (string-ref s i)))
            (if (and (>= c 48) (<= c 57))
                (loop (+ i 1))
                #f)]))))

(define (safe-list-ref lst idx)
  (define cur lst)
  (define i 0)
  (run-iterative
   (lambda () (and (< i idx) (pair? cur)))
   (lambda ()
     (let inner ([k 0])
       (when (and (< k 64) (< i idx) (pair? cur))
         (set! cur (cdr cur))
         (set! i (+ i 1))
         (inner (+ k 1))))))
  (car cur))

(define (resolve-path-segments path-str scope)
  (define raw-parts (str-split-char (str-trim (any->str path-str)) #\/))
  (define parts (safe-filter (lambda (p) (not (string=? p ""))) raw-parts))
  (cond
    [(null? parts) (values #f TALES-UNDEF)]
    [else
     (define cur scope)
     (define ok? #t)
     (let loop ([ps parts])
       (when (and ok? (pair? ps))
         (define seg (car ps))
         (cond
           [(or (forbidden-key? seg)
                (eq? cur 'null)
                (eq? cur TALES-UNDEF)
                (void? cur))
            (set! ok? #f)]
           [(list? cur)
            (cond
              [(string=? seg "length")
               (set! cur (safe-length cur))
               (loop (cdr ps))]
              [(all-ascii-digits? seg)
               (define idx (parse-lsl-number seg))
               (define n (safe-length cur))
               (if (and idx (integer? idx) (>= idx 0) (< idx n))
                   (begin
                     (set! cur (safe-list-ref cur idx))
                     (loop (cdr ps)))
                   (set! ok? #f))]
              [else (set! ok? #f)])]
           [(vector? cur)
            (cond
              [(string=? seg "length")
               (set! cur (vector-length cur))
               (loop (cdr ps))]
              [(all-ascii-digits? seg)
               (define idx (parse-lsl-number seg))
               (define n (vector-length cur))
               (if (and idx (integer? idx) (>= idx 0) (< idx n))
                   (begin
                     (set! cur (vector-ref cur idx))
                     (loop (cdr ps)))
                   (set! ok? #f))]
              [else (set! ok? #f)])]
           [(hash? cur)
            (define-values (found? next-val) (lookup-hash-str-or-sym cur seg))
            (if found?
                (begin
                  (set! cur next-val)
                  (loop (cdr ps)))
                (set! ok? #f))]
           [else (set! ok? #f)])))
     (if ok?
         (values #t cur)
         (values #f TALES-UNDEF))]))

(define (tales-var-char? ch)
  (define c (char->integer ch))
  (or (and (>= c 65) (<= c 90))
      (and (>= c 97) (<= c 122))
      (and (>= c 48) (<= c 57))
      (char=? ch #\_)
      (char=? ch #\.)
      (char=? ch #\/)
      (char=? ch #\-)))

(define (interpolate-tales-string tmpl scope)
  (define s (any->str tmpl))
  (define len (string-length s))
  (define i 0)
  (define seg-start 0)
  (define chunks '())
  (define (flush-seg! up-to)
    (when (> up-to seg-start)
      (set! chunks (cons (substring s seg-start up-to) chunks))))
  (run-iterative
   (lambda () (< i len))
   (lambda ()
     (define dollar (bounded-find-char s #\$ i len))
     (cond
       [(not dollar)
        (set! i len)]
       [(>= (+ dollar 1) len)
        (set! i len)]
       [(char=? (string-ref s (+ dollar 1)) #\$)
        (flush-seg! dollar)
        (set! chunks (cons "$" chunks))
        (set! seg-start (+ dollar 2))
        (set! i (+ dollar 2))]
       [(char=? (string-ref s (+ dollar 1)) #\{)
        (define close-b (bounded-find-char s #\} (+ dollar 2) len))
        (cond
          [(and close-b (> close-b (+ dollar 2)))
           (define path-expr (str-trim (substring s (+ dollar 2) close-b)))
           (define-values (exists? val) (resolve-path-segments path-expr scope))
           (define subst
             (if (and exists? (not (eq? val 'null)) (not (eq? val TALES-UNDEF)))
                 (tales-val->string val)
                 ""))
           (flush-seg! dollar)
           (set! chunks (cons subst chunks))
           (set! seg-start (+ close-b 1))
           (set! i (+ close-b 1))]
          [else
           (set! i (+ dollar 1))])]
       [(tales-var-char? (string-ref s (+ dollar 1)))
        (define end-p
          (let loop ([j (+ dollar 1)])
            (if (and (< j len) (tales-var-char? (string-ref s j)))
                (loop (+ j 1))
                j)))
        (define path-expr (substring s (+ dollar 1) end-p))
        (define-values (exists? val) (resolve-path-segments path-expr scope))
        (define subst
          (if (and exists? (not (eq? val 'null)) (not (eq? val TALES-UNDEF)))
              (tales-val->string val)
              ""))
        (flush-seg! dollar)
        (set! chunks (cons subst chunks))
        (set! seg-start end-p)
        (set! i end-p)]
       [else
        (set! i (+ dollar 1))])))
  (flush-seg! len)
  (if (null? chunks)
      s
      (safe-string-append (safe-reverse chunks))))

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

(define (split-tales-alternatives raw-expr)
  (define s raw-expr)
  (define len (string-length s))
  (define i 0)
  (define start 0)
  (define quote-ch #f)
  (define parts-rev '())
  (run-iterative
   (lambda () (< i len))
   (lambda ()
     (let inner ([k 0])
       (when (and (< k 64) (< i len))
         (define ch (string-ref s i))
         (cond
           [quote-ch
            (when (char=? ch quote-ch) (set! quote-ch #f))]
           [(or (char=? ch #\') (char=? ch #\"))
            (set! quote-ch ch)]
           [(char=? ch #\|)
            (define piece (str-trim (substring s start i)))
            (unless (string=? piece "")
              (set! parts-rev (cons piece parts-rev)))
            (set! start (+ i 1))])
         (set! i (+ i 1))
         (inner (+ k 1))))))
  (define tail (str-trim (substring s start len)))
  (unless (string=? tail "")
    (set! parts-rev (cons tail parts-rev)))
  (safe-reverse parts-rev))

(define (evaluate-single-tales-expr raw-expr scope)
  (define expr (str-trim (any->str raw-expr)))
  (define len (string-length expr))
  (cond
    [(string=? expr "") (values #f TALES-UNDEF)]
    [(string=? expr "nothing") (values #t 'null)]
    [(string=? expr "default") (values #t TALES-DEFAULT)]
    [(string=? expr "true") (values #t #t)]
    [(string=? expr "false") (values #t #f)]
    [(parse-lsl-number expr)
     => (lambda (num) (values #t num))]
    [(and (>= len 2)
          (or (and (char=? (string-ref expr 0) #\')
                   (char=? (string-ref expr (- len 1)) #\'))
              (and (char=? (string-ref expr 0) #\")
                   (char=? (string-ref expr (- len 1)) #\"))))
     (values #t (substring expr 1 (- len 1)))]
    [(str-prefix? expr "string:")
     (values #t (interpolate-tales-string (substring expr 7) scope))]
    [(str-prefix? expr "not:")
     (define-values (_ex inner-val) (evaluate-tales-with-presence (substring expr 4) scope))
     (values #t (not (tales-truthy? inner-val)))]
    [(str-prefix? expr "exists:")
     (define path (str-trim (substring expr 7)))
     (define-values (ex? val) (resolve-path-segments path scope))
     (values #t (and ex? (not (eq? val TALES-UNDEF))))]
    [(str-prefix? expr "path:")
     (resolve-path-segments (str-trim (substring expr 5)) scope)]
    [else
     (define lower (str-downcase expr))
     (when (or (str-prefix? lower "python:")
               (str-prefix? lower "nocall:")
               (str-prefix? lower "js:"))
       (error 'evaluate-tales "Unsupported or unsafe TALES prefix in expression: ~a" expr))
     (resolve-path-segments expr scope)]))

(define (tales-alt-present? exists? val)
  (and exists?
       (not (eq? val TALES-UNDEF))
       (not (eq? val 'null))
       (not (eq? val #f))
       (not (equal? val ""))))

(define (evaluate-tales-with-presence raw-expr scope)
  (define alts (split-tales-alternatives (str-trim (any->str raw-expr))))
  (cond
    [(null? alts) (values #f TALES-UNDEF)]
    [(null? (cdr alts))
     (evaluate-single-tales-expr (car alts) scope)]
    [else
     (let loop ([cur alts] [last-ex? #f] [last-val TALES-UNDEF])
       (cond
         [(null? cur) (values last-ex? last-val)]
         [else
          (define-values (ex? val) (evaluate-single-tales-expr (car cur) scope))
          (if (tales-alt-present? ex? val)
              (values ex? val)
              (loop (cdr cur) ex? val))]))]))

(define (evaluate-tales raw-expr [scope (hasheq)])
  (define-values (_ex? val) (evaluate-tales-with-presence raw-expr scope))
  (if (eq? val TALES-UNDEF) #f val))

;; ---------------------------------------------------------------------------
;; TAL Statement & Modifier Parsers
;; ---------------------------------------------------------------------------

(define (split-semicolon-statements raw)
  (define s (any->str raw))
  (define len (string-length s))
  (define i 0)
  (define cur-chunks '())
  (define seg-start 0)
  (define out-rev '())
  (define (flush-part!)
    (when (> i seg-start)
      (set! cur-chunks (cons (substring s seg-start i) cur-chunks)))
    (define joined (str-trim (safe-string-append (safe-reverse cur-chunks))))
    (set! cur-chunks '())
    (unless (string=? joined "")
      (set! out-rev (cons joined out-rev))))
  (run-iterative
   (lambda () (< i len))
   (lambda ()
     (let inner ([k 0])
       (when (and (< k 64) (< i len))
         (cond
           [(and (char=? (string-ref s i) #\;)
                 (< (+ i 1) len)
                 (char=? (string-ref s (+ i 1)) #\;))
            (when (> i seg-start)
              (set! cur-chunks (cons (substring s seg-start i) cur-chunks)))
            (set! cur-chunks (cons ";" cur-chunks))
            (set! i (+ i 2))
            (set! seg-start i)]
           [(char=? (string-ref s i) #\;)
            (flush-part!)
            (set! i (+ i 1))
            (set! seg-start i)]
           [else
            (set! i (+ i 1))])
         (inner (+ k 1))))))
  (flush-part!)
  (safe-reverse out-rev))

(define (ident-start-char? ch)
  (define c (char->integer ch))
  (or (and (>= c 65) (<= c 90))
      (and (>= c 97) (<= c 122))
      (= c 95)))

(define (ident-rest-char? ch)
  (define c (char->integer ch))
  (or (ident-start-char? ch)
      (and (>= c 48) (<= c 57))
      (= c 45)))

(define (attr-name-start-char? ch)
  (or (ident-start-char? ch)
      (char=? ch #\:)
      (char=? ch #\@)
      (char=? ch #\-)))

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
      [(and (str-prefix? stmt "local")
            (> len 5)
            (char-whitespace? (string-ref stmt 5)))
       (skip-ws-idx stmt 5 len)]
      [(and (str-prefix? stmt "global")
            (> len 6)
            (char-whitespace? (string-ref stmt 6)))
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
  (define stmt (str-trim (any->str raw)))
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
  (define trimmed (str-trim (any->str raw)))
  (define lower (str-downcase trimmed))
  (define len (string-length trimmed))
  (cond
    [(and (str-prefix? lower "structure")
          (> len 9)
          (char-whitespace? (string-ref trimmed 9)))
     (values 'structure (substring trimmed (skip-ws-idx trimmed 9 len)))]
    [(and (str-prefix? lower "text")
          (> len 4)
          (char-whitespace? (string-ref trimmed 4)))
     (values 'text (substring trimmed (skip-ws-idx trimmed 4 len)))]
    [else
     (values 'text trimmed)]))

;; ---------------------------------------------------------------------------
;; TAL Evaluation Pass
;; ---------------------------------------------------------------------------

(define (evaluate-tal-element node scope allow-scripts?)
  (define-values (tag-sym attrs children) (sxml-elem-parts node))
  (cond
    [(and (not allow-scripts?) (eq? tag-sym 'script))
     '()]
    [else
     (define local-scope scope)

     ;; 1. tal:define
     (define def-attr (get-elem-attr attrs 'tal:define))
     (when (string? def-attr)
       (safe-for-each
        (lambda (stmt)
          (define-values (var-name expr) (parse-define-statement stmt))
          (when (and var-name (not (forbidden-key? var-name)))
            (define-values (_ex? val) (evaluate-tales-with-presence expr local-scope))
            (unless (eq? val TALES-DEFAULT)
              (set! local-scope (scope-bind local-scope var-name val)))))
        (split-semicolon-statements def-attr)))

     ;; 2. tal:condition
     (define cond-attr (get-elem-attr attrs 'tal:condition))
     (define cond-ok?
       (cond
         [(eq? cond-attr ATTR-MISSING) #t]
         [(eq? cond-attr #t) #f]
         [else
          (define-values (_ex? cond-val) (evaluate-tales-with-presence cond-attr local-scope))
          (tales-truthy? cond-val)]))

     (cond
       [(not cond-ok?) '()]
       [else
        ;; 3. tal:repeat
        (define repeat-attr (get-elem-attr attrs 'tal:repeat))
        (cond
          [(and (not (eq? repeat-attr ATTR-MISSING)) (string? repeat-attr))
           (define-values (loop-var seq-expr) (parse-repeat-statement repeat-attr))
           (cond
             [(or (not loop-var) (forbidden-key? loop-var)) '()]
             [else
              (define-values (_ex? raw-seq) (evaluate-tales-with-presence seq-expr local-scope))
              (define items
                (cond
                  [(list? raw-seq) raw-seq]
                  [(vector? raw-seq) (vector->list raw-seq)]
                  [else '()]))
              (define total (safe-length items))
              (cond
                [(= total 0) '()]
                [else
                 (define stripped-attrs
                   (remove-elem-attr
                    (remove-elem-attr
                     (remove-elem-attr attrs 'tal:define)
                     'tal:condition)
                    'tal:repeat))
                 (define loop-sym (string->symbol loop-var))
                 (define-values (_has-r? prev-repeat) (lookup-hash-str-or-sym local-scope "repeat"))
                 (define base-repeat (if (hash? prev-repeat) (hash->imm-equal-hash prev-repeat) (hash)))
                 (define cur items)
                 (define idx 0)
                 (define out-rev '())
                 (run-iterative
                  (lambda () (pair? cur))
                  (lambda ()
                    (let inner ([k 0])
                      (when (and (< k 32) (pair? cur))
                        (define item (car cur))
                        (define repeat-info
                          (hasheq 'index idx
                                  'number (+ idx 1)
                                  'even (even? idx)
                                  'odd (odd? idx)
                                  'start (= idx 0)
                                  'end (= idx (- total 1))
                                  'length total))
                        (define next-repeat (hash-set base-repeat loop-sym repeat-info))
                        (define iter-scope
                          (scope-bind (scope-bind local-scope loop-var item)
                                      "repeat"
                                      next-repeat))
                        (define res
                          (evaluate-tal-after-repeat tag-sym stripped-attrs children iter-scope allow-scripts?))
                        (safe-for-each (lambda (x) (set! out-rev (cons x out-rev))) res)
                        (set! cur (cdr cur))
                        (set! idx (+ idx 1))
                        (inner (+ k 1))))))
                 (safe-reverse out-rev)])])]
          [(not (eq? repeat-attr ATTR-MISSING)) '()]
          [else
           (evaluate-tal-after-repeat tag-sym attrs children local-scope allow-scripts?)])])]))

(define (evaluate-tal-after-repeat tag-sym attrs children local-scope allow-scripts?)
  ;; 4. tal:replace
  (define replace-attr (get-elem-attr attrs 'tal:replace))
  (define replace-res #f)
  (when (string? replace-attr)
    (define-values (mode expr) (parse-modifier-and-expr replace-attr))
    (define-values (ex? val) (evaluate-tales-with-presence expr local-scope))
    (cond
      [(eq? val TALES-DEFAULT) (void)]
      [(or (not ex?) (eq? val TALES-UNDEF) (eq? val 'null))
       (set! replace-res '())]
      [(eq? mode 'structure)
       (set! replace-res
             (list (list '*RAW* (sanitize-structure-html (tales-val->string val)
                                                         #:allow-scripts? allow-scripts?))))]
      [else
       (set! replace-res (list (tales-val->string val)))]))

  (cond
    [replace-res replace-res]
    [else
     (define cur-attrs attrs)

     ;; 5. tal:attributes
     (define attrs-attr (get-elem-attr cur-attrs 'tal:attributes))
     (when (string? attrs-attr)
       (safe-for-each
        (lambda (stmt)
          (define-values (attr-name expr) (parse-attribute-statement stmt))
          (when attr-name
            (define lower-attr (str-downcase attr-name))
            (unless (or (on-event-lower? lower-attr) (forbidden-key? lower-attr))
              (define attr-sym (string->symbol lower-attr))
              (define-values (ex? val) (evaluate-tales-with-presence expr local-scope))
              (cond
                [(eq? val TALES-DEFAULT) (void)]
                [(or (not ex?) (eq? val TALES-UNDEF) (eq? val 'null) (eq? val #f))
                 (set! cur-attrs (remove-elem-attr cur-attrs attr-sym))]
                [(eq? val #t)
                 (set! cur-attrs (set-elem-attr cur-attrs attr-sym #t))]
                [else
                 (define str-val (tales-val->string val))
                 (if (and (memq attr-sym URL-ATTR-SYMS) (not (is-safe-template-url? str-val)))
                     (set! cur-attrs (set-elem-attr cur-attrs attr-sym "#blocked"))
                     (set! cur-attrs (set-elem-attr cur-attrs attr-sym str-val)))]))))
        (split-semicolon-statements attrs-attr)))

     ;; 6. tal:content
     (define content-attr (get-elem-attr cur-attrs 'tal:content))
     (define next-children
       (cond
         [(string? content-attr)
          (define-values (mode expr) (parse-modifier-and-expr content-attr))
          (define-values (ex? val) (evaluate-tales-with-presence expr local-scope))
          (cond
            [(eq? val TALES-DEFAULT)
             (evaluate-tal-nodes children local-scope allow-scripts?)]
            [(or (not ex?) (eq? val TALES-UNDEF) (eq? val 'null))
             '()]
            [(eq? mode 'structure)
             (list (list '*RAW* (sanitize-structure-html (tales-val->string val)
                                                         #:allow-scripts? allow-scripts?)))]
            [else
             (list (tales-val->string val))])]
         [(pair? children)
          (evaluate-tal-nodes children local-scope allow-scripts?)]
         [else '()]))

     ;; 7. tal:omit-tag
     (define omit-attr (get-elem-attr cur-attrs 'tal:omit-tag))
     (define final-attrs (strip-template-and-unsafe-attrs cur-attrs))
     (define omit?
       (cond
         [(eq? omit-attr ATTR-MISSING) #f]
         [(eq? omit-attr #t) #t]
         [(string? omit-attr)
          (define trimmed (str-trim omit-attr))
          (if (string=? trimmed "")
              #t
              (let-values ([(_ex? v) (evaluate-tales-with-presence trimmed local-scope)])
                (tales-truthy? v)))]
         [else #f]))
     (if omit?
         next-children
         (list (make-sxml-elem tag-sym final-attrs next-children)))]))

(define (evaluate-tal-nodes nodes scope allow-scripts?)
  (define cur nodes)
  (define out-rev '())
  (run-iterative
   (lambda () (pair? cur))
   (lambda ()
     (let inner ([k 0])
       (when (and (< k 32) (pair? cur))
         (define node (car cur))
         (if (sxml-element? node)
             (let ([res (evaluate-tal-element node scope allow-scripts?)])
               (safe-for-each (lambda (x) (set! out-rev (cons x out-rev))) res))
             (set! out-rev (cons node out-rev)))
         (set! cur (cdr cur))
         (inner (+ k 1))))))
  (safe-reverse out-rev))

;; ---------------------------------------------------------------------------
;; Public Rendering Entrypoints
;; ---------------------------------------------------------------------------

(define (normalize-templates-sxml templates-sxml)
  (define acc (hash))
  (when (hash? templates-sxml)
    (safe-for-each
     (lambda (kv)
       (define kstr (if (symbol? (car kv)) (symbol->string (car kv)) (any->str (car kv))))
       (define v (cdr kv))
       (define macros
         (cond
           [(hash? v) v]
           [(pair? v) (extract-metal-macros-sxml v)]
           [else (hash)]))
       (set! acc (hash-set acc kstr macros)))
     (hash-map templates-sxml cons)))
  acc)

(define (normalize-slot-overrides slot-overrides allow-scripts?)
  (define acc (hash))
  (when (hash? slot-overrides)
    (safe-for-each
     (lambda (kv)
       (define raw-k (car kv))
       (define kstr (str-downcase (str-trim (if (symbol? raw-k) (symbol->string raw-k) (any->str raw-k)))))
       (define v (cdr kv))
       (unless (string=? kstr "")
         (define slot-sxml
           (cond
             [(string? v)
              (define clean-html (sanitize-structure-html v #:allow-scripts? allow-scripts?))
              (parse-html->sxml clean-html #:allow-scripts? allow-scripts?)]
             [(pair? v) v]
             [else #f]))
         (when slot-sxml
           (set! acc (hash-set acc kstr slot-sxml)))))
     (hash-map slot-overrides cons)))
  acc)

(define (build-root-scope context)
  (define base (hash->imm-equal-hash context))
  (scope-bind (scope-bind base "nothing" 'null) "default" TALES-DEFAULT))

(define (render-tal-metal-sxml sxml
                               [context (hasheq)]
                               #:templates-sxml [templates-sxml (hasheq)]
                               #:slot-overrides [slot-overrides (hash)]
                               #:allow-scripts? [allow-scripts? #f])
  (define templates-by-name (normalize-templates-sxml templates-sxml))
  (define local-macros (extract-metal-macros-sxml sxml))
  (define seeded-slots (normalize-slot-overrides slot-overrides allow-scripts?))
  (define root-scope (build-root-scope context))
  (cond
    [(and (pair? sxml) (eq? (car sxml) '*TOP*))
     (define expanded
       (expand-metal-node-list (cdr sxml) local-macros templates-by-name seeded-slots 0))
     (cons '*TOP* (evaluate-tal-nodes expanded root-scope allow-scripts?))]
    [(sxml-element? sxml)
     (define expanded
       (expand-metal-node-list (list sxml) local-macros templates-by-name seeded-slots 0))
     (define res (evaluate-tal-nodes expanded root-scope allow-scripts?))
     (if (and (pair? res) (null? (cdr res))) (car res) res)]
    [(list? sxml)
     (define expanded
       (expand-metal-node-list sxml local-macros templates-by-name seeded-slots 0))
     (evaluate-tal-nodes expanded root-scope allow-scripts?)]
    [else sxml]))

(define (render-tal-metal-html html
                               [context (hasheq)]
                               #:templates-html [templates-html (hash)]
                               #:templates-sxml [templates-sxml (hasheq)]
                               #:slot-overrides [slot-overrides (hash)]
                               #:allow-scripts? [allow-scripts? #f])
  (define merged-templates
    (let ([acc (if (hash? templates-sxml) (hash->imm-equal-hash templates-sxml) (hash))])
      (when (hash? templates-html)
        (safe-for-each
         (lambda (kv)
           (define kstr (if (symbol? (car kv)) (symbol->string (car kv)) (any->str (car kv))))
           (define v (cdr kv))
           (when (and (string? v) (not (string=? v "")))
             (define parsed (parse-html->sxml v #:allow-scripts? allow-scripts?))
             (set! acc (hash-set acc kstr (extract-metal-macros-sxml parsed)))))
         (hash-map templates-html cons)))
      acc))
  (define parsed-main (parse-html->sxml html #:allow-scripts? allow-scripts?))
  (define rendered
    (render-tal-metal-sxml parsed-main
                           context
                           #:templates-sxml merged-templates
                           #:slot-overrides slot-overrides
                           #:allow-scripts? allow-scripts?))
  (sxml->html-string rendered))
