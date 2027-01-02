#lang racket/base

;; Compile-time Zope TAL/METAL HTML5 -> canonical SXML loader and #lang lsl/tal reader.
;; Uses html-parsing ONLY inside compile-time submodules / for-syntax so Phase 0
;; expands into pure quoted SXML literals with zero runtime dependency on
;; html-parsing or racket/file.

(module parse-impl racket/base
  (require html-parsing)

  (provide parse-tal-html-string->sxml
           normalize-tal-sxml)

  (define html5-container-tags
    '("article" "aside" "section" "main" "nav" "header" "footer"
      "figure" "figcaption" "address" "dialog" "search"
      "tal:block" "metal:block"))

  (define raw-text-tags
    '("script" "style" "textarea" "title"))

  (define (ascii-alpha? ch)
    (or (and (char>=? ch #\a) (char<=? ch #\z))
        (and (char>=? ch #\A) (char<=? ch #\Z))))

  (define (ascii-digit? ch)
    (and (char>=? ch #\0) (char<=? ch #\9)))

  (define (name-char? ch)
    (or (ascii-alpha? ch)
        (ascii-digit? ch)
        (eqv? ch #\-)
        (eqv? ch #\_)
        (eqv? ch #\:)))

  (define (ws-char? ch)
    (or (eqv? ch #\space)
        (eqv? ch #\newline)
        (eqv? ch #\return)
        (eqv? ch #\tab)))

  (define (string-index-char s ch start)
    (define n (string-length s))
    (let loop ([i start])
      (cond
        [(>= i n) #f]
        [(eqv? (string-ref s i) ch) i]
        [else (loop (+ i 1))])))

  (define (string-find-substr s sub start)
    (define n (string-length s))
    (define m (string-length sub))
    (if (= m 0)
        start
        (let ([limit (- n m)])
          (let loop ([i start])
            (cond
              [(> i limit) #f]
              [(let match ([j 0])
                 (cond
                   [(= j m) #t]
                   [(eqv? (string-ref s (+ i j)) (string-ref sub j))
                    (match (+ j 1))]
                   [else #f]))
               i]
              [else (loop (+ i 1))])))))

  (define (find-closing-raw-tag s tag-name start)
    (define n (string-length s))
    (define m (string-length tag-name))
    (let loop ([i start])
      (define lt (string-index-char s #\< i))
      (cond
        [(not lt) n]
        [(and (< (+ lt 2 m) n)
              (eqv? (string-ref s (+ lt 1)) #\/)
              (string-ci=? (substring s (+ lt 2) (+ lt 2 m)) tag-name)
              (let ([after (string-ref s (+ lt 2 m))])
                (or (ws-char? after) (eqv? after #\>))))
         lt]
        [else (loop (+ lt 1))])))

  (define (rewrite-qname raw)
    (define lc (string-downcase raw))
    (define colon (string-index-char lc #\: 0))
    (if (and colon (> colon 0) (< colon (- (string-length lc) 1)))
        (let ([ns (substring lc 0 colon)]
              [local (substring lc (+ colon 1))])
          (if (or (string=? ns "xml") (string=? ns "xmlns"))
              lc
              (string-append "xml:lslns--" ns "--" local)))
        lc))

  (define (scan-name s start)
    (define n (string-length s))
    (let loop ([i start])
      (if (and (< i n) (name-char? (string-ref s i)))
          (loop (+ i 1))
          i)))

  ;; Preserves XML/TAL/METAL namespace prefixes (since html-parsing strips non-xml
  ;; prefixes) and shields HTML5 sectioning containers from html-parsing's HTML4
  ;; <p> parent-constraint auto-closing.
  (define (preprocess-html-for-xexp html-str)
    (define n (string-length html-str))
    (define out (open-output-string))
    (let loop ([i 0])
      (when (< i n)
        (define lt (string-index-char html-str #\< i))
        (cond
          [(not lt)
           (display (substring html-str i n) out)]
          [else
           (when (> lt i)
             (display (substring html-str i lt) out))
           (cond
             [(>= (+ lt 1) n)
              (write-char #\< out)]
             ;; Comment: <!-- ... -->
             [(and (<= (+ lt 4) n)
                   (string=? (substring html-str lt (+ lt 4)) "<!--"))
              (define end-comment (string-find-substr html-str "-->" (+ lt 4)))
              (define next-i (if end-comment (+ end-comment 3) n))
              (display (substring html-str lt next-i) out)
              (loop next-i)]
             ;; Declaration or PI: <!...> or <?...>
             [(or (eqv? (string-ref html-str (+ lt 1)) #\!)
                  (eqv? (string-ref html-str (+ lt 1)) #\?))
              (define gt (string-index-char html-str #\> (+ lt 2)))
              (define next-i (if gt (+ gt 1) n))
              (display (substring html-str lt next-i) out)
              (loop next-i)]
             ;; End tag: </name ...>
             [(and (< (+ lt 2) n)
                   (eqv? (string-ref html-str (+ lt 1)) #\/)
                   (ascii-alpha? (string-ref html-str (+ lt 2))))
              (define name-end (scan-name html-str (+ lt 2)))
              (define raw-name (substring html-str (+ lt 2) name-end))
              (define lc-name (string-downcase raw-name))
              (display "</" out)
              (if (member lc-name html5-container-tags)
                  (display "div" out)
                  (display (rewrite-qname raw-name) out))
              (let end-scan ([j name-end])
                (cond
                  [(>= j n) (loop n)]
                  [(eqv? (string-ref html-str j) #\>)
                   (write-char #\> out)
                   (loop (+ j 1))]
                  [else
                   (write-char (string-ref html-str j) out)
                   (end-scan (+ j 1))]))]
             ;; Start tag: <name ...>
             [(ascii-alpha? (string-ref html-str (+ lt 1)))
              (define name-end (scan-name html-str (+ lt 1)))
              (define raw-name (substring html-str (+ lt 1) name-end))
              (define lc-name (string-downcase raw-name))
              (define container? (member lc-name html5-container-tags))
              (define raw-text? (member lc-name raw-text-tags))
              (write-char #\< out)
              (if container?
                  (begin
                    (display "div xml:lsl-orig-tag=\"" out)
                    (display lc-name out)
                    (write-char #\" out))
                  (display (rewrite-qname raw-name) out))
              (let attr-scan ([j name-end] [last-slash? #f])
                (cond
                  [(>= j n) (loop n)]
                  [(eqv? (string-ref html-str j) #\>)
                   (let ([after-gt (+ j 1)])
                     (write-char #\> out)
                     (if (and raw-text? (not last-slash?))
                         (let ([raw-end (find-closing-raw-tag html-str lc-name after-gt)])
                           (display (substring html-str after-gt raw-end) out)
                           (loop raw-end))
                         (loop after-gt)))]
                  [(ws-char? (string-ref html-str j))
                   (write-char (string-ref html-str j) out)
                   (attr-scan (+ j 1) last-slash?)]
                  [(eqv? (string-ref html-str j) #\/)
                   (write-char #\/ out)
                   (attr-scan (+ j 1) #t)]
                  [(ascii-alpha? (string-ref html-str j))
                   (define a-end (scan-name html-str j))
                   (define raw-attr (substring html-str j a-end))
                   (display (rewrite-qname raw-attr) out)
                   ;; Check optional = value
                   (define k
                     (let skip-ws ([p a-end])
                       (if (and (< p n) (ws-char? (string-ref html-str p)))
                           (begin (write-char (string-ref html-str p) out)
                                  (skip-ws (+ p 1)))
                           p)))
                   (if (and (< k n) (eqv? (string-ref html-str k) #\=))
                       (let ([vstart
                              (begin
                                (write-char #\= out)
                                (let skip-ws2 ([p (+ k 1)])
                                  (if (and (< p n) (ws-char? (string-ref html-str p)))
                                      (begin (write-char (string-ref html-str p) out)
                                             (skip-ws2 (+ p 1)))
                                      p)))])
                         (cond
                           [(>= vstart n) (loop n)]
                           [(or (eqv? (string-ref html-str vstart) #\")
                                (eqv? (string-ref html-str vstart) #\'))
                            (let* ([qch (string-ref html-str vstart)]
                                   [qend (begin
                                           (write-char qch out)
                                           (string-index-char html-str qch (+ vstart 1)))]
                                   [next-p (if qend (+ qend 1) n)])
                              (display (substring html-str (+ vstart 1) next-p) out)
                              (attr-scan next-p #f))]
                           [else
                            (let unq ([p vstart])
                              (if (and (< p n)
                                       (not (ws-char? (string-ref html-str p)))
                                       (not (eqv? (string-ref html-str p) #\>)))
                                  (begin (write-char (string-ref html-str p) out)
                                         (unq (+ p 1)))
                                  (attr-scan p #f)))]))
                       (attr-scan k #f))]
                  [(or (eqv? (string-ref html-str j) #\")
                       (eqv? (string-ref html-str j) #\'))
                   (let* ([qch (string-ref html-str j)]
                          [qend (begin
                                  (write-char qch out)
                                  (string-index-char html-str qch (+ j 1)))]
                          [next-p (if qend (+ qend 1) n)])
                     (display (substring html-str (+ j 1) next-p) out)
                     (attr-scan next-p #f))]
                  [else
                   (write-char (string-ref html-str j) out)
                   (attr-scan (+ j 1) #f)]))]
             [else
              (write-char #\< out)
              (loop (+ lt 1))])])))
    (get-output-string out))

  (define (restore-symbol sym)
    (define lc (string-downcase (symbol->string sym)))
    (if (and (>= (string-length lc) 11)
             (string=? (substring lc 0 11) "xml:lslns--"))
        (let* ([rest (substring lc 11)]
               [sep (string-find-substr rest "--" 0)])
          (if sep
              (string->symbol
               (string-append (substring rest 0 sep)
                              ":"
                              (substring rest (+ sep 2))))
              (string->symbol lc)))
        (string->symbol lc)))

  (define (normalize-attrs raw-attrs)
    (let loop ([rest raw-attrs] [orig-tag #f] [acc '()])
      (if (null? rest)
          (values orig-tag (reverse acc))
          (let ([entry (car rest)])
            (if (and (pair? entry) (symbol? (car entry)))
                (let* ([raw-sym (car entry)]
                       [lc-name (string-downcase (symbol->string raw-sym))])
                  (cond
                    [(string=? lc-name "xml:lsl-orig-tag")
                     (let ([ot (and (pair? (cdr entry))
                                    (string? (cadr entry))
                                    (string-downcase (cadr entry)))])
                       (loop (cdr rest) (or ot orig-tag) acc))]
                    [(null? (cdr entry))
                     (loop (cdr rest) orig-tag
                           (cons (list (restore-symbol raw-sym) #t) acc))]
                    [else
                     (let* ([val (cadr entry)]
                            [norm-val
                             (cond
                               [(string? val) val]
                               [(boolean? val) val]
                               [else (format "~a" val)])])
                       (loop (cdr rest) orig-tag
                             (cons (list (restore-symbol raw-sym) norm-val) acc)))]))
                (loop (cdr rest) orig-tag acc))))))

  (define (normalize-children xs)
    (let loop ([rest xs] [acc '()])
      (if (null? rest)
          (reverse acc)
          (let ([n (normalize-node (car rest))])
            (if n
                (loop (cdr rest) (cons n acc))
                (loop (cdr rest) acc))))))

  (define (normalize-node node)
    (cond
      [(string? node) node]
      [(not (pair? node)) #f]
      [(eq? (car node) '*COMMENT*)
       (if (and (pair? (cdr node)) (string? (cadr node)))
           (list '*COMMENT* (cadr node))
           #f)]
      [(eq? (car node) '*DECL*)
       (if (and (pair? (cdr node))
                (symbol? (cadr node))
                (string=? (string-downcase (symbol->string (cadr node))) "doctype"))
           '(*DECL* doctype html)
           (cons '*DECL*
                 (map (lambda (x)
                        (if (symbol? x)
                            (string->symbol (string-downcase (symbol->string x)))
                            x))
                      (cdr node))))]
      [(eq? (car node) '*PI*) #f]
      [(eq? (car node) '&)
       (if (and (pair? (cdr node))
                (or (symbol? (cadr node)) (integer? (cadr node))))
           (list '& (cadr node))
           #f)]
      [(symbol? (car node))
       (define tag0 (restore-symbol (car node)))
       (define has-attrs?
         (and (pair? (cdr node))
              (pair? (cadr node))
              (eq? (car (cadr node)) '@)))
       (define-values (orig-tag norm-attrs)
         (if has-attrs?
             (normalize-attrs (cdr (cadr node)))
             (values #f '())))
       (define final-tag
         (if orig-tag
             (string->symbol orig-tag)
             tag0))
       (if (eq? final-tag 'script)
           #f
           (let ([children (normalize-children (if has-attrs? (cddr node) (cdr node)))])
             (if (null? norm-attrs)
                 (cons final-tag children)
                 (cons final-tag (cons (cons '@ norm-attrs) children)))))]
      [else #f]))

  (define (has-decl? children)
    (ormap (lambda (c) (and (pair? c) (eq? (car c) '*DECL*))) children))

  (define (strip-leading-ws-before-decl children)
    (let loop ([rest children])
      (cond
        [(null? rest) '()]
        [(and (string? (car rest))
              (let all-ws ([i 0] [s (car rest)])
                (or (= i (string-length s))
                    (and (ws-char? (string-ref s i))
                         (all-ws (+ i 1) s)))))
         (loop (cdr rest))]
        [else rest])))

  (define (normalize-tal-sxml xexp [ensure-doctype? #t])
    (define raw-children
      (if (and (pair? xexp) (eq? (car xexp) '*TOP*))
          (cdr xexp)
          (list xexp)))
    (define norm-children (normalize-children raw-children))
    (define cleaned
      (if (has-decl? norm-children)
          (strip-leading-ws-before-decl norm-children)
          (if ensure-doctype?
              (cons '(*DECL* doctype html)
                    (strip-leading-ws-before-decl norm-children))
              norm-children)))
    (cons '*TOP* cleaned))

  (define (parse-tal-html-string->sxml html-str [ensure-doctype? #t])
    (define pre (preprocess-html-for-xexp html-str))
    (define raw-xexp (html->xexp pre))
    (normalize-tal-sxml raw-xexp ensure-doctype?)))

(require (for-syntax racket/base
                     compiler/cm-accomplice
                     racket/file
                     racket/path
                     racket/string
                     syntax/parse
                     (submod "." parse-impl)))

(provide define-tal-template
         define-tal-templates-from-dir
         define-css-literal
         define-css-bundle)

(begin-for-syntax
  (define (resolve-stx-base-dir stx)
    (define src (syntax-source stx))
    (cond
      [(path? src) (or (path-only src) (current-directory))]
      [(string? src) (or (path-only (string->path src)) (current-directory))]
      [else (current-directory)]))

  (define (html-template-filename? name)
    (define lc (string-downcase name))
    (or (string-suffix? lc ".html")
        (string-suffix? lc ".htm"))))

(define-syntax (define-css-literal stx)
  (syntax-parse stx
    [(_ id:id rel-path:str)
     (define rel (syntax-e #'rel-path))
     (define full-path (simplify-path (build-path (resolve-stx-base-dir stx) rel) #f))
     (unless (file-exists? full-path)
       (raise-syntax-error 'define-css-literal
                           (format "CSS file not found: ~a" full-path)
                           stx))
     (register-external-file (path->complete-path full-path))
     (define css-str (file->string full-path))
     #`(define id (quote #,(datum->syntax #'id css-str)))]))

(define-syntax (define-css-bundle stx)
  (syntax-parse stx
    [(_ id:id (rel-path:str ...))
     #'(define-css-bundle id rel-path ...)]
    [(_ id:id rel-path:str ...)
     (define base-dir (resolve-stx-base-dir stx))
     (define parts
       (for/list ([p-stx (in-list (syntax->list #'(rel-path ...)))])
         (define rel (syntax-e p-stx))
         (define full-path (simplify-path (build-path base-dir rel) #f))
         (unless (file-exists? full-path)
           (raise-syntax-error 'define-css-bundle
                               (format "CSS file not found: ~a" full-path)
                               p-stx))
         (register-external-file (path->complete-path full-path))
         (file->string full-path)))
     (define bundled (string-join parts "\n"))
     #`(define id (quote #,(datum->syntax #'id bundled)))]))

(define-syntax (define-tal-template stx)
  (syntax-parse stx
    [(_ id:id rel-path:str)
     (define rel (syntax-e #'rel-path))
     (define full-path (simplify-path (build-path (resolve-stx-base-dir stx) rel) #f))
     (unless (file-exists? full-path)
       (raise-syntax-error 'define-tal-template
                           (format "TAL template file not found: ~a" full-path)
                           stx))
     (register-external-file (path->complete-path full-path))
     (define html-str (file->string full-path))
     (define ensure-doctype? (html-template-filename? rel))
     (define sxml-datum (parse-tal-html-string->sxml html-str ensure-doctype?))
     #`(define id (quote #,(datum->syntax #'id sxml-datum)))]))

(define-syntax (define-tal-templates-from-dir stx)
  (syntax-parse stx
    [(_ id:id rel-dir:str)
     (define rel (syntax-e #'rel-dir))
     (define full-dir (simplify-path (build-path (resolve-stx-base-dir stx) rel) #f))
     (unless (directory-exists? full-dir)
       (raise-syntax-error 'define-tal-templates-from-dir
                           (format "TAL template directory not found: ~a" full-dir)
                           stx))
     (define entries
       (sort (for/list ([p (in-list (directory-list full-dir))]
                        #:when (and (file-exists? (build-path full-dir p))
                                    (html-template-filename? (path->string p))))
               (path->string p))
             string<?))
     (define kv-args
       (apply append
              (for/list ([fname (in-list entries)])
                (define tpl-path (build-path full-dir fname))
                (register-external-file (path->complete-path tpl-path))
                (define html-str (file->string tpl-path))
                (define sxml-datum (parse-tal-html-string->sxml html-str #t))
                (list (datum->syntax #'id fname)
                      #`(quote #,(datum->syntax #'id sxml-datum))))))
     #`(define id (hash #,@kv-args))]))

(module+ reader
  (require racket/port
           syntax/strip-context
           (submod ".." parse-impl))

  (provide (rename-out [tal-read read]
                       [tal-read-syntax read-syntax]))

  (define (tal-read [in (current-input-port)])
    (syntax->datum (tal-read-syntax #f in)))

  (define (tal-read-syntax [_src #f] [in (current-input-port)])
    (define src-str (port->string in))
    (define sxml-datum (parse-tal-html-string->sxml src-str #t))
    (strip-context
     #`(module tal-template racket/base
         (provide template-sxml)
         (define template-sxml (quote #,(datum->syntax #f sxml-datum)))))))
