#lang racket/base

(provide
 (struct-out prop-def)
 (struct-out kind-def)
 (struct-out relation-def)
 (struct-out hotspot-def)
 (struct-out room-def)
 (struct-out thing-inst)
 (struct-out rule-def)
 (struct-out world-spec)
 (struct-out world-state)

 ;; Portable string / collection helpers
 str-downcase
 str-trim
 str-split-ws
 str-split-char
 str-join
 str-contains?
 str-prefix?
 normalize-id
 pluralize-kind-token
 singularize-kind-token
 alist->hasheq
 hasheq->alist

 ;; World initialization & queries
 make-initial-state
 world-room
 world-rooms-list
 world-find-room-by-route
 world-get-thing
 world-things-list
 world-room-things
 world-inventory
 world-visible-things
 world-kind-def
 world-kinds-list
 world-kind-is-a?
 world-kind-properties
 validate-props-for-kind
 valid-base-prop-type?
 make-required-prop-type
 prop-type-required?
 prop-base-type
 valid-email-string?
 valid-url-string?
 valid-slug-string?
 valid-date-string?
 default-portable-for-kind?

 ;; Pure state transitions
 world-set-current-room
 world-create-thing
 world-update-thing
 world-delete-thing
 world-move-thing
 world-relation-def
 world-relate
 world-unrelate
 world-related-to
 world-related-from
 world-flag
 world-set-flag
 world-append-log

 ;; Serialization
 world-state->data
 data->world-state)

;; ---------------------------------------------------------------------------
;; Core IR & State Structs
;; ---------------------------------------------------------------------------

