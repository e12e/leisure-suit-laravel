#lang racket/base

;; Pure portable property validation (8 types, required, unique, and owner guards).
;; Strictly #lang racket/base for Racket CS and RacketScript parity.

(require "strings.rkt")

(provide
 (struct-out prop-def)
 valid-base-prop-type?
 make-prop-type
 make-required-prop-type
 make-unique-prop-type
 prop-type-required?
 prop-type-unique?
 prop-base-type
 valid-email-string?
 valid-url-string?
 valid-slug-string?
 valid-date-string?
 prop-value-valid?
 required-value-present?
 prop-validation-error-message
 find-prop-def
 validate-props-against-defs
 validate-unique-against-pool)

(struct prop-def (name type default) #:transparent)

(define (valid-base-prop-type? t)
  (or (eq? t 'text)
      (eq? t 'number)
      (eq? t 'boolean)
      (eq? t 'email)
      (eq? t 'url)
      (eq? t 'slug)
      (eq? t 'date)
      (eq? t 'markdown)))

(define (make-prop-type base-type req? uniq?)
  (define bstr (symbol->string (prop-base-type base-type)))
  (define prefix
    (cond
      [(and req? uniq?) "required-unique-"]
      [req? "required-"]
      [uniq? "unique-"]
      [else ""]))
  (if (string=? prefix "")
      (prop-base-type base-type)
      (string->symbol (string-append prefix bstr))))

(define (make-required-prop-type base-type)
  (make-prop-type base-type #t (prop-type-unique? base-type)))

(define (make-unique-prop-type base-type)
  (make-prop-type base-type (prop-type-required? base-type) #t))

(define (prop-type-required? ptype)
  (and (symbol? ptype)
       (str-prefix? (symbol->string ptype) "required-")))

(define (prop-type-unique? ptype)
  (and (symbol? ptype)
       (let ([s (symbol->string ptype)])
         (or (str-prefix? s "unique-")
             (str-prefix? s "required-unique-")))))

(define (prop-base-type ptype)
  (cond
    [(not (symbol? ptype)) 'text]
    [else
     (define s (symbol->string ptype))
     (cond
       [(str-prefix? s "required-unique-")
        (string->symbol (substring s 16))]
       [(str-prefix? s "required-")
        (string->symbol (substring s 9))]
       [(str-prefix? s "unique-")
        (string->symbol (substring s 7))]
       [else ptype])]))

(define (ascii-digit-char? c)
  (define code (char->integer c))
  (and (>= code 48) (<= code 57)))

(define (ascii-lower-char? c)
  (define code (char->integer c))
  (and (>= code 97) (<= code 122)))

(define (str-has-whitespace? s)
  (define len (string-length s))
  (let loop ([i 0])
    (cond
      [(>= i len) #f]
      [(char-whitespace? (string-ref s i)) #t]
      [else (loop (+ i 1))])))

(define (valid-email-string? s)
  (cond
    [(not (string? s)) #f]
    [else
     (define trimmed (str-trim s))
     (cond
       [(or (= (string-length trimmed) 0) (str-has-whitespace? trimmed)) #f]
       [else
        (define parts (str-split-char trimmed #\@))
        (cond
          [(not (= (length parts) 2)) #f]
          [else
           (define local-part (car parts))
           (define domain-part (cadr parts))
           (define domain-labels (str-split-char domain-part #\.))
           (and (> (string-length local-part) 0)
                (> (string-length domain-part) 2)
                (>= (length domain-labels) 2)
                (let check-labels ([ls domain-labels])
                  (cond
                    [(null? ls) #t]
                    [(= (string-length (car ls)) 0) #f]
                    [else (check-labels (cdr ls))])))])])]))

(define (valid-url-string? s)
  (cond
    [(not (string? s)) #f]
    [else
     (define trimmed (str-trim s))
     (cond
       [(or (= (string-length trimmed) 0) (str-has-whitespace? trimmed)) #f]
       [(or (str-prefix? trimmed "https://")
            (str-prefix? trimmed "http://"))
        (define prefix-len (if (str-prefix? trimmed "https://") 8 7))
        (define rest (substring trimmed prefix-len))
        (define host-part (car (str-split-char (car (str-split-char rest #\/)) #\?)))
        (> (string-length host-part) 0)]
       [else #f])]))

(define (valid-slug-string? s)
  (cond
    [(not (string? s)) #f]
    [else
     (define len (string-length s))
     (cond
       [(= len 0) #f]
       [(or (char=? (string-ref s 0) #\-)
            (char=? (string-ref s (- len 1)) #\-))
        #f]
       [else
        (let loop ([i 0])
          (cond
            [(>= i len) #t]
            [else
             (define c (string-ref s i))
             (if (or (ascii-lower-char? c) (ascii-digit-char? c) (char=? c #\-))
                 (loop (+ i 1))
                 #f)]))])]))

(define (parse-2digit s idx)
  (+ (* 10 (- (char->integer (string-ref s idx)) 48))
     (- (char->integer (string-ref s (+ idx 1))) 48)))

(define (valid-date-string? s)
  (cond
    [(not (string? s)) #f]
    [(not (= (string-length s) 10)) #f]
    [(not (and (char=? (string-ref s 4) #\-)
               (char=? (string-ref s 7) #\-)))
     #f]
    [else
     (define digit-indices '(0 1 2 3 5 6 8 9))
     (define digits-ok?
       (let loop ([idxs digit-indices])
         (cond
           [(null? idxs) #t]
           [(ascii-digit-char? (string-ref s (car idxs))) (loop (cdr idxs))]
           [else #f])))
     (and digits-ok?
          (let ([month (parse-2digit s 5)]
                [day (parse-2digit s 8)])
            (and (>= month 1) (<= month 12)
                 (>= day 1) (<= day 31))))]))

(define (prop-value-valid? ptype val)
  (define base (prop-base-type ptype))
  (cond
    [(or (eq? base 'text) (eq? base 'markdown)) (string? val)]
    [(eq? base 'number) (number? val)]
    [(eq? base 'boolean) (boolean? val)]
    [(eq? base 'email)
     (and (string? val)
          (or (string=? (str-trim val) "")
              (valid-email-string? val)))]
    [(eq? base 'url)
     (and (string? val)
          (or (string=? (str-trim val) "")
              (valid-url-string? val)))]
    [(eq? base 'slug)
     (and (string? val)
          (or (string=? val "")
              (valid-slug-string? val)))]
    [(eq? base 'date)
     (and (string? val)
          (or (string=? (str-trim val) "")
              (valid-date-string? (str-trim val))))]
    [else #t]))

(define (required-value-present? ptype val)
  (define base (prop-base-type ptype))
  (cond
    [(eq? base 'boolean) (boolean? val)]
    [(eq? base 'number) (number? val)]
    [(string? val) (> (string-length (str-trim val)) 0)]
    [else #f]))

(define (prop-validation-error-message prop-name ptype)
  (define base (prop-base-type ptype))
  (cond
    [(eq? base 'email)
     (string-append "Field '" (symbol->string prop-name) "' must be a valid email.")]
    [(eq? base 'url)
     (string-append "Field '" (symbol->string prop-name) "' must be a valid url.")]
    [(eq? base 'slug)
     (string-append "Field '" (symbol->string prop-name) "' must be a valid slug.")]
    [(eq? base 'date)
     (string-append "Field '" (symbol->string prop-name) "' must be a valid date (YYYY-MM-DD).")]
    [else
     (string-append "Property '" (symbol->string prop-name) "' expects " (symbol->string base) ".")]))

(define (find-prop-def defs prop-name)
  (let loop ([ds defs])
    (cond
      [(null? ds) #f]
      [(eq? (prop-def-name (car ds)) prop-name) (car ds)]
      [else (loop (cdr ds))])))

(define (validate-props-against-defs defs given-props)
  (define given-hash
    (if (hash? given-props)
        given-props
        (alist->hasheq given-props)))
  (define given-pairs (hasheq->alist given-hash))
  (let check-given ([ps given-pairs])
    (cond
      [(null? ps)
       (define merged-hash
         (let fill-defaults ([ds defs] [acc given-hash])
           (cond
             [(null? ds) acc]
             [else
              (define pd (car ds))
              (define pname (prop-def-name pd))
              (if (hash-has-key? acc pname)
                  (fill-defaults (cdr ds) acc)
                  (fill-defaults (cdr ds) (hash-set acc pname (prop-def-default pd))))])))
       (let check-required ([ds defs])
         (cond
           [(null? ds) (values merged-hash #f)]
           [else
            (define pd (car ds))
            (define ptype (prop-def-type pd))
            (define pname (prop-def-name pd))
            (cond
              [(and (prop-type-required? ptype)
                    (not (required-value-present? ptype (hash-ref merged-hash pname #f))))
               (values #f (string-append "Field '" (symbol->string pname) "' is required."))]
              [else (check-required (cdr ds))])]))]
      [else
       (define k (caar ps))
       (define v (cdar ps))
       (define pd (find-prop-def defs k))
       (cond
         [(and pd (not (prop-value-valid? (prop-def-type pd) v)))
          (values #f (prop-validation-error-message k (prop-def-type pd)))]
         [else (check-given (cdr ps))])])))

(define (unique-comparable-str v)
  (if (string? v)
      (str-downcase (str-trim v))
      ""))

;; existing-entries is a list of (cons id-sym props-hash) for sibling records of the same family.
(define (validate-unique-against-pool defs validated-hash existing-entries [exclude-id #f])
  (let loop-defs ([ds defs])
    (cond
      [(null? ds) #f]
      [else
       (define pd (car ds))
       (define ptype (prop-def-type pd))
       (define pname (prop-def-name pd))
       (cond
         [(not (prop-type-unique? ptype))
          (loop-defs (cdr ds))]
         [else
          (define raw-val (hash-ref validated-hash pname #f))
          (define val-key
            (cond
              [(string? raw-val) (unique-comparable-str raw-val)]
              [(number? raw-val) raw-val]
              [else #f]))
          (define non-empty?
            (or (number? val-key)
                (and (string? val-key) (> (string-length val-key) 0))))
          (define collision
            (and non-empty?
                 (let loop-peers ([ps existing-entries])
                   (cond
                     [(null? ps) #f]
                     [(and exclude-id (eq? (caar ps) exclude-id))
                      (loop-peers (cdr ps))]
                     [else
                      (define peer-raw (hash-ref (cdar ps) pname #f))
                      (define peer-key
                        (cond
                          [(string? peer-raw) (unique-comparable-str peer-raw)]
                          [(number? peer-raw) peer-raw]
                          [else #f]))
                      (if (if (and (number? val-key) (number? peer-key))
                              (= val-key peer-key)
                              (equal? val-key peer-key))
                          (caar ps)
                          (loop-peers (cdr ps)))]))))
          (if collision
              (string-append "Field '" (symbol->string pname)
                             "' must be unique; value '"
                             (format "~a" raw-val) "' is already in use.")
              (loop-defs (cdr ds)))])])))
