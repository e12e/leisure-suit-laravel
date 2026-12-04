#lang racket/base

(require "world.rkt")

(provide
 (struct-out action)
 (struct-out action-result)
 canonical-verbs
 thing->scene-hash
 build-scene-data
 resolve-exit-target
 find-active-guest
 format-thing-details
 default-carry-out
 normalize-payload
 as-sym
 resolve-thing-by-token
 create-thing-from-payload)

;; ---------------------------------------------------------------------------
;; Action & Result Structs
;; ---------------------------------------------------------------------------

(struct action (verb direct indirect payload) #:transparent)
(struct action-result (ok? status state messages diffs scene) #:transparent)

(define canonical-verbs
  '(look examine go take drop use talk order create delete update inventory help))

;; ---------------------------------------------------------------------------
;; Portable Helpers (racket/base + RacketScript safe)
;; ---------------------------------------------------------------------------

(define (as-sym v)
  (cond
    [(not v) #f]
    [(symbol? v) v]
    [(string? v)
     (let ([trimmed (str-trim v)])
       (if (string=? trimmed "")
           #f
           (normalize-id trimmed)))]
    [else #f]))

(define (json-safe-val v)
  (cond
    [(symbol? v) (symbol->string v)]
    [(hash? v) (sym-hash->str-hash v)]
    [(pair? v) (map json-safe-val v)]
    [else v]))

(define (sym-hash->str-hash h)
  (let loop ([ps (hash-map h cons)] [acc (hash)])
    (if (null? ps)
        acc
        (let* ([k (caar ps)]
               [ks (if (symbol? k) (symbol->string k) (format "~a" k))])
          (loop (cdr ps) (hash-set acc ks (json-safe-val (cdar ps))))))))

(define (normalize-payload p)
  (cond
    [(not p) (hasheq)]
    [(hash? p)
     (let loop ([ps (hash-map p cons)] [acc (hasheq)])
       (if (null? ps)
           acc
           (let* ([k (caar ps)]
                  [ks (if (symbol? k) k (string->symbol (format "~a" k)))])
             (loop (cdr ps) (hash-set acc ks (cdar ps))))))]
    [(list? p) (alist->hasheq p)]
    [else (hasheq)]))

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

(define (sort-things-by-id ts)
  (define (insert t sorted)
    (cond
      [(null? sorted) (list t)]
      [(string<=? (symbol->string (thing-inst-id t))
                  (symbol->string (thing-inst-id (car sorted))))
       (cons t sorted)]
      [else (cons (car sorted) (insert t (cdr sorted)))]))
  (let loop ([xs ts] [acc '()])
    (if (null? xs)
        acc
        (loop (cdr xs) (insert (car xs) acc)))))

(define (pairs-from-hash-or-alist v)
  (cond
    [(not v) '()]
    [(hash? v) (hash-map v cons)]
    [(list? v) v]
    [else '()]))

;; ---------------------------------------------------------------------------
;; Scene Serialization
;; ---------------------------------------------------------------------------

(define (thing->scene-hash t)
  (hash "id" (symbol->string (thing-inst-id t))
        "kind" (symbol->string (thing-inst-kind t))
        "name" (thing-inst-name t)
        "roomId" (if (thing-inst-room-id t) (symbol->string (thing-inst-room-id t)) #f)
        "ownerId" (if (thing-inst-owner-id t) (symbol->string (thing-inst-owner-id t)) #f)
        "properties" (sym-hash->str-hash (thing-inst-properties t))
        "description" (thing-inst-description t)
        "portable" (if (thing-inst-portable? t) #t #f)))

(define (exits->scene-hash exits)
  (let loop ([ps (pairs-from-hash-or-alist exits)] [acc (hash)])
    (if (null? ps)
        acc
        (let ([dir (caar ps)]
              [dst (cdar ps)])
          (loop (cdr ps)
                (hash-set acc
                          (if (symbol? dir) (symbol->string dir) (format "~a" dir))
                          (if (symbol? dst) (symbol->string dst) (format "~a" dst))))))))

(define (hotspot->scene-hash hs)
  (cond
    [(hotspot-def? hs)
     (hash "x" (hotspot-def-x hs)
           "y" (hotspot-def-y hs)
           "w" (hotspot-def-w hs)
           "h" (hotspot-def-h hs))]
    [(hash? hs) hs]
    [else (hash "x" 0 "y" 0 "w" 0 "h" 0)]))

(define (hotspots->scene-hash hotspots)
  (let loop ([ps (pairs-from-hash-or-alist hotspots)] [acc (hash)])
    (if (null? ps)
        acc
        (let ([k (caar ps)]
              [v (cdar ps)])
          (loop (cdr ps)
                (hash-set acc
                          (if (symbol? k) (symbol->string k) (format "~a" k))
                          (hotspot->scene-hash v)))))))

(define (kinds->scene-hash spec)
  (let loop ([ks (world-kinds-list spec)] [acc (hash)])
    (if (null? ks)
        acc
        (let* ([kd (car ks)]
               [kname (kind-def-name kd)]
               [props-list
                (map (lambda (pd)
                       (hash "name" (symbol->string (prop-def-name pd))
                             "type" (symbol->string (prop-def-type pd))
                             "default" (json-safe-val (prop-def-default pd))))
                     (world-kind-properties spec kname))]
               [entry (hash "name" (symbol->string kname)
                            "parent" (if (kind-def-parent kd)
                                         (symbol->string (kind-def-parent kd))
                                         #f)
                            "properties" props-list)])
          (loop (cdr ks) (hash-set acc (symbol->string kname) entry))))))

(define (relations->scene-hash state)
  (let loop ([rs (hasheq->alist (world-state-relations state))] [acc (hash)])
    (if (null? rs)
        acc
        (let* ([rname (symbol->string (caar rs))]
               [pairs (map (lambda (p)
                             (list (symbol->string (car p))
                                   (symbol->string (cdr p))))
                           (cdar rs))])
          (loop (cdr rs) (hash-set acc rname pairs))))))

(define (build-scene-data state)
  (define spec (world-state-spec state))
  (define cur-room-id (world-state-current-room state))
  (define rdef (world-room spec cur-room-id))
  (define room-hash
    (if rdef
        (hash "id" (symbol->string (room-def-id rdef))
              "name" (room-def-name rdef)
              "route" (room-def-route rdef)
              "description" (room-def-description rdef)
              "backdrop" (room-def-backdrop rdef)
              "exits" (exits->scene-hash (room-def-exits rdef))
              "hotspots" (hotspots->scene-hash (room-def-hotspots rdef)))
        (hash "id" (symbol->string cur-room-id)
              "name" (symbol->string cur-room-id)
              "route" ""
              "description" ""
              "backdrop" ""
              "exits" (hash)
              "hotspots" (hash))))
  (define room-things (sort-things-by-id (world-room-things state cur-room-id)))
  (define inv-things (sort-things-by-id (world-inventory state)))
  (define all-things (sort-things-by-id (world-things-list state)))
  (hash "title" (world-spec-title spec)
        "intro" (world-spec-intro spec)
        "room" room-hash
        "things" (map thing->scene-hash room-things)
        "inventory" (map thing->scene-hash inv-things)
        "allThings" (map thing->scene-hash all-things)
        "kinds" (kinds->scene-hash spec)
        "relations" (relations->scene-hash state)
        "flags" (sym-hash->str-hash (world-state-flags state))
        "log" (world-state-log state)))

;; ---------------------------------------------------------------------------
;; Domain Queries
;; ---------------------------------------------------------------------------

(define (expand-direction-abbrev sym)
  (cond
    [(eq? sym 'n) 'north]
    [(eq? sym 's) 'south]
    [(eq? sym 'e) 'east]
    [(eq? sym 'w) 'west]
    [(eq? sym 'u) 'up]
    [(eq? sym 'd) 'down]
    [else sym]))

(define (resolve-exit-target state direction)
  (define dir-sym (as-sym direction))
  (cond
    [(not dir-sym) #f]
    [else
     (define spec (world-state-spec state))
     (define rdef (world-room spec (world-state-current-room state)))
     (if (not rdef)
         #f
         (let* ([exits (pairs-from-hash-or-alist (room-def-exits rdef))]
                [expanded (expand-direction-abbrev dir-sym)])
           (or (let loop ([ps exits])
                 (cond
                   [(null? ps) #f]
                   [(or (eq? (caar ps) dir-sym)
                        (eq? (caar ps) expanded))
                    (cdar ps)]
                   [else (loop (cdr ps))]))
               (let loop ([ps exits])
                 (cond
                   [(null? ps) #f]
                   [(eq? (cdar ps) dir-sym) (cdar ps)]
                   [else (loop (cdr ps))])))))]))

(define (find-active-guest state)
  (define spec (world-state-spec state))
  (define flagged-id (world-flag state 'active-guest #f))
  (define flagged (and flagged-id (world-get-thing state flagged-id)))
  (cond
    [(and flagged (world-kind-is-a? spec (thing-inst-kind flagged) 'guest))
     flagged]
    [else
     (define (first-guest ts)
       (let loop ([xs (sort-things-by-id ts)])
         (cond
           [(null? xs) #f]
           [(world-kind-is-a? spec (thing-inst-kind (car xs)) 'guest) (car xs)]
           [else (loop (cdr xs))])))
     (or (first-guest (world-room-things state (world-state-current-room state)))
         (first-guest (world-things-list state)))]))

(define (format-thing-details t [state #f])
  (define props (thing-inst-properties t))
  (define prop-keys
    (sort-strings-asc
     (hash-map props (lambda (k _v) (symbol->string k)))))
  (define prop-parts
    (map (lambda (ks)
           (define sym (string->symbol ks))
           (format "~a: ~a" ks (hash-ref props sym "")))
         prop-keys))
  (define base
    (string-append
     (thing-inst-name t)
     " (" (symbol->string (thing-inst-kind t)) ")"
     (if (string=? (thing-inst-description t) "")
         ""
         (string-append ": " (thing-inst-description t)))))
  (define with-props
    (if (null? prop-parts)
        base
        (string-append base " [" (str-join prop-parts ", ") "]")))
  (if (not state)
      with-props
      (let* ([rel-names (hash-map (world-state-relations state) (lambda (k _v) k))]
             [rel-notes
              (let loop ([rns rel-names] [acc '()])
                (if (null? rns)
                    (reverse acc)
                    (let* ([rn (car rns)]
                           [tos (world-related-to state rn (thing-inst-id t))]
                           [froms (world-related-from state rn (thing-inst-id t))]
                           [note (cond
                                   [(pair? tos)
                                    (string-append (symbol->string rn) " -> "
                                                   (str-join (map symbol->string tos) ", "))]
                                   [(pair? froms)
                                    (string-append (symbol->string rn) " <- "
                                                   (str-join (map symbol->string froms) ", "))]
                                   [else #f])])
                      (loop (cdr rns) (if note (cons note acc) acc)))))])
        (if (null? rel-notes)
            with-props
            (string-append with-props " {" (str-join rel-notes "; ") "}")))))

;; ---------------------------------------------------------------------------
;; Lookup & Formatting Helpers for Default Actions
;; ---------------------------------------------------------------------------

(define (resolve-thing-by-token state target pool)
  (cond
    [(not target) #f]
    [else
     (define raw-sym (if (symbol? target) target (string->symbol (str-trim (format "~a" target)))))
     (define norm-sym (as-sym target))
     (define target-lower (str-downcase (str-trim (format "~a" target))))
     (let loop ([ts pool])
       (cond
         [(null? ts) #f]
         [(or (eq? (thing-inst-id (car ts)) raw-sym)
              (eq? (thing-inst-id (car ts)) norm-sym)
              (string=? (str-downcase (thing-inst-name (car ts))) target-lower))
          (car ts)]
         [else (loop (cdr ts))]))]))

(define (matches-expected-kind? spec t payload)
  (define exp-kind (hash-ref payload 'expected-kind #f))
  (if (not exp-kind)
      #t
      (world-kind-is-a? spec (thing-inst-kind t) exp-kind)))

(define (format-room-summary state rdef)
  (define room-id (room-def-id rdef))
  (define visible (sort-things-by-id (world-room-things state room-id)))
  (define exit-keys
    (sort-strings-asc
     (map (lambda (p) (symbol->string (car p)))
          (pairs-from-hash-or-alist (room-def-exits rdef)))))
  (define things-str
    (if (null? visible)
        ""
        (string-append " You see: " (str-join (map thing-inst-name visible) ", ") ".")))
  (define exits-str
    (if (null? exit-keys)
        ""
        (string-append " Exits: " (str-join exit-keys ", ") ".")))
  (string-append (room-def-name rdef) ": " (room-def-description rdef) things-str exits-str))

(define (strip-meta-props payload kind-defs)
  (define meta-keys '(http-route? expected-kind id kind description portable))
  (define (is-kind-prop? k)
    (let loop ([ds kind-defs])
      (cond
        [(null? ds) #f]
        [(eq? (prop-def-name (car ds)) k) #t]
        [else (loop (cdr ds))])))
  (let loop ([ps (hasheq->alist payload)] [acc (hasheq)])
    (cond
      [(null? ps) acc]
      [(and (memq (caar ps) meta-keys) (not (is-kind-prop? (caar ps))))
       (loop (cdr ps) acc)]
      [else (loop (cdr ps) (hash-set acc (caar ps) (cdar ps)))])))

(define (make-ok status state messages diffs)
  (action-result #t status state messages diffs (build-scene-data state)))

(define (make-err status state messages)
  (action-result #f status state messages '() (build-scene-data state)))

;; ---------------------------------------------------------------------------
;; Default Carry Out (All Canonical Verbs)
;; ---------------------------------------------------------------------------

(define (carry-out-look state direct payload)
  (define spec (world-state-spec state))
  (define cur-room (world-state-current-room state))
  (define rdef (world-room spec cur-room))
  (define dir-sym (as-sym direct))
  (cond
    [(or (not dir-sym)
         (eq? dir-sym 'room)
         (eq? dir-sym 'here)
         (eq? dir-sym cur-room))
     (make-ok 200 state
              (list (if rdef (format-room-summary state rdef) (symbol->string cur-room)))
              '())]
    [(world-kind-def spec dir-sym)
     (let* ([matching
             (let loop ([ts (sort-things-by-id (world-room-things state cur-room))] [acc '()])
               (cond
                 [(null? ts) (reverse acc)]
                 [(world-kind-is-a? spec (thing-inst-kind (car ts)) dir-sym)
                  (loop (cdr ts) (cons (car ts) acc))]
                 [else (loop (cdr ts) acc)]))]
            [msg (if (null? matching)
                     (string-append "No " (pluralize-kind-token dir-sym) " here.")
                     (string-append (pluralize-kind-token dir-sym) ": "
                                    (str-join (map thing-inst-name matching) ", ") "."))])
       (make-ok 200 state (list msg) '()))]
    [else
     (carry-out-examine state direct payload)]))

(define (carry-out-examine state direct payload)
  (define spec (world-state-spec state))
  (define t (resolve-thing-by-token state direct (world-visible-things state)))
  (if (and t (matches-expected-kind? spec t payload))
      (make-ok 200 state (list (format-thing-details t state)) '())
      (make-err 404 state (list "You don't see that here."))))

(define (carry-out-go state direct payload)
  (define spec (world-state-spec state))
  (define dir-sym (as-sym direct))
  (define http-route? (if (hash-ref payload 'http-route? #f) #t #f))
  (cond
    [(not dir-sym)
     (make-err 400 state (list "Go where?"))]
    [else
     (define resolved-exit (resolve-exit-target state dir-sym))
     (define target-room
       (or resolved-exit
           (and http-route? (world-room spec dir-sym) dir-sym)))
     (cond
       [(and target-room (world-room spec target-room))
        (define rdef (world-room spec target-room))
        (if (eq? target-room (world-state-current-room state))
            (make-ok 200 state (list (format-room-summary state rdef)) '())
            (let ([new-state (world-set-current-room state target-room)])
              (make-ok 200 new-state
                       (list (format-room-summary new-state rdef))
                       (list (hash "type" "enter"
                                   "room" (symbol->string target-room))))))]
       [(world-room spec dir-sym)
        (make-err 400 state (list "You can't go directly there from here."))]
       [else
        (make-err 404 state (list "You can't go that way."))])]))

(define (carry-out-take state direct)
  (define cur-room (world-state-current-room state))
  (define inv-match (resolve-thing-by-token state direct (world-inventory state)))
  (cond
    [inv-match
     (make-err 409 state (list (string-append "You already have " (thing-inst-name inv-match) ".")))]
    [else
     (define t (resolve-thing-by-token state direct (world-room-things state cur-room)))
     (cond
       [(not t)
        (make-err 404 state (list "You don't see that here."))]
       [(not (thing-inst-portable? t))
        (make-err 409 state (list (string-append "You can't take " (thing-inst-name t) ".")))]
       [else
        (define new-state (world-move-thing state (thing-inst-id t) #f 'player))
        (make-ok 200 new-state
                 (list (string-append "Taken: " (thing-inst-name t) "."))
                 (list (hash "type" "move"
                             "id" (symbol->string (thing-inst-id t))
                             "ownerId" "player")))])]))

(define (carry-out-drop state direct)
  (define cur-room (world-state-current-room state))
  (define t (resolve-thing-by-token state direct (world-inventory state)))
  (cond
    [(not t)
     (make-err 404 state (list "You aren't carrying that."))]
    [else
     (define new-state (world-move-thing state (thing-inst-id t) cur-room #f))
     (make-ok 200 new-state
              (list (string-append "Dropped: " (thing-inst-name t) "."))
              (list (hash "type" "move"
                          "id" (symbol->string (thing-inst-id t))
                          "roomId" (symbol->string cur-room))))]))

(define (carry-out-inventory state)
  (define inv (sort-things-by-id (world-inventory state)))
  (define msg
    (if (null? inv)
        "You are carrying nothing."
        (string-append "You are carrying: " (str-join (map thing-inst-name inv) ", ") ".")))
  (make-ok 200 state (list msg) '()))

(define (carry-out-talk state direct)
  (define spec (world-state-spec state))
  (cond
    [(not direct)
     (make-err 422 state (list "Talk to whom?"))]
    [else
     (define t (resolve-thing-by-token state direct (world-visible-things state)))
     (cond
       [(not t)
        (make-err 404 state (list "You don't see anyone like that here."))]
       [(not (world-kind-is-a? spec (thing-inst-kind t) 'person))
        (make-err 422 state (list (string-append (thing-inst-name t) " doesn't answer.")))]
       [else
        (define props (thing-inst-properties t))
        (define greeting (or (hash-ref props 'dialogue #f)
                             (hash-ref props 'greeting #f)))
        (define msg
          (cond
            [(and (string? greeting) (> (string-length greeting) 0)) greeting]
            [(> (string-length (thing-inst-description t)) 0)
             (string-append (thing-inst-name t) " says: \"" (thing-inst-description t) "\"")]
            [else
             (string-append (thing-inst-name t) " nods politely.")]))
        (make-ok 200 state (list msg) '())])]))

(define (carry-out-use state direct indirect)
  (define pool (world-visible-things state))
  (define t (resolve-thing-by-token state direct pool))
  (cond
    [(not t)
     (make-err 404 state (list "You don't see that here."))]
    [(and indirect (not (resolve-thing-by-token state indirect pool)))
     (make-err 404 state (list "You don't see that target here."))]
    [else
     (define ind-inst (and indirect (resolve-thing-by-token state indirect pool)))
     (define msg
       (if ind-inst
           (string-append "You use " (thing-inst-name t) " on " (thing-inst-name ind-inst) ".")
           (string-append "You use " (thing-inst-name t) ".")))
     (make-ok 200 state (list msg) '())]))

(define (create-thing-from-payload state kind-sym direct payload)
  (define spec (world-state-spec state))
  (define dir-sym (as-sym direct))
  (define kind-props (world-kind-properties spec kind-sym))
  (define opt-id (as-sym (hash-ref payload 'id #f)))
  (define opt-name
    (let ([n (hash-ref payload 'name #f)])
      (cond
        [(and (string? n) (> (string-length (str-trim n)) 0)) n]
        [(and direct (not (world-kind-def spec dir-sym)) (string? direct)) direct]
        [else #f])))
  (define opt-desc
    (let ([d (hash-ref payload 'description #f)])
      (if (string? d) d "")))
  (define portable?
    (if (hash-has-key? payload 'portable)
        (if (hash-ref payload 'portable) #t #f)
        (default-portable-for-kind? spec kind-sym)))
  (define clean-props (strip-meta-props payload kind-props))
  (world-create-thing state
                      opt-id
                      kind-sym
                      opt-name
                      (world-state-current-room state)
                      #f
                      clean-props
                      opt-desc
                      portable?))

(define (carry-out-create state direct payload)
  (define spec (world-state-spec state))
  (define dir-sym (as-sym direct))
  (define payload-kind (as-sym (hash-ref payload 'kind #f)))
  (define kind-sym
    (cond
      [(and dir-sym (world-kind-def spec dir-sym)) dir-sym]
      [(and payload-kind (world-kind-def spec payload-kind)) payload-kind]
      [else #f]))
  (cond
    [(not kind-sym)
     (make-err 422 state (list "Unknown or missing kind to create."))]
    [else
     (define-values (new-state created-or-err)
       (create-thing-from-payload state kind-sym direct payload))
     (if (not new-state)
         (make-err 422 state (list created-or-err))
         (make-ok 201 new-state
                  (list (string-append "Created "
                                       (thing-inst-name created-or-err)
                                       " (" (symbol->string (thing-inst-id created-or-err)) ")."))
                  (list (hash "type" "create"
                              "id" (symbol->string (thing-inst-id created-or-err))
                              "kind" (symbol->string kind-sym)))))]))

(define (carry-out-update state direct payload)
  (define spec (world-state-spec state))
  (define t (resolve-thing-by-token state direct (world-visible-things state)))
  (cond
    [(not (and t (matches-expected-kind? spec t payload)))
     (make-err 404 state (list "Entity not found."))]
    [else
     (define kind-props (world-kind-properties spec (thing-inst-kind t)))
     (define clean-props (strip-meta-props payload kind-props))
     (define new-name
       (let ([n (hash-ref payload 'name #f)])
         (if (and (string? n) (> (string-length (str-trim n)) 0)) n #f)))
     (define new-desc
       (let ([d (hash-ref payload 'description #f)])
         (if (string? d) d #f)))
     (define-values (new-state updated-or-err)
       (world-update-thing state (thing-inst-id t) clean-props new-name new-desc))
     (if (not new-state)
         (make-err 422 state (list updated-or-err))
         (make-ok 200 new-state
                  (list (string-append "Updated " (thing-inst-name updated-or-err) "."))
                  (list (hash "type" "update"
                              "id" (symbol->string (thing-inst-id updated-or-err))))))]))

(define (carry-out-delete state direct payload)
  (define spec (world-state-spec state))
  (define t (resolve-thing-by-token state direct (world-visible-things state)))
  (cond
    [(not (and t (matches-expected-kind? spec t payload)))
     (make-err 404 state (list "Entity not found."))]
    [else
     (define-values (new-state deleted-or-err)
       (world-delete-thing state (thing-inst-id t)))
     (if (not new-state)
         (make-err 404 state (list deleted-or-err))
         (make-ok 200 new-state
                  (list (string-append "Deleted " (thing-inst-name deleted-or-err) "."))
                  (list (hash "type" "delete"
                              "id" (symbol->string (thing-inst-id deleted-or-err))))))]))

(define (carry-out-help state)
  (define spec (world-state-spec state))
  (define rdef (world-room spec (world-state-current-room state)))
  (define exit-keys
    (if rdef
        (sort-strings-asc
         (map (lambda (p) (symbol->string (car p)))
              (pairs-from-hash-or-alist (room-def-exits rdef))))
        '()))
  (define verb-names (map symbol->string canonical-verbs))
  (define msg
    (string-append "Available verbs: " (str-join verb-names ", ") "."
                   (if (null? exit-keys)
                       ""
                       (string-append " Exits: " (str-join exit-keys ", ") "."))))
  (make-ok 200 state (list msg) '()))

(define (default-carry-out state act)
  (define verb (action-verb act))
  (define direct (action-direct act))
  (define indirect (action-indirect act))
  (define payload (normalize-payload (action-payload act)))
  (cond
    [(eq? verb 'look) (carry-out-look state direct payload)]
    [(eq? verb 'examine) (carry-out-examine state direct payload)]
    [(eq? verb 'go) (carry-out-go state direct payload)]
    [(eq? verb 'take) (carry-out-take state direct)]
    [(eq? verb 'drop) (carry-out-drop state direct)]
    [(eq? verb 'inventory) (carry-out-inventory state)]
    [(eq? verb 'talk) (carry-out-talk state direct)]
    [(eq? verb 'use) (carry-out-use state direct indirect)]
    [(or (eq? verb 'order) (eq? verb 'create)) (carry-out-create state direct payload)]
    [(eq? verb 'update) (carry-out-update state direct payload)]
    [(eq? verb 'delete) (carry-out-delete state direct payload)]
    [(eq? verb 'help) (carry-out-help state)]
    [else
     (make-err 400 state (list (string-append "Unknown action: " (symbol->string verb))))]))
