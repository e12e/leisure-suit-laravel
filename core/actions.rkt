#lang racket/base

(require "strings.rkt"
         "world.rkt"
         "design.rkt"
         "search.rkt"
         "format.rkt")

(provide
 (struct-out action)
 (except-out (struct-out action-result) action-result make-action-result-raw)
 (rename-out [make-action-result action-result])
 action-result-results
 action-result-unlock-hint
 pick-post-verb-for-spec
 build-map-theme-data
 build-ledger-summary
 build-create-kinds
 canonical-verbs
 thing->scene-hash
 build-scene-data
 build-sitemap-data/locks
 resolve-exit-target
 resolve-room-token
 find-active-guest
 find-relation-source
 format-room-summary
 format-thing-details
 default-carry-out
 carry-out-update
 carry-out-delete
 normalize-payload
 as-sym
 json-safe-val
 pairs-from-hash-or-alist
 sort-things-by-id
 resolve-thing-by-token
 create-thing-from-payload
 resolve-action-thing
 resolve-go-target)

;; ---------------------------------------------------------------------------
;; Action & Result Structs
;; ---------------------------------------------------------------------------

(struct action (verb direct indirect payload) #:transparent)
(struct action-result (ok? status state messages diffs scene meta)
  #:transparent
  #:constructor-name make-action-result-raw)

(define (make-action-result ok? status state messages diffs scene [meta (hasheq)])
  (make-action-result-raw ok? status state messages diffs scene meta))

(define (action-result-results res)
  (hash-ref (action-result-meta res) 'results #f))

(define (action-result-unlock-hint res)
  (hash-ref (action-result-meta res) 'unlockHint #f))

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
    [(list? v) (safe-map json-safe-val v)]
    [(pair? v) (cons (json-safe-val (car v)) (json-safe-val (cdr v)))]
    [else v]))

(define (sym-hash->str-hash h)
  (define ps (hash-map h cons))
  (define acc (hash))
  (run-iterative
   (lambda () (pair? ps))
   (lambda ()
     (let inner ([k 0])
       (when (and (< k 32) (pair? ps))
         (define p (car ps))
         (set! ps (cdr ps))
         (define key (car p))
         (define ks (if (symbol? key) (symbol->string key) (format "~a" key)))
         (set! acc (hash-set acc ks (json-safe-val (cdr p))))
         (inner (+ k 1))))))
  acc)

(define (normalize-payload p)
  (cond
    [(not p) (hasheq)]
    [(hash? p)
     (define ps (hash-map p cons))
     (define acc (hasheq))
     (run-iterative
      (lambda () (pair? ps))
      (lambda ()
        (let inner ([k 0])
          (when (and (< k 32) (pair? ps))
            (define pair-p (car ps))
            (set! ps (cdr ps))
            (define key (car pair-p))
            (define ks (if (symbol? key) key (string->symbol (format "~a" key))))
            (set! acc (hash-set acc ks (cdr pair-p)))
            (inner (+ k 1))))))
     acc]
    [(list? p) (alist->hasheq p)]
    [else (hasheq)]))

(define (sort-things-by-id ts)
  (safe-merge-sort
   ts
   (lambda (a b)
     (string<=? (symbol->string (thing-inst-id a))
                (symbol->string (thing-inst-id b))))))

(define (pairs-from-hash-or-alist v)
  (cond
    [(not v) '()]
    [(hash? v) (hash-map v cons)]
    [(list? v) v]
    [else '()]))

;; ---------------------------------------------------------------------------
;; Scene Serialization
;; ---------------------------------------------------------------------------

(define (thing->scene-hash t [spec #f])
  (define props (thing-inst-properties t))
  (define raw-sprite (hash-ref props 'sprite #f))
  (define sprite-val
    (if (and (string? raw-sprite) (> (string-length (str-trim raw-sprite)) 0))
        (str-trim raw-sprite)
        #f))
  (hash "id" (symbol->string (thing-inst-id t))
        "kind" (symbol->string (thing-inst-kind t))
        "name" (thing-inst-name t)
        "roomId" (if (thing-inst-room-id t) (symbol->string (thing-inst-room-id t)) #f)
        "ownerId" (if (thing-inst-owner-id t) (symbol->string (thing-inst-owner-id t)) #f)
        "properties" (sym-hash->str-hash props)
        "description" (thing-inst-description t)
        "portable" (if (thing-inst-portable? t) #t #f)
        "isContent" (if (and spec (world-kind-is-content? spec (thing-inst-kind t))) #t #f)
        "isMap" (if (and spec (world-kind-is-a? spec (thing-inst-kind t) 'map)) #t #f)
        "sprite" sprite-val
        "visualPrompt" (or (thing-inst-visual-prompt t) #f)))

(define (exits->scene-hash exits)
  (define ps (pairs-from-hash-or-alist exits))
  (define acc (hash))
  (run-iterative
   (lambda () (pair? ps))
   (lambda ()
     (let inner ([k 0])
       (when (and (< k 32) (pair? ps))
         (define p (car ps))
         (set! ps (cdr ps))
         (define dir (car p))
         (define dst (cdr p))
         (set! acc
               (hash-set acc
                         (if (symbol? dir) (symbol->string dir) (format "~a" dir))
                         (if (symbol? dst) (symbol->string dst) (format "~a" dst))))
         (inner (+ k 1))))))
  acc)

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
  (define ps (pairs-from-hash-or-alist hotspots))
  (define acc (hash))
  (run-iterative
   (lambda () (pair? ps))
   (lambda ()
     (let inner ([k 0])
       (when (and (< k 32) (pair? ps))
         (define p (car ps))
         (set! ps (cdr ps))
         (define key (car p))
         (define v (cdr p))
         (set! acc
               (hash-set acc
                         (if (symbol? key) (symbol->string key) (format "~a" key))
                         (hotspot->scene-hash v)))
         (inner (+ k 1))))))
  acc)

(define (kinds->scene-hash spec)
  (define ks (world-kinds-list spec))
  (define acc (hash))
  (run-iterative
   (lambda () (pair? ks))
   (lambda ()
     (let inner ([k 0])
       (when (and (< k 16) (pair? ks))
         (define kd (car ks))
         (set! ks (cdr ks))
         (define kname (kind-def-name kd))
         (define props-list
           (safe-map (lambda (pd)
                       (hash "name" (symbol->string (prop-def-name pd))
                             "type" (symbol->string (prop-base-type (prop-def-type pd)))
                             "required" (if (prop-type-required? (prop-def-type pd)) #t #f)
                             "unique" (if (prop-type-unique? (prop-def-type pd)) #t #f)
                             "default" (json-safe-val (prop-def-default pd))))
                     (world-kind-properties spec kname)))
         (define entry
           (hash "name" (symbol->string kname)
                 "parent" (if (kind-def-parent kd)
                              (symbol->string (kind-def-parent kd))
                              #f)
                 "properties" props-list))
         (set! acc (hash-set acc (symbol->string kname) entry))
         (inner (+ k 1))))))
  acc)

(define (relations->scene-hash state)
  (define rs (hasheq->alist (world-state-relations state)))
  (define acc (hash))
  (run-iterative
   (lambda () (pair? rs))
   (lambda ()
     (let inner ([k 0])
       (when (and (< k 16) (pair? rs))
         (define r (car rs))
         (set! rs (cdr rs))
         (define rname (symbol->string (car r)))
         (define pairs
           (safe-map (lambda (p)
                       (list (symbol->string (car p))
                             (symbol->string (cdr p))))
                     (cdr r)))
         (set! acc (hash-set acc rname pairs))
         (inner (+ k 1))))))
  acc)

(define (capitalize-first s)
  (if (string=? s "")
      ""
      (string-append (string (char-upcase (string-ref s 0)))
                     (substring s 1))))

(define (has-verb-rule-for-kind-in-spec? spec verb kind-sym)
  (define rs (world-spec-rules spec))
  (define found #f)
  (run-iterative
   (lambda () (and (not found) (pair? rs)))
   (lambda ()
     (let inner ([k 0])
       (when (and (< k 16) (not found) (pair? rs))
         (define r (car rs))
         (set! rs (cdr rs))
         (define ts (rule-def-target-spec r))
         (define matches-kind?
           (or (eq? ts kind-sym)
               (and (pair? ts)
                    (eq? (car ts) 'kind)
                    (world-kind-is-a? spec kind-sym (as-sym (cadr ts))))))
         (when (and (eq? (rule-def-verb r) verb) matches-kind?)
           (set! found #t))
         (inner (+ k 1))))))
  found)

(define (pick-post-verb-for-spec spec kind-sym)
  (if (and (has-verb-rule-for-kind-in-spec? spec 'order kind-sym)
           (not (has-verb-rule-for-kind-in-spec? spec 'create kind-sym)))
      'order
      'create))

(define (build-map-theme-data spec)
  (define raw-map-title (str-trim (world-spec-map-title spec)))
  (define world-title (str-trim (world-spec-title spec)))
  (define title
    (cond
      [(not (string=? raw-map-title "")) raw-map-title]
      [(not (string=? world-title "")) (string-append world-title " Map")]
      [else "Site Map"]))
  (define button-label
    (if (not (string=? raw-map-title "")) raw-map-title "Site Map"))
  (define raw-sub (str-trim (world-spec-subtitle spec)))
  (define subtitle
    (if (not (string=? raw-sub "")) raw-sub "Room and HTTP route directory."))
  (define raw-theme (str-trim (world-spec-theme spec)))
  (define theme
    (if (not (string=? raw-theme "")) raw-theme "sci"))
  (hash "title" title
        "buttonLabel" button-label
        "subtitle" subtitle
        "theme" theme))

(define (build-ledger-summary state)
  (define spec (world-state-spec state))
  (define explicit-kinds (world-spec-status-kinds spec))
  (define chosen-kinds
    (if (pair? explicit-kinds)
        explicit-kinds
        (let ([ks (world-kinds-list spec)] [acc '()] [cnt 0])
          (run-iterative
           (lambda () (and (pair? ks) (< cnt 2)))
           (lambda ()
             (let inner ([m 0])
               (when (and (< m 16) (pair? ks) (< cnt 2))
                 (define kname (kind-def-name (car ks)))
                 (set! ks (cdr ks))
                 (unless (memq kname '(thing person scenery content map))
                   (set! acc (cons kname acc))
                   (set! cnt (+ cnt 1)))
                 (inner (+ m 1))))))
          (safe-reverse acc))))
  (define all-things (world-things-list state))
  (safe-map (lambda (k)
              (define cnt
                (let ([ts all-things] [n 0])
                  (run-iterative
                   (lambda () (pair? ts))
                   (lambda ()
                     (let inner ([m 0])
                       (when (and (< m 32) (pair? ts))
                         (when (world-kind-is-a? spec (thing-inst-kind (car ts)) k)
                           (set! n (+ n 1)))
                         (set! ts (cdr ts))
                         (inner (+ m 1))))))
                  n))
              (hash "kind" (symbol->string k)
                    "label" (capitalize-first (pluralize-kind-token k))
                    "count" cnt))
            chosen-kinds))

(define (kind-prop-defs-list spec kname)
  (safe-map (lambda (pd)
              (hash "name" (symbol->string (prop-def-name pd))
                    "type" (symbol->string (prop-base-type (prop-def-type pd)))
                    "required" (if (prop-type-required? (prop-def-type pd)) #t #f)
                    "unique" (if (prop-type-unique? (prop-def-type pd)) #t #f)
                    "default" (json-safe-val (prop-def-default pd))))
            (world-kind-properties spec kname)))

(define (default-room-id-for-kind spec kname)
  (define ts (world-spec-initial-things spec))
  (define sample #f)
  (run-iterative
   (lambda () (and (not sample) (pair? ts)))
   (lambda ()
     (let inner ([k 0])
       (when (and (< k 16) (not sample) (pair? ts))
         (define t (car ts))
         (set! ts (cdr ts))
         (when (and (world-kind-is-a? spec (thing-inst-kind t) kname)
                    (thing-inst-room-id t))
           (set! sample (thing-inst-room-id t)))
         (inner (+ k 1))))))
  (define rid (or sample (world-spec-initial-room spec)))
  (if rid (symbol->string rid) #f))

(define (build-create-kinds spec)
  (define concrete
    (safe-filter (lambda (kd)
                   (not (memq (kind-def-name kd) '(thing person scenery content map))))
                 (world-kinds-list spec)))
  (define target-kds
    (if (pair? concrete)
        concrete
        (let ([kd (world-kind-def spec 'thing)])
          (if kd (list kd) '()))))
  (safe-map (lambda (kd)
              (define kname (kind-def-name kd))
              (hash "kind" (symbol->string kname)
                    "label" (capitalize-first (symbol->string kname))
                    "primaryVerb" (symbol->string (pick-post-verb-for-spec spec kname))
                    "defaultRoomId" (default-room-id-for-kind spec kname)
                    "isContent" (if (world-kind-is-content? spec kname) #t #f)
                    "properties" (kind-prop-defs-list spec kname)))
            target-kds))

(define (extract-effect-teleports eff)
  (cond
    [(not (pair? eff)) '()]
    [(eq? (car eff) 'teleport)
     (let ([wid (if (pair? (cdr eff)) (cadr eff) "")]
           [route (if (pair? (cddr eff)) (caddr eff) "")])
       (if (and (string? wid) (not (string=? (str-trim wid) "")))
           (list (cons (str-trim wid) (if (string? route) (str-trim route) "")))
           '()))]
    [(eq? (car eff) 'seq)
     (let loop ([es (cdr eff)] [acc '()])
       (if (null? es)
           acc
           (loop (cdr es) (safe-append acc (extract-effect-teleports (car es))))))]
    [(eq? (car eff) 'if-eff)
     (safe-append (extract-effect-teleports (caddr eff))
                  (if (and (pair? (cdddr eff)) (cadddr eff))
                      (extract-effect-teleports (cadddr eff))
                      '()))]
    [else '()]))

(define (resolve-world-link-targets spec all-things tspec)
  (cond
    [(or (not tspec) (eq? tspec 'any) (eq? tspec '*))
     (list #f)]
    [(symbol? tspec)
     (if (world-kind-def spec tspec)
         (safe-filter (lambda (t) (world-kind-is-a? spec (thing-inst-kind t) tspec)) all-things)
         (safe-filter (lambda (t) (eq? (thing-inst-id t) tspec)) all-things))]
    [(pair? tspec)
     (define tag (car tspec))
     (cond
       [(eq? tag 'id)
        (define wanted (as-sym (cadr tspec)))
        (safe-filter (lambda (t) (eq? (thing-inst-id t) wanted)) all-things)]
       [(eq? tag 'kind)
        (define wanted-kind (as-sym (cadr tspec)))
        (safe-filter (lambda (t) (world-kind-is-a? spec (thing-inst-kind t) wanted-kind)) all-things)]
       [else '()])]
    [else '()]))

(define (build-world-links spec all-things)
  (define rs (world-spec-rules spec))
  (define seen (hash))
  (define acc '())
  (run-iterative
   (lambda () (pair? rs))
   (lambda ()
     (let inner ([k 0])
       (when (and (< k 16) (pair? rs))
         (define r (car rs))
         (set! rs (cdr rs))
         (when (memq (rule-def-phase r) '(instead carry-out))
           (define tps (extract-effect-teleports (rule-def-effect r)))
           (when (pair? tps)
             (define verb-str (symbol->string (or (rule-def-verb r) 'use)))
             (define targets (resolve-world-link-targets spec all-things (rule-def-target-spec r)))
             (safe-for-each
              (lambda (tp)
                (define wid (car tp))
                (define route (cdr tp))
                (safe-for-each
                 (lambda (t)
                   (define tid-str (and t (symbol->string (thing-inst-id t))))
                   (define dedup-key (string-append wid "|" route "|" (or tid-str "") "|" verb-str))
                   (unless (hash-has-key? seen dedup-key)
                     (set! seen (hash-set seen dedup-key #t))
                     (set! acc
                           (cons (hash "worldId" wid
                                       "roomRoute" route
                                       "thingId" tid-str
                                       "thingName" (if t (thing-inst-name t) "")
                                       "roomId" (if (and t (thing-inst-room-id t))
                                                    (symbol->string (thing-inst-room-id t))
                                                    #f)
                                       "verb" verb-str)
                                 acc))))
                 targets))
              tps)))
         (inner (+ k 1))))))
  (safe-reverse acc))

(define (splash->scene-hash sp)
  (if (hash? sp)
      (let ([t (hash-ref sp 'target (hash-ref sp "target" #f))]
            [m (hash-ref sp 'mode (hash-ref sp "mode" "once"))])
        (if (and (string? t) (not (string=? (str-trim t) "")))
            (hash "target" (str-trim t)
                  "mode" (if (and (string? m) (not (string=? (str-trim m) "")))
                             (str-downcase (str-trim m))
                             "once"))
            #f))
      #f))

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
              "hotspots" (hotspots->scene-hash (room-def-hotspots rdef))
              "soundtrack" (or (room-def-soundtrack rdef) #f)
              "visualPrompt" (or (room-def-visual-prompt rdef) #f)
              "exitHotspots" (hotspots->scene-hash (room-def-exit-hotspots rdef))
              "layout" (or (room-def-layout rdef) "")
              "isSection" (if (room-def-section? rdef) #t #f)
              "splash" (splash->scene-hash (room-def-splash rdef)))
        (hash "id" (symbol->string cur-room-id)
              "name" (symbol->string cur-room-id)
              "route" ""
              "description" ""
              "backdrop" ""
              "exits" (hash)
              "hotspots" (hash)
              "soundtrack" #f
              "visualPrompt" #f
              "exitHotspots" (hash)
              "layout" ""
              "isSection" #f
              "splash" #f)))
  (define room-things (sort-things-by-id (world-room-things state cur-room-id)))
  (define inv-things (sort-things-by-id (world-inventory state)))
  (define all-things (sort-things-by-id (world-things-list state)))
  (define revisions-hash
    (let ([rs (hasheq->alist (world-all-revisions state))] [acc (hash)])
      (run-iterative
       (lambda () (pair? rs))
       (lambda ()
         (let inner ([k 0])
           (when (and (< k 16) (pair? rs))
             (define r (car rs))
             (set! rs (cdr rs))
             (set! acc (hash-set acc (symbol->string (car r)) (cdr r)))
             (inner (+ k 1))))))
      acc))
  (hash "title" (world-spec-title spec)
        "subtitle" (world-spec-subtitle spec)
        "intro" (world-spec-intro spec)
        "defaultMode" (world-spec-default-mode spec)
        "defaultScope" (world-spec-default-scope spec)
        "theme" (world-spec-theme spec)
        "design" (world-spec-design spec)
        "deploySurface" (or (world-spec-deploy-surface spec) "hybrid")
        "template" (or (world-spec-template spec) "")
        "slotOverrides" (sym-hash->str-hash (or (world-spec-slot-overrides spec) (hash)))
        "layoutBindings" (sym-hash->str-hash (or (world-spec-layout-bindings spec) (hash)))
        "designInfo" (let ([d (str-trim (world-spec-design spec))])
                       (if (string=? d "") #f (design-preset-info d)))
        "companionPrompt" (world-spec-companion-prompt spec)
        "mapTheme" (build-map-theme-data spec)
        "soundtrack" (world-spec-soundtrack spec)
        "splash" (splash->scene-hash (world-spec-splash spec))
        "ledgerSummary" (build-ledger-summary state)
        "createKinds" (build-create-kinds spec)
        "room" room-hash
        "things" (safe-map (lambda (t) (thing->scene-hash t spec)) room-things)
        "inventory" (safe-map (lambda (t) (thing->scene-hash t spec)) inv-things)
        "allThings" (safe-map (lambda (t) (thing->scene-hash t spec)) all-things)
        "kinds" (kinds->scene-hash spec)
        "relations" (relations->scene-hash state)
        "flags" (sym-hash->str-hash (hash-remove (hash-remove (world-state-flags state) '__revisions) '__rng))
        "revisions" revisions-hash
        "worldLinks" (build-world-links spec all-things)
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
    [(eq? sym 'ne) 'northeast]
    [(eq? sym 'nw) 'northwest]
    [(eq? sym 'se) 'southeast]
    [(eq? sym 'sw) 'southwest]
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
    (define xs (sort-things-by-id ts))
    (define found #f)
    (run-iterative
     (lambda () (and (not found) (pair? xs)))
     (lambda ()
       (let inner ([k 0])
         (when (and (< k 16) (not found) (pair? xs))
           (define t (car xs))
           (set! xs (cdr xs))
           (when (world-kind-is-a? spec (thing-inst-kind t) kind-sym)
             (set! found t))
           (inner (+ k 1))))))
    found)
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
  (format-thing-prose t state))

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
        (let ([rs (world-rooms-list spec)] [found #f])
          (run-iterative
           (lambda () (and (not found) (pair? rs)))
           (lambda ()
             (let inner ([k 0])
               (when (and (< k 16) (not found) (pair? rs))
                 (define r (car rs))
                 (set! rs (cdr rs))
                 (when (or (string=? (str-downcase (room-def-name r)) lower-str)
                           (string=? (str-downcase (room-def-route r)) route-lower))
                   (set! found (room-def-id r)))
                 (inner (+ k 1))))))
          found))))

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

;; Pure rulebook condition/effect evaluators live in core/effects.rkt.

;; ---------------------------------------------------------------------------
;; Sitemap Projection (Pure 2D Layout + Guard Inspection)
;; ---------------------------------------------------------------------------

(define (sort-rooms-by-id-asc rs)
  (safe-merge-sort
   rs
   (lambda (a b)
     (string<=? (symbol->string (room-def-id a))
                (symbol->string (room-def-id b))))))

(define (sort-exit-pairs-asc ps)
  (define (key->str k)
    (if (symbol? k) (symbol->string k) (format "~a" k)))
  (safe-merge-sort
   ps
   (lambda (a b)
     (string<=? (key->str (car a))
                (key->str (car b))))))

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

(define (coord-key cx cy)
  (string-append (number->string cx) "," (number->string cy)))

(define (coord-occupied? occupied cx cy)
  (hash-has-key? occupied (coord-key cx cy)))

(define (find-free-grid-coord base-x base-y occupied)
  (if (not (coord-occupied? occupied base-x base-y))
      (cons base-x base-y)
      (let loop ([offs collision-step-offsets])
        (cond
          [(null? offs)
           (let ([k 1] [found #f])
             (run-iterative
              (lambda () (not found))
              (lambda ()
                (let inner ([m 0])
                  (when (and (< m 32) (not found))
                    (if (not (coord-occupied? occupied (+ base-x k) base-y))
                        (set! found (cons (+ base-x k) base-y))
                        (begin
                          (set! k (+ k 1))
                          (inner (+ m 1))))))))
             found)]
          [(not (coord-occupied? occupied (+ base-x (caar offs)) (+ base-y (cdar offs))))
           (cons (+ base-x (caar offs)) (+ base-y (cdar offs)))]
          [else (loop (cdr offs))]))))

(define (build-rooms-by-id rooms)
  (define rs rooms)
  (define acc (hasheq))
  (run-iterative
   (lambda () (pair? rs))
   (lambda ()
     (let inner ([k 0])
       (when (and (< k 32) (pair? rs))
         (define r (car rs))
         (set! rs (cdr rs))
         (set! acc (hash-set acc (room-def-id r) r))
         (inner (+ k 1))))))
  acc)

(define (compute-room-grid-coords spec ordered-rooms [rooms-map-arg #f])
  (cond
    [(null? ordered-rooms) (values (hasheq) '())]
    [else
     (define rooms-by-id (or rooms-map-arg (build-rooms-by-id ordered-rooms)))
     (define start-id
       (let ([init-id (world-spec-initial-room spec)])
         (if (and init-id (hash-has-key? rooms-by-id init-id))
             init-id
             (room-def-id (car ordered-rooms)))))
     (define coords (hasheq))
     (define bfs-rev '())
     (define occ-hash (hash))
     (define max-x 0)
     (define (mark-coord! rid xy)
       (set! coords (hash-set coords rid xy))
       (set! bfs-rev (cons rid bfs-rev))
       (set! occ-hash (hash-set occ-hash (coord-key (car xy) (cdr xy)) #t))
       (when (> (car xy) max-x)
         (set! max-x (car xy))))
     (define (bfs-from seed-rid)
       (define q-front (list seed-rid))
       (define q-back '())
       (define (ensure-front!)
         (when (and (null? q-front) (pair? q-back))
           (set! q-front (safe-reverse q-back))
           (set! q-back '()))
         (pair? q-front))
       (run-iterative
        ensure-front!
        (lambda ()
          (let inner ([k 0])
            (when (and (< k 16) (ensure-front!))
              (define rid (car q-front))
              (set! q-front (cdr q-front))
              (define rdef (hash-ref rooms-by-id rid #f))
              (define cur-xy (hash-ref coords rid (cons 0 0)))
              (define exits
                (if rdef
                    (sort-exit-pairs-asc (pairs-from-hash-or-alist (room-def-exits rdef)))
                    '()))
              (define es exits)
              (run-iterative
               (lambda () (pair? es))
               (lambda ()
                 (let ex-inner ([m 0])
                   (when (and (< m 16) (pair? es))
                     (define pair-e (car es))
                     (set! es (cdr es))
                     (define dir (car pair-e))
                     (define dst (as-sym (cdr pair-e)))
                     (when (and dst
                                (hash-has-key? rooms-by-id dst)
                                (not (hash-has-key? coords dst)))
                       (define delta (direction-grid-delta dir))
                       (define free-xy
                         (find-free-grid-coord (+ (car cur-xy) (car delta))
                                               (+ (cdr cur-xy) (cdr delta))
                                               occ-hash))
                       (mark-coord! dst free-xy)
                       (set! q-back (cons dst q-back)))
                     (ex-inner (+ m 1))))))
              (inner (+ k 1)))))))
     (mark-coord! start-id (cons 0 0))
     (bfs-from start-id)
     (define rs ordered-rooms)
     (run-iterative
      (lambda () (pair? rs))
      (lambda ()
        (let inner ([k 0])
          (when (and (< k 16) (pair? rs))
            (define rid (room-def-id (car rs)))
            (set! rs (cdr rs))
            (unless (hash-has-key? coords rid)
              (define seed-xy (find-free-grid-coord (+ max-x 2) 0 occ-hash))
              (mark-coord! rid seed-xy)
              (bfs-from rid))
            (inner (+ k 1))))))
     (values coords (safe-reverse bfs-rev))]))

(define (normalize-grid-coord val min-v span)
  (if (= span 0)
      50
      (+ 20 (quotient (+ (* 60 (- val min-v)) (quotient span 2)) span))))

(define (small-coords-crowded? norm-list)
  (let outer ([ps norm-list])
    (cond
      [(null? ps) #f]
      [else
       (define p1 (car ps))
       (define x1 (car p1))
       (define y1 (cdr p1))
       (if (let inner ([qs (cdr ps)])
             (cond
               [(null? qs) #f]
               [(and (< (abs (- x1 (caar qs))) 26)
                     (< (abs (- y1 (cdar qs))) 22))
                #t]
               [else (inner (cdr qs))]))
           #t
           (outer (cdr ps)))])))

(define (build-serpentine-coords bfs-order n)
  (define cols (if (<= n 4) 2 3))
  (define rows (quotient (+ n (- cols 1)) cols))
  (define acc (hasheq))
  (define idx 0)
  (define rs bfs-order)
  (run-iterative
   (lambda () (pair? rs))
   (lambda ()
     (let inner ([k 0])
       (when (and (< k 32) (pair? rs))
         (define rid (car rs))
         (set! rs (cdr rs))
         (define row (quotient idx cols))
         (define raw-col (remainder idx cols))
         (define col (if (odd? row) (- (- cols 1) raw-col) raw-col))
         (define x (normalize-grid-coord col 0 (- cols 1)))
         (define y
           (cond
             [(<= rows 1) 50]
             [(= rows 2) (if (= row 0) 28 72)]
             [else (normalize-grid-coord row 0 (- rows 1))]))
         (set! acc (hash-set acc rid (cons x y)))
         (set! idx (+ idx 1))
         (inner (+ k 1))))))
  acc)

(define (count-things-by-room state)
  (define ts (world-things-list state))
  (define acc (hasheq))
  (run-iterative
   (lambda () (pair? ts))
   (lambda ()
     (let inner ([k 0])
       (when (and (< k 32) (pair? ts))
         (define t (car ts))
         (set! ts (cdr ts))
         (define rid (thing-inst-room-id t))
         (when (and rid (not (eq? (thing-inst-owner-id t) 'player)))
           (set! acc (hash-set acc rid (+ 1 (hash-ref acc rid 0)))))
         (inner (+ k 1))))))
  acc)

(define (build-sitemap-data/locks state [lock-fn #f])
  (define spec (world-state-spec state))
  (define cur-room (world-state-current-room state))
  (define raw-rooms (world-rooms-list spec))
  (define ordered-rooms
    (if (hash? (world-spec-rooms spec))
        (sort-rooms-by-id-asc raw-rooms)
        raw-rooms))
  (define rooms-by-id (build-rooms-by-id ordered-rooms))
  (define room-counts (count-things-by-room state))
  (define-values (grid-coords bfs-order)
    (compute-room-grid-coords spec ordered-rooms rooms-by-id))
  (define coord-list (hash-map grid-coords (lambda (_k v) v)))
  (define room-count (safe-length ordered-rooms))
  (define-values (min-x max-x min-y max-y)
    (if (null? coord-list)
        (values 0 0 0 0)
        (let ([ps (cdr coord-list)]
              [mnx (caar coord-list)]
              [mxx (caar coord-list)]
              [mny (cdar coord-list)]
              [mxy (cdar coord-list)])
          (run-iterative
           (lambda () (pair? ps))
           (lambda ()
             (let inner ([k 0])
               (when (and (< k 32) (pair? ps))
                 (define p (car ps))
                 (set! ps (cdr ps))
                 (define x (car p))
                 (define y (cdr p))
                 (when (< x mnx) (set! mnx x))
                 (when (> x mxx) (set! mxx x))
                 (when (< y mny) (set! mny y))
                 (when (> y mxy) (set! mxy y))
                 (inner (+ k 1))))))
          (values mnx mxx mny mxy))))
  (define span-x (- max-x min-x))
  (define span-y (- max-y min-y))
  (define serpentine-coords
    (and (>= room-count 4)
         (<= room-count 24)
         (or (and (= span-y 0) (>= span-x 3))
             (and (= span-x 0) (>= span-y 3))
             (small-coords-crowded?
              (safe-map (lambda (p)
                          (cons (normalize-grid-coord (car p) min-x span-x)
                                (normalize-grid-coord (cdr p) min-y span-y)))
                        coord-list)))
         (build-serpentine-coords bfs-order room-count)))
  (define room-hashes
    (safe-map (lambda (rdef)
                (define rid (room-def-id rdef))
                (define xy (hash-ref grid-coords rid (cons 0 0)))
                (define serp-xy (and serpentine-coords (hash-ref serpentine-coords rid #f)))
                (define final-x (if serp-xy (car serp-xy) (normalize-grid-coord (car xy) min-x span-x)))
                (define final-y (if serp-xy (cdr serp-xy) (normalize-grid-coord (cdr xy) min-y span-y)))
                (define-values (locked? lock-reason)
                  (if lock-fn
                      (lock-fn state rid)
                      (values #f #f)))
                (define mask-locked? (and locked? (not (eq? rid cur-room))))
                (hash "id" (symbol->string rid)
                      "name" (room-def-name rdef)
                      "route" (room-def-route rdef)
                      "description" (if mask-locked? "" (room-def-description rdef))
                      "backdrop" (if mask-locked? "" (room-def-backdrop rdef))
                      "layout" (or (room-def-layout rdef) "")
                      "isSection" (if (room-def-section? rdef) #t #f)
                      "current" (eq? rid cur-room)
                      "entityCount" (if mask-locked? 0 (hash-ref room-counts rid 0))
                      "exits" (exits->scene-hash (room-def-exits rdef))
                      "locked" (if locked? #t #f)
                      "lockReason" lock-reason
                      "x" final-x
                      "y" final-y))
              ordered-rooms))
  (define edges
    (let ([rs ordered-rooms] [acc '()])
      (run-iterative
       (lambda () (pair? rs))
       (lambda ()
         (let inner ([k 0])
           (when (and (< k 16) (pair? rs))
             (define rdef (car rs))
             (set! rs (cdr rs))
             (define from-str (symbol->string (room-def-id rdef)))
             (define es (sort-exit-pairs-asc (pairs-from-hash-or-alist (room-def-exits rdef))))
             (run-iterative
              (lambda () (pair? es))
              (lambda ()
                (let ex-inner ([m 0])
                  (when (and (< m 16) (pair? es))
                    (define e (car es))
                    (set! es (cdr es))
                    (set! acc
                          (cons (hash "from" from-str
                                      "to" (if (symbol? (cdr e))
                                               (symbol->string (cdr e))
                                               (format "~a" (cdr e)))
                                      "direction" (if (symbol? (car e))
                                                      (symbol->string (car e))
                                                      (format "~a" (car e))))
                                acc))
                    (ex-inner (+ m 1))))))
             (inner (+ k 1))))))
      (safe-reverse acc)))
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
     (define ts pool)
     (define found #f)
     (run-iterative
      (lambda () (and (not found) (pair? ts)))
      (lambda ()
        (let inner ([k 0])
          (when (and (< k 16) (not found) (pair? ts))
            (define t (car ts))
            (set! ts (cdr ts))
            (when (or (eq? (thing-inst-id t) raw-sym)
                      (eq? (thing-inst-id t) norm-sym)
                      (string=? (str-downcase (thing-inst-name t)) target-lower))
              (set! found t))
            (inner (+ k 1))))))
     found]))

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
     (safe-map (lambda (p) (symbol->string (car p)))
               (pairs-from-hash-or-alist (room-def-exits rdef)))))
  (define things-str
    (if (null? visible)
        ""
        (string-append " You see: " (str-join (safe-map thing-inst-name visible) ", ") ".")))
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
                                portable?
                                (thing-inst-visual-prompt t))])
        (world-state (world-state-spec state)
                     (world-state-current-room state)
                     (hash-set (world-state-things state) tid next-t)
                     (world-state-relations state)
                     (world-state-flags state)
                     (world-state-next-id state)
                     (world-state-log state)))))

(define (make-ok status state messages diffs [meta (hasheq)])
  (make-action-result #t status state messages diffs (build-scene-data state) meta))

(define (make-err status state messages [meta (hasheq)])
  (make-action-result #f status state messages '() (build-scene-data state) meta))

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
             (safe-filter
              (lambda (t) (world-kind-is-a? spec (thing-inst-kind t) dir-sym))
              (sort-things-by-id (world-room-things state cur-room)))]
            [msg (if (null? matching)
                     (string-append "No " (pluralize-kind-token dir-sym) " here.")
                     (string-append (pluralize-kind-token dir-sym) ": "
                                    (str-join (safe-map thing-inst-name matching) ", ") "."))])
       (make-ok 200 state (list msg) '()))]
    [else
     (carry-out-examine state direct payload)]))

(define (carry-out-examine state direct payload)
  (define spec (world-state-spec state))
  (define t (resolve-thing-by-token state direct (world-visible-things state)))
  (if (and t (matches-expected-kind? spec t payload))
      (make-ok 200 state (list (format-thing-details t state)) '())
      (make-err 404 state (list "You don't see that here."))))

(define (resolve-stage-link-for-go state direct http-route?)
  (define spec (world-state-spec state))
  (define cur-room (world-state-current-room state))
  (define dir-sym (as-sym direct))
  (define expanded (and dir-sym (expand-direction-abbrev dir-sym)))
  (define direct-str (if (string? direct) (str-downcase (str-trim direct)) ""))
  (let loop ([sls (world-spec-stage-links spec)])
    (cond
      [(null? sls) #f]
      [else
       (define sl (car sls))
       (define from-ok? (eq? (stage-link-def-from-room-id sl) cur-room))
       (define sl-dir (stage-link-def-direction sl))
       (define sl-route (stage-link-def-mount-route sl))
       (define dir-ok?
         (and from-ok?
              dir-sym
              (or (eq? sl-dir dir-sym)
                  (eq? sl-dir expanded))))
       (define route-ok?
         (and http-route?
              (string? sl-route)
              (not (string=? sl-route ""))
              (string=? direct-str (str-downcase sl-route))))
       (if (or dir-ok? route-ok?)
           sl
           (loop (cdr sls)))])))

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
       [(resolve-stage-link-for-go state direct http-route?)
        => (lambda (sl)
             (define handle (stage-link-def-handle sl))
             (define site-slug (stage-link-def-site-slug sl))
             (define target-room-slug (stage-link-def-target-room sl))
             (make-ok 200 state
                      (list (string-append "Opening stage portal to @"
                                           handle "/" site-slug "/" target-room-slug "."))
                      (list (hash "type" "stage-portal"
                                  "id" (symbol->string (stage-link-def-id sl))
                                  "kind" (symbol->string (stage-link-def-kind sl))
                                  "direction" (symbol->string (stage-link-def-direction sl))
                                  "fromRoomId" (symbol->string (stage-link-def-from-room-id sl))
                                  "mountRoute" (or (stage-link-def-mount-route sl) "")
                                  "handle" handle
                                  "siteSlug" site-slug
                                  "targetRoom" target-room-slug))))]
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
        (string-append "You are carrying: " (str-join (safe-map thing-inst-name inv) ", ") ".")))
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
  (define clean-props (strip-meta-props payload kind-props))
  (define direct-name
    (and direct (not (world-kind-def spec dir-sym)) (string? direct) direct))
  (define opt-name
    (pick-display-name (or (hash-ref payload 'name #f) direct-name)
                       clean-props
                       #f))
  (define opt-desc
    (let ([d (hash-ref payload 'description #f)])
      (if (string? d) d "")))
  (define portable?
    (if (hash-has-key? payload 'portable)
        (if (hash-ref payload 'portable) #t #f)
        (default-portable-for-kind? spec kind-sym)))
  (define raw-session-uid (world-flag state 'session-user-id #f))
  (define owner-id-sym
    (let ([s (normalized-user-sym raw-session-uid)])
      (cond
        [(and s (not (eq? s 'player))) s]
        [(not (world-flag state 'session-auth-enforced #f)) 'local-player]
        [else #f])))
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
    (safe-map (lambda (r)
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

(define (carry-out-travel state direct payload [lock-fn #f])
  (define spec (world-state-spec state))
  (cond
    [(not direct)
     (define sitemap (build-sitemap-data/locks state lock-fn))
     (make-ok 200 state (list (format-sitemap-summary sitemap)) '())]
    [else
     (define resolved
       (or (resolve-exit-target state direct)
           (resolve-room-token spec direct)))
     (if (and resolved (world-room spec resolved))
         (carry-out-go state resolved (hash-set payload 'http-route? #t))
         (make-err 404 state (list "Unknown destination room.")))]))

(define (search-hit->result-hash spec state hit)
  (define t (world-get-thing state (search-hit-id hit)))
  (define props (if t (thing-inst-properties t) (hasheq)))
  (define raw-slug (hash-ref props 'slug #f))
  (define slug
    (if (and (string? raw-slug) (> (string-length (str-trim raw-slug)) 0))
        (str-trim raw-slug)
        (symbol->string (search-hit-id hit))))
  (define rid (search-hit-room-id hit))
  (define is-content?
    (if (and t (world-kind-is-content? spec (thing-inst-kind t))) #t #f))
  (hash "id" (symbol->string (search-hit-id hit))
        "kind" (symbol->string (search-hit-kind hit))
        "title" (search-hit-title hit)
        "slug" slug
        "roomId" (if rid (symbol->string rid) #f)
        "snippet" (search-hit-snippet hit)
        "isContent" is-content?))

(define (carry-out-search state direct payload [hit-auth-fn #f])
  (define raw-q
    (cond
      [(string? direct) direct]
      [(symbol? direct) (symbol->string direct)]
      [direct (format "~a" direct)]
      [else
       (let ([pq (hash-ref payload 'query #f)])
         (cond
           [(string? pq) pq]
           [(symbol? pq) (symbol->string pq)]
           [pq (format "~a" pq)]
           [else ""]))]))
  (define trimmed (str-trim raw-q))
  (cond
    [(string=? trimmed "")
     (make-err 400 state (list "Search for what?") (hasheq 'results '()))]
    [else
     (define spec (world-state-spec state))
     (define kind-filter
       (or (as-sym (hash-ref payload 'kind #f))
           (as-sym (hash-ref payload 'expected-kind #f))))
     (define raw-hits (search-world state trimmed kind-filter))
     (define-values (hits st401 msgs401 act401 st-deny msgs-deny act-deny)
       (if (not hit-auth-fn)
           (values raw-hits #f '() #f #f '() #f)
           (let loop ([hs raw-hits]
                      [acc-rev '()]
                      [s401 #f] [m401 '()] [a401 #f]
                      [sd #f] [md '()] [ad #f])
             (if (null? hs)
                 (values (safe-reverse acc-rev) s401 m401 a401 sd md ad)
                 (let ([h (car hs)])
                   (let-values ([(ok? hstatus hmsgs hact) (hit-auth-fn state h)])
                     (cond
                       [ok?
                        (loop (cdr hs) (cons h acc-rev) s401 m401 a401 sd md ad)]
                       [(and (= hstatus 401) (not s401))
                        (loop (cdr hs) acc-rev 401 hmsgs hact (or sd 401) (if sd md hmsgs) (if sd ad hact))]
                       [(not sd)
                        (loop (cdr hs) acc-rev s401 m401 a401 hstatus hmsgs hact)]
                       [else
                        (loop (cdr hs) acc-rev s401 m401 a401 sd md ad)])))))))
     (cond
       [(and (pair? raw-hits) (null? hits) st-deny)
        (define block-status (or st401 st-deny))
        (define block-msgs (if st401 msgs401 msgs-deny))
        (define block-act (if st401 act401 act-deny))
        (define err-meta
          (if block-act
              (hasheq 'results '() 'blocking-act block-act)
              (hasheq 'results '())))
        (make-err block-status
                  state
                  (if (pair? block-msgs) block-msgs (list "Insufficient permissions to search."))
                  err-meta)]
       [else
        (define results (safe-map (lambda (h) (search-hit->result-hash spec state h)) hits))
        (define msg
          (if (null? hits)
              (string-append "No matches for \"" trimmed "\".")
              (let ([items
                     (safe-map (lambda (h)
                                 (define loc (if (search-hit-room-id h)
                                                 (symbol->string (search-hit-room-id h))
                                                 "inventory"))
                                 (string-append (search-hit-title h)
                                                " (" (symbol->string (search-hit-kind h))
                                                " in " loc "): "
                                                (search-hit-snippet h)))
                               hits)])
                (string-append "Search results for \"" trimmed "\" ("
                               (number->string (safe-length hits)) "): "
                               (str-join items "; ")))))
        (make-ok 200 state (list msg) '() (hasheq 'results results))])]))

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

(define (carry-out-publish-toggle state direct payload published?)
  (define res (carry-out-update state direct (hash-set payload 'published published?)))
  (if (not (action-result-ok? res))
      res
      (let* ([next-st (action-result-state res)]
             [t (or (resolve-thing-by-token next-st direct (world-visible-things next-st))
                    (resolve-thing-by-token next-st direct (sort-things-by-id (world-things-list next-st))))]
             [tname (if t (thing-inst-name t) (format "~a" direct))]
             [msg (string-append (if published? "Published " "Unpublished ") tname ".")])
        (make-ok (action-result-status res)
                 next-st
                 (list msg)
                 (action-result-diffs res)
                 (action-result-meta res)))))

(define (carry-out-archive state direct payload)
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
     (define upd-res
       (cond
         [(find-prop-def-in kind-props 'archived)
          (carry-out-update state direct (hash-set payload 'archived #t))]
         [(find-prop-def-in kind-props 'published)
          (carry-out-update state direct (hash-set payload 'published #f))]
         [else
          (make-err 422 state
                    (list (string-append "Unknown property 'archived' for kind '"
                                         (symbol->string kind-sym)
                                         "'.")))]))
     (if (not (action-result-ok? upd-res))
         upd-res
         (make-ok (action-result-status upd-res)
                  (action-result-state upd-res)
                  (list (string-append "Archived " (thing-inst-name t) "."))
                  (action-result-diffs upd-res)
                  (action-result-meta upd-res)))]))

(define (default-carry-out state act [lock-fn #f] [hit-auth-fn #f])
  (define verb (action-verb act))
  (define direct (action-direct act))
  (define indirect (action-indirect act))
  (define payload (normalize-payload (action-payload act)))
  (cond
    [(eq? verb 'look) (carry-out-look state direct payload)]
    [(eq? verb 'examine) (carry-out-examine state direct payload)]
    [(eq? verb 'go) (carry-out-go state direct payload)]
    [(eq? verb 'travel) (carry-out-travel state direct payload lock-fn)]
    [(eq? verb 'take) (carry-out-take state direct)]
    [(eq? verb 'drop) (carry-out-drop state direct)]
    [(eq? verb 'inventory) (carry-out-inventory state)]
    [(eq? verb 'talk) (carry-out-talk state direct)]
    [(eq? verb 'use) (carry-out-use state direct indirect)]
    [(or (eq? verb 'order) (eq? verb 'create)) (carry-out-create state direct payload)]
    [(eq? verb 'update) (carry-out-update state direct payload)]
    [(eq? verb 'publish) (carry-out-publish-toggle state direct payload #t)]
    [(eq? verb 'unpublish) (carry-out-publish-toggle state direct payload #f)]
    [(eq? verb 'archive) (carry-out-archive state direct payload)]
    [(eq? verb 'delete) (carry-out-delete state direct payload)]
    [(eq? verb 'search) (carry-out-search state direct payload hit-auth-fn)]
    [(eq? verb 'help) (carry-out-help state)]
    [else
     (make-err 400 state (list (string-append "Unknown action: " (symbol->string verb))))]))
