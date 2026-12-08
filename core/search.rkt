#lang racket/base

(require "world.rkt"
         "format.rkt")

(provide
 (struct-out search-hit)
 search-world)

;; ---------------------------------------------------------------------------
;; Search Hit Struct (Racket v9.3 + RacketScript Portable)
;; ---------------------------------------------------------------------------

(struct search-hit (id kind title room-id score snippet) #:transparent)

;; ---------------------------------------------------------------------------
;; Pure Helpers
;; ---------------------------------------------------------------------------

(define (as-search-sym v)
  (cond
    [(not v) #f]
    [(symbol? v) v]
    [(string? v)
     (let ([trimmed (str-trim v)])
       (if (string=? trimmed "")
           #f
           (normalize-id trimmed)))]
    [else #f]))

(define (prop-val->text v)
  (cond
    [(string? v) v]
    [(number? v) (number->string v)]
    [(boolean? v) (if v "true" "false")]
    [(symbol? v) (symbol->string v)]
    [(list? v) (str-join (safe-map prop-val->text v) " ")]
    [(not v) ""]
    [else (format "~a" v)]))

(define (sort-prop-pairs pairs)
  (safe-merge-sort
   pairs
   (lambda (a b)
     (string<=? (symbol->string (car a))
                (symbol->string (car b))))))

(define (matches-kind-filter? spec t filter-sym)
  (if (not filter-sym)
      #t
      (let ([tk (thing-inst-kind t)])
        (or (world-kind-is-a? spec tk filter-sym)
            (and (not (world-kind-def spec filter-sym))
                 (world-kind-is-a? spec tk (singularize-kind-token filter-sym)))))))

(define (count-matching-terms text-lower terms)
  (let loop ([ts terms] [n 0])
    (cond
      [(null? ts) n]
      [(str-contains? text-lower (car ts))
       (loop (cdr ts) (+ n 1))]
      [else (loop (cdr ts) n)])))

(define (all-terms-present? fields-lower terms)
  (let loop ([ts terms])
    (cond
      [(null? ts) #t]
      [else
       (define term (car ts))
       (define found?
         (let check ([fs fields-lower])
           (cond
             [(null? fs) #f]
             [(str-contains? (car fs) term) #t]
             [else (check (cdr fs))])))
       (if found?
           (loop (cdr ts))
           #f)])))

(define (find-substring-ci haystack needle)
  (define h-lower (str-downcase haystack))
  (define n-lower (str-downcase needle))
  (if (= (string-length n-lower) 0)
      #f
      (bounded-find-substr h-lower n-lower 0)))

(define (find-best-match-span text query-lower terms)
  (define h-lower (str-downcase text))
  (define full-idx
    (if (= (string-length query-lower) 0)
        #f
        (bounded-find-substr h-lower query-lower 0)))
  (if full-idx
      (values full-idx (string-length query-lower))
      (let loop ([ts terms] [best-idx #f] [best-len 0])
        (if (null? ts)
            (values best-idx best-len)
            (let* ([t (car ts)]
                   [idx (if (= (string-length t) 0) #f (bounded-find-substr h-lower t 0))])
              (if (and idx (or (not best-idx) (< idx best-idx)))
                  (loop (cdr ts) idx (string-length t))
                  (loop (cdr ts) best-idx best-len)))))))

(define (cap-list xs max-n)
  (let loop ([rest xs] [n 0] [acc '()])
    (if (or (null? rest) (>= n max-n))
        (reverse acc)
        (loop (cdr rest) (+ n 1) (cons (car rest) acc)))))

(define preferred-snippet-keys
  '(body summary headline skills bio role company code title name))

(define (collect-prop-texts props)
  (define sorted (sort-prop-pairs (hasheq->alist props)))
  (define ordered-keys
    (let loop ([ks preferred-snippet-keys] [acc '()])
      (if (null? ks)
          (reverse acc)
          (if (hash-has-key? props (car ks))
              (loop (cdr ks) (cons (car ks) acc))
              (loop (cdr ks) acc)))))
  (define remaining-pairs
    (let loop ([ps sorted] [acc '()])
      (cond
        [(null? ps) (reverse acc)]
        [(memq (caar ps) preferred-snippet-keys) (loop (cdr ps) acc)]
        [else (loop (cdr ps) (cons (car ps) acc))])))
  (define ordered-texts
    (let loop ([ks ordered-keys] [acc '()])
      (if (null? ks)
          (reverse acc)
          (let ([txt (str-trim (prop-val->text (hash-ref props (car ks) "")))])
            (loop (cdr ks) (if (string=? txt "") acc (cons txt acc)))))))
  (define rest-texts
    (let loop ([ps remaining-pairs] [acc '()])
      (if (null? ps)
          (reverse acc)
          (let ([txt (str-trim (prop-val->text (cdar ps)))])
            (loop (cdr ps) (if (string=? txt "") acc (cons txt acc)))))))
  (safe-append ordered-texts rest-texts))

(define (pick-best-prop-text prop-texts query-lower terms)
  (define phrase-hit
    (let loop ([ps prop-texts])
      (cond
        [(null? ps) #f]
        [(str-contains? (str-downcase (car ps)) query-lower) (car ps)]
        [else (loop (cdr ps))])))
  (if phrase-hit
      phrase-hit
      (let loop ([ps prop-texts] [best #f] [best-count 0])
        (if (null? ps)
            best
            (let ([cnt (count-matching-terms (str-downcase (car ps)) terms)])
              (if (> cnt best-count)
                  (loop (cdr ps) (car ps) cnt)
                  (loop (cdr ps) best best-count)))))))

(define (choose-snippet-source prop-texts desc-text title room-text query-lower terms)
  (define prop-src (pick-best-prop-text prop-texts query-lower terms))
  (define desc-lower (str-downcase desc-text))
  (define title-lower (str-downcase title))
  (define room-lower (str-downcase room-text))
  (cond
    [prop-src prop-src]
    [(and (not (string=? (str-trim desc-text) ""))
          (> (count-matching-terms desc-lower terms) 0))
     desc-text]
    [(> (count-matching-terms title-lower terms) 0)
     title]
    [(> (count-matching-terms room-lower terms) 0)
     room-text]
    [(not (string=? (str-trim desc-text) "")) desc-text]
    [else title]))

(define (build-snippet source-text query-lower terms)
  (define text (markdown->plain-text (if (string? source-text) source-text "")))
  (define len (string-length text))
  (cond
    [(= len 0) ""]
    [else
     (define-values (idx match-len) (find-best-match-span text query-lower terms))
     (cond
       [(not idx)
        (if (> len 80)
            (string-append (substring text 0 77) "...")
            text)]
       [else
        (define raw-start (max 0 (- idx 24)))
        (define raw-end (min len (+ idx match-len 40)))
        (define start (min raw-start len))
        (define end (max start (min raw-end len)))
        (define slice (substring text start end))
        (string-append (if (> start 0) "..." "")
                       slice
                       (if (< end len) "..." ""))])]))

(define (build-rooms-lookup spec)
  (define rooms (world-spec-rooms spec))
  (if (hash? rooms)
      rooms
      (let ([rs rooms]
            [acc (hasheq)])
        (run-iterative
         (lambda () (pair? rs))
         (lambda ()
           (let inner ([k 0])
             (when (and (< k 32) (pair? rs))
               (define r (car rs))
               (set! rs (cdr rs))
               (set! acc (hash-set acc (room-def-id r) r))
               (inner (+ k 1))))))
        acc)))

(define (pick-hit-title props fallback-name)
  (let loop ([ks '(title role name)])
    (cond
      [(null? ks) fallback-name]
      [else
       (define raw (if (hash? props) (hash-ref props (car ks) #f) #f))
       (if (and (string? raw) (> (string-length (str-trim raw)) 0))
           raw
           (loop (cdr ks)))])))

(define (score-thing spec rooms-map t query-lower terms)
  (define props (thing-inst-properties t))
  (define title (pick-hit-title props (thing-inst-name t)))
  (define id-sym (thing-inst-id t))
  (define id-str (symbol->string id-sym))
  (define kind-sym (thing-inst-kind t))
  (define kind-str (symbol->string kind-sym))
  (define rid (thing-inst-room-id t))
  (define room-text
    (if rid
        (let ([r (hash-ref rooms-map rid #f)])
          (if r
              (string-append (symbol->string rid) " "
                             (room-def-name r) " "
                             (room-def-route r))
              (symbol->string rid)))
        "inventory"))
  (define desc-text (thing-inst-description t))
  (define prop-texts (collect-prop-texts props))
  (define props-text (str-join prop-texts " "))

  (define title-lower (str-downcase title))
  (define id-lower (str-downcase id-str))
  (define kind-lower (str-downcase kind-str))
  (define room-lower (str-downcase room-text))
  (define desc-lower (str-downcase desc-text))
  (define props-lower (str-downcase props-text))

  (define fields-lower
    (list title-lower id-lower kind-lower room-lower desc-lower props-lower))

  (if (not (all-terms-present? fields-lower terms))
      #f
      (let* ([multi-term? (> (length terms) 1)]
             [s0 0.0]
             [s1 (+ s0
                    (if (string=? title-lower query-lower) 10.0 0.0)
                    (if (and multi-term? (str-contains? title-lower query-lower)) 4.0 0.0)
                    (* 5.0 (count-matching-terms title-lower terms)))]
             [s2 (+ s1
                    (if (string=? id-lower query-lower) 6.0 0.0)
                    (* 4.0 (count-matching-terms id-lower terms)))]
             [s3 (+ s2 (* 3.0 (count-matching-terms kind-lower terms)))]
             [s4 (+ s3 (* 2.5 (count-matching-terms room-lower terms)))]
             [s5 (+ s4
                    (if (and multi-term? (str-contains? props-lower query-lower)) 2.5 0.0)
                    (* 2.0 (count-matching-terms props-lower terms)))]
             [score (+ s5
                       (if (and multi-term? (str-contains? desc-lower query-lower)) 2.0 0.0)
                       (* 1.5 (count-matching-terms desc-lower terms)))]
             [snippet-src (choose-snippet-source prop-texts desc-text title room-text query-lower terms)]
             [snippet (build-snippet snippet-src query-lower terms)])
        (search-hit id-sym kind-sym title rid score snippet))))

(define (sort-hits hits)
  (safe-merge-sort
   hits
   (lambda (a b)
     (define sa (search-hit-score a))
     (define sb (search-hit-score b))
     (or (> sa sb)
         (and (= sa sb)
              (string<=? (symbol->string (search-hit-id a))
                         (symbol->string (search-hit-id b))))))))

;; ---------------------------------------------------------------------------
;; Public Search Entry Point
;; ---------------------------------------------------------------------------

(define (search-world state query-string [kind-filter #f])
  (define raw-q
    (cond
      [(string? query-string) query-string]
      [query-string (format "~a" query-string)]
      [else ""]))
  (define bounded-q
    (if (> (string-length raw-q) 256)
        (substring raw-q 0 256)
        raw-q))
  (define query-lower (str-downcase (str-trim bounded-q)))
  (define terms (cap-list (str-split-ws query-lower) 16))
  (cond
    [(or (string=? query-lower "") (null? terms)) '()]
    [else
     (define spec (world-state-spec state))
     (define rooms-map (build-rooms-lookup spec))
     (define filter-sym (as-search-sym kind-filter))
     (define ts (world-things-list state))
     (define hits-rev '())
     (run-iterative
      (lambda () (pair? ts))
      (lambda ()
        (let inner ([k 0])
          (when (and (< k 16) (pair? ts))
            (define t (car ts))
            (set! ts (cdr ts))
            (when (matches-kind-filter? spec t filter-sym)
              (define hit (score-thing spec rooms-map t query-lower terms))
              (when hit
                (set! hits-rev (cons hit hits-rev))))
            (inner (+ k 1))))))
     (sort-hits (safe-reverse hits-rev))]))
