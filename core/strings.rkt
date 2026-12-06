#lang racket/base

;; Portable string, slug, pluralization, and collection helpers.
;; Strictly #lang racket/base for identical Racket CS and RacketScript execution.

(provide
 run-bounded
 run-iterative
 safe-length
 safe-reverse
 safe-append
 safe-map
 safe-for-each
 safe-filter
 safe-ormap
 safe-merge-sort
 safe-string-append
 bounded-find-char
 bounded-find-substr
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
 parse-lsl-number
 alist->hasheq
 hasheq->alist)

;; ---------------------------------------------------------------------------
;; RacketScript-Safe O(log N) Stack-Depth Iteration Helpers
;; ---------------------------------------------------------------------------
;; RacketScript does not enable TCO by default; deep `let loop` recursion
;; overflows V8's call stack around ~2,000-5,000 frames. `run-bounded` executes
;; up to 2^depth calls to `step!` in O(depth) stack frames, and `run-iterative`
;; combines depth=10 (1024 steps) with small inner chunks for O(log N) stack.

(define (run-bounded depth continue? step!)
  (when (continue?)
    (if (<= depth 0)
        (step!)
        (begin
          (run-bounded (- depth 1) continue? step!)
          (when (continue?)
            (run-bounded (- depth 1) continue? step!))))))

(define (run-iterative continue? step!)
  (let outer ()
    (when (continue?)
      (run-bounded 8 continue? step!)
      (outer))))

(define (safe-length lst)
  (define cur lst)
  (define n 0)
  (run-iterative
   (lambda () (pair? cur))
   (lambda ()
     (let inner ([k 0])
       (when (and (< k 128) (pair? cur))
         (set! n (+ n 1))
         (set! cur (cdr cur))
         (inner (+ k 1))))))
  n)