(struct prop-def (name type default) #:transparent)
(struct kind-def (name parent properties) #:transparent)
(struct relation-def (name from-kind to-kind cardinality) #:transparent)
(struct hotspot-def (x y w h) #:transparent)
(struct room-def (id name route description backdrop exits hotspots) #:transparent)
(struct thing-inst (id kind name room-id owner-id properties description portable?) #:transparent)
(struct rule-def (id phase verb target-spec condition effect priority) #:transparent)
(struct world-spec (title intro kinds relations rooms initial-things rules initial-room initial-flags) #:transparent)
(struct world-state (spec current-room things relations flags next-id log) #:transparent)

;; ---------------------------------------------------------------------------
;; Pure racket/base String & Hash Helpers (RacketScript-safe)
;; ---------------------------------------------------------------------------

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
      [(list? x) (str-join (map (lambda (v) (if (symbol? v) (symbol->string v) (format "~a" v))) x) "-")]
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

;; ---------------------------------------------------------------------------
;; World Initialization & Lookup
;; ---------------------------------------------------------------------------

(define (make-initial-state spec)
  (define things-hash
    (let loop ([ts (world-spec-initial-things spec)] [h (hasheq)])
      (if (null? ts)
          h
          (let ([t (car ts)])
            (loop (cdr ts) (hash-set h (thing-inst-id t) t))))))
  (define rels-hash
    (let loop ([rs (world-spec-relations spec)] [h (hasheq)])
      (if (null? rs)
          h
          (loop (cdr rs) (hash-set h (relation-def-name (car rs)) '())))))
  (define init-flags
    (if (hash? (world-spec-initial-flags spec))
        (world-spec-initial-flags spec)
        (alist->hasheq (world-spec-initial-flags spec))))
  (world-state spec
               (world-spec-initial-room spec)
               things-hash
               rels-hash
               init-flags
               1
               '()))

(define (world-rooms-list spec)
  (if (hash? (world-spec-rooms spec))
      (hash-map (world-spec-rooms spec) (lambda (_k v) v))
      (world-spec-rooms spec)))

(define (world-room spec room-id)
  (define rooms (world-spec-rooms spec))
  (if (hash? rooms)
      (hash-ref rooms room-id #f)
      (let loop ([rs rooms])
        (cond
          [(null? rs) #f]
          [(eq? (room-def-id (car rs)) room-id) (car rs)]
          [else (loop (cdr rs))]))))

(define (world-find-room-by-route spec route)
  (let loop ([rs (world-rooms-list spec)])
    (cond
      [(null? rs) #f]
      [(string=? (room-def-route (car rs)) route) (car rs)]
      [else (loop (cdr rs))])))

(define (world-get-thing state id)
  (hash-ref (world-state-things state) id #f))

(define (world-things-list state)
  (hash-map (world-state-things state) (lambda (_k v) v)))

(define (world-room-things state room-id)
  (let loop ([ts (world-things-list state)] [acc '()])
    (cond
      [(null? ts) (reverse acc)]
      [(and (eq? (thing-inst-room-id (car ts)) room-id)
            (not (eq? (thing-inst-owner-id (car ts)) 'player)))
       (loop (cdr ts) (cons (car ts) acc))]
      [else (loop (cdr ts) acc)])))

(define (world-inventory state)
  (let loop ([ts (world-things-list state)] [acc '()])
    (cond
      [(null? ts) (reverse acc)]
      [(eq? (thing-inst-owner-id (car ts)) 'player)
       (loop (cdr ts) (cons (car ts) acc))]
      [else (loop (cdr ts) acc)])))

(define (world-visible-things state)
  (append (world-room-things state (world-state-current-room state))
          (world-inventory state)))

(define (world-kinds-list spec)
  (if (hash? (world-spec-kinds spec))
      (hash-map (world-spec-kinds spec) (lambda (_k v) v))
      (world-spec-kinds spec)))

(define (world-kind-def spec kind-name)
  (define kinds (world-spec-kinds spec))
  (if (hash? kinds)
      (hash-ref kinds kind-name #f)
      (let loop ([ks kinds])
        (cond
          [(null? ks) #f]
          [(eq? (kind-def-name (car ks)) kind-name) (car ks)]
          [else (loop (cdr ks))]))))

(define (world-kind-is-a? spec kind-name target-kind)
  (let loop ([cur kind-name] [depth 0])
    (cond
      [(> depth 16) #f]
      [(eq? cur target-kind) #t]
      [(not cur) #f]
      [else
       (define kd (world-kind-def spec cur))
       (if kd
           (loop (kind-def-parent kd) (+ depth 1))
           #f)])))

(define (world-kind-properties spec kind-name)
  (define kd (world-kind-def spec kind-name))
  (if (not kd)
      '()
      (let ([parent-props (if (kind-def-parent kd)
                              (world-kind-properties spec (kind-def-parent kd))
                              '())])
        (append parent-props (kind-def-properties kd)))))

(define (valid-base-prop-type? t)
  (cond
    [(eq? t 'text) #t]
    [(eq? t 'number) #t]
    [(eq? t 'boolean) #t]
    [(eq? t 'email) #t]
    [(eq? t 'url) #t]
    [(eq? t 'slug) #t]
    [(eq? t 'date) #t]
    [(eq? t 'markdown) #t]
    [else #f]))

(define (make-required-prop-type base-type)
  (cond
    [(eq? base-type 'text) 'required-text]
    [(eq? base-type 'number) 'required-number]
    [(eq? base-type 'boolean) 'required-boolean]
    [(eq? base-type 'email) 'required-email]
    [(eq? base-type 'url) 'required-url]
    [(eq? base-type 'slug) 'required-slug]
    [(eq? base-type 'date) 'required-date]
    [(eq? base-type 'markdown) 'required-markdown]
    [else (string->symbol (string-append "required-" (symbol->string base-type)))]))

(define (prop-type-required? ptype)
  (and (symbol? ptype)
       (str-prefix? (symbol->string ptype) "required-")))

(define (prop-base-type ptype)
  (cond
    [(prop-type-required? ptype)
     (string->symbol (substring (symbol->string ptype) 9))]
    [(symbol? ptype) ptype]
    [else 'text]))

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

(define (validate-props-for-kind spec kind-name given-props)
  (define defs (world-kind-properties spec kind-name))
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

(define (default-portable-for-kind? spec kind-name)
  (not (or (world-kind-is-a? spec kind-name 'person)
           (world-kind-is-a? spec kind-name 'scenery))))

;; ---------------------------------------------------------------------------
;; Pure State Transitions
;; ---------------------------------------------------------------------------

(define (world-set-current-room state room-id)
  (world-state (world-state-spec state)
               room-id
               (world-state-things state)
               (world-state-relations state)
               (world-state-flags state)
               (world-state-next-id state)
               (world-state-log state)))

(define (world-create-thing state id kind name room-id owner-id props description portable?)
  (define spec (world-state-spec state))
  (define kd (world-kind-def spec kind))
  (cond
    [(not kd)
     (values #f (string-append "Unknown kind: " (symbol->string kind)))]
    [else
     (define-values (validated-props err)
       (validate-props-for-kind spec kind (or props (hasheq))))
     (cond
       [err (values #f err)]
       [else
        (define nid (world-state-next-id state))
        (define final-id
          (or id
              (string->symbol
               (string-append (symbol->string kind) "-" (number->string nid)))))
        (if (hash-has-key? (world-state-things state) final-id)
            (values #f (string-append "Entity already exists: " (symbol->string final-id)))
            (let* ([final-name (or name
                                   (let ([p-name (hash-ref validated-props 'name #f)])
                                     (if (and (string? p-name) (> (string-length p-name) 0))
                                         p-name
                                         (symbol->string final-id))))]
                   [final-props (if (and (find-prop-def (world-kind-properties spec kind) 'name)
                                         (string=? (hash-ref validated-props 'name "") ""))
                                    (hash-set validated-props 'name final-name)
                                    validated-props)]
                   [inst (thing-inst final-id
                                     kind
                                     final-name
                                     room-id
                                     owner-id
                                     final-props
                                     (or description "")
                                     portable?)]
                   [new-things (hash-set (world-state-things state) final-id inst)]
                   [new-next-id (if id nid (+ nid 1))]
                   [new-state (world-state spec
                                           (world-state-current-room state)
                                           new-things
                                           (world-state-relations state)
                                           (world-state-flags state)
                                           new-next-id
                                           (world-state-log state))])
              (values new-state inst)))])]))

(define (world-update-thing state id updates-hash [new-name #f] [new-desc #f])
  (define existing (world-get-thing state id))
  (cond
    [(not existing)
     (values #f (string-append "Not found: " (symbol->string id)))]
    [else
     (define spec (world-state-spec state))
     (define merged-raw
       (let loop ([ps (hasheq->alist (if (hash? updates-hash)
                                         updates-hash
                                         (alist->hasheq updates-hash)))]
                  [acc (thing-inst-properties existing)])
         (if (null? ps)
             acc
             (loop (cdr ps) (hash-set acc (caar ps) (cdar ps))))))
     (define-values (validated err)
       (validate-props-for-kind spec (thing-inst-kind existing) merged-raw))
     (cond
       [err (values #f err)]
       [else
        (define updated
          (thing-inst (thing-inst-id existing)
                      (thing-inst-kind existing)
                      (or new-name (hash-ref validated 'name (thing-inst-name existing)))
                      (thing-inst-room-id existing)
                      (thing-inst-owner-id existing)
                      validated
                      (or new-desc (thing-inst-description existing))
                      (thing-inst-portable? existing)))
        (values (world-state spec
                             (world-state-current-room state)
                             (hash-set (world-state-things state) id updated)
                             (world-state-relations state)
                             (world-state-flags state)
                             (world-state-next-id state)
                             (world-state-log state))
                updated)])]))

(define (filter-pairs-without-id pairs id)
  (let loop ([ps pairs] [acc '()])
    (cond
      [(null? ps) (reverse acc)]
      [(or (eq? (caar ps) id) (eq? (cdar ps) id))
       (loop (cdr ps) acc)]
      [else (loop (cdr ps) (cons (car ps) acc))])))

(define (world-delete-thing state id)
  (define existing (world-get-thing state id))
  (cond
    [(not existing)
     (values #f (string-append "Not found: " (symbol->string id)))]
    [else
     (define new-things (hash-remove (world-state-things state) id))
     (define new-rels
       (let loop ([rs (hasheq->alist (world-state-relations state))] [acc (hasheq)])
         (if (null? rs)
             acc
             (loop (cdr rs)
                   (hash-set acc
                             (caar rs)
                             (filter-pairs-without-id (cdar rs) id))))))
     (values (world-state (world-state-spec state)
                          (world-state-current-room state)
                          new-things
                          new-rels
                          (world-state-flags state)
                          (world-state-next-id state)
                          (world-state-log state))
             existing)]))

(define (world-move-thing state id new-room-id new-owner-id)
  (define existing (world-get-thing state id))
  (if (not existing)
      #f
      (let ([updated (thing-inst (thing-inst-id existing)
                                 (thing-inst-kind existing)
                                 (thing-inst-name existing)
                                 new-room-id
                                 new-owner-id
                                 (thing-inst-properties existing)
                                 (thing-inst-description existing)
                                 (thing-inst-portable? existing))])
        (world-state (world-state-spec state)
                     (world-state-current-room state)
                     (hash-set (world-state-things state) id updated)
                     (world-state-relations state)
                     (world-state-flags state)
                     (world-state-next-id state)
                     (world-state-log state)))))

(define (world-relation-def spec rel-name)
  (define rels (world-spec-relations spec))
  (if (hash? rels)
      (hash-ref rels rel-name #f)
      (let loop ([rs rels])
        (cond
          [(null? rs) #f]
          [(eq? (relation-def-name (car rs)) rel-name) (car rs)]
          [else (loop (cdr rs))]))))

(define (pair-member? pairs a b)
  (let loop ([ps pairs])
    (cond
      [(null? ps) #f]
      [(and (eq? (caar ps) a) (eq? (cdar ps) b)) #t]
      [else (loop (cdr ps))])))

(define (has-from? pairs a)
  (let loop ([ps pairs])
    (cond
      [(null? ps) #f]
      [(eq? (caar ps) a) #t]
      [else (loop (cdr ps))])))

(define (has-to? pairs b)
  (let loop ([ps pairs])
    (cond
      [(null? ps) #f]
      [(eq? (cdar ps) b) #t]
      [else (loop (cdr ps))])))

(define (world-relate state rel-name from-id to-id)
  (define spec (world-state-spec state))
  (define rdef (world-relation-def spec rel-name))
  (define from-inst (world-get-thing state from-id))
  (define to-inst (world-get-thing state to-id))
  (cond
    [(not rdef)
     (values #f (string-append "Unknown relation: " (symbol->string rel-name)))]
    [(not from-inst)
     (values #f (string-append "Unknown source entity: " (symbol->string from-id)))]
    [(not to-inst)
     (values #f (string-append "Unknown target entity: " (symbol->string to-id)))]
    [(not (world-kind-is-a? spec (thing-inst-kind from-inst) (relation-def-from-kind rdef)))
     (values #f "Source entity kind does not match relation.")]
    [(not (world-kind-is-a? spec (thing-inst-kind to-inst) (relation-def-to-kind rdef)))
     (values #f "Target entity kind does not match relation.")]
    [else
     (define current-pairs (hash-ref (world-state-relations state) rel-name '()))
     (define card (relation-def-cardinality rdef))
     (cond
       [(pair-member? current-pairs from-id to-id)
        (values state #f)]
       [(and (or (eq? card 'one-to-many) (eq? card 'one-to-one))
             (has-to? current-pairs to-id))
        (values #f "Relation cardinality violated: target already has an owner.")]
       [(and (or (eq? card 'many-to-one) (eq? card 'one-to-one))
             (has-from? current-pairs from-id))
        (values #f "Relation cardinality violated: source already has a target.")]
       [else
        (define next-pairs (append current-pairs (list (cons from-id to-id))))
        (values (world-state spec
                             (world-state-current-room state)
                             (world-state-things state)
                             (hash-set (world-state-relations state) rel-name next-pairs)
                             (world-state-flags state)
                             (world-state-next-id state)
                             (world-state-log state))
                #f)])]))

(define (world-unrelate state rel-name from-id to-id)
  (define current-pairs (hash-ref (world-state-relations state) rel-name '()))
  (define next-pairs
    (let loop ([ps current-pairs] [acc '()])
      (cond
        [(null? ps) (reverse acc)]
        [(and (eq? (caar ps) from-id) (eq? (cdar ps) to-id))
         (loop (cdr ps) acc)]
        [else (loop (cdr ps) (cons (car ps) acc))])))
  (world-state (world-state-spec state)
               (world-state-current-room state)
               (world-state-things state)
               (hash-set (world-state-relations state) rel-name next-pairs)
               (world-state-flags state)
               (world-state-next-id state)
               (world-state-log state)))

(define (world-related-to state rel-name from-id)
  (define pairs (hash-ref (world-state-relations state) rel-name '()))
  (let loop ([ps pairs] [acc '()])
    (cond
      [(null? ps) (reverse acc)]
      [(eq? (caar ps) from-id) (loop (cdr ps) (cons (cdar ps) acc))]
      [else (loop (cdr ps) acc)])))

(define (world-related-from state rel-name to-id)
  (define pairs (hash-ref (world-state-relations state) rel-name '()))
  (let loop ([ps pairs] [acc '()])
    (cond
      [(null? ps) (reverse acc)]
      [(eq? (cdar ps) to-id) (loop (cdr ps) (cons (caar ps) acc))]
      [else (loop (cdr ps) acc)])))

(define (world-flag state key [default #f])
  (hash-ref (world-state-flags state) key default))

(define (world-set-flag state key val)
  (world-state (world-state-spec state)
               (world-state-current-room state)
               (world-state-things state)
               (world-state-relations state)
               (hash-set (world-state-flags state) key val)
               (world-state-next-id state)
               (world-state-log state)))

(define (world-append-log state entry)
  (define current-log (world-state-log state))
  (define next-log (append current-log (list entry)))
  (define trimmed-log
    (if (> (length next-log) 100)
        (cdr next-log)
        next-log))
  (world-state (world-state-spec state)
               (world-state-current-room state)
               (world-state-things state)
               (world-state-relations state)
               (world-state-flags state)
               (world-state-next-id state)
               trimmed-log))

;; ---------------------------------------------------------------------------
;; Portable Serialization (JSON / SQLite / IndexedDB safe)
;; ---------------------------------------------------------------------------

(define (props->string-hash props)
  (let loop ([ps (hasheq->alist props)] [acc (hash)])
    (if (null? ps)
        acc
        (loop (cdr ps) (hash-set acc (symbol->string (caar ps)) (cdar ps))))))

(define (string-hash->props h)
  (let loop ([ps (hash-map h cons)] [acc (hasheq)])
    (if (null? ps)
        acc
        (let ([k (caar ps)])
          (loop (cdr ps)
                (hash-set acc
                          (if (symbol? k) k (string->symbol k))
                          (cdar ps)))))))

(define (thing->data t)
  (hash "id" (symbol->string (thing-inst-id t))
        "kind" (symbol->string (thing-inst-kind t))
        "name" (thing-inst-name t)
        "roomId" (if (thing-inst-room-id t) (symbol->string (thing-inst-room-id t)) #f)
        "ownerId" (if (thing-inst-owner-id t) (symbol->string (thing-inst-owner-id t)) #f)
        "properties" (props->string-hash (thing-inst-properties t))
        "description" (thing-inst-description t)
        "portable" (thing-inst-portable? t)))

(define (data->thing d)
  (define (as-sym v)
    (cond
      [(not v) #f]
      [(symbol? v) v]
      [(string? v) (if (string=? v "") #f (string->symbol v))]
      [else #f]))
  (thing-inst (as-sym (hash-ref d "id" #f))
              (as-sym (hash-ref d "kind" "thing"))
              (hash-ref d "name" "")
              (as-sym (hash-ref d "roomId" #f))
              (as-sym (hash-ref d "ownerId" #f))
              (string-hash->props (hash-ref d "properties" (hash)))
              (hash-ref d "description" "")
              (if (hash-ref d "portable" #t) #t #f)))

(define (world-state->data state)
  (define things-data
    (map thing->data (world-things-list state)))
  (define rels-data
    (let loop ([rs (hasheq->alist (world-state-relations state))] [acc (hash)])
      (if (null? rs)
          acc
          (let ([rname (symbol->string (caar rs))]
                [pairs (map (lambda (p)
                              (list (symbol->string (car p))
                                    (symbol->string (cdr p))))
                            (cdar rs))])
            (loop (cdr rs) (hash-set acc rname pairs))))))
  (define flags-data (props->string-hash (world-state-flags state)))
  (hash "currentRoom" (symbol->string (world-state-current-room state))
        "things" things-data
        "relations" rels-data
        "flags" flags-data
        "nextId" (world-state-next-id state)
        "log" (world-state-log state)))

(define (data->world-state spec data)
  (define current-room
    (let ([r (hash-ref data "currentRoom" #f)])
      (if (string? r) (string->symbol r) (world-spec-initial-room spec))))
  (define things-hash
    (let loop ([ts (hash-ref data "things" '())] [acc (hasheq)])
      (if (null? ts)
          acc
          (let ([inst (data->thing (car ts))])
            (loop (cdr ts) (hash-set acc (thing-inst-id inst) inst))))))
  (define rels-hash
    (let loop ([rs (hash-map (hash-ref data "relations" (hash)) cons)] [acc (hasheq)])
      (if (null? rs)
          acc
          (let ([rname (if (symbol? (caar rs)) (caar rs) (string->symbol (caar rs)))]
                [pairs (map (lambda (pair-list)
                              (cons (string->symbol (car pair-list))
                                    (string->symbol (cadr pair-list))))
                            (cdar rs))])
            (loop (cdr rs) (hash-set acc rname pairs))))))
  (define flags-hash (string-hash->props (hash-ref data "flags" (hash))))
  (define next-id (hash-ref data "nextId" 1))
  (define log (hash-ref data "log" '()))
  (world-state spec current-room things-hash rels-hash flags-hash next-id log))
