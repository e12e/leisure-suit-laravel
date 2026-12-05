#lang racket/base

(require "world.rkt"
         "search.rkt")

(provide
 (struct-out action)
 (struct-out action-result)
 canonical-verbs
 thing->scene-hash
 build-scene-data
 build-sitemap-data
 resolve-exit-target
 resolve-room-token
 find-active-guest
 format-thing-details
 default-carry-out
 normalize-payload
 as-sym
 resolve-thing-by-token
 create-thing-from-payload
 ;; Pure rulebook evaluation / matching helpers (re-exported by rulebooks.rkt)
 resolve-action-thing
 resolve-go-target
 stable-sort-rules-desc
 phase-rules
 eval-condition
 target-spec-matches?
 rule-matches-action?
 apply-effect
 run-matching-rules
 find-first-matching-rule)

;; ---------------------------------------------------------------------------
;; Action & Result Structs
;; ---------------------------------------------------------------------------

(struct action (verb direct indirect payload) #:transparent)
(struct action-result (ok? status state messages diffs scene) #:transparent)

(define canonical-verbs
  '(look examine go travel take drop use talk order create delete update search inventory help))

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
                             "type" (symbol->string (prop-base-type (prop-def-type pd)))
                             "required" (if (prop-type-required? (prop-def-type pd)) #t #f)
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

(define (find-first-thing-of-kind state kind-sym)
  (define spec (world-state-spec state))
  (define (first-matching ts)
    (let loop ([xs (sort-things-by-id ts)])
      (cond
        [(null? xs) #f]
        [(world-kind-is-a? spec (thing-inst-kind (car xs)) kind-sym) (car xs)]
        [else (loop (cdr xs))])))
  (or (first-matching (world-room-things state (world-state-current-room state)))
      (first-matching (world-things-list state))))

(define (find-active-guest state)
  (define spec (world-state-spec state))
  (define flagged-id (world-flag state 'active-guest #f))
  (define flagged (and flagged-id (world-get-thing state flagged-id)))
  (if (and flagged (world-kind-is-a? spec (thing-inst-kind flagged) 'guest))
      flagged
      (find-first-thing-of-kind state 'guest)))

(define (find-relation-source state rel-sym)
  (define rdef (world-relation-def (world-state-spec state) rel-sym))
  (define from-kind (and rdef (relation-def-from-kind rdef)))
  (if (and from-kind (not (eq? from-kind 'guest)))
      (find-first-thing-of-kind state from-kind)
      (find-active-guest state)))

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

(define (resolve-room-token-exact spec raw-str)
  (let* ([norm-sym (as-sym raw-str)]
         [lower-str (str-downcase raw-str)]
         [route-str (if (str-prefix? raw-str "/")
                        raw-str
                        (string-append "/" raw-str))]
         [route-lower (str-downcase route-str)])
    (or (and norm-sym (world-room spec norm-sym) norm-sym)
        (let ([by-route (world-find-room-by-route spec raw-str)])
          (and by-route (room-def-id by-route)))
        (let ([by-slash (world-find-room-by-route spec route-str)])
          (and by-slash (room-def-id by-slash)))
        (let loop ([rs (world-rooms-list spec)])
          (cond
            [(null? rs) #f]
            [(or (string=? (str-downcase (room-def-name (car rs))) lower-str)
                 (string=? (str-downcase (room-def-route (car rs))) route-lower))
             (room-def-id (car rs))]
            [else (loop (cdr rs))])))))

(define (strip-room-article s)
  (define lower (str-downcase s))
  (cond
    [(str-prefix? lower "the ") (str-trim (substring s 4))]
    [(str-prefix? lower "an ") (str-trim (substring s 3))]
    [(str-prefix? lower "a ") (str-trim (substring s 2))]
    [else #f]))

(define (resolve-room-token spec target)
  (cond
    [(not (or (symbol? target) (string? target))) #f]
    [else
     (define raw-str (str-trim (if (symbol? target) (symbol->string target) target)))
     (if (string=? raw-str "")
         #f
         (or (resolve-room-token-exact spec raw-str)
             (let ([stripped (strip-room-article raw-str)])
               (and stripped
                    (not (string=? stripped ""))
                    (resolve-room-token-exact spec stripped)))))]))

(define (resolve-action-thing state act)
  (define direct (action-direct act))
  (and direct
       (or (resolve-thing-by-token state direct (world-visible-things state))
           (resolve-thing-by-token state direct (world-things-list state)))))

(define (resolve-go-target state direct)
  (define spec (world-state-spec state))
  (define dir-sym (as-sym direct))
  (and direct
       (or (and dir-sym (resolve-exit-target state dir-sym))
           (resolve-room-token spec direct))))

(define (stable-sort-rules-desc rules)
  (define (insert r sorted)
    (cond
      [(null? sorted) (list r)]
      [(> (rule-def-priority r) (rule-def-priority (car sorted)))
       (cons r sorted)]
      [else
       (cons (car sorted) (insert r (cdr sorted)))]))
  (let loop ([rs rules] [acc '()])
    (if (null? rs)
        acc
        (loop (cdr rs) (insert (car rs) acc)))))

(define (phase-rules spec phase)
  (define filtered
    (let loop ([rs (world-spec-rules spec)] [acc '()])
      (cond
        [(null? rs) (reverse acc)]
        [(eq? (rule-def-phase (car rs)) phase)
         (loop (cdr rs) (cons (car rs) acc))]
        [else (loop (cdr rs) acc)])))
  (stable-sort-rules-desc filtered))

;; ---------------------------------------------------------------------------
;; Pure Condition Evaluation & Rule Matching
;; ---------------------------------------------------------------------------

(define (normalized-user-sym v)
  (cond
    [(not v) #f]
    [(symbol? v) (normalize-id v)]
    [(string? v)
     (if (string=? (str-trim v) "") #f (normalize-id v))]
    [else #f]))

(define (player-is-owner? state act)
  (define t (resolve-action-thing state act))
  (define session-uid (normalized-user-sym (world-flag state 'session-user-id #f)))
  (define session-handle (normalized-user-sym (world-flag state 'session-handle #f)))
  (define target-owner (and t (thing-inst-owner-id t) (normalized-user-sym (thing-inst-owner-id t))))
  (cond
    [(and target-owner (not (eq? target-owner 'player)))
     (or (and session-uid (eq? target-owner session-uid))
         (and session-handle (eq? target-owner session-handle)))]
    [(and t (eq? (thing-inst-owner-id t) 'player))
     #t]
    [else
     (if (world-flag state 'owner #f) #t #f)]))

(define (eval-condition state act cond-expr)
  (define spec (world-state-spec state))
  (define payload (normalize-payload (action-payload act)))
  (cond
    [(eq? cond-expr #t) #t]
    [(eq? cond-expr #f) #f]
    [(procedure? cond-expr) (if (cond-expr state act) #t #f)]
    [(not (pair? cond-expr)) (if cond-expr #t #f)]
    [else
     (define head (car cond-expr))
     (cond
       [(eq? head 'flag-is)
        (let ([k (as-sym (cadr cond-expr))]
              [v (caddr cond-expr)])
          (if (and (eq? k 'owner) (eq? v #t))
              (player-is-owner? state act)
              (equal? (world-flag state k #f) v)))]
       [(eq? head 'flag-not)
        (let ([k (as-sym (cadr cond-expr))])
          (if (eq? k 'owner)
              (not (player-is-owner? state act))
              (not (world-flag state k #f))))]
       [(eq? head 'in-room)
        (eq? (world-state-current-room state) (as-sym (cadr cond-expr)))]
       [(eq? head 'carrying)
        (let ([target (as-sym (cadr cond-expr))])
          (let loop ([inv (world-inventory state)])
            (cond
              [(null? inv) #f]
              [(or (eq? (thing-inst-id (car inv)) target)
                   (world-kind-is-a? spec (thing-inst-kind (car inv)) target))
               #t]
              [else (loop (cdr inv))])))]
       [(eq? head 'target-is)
        (let* ([wanted (as-sym (cadr cond-expr))]
               [direct-sym (as-sym (action-direct act))]
               [t (resolve-action-thing state act)])
          (cond
            [(or (eq? (action-verb act) 'go)
                 (eq? (action-verb act) 'travel))
             (let ([go-target (resolve-go-target state (action-direct act))])
               (or (eq? go-target wanted) (eq? direct-sym wanted)))]
            [else
             (or (eq? direct-sym wanted)
                 (and t (eq? (thing-inst-id t) wanted)))]))]
       [(eq? head 'target-is-kind)
        (let* ([wanted-kind (as-sym (cadr cond-expr))]
               [direct-sym (as-sym (action-direct act))]
               [exp-kind (or (as-sym (hash-ref payload 'expected-kind #f))
                             (as-sym (hash-ref payload 'kind #f)))]
               [t (resolve-action-thing state act)])
          (or (and direct-sym
                   (world-kind-def spec direct-sym)
                   (world-kind-is-a? spec direct-sym wanted-kind))
              (and t (world-kind-is-a? spec (thing-inst-kind t) wanted-kind))
              (and exp-kind (world-kind-is-a? spec exp-kind wanted-kind))))]
       [(eq? head 'and)
        (let loop ([xs (cdr cond-expr)])
          (cond
            [(null? xs) #t]
            [(eval-condition state act (car xs)) (loop (cdr xs))]
            [else #f]))]
       [(eq? head 'or)
        (let loop ([xs (cdr cond-expr)])
          (cond
            [(null? xs) #f]
            [(eval-condition state act (car xs)) #t]
            [else (loop (cdr xs))]))]
       [(eq? head 'not)
        (not (eval-condition state act (cadr cond-expr)))]
       [else #f])]))

(define (target-spec-matches? state rule act)
  (define spec (world-state-spec state))
  (define tspec (rule-def-target-spec rule))
  (define direct (action-direct act))
  (define direct-sym (as-sym direct))
  (define payload (normalize-payload (action-payload act)))
  (cond
    [(or (not tspec) (eq? tspec 'any) (eq? tspec '*)) #t]
    [(symbol? tspec)
     (let ([t (resolve-action-thing state act)])
       (or (eq? direct-sym tspec)
           (and (or (eq? (action-verb act) 'go)
                    (eq? (action-verb act) 'travel))
                (eq? (resolve-go-target state direct) tspec))
           (and t (eq? (thing-inst-id t) tspec))
           (and (world-kind-def spec tspec)
                (or (and direct-sym
                         (world-kind-def spec direct-sym)
                         (world-kind-is-a? spec direct-sym tspec))
                    (and t (world-kind-is-a? spec (thing-inst-kind t) tspec))))))]
    [(pair? tspec)
     (define tag (car tspec))
     (cond
       [(eq? tag 'id)
        (define wanted (as-sym (cadr tspec)))
        (if (or (eq? (rule-def-verb rule) 'go)
                (eq? (action-verb act) 'go)
                (eq? (rule-def-verb rule) 'travel)
                (eq? (action-verb act) 'travel))
            (let ([go-target (resolve-go-target state direct)])
              (or (eq? go-target wanted)
                  (eq? direct-sym wanted)))
            (let ([t (resolve-action-thing state act)])
              (or (eq? direct-sym wanted)
                  (and t (eq? (thing-inst-id t) wanted)))))]
       [(eq? tag 'kind)
        (define wanted-kind (as-sym (cadr tspec)))
        (define exp-kind
          (or (as-sym (hash-ref payload 'expected-kind #f))
              (as-sym (hash-ref payload 'kind #f))))
        (define t (resolve-action-thing state act))
        (or (and direct-sym
                 (world-kind-def spec direct-sym)
                 (world-kind-is-a? spec direct-sym wanted-kind))
            (and t (world-kind-is-a? spec (thing-inst-kind t) wanted-kind))
            (and exp-kind (world-kind-is-a? spec exp-kind wanted-kind)))]
       [(eq? tag 'room)
        (eq? (world-state-current-room state) (as-sym (cadr tspec)))]
       [else #f])]
    [else #f]))

(define (rule-matches-action? state rule act)
  (define rverb (rule-def-verb rule))
  (define averb (action-verb act))
  (define verb-ok?
    (or (eq? rverb '*)
        (eq? rverb 'any)
        (eq? rverb averb)
        (and (eq? averb 'travel)
             (action-direct act)
             (eq? rverb 'go))))
  (and verb-ok?
       (target-spec-matches? state rule act)
       (eval-condition state act (rule-def-condition rule))))

;; ---------------------------------------------------------------------------
;; Rule Effect Execution & Matching Runners
;; ---------------------------------------------------------------------------

(define (apply-effect cur-state act eff status messages diffs)
  (define spec (world-state-spec cur-state))
  (define payload (normalize-payload (action-payload act)))
  (cond
    [(not eff)
     (values #t status cur-state messages diffs)]
    [(procedure? eff)
     (eff cur-state act status messages diffs)]
    [(not (pair? eff))
     (values #t status cur-state messages diffs)]
    [else
     (define head (car eff))
     (cond
       [(eq? head 'refuse)
        (let ([code (cadr eff)]
              [msg (caddr eff)])
          (values #f code cur-state (list msg) '()))]
       [(eq? head 'say)
        (values #t status cur-state (append messages (list (cadr eff))) diffs)]
       [(eq? head 'set-flag)
        (let* ([k (as-sym (cadr eff))]
               [v (caddr eff)]
               [next-state (world-set-flag cur-state k v)]
               [diff (hash "type" "flag"
                           "key" (symbol->string k)
                           "value" (json-safe-val v))])
          (values #t status next-state messages (append diffs (list diff))))]
       [(eq? head 'create-entity)
        (let* ([kind-sym (as-sym (cadr eff))]
               [rel-sym (and (pair? (cddr eff)) (caddr eff) (as-sym (caddr eff)))])
          (define-values (created-state inst-or-err)
            (create-thing-from-payload cur-state kind-sym (action-direct act) payload))
          (cond
            [(not created-state)
             (values #f 422 cur-state (list inst-or-err) '())]
            [else
             (define new-id (thing-inst-id inst-or-err))
             (define create-diff
               (hash "type" "create"
                     "id" (symbol->string new-id)
                     "kind" (symbol->string kind-sym)))
             (define create-msg
               (string-append "Created " (thing-inst-name inst-or-err)
                              " (" (symbol->string new-id) ")."))
             (if (not rel-sym)
                 (values #t 201 created-state
                         (append messages (list create-msg))
                         (append diffs (list create-diff)))
                 (let* ([rdef (world-relation-def (world-state-spec created-state) rel-sym)]
                        [from-kind (and rdef (relation-def-from-kind rdef))]
                        [source-inst (find-relation-source created-state rel-sym)])
                   (if (not source-inst)
                       (values #f 422 cur-state
                               (list (if (or (not from-kind) (eq? from-kind 'guest))
                                         "No active guest found for relation."
                                         "No active source entity found for relation."))
                               '())
                       (let-values ([(rel-state rel-err)
                                     (world-relate created-state rel-sym (thing-inst-id source-inst) new-id)])
                         (if (not rel-state)
                             (values #f 422 cur-state (list rel-err) '())
                             (let ([rel-diff
                                    (hash "type" "relate"
                                          "relation" (symbol->string rel-sym)
                                          "from" (symbol->string (thing-inst-id source-inst))
                                          "to" (symbol->string new-id))])
                               (values #t 201 rel-state
                                       (append messages (list create-msg))
                                       (append diffs (list create-diff rel-diff)))))))))]))]
       [(eq? head 'update-target)
        (let ([res (carry-out-update cur-state (action-direct act) payload)])
          (if (not (action-result-ok? res))
              (values #f (action-result-status res) cur-state (action-result-messages res) '())
              (values #t (action-result-status res)
                      (action-result-state res)
                      (append messages (action-result-messages res))
                      (append diffs (action-result-diffs res)))))]
       [(eq? head 'delete-target)
        (let ([t (or (resolve-thing-by-token cur-state (action-direct act) (world-visible-things cur-state))
                     (resolve-action-thing cur-state act))])
          (if (not t)
              (values #f 404 cur-state (list "Entity not found.") '())
              (let-values ([(next-state del-or-err)
                            (world-delete-thing cur-state (thing-inst-id t))])
                (if (not next-state)
                    (values #f 404 cur-state (list del-or-err) '())
                    (values #t status next-state
                            (append messages (list (string-append "Deleted " (thing-inst-name del-or-err) ".")))
                            (append diffs (list (hash "type" "delete"
                                                      "id" (symbol->string (thing-inst-id del-or-err))))))))))]
       [(eq? head 'move-player)
        (let* ([room-id (as-sym (cadr eff))]
               [rdef (world-room spec room-id)])
          (if (not rdef)
              (values #f 404 cur-state (list "Unknown room.") '())
              (let ([next-state (world-set-current-room cur-state room-id)])
                (values #t status next-state
                        (append messages (list (string-append "Moved to " (room-def-name rdef) ".")))
                        (append diffs (list (hash "type" "enter"
                                                  "room" (symbol->string room-id))))))))]
       [(eq? head 'seq)
        (let loop ([es (cdr eff)]
                   [st cur-state]
                   [code status]
                   [msgs messages]
                   [ds diffs])
          (if (null? es)
              (values #t code st msgs ds)
              (let-values ([(ok? next-code next-st next-msgs next-ds)
                            (apply-effect st act (car es) code msgs ds)])
                (if (not ok?)
                    (values #f next-code next-st next-msgs next-ds)
                    (loop (cdr es) next-st next-code next-msgs next-ds)))))]
       [else
        (values #t status cur-state messages diffs)])]))

(define (run-matching-rules rules cur-state act status messages diffs)
  (let loop ([rs rules]
             [st cur-state]
             [code status]
             [msgs messages]
             [ds diffs]
             [matched? #f])
    (cond
      [(null? rs)
       (values #t code st msgs ds matched?)]
      [(rule-matches-action? st (car rs) act)
       (define-values (ok? next-code next-st next-msgs next-ds)
         (apply-effect st act (rule-def-effect (car rs)) code msgs ds))
       (if (not ok?)
           (values #f next-code next-st next-msgs next-ds #t)
           (loop (cdr rs) next-st next-code next-msgs next-ds #t))]
      [else
       (loop (cdr rs) st code msgs ds matched?)])))

(define (find-first-matching-rule rules state act)
  (let loop ([rs rules])
    (cond
      [(null? rs) #f]
      [(rule-matches-action? state (car rs) act) (car rs)]
      [else (loop (cdr rs))])))

;; ---------------------------------------------------------------------------
;; Sitemap Projection (Pure 2D Layout + Guard Inspection)
;; ---------------------------------------------------------------------------

(define (sort-rooms-by-id-asc rs)
  (define (insert r sorted)
    (cond
      [(null? sorted) (list r)]
      [(string<=? (symbol->string (room-def-id r))
                  (symbol->string (room-def-id (car sorted))))
       (cons r sorted)]
      [else (cons (car sorted) (insert r (cdr sorted)))]))
  (let loop ([xs rs] [acc '()])
    (if (null? xs)
        acc
        (loop (cdr xs) (insert (car xs) acc)))))

(define (sort-exit-pairs-asc ps)
  (define (key->str k)
    (if (symbol? k) (symbol->string k) (format "~a" k)))
  (define (insert p sorted)
    (cond
      [(null? sorted) (list p)]
      [(string<=? (key->str (car p))
                  (key->str (caar sorted)))
       (cons p sorted)]
      [else (cons (car sorted) (insert p (cdr sorted)))]))
  (let loop ([xs ps] [acc '()])
    (if (null? xs)
        acc
        (loop (cdr xs) (insert (car xs) acc)))))

(define (direction-grid-delta dir)
  (define d (expand-direction-abbrev (as-sym dir)))
  (cond
    [(eq? d 'north) (cons 0 -1)]
    [(eq? d 'south) (cons 0 1)]
    [(eq? d 'east) (cons 1 0)]
    [(eq? d 'west) (cons -1 0)]
    [(eq? d 'northeast) (cons 1 -1)]
    [(eq? d 'northwest) (cons -1 -1)]
    [(eq? d 'southeast) (cons 1 1)]
    [(eq? d 'southwest) (cons -1 1)]
    [(or (eq? d 'up) (eq? d 'in)) (cons 1 -1)]
    [(or (eq? d 'down) (eq? d 'out)) (cons -1 1)]
    [else (cons 1 0)]))

(define collision-step-offsets
  '((1 . 0) (0 . 1) (-1 . 0) (0 . -1)
    (1 . 1) (-1 . 1) (1 . -1) (-1 . -1)
    (2 . 0) (0 . 2) (-2 . 0) (0 . -2)))

(define (coord-occupied? occupied cx cy)
  (let loop ([ps occupied])
    (cond
      [(null? ps) #f]
      [(and (= (caar ps) cx) (= (cdar ps) cy)) #t]
      [else (loop (cdr ps))])))

(define (find-free-grid-coord base-x base-y occupied)
  (if (not (coord-occupied? occupied base-x base-y))
      (cons base-x base-y)
      (let loop ([offs collision-step-offsets])
        (cond
          [(null? offs)
           (let scan ([k 1])
             (if (not (coord-occupied? occupied (+ base-x k) base-y))
                 (cons (+ base-x k) base-y)
                 (scan (+ k 1))))]
          [(not (coord-occupied? occupied (+ base-x (caar offs)) (+ base-y (cdar offs))))
           (cons (+ base-x (caar offs)) (+ base-y (cdar offs)))]
          [else (loop (cdr offs))]))))

(define (max-occupied-x occupied)
  (let loop ([ps occupied] [mx 0])
    (if (null? ps)
        mx
        (loop (cdr ps) (if (> (caar ps) mx) (caar ps) mx)))))

(define (compute-room-grid-coords spec ordered-rooms)
  (cond
    [(null? ordered-rooms) (hasheq)]
    [else
     (define start-id
       (let ([init-id (world-spec-initial-room spec)])
         (if (and init-id (world-room spec init-id))
             init-id
             (room-def-id (car ordered-rooms)))))
     (define (bfs-from queue coords occupied)
       (if (null? queue)
           (values coords occupied)
           (let* ([rid (car queue)]
                  [rest-q (cdr queue)]
                  [rdef (world-room spec rid)]
                  [cur-xy (hash-ref coords rid (cons 0 0))]
                  [exits (if rdef
                             (sort-exit-pairs-asc (pairs-from-hash-or-alist (room-def-exits rdef)))
                             '())])
             (let step-exits ([es exits] [q rest-q] [c coords] [occ occupied])
               (if (null? es)
                   (bfs-from q c occ)
                   (let* ([dir (caar es)]
                          [dst (as-sym (cdar es))])
                     (if (or (not dst) (not (world-room spec dst)) (hash-has-key? c dst))
                         (step-exits (cdr es) q c occ)
                         (let* ([delta (direction-grid-delta dir)]
                                [free-xy (find-free-grid-coord (+ (car cur-xy) (car delta))
                                                               (+ (cdr cur-xy) (cdr delta))
                                                               occ)])
                           (step-exits (cdr es)
                                       (append q (list dst))
                                       (hash-set c dst free-xy)
                                       (cons free-xy occ))))))))))
     (define start-xy (cons 0 0))
     (define-values (coords0 occ0)
       (bfs-from (list start-id) (hasheq start-id start-xy) (list start-xy)))
     (let cover-all ([rs ordered-rooms] [coords coords0] [occ occ0])
       (if (null? rs)
           coords
           (let ([rid (room-def-id (car rs))])
             (if (hash-has-key? coords rid)
                 (cover-all (cdr rs) coords occ)
                 (let* ([seed-xy (find-free-grid-coord (+ (max-occupied-x occ) 2) 0 occ)])
                   (define-values (next-coords next-occ)
                     (bfs-from (list rid) (hash-set coords rid seed-xy) (cons seed-xy occ)))
                   (cover-all (cdr rs) next-coords next-occ))))))]))

(define (room-lock-status state room-id)
  (define spec (world-state-spec state))
  (define probe-act (action 'travel room-id #f (hasheq 'http-route? #t)))
  (define-values (b-ok? _bs b-state b-msgs _bd _bm)
    (run-matching-rules (phase-rules spec 'before) state probe-act 200 '() '()))
  (if (not b-ok?)
      (values #t (if (pair? b-msgs) (car b-msgs) "Locked."))
      (let-values ([(c-ok? _cs _c-state c-msgs _cd _cm)
                    (run-matching-rules (phase-rules spec 'check) b-state probe-act 200 '() '())])
        (if (not c-ok?)
            (values #t (if (pair? c-msgs) (car c-msgs) "Locked."))
            (values #f #f)))))

(define (normalize-grid-coord val min-v span)
  (if (= span 0)
      50
      (+ 20 (quotient (+ (* 60 (- val min-v)) (quotient span 2)) span))))

(define (build-sitemap-data state)
  (define spec (world-state-spec state))
  (define cur-room (world-state-current-room state))
  (define raw-rooms (world-rooms-list spec))
  (define ordered-rooms
    (if (hash? (world-spec-rooms spec))
        (sort-rooms-by-id-asc raw-rooms)
        raw-rooms))
  (define grid-coords (compute-room-grid-coords spec ordered-rooms))
  (define coord-list (hash-map grid-coords (lambda (_k v) v)))
  (define-values (min-x max-x min-y max-y)
    (if (null? coord-list)
        (values 0 0 0 0)
        (let loop ([ps (cdr coord-list)]
                   [mnx (caar coord-list)] [mxx (caar coord-list)]
                   [mny (cdar coord-list)] [mxy (cdar coord-list)])
          (if (null? ps)
              (values mnx mxx mny mxy)
              (let ([x (caar ps)] [y (cdar ps)])
                (loop (cdr ps)
                      (min mnx x) (max mxx x)
                      (min mny y) (max mxy y)))))))
  (define span-x (- max-x min-x))
  (define span-y (- max-y min-y))
  (define room-hashes
    (map (lambda (rdef)
           (define rid (room-def-id rdef))
           (define xy (hash-ref grid-coords rid (cons 0 0)))
           (define-values (locked? lock-reason) (room-lock-status state rid))
           (hash "id" (symbol->string rid)
                 "name" (room-def-name rdef)
                 "route" (room-def-route rdef)
                 "description" (room-def-description rdef)
                 "backdrop" (room-def-backdrop rdef)
                 "current" (eq? rid cur-room)
                 "entityCount" (length (world-room-things state rid))
                 "exits" (exits->scene-hash (room-def-exits rdef))
                 "locked" (if locked? #t #f)
                 "lockReason" lock-reason
                 "x" (normalize-grid-coord (car xy) min-x span-x)
                 "y" (normalize-grid-coord (cdr xy) min-y span-y)))
         ordered-rooms))
  (define edges
    (let loop ([rs ordered-rooms] [acc '()])
      (if (null? rs)
          (reverse acc)
          (let* ([rdef (car rs)]
                 [from-str (symbol->string (room-def-id rdef))]
                 [exits (sort-exit-pairs-asc (pairs-from-hash-or-alist (room-def-exits rdef)))])
            (loop (cdr rs)
                  (let add-ex ([es exits] [a acc])
                    (if (null? es)
                        a
                        (add-ex (cdr es)
                                (cons (hash "from" from-str
                                            "to" (if (symbol? (cdar es))
                                                     (symbol->string (cdar es))
                                                     (format "~a" (cdar es)))
                                            "direction" (if (symbol? (caar es))
                                                            (symbol->string (caar es))
                                                            (format "~a" (caar es))))
                                      a)))))))))
  (hash "title" (world-spec-title spec)
        "currentRoom" (if cur-room (symbol->string cur-room) "")
        "rooms" room-hashes
        "edges" edges))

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
  (define meta-keys
    '(http-route? expected-kind id kind description portable room-id roomId visible-only?))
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

(define (find-prop-def-in defs k)
  (let loop ([ds defs])
    (cond
      [(null? ds) #f]
      [(eq? (prop-def-name (car ds)) k) (car ds)]
      [else (loop (cdr ds))])))

(define (find-unknown-prop-key clean-props kind-props)
  (let loop ([ps (hasheq->alist clean-props)])
    (cond
      [(null? ps) #f]
      [(find-prop-def-in kind-props (caar ps)) (loop (cdr ps))]
      [else (caar ps)])))

(define (apply-portable-update state tid portable?)
  (define t (world-get-thing state tid))
  (if (not t)
      state
      (let ([next-t (thing-inst (thing-inst-id t)
                                (thing-inst-kind t)
                                (thing-inst-name t)
                                (thing-inst-room-id t)
                                (thing-inst-owner-id t)
                                (thing-inst-properties t)
                                (thing-inst-description t)
                                portable?)])
        (world-state (world-state-spec state)
                     (world-state-current-room state)
                     (hash-set (world-state-things state) tid next-t)
                     (world-state-relations state)
                     (world-state-flags state)
                     (world-state-next-id state)
                     (world-state-log state)))))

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
  (define raw-session-uid (world-flag state 'session-user-id #f))
  (define owner-id-sym
    (let ([s (normalized-user-sym raw-session-uid)])
      (if (and s (not (eq? s 'player))) s #f)))
  (world-create-thing state
                      opt-id
                      kind-sym
                      opt-name
                      (world-state-current-room state)
                      owner-id-sym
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
  (define visible-only? (if (hash-ref payload 'visible-only? #f) #t #f))
  (define t
    (or (resolve-thing-by-token state direct (world-visible-things state))
        (and (not visible-only?)
             (resolve-thing-by-token state direct (sort-things-by-id (world-things-list state))))))
  (cond
    [(not (and t (matches-expected-kind? spec t payload)))
     (make-err 404 state (list "Entity not found."))]
    [else
     (define kind-sym (thing-inst-kind t))
     (define kind-props (world-kind-properties spec kind-sym))
     (define raw-clean (strip-meta-props payload kind-props))
     (define has-name? (hash-has-key? payload 'name))
     (define raw-name (if has-name? (hash-ref payload 'name) #f))
     (define name-ok?
       (or (not has-name?)
           (and (string? raw-name) (> (string-length (str-trim raw-name)) 0))))
     (define clean-props
       (if (and has-name? (not (find-prop-def-in kind-props 'name)))
           (hash-remove raw-clean 'name)
           raw-clean))
     (define has-desc?
       (and (hash-has-key? payload 'description)
            (not (find-prop-def-in kind-props 'description))))
     (define raw-desc (if has-desc? (hash-ref payload 'description) #f))
     (define desc-ok? (or (not has-desc?) (string? raw-desc)))
     (define has-port?
       (and (hash-has-key? payload 'portable)
            (not (find-prop-def-in kind-props 'portable))))
     (define raw-port (if has-port? (hash-ref payload 'portable) #f))
     (define port-ok? (or (not has-port?) (boolean? raw-port)))
     (define has-room?
       (and (or (hash-has-key? payload 'room-id)
                (hash-has-key? payload 'roomId))
            (not (find-prop-def-in kind-props 'room-id))
            (not (find-prop-def-in kind-props 'roomId))))
     (define raw-room
       (cond
         [(not has-room?) #f]
         [(hash-has-key? payload 'room-id) (hash-ref payload 'room-id)]
         [else (hash-ref payload 'roomId)]))
     (define resolved-room (if has-room? (resolve-room-token spec raw-room) #f))
     (define room-ok? (or (not has-room?) (if resolved-room #t #f)))
     (define unknown-key (find-unknown-prop-key clean-props kind-props))
     (cond
       [(not name-ok?)
        (make-err 422 state (list "Property 'name' expects non-empty text."))]
       [(not desc-ok?)
        (make-err 422 state (list "Property 'description' expects text."))]
       [(not port-ok?)
        (make-err 422 state (list "Property 'portable' expects boolean."))]
       [(not room-ok?)
        (make-err 422 state (list (format "Unknown room: ~a" raw-room)))]
       [unknown-key
        (make-err 422 state
                  (list (string-append "Unknown property '"
                                       (symbol->string unknown-key)
                                       "' for kind '"
                                       (symbol->string kind-sym)
                                       "'.")))]
       [else
        (define new-name (if has-name? raw-name #f))
        (define new-desc (if has-desc? raw-desc #f))
        (define-values (new-state updated-or-err)
          (world-update-thing state (thing-inst-id t) clean-props new-name new-desc))
        (if (not new-state)
            (make-err 422 state (list updated-or-err))
            (let* ([tid (thing-inst-id updated-or-err)]
                   [st1 (if has-port? (apply-portable-update new-state tid raw-port) new-state)]
                   [moved? (and has-room?
                                (or (not (eq? resolved-room (thing-inst-room-id t)))
                                    (thing-inst-owner-id t)))]
                   [st2 (if has-room?
                            (world-move-thing st1 tid resolved-room #f)
                            st1)]
                   [final-thing (world-get-thing st2 tid)]
                   [id-str (symbol->string tid)]
                   [base-diffs (list (hash "type" "update" "id" id-str))]
                   [diffs (if moved?
                              (append base-diffs
                                      (list (hash "type" "move"
                                                  "id" id-str
                                                  "roomId" (symbol->string resolved-room))))
                              base-diffs)])
              (make-ok 200 st2
                       (list (string-append "Updated " (thing-inst-name final-thing) "."))
                       diffs)))])]))

(define (format-sitemap-summary sitemap)
  (define cur-id (hash-ref sitemap "currentRoom" ""))
  (define rooms (hash-ref sitemap "rooms" '()))
  (define parts
    (map (lambda (r)
           (define name (hash-ref r "name" ""))
           (define route (hash-ref r "route" ""))
           (define cur? (hash-ref r "current" #f))
           (define locked? (hash-ref r "locked" #f))
           (string-append name " (" route ")"
                          (if cur? " [here]" "")
                          (if locked? " [locked]" "")))
         rooms))
  (if (null? parts)
      (string-append "Current room: " cur-id ".")
      (string-append "Map: " (str-join parts "; ") ".")))

(define (carry-out-travel state direct payload)
  (define spec (world-state-spec state))
  (cond
    [(not direct)
     (define sitemap (build-sitemap-data state))
     (make-ok 200 state (list (format-sitemap-summary sitemap)) '())]
    [else
     (define resolved
       (or (resolve-exit-target state direct)
           (resolve-room-token spec direct)))
     (if (and resolved (world-room spec resolved))
         (carry-out-go state resolved (hash-set payload 'http-route? #t))
         (make-err 404 state (list "Unknown destination room.")))]))

(define (carry-out-search state direct payload)
  (define query-str
    (cond
      [(string? direct) direct]
      [(symbol? direct) (symbol->string direct)]
      [direct (format "~a" direct)]
      [else ""]))
  (define trimmed (str-trim query-str))
  (cond
    [(string=? trimmed "")
     (make-err 400 state (list "Search for what?"))]
    [else
     (define kind-filter
       (or (as-sym (hash-ref payload 'kind #f))
           (as-sym (hash-ref payload 'expected-kind #f))))
     (define hits (search-world state trimmed kind-filter))
     (define msg
       (if (null? hits)
           (string-append "No matches for \"" trimmed "\".")
           (let ([items
                  (map (lambda (h)
                         (define loc (if (search-hit-room-id h)
                                         (symbol->string (search-hit-room-id h))
                                         "inventory"))
                         (string-append (search-hit-title h)
                                        " (" (symbol->string (search-hit-kind h))
                                        " in " loc "): "
                                        (search-hit-snippet h)))
                       hits)])
             (string-append "Search results for \"" trimmed "\" ("
                            (number->string (length hits)) "): "
                            (str-join items "; ")))))
     (make-ok 200 state (list msg) '())]))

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
    [(eq? verb 'travel) (carry-out-travel state direct payload)]
    [(eq? verb 'take) (carry-out-take state direct)]
    [(eq? verb 'drop) (carry-out-drop state direct)]
    [(eq? verb 'inventory) (carry-out-inventory state)]
    [(eq? verb 'talk) (carry-out-talk state direct)]
    [(eq? verb 'use) (carry-out-use state direct indirect)]
    [(or (eq? verb 'order) (eq? verb 'create)) (carry-out-create state direct payload)]
    [(eq? verb 'update) (carry-out-update state direct payload)]
    [(eq? verb 'delete) (carry-out-delete state direct payload)]
    [(eq? verb 'search) (carry-out-search state direct payload)]
    [(eq? verb 'help) (carry-out-help state)]
    [else
     (make-err 400 state (list (string-append "Unknown action: " (symbol->string verb))))]))
