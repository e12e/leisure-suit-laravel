#lang racket/base

;; Portable string, slug, pluralization, and collection helpers.
;; Strictly #lang racket/base for identical Racket CS and RacketScript execution.

(provide
 str-downcase
 str-trim
 str-split-ws
 str-split-char
 str-join
 str-contains?
 str-prefix?
 sort-strings-asc
 normalize-id
 normalized-user-sym
 pluralize-kind-token
 singularize-kind-token
 alist->hasheq
 hasheq->alist)

(define (str-downcase s)
  (list->string
   (map char-downcase (string->list s))))

(define (str-trim s)
  (define len (string-length s))
  (define (find-start i)
    (if (and (< i len) (char-whitespace? (string-ref s i)))
        (find-start (+ i 1))
        i))
  (define (find-end i)
    (if (and (> i 0) (char-whitespace? (string-ref s (- i 1))))
        (find-end (- i 1))
        i))
  (define start (find-start 0))
  (define end (find-end len))
  (if (<= end start)
      ""
      (substring s start end)))

(define (str-split-ws s)
  (define len (string-length s))
  (define (loop i start acc)
    (cond
      [(>= i len)
       (reverse (if start
                    (cons (substring s start len) acc)
                    acc))]
      [(char-whitespace? (string-ref s i))
       (if start
           (loop (+ i 1) #f (cons (substring s start i) acc))
           (loop (+ i 1) #f acc))]
      [else
       (loop (+ i 1) (or start i) acc)]))
  (loop 0 #f '()))

(define (str-split-char s ch)
  (define len (string-length s))
  (define (loop i start acc)
    (cond
      [(>= i len)
       (reverse (cons (substring s start len) acc))]
      [(char=? (string-ref s i) ch)
       (loop (+ i 1) (+ i 1) (cons (substring s start i) acc))]
      [else
       (loop (+ i 1) start acc)]))
  (if (= len 0)
      (list "")
      (loop 0 0 '())))

(define (str-join parts sep)
  (cond
    [(null? parts) ""]
    [(null? (cdr parts)) (car parts)]
    [else
     (let loop ([rest (cdr parts)] [acc (car parts)])
       (if (null? rest)
           acc
           (loop (cdr rest) (string-append acc sep (car rest)))))]))

(define (str-prefix? s prefix)
  (define slen (string-length s))
  (define plen (string-length prefix))
  (and (>= slen plen)
       (string=? (substring s 0 plen) prefix)))

(define (str-contains? haystack needle)
  (define hlen (string-length haystack))
  (define nlen (string-length needle))
  (cond
    [(= nlen 0) #t]
    [(> nlen hlen) #f]
    [else
     (let loop ([i 0])
       (cond
         [(> (+ i nlen) hlen) #f]
         [(string=? (substring haystack i (+ i nlen)) needle) #t]
         [else (loop (+ i 1))]))]))

(define (sort-strings-asc strs)
  (define (insert s sorted)
    (cond
      [(null? sorted) (list s)]
      [(string<=? s (car sorted)) (cons s sorted)]
      [else (cons (car sorted) (insert s (cdr sorted)))]))
  (let loop ([xs strs] [acc '()])
    (if (null? xs)
        acc
        (loop (cdr xs) (insert (car xs) acc)))))

(define (slug-chars->hyphenated chars)
  (define (keep-char? c)
    (or (char-alphabetic? c) (char-numeric? c)))
  (define (loop cs last-dash? acc)
    (cond
      [(null? cs)
       (if (and (pair? acc) (char=? (car acc) #\-))
           (reverse (cdr acc))
           (reverse acc))]
      [else
       (define c (char-downcase (car cs)))
       (cond
         [(keep-char? c) (loop (cdr cs) #f (cons c acc))]
         [(or last-dash? (null? acc)) (loop (cdr cs) last-dash? acc)]
         [else (loop (cdr cs) #t (cons #\- acc))])]))
  (list->string (loop chars #f '())))

(define (normalize-id x)
  (define raw
    (cond
      [(symbol? x) (symbol->string x)]
      [(string? x) x]
      [(list? x)
       (str-join
        (map (lambda (v) (if (symbol? v) (symbol->string v) (format "~a" v))) x)
        "-")]
      [else (format "~a" x)]))
  (define slug (slug-chars->hyphenated (string->list (str-trim raw))))
  (if (string=? slug "") 'item (string->symbol slug)))

(define (english-vowel? c)
  (memq c '(#\a #\e #\i #\o #\u)))

(define (pluralize-kind-token sym)
  (define s (symbol->string sym))
  (define len (string-length s))
  (cond
    [(and (> len 0) (char=? (string-ref s (- len 1)) #\s)) s]
    [(and (> len 1)
          (char=? (string-ref s (- len 1)) #\y)
          (not (english-vowel? (string-ref s (- len 2)))))
     (string-append (substring s 0 (- len 1)) "ies")]
    [else (string-append s "s")]))

(define (singularize-kind-token sym)
  (define s (symbol->string (normalize-id sym)))
  (define len (string-length s))
  (cond
    [(and (> len 3) (string=? (substring s (- len 3)) "ies"))
     (string->symbol (string-append (substring s 0 (- len 3)) "y"))]
    [(and (> len 1) (char=? (string-ref s (- len 1)) #\s))
     (string->symbol (substring s 0 (- len 1)))]
    [else (string->symbol s)]))

(define (alist->hasheq pairs)
  (let loop ([ps pairs] [h (hasheq)])
    (if (null? ps)
        h
        (loop (cdr ps) (hash-set h (caar ps) (cdar ps))))))

(define (hasheq->alist h)
  (hash-map h cons))

(define (normalized-user-sym v)
  (cond
    [(not v) #f]
    [(symbol? v) (normalize-id v)]
    [(string? v)
     (if (string=? (str-trim v) "") #f (normalize-id v))]
    [else #f]))
