#lang racket/base

;; Portable SXML ARIA & Accessibility Auditor.
;; Strictly #lang racket/base (zero ffi/unsafe, threads, db, web-server, continuations).

(require "strings.rkt")

(provide
 audit-sxml-aria
 aria-report->jsexpr
 aria-report->spoken-text)

;; ---------------------------------------------------------------------------
;; Small Portable Helpers
;; ---------------------------------------------------------------------------

(define (val->str v)
  (cond
    [(not v) ""]
    [(string? v) v]
    [(symbol? v) (symbol->string v)]
    [(number? v) (number->string v)]
    [(boolean? v) (if v "true" "false")]
    [else ""]))

(define (non-empty-str? v)
  (and (string? v) (> (string-length (str-trim v)) 0)))

(define (split-sxml-elem node)
  (define rest (cdr node))
  (if (and (pair? rest) (pair? (car rest)) (eq? (caar rest) '@))
      (values (cdar rest) (cdr rest))
      (values '() rest)))

(define (sxml-attr attrs name-sym [default #f])
  (let loop ([as attrs])
    (cond
      [(null? as) default]
      [(and (pair? (car as)) (eq? (caar as) name-sym))
       (define a (car as))
       (if (pair? (cdr a)) (cadr a) #t)]
      [else (loop (cdr as))])))

(define (sxml-attr-str attrs name-sym)
  (define v (sxml-attr attrs name-sym #f))
  (if (string? v) (str-trim v) ""))

(define (sxml-attr-ci attrs name-sym)
  (str-downcase (sxml-attr-str attrs name-sym)))

(define (sxml-element-node? node)
  (and (pair? node)
       (symbol? (car node))
       (not (memq (car node) '(*TOP* *DECL* *COMMENT* *PI* & @)))))

(define (aria-hidden-node? attrs)
  (string=? (sxml-attr-ci attrs 'aria-hidden) "true"))

(define (decorative-img-attrs? attrs)
  (define role (sxml-attr-ci attrs 'role))
  (or (aria-hidden-node? attrs)
      (string=? role "presentation")
      (string=? role "none")))

(define (heading-level tag)
  (cond
    [(eq? tag 'h1) 1]
    [(eq? tag 'h2) 2]
    [(eq? tag 'h3) 3]
    [(eq? tag 'h4) 4]
    [(eq? tag 'h5) 5]
    [(eq? tag 'h6) 6]
    [else #f]))

(define (exempt-input-type? t)
  (if (member t '("hidden" "submit" "button" "reset"))
      #t
      #f))

(define (bare-close-glyph? s)
  (define t (str-trim s))
  (or (string=? t "")
      (string=? t "\u00d7") ; ×
      (string=? t "x")
      (string=? t "X")
      (string=? t "\u2715") ; ✕
      (string=? t "\u2716"))) ; ✖

(define (class-has-substring? class-str sub)
  (and (string? class-str)
       (str-contains? (str-downcase class-str) (str-downcase sub))))

(define (make-finding severity code element message)
  (hasheq 'severity severity
          'code code
          'element element
          'message message))

;; ---------------------------------------------------------------------------
;; Pre-pass: Collect <label for="..."> IDs (iterative)
;; ---------------------------------------------------------------------------

(define (collect-label-for-ids root)
  (define ids (hash))
  (define stack (list root))
  (run-iterative
   (lambda () (pair? stack))
   (lambda ()
     (let inner ([k 0])
       (when (and (< k 32) (pair? stack))
         (define node (car stack))
         (set! stack (cdr stack))
         (cond
           [(and (pair? node) (eq? (car node) '*TOP*))
            (set! stack (safe-append (cdr node) stack))]
           [(sxml-element-node? node)
            (define tag (car node))
            (define-values (attrs children) (split-sxml-elem node))
            (when (eq? tag 'label)
              (define for-id (sxml-attr-str attrs 'for))
              (when (not (string=? for-id ""))
                (set! ids (hash-set ids for-id #t))))
            (set! stack (safe-append children stack))])
         (inner (+ k 1))))))
  ids)

;; ---------------------------------------------------------------------------
;; Subtree Accessible Name Helpers (iterative)
;; ---------------------------------------------------------------------------

(define (node-has-accessible-content? children)
  (define found? #f)
  (define stack children)
  (run-iterative
   (lambda () (and (not found?) (pair? stack)))
   (lambda ()
     (let inner ([k 0])
       (when (and (< k 32) (not found?) (pair? stack))
         (define node (car stack))
         (set! stack (cdr stack))
         (cond
           [(string? node)
            (when (non-empty-str? node)
              (set! found? #t))]
           [(and (pair? node) (eq? (car node) '&))
            (set! found? #t)]
           [(sxml-element-node? node)
            (define tag (car node))
            (define-values (attrs sub-children) (split-sxml-elem node))
            (unless (aria-hidden-node? attrs)
              (cond
                [(eq? tag 'img)
                 (when (non-empty-str? (sxml-attr-str attrs 'alt))
                   (set! found? #t))]
                [(or (non-empty-str? (sxml-attr-str attrs 'aria-label))
                     (non-empty-str? (sxml-attr-str attrs 'aria-labelledby)))
                 (set! found? #t)]
                [else
                 (set! stack (safe-append sub-children stack))]))])
         (inner (+ k 1))))))
  found?)

(define (collect-visible-text children)
  (define chunks '())
  (define stack children)
  (run-iterative
   (lambda () (pair? stack))
   (lambda ()
     (let inner ([k 0])
       (when (and (< k 32) (pair? stack))
         (define node (car stack))
         (set! stack (cdr stack))
         (cond
           [(string? node)
            (set! chunks (cons node chunks))]
           [(and (pair? node) (eq? (car node) '&) (pair? (cdr node)))
            (if (eq? (cadr node) 'times)
                (set! chunks (cons "\u00d7" chunks))
                (set! chunks (cons (val->str (cadr node)) chunks)))]
           [(sxml-element-node? node)
            (define-values (attrs sub-children) (split-sxml-elem node))
            (unless (aria-hidden-node? attrs)
              (set! stack (safe-append sub-children stack)))])
         (inner (+ k 1))))))
  (str-trim (safe-string-append (safe-reverse chunks))))

;; ---------------------------------------------------------------------------
;; Main Auditor
;; ---------------------------------------------------------------------------

(define (plural-count n singular plural)
  (string-append (number->string n) " " (if (= n 1) singular plural)))

(define (build-spoken-summary error-count warning-count findings)
  (define base
    (if (and (= error-count 0) (= warning-count 0))
        "ARIA audit passed with 0 errors and 0 warnings."
        (string-append "ARIA audit found "
                       (plural-count error-count "error" "errors")
                       " and "
                       (plural-count warning-count "warning" "warnings")
                       ".")))
  (define first-err
    (let loop ([fs findings])
      (cond
        [(null? fs) #f]
        [(string=? (hash-ref (car fs) 'severity "") "error") (car fs)]
        [else (loop (cdr fs))])))
  (if first-err
      (string-append base " First error: " (hash-ref first-err 'message ""))
      base))

(define (audit-sxml-aria sxml)
  (define label-for-ids (collect-label-for-ids sxml))
  (define has-main? #f)
  (define has-nav? #f)
  (define has-footer? #f)
  (define prev-heading-lvl 0)
  (define findings-rev '())
  (define (add-finding! sev code elem msg)
    (set! findings-rev (cons (make-finding sev code elem msg) findings-rev)))

  ;; Frame: (cons node in-label?)
  (define stack (list (cons sxml #f)))
  (run-iterative
   (lambda () (pair? stack))
   (lambda ()
     (let inner ([k 0])
       (when (and (< k 32) (pair? stack))
         (define frame (car stack))
         (set! stack (cdr stack))
         (define node (car frame))
         (define in-label? (cdr frame))
         (cond
           [(and (pair? node) (eq? (car node) '*TOP*))
            (define next-frames (safe-map (lambda (c) (cons c in-label?)) (cdr node)))
            (set! stack (safe-append next-frames stack))]
           [(sxml-element-node? node)
            (define tag (car node))
            (define tag-str (symbol->string tag))
            (define-values (attrs children) (split-sxml-elem node))
            (define role (sxml-attr-ci attrs 'role))
            (define class-str (sxml-attr-str attrs 'class))
            (define aria-label (sxml-attr-str attrs 'aria-label))
            (define aria-labelledby (sxml-attr-str attrs 'aria-labelledby))
            (define hidden? (aria-hidden-node? attrs))

            ;; Landmarks
            (when (or (eq? tag 'main) (string=? role "main"))
              (set! has-main? #t))
            (when (or (eq? tag 'nav) (string=? role "navigation"))
              (set! has-nav? #t))
            (when (or (eq? tag 'footer) (string=? role "contentinfo"))
              (set! has-footer? #t))

            ;; Sequential heading order (h1..h6)
            (define h-lvl (and (not hidden?) (heading-level tag)))
            (when h-lvl
              (when (and (> prev-heading-lvl 0) (> h-lvl (+ prev-heading-lvl 1)))
                (add-finding!
                 "error"
                 "heading-skip"
                 tag-str
                 (string-append "Heading level skipped from h"
                                (number->string prev-heading-lvl)
                                " to h"
                                (number->string h-lvl)
                                ".")))
              (set! prev-heading-lvl h-lvl))

            ;; Images: alt attribute check
            (when (eq? tag 'img)
              (define alt-raw (sxml-attr attrs 'alt 'missing))
              (cond
                [(eq? alt-raw 'missing)
                 (add-finding!
                  "error"
                  "img-missing-alt"
                  "img"
                  "Image element is missing an alt attribute.")]
                [(and (string? alt-raw) (string=? (str-trim alt-raw) ""))
                 (unless (decorative-img-attrs? attrs)
                   (add-finding!
                    "warning"
                    "img-empty-alt"
                    "img"
                    "Image has empty alt text without role=\"presentation\" or aria-hidden=\"true\"."))]
                [(eq? alt-raw #t)
                 (add-finding!
                  "error"
                  "img-missing-alt"
                  "img"
                  "Image element alt attribute has no value.")]))

            ;; Form controls: label association
            (when (or (eq? tag 'select)
                      (eq? tag 'textarea)
                      (and (eq? tag 'input)
                           (not (exempt-input-type? (sxml-attr-ci attrs 'type)))))
              (define input-id (sxml-attr-str attrs 'id))
              (define has-for-label?
                (and (not (string=? input-id ""))
                     (hash-has-key? label-for-ids input-id)))
              (define has-aria-name?
                (or (not (string=? aria-label ""))
                    (not (string=? aria-labelledby ""))))
              (unless (or hidden? in-label? has-for-label? has-aria-name?)
                (add-finding!
                 "error"
                 "form-control-unlabeled"
                 tag-str
                 (string-append "Form control <" tag-str
                                (if (not (string=? input-id ""))
                                    (string-append " id=\"" input-id "\"")
                                    "")
                                "> has no associated label or aria-label."))))

            ;; Buttons and links: accessible name
            (when (and (not hidden?) (or (eq? tag 'button) (eq? tag 'a)))
              (define has-aria-name?
                (or (not (string=? aria-label ""))
                    (not (string=? aria-labelledby ""))))
              (define has-content? (node-has-accessible-content? children))
              (unless (or has-aria-name? has-content?)
                (add-finding!
                 "error"
                 (if (eq? tag 'button) "button-empty-name" "link-empty-name")
                 tag-str
                 (if (eq? tag 'button)
                     "Button has no accessible text or aria-label."
                     "Link has no accessible text or aria-label."))))

            ;; Zero-JS :target lightbox close links
            (when (and (not hidden?) (class-has-substring? class-str "lightbox-close"))
              (define has-aria-name?
                (or (not (string=? aria-label ""))
                    (not (string=? aria-labelledby ""))))
              (define visible-txt (collect-visible-text children))
              (when (and (not has-aria-name?) (bare-close-glyph? visible-txt))
                (add-finding!
                 "error"
                 "lightbox-close-unlabeled"
                 tag-str
                 "Lightbox close control must carry an aria-label or descriptive text.")))

            (define next-in-label? (or in-label? (eq? tag 'label)))
            (define next-frames (safe-map (lambda (c) (cons c next-in-label?)) children))
            (set! stack (safe-append next-frames stack))])
         (inner (+ k 1))))))

  ;; Landmark findings (check at document level)
  (unless has-main?
    (add-finding!
     "error"
     "missing-landmark-main"
     "document"
     "Missing main landmark (<main> or role=\"main\")."))
  (unless has-nav?
    (add-finding!
     "warning"
     "missing-landmark-nav"
     "document"
     "Missing navigation landmark (<nav> or role=\"navigation\")."))
  (unless has-footer?
    (add-finding!
     "warning"
     "missing-landmark-footer"
     "document"
     "Missing footer landmark (<footer> or role=\"contentinfo\")."))

  (define findings (safe-reverse findings-rev))
  (define error-count 0)
  (define warning-count 0)
  (safe-for-each
   (lambda (f)
     (define sev (hash-ref f 'severity ""))
     (cond
       [(string=? sev "error") (set! error-count (+ error-count 1))]
       [(string=? sev "warning") (set! warning-count (+ warning-count 1))]))
   findings)
  (define summary (build-spoken-summary error-count warning-count findings))
  (hasheq 'ok (= error-count 0)
          'errorCount error-count
          'warningCount warning-count
          'findings findings
          'summary summary))

(define (finding->jsexpr f)
  (hasheq 'severity (hash-ref f 'severity "")
          'code (hash-ref f 'code "")
          'element (hash-ref f 'element "")
          'message (hash-ref f 'message "")))

(define (aria-report->jsexpr report)
  (define findings (hash-ref report 'findings '()))
  (hasheq 'ok (if (hash-ref report 'ok #f) #t #f)
          'errorCount (hash-ref report 'errorCount 0)
          'warningCount (hash-ref report 'warningCount 0)
          'findings (safe-map finding->jsexpr findings)
          'summary (aria-report->spoken-text report)))

(define (aria-report->spoken-text report)
  (define existing (hash-ref report 'summary #f))
  (if (and (string? existing) (> (string-length (str-trim existing)) 0))
      existing
      (build-spoken-summary (hash-ref report 'errorCount 0)
                            (hash-ref report 'warningCount 0)
                            (hash-ref report 'findings '()))))
