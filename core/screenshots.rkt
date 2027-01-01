#lang racket/base

;; Single-source portable screenshot and gallery helper.
;; Strictly #lang racket/base for identical Racket CS and RacketScript execution.

(require "strings.rkt"
         "world.rkt"
         "world-screenshots-generated.rkt")

(provide
 backdrop->plate-asset
 safe-gallery-url?
 parse-screenshots-prop
 find-splash-target-thing
 collect-screenshots-list)

(define (val->s v)
  (cond
    [(not v) ""]
    [(string? v) v]
    [(symbol? v) (symbol->string v)]
    [(number? v) (number->string v)]
    [else ""]))

(define (flex-prop-ref h sym)
  (cond
    [(not (hash? h)) #f]
    [(hash-has-key? h sym) (hash-ref h sym)]
    [else
     (define s (symbol->string sym))
     (if (hash-has-key? h s) (hash-ref h s) #f)]))

(define (backdrop->plate-asset raw-backdrop)
  (define b (str-downcase (str-trim (val->s raw-backdrop))))
  (cond
    [(or (string=? b "alley.svg") (string=? b "motif:alley")) "./assets/alley-plate.webp"]
    [(or (string=? b "bar.svg") (string=? b "motif:bar")) "./assets/bar-plate.webp"]
    [(or (string=? b "vip.svg") (string=? b "motif:vip")) "./assets/vip-plate.webp"]
    [(or (string=? b "flopperus.svg") (string=? b "motif:flopperus")) "./assets/flopperus-plate.webp"]
    [(or (string=? b "blog.svg") (string=? b "site.svg") (string=? b "wiki.svg") (string=? b "drafts.svg")) "./assets/blog-plate.webp"]
    [(or (string=? b "linkedin.svg") (string=? b "lobby.svg") (string=? b "rolodex.svg") (string=? b "cv.svg")) "./assets/linkedin-plate.webp"]
    [(string=? b "motif:studio") "./assets/starters/studio-desk.webp"]
    [(string=? b "motif:editorial") "./assets/starters/editorial-table.webp"]
    [(string=? b "motif:craft") "./assets/starters/craft-workshop.webp"]
    [(or (string=? b "motif:office") (string=? b "motif:archive")) "./assets/starters/minimal-office.webp"]
    [else #f]))

(define (safe-gallery-url? raw-url)
  (define u (str-trim (val->s raw-url)))
  (define len (string-length u))
  (define has-bad-ws? #f)
  (define i 0)
  (run-iterative
   (lambda () (and (not has-bad-ws?) (< i len)))
   (lambda ()
     (let inner ([k 0])
       (when (and (< k 32) (not has-bad-ws?) (< i len))
         (when (<= (char->integer (string-ref u i)) 32)
           (set! has-bad-ws? #t))
         (set! i (+ i 1))
         (inner (+ k 1))))))
  (and (> len 0)
       (not has-bad-ws?)
       (not (str-contains? u ".."))
       (let ([low (str-downcase u)])
         (and (not (str-prefix? low "javascript:"))
              (not (str-prefix? low "data:"))
              (not (str-prefix? low "vbscript:"))
              (not (str-prefix? low "blob:"))
              (not (str-prefix? low "file:"))))
       (or (str-prefix? u "./assets/")
           (str-prefix? u "https://"))))

(define (parse-screenshots-prop raw)
  (cond
    [(not (string? raw)) '()]
    [(string=? (str-trim raw) "") '()]
    [else
     (define raw-lines (str-split-char raw #\newline))
     (define entries '())
     (safe-for-each
      (lambda (ln)
        (define trimmed-ln (str-trim ln))
        (when (not (string=? trimmed-ln ""))
          (if (str-contains? trimmed-ln ",")
              (safe-for-each
               (lambda (seg)
                 (define tseg (str-trim seg))
                 (when (not (string=? tseg ""))
                   (set! entries (cons tseg entries))))
               (str-split-char trimmed-ln #\,))
              (set! entries (cons trimmed-ln entries)))))
      raw-lines)
     (define out '())
     (define seen '())
     (safe-for-each
      (lambda (entry)
        (define parts (str-split-char entry #\|))
        (define src (str-trim (car parts)))
        (define cap (if (pair? (cdr parts)) (str-trim (cadr parts)) ""))
        (when (and (safe-gallery-url? src) (not (member src seen)))
          (set! seen (cons src seen))
          (set! out (cons (cons src cap) out))))
      (safe-reverse entries))
     (safe-reverse out)]))

(define (item-properties item)
  (cond
    [(thing-inst? item) (thing-inst-properties item)]
    [(hash? item)
     (define p (flex-prop-ref item 'properties))
     (if (hash? p) p (hasheq))]
    [else (hasheq)]))

(define (item-id-str item)
  (cond
    [(thing-inst? item) (symbol->string (thing-inst-id item))]
    [(hash? item) (val->s (flex-prop-ref item 'id))]
    [else ""]))

(define (item-name-str item)
  (cond
    [(thing-inst? item) (thing-inst-name item)]
    [(hash? item) (val->s (flex-prop-ref item 'name))]
    [else ""]))

(define (find-splash-target-thing spec target-str)
  (define clean (str-downcase (str-trim (val->s target-str))))
  (cond
    [(string=? clean "") #f]
    [else
     (let loop ([ts (world-spec-initial-things spec)])
       (cond
         [(null? ts) #f]
         [else
          (define t (car ts))
          (define props (thing-inst-properties t))
          (define slug (str-downcase (str-trim (val->s (flex-prop-ref props 'slug)))))
          (define id-str (str-downcase (symbol->string (thing-inst-id t))))
          (define nm-str (str-downcase (str-trim (thing-inst-name t))))
          (if (or (string=? slug clean) (string=? id-str clean) (string=? nm-str clean))
              t
              (loop (cdr ts)))]))]))

(define (explicit-items-from-thing item)
  (if (not item)
      '()
      (let ([props (item-properties item)]
            [seen '()]
            [acc '()])
        (safe-for-each
         (lambda (key)
           (define raw (flex-prop-ref props key))
           (when (string? raw)
             (safe-for-each
              (lambda (pair)
                (when (not (member (car pair) seen))
                  (set! seen (cons (car pair) seen))
                  (set! acc (cons pair acc))))
              (parse-screenshots-prop raw))))
         '(screenshots gallery))
        (safe-reverse acc))))

(define (collect-screenshots-list #:world-id [world-id ""]
                                  #:target-thing [target-thing #f]
                                  #:things [things '()]
                                  #:rooms [rooms '()]
                                  #:allow-backdrop-fallback? [allow-backdrop-fallback? #t])
  ;; Tier 1: explicit screenshots/gallery property on target thing
  (define direct (explicit-items-from-thing target-thing))
  (cond
    [(pair? direct) direct]
    [else
     ;; Also check route/list items when no direct target thing had screenshots
     (define from-things
       (let ([seen '()] [acc '()])
         (when (not target-thing)
           (safe-for-each
            (lambda (it)
              (safe-for-each
               (lambda (pair)
                 (when (not (member (car pair) seen))
                   (set! seen (cons (car pair) seen))
                   (set! acc (cons pair acc))))
               (explicit-items-from-thing it)))
            things))
         (safe-reverse acc)))
     (cond
       [(pair? from-things) from-things]
       [else
        ;; Tier 2: generated screenshot manifest from capture-world-screenshots.mjs
        (define gen
          (if (and (string? world-id)
                   (not (string=? (str-trim world-id) ""))
                   (hash? generated-world-screenshots))
              (let ([raw-list (hash-ref generated-world-screenshots world-id '())])
                (if (list? raw-list)
                    (safe-filter
                     (lambda (p) (and (pair? p) (string? (car p)) (safe-gallery-url? (car p))))
                     raw-list)
                    '()))
              '()))
        (cond
          [(pair? gen) gen]
          [(not allow-backdrop-fallback?) '()]
          [else
           ;; Tier 3: deduplicated room backdrop plates
           (define seen '())
           (define acc '())
           (safe-for-each
            (lambda (r)
              (define b (if (room-def? r) (room-def-backdrop r) (flex-prop-ref r 'backdrop)))
              (define nm (if (room-def? r) (room-def-name r) (val->s (flex-prop-ref r 'name))))
              (define plate (backdrop->plate-asset b))
              (when (and plate (not (member plate seen)))
                (set! seen (cons plate seen))
                (set! acc (cons (cons plate (if (string=? nm "") "Scene" nm)) acc))))
            rooms)
           (safe-reverse acc)])])]))
