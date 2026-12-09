#lang racket/base

;; Portable HTML5 <-> SXML parser, serializer, entity codec, and XSS sanitizer.
;; Strictly #lang racket/base for identical Racket CS and RacketScript execution.

(require "strings.rkt")

(provide
 parse-html->sxml
 sxml->html-string
 escape-html-text
 unescape-html-entities
 is-safe-template-url?
 sanitize-structure-html)

;; ---------------------------------------------------------------------------
;; Constants & Character Predicates
;; ---------------------------------------------------------------------------

(define VOID-ELEMENTS
  '(area base br col embed hr img input link meta param source track wbr))

(define RAW-TEXT-ELEMENTS
  '(script style textarea title))

(define URL-ATTRS
  '(href src action formaction))

(define (ascii-alpha-code? c)
  (or (and (>= c 65) (<= c 90))
      (and (>= c 97) (<= c 122))))

(define (ascii-digit-code? c)
  (and (>= c 48) (<= c 57)))

(define (ascii-alnum-code? c)
  (or (ascii-alpha-code? c) (ascii-digit-code? c)))

(define (ascii-hex-val ch)
  (define c (char->integer ch))
  (cond
    [(and (>= c 48) (<= c 57)) (- c 48)]
    [(and (>= c 65) (<= c 70)) (+ 10 (- c 65))]
    [(and (>= c 97) (<= c 102)) (+ 10 (- c 97))]
    [else #f]))

(define (tag-name-char? ch)
  (define c (char->integer ch))
  (or (ascii-alnum-code? c) (= c 58) (= c 45))) ; : or -

(define (attr-delim-char? ch)
  (or (char-whitespace? ch)
      (char=? ch #\=)
      (char=? ch #\/)
      (char=? ch #\>)))

(define (on-event-attr-name? lower-name)
  (define len (string-length lower-name))
  (and (>= len 2)
       (string=? (substring lower-name 0 2) "on")
       (let ([ok? #t]
             [i 2])
         (run-iterative
          (lambda () (and ok? (< i len)))
          (lambda ()
            (let inner ([k 0])
              (when (and (< k 32) ok? (< i len))
                (define c (char->integer (string-ref lower-name i)))
                (if (or (and (>= c 97) (<= c 122))
                        (ascii-digit-code? c)
                        (= c 95)
                        (= c 45))
                    (begin
                      (set! i (+ i 1))
                      (inner (+ k 1)))
                    (set! ok? #f))))))
         ok?)))

(define (val->plain-string v)
  (cond
    [(string? v) v]
    [(or (null? v) (void? v) (eq? v #f)) ""]
    [(eq? v #t) "true"]
    [(symbol? v) (symbol->string v)]
    [(number? v) (number->string v)]
    [else (format "~a" v)]))

;; ---------------------------------------------------------------------------
;; HTML Escaping & Entity Unescaping
;; ---------------------------------------------------------------------------

(define (escape-html-text val)
  (define s (val->plain-string val))
  (define len (string-length s))
  (define i 0)
  (define seg-start 0)
  (define chunks '())
  (run-iterative
   (lambda () (< i len))
   (lambda ()
     (let inner ([k 0])
       (when (and (< k 64) (< i len))
         (define ch (string-ref s i))
         (define repl
           (cond
             [(char=? ch #\&) "&amp;"]
             [(char=? ch #\<) "&lt;"]
             [(char=? ch #\>) "&gt;"]
             [(char=? ch #\") "&quot;"]
             [(char=? ch #\') "&#39;"]
             [else #f]))
         (when repl
           (when (> i seg-start)
             (set! chunks (cons (substring s seg-start i) chunks)))
           (set! chunks (cons repl chunks))
           (set! seg-start (+ i 1)))
         (set! i (+ i 1))
         (inner (+ k 1))))))
  (cond
    [(null? chunks) s]
    [else
     (when (> len seg-start)
       (set! chunks (cons (substring s seg-start len) chunks)))
     (safe-string-append (safe-reverse chunks))]))

(define NAMED-ENTITY-TABLE
  (hash
   "amp" "&"
   "lt" "<"
   "gt" ">"
   "quot" "\""
   "apos" "'"
   "nbsp" "\u00a0"
   "copy" "\u00a9"
   "reg" "\u00ae"
   "trade" "\u2122"
   "mdash" "\u2014"
   "ndash" "\u2013"
   "hellip" "\u2026"
   "lsquo" "\u2018"
   "rsquo" "\u2019"
   "ldquo" "\u201c"
   "rdquo" "\u201d"
   "laquo" "\u00ab"
   "raquo" "\u00bb"
   "bull" "\u2022"
   "middot" "\u00b7"
   "times" "\u00d7"
   "divide" "\u00f7"
   "minus" "\u2212"
   "plusmn" "\u00b1"
   "sect" "\u00a7"
   "para" "\u00b6"
   "deg" "\u00b0"
   "euro" "\u20ac"
   "pound" "\u00a3"
   "yen" "\u00a5"
   "cent" "\u00a2"
   "rarr" "\u2192"
   "larr" "\u2190"
   "uarr" "\u2191"
   "darr" "\u2193"))

(define (parse-decimal-entity s start end)
  (cond
    [(>= start end) #f]
    [else
     (define acc 0)
     (define ok? #t)
     (let loop ([i start])
       (when (and ok? (< i end))
         (define c (char->integer (string-ref s i)))
         (if (ascii-digit-code? c)
             (begin
               (set! acc (+ (* acc 10) (- c 48)))
               (when (> acc #x10FFFF) (set! ok? #f))
               (loop (+ i 1)))
             (set! ok? #f))))
     (and ok? acc)]))

(define (parse-hex-entity s start end)
  (cond
    [(>= start end) #f]
    [else
     (define acc 0)
     (define ok? #t)
     (let loop ([i start])
       (when (and ok? (< i end))
         (define v (ascii-hex-val (string-ref s i)))
         (if v
             (begin
               (set! acc (+ (* acc 16) v))
               (when (> acc #x10FFFF) (set! ok? #f))
               (loop (+ i 1)))
             (set! ok? #f))))
     (and ok? acc)]))

(define (codepoint->entity-string cp)
  (cond
    [(not cp) #f]
    [(= cp 0) "\uFFFD"]
    [(and (>= cp #xD800) (<= cp #xDFFF)) "\uFFFD"]
    [(<= cp #x10FFFF) (string (integer->char cp))]
    [else #f]))

(define (valid-named-entity-body? s start end)
  (and (> end start)
       (ascii-alpha-code? (char->integer (string-ref s start)))
       (let loop ([i (+ start 1)])
         (cond
           [(>= i end) #t]
           [(ascii-alnum-code? (char->integer (string-ref s i))) (loop (+ i 1))]
           [else #f]))))

;; Decodes known named & numeric HTML entities in `s`.
;; If `preserve-unknown-as-sxml?` is #t, returns a list of strings and `(& sym)` nodes;
;; otherwise returns a single string with unknown entities preserved verbatim.
(define (decode-entities-internal s preserve-unknown-as-sxml?)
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
     (define amp (bounded-find-char s #\& i len))
     (cond
       [(not amp)
        (set! i len)]
       [else
        (define limit (min len (+ amp 32)))
        (define semi (bounded-find-char s #\; (+ amp 1) limit))
        (cond
          [(not semi)
           (set! i (+ amp 1))]
          [else
           (define body-start (+ amp 1))
           (define decoded #f)
           (define unknown-sym #f)
           (cond
             [(and (< body-start semi) (char=? (string-ref s body-start) #\#))
              (define num-start (+ body-start 1))
              (define cp
                (if (and (< num-start semi)
                         (or (char=? (string-ref s num-start) #\x)
                             (char=? (string-ref s num-start) #\X)))
                    (parse-hex-entity s (+ num-start 1) semi)
                    (parse-decimal-entity s num-start semi)))
              (set! decoded (codepoint->entity-string cp))]
             [(valid-named-entity-body? s body-start semi)
              (define name (substring s body-start semi))
              (define hit (hash-ref NAMED-ENTITY-TABLE name #f))
              (if hit
                  (set! decoded hit)
                  (when preserve-unknown-as-sxml?
                    (set! unknown-sym (string->symbol name))))])
           (cond
             [decoded
              (flush-seg! amp)
              (set! chunks (cons decoded chunks))
              (set! seg-start (+ semi 1))
              (set! i (+ semi 1))]
             [unknown-sym
              (flush-seg! amp)
              (set! chunks (cons (list '& unknown-sym) chunks))
              (set! seg-start (+ semi 1))
              (set! i (+ semi 1))]
             [else
              (set! i (+ amp 1))])])])))
  (flush-seg! len)
  (if preserve-unknown-as-sxml?
      (merge-adjacent-strings (safe-reverse chunks))
      (if (null? chunks)
          s
          (safe-string-append (safe-reverse chunks)))))

(define (merge-adjacent-strings nodes)
  (define cur nodes)
  (define str-run '())
  (define out '())
  (define (flush-run!)
    (when (pair? str-run)
      (define combined (safe-string-append (safe-reverse str-run)))
      (unless (string=? combined "")
        (set! out (cons combined out)))
      (set! str-run '())))
  (run-iterative
   (lambda () (pair? cur))
   (lambda ()
     (let inner ([k 0])
       (when (and (< k 64) (pair? cur))
         (define n (car cur))
         (if (string? n)
             (set! str-run (cons n str-run))
             (begin
               (flush-run!)
               (set! out (cons n out))))
         (set! cur (cdr cur))
         (inner (+ k 1))))))
  (flush-run!)
  (safe-reverse out))

(define (unescape-html-entities str)
  (decode-entities-internal (val->plain-string str) #f))

;; ---------------------------------------------------------------------------
;; URL Safety Validation
;; ---------------------------------------------------------------------------

(define (has-control-chars? s)
  (define len (string-length s))
  (define found? #f)
  (define i 0)
  (run-iterative
   (lambda () (and (not found?) (< i len)))
   (lambda ()
     (let inner ([k 0])
       (when (and (< k 64) (not found?) (< i len))
         (define c (char->integer (string-ref s i)))
         (if (or (<= c 31) (= c 127))
             (set! found? #t)
             (begin
               (set! i (+ i 1))
               (inner (+ k 1))))))))
  found?)

(define (valid-mailto-url? clean)
  (define len (string-length clean))
  (define start 7) ; after "mailto:"
  (define at-pos (bounded-find-char clean #\@ start len))
  (cond
    [(or (not at-pos) (= at-pos start)) #f]
    [else
     (define has-ws-before? #f)
     (let loop1 ([i start])
       (when (and (not has-ws-before?) (< i at-pos))
         (when (char-whitespace? (string-ref clean i))
           (set! has-ws-before? #t))
         (loop1 (+ i 1))))
     (if has-ws-before?
         #f
         (let ([after-at (+ at-pos 1)]
               [dot-pos #f]
               [bad? #f])
           (let loop2 ([i after-at])
             (when (and (not bad?) (< i len))
               (define ch (string-ref clean i))
               (cond
                 [(or (char-whitespace? ch) (char=? ch #\@))
                  (set! bad? #t)]
                 [(char=? ch #\.)
                  (unless dot-pos (set! dot-pos i))
                  (loop2 (+ i 1))]
                 [else
                  (loop2 (+ i 1))])))
           (and (not bad?)
                dot-pos
                (> dot-pos after-at)
                (>= (- len (+ dot-pos 1)) 2))))]))

(define (base64-chars-only? s start)
  (define len (string-length s))
  (cond
    [(>= start len) #f]
    [else
     (define ok? #t)
     (define i start)
     (run-iterative
      (lambda () (and ok? (< i len)))
      (lambda ()
        (let inner ([k 0])
          (when (and (< k 64) ok? (< i len))
            (define ch (string-ref s i))
            (define c (char->integer ch))
            (if (or (ascii-alnum-code? c)
                    (char=? ch #\+)
                    (char=? ch #\/)
                    (char=? ch #\=))
                (begin
                  (set! i (+ i 1))
                  (inner (+ k 1)))
                (set! ok? #f))))))
     ok?]))

(define (valid-data-image-url? lower)
  (define prefixes
    '("data:image/png;base64,"
      "data:image/jpeg;base64,"
      "data:image/webp;base64,"))
  (let loop ([ps prefixes])
    (cond
      [(null? ps) #f]
      [(str-prefix? lower (car ps))
       (base64-chars-only? lower (string-length (car ps)))]
      [else (loop (cdr ps))])))

(define (has-uri-scheme? lower)
  (define len (string-length lower))
  (and (> len 0)
       (let ([c0 (char->integer (string-ref lower 0))])
         (and (>= c0 97) (<= c0 122)
              (let loop ([i 1])
                (cond
                  [(>= i len) #f]
                  [(char=? (string-ref lower i) #\:) #t]
                  [else
                   (define ch (string-ref lower i))
                   (define c (char->integer ch))
                   (if (or (and (>= c 97) (<= c 122))
                           (ascii-digit-code? c)
                           (char=? ch #\+)
                           (char=? ch #\.)
                           (char=? ch #\-))
                       (loop (+ i 1))
                       #f)]))))))

(define (is-safe-template-url? raw-url)
  (define clean (str-trim (val->plain-string raw-url)))
  (cond
    [(string=? clean "") #t]
    [(has-control-chars? clean) #f]
    [(or (str-prefix? clean "#")
         (str-prefix? clean "?")
         (str-prefix? clean "/")
         (str-prefix? clean "./")
         (str-prefix? clean "../"))
     (not (str-prefix? clean "//"))]
    [else
     (define lower (str-downcase clean))
     (cond
       [(str-prefix? lower "mailto:") (valid-mailto-url? clean)]
       [(str-prefix? lower "data:") (valid-data-image-url? lower)]
       [(has-uri-scheme? lower)
        (or (str-prefix? lower "https://")
            (str-prefix? lower "http://"))]
       [else
        (and (not (str-contains? lower "javascript:"))
             (not (str-contains? lower "vbscript:")))])]))

;; ---------------------------------------------------------------------------
;; HTML5 String-Indexed Parser -> SXML
;; ---------------------------------------------------------------------------

(define (skip-ws s i len)
  (let loop ([idx i])
    (if (and (< idx len) (char-whitespace? (string-ref s idx)))
        (loop (+ idx 1))
        idx)))

(define (parse-attributes-from-slice raw-attrs)
  (define len (string-length raw-attrs))
  (define i 0)
  (define attrs-rev '())
  (run-iterative
   (lambda () (< i len))
   (lambda ()
     (set! i (skip-ws raw-attrs i len))
     (when (< i len)
       (cond
         [(char=? (string-ref raw-attrs i) #\/)
          (set! i (+ i 1))]
         [else
          (define name-start i)
          (let name-loop ()
            (when (and (< i len) (not (attr-delim-char? (string-ref raw-attrs i))))
              (set! i (+ i 1))
              (name-loop)))
          (define raw-name (substring raw-attrs name-start i))
          (cond
            [(string=? raw-name "")
             (set! i len)]
            [else
             (set! i (skip-ws raw-attrs i len))
             (define attr-val #t)
             (when (and (< i len) (char=? (string-ref raw-attrs i) #\=))
               (set! i (skip-ws raw-attrs (+ i 1) len))
               (cond
                 [(and (< i len)
                       (or (char=? (string-ref raw-attrs i) #\")
                           (char=? (string-ref raw-attrs i) #\')))
                  (define quote-ch (string-ref raw-attrs i))
                  (set! i (+ i 1))
                  (define val-start i)
                  (define qend (bounded-find-char raw-attrs quote-ch val-start len))
                  (define val-end (or qend len))
                  (set! attr-val (unescape-html-entities (substring raw-attrs val-start val-end)))
                  (set! i (if qend (+ qend 1) len))]
                 [else
                  (define val-start i)
                  (let val-loop ()
                    (when (and (< i len)
                               (not (char-whitespace? (string-ref raw-attrs i)))
                               (not (char=? (string-ref raw-attrs i) #\>)))
                      (set! i (+ i 1))
                      (val-loop)))
                  (set! attr-val (unescape-html-entities (substring raw-attrs val-start i)))]))
             (define lower (str-downcase raw-name))
             (unless (on-event-attr-name? lower)
               (set! attrs-rev (cons (list (string->symbol lower) attr-val) attrs-rev)))])]))))
  (safe-reverse attrs-rev))

(define (starts-with-ci? s idx prefix-lower)
  (define plen (string-length prefix-lower))
  (define slen (string-length s))
  (and (<= (+ idx plen) slen)
       (string=? (str-downcase (substring s idx (+ idx plen))) prefix-lower)))

(define (find-closing-raw-tag s tag-lower start)
  (define len (string-length s))
  (define tlen (string-length tag-lower))
  (define i start)
  (define hit-start #f)
  (define hit-end #f)
  (run-iterative
   (lambda () (and (not hit-start) (< i len)))
   (lambda ()
     (define pos (bounded-find-substr s "</" i len))
     (cond
       [(not pos)
        (set! i len)]
       [(starts-with-ci? s (+ pos 2) tag-lower)
        (define after (skip-ws s (+ pos 2 tlen) len))
        (if (and (< after len) (char=? (string-ref s after) #\>))
            (begin
              (set! hit-start pos)
              (set! hit-end (+ after 1)))
            (set! i (+ pos 2)))]
       [else
        (set! i (+ pos 2))])))
  (if hit-start
      (values hit-start hit-end)
      (values len len)))

(define (scan-tag-name s start len)
  (if (and (< start len) (ascii-alpha-code? (char->integer (string-ref s start))))
      (let loop ([i (+ start 1)])
        (if (and (< i len) (tag-name-char? (string-ref s i)))
            (loop (+ i 1))
            (substring s start i)))
      #f))

(define (scan-tag-end s start len)
  (define i start)
  (define quote-ch #f)
  (define found #f)
  (run-iterative
   (lambda () (and (not found) (< i len)))
   (lambda ()
     (let inner ([k 0])
       (when (and (< k 64) (not found) (< i len))
         (define ch (string-ref s i))
         (cond
           [quote-ch
            (when (char=? ch quote-ch) (set! quote-ch #f))
            (set! i (+ i 1))
            (inner (+ k 1))]
           [(or (char=? ch #\") (char=? ch #\'))
            (set! quote-ch ch)
            (set! i (+ i 1))
            (inner (+ k 1))]
           [(char=? ch #\>)
            (set! found i)]
           [else
            (set! i (+ i 1))
            (inner (+ k 1))])))))
  found)

(define (raw-attr-slice-self-closing? raw-attrs)
  (define trimmed (str-trim raw-attrs))
  (define tlen (string-length trimmed))
  (and (> tlen 0) (char=? (string-ref trimmed (- tlen 1)) #\/)))

;; Stack frames: (list tag-sym attrs children-rev)
(define (finalize-frame frame)
  (define tag-sym (car frame))
  (define attrs (cadr frame))
  (define children (merge-adjacent-strings (safe-reverse (caddr frame))))
  (if (null? attrs)
      (cons tag-sym children)
      (cons tag-sym (cons (cons '@ attrs) children))))

(define (push-child-nodes! stack-box nodes)
  (define stack (unbox stack-box))
  (define top (car stack))
  (define cur nodes)
  (define ch-rev (caddr top))
  (run-iterative
   (lambda () (pair? cur))
   (lambda ()
     (let inner ([k 0])
       (when (and (< k 64) (pair? cur))
         (set! ch-rev (cons (car cur) ch-rev))
         (set! cur (cdr cur))
         (inner (+ k 1))))))
  (set-box! stack-box (cons (list (car top) (cadr top) ch-rev) (cdr stack))))

(define (push-text-slice! stack-box text-str)
  (unless (string=? text-str "")
    (push-child-nodes! stack-box (decode-entities-internal text-str #t))))

(define (pop-until-tag! stack-box close-sym)
  (define stack (unbox stack-box))
  (define found?
    (let search ([cur stack])
      (cond
        [(or (null? cur) (null? (cdr cur))) #f] ; never match root
        [(eq? (caar cur) close-sym) #t]
        [else (search (cdr cur))])))
  (when found?
    (let pop-loop ([cur stack])
      (define frame (car cur))
      (define rest (cdr cur))
      (define elem (finalize-frame frame))
      (define parent (car rest))
      (define updated-parent (list (car parent) (cadr parent) (cons elem (caddr parent))))
      (define next-stack (cons updated-parent (cdr rest)))
      (if (eq? (car frame) close-sym)
          (set-box! stack-box next-stack)
          (pop-loop next-stack)))))

(define (parse-doctype-node s lt stop)
  (define inner (str-trim (substring s (+ lt 2) (if (and (> stop lt) (char=? (string-ref s (- stop 1)) #\>)) (- stop 1) stop))))
  (define parts (str-split-ws inner))
  (cond
    [(or (null? parts) (null? (cdr parts))) '(*DECL* doctype html)]
    [(string=? (str-downcase (cadr parts)) "html")
     (if (null? (cddr parts))
         '(*DECL* doctype html)
         (cons '*DECL* (cons 'doctype (safe-map string->symbol (cdr parts)))))]
    [else
     (cons '*DECL* (cons 'doctype (safe-map string->symbol (cdr parts))))]))

(define (parse-html->sxml html #:allow-scripts? [allow-scripts? #f])
  (define src (val->plain-string html))
  (define len (string-length src))
  (define stack-box (box (list (list '*TOP* '() '()))))
  (define i 0)
  (run-iterative
   (lambda () (< i len))
   (lambda ()
     (define lt (bounded-find-char src #\< i len))
     (cond
       [(not lt)
        (push-text-slice! stack-box (substring src i len))
        (set! i len)]
       [else
        (when (> lt i)
          (push-text-slice! stack-box (substring src i lt)))
        (cond
          ;; Comment <!-- ... -->
          [(starts-with-ci? src lt "<!--")
           (define end (bounded-find-substr src "-->" (+ lt 4) len))
           (define stop (if end (+ end 3) len))
           (define body-end (if end end len))
           (push-child-nodes! stack-box (list (list '*COMMENT* (substring src (+ lt 4) body-end))))
           (set! i stop)]
          ;; Doctype <!doctype ...>
          [(and (starts-with-ci? src lt "<!doctype")
                (or (= (+ lt 9) len)
                    (let ([ch (string-ref src (+ lt 9))])
                      (or (char-whitespace? ch) (char=? ch #\>)))))
           (define gt (bounded-find-char src #\> lt len))
           (define stop (if gt (+ gt 1) len))
           (push-child-nodes! stack-box (list (parse-doctype-node src lt stop)))
           (set! i stop)]
          ;; Processing instruction <? ... ?>
          [(starts-with-ci? src lt "<?")
           (define end (bounded-find-substr src "?>" (+ lt 2) len))
           (define stop (if end (+ end 2) len))
           (set! i stop)]
          ;; Closing tag </tag>
          [(and (< (+ lt 1) len) (char=? (string-ref src (+ lt 1)) #\/))
           (define gt (bounded-find-char src #\> (+ lt 2) len))
           (define stop (if gt (+ gt 1) len))
           (define close-name (str-downcase (str-trim (substring src (+ lt 2) (if gt gt len)))))
           (unless (string=? close-name "")
             (pop-until-tag! stack-box (string->symbol close-name)))
           (set! i stop)]
          [else
           (define tag-name (scan-tag-name src (+ lt 1) len))
           (cond
             [(not tag-name)
              (push-text-slice! stack-box "<")
              (set! i (+ lt 1))]
             [else
              (define attr-start (+ lt 1 (string-length tag-name)))
              (define gt (scan-tag-end src attr-start len))
              (cond
                [(not gt)
                 (push-text-slice! stack-box (substring src lt len))
                 (set! i len)]
                [else
                 (define tag-lower (str-downcase tag-name))
                 (define tag-sym (string->symbol tag-lower))
                 (define raw-attr-slice (substring src attr-start gt))
                 (define void? (if (memq tag-sym VOID-ELEMENTS) #t #f))
                 (define self-closing? (or void? (raw-attr-slice-self-closing? raw-attr-slice)))
                 (define attrs (parse-attributes-from-slice raw-attr-slice))
                 (set! i (+ gt 1))
                 (cond
                   [(and (not allow-scripts?) (eq? tag-sym 'script))
                    (unless self-closing?
                      (define-values (_c-end close-end) (find-closing-raw-tag src "script" i))
                      (set! i close-end))]
                   [(and (not self-closing?) (memq tag-sym RAW-TEXT-ELEMENTS))
                    (define-values (c-end close-end) (find-closing-raw-tag src tag-lower i))
                    (define raw-body (substring src i c-end))
                    (set! i close-end)
                    (define children
                      (cond
                        [(string=? raw-body "") '()]
                        [(or (eq? tag-sym 'title) (eq? tag-sym 'textarea))
                         (decode-entities-internal raw-body #t)]
                        [else (list raw-body)]))
                    (define elem
                      (if (null? attrs)
                          (cons tag-sym children)
                          (cons tag-sym (cons (cons '@ attrs) children))))
                    (push-child-nodes! stack-box (list elem))]
                   [self-closing?
                    (define elem
                      (if (null? attrs)
                          (list tag-sym)
                          (list tag-sym (cons '@ attrs))))
                    (push-child-nodes! stack-box (list elem))]
                   [else
                    (set-box! stack-box (cons (list tag-sym attrs '()) (unbox stack-box)))])])])])])))
  ;; Close any unclosed open elements at EOF
  (let close-rest ()
    (define stack (unbox stack-box))
    (when (pair? (cdr stack))
      (define elem (finalize-frame (car stack)))
      (define parent (cadr stack))
      (define updated-parent (list (car parent) (cadr parent) (cons elem (caddr parent))))
      (set-box! stack-box (cons updated-parent (cddr stack)))
      (close-rest)))
  (define root (car (unbox stack-box)))
  (cons '*TOP* (merge-adjacent-strings (safe-reverse (caddr root)))))

;; ---------------------------------------------------------------------------
;; SXML -> HTML5 Serializer
;; ---------------------------------------------------------------------------

(define (serialize-attr attr)
  (cond
    [(not (pair? attr)) ""]
    [(not (symbol? (car attr))) ""]
    [else
     (define attr-name (symbol->string (car attr)))
     (cond
       [(null? (cdr attr)) (string-append " " attr-name)]
       [else
        (define v (cadr attr))
        (cond
          [(eq? v #t) (string-append " " attr-name)]
          [(or (eq? v #f) (null? v) (void? v)) ""]
          [else (string-append " " attr-name "=\"" (escape-html-text v) "\"")])])]))

(define (serialize-decl node)
  (if (and (pair? (cdr node))
           (memq (cadr node) '(doctype DOCTYPE)))
      (if (or (null? (cddr node))
              (and (null? (cdddr node))
                   (memq (caddr node) '(html HTML))))
          "<!doctype html>\n"
          (string-append "<!doctype "
                         (str-join (safe-map val->plain-string (cddr node)) " ")
                         ">\n"))
      ""))

(define (serialize-entity node)
  (cond
    [(not (pair? (cdr node))) ""]
    [(symbol? (cadr node)) (string-append "&" (symbol->string (cadr node)) ";")]
    [(integer? (cadr node)) (string-append "&#" (number->string (cadr node)) ";")]
    [(string? (cadr node)) (string-append "&" (cadr node) ";")]
    [else ""]))

(define (split-element-parts elem)
  (define rest (cdr elem))
  (if (and (pair? rest) (pair? (car rest)) (eq? (caar rest) '@))
      (values (cdar rest) (cdr rest))
      (values '() rest)))

(define (serialize-node node raw-text?)
  (cond
    [(string? node) (if raw-text? node (escape-html-text node))]
    [(or (eq? node #f) (null? node) (void? node)) ""]
    [(number? node) (number->string node)]
    [(symbol? node) (escape-html-text (symbol->string node))]
    [(not (pair? node)) (escape-html-text (format "~a" node))]
    [(eq? (car node) '*TOP*)
     (serialize-node-list (cdr node) #f)]
    [(eq? (car node) '*DECL*)
     (serialize-decl node)]
    [(eq? (car node) '*COMMENT*) ""]
    [(eq? (car node) '*PI*) ""]
    [(eq? (car node) '*RAW*)
     (if (pair? (cdr node)) (val->plain-string (cadr node)) "")]
    [(eq? (car node) '&)
     (serialize-entity node)]
    [(symbol? (car node))
     (define tag-lower (str-downcase (symbol->string (car node))))
     (define tag-sym (string->symbol tag-lower))
     (define-values (attrs children) (split-element-parts node))
     (define attrs-str (safe-string-append (safe-map serialize-attr attrs)))
     (if (memq tag-sym VOID-ELEMENTS)
         (string-append "<" tag-lower attrs-str ">")
         (let ([children-raw? (if (memq tag-sym '(style script)) #t #f)])
           (string-append "<" tag-lower attrs-str ">"
                          (serialize-node-list children children-raw?)
                          "</" tag-lower ">")))]
    [else
     (serialize-node-list node raw-text?)]))

(define (serialize-node-list nodes raw-text?)
  (safe-string-append
   (safe-map (lambda (n) (serialize-node n raw-text?)) nodes)))

(define (sxml->html-string sxml)
  (cond
    [(null? sxml) ""]
    [(and (pair? sxml) (symbol? (car sxml)))
     (serialize-node sxml #f)]
    [(list? sxml)
     (serialize-node-list sxml #f)]
    [else
     (serialize-node sxml #f)]))

;; ---------------------------------------------------------------------------
;; Structure HTML Sanitizer
;; ---------------------------------------------------------------------------

(define (sanitize-attr attr)
  (cond
    [(not (pair? attr)) #f]
    [(not (symbol? (car attr))) #f]
    [else
     (define lower (str-downcase (symbol->string (car attr))))
     (define lower-sym (string->symbol lower))
     (cond
       [(on-event-attr-name? lower) #f]
       [(memq lower-sym URL-ATTRS)
        (if (or (null? (cdr attr)) (eq? (cadr attr) #t))
            (list lower-sym #t)
            (let ([v (val->plain-string (cadr attr))])
              (list lower-sym (if (is-safe-template-url? v) v "#blocked"))))]
       [else
        (if (null? (cdr attr))
            (list lower-sym #t)
            (list lower-sym (cadr attr)))])]))

(define (sanitize-sxml-node node allow-scripts?)
  (cond
    [(not (pair? node)) (list node)]
    [(memq (car node) '(*COMMENT* *PI* *DECL*)) '()]
    [(eq? (car node) '*TOP*)
     (list (cons '*TOP* (sanitize-sxml-nodes (cdr node) allow-scripts?)))]
    [(or (eq? (car node) '*RAW*) (eq? (car node) '&))
     (list node)]
    [(symbol? (car node))
     (define tag-sym (string->symbol (str-downcase (symbol->string (car node)))))
     (cond
       [(and (not allow-scripts?) (eq? tag-sym 'script)) '()]
       [else
        (define-values (attrs children) (split-element-parts node))
        (define clean-attrs
          (safe-filter (lambda (a) (if a #t #f))
                       (safe-map sanitize-attr attrs)))
        (define clean-children (sanitize-sxml-nodes children allow-scripts?))
        (list
         (if (null? clean-attrs)
             (cons tag-sym clean-children)
             (cons tag-sym (cons (cons '@ clean-attrs) clean-children))))])]
    [else
     (sanitize-sxml-nodes node allow-scripts?)]))

(define (sanitize-sxml-nodes nodes allow-scripts?)
  (define cur nodes)
  (define acc-rev '())
  (run-iterative
   (lambda () (pair? cur))
   (lambda ()
     (let inner ([k 0])
       (when (and (< k 32) (pair? cur))
         (define res (sanitize-sxml-node (car cur) allow-scripts?))
         (safe-for-each (lambda (x) (set! acc-rev (cons x acc-rev))) res)
         (set! cur (cdr cur))
         (inner (+ k 1))))))
  (safe-reverse acc-rev))

(define (sanitize-structure-html raw #:allow-scripts? [allow-scripts? #f])
  (define parsed (parse-html->sxml raw #:allow-scripts? allow-scripts?))
  (define clean (car (sanitize-sxml-node parsed allow-scripts?)))
  (sxml->html-string clean))