(define (safe-reverse lst)
  (define cur lst)
  (define acc '())
  (run-iterative
   (lambda () (pair? cur))
   (lambda ()
     (let inner ([k 0])
       (when (and (< k 128) (pair? cur))
         (set! acc (cons (car cur) acc))
         (set! cur (cdr cur))
         (inner (+ k 1))))))
  acc)

(define (safe-append xs ys)
  (cond
    [(null? xs) ys]
    [(null? ys) xs]
    [else
     (define cur (safe-reverse xs))
     (define acc ys)
     (run-iterative
      (lambda () (pair? cur))
      (lambda ()
        (let inner ([k 0])
          (when (and (< k 128) (pair? cur))
            (set! acc (cons (car cur) acc))
            (set! cur (cdr cur))
            (inner (+ k 1))))))
     acc]))

(define (safe-map fn lst)
  (define cur lst)
  (define acc '())
  (run-iterative
   (lambda () (pair? cur))
   (lambda ()
     (let inner ([k 0])
       (when (and (< k 64) (pair? cur))
         (set! acc (cons (fn (car cur)) acc))
         (set! cur (cdr cur))
         (inner (+ k 1))))))
  (safe-reverse acc))

(define (safe-for-each fn lst)
  (define cur lst)
  (run-iterative
   (lambda () (pair? cur))
   (lambda ()
     (let inner ([k 0])
       (when (and (< k 64) (pair? cur))
         (fn (car cur))
         (set! cur (cdr cur))
         (inner (+ k 1)))))))

(define (safe-filter pred lst)
  (define cur lst)
  (define acc '())
  (run-iterative
   (lambda () (pair? cur))
   (lambda ()
     (let inner ([k 0])
       (when (and (< k 64) (pair? cur))
         (when (pred (car cur))
           (set! acc (cons (car cur) acc)))
         (set! cur (cdr cur))
         (inner (+ k 1))))))
  (safe-reverse acc))

(define (safe-ormap pred lst)
  (define cur lst)
  (define hit #f)
  (run-iterative
   (lambda () (and (not hit) (pair? cur)))
   (lambda ()
     (let inner ([k 0])
       (when (and (< k 64) (not hit) (pair? cur))
         (define v (pred (car cur)))
         (if v
             (set! hit v)
             (begin
               (set! cur (cdr cur))
               (inner (+ k 1))))))))
  hit)

(define (safe-string-append strs)
  (cond
    [(null? strs) ""]
    [(null? (cdr strs)) (car strs)]
    [else
     (let pass ([cur-strs strs])
       (cond
         [(null? cur-strs) ""]
         [(null? (cdr cur-strs)) (car cur-strs)]
         [else
          (define cur cur-strs)
          (define next-batches '())
          (run-iterative
           (lambda () (pair? cur))
           (lambda ()
             (define chunk '())
             (let inner ([k 0])
               (when (and (< k 32) (pair? cur))
                 (set! chunk (cons (car cur) chunk))
                 (set! cur (cdr cur))
                 (inner (+ k 1))))
             (set! next-batches (cons (apply string-append (safe-reverse chunk)) next-batches))))
          (pass (safe-reverse next-batches))]))]))

(define (bounded-find-char s ch start [end #f])
  (define len (or end (string-length s)))
  (define i start)
  (define found #f)
  (let quick ([k 0])
    (when (and (< k 64) (< i len) (not found))
      (if (char=? (string-ref s i) ch)
          (set! found i)
          (begin
            (set! i (+ i 1))
            (quick (+ k 1))))))
  (when (and (not found) (< i len))
    (run-iterative
     (lambda () (and (not found) (< i len)))
     (lambda ()
       (let inner ([k 0])
         (when (and (< k 128) (< i len) (not found))
           (if (char=? (string-ref s i) ch)
               (set! found i)
               (begin
                 (set! i (+ i 1))
                 (inner (+ k 1)))))))))
  found)

(define (bounded-find-substr s needle start [end #f])
  (define slen (or end (string-length s)))
  (define nlen (string-length needle))
  (cond
    [(= nlen 0) start]
    [(> (+ start nlen) slen) #f]
    [(= nlen 1) (bounded-find-char s (string-ref needle 0) start slen)]
    [(= nlen 2)
     (define c0 (string-ref needle 0))
     (define c1 (string-ref needle 1))
     (define limit (- slen 2))
     (define i start)
     (define found #f)
     (let quick ([k 0])
       (when (and (< k 64) (<= i limit) (not found))
         (if (and (char=? (string-ref s i) c0)
                  (char=? (string-ref s (+ i 1)) c1))
             (set! found i)
             (begin
               (set! i (+ i 1))
               (quick (+ k 1))))))
     (when (and (not found) (<= i limit))
       (run-iterative
        (lambda () (and (not found) (<= i limit)))
        (lambda ()
          (let inner ([k 0])
            (when (and (< k 128) (<= i limit) (not found))
              (if (and (char=? (string-ref s i) c0)
                       (char=? (string-ref s (+ i 1)) c1))
                  (set! found i)
                  (begin
                    (set! i (+ i 1))
                    (inner (+ k 1)))))))))
     found]
    [else
     (define c0 (string-ref needle 0))
     (define limit (- slen nlen))
     (define i start)
     (define found #f)
     (run-iterative
      (lambda () (and (not found) (<= i limit)))
      (lambda ()
        (let inner ([k 0])
          (when (and (< k 128) (<= i limit) (not found))
            (if (and (char=? (string-ref s i) c0)
                     (string=? (substring s i (+ i nlen)) needle))
                (set! found i)
                (begin
                  (set! i (+ i 1))
                  (inner (+ k 1))))))))
     found]))

(define (str-downcase s)
  (string-downcase s))

(define (str-trim s)
  (define len (string-length s))
  (define start 0)
  (run-iterative
   (lambda () (and (< start len) (char-whitespace? (string-ref s start))))
   (lambda ()
     (let inner ([k 0])
       (when (and (< k 32) (< start len) (char-whitespace? (string-ref s start)))
         (set! start (+ start 1))
         (inner (+ k 1))))))
  (define end len)
  (run-iterative
   (lambda () (and (> end start) (char-whitespace? (string-ref s (- end 1)))))
   (lambda ()
     (let inner ([k 0])
       (when (and (< k 32) (> end start) (char-whitespace? (string-ref s (- end 1))))
         (set! end (- end 1))
         (inner (+ k 1))))))
  (if (<= end start)
      ""
      (substring s start end)))

(define (str-split-ws s)
  (define len (string-length s))
  (define i 0)
  (define start #f)
  (define acc '())
  (run-iterative
   (lambda () (< i len))
   (lambda ()
     (let inner ([k 0])
       (when (and (< k 32) (< i len))
         (cond
           [(char-whitespace? (string-ref s i))
            (when start
              (set! acc (cons (substring s start i) acc))
              (set! start #f))]
           [else
            (unless start (set! start i))])
         (set! i (+ i 1))
         (inner (+ k 1))))))
  (when start
    (set! acc (cons (substring s start len) acc)))
  (safe-reverse acc))

(define (str-split-char s ch)
  (define len (string-length s))
  (cond
    [(= len 0) (list "")]
    [else
     (define start 0)
     (define done? #f)
     (define acc '())
     (run-iterative
      (lambda () (not done?))
      (lambda ()
        (let inner ([k 0])
          (when (and (< k 16) (not done?))
            (define pos (bounded-find-char s ch start len))
            (cond
              [pos
               (set! acc (cons (substring s start pos) acc))
               (set! start (+ pos 1))
               (inner (+ k 1))]
              [else
               (set! acc (cons (substring s start len) acc))
               (set! done? #t)])))))
     (safe-reverse acc)]))

(define (str-join parts sep)
  (cond
    [(null? parts) ""]
    [(null? (cdr parts)) (car parts)]
    [else
     (define cur (cdr parts))
     (define chunks (list (car parts)))
     (run-iterative
      (lambda () (pair? cur))
      (lambda ()
        (let inner ([k 0])
          (when (and (< k 16) (pair? cur))
            (set! chunks (cons (car cur) (cons sep chunks)))
            (set! cur (cdr cur))
            (inner (+ k 1))))))
     (safe-string-append (safe-reverse chunks))]))

(define (str-prefix? s prefix)
  (define slen (string-length s))
  (define plen (string-length prefix))
  (and (>= slen plen)
       (string=? (substring s 0 plen) prefix)))

(define (str-contains? haystack needle)
  (if (bounded-find-substr haystack needle 0) #t #f))

(define (merge-sorted-by xs ys lte?)
  (define a xs)
  (define b ys)
  (define acc '())
  (run-iterative
   (lambda () (and (pair? a) (pair? b)))
   (lambda ()
     (let inner ([k 0])
       (when (and (< k 32) (pair? a) (pair? b))
         (if (lte? (car a) (car b))
             (begin
               (set! acc (cons (car a) acc))
               (set! a (cdr a)))
             (begin
               (set! acc (cons (car b) acc))
               (set! b (cdr b))))
         (inner (+ k 1))))))
  (let ([rem (if (pair? a) a b)])
    (run-iterative
     (lambda () (pair? rem))
     (lambda ()
       (let inner ([k 0])
         (when (and (< k 32) (pair? rem))
           (set! acc (cons (car rem) acc))
           (set! rem (cdr rem))
           (inner (+ k 1)))))))
  (safe-reverse acc))

(define (split-list-half lst n)
  (define half (quotient n 2))
  (define cur lst)
  (define left-acc '())
  (define i 0)
  (run-iterative
   (lambda () (and (< i half) (pair? cur)))
   (lambda ()
     (let inner ([k 0])
       (when (and (< k 32) (< i half) (pair? cur))
         (set! left-acc (cons (car cur) left-acc))
         (set! cur (cdr cur))
         (set! i (+ i 1))
         (inner (+ k 1))))))
  (values (safe-reverse left-acc) half cur (- n half)))

(define (safe-merge-sort lst lte?)
  (define (msort xs n)
    (cond
      [(<= n 1) xs]
      [else
       (define-values (left ln right rn) (split-list-half xs n))
       (merge-sorted-by (msort left ln) (msort right rn) lte?)]))
  (msort lst (safe-length lst)))

(define (sort-strings-asc strs)
  (safe-merge-sort strs string<=?))

(define (slugify-alnum-string raw)
  (define lower (string-downcase (str-trim raw)))
  (define len (string-length lower))
  (define (keep-char? c)
    (or (char-alphabetic? c) (char-numeric? c)))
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
           [(keep-char? c)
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

(define (normalize-id x)
  (define raw
    (cond
      [(symbol? x) (symbol->string x)]
      [(string? x) x]
      [(list? x)
       (str-join
        (safe-map (lambda (v) (if (symbol? v) (symbol->string v) (format "~a" v))) x)
        "-")]
      [else (format "~a" x)]))
  (define slug (slugify-alnum-string raw))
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
  (define cur pairs)
  (define h (hasheq))
  (run-iterative
   (lambda () (pair? cur))
   (lambda ()
     (let inner ([k 0])
       (when (and (< k 32) (pair? cur))
         (set! h (hash-set h (caar cur) (cdar cur)))
         (set! cur (cdr cur))
         (inner (+ k 1))))))
  h)

(define (hasheq->alist h)
  (hash-map h cons))

(define (normalized-user-sym v)
  (cond
    [(not v) #f]
    [(symbol? v) (normalize-id v)]
    [(string? v)
     (if (string=? (str-trim v) "") #f (normalize-id v))]
    [else #f]))

;; Portable integer/decimal number parser for both native Racket CS and RacketScript ES6 JS.
;; Preserves exact integers when no decimal point is present, and computes IEEE-754 flonums
;; without relying on RacketScript's integer-only string->number.
(define (parse-lsl-number raw-num)
  (define n (string-length raw-num))
  (cond
    [(= n 0) #f]
    [else
     (define neg? (char=? (string-ref raw-num 0) #\-))
     (define start (if neg? 1 0))
     (cond
       [(>= start n) #f]
       [else
        (define idx start)
        (define int-part 0)
        (define int-len 0)
        (define ok? #t)
        (define saw-dot? #f)
        (run-iterative
         (lambda () (and ok? (not saw-dot?) (< idx n)))
         (lambda ()
           (let int-inner ([k 0])
             (when (and (< k 32) ok? (not saw-dot?) (< idx n))
               (define ch (string-ref raw-num idx))
               (cond
                 [(char=? ch #\.)
                  (set! saw-dot? #t)
                  (set! idx (+ idx 1))]
                 [else
                  (define code (char->integer ch))
                  (if (and (>= code 48) (<= code 57))
                      (begin
                        (set! int-part (+ (* int-part 10) (- code 48)))
                        (set! int-len (+ int-len 1))
                        (set! idx (+ idx 1))
                        (int-inner (+ k 1)))
                      (set! ok? #f))])))))
        (cond
          [(or (not ok?) (= int-len 0)) #f]
          [(not saw-dot?)
           (if (and neg? (not (= int-part 0)))
               (- int-part)
               int-part)]
          [(>= idx n) #f]
          [else
           (define frac-part 0)
           (define frac-len 0)
           (define frac-float 0.0)
           (define place 1.0)
           (run-iterative
            (lambda () (and ok? (< idx n)))
            (lambda ()
              (let frac-inner ([k 0])
                (when (and (< k 32) ok? (< idx n))
                  (define code (char->integer (string-ref raw-num idx)))
                  (if (and (>= code 48) (<= code 57))
                      (let ([d (- code 48)])
                        (when (< frac-len 15)
                          (set! frac-part (+ (* frac-part 10) d)))
                        (when (<= place 1e20)
                          (set! place (* place 10.0))
                          (set! frac-float (+ frac-float (/ d place))))
                        (set! frac-len (+ frac-len 1))
                        (set! idx (+ idx 1))
                        (frac-inner (+ k 1)))
                      (set! ok? #f))))))
           (cond
             [(or (not ok?) (= frac-len 0)) #f]
             [else
              (define mag
                (if (<= (+ int-len frac-len) 15)
                    (let ([scale (expt 10 frac-len)])
                      (/ (+ (* int-part scale) frac-part) (* 1.0 scale)))
                    (+ (* 1.0 int-part) frac-float)))
              (if (and neg? (not (= mag 0)))
                  (- mag)
                  mag)])])])]))
