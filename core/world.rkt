#lang racket/base

;; Portable core world IR, immutable state container, and validation.

(require "strings.rkt"
         "validation.rkt")

(provide
 (all-from-out "strings.rkt")
 (all-from-out "validation.rkt")
 (except-out (struct-out kind-def) kind-def make-kind-def-raw)
 (rename-out [make-kind-def kind-def])
 (struct-out relation-def)
 (struct-out hotspot-def)
 (except-out (struct-out room-def) room-def make-room-def-raw)
 (rename-out [make-room-def room-def])
 (except-out (struct-out thing-inst) thing-inst make-thing-inst-raw)
 (rename-out [make-thing-inst thing-inst])
 (struct-out rule-def)
 (struct-out understand-def)
 (struct-out transclusion-ref)
 (struct-out stage-link-def)
 (except-out (struct-out allow-policy-def) allow-policy-def make-allow-policy-def-raw)
 (rename-out [make-allow-policy-def allow-policy-def])
 (except-out (struct-out world-spec) world-spec make-world-spec-raw)
 (rename-out [make-world-spec world-spec])
 (struct-out world-state)
 pick-display-name

 ;; Xanadu reference validators & parsers
 valid-xanadu-handle?
 valid-xanadu-slug?
 valid-xanadu-room-slug?
 valid-xanadu-record-slug?
 valid-sha256-hex?
 valid-xanadu-mount-route?
 parse-xanadu-stage-path
 parse-xanadu-source-version
 parse-xanadu-transclude-target
 parse-xanadu-world-link-target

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
 world-kind-is-content?
 world-kind-properties
 world-kind-traits
 world-kind-talkable?
 thing-talk-notes
 route-glob-match?
 validate-props-for-kind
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
 world-entity-revisions
 world-all-revisions
 world-append-revision
 world-append-log

 ;; Serialization
 world-state->data
 data->world-state
 reconcile-state-fixtures)

;; ---------------------------------------------------------------------------
;; Core IR & State Structs
;; ---------------------------------------------------------------------------

(struct kind-def (name parent properties traits)
  #:transparent
  #:constructor-name make-kind-def-raw)

(define (make-kind-def name parent properties [traits '()])
  (make-kind-def-raw name parent properties traits))
(struct relation-def (name from-kind to-kind cardinality) #:transparent)
(struct hotspot-def (x y w h) #:transparent)
(struct room-def (id name route description backdrop exits hotspots
                  soundtrack visual-prompt exit-hotspots layout section? splash)
  #:transparent
  #:constructor-name make-room-def-raw)

(define (make-room-def id name route description backdrop exits hotspots
                       [soundtrack #f] [visual-prompt #f] [exit-hotspots (hasheq)]
                       [layout ""] [section? #f] [splash #f])
  (make-room-def-raw id name route description backdrop exits hotspots
                     soundtrack visual-prompt exit-hotspots layout section? splash))

(struct thing-inst (id kind name room-id owner-id properties description portable?
                    visual-prompt)
  #:transparent
  #:constructor-name make-thing-inst-raw)

(define (make-thing-inst id kind name room-id owner-id properties description portable?
                         [visual-prompt #f])
  (make-thing-inst-raw id kind name room-id owner-id properties description portable?
                       visual-prompt))

(struct rule-def (id phase verb target-spec condition effect priority) #:transparent)
(struct understand-def (pattern verb direct indirect) #:transparent)
(struct transclusion-ref (id scope handle site-slug version sha256 room-id) #:transparent)
(struct stage-link-def (id kind direction from-room-id mount-route handle site-slug target-room) #:transparent)
(struct allow-policy-def (verb target-spec label roles scope)
  #:transparent
  #:constructor-name make-allow-policy-def-raw)

(define (make-allow-policy-def verb target-spec label roles [scope #f])
  (make-allow-policy-def-raw verb target-spec label roles scope))

(struct world-spec (title intro kinds relations rooms initial-things rules initial-room initial-flags
                    subtitle default-mode default-scope theme map-title soundtrack status-kinds
                    understand-rules design companion-prompt deploy-surface template
                    slot-overrides layout-bindings transclusions stage-links allow-policies
                    splash templates-dir template-pack design-css)
  #:transparent
  #:constructor-name make-world-spec-raw)

(define (make-world-spec title intro kinds relations rooms initial-things rules initial-room initial-flags
                         [subtitle ""]
                         [default-mode "adventure"]
                         [default-scope "room"]
                         [theme "sci"]
                         [map-title ""]
                         [soundtrack ""]
                         [status-kinds '()]
                         [understand-rules '()]
                         [design ""]
                         [companion-prompt ""]
                         [deploy-surface "hybrid"]
                         [template ""]
                         [slot-overrides (hasheq)]
                         [layout-bindings (hasheq)]
                         [transclusions '()]
                         [stage-links '()]
                         [allow-policies '()]
                         [splash #f]
                         [templates-dir ""]
                         [template-pack ""]
                         [design-css ""])
  (make-world-spec-raw title intro kinds relations rooms initial-things rules initial-room initial-flags
                       subtitle default-mode default-scope theme map-title soundtrack status-kinds
                       understand-rules design companion-prompt deploy-surface template
                       slot-overrides layout-bindings transclusions stage-links allow-policies
                       splash templates-dir template-pack design-css))

;; ---------------------------------------------------------------------------
;; Xanadu Reference Validators & Parsers (Pure Portable #lang racket/base)
;; ---------------------------------------------------------------------------

(define (ascii-lower-or-digit-char? ch)
  (define c (char->integer ch))
  (or (and (>= c 97) (<= c 122))
      (and (>= c 48) (<= c 57))))

(define (ascii-digit-char? ch)
  (define c (char->integer ch))
  (and (>= c 48) (<= c 57)))

(define (ascii-lower-hex-char? ch)
  (define c (char->integer ch))
  (or (and (>= c 48) (<= c 57))
      (and (>= c 97) (<= c 102))))

(define (valid-ident-chars? s min-len max-len allow-underscore?)
  (and (string? s)
       (let ([len (string-length s)])
         (and (>= len min-len)
              (<= len max-len)
              (ascii-lower-or-digit-char? (string-ref s 0))
              (let loop ([i 1])
                (cond
                  [(>= i len) #t]
                  [else
                   (define ch (string-ref s i))
                   (if (or (ascii-lower-or-digit-char? ch)
                           (char=? ch #\-)
                           (and allow-underscore? (char=? ch #\_)))
                       (loop (+ i 1))
                       #f)]))))))

(define (valid-xanadu-handle? s)
  (valid-ident-chars? s 2 32 #t))

(define (valid-xanadu-slug? s)
  (valid-ident-chars? s 2 64 #f))

(define (valid-xanadu-room-slug? s)
  (valid-ident-chars? s 1 64 #t))

(define (valid-xanadu-record-slug? s)
  (valid-ident-chars? s 1 128 #t))

(define (valid-sha256-hex? s)
  (and (string? s)
       (= (string-length s) 64)
       (let loop ([i 0])
         (cond
           [(>= i 64) #t]
           [(ascii-lower-hex-char? (string-ref s i)) (loop (+ i 1))]
           [else #f]))))

(define (valid-xanadu-mount-route? s)
  (and (string? s)
       (let ([trimmed (str-trim s)])
         (define len (string-length trimmed))
         (and (>= len 1)
              (<= len 128)
              (char=? (string-ref trimmed 0) #\/)
              (not (str-prefix? trimmed "//"))
              (not (str-contains? trimmed ".."))
              (let loop ([i 0])
                (cond
                  [(>= i len) #t]
                  [else
                   (define ch (string-ref trimmed i))
                   (define code (char->integer ch))
                   (if (or (<= code 32)
                           (> code 126)
                           (char=? ch #\\)
                           (char=? ch #\%)
                           (char=? ch #\?)
                           (char=? ch #\#))
                       #f
                       (loop (+ i 1)))]))))))

(define (parse-xanadu-version-token s)
  (and (string? s)
       (>= (string-length s) 2)
       (char=? (string-ref s 0) #\v)
       (let ([digits (substring s 1)])
         (and (not (char=? (string-ref digits 0) #\0))
              (let loop ([i 0] [acc 0])
                (cond
                  [(>= i (string-length digits))
                   (and (>= acc 1) acc)]
                  [(ascii-digit-char? (string-ref digits i))
                   (loop (+ i 1) (+ (* acc 10) (- (char->integer (string-ref digits i)) 48)))]
                  [else #f]))))))

(define (parse-xanadu-stage-path raw)
  (if (not (string? raw))
      (values #f #f #f)
      (let ([trimmed (str-trim raw)])
        (if (or (string=? trimmed "") (not (char=? (string-ref trimmed 0) #\@)))
            (values #f #f #f)
            (let ([parts (str-split-char (substring trimmed 1) #\/)])
              (if (= (length parts) 3)
                  (let ([h (car parts)]
                        [slug (cadr parts)]
                        [room (caddr parts)])
                    (if (and (valid-xanadu-handle? h)
                             (valid-xanadu-slug? slug)
                             (valid-xanadu-room-slug? room))
                        (values h slug room)
                        (values #f #f #f)))
                  (values #f #f #f)))))))

(define (parse-xanadu-source-version raw)
  (if (not (string? raw))
      (values #f #f #f)
      (let ([trimmed (str-trim raw)])
        (if (or (string=? trimmed "") (not (char=? (string-ref trimmed 0) #\@)))
            (values #f #f #f)
            (let* ([body (substring trimmed 1)]
                   [at-pos (bounded-find-char body #\@ 0)])
              (if (not at-pos)
                  (values #f #f #f)
                  (let* ([path-part (substring body 0 at-pos)]
                         [ver-part (substring body (+ at-pos 1))]
                         [ver (parse-xanadu-version-token ver-part)]
                         [parts (str-split-char path-part #\/)])
                    (if (and ver
                             (= (length parts) 2)
                             (valid-xanadu-handle? (car parts))
                             (valid-xanadu-slug? (cadr parts)))
                        (values (car parts) (cadr parts) ver)
                        (values #f #f #f)))))))))

(define (parse-xanadu-transclude-target raw)
  (if (not (string? raw))
      (values #f #f #f #f #f)
      (let* ([trimmed (str-trim raw)]
             [hash-pos (bounded-find-char trimmed #\# 0)]
             [main-part (if hash-pos (substring trimmed 0 hash-pos) trimmed)]
             [frag-part (if hash-pos (substring trimmed (+ hash-pos 1)) #f)]
             [sha256-val
              (cond
                [(not frag-part) #f]
                [(str-prefix? frag-part "sha256=")
                 (let ([hex (substring frag-part 7)])
                   (if (valid-sha256-hex? hex) hex 'invalid))]
                [else 'invalid])])
        (if (or (eq? sha256-val 'invalid)
                (string=? main-part "")
                (not (char=? (string-ref main-part 0) #\@)))
            (values #f #f #f #f #f)
            (let* ([body (substring main-part 1)]
                   [at-pos (bounded-find-char body #\@ 0)])
              (if (not at-pos)
                  (values #f #f #f #f #f)
                  (let* ([path-part (substring body 0 at-pos)]
                         [ver-part (substring body (+ at-pos 1))]
                         [ver (parse-xanadu-version-token ver-part)]
                         [parts (str-split-char path-part #\/)])
                    (if (and ver
                             (= (length parts) 4)
                             (valid-xanadu-handle? (list-ref parts 0))
                             (valid-xanadu-slug? (list-ref parts 1))
                             (string=? (list-ref parts 2) "p")
                             (valid-xanadu-record-slug? (list-ref parts 3)))
                        (values (list-ref parts 0)
                                (list-ref parts 1)
                                (list-ref parts 3)
                                ver
                                sha256-val)
                        (values #f #f #f #f #f)))))))))

(define (parse-xanadu-world-link-target raw)
  (parse-xanadu-stage-path raw))

(struct world-state (spec current-room things relations flags next-id log) #:transparent)

;; Pure racket/base String & Hash Helpers now live in core/strings.rkt and
;; are re-exported above via (all-from-out "strings.rkt").

;; ---------------------------------------------------------------------------
;; World Initialization & Lookup
;; ---------------------------------------------------------------------------

(define (make-initial-state spec)
  (define ts (world-spec-initial-things spec))
  (define things-hash (hasheq))
  (run-iterative
   (lambda () (pair? ts))
   (lambda ()
     (let inner ([k 0])
       (when (and (< k 32) (pair? ts))
         (define t (car ts))
         (set! things-hash (hash-set things-hash (thing-inst-id t) t))
         (set! ts (cdr ts))
         (inner (+ k 1))))))
  (define rs (world-spec-relations spec))
  (define rels-hash (hasheq))
  (run-iterative
   (lambda () (pair? rs))
   (lambda ()
     (let inner ([k 0])
       (when (and (< k 32) (pair? rs))
         (set! rels-hash (hash-set rels-hash (relation-def-name (car rs)) '()))
         (set! rs (cdr rs))
         (inner (+ k 1))))))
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
      (let ([rs rooms]
            [found #f])
        (run-iterative
         (lambda () (and (not found) (pair? rs)))
         (lambda ()
           (let inner ([k 0])
             (when (and (< k 32) (not found) (pair? rs))
               (if (eq? (room-def-id (car rs)) room-id)
                   (set! found (car rs))
                   (begin
                     (set! rs (cdr rs))
                     (inner (+ k 1))))))))
        found)))

(define (world-find-room-by-route spec route)
  (define rs (world-rooms-list spec))
  (define found #f)
  (run-iterative
   (lambda () (and (not found) (pair? rs)))
   (lambda ()
     (let inner ([k 0])
       (when (and (< k 32) (not found) (pair? rs))
         (if (string=? (room-def-route (car rs)) route)
             (set! found (car rs))
             (begin
               (set! rs (cdr rs))
               (inner (+ k 1))))))))
  found)

(define (world-get-thing state id)
  (hash-ref (world-state-things state) id #f))

(define (world-things-list state)
  (hash-map (world-state-things state) (lambda (_k v) v)))

(define (world-room-things state room-id)
  (define ts (world-things-list state))
  (define acc '())
  (run-iterative
   (lambda () (pair? ts))
   (lambda ()
     (let inner ([k 0])
       (when (and (< k 32) (pair? ts))
         (define t (car ts))
         (set! ts (cdr ts))
         (when (and (eq? (thing-inst-room-id t) room-id)
                    (not (eq? (thing-inst-owner-id t) 'player)))
           (set! acc (cons t acc)))
         (inner (+ k 1))))))
  (safe-reverse acc))

(define (world-inventory state)
  (define ts (world-things-list state))
  (define acc '())
  (run-iterative
   (lambda () (pair? ts))
   (lambda ()
     (let inner ([k 0])
       (when (and (< k 32) (pair? ts))
         (define t (car ts))
         (set! ts (cdr ts))
         (when (eq? (thing-inst-owner-id t) 'player)
           (set! acc (cons t acc)))
         (inner (+ k 1))))))
  (safe-reverse acc))

(define (world-visible-things state)
  (safe-append (world-room-things state (world-state-current-room state))
               (world-inventory state)))

(define (world-kinds-list spec)
  (if (hash? (world-spec-kinds spec))
      (hash-map (world-spec-kinds spec) (lambda (_k v) v))
      (world-spec-kinds spec)))

(define (world-kind-def spec kind-name)
  (define kinds (world-spec-kinds spec))
  (if (hash? kinds)
      (hash-ref kinds kind-name #f)
      (let ([ks kinds]
            [found #f])
        (run-iterative
         (lambda () (and (not found) (pair? ks)))
         (lambda ()
           (let inner ([k 0])
             (when (and (< k 32) (not found) (pair? ks))
               (if (eq? (kind-def-name (car ks)) kind-name)
                   (set! found (car ks))
                   (begin
                     (set! ks (cdr ks))
                     (inner (+ k 1))))))))
        found)))

(define (world-kind-is-a? spec kind-name target-kind)
  (define cur kind-name)
  (define visited '())
  (define matched? #f)
  (define done? #f)
  (run-iterative
   (lambda () (and (not done?) (not matched?)))
   (lambda ()
     (cond
       [(eq? cur target-kind)
        (set! matched? #t)]
       [(or (not cur) (memq cur visited))
        (set! done? #t)]
       [else
        (define kd (world-kind-def spec cur))
        (cond
          [kd
           (set! visited (cons cur visited))
           (set! cur (kind-def-parent kd))]
          [else
           (set! done? #t)])])))
  matched?)

(define (world-kind-properties spec kind-name [visited '()] [_depth 0])
  (define cur kind-name)
  (define seen visited)
  (define chain '())
  (run-iterative
   (lambda () (and cur (not (memq cur seen))))
   (lambda ()
     (define kd (world-kind-def spec cur))
     (cond
       [(not kd)
        (set! cur #f)]
       [else
        (set! seen (cons cur seen))
        (set! chain (cons (kind-def-properties kd) chain))
        (set! cur (kind-def-parent kd))])))
  (define acc '())
  (run-iterative
   (lambda () (pair? chain))
   (lambda ()
     (set! acc (safe-append acc (car chain)))
     (set! chain (cdr chain))))
  acc)

(define (world-kind-is-content? spec kind-name)
  (world-kind-is-a? spec kind-name 'content))

(define (world-kind-traits spec kind-name)
  (define cur kind-name)
  (define seen '())
  (define acc '())
  (run-iterative
   (lambda () (and cur (not (memq cur seen))))
   (lambda ()
     (define kd (world-kind-def spec cur))
     (cond
       [(not kd)
        (set! cur #f)]
       [else
        (set! seen (cons cur seen))
        (define trs (kind-def-traits kd))
        (when (list? trs)
          (safe-for-each
           (lambda (tr)
             (unless (memq tr acc)
               (set! acc (append acc (list tr)))))
           trs))
        (set! cur (kind-def-parent kd))])))
  acc)

(define (world-kind-talkable? spec kind-name)
  (if (and spec kind-name (memq 'talkable (world-kind-traits spec kind-name)))
      #t
      #f))

(define (talk-val->str v)
  (cond
    [(not v) ""]
    [(string? v) v]
    [(symbol? v) (symbol->string v)]
    [(number? v) (number->string v)]
    [else ""]))

(define (talk-flex-ref h sym [default #f])
  (cond
    [(not (hash? h)) default]
    [(hash-has-key? h sym) (hash-ref h sym)]
    [else
     (define s (symbol->string sym))
     (if (hash-has-key? h s) (hash-ref h s) default)]))

(define (talk-item-props item)
  (cond
    [(thing-inst? item) (thing-inst-properties item)]
    [(hash? item)
     (define p (talk-flex-ref item 'properties #f))
     (if (hash? p) p (hasheq))]
    [else (hasheq)]))

(define (talk-item-id item)
  (cond
    [(thing-inst? item) (thing-inst-id item)]
    [(hash? item) (talk-flex-ref item 'id #f)]
    [else #f]))

(define (talk-item-kind-sym item)
  (define raw
    (cond
      [(thing-inst? item) (thing-inst-kind item)]
      [(hash? item) (talk-flex-ref item 'kind #f)]
      [else #f]))
  (cond
    [(symbol? raw) (normalize-id (symbol->string raw))]
    [(string? raw) (normalize-id raw)]
    [else #f]))

(define (talk-item-slug item)
  (cond
    [(or (thing-inst? item) (hash? item))
     (define props (talk-item-props item))
     (define raw
       (or (let ([s (str-trim (talk-val->str (talk-flex-ref props 'slug #f)))])
             (and (not (string=? s "")) s))
           (and (hash? item)
                (let ([s (str-trim (talk-val->str (talk-flex-ref item 'slug #f)))])
                  (and (not (string=? s "")) s)))
           (let ([s (str-trim (talk-val->str (talk-item-id item)))])
             (and (not (string=? s "")) s))))
     (if raw (str-downcase raw) "")]
    [else
     (str-downcase (str-trim (talk-val->str item)))]))

(define (talk-note-target-slug note)
  (define props (talk-item-props note))
  (define raw
    (or (let ([s (str-trim (talk-val->str (talk-flex-ref props 'target-slug #f)))])
          (and (not (string=? s "")) s))
        (let ([s (str-trim (talk-val->str (talk-flex-ref props 'targetSlug #f)))])
          (and (not (string=? s "")) s))
        (and (hash? note)
             (let ([s (str-trim (talk-val->str (talk-flex-ref note 'target-slug #f)))])
               (and (not (string=? s "")) s)))
        (and (hash? note)
             (let ([s (str-trim (talk-val->str (talk-flex-ref note 'targetSlug #f)))])
               (and (not (string=? s "")) s)))))
  (if raw (str-downcase raw) ""))

(define (talk-note-created-at note)
  (define props (talk-item-props note))
  (str-trim
   (talk-val->str
    (or (talk-flex-ref props 'created-at #f)
        (talk-flex-ref props 'createdAt #f)
        (and (hash? note) (talk-flex-ref note 'created-at #f))
        (and (hash? note) (talk-flex-ref note 'createdAt #f))
        ""))))

(define (thing-talk-notes state-or-things target [spec-arg #f])
  (define is-state? (world-state? state-or-things))
  (define spec (or spec-arg (and is-state? (world-state-spec state-or-things))))
  (define things
    (cond
      [is-state? (world-things-list state-or-things)]
      [(list? state-or-things) state-or-things]
      [else '()]))
  (define target-slug (talk-item-slug target))
  (define target-id-sym
    (let ([raw (if (or (thing-inst? target) (hash? target)) (talk-item-id target) #f)])
      (cond
        [(symbol? raw) raw]
        [(and (string? raw) (not (string=? (str-trim raw) ""))) (string->symbol (str-trim raw))]
        [else #f])))
  (define rel-ids
    (if (and is-state? target-id-sym)
        (let ([acc '()])
          (safe-for-each
           (lambda (kv)
             (define pairs (cdr kv))
             (safe-for-each
              (lambda (p)
                (cond
                  [(eq? (car p) target-id-sym) (set! acc (cons (cdr p) acc))]
                  [(eq? (cdr p) target-id-sym) (set! acc (cons (car p) acc))]))
              pairs))
           (hasheq->alist (world-state-relations state-or-things)))
          acc)
        '()))
  (define matches
    (safe-filter
     (lambda (item)
       (define ksym (talk-item-kind-sym item))
       (define is-note?
         (and ksym
              (or (eq? ksym 'talknote)
                  (eq? ksym 'talk-note)
                  (and spec (world-kind-def spec ksym) (world-kind-is-a? spec ksym 'talknote)))))
       (and is-note?
            (let ([note-slug (talk-note-target-slug item)]
                  [nid (talk-item-id item)])
              (or (and (not (string=? target-slug ""))
                       (string=? note-slug target-slug))
                  (and (symbol? nid) (memq nid rel-ids) #t)
                  (and (string? nid) (not (string=? nid ""))
                       (memq (string->symbol nid) rel-ids) #t)))))
     things))
  (safe-merge-sort
   matches
   (lambda (a b)
     (define ca (talk-note-created-at a))
     (define cb (talk-note-created-at b))
     (if (and (not (string=? ca "")) (not (string=? cb "")) (not (string=? ca cb)))
         (string<=? ca cb)
         (string<=? (talk-val->str (talk-item-id a))
                    (talk-val->str (talk-item-id b)))))))

(define (normalize-glob-path raw)
  (define s (str-downcase (str-trim (talk-val->str raw))))
  (define q-pos (bounded-find-char s #\? 0))
  (define no-q (if q-pos (substring s 0 q-pos) s))
  (cond
    [(string=? no-q "") ""]
    [(string=? no-q "/") "/"]
    [else
     (define with-slash (if (char=? (string-ref no-q 0) #\/) no-q (string-append "/" no-q)))
     (define len (string-length with-slash))
     (if (and (> len 1) (char=? (string-ref with-slash (- len 1)) #\/))
         (substring with-slash 0 (- len 1))
         with-slash)]))

(define (route-glob-match? pattern path)
  (define pat (str-downcase (str-trim (talk-val->str pattern))))
  (define p (normalize-glob-path path))
  (cond
    [(or (string=? pat "") (string=? p "")) #f]
    [(string=? pat "*") #t]
    [else
     (define norm-pat
       (if (str-prefix? pat "/") pat (string-append "/" pat)))
     (define pat-len (string-length norm-pat))
     (define clean-pat
       (if (and (> pat-len 1) (char=? (string-ref norm-pat (- pat-len 1)) #\/))
           (substring norm-pat 0 (- pat-len 1))
           norm-pat))
     (define clean-len (string-length clean-pat))
     (cond
       ;; Trailing /* matches prefix itself (e.g. /ops) and any nested subpath (/ops/foo/bar)
       [(and (>= clean-len 2)
             (char=? (string-ref clean-pat (- clean-len 2)) #\/)
             (char=? (string-ref clean-pat (- clean-len 1)) #\*))
        (define pfx (if (= clean-len 2) "" (substring clean-pat 0 (- clean-len 2))))
        (if (string=? pfx "")
            #t
            (or (string=? p pfx)
                (str-prefix? p (string-append pfx "/"))))]
       ;; Iterative wildcard glob match supporting arbitrary '*'
       [(not (bounded-find-char clean-pat #\* 0))
        (string=? clean-pat p)]
       [else
        (define plen (string-length p))
        (define pi 0)
        (define si 0)
        (define star-idx -1)
        (define match-idx 0)
        (define failed? #f)
        (run-iterative
         (lambda () (and (not failed?) (< si plen)))
         (lambda ()
           (let inner ([k 0])
             (when (and (< k 32) (not failed?) (< si plen))
               (cond
                 [(and (< pi clean-len) (char=? (string-ref clean-pat pi) #\*))
                  (set! star-idx pi)
                  (set! match-idx si)
                  (set! pi (+ pi 1))
                  (inner (+ k 1))]
                 [(and (< pi clean-len)
                       (char=? (string-ref clean-pat pi) (string-ref p si)))
                  (set! pi (+ pi 1))
                  (set! si (+ si 1))
                  (inner (+ k 1))]
                 [(>= star-idx 0)
                  (set! pi (+ star-idx 1))
                  (set! match-idx (+ match-idx 1))
                  (set! si match-idx)
                  (inner (+ k 1))]
                 [else
                  (set! failed? #t)])))))
        (cond
          [failed? #f]
          [else
           (run-iterative
            (lambda () (and (< pi clean-len) (char=? (string-ref clean-pat pi) #\*)))
            (lambda () (set! pi (+ pi 1))))
           (= pi clean-len)])])]))

(define (validate-props-for-kind spec kind-name given-props)
  (validate-props-against-defs (world-kind-properties spec kind-name) given-props))

(define (sibling-prop-entries state kind-name)
  (define spec (world-state-spec state))
  (define ts (world-things-list state))
  (define acc '())
  (run-iterative
   (lambda () (pair? ts))
   (lambda ()
     (let inner ([k 0])
       (when (and (< k 16) (pair? ts))
         (define t (car ts))
         (set! ts (cdr ts))
         (when (world-kind-is-a? spec (thing-inst-kind t) kind-name)
           (set! acc (cons (cons (thing-inst-id t) (thing-inst-properties t)) acc)))
         (inner (+ k 1))))))
  (safe-reverse acc))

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

(define display-name-prop-keys '(name title item role milestone))

(define (pick-display-name [explicit-name #f] [props (hasheq)] [fallback #f])
  (cond
    [(and (string? explicit-name) (> (string-length (str-trim explicit-name)) 0))
     explicit-name]
    [else
     (let loop ([ks display-name-prop-keys])
       (cond
         [(null? ks) fallback]
         [else
          (define raw (if (hash? props) (hash-ref props (car ks) #f) #f))
          (if (and (string? raw) (> (string-length (str-trim raw)) 0))
              raw
              (loop (cdr ks)))]))]))

(define (world-create-thing state id kind name room-id owner-id props description portable? [visual-prompt #f])
  (define spec (world-state-spec state))
  (define kd (world-kind-def spec kind))
  (cond
    [(not kd)
     (values #f (string-append "Unknown kind: " (symbol->string kind)))]
    [else
     (define-values (validated-props err)
       (validate-props-for-kind spec kind (or props (hasheq))))
     (define unique-err
       (and (not err)
            (validate-unique-against-pool (world-kind-properties spec kind)
                                          validated-props
                                          (sibling-prop-entries state kind)
                                          id)))
     (cond
       [err (values #f err)]
       [unique-err (values #f unique-err)]
       [else
        (define nid (world-state-next-id state))
        (define final-id
          (or id
              (string->symbol
               (string-append (symbol->string kind) "-" (number->string nid)))))
        (if (hash-has-key? (world-state-things state) final-id)
            (values #f (string-append "Entity already exists: " (symbol->string final-id)))
            (let* ([final-name (pick-display-name name validated-props (symbol->string final-id))]
                   [final-props (if (and (find-prop-def (world-kind-properties spec kind) 'name)
                                         (string=? (hash-ref validated-props 'name "") ""))
                                    (hash-set validated-props 'name final-name)
                                    validated-props)]
                   [inst (make-thing-inst final-id
                                          kind
                                          final-name
                                          room-id
                                          owner-id
                                          final-props
                                          (or description "")
                                          portable?
                                          visual-prompt)]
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

(define (world-update-thing state id updates-hash [new-name #f] [new-desc #f] [new-visual-prompt 'unset])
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
     (define unique-err
       (and (not err)
            (validate-unique-against-pool (world-kind-properties spec (thing-inst-kind existing))
                                          validated
                                          (sibling-prop-entries state (thing-inst-kind existing))
                                          id)))
     (cond
       [err (values #f err)]
       [unique-err (values #f unique-err)]
       [else
        (define updated
          (make-thing-inst (thing-inst-id existing)
                           (thing-inst-kind existing)
                           (or new-name (hash-ref validated 'name (thing-inst-name existing)))
                           (thing-inst-room-id existing)
                           (thing-inst-owner-id existing)
                           validated
                           (or new-desc (thing-inst-description existing))
                           (thing-inst-portable? existing)
                           (if (eq? new-visual-prompt 'unset)
                               (thing-inst-visual-prompt existing)
                               new-visual-prompt)))
        (values (world-state spec
                             (world-state-current-room state)
                             (hash-set (world-state-things state) id updated)
                             (world-state-relations state)
                             (world-state-flags state)
                             (world-state-next-id state)
                             (world-state-log state))
                updated)])]))

(define (filter-pairs-without-id pairs id)
  (safe-filter (lambda (p) (not (or (eq? (car p) id) (eq? (cdr p) id)))) pairs))

(define (world-delete-thing state id)
  (define existing (world-get-thing state id))
  (cond
    [(not existing)
     (values #f (string-append "Not found: " (symbol->string id)))]
    [else
     (define new-things (hash-remove (world-state-things state) id))
     (define new-rels
       (let ([rs (hasheq->alist (world-state-relations state))]
             [acc (hasheq)])
         (run-iterative
          (lambda () (pair? rs))
          (lambda ()
            (let inner ([k 0])
              (when (and (< k 16) (pair? rs))
                (define r (car rs))
                (set! rs (cdr rs))
                (set! acc (hash-set acc (car r) (filter-pairs-without-id (cdr r) id)))
                (inner (+ k 1))))))
         acc))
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
      (let ([updated (make-thing-inst (thing-inst-id existing)
                                      (thing-inst-kind existing)
                                      (thing-inst-name existing)
                                      new-room-id
                                      new-owner-id
                                      (thing-inst-properties existing)
                                      (thing-inst-description existing)
                                      (thing-inst-portable? existing)
                                      (thing-inst-visual-prompt existing))])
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
  (define ps pairs)
  (define found #f)
  (run-iterative
   (lambda () (and (not found) (pair? ps)))
   (lambda ()
     (let inner ([k 0])
       (when (and (< k 32) (not found) (pair? ps))
         (if (and (eq? (caar ps) a) (eq? (cdar ps) b))
             (set! found #t)
             (begin
               (set! ps (cdr ps))
               (inner (+ k 1))))))))
  found)

(define (has-from? pairs a)
  (define ps pairs)
  (define found #f)
  (run-iterative
   (lambda () (and (not found) (pair? ps)))
   (lambda ()
     (let inner ([k 0])
       (when (and (< k 32) (not found) (pair? ps))
         (if (eq? (caar ps) a)
             (set! found #t)
             (begin
               (set! ps (cdr ps))
               (inner (+ k 1))))))))
  found)

(define (has-to? pairs b)
  (define ps pairs)
  (define found #f)
  (run-iterative
   (lambda () (and (not found) (pair? ps)))
   (lambda ()
     (let inner ([k 0])
       (when (and (< k 32) (not found) (pair? ps))
         (if (eq? (cdar ps) b)
             (set! found #t)
             (begin
               (set! ps (cdr ps))
               (inner (+ k 1))))))))
  found)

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
        (define next-pairs (safe-append current-pairs (list (cons from-id to-id))))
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
    (safe-filter (lambda (p) (not (and (eq? (car p) from-id) (eq? (cdr p) to-id))))
                 current-pairs))
  (world-state (world-state-spec state)
               (world-state-current-room state)
               (world-state-things state)
               (hash-set (world-state-relations state) rel-name next-pairs)
               (world-state-flags state)
               (world-state-next-id state)
               (world-state-log state)))

(define (world-related-to state rel-name from-id)
  (define pairs (hash-ref (world-state-relations state) rel-name '()))
  (define ps pairs)
  (define acc '())
  (run-iterative
   (lambda () (pair? ps))
   (lambda ()
     (let inner ([k 0])
       (when (and (< k 32) (pair? ps))
         (when (eq? (caar ps) from-id)
           (set! acc (cons (cdar ps) acc)))
         (set! ps (cdr ps))
         (inner (+ k 1))))))
  (safe-reverse acc))

(define (world-related-from state rel-name to-id)
  (define pairs (hash-ref (world-state-relations state) rel-name '()))
  (define ps pairs)
  (define acc '())
  (run-iterative
   (lambda () (pair? ps))
   (lambda ()
     (let inner ([k 0])
       (when (and (< k 32) (pair? ps))
         (when (eq? (cdar ps) to-id)
           (set! acc (cons (caar ps) acc)))
         (set! ps (cdr ps))
         (inner (+ k 1))))))
  (safe-reverse acc))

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

(define (world-all-revisions state)
  (define raw (hash-ref (world-state-flags state) '__revisions #f))
  (if (hash? raw) raw (hasheq)))

(define (world-entity-revisions state id)
  (hash-ref (world-all-revisions state) id '()))

(define (world-append-revision state id)
  (define t (world-get-thing state id))
  (if (not t)
      state
      (let* ([revs (world-all-revisions state)]
             [prev (hash-ref revs id '())]
             [ver (+ (length prev) 1)]
             [snap (hash "version" ver
                         "name" (thing-inst-name t)
                         "description" (thing-inst-description t)
                         "properties" (props->string-hash (thing-inst-properties t)))]
             [trimmed (if (>= (length prev) 20) (cdr prev) prev)]
             [next-revs (hash-set revs id (append trimmed (list snap)))])
        (world-set-flag state '__revisions next-revs))))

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
  (define ps (hasheq->alist props))
  (define acc (hash))
  (run-iterative
   (lambda () (pair? ps))
   (lambda ()
     (let inner ([k 0])
       (when (and (< k 32) (pair? ps))
         (set! acc (hash-set acc (symbol->string (caar ps)) (cdar ps)))
         (set! ps (cdr ps))
         (inner (+ k 1))))))
  acc)

(define (string-hash->props h)
  (define ps (hash-map h cons))
  (define acc (hasheq))
  (run-iterative
   (lambda () (pair? ps))
   (lambda ()
     (let inner ([k 0])
       (when (and (< k 32) (pair? ps))
         (define key (caar ps))
         (set! acc (hash-set acc (if (symbol? key) key (string->symbol key)) (cdar ps)))
         (set! ps (cdr ps))
         (inner (+ k 1))))))
  acc)

(define (thing->data t)
  (hash "id" (symbol->string (thing-inst-id t))
        "kind" (symbol->string (thing-inst-kind t))
        "name" (thing-inst-name t)
        "roomId" (if (thing-inst-room-id t) (symbol->string (thing-inst-room-id t)) #f)
        "ownerId" (if (thing-inst-owner-id t) (symbol->string (thing-inst-owner-id t)) #f)
        "properties" (props->string-hash (thing-inst-properties t))
        "description" (thing-inst-description t)
        "portable" (thing-inst-portable? t)
        "visualPrompt" (thing-inst-visual-prompt t)))

(define (data->thing d)
  (define (as-sym v)
    (cond
      [(not v) #f]
      [(symbol? v) v]
      [(string? v) (if (string=? v "") #f (string->symbol v))]
      [else #f]))
  (make-thing-inst (as-sym (hash-ref d "id" #f))
                   (as-sym (hash-ref d "kind" "thing"))
                   (hash-ref d "name" "")
                   (as-sym (hash-ref d "roomId" #f))
                   (as-sym (hash-ref d "ownerId" #f))
                   (string-hash->props (hash-ref d "properties" (hash)))
                   (hash-ref d "description" "")
                   (if (hash-ref d "portable" #t) #t #f)
                   (hash-ref d "visualPrompt" #f)))

(define (world-state->data state)
  (define things-data
    (safe-map thing->data (world-things-list state)))
  (define rels-data
    (let ([rs (hasheq->alist (world-state-relations state))]
          [acc (hash)])
      (run-iterative
       (lambda () (pair? rs))
       (lambda ()
         (let inner ([k 0])
           (when (and (< k 16) (pair? rs))
             (define rname (symbol->string (caar rs)))
             (define pairs
               (safe-map (lambda (p)
                           (list (symbol->string (car p))
                                 (symbol->string (cdr p))))
                         (cdar rs)))
             (set! acc (hash-set acc rname pairs))
             (set! rs (cdr rs))
             (inner (+ k 1))))))
      acc))
  (define clean-flags (hash-remove (world-state-flags state) '__revisions))
  (define flags-data (props->string-hash clean-flags))
  (define revs-data
    (let ([rs (hasheq->alist (world-all-revisions state))]
          [acc (hash)])
      (run-iterative
       (lambda () (pair? rs))
       (lambda ()
         (let inner ([k 0])
           (when (and (< k 16) (pair? rs))
             (set! acc (hash-set acc (symbol->string (caar rs)) (cdar rs)))
             (set! rs (cdr rs))
             (inner (+ k 1))))))
      acc))
  (hash "currentRoom" (symbol->string (world-state-current-room state))
        "things" things-data
        "relations" rels-data
        "flags" flags-data
        "revisions" revs-data
        "nextId" (world-state-next-id state)
        "log" (world-state-log state)))

(define (static-fixture-kind? spec kind-sym)
  (or (eq? kind-sym 'scenery)
      (eq? kind-sym 'person)
      (eq? kind-sym 'map)
      (world-kind-is-a? spec kind-sym 'scenery)
      (world-kind-is-a? spec kind-sym 'person)
      (world-kind-is-a? spec kind-sym 'map)))

(define asset-prop-keys '(poster poster-gallery disclaimer screenshots gallery))

(define (reconcile-thing-props init-t saved-t is-fixture?)
  (define init-props (thing-inst-properties init-t))
  (define saved-props (thing-inst-properties saved-t))
  (cond
    [is-fixture?
     (define acc init-props)
     (define sp (hasheq->alist saved-props))
     (run-iterative
      (lambda () (pair? sp))
      (lambda ()
        (let inner ([k 0])
          (when (and (< k 16) (pair? sp))
            (define pair (car sp))
            (define pk (car pair))
            (unless (and (memq pk asset-prop-keys)
                         (hash-has-key? init-props pk))
              (set! acc (hash-set acc pk (cdr pair))))
            (set! sp (cdr sp))
            (inner (+ k 1))))))
     acc]
    [else
     (define acc saved-props)
     (define keys asset-prop-keys)
     (run-iterative
      (lambda () (pair? keys))
      (lambda ()
        (let inner ([k 0])
          (when (and (< k 8) (pair? keys))
            (define pk (car keys))
            (when (and (hash-has-key? init-props pk)
                       (not (hash-has-key? acc pk)))
              (set! acc (hash-set acc pk (hash-ref init-props pk))))
            (set! keys (cdr keys))
            (inner (+ k 1))))))
     acc]))

(define (reconcile-initial-things spec things-hash)
  (define acc things-hash)
  (define ts (world-spec-initial-things spec))
  (run-iterative
   (lambda () (pair? ts))
   (lambda ()
     (let inner ([k 0])
       (when (and (< k 16) (pair? ts))
         (define init-t (car ts))
         (define init-id (thing-inst-id init-t))
         (define init-kind (thing-inst-kind init-t))
         (define fixture? (static-fixture-kind? spec init-kind))
         (define saved-t (hash-ref acc init-id #f))
         (cond
           [saved-t
            (cond
              [fixture?
               (define saved-vp (thing-inst-visual-prompt saved-t))
               (define next-vp
                 (if (or (not saved-vp) (and (string? saved-vp) (string=? saved-vp "")))
                     (thing-inst-visual-prompt init-t)
                     saved-vp))
               (define scenery-unplaced?
                 (and (or (eq? init-kind 'scenery)
                          (world-kind-is-a? spec init-kind 'scenery))
                      (not (thing-inst-room-id saved-t))
                      (thing-inst-room-id init-t)))
               (define next-room
                 (if scenery-unplaced?
                     (thing-inst-room-id init-t)
                     (thing-inst-room-id saved-t)))
               (define next-owner
                 (if scenery-unplaced?
                     #f
                     (thing-inst-owner-id saved-t)))
               (set! acc
                     (hash-set acc
                               init-id
                               (make-thing-inst init-id
                                                init-kind
                                                (thing-inst-name saved-t)
                                                next-room
                                                next-owner
                                                (reconcile-thing-props init-t saved-t #t)
                                                (thing-inst-description init-t)
                                                (thing-inst-portable? init-t)
                                                next-vp)))]
              [else
               (define next-props (reconcile-thing-props init-t saved-t #f))
               (set! acc
                     (hash-set acc
                               init-id
                               (make-thing-inst init-id
                                                (thing-inst-kind saved-t)
                                                (thing-inst-name saved-t)
                                                (thing-inst-room-id saved-t)
                                                (thing-inst-owner-id saved-t)
                                                next-props
                                                (thing-inst-description saved-t)
                                                (thing-inst-portable? saved-t)
                                                (thing-inst-visual-prompt saved-t))))])]
           [(or fixture?
                (and (eq? init-kind 'thing)
                     (not (thing-inst-room-id init-t))
                     (not (thing-inst-owner-id init-t))))
            (set! acc (hash-set acc init-id init-t))])
         (set! ts (cdr ts))
         (inner (+ k 1))))))
  acc)

(define (reconcile-state-fixtures state)
  (world-state (world-state-spec state)
               (world-state-current-room state)
               (reconcile-initial-things (world-state-spec state)
                                         (world-state-things state))
               (world-state-relations state)
               (world-state-flags state)
               (world-state-next-id state)
               (world-state-log state)))

(define (data->world-state spec data)
  (define current-room
    (let ([r (hash-ref data "currentRoom" #f)])
      (if (string? r) (string->symbol r) (world-spec-initial-room spec))))
  (define things-hash
    (let ([ts (hash-ref data "things" '())]
          [acc (hasheq)])
      (run-iterative
       (lambda () (pair? ts))
       (lambda ()
         (let inner ([k 0])
           (when (and (< k 16) (pair? ts))
             (define inst (data->thing (car ts)))
             (set! acc (hash-set acc (thing-inst-id inst) inst))
             (set! ts (cdr ts))
             (inner (+ k 1))))))
      acc))
  (define rels-hash
    (let ([rs (hash-map (hash-ref data "relations" (hash)) cons)]
          [acc (hasheq)])
      (run-iterative
       (lambda () (pair? rs))
       (lambda ()
         (let inner ([k 0])
           (when (and (< k 16) (pair? rs))
             (define rname (if (symbol? (caar rs)) (caar rs) (string->symbol (caar rs))))
             (define pairs
               (safe-map (lambda (pair-list)
                           (cons (string->symbol (car pair-list))
                                 (string->symbol (cadr pair-list))))
                         (cdar rs)))
             (set! acc (hash-set acc rname pairs))
             (set! rs (cdr rs))
             (inner (+ k 1))))))
      acc))
  (define base-flags (string-hash->props (hash-ref data "flags" (hash))))
  (define raw-revs (hash-ref data "revisions" #f))
  (define revs-hash
    (if (hash? raw-revs)
        (let ([rs (hash-map raw-revs cons)] [acc (hasheq)])
          (run-iterative
           (lambda () (pair? rs))
           (lambda ()
             (let inner ([k 0])
               (when (and (< k 16) (pair? rs))
                 (define key (if (symbol? (caar rs)) (caar rs) (string->symbol (caar rs))))
                 (set! acc (hash-set acc key (cdar rs)))
                 (set! rs (cdr rs))
                 (inner (+ k 1))))))
          acc)
        #f))
  (define flags-hash
    (if (and revs-hash (> (hash-count revs-hash) 0))
        (hash-set base-flags '__revisions revs-hash)
        base-flags))
  (define next-id (hash-ref data "nextId" 1))
  (define log (hash-ref data "log" '()))
  (world-state spec current-room things-hash rels-hash flags-hash next-id log))
