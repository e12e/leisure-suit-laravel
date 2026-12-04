#lang racket/base

;; Zero-runtime-brag expander for #lang lsl.
;; Phase 0 depends ONLY on racket/base and ../core/world.rkt so RacketScript
;; can compile #lang lsl modules directly to ES6 JavaScript.

(require racket/base
         "../core/world.rkt"
         (for-syntax racket/base
                     "../core/world.rkt"))

(provide (rename-out [lsl-module-begin #%module-begin])
         #%app
         #%datum
         #%top
         (all-from-out "../core/world.rkt"))

(begin-for-syntax
  ;; -------------------------------------------------------------------------
  ;; Syntax / Datum Inspection & Normalization Helpers
  ;; -------------------------------------------------------------------------

  (define (stx->tag+args stx)
    (define xs (syntax->list stx))
    (if (and xs (pair? xs))
        (values (syntax-e (car xs)) (cdr xs))
        (values #f '())))

  (define (extract-name-words-datum d)
    (cond
      [(and (pair? d) (eq? (car d) 'ref-name))
       (extract-name-words-datum (cadr d))]
      [(and (pair? d) (eq? (car d) 'name))
       (cdr d)]
      [else '()]))

  (define (extract-name-words stx)
    (define words (extract-name-words-datum (syntax->datum stx)))
    (when (null? words)
      (raise-syntax-error 'lsl "Expected name or ref-name" stx))
    words)

  (define (words->id words)
    (normalize-id words))

  (define (words->display words)
    (str-join (map (lambda (w) (if (string? w) w (format "~a" w))) words) " "))

  (define (name-stx->id stx)
    (words->id (extract-name-words stx)))

  (define (name-stx->display stx)
    (words->display (extract-name-words stx)))

  (define (default-for-prop-type ptype)
    (define base (prop-base-type ptype))
    (cond
      [(eq? base 'number) 0]
      [(eq? base 'boolean) #f]
      [(valid-base-prop-type? base) ""]
      [else #f]))

  (define (opposite-dir dir)
    (cond
      [(eq? dir 'east) 'west]
      [(eq? dir 'west) 'east]
      [(eq? dir 'north) 'south]
      [(eq? dir 'south) 'north]
      [(eq? dir 'in) 'out]
      [(eq? dir 'out) 'in]
      [else #f]))

  (define (normalize-verb-gerund raw-verb)
    (define s (str-downcase (if (symbol? raw-verb) (symbol->string raw-verb) raw-verb)))
    (cond
      [(or (string=? s "ordering") (string=? s "order")) 'order]
      [(or (string=? s "examining") (string=? s "examine")) 'examine]
      [(or (string=? s "entering") (string=? s "enter")
           (string=? s "going") (string=? s "go")) 'go]
      [(or (string=? s "using") (string=? s "use")) 'use]
      [(or (string=? s "talking") (string=? s "talk")) 'talk]
      [(or (string=? s "deleting") (string=? s "delete")) 'delete]
      [(or (string=? s "taking") (string=? s "take")) 'take]
      [(or (string=? s "creating") (string=? s "create")) 'create]
      [(or (string=? s "dropping") (string=? s "drop")) 'drop]
      [(or (string=? s "looking") (string=? s "look")) 'look]
      [(or (string=? s "updating") (string=? s "update")
           (string=? s "editing") (string=? s "edit")) 'update]
      [(or (string=? s "searching") (string=? s "search")) 'search]
      [(or (string=? s "traveling") (string=? s "travelling") (string=? s "travel")) 'travel]
      [(or (string=? s "helping") (string=? s "help")) 'help]
      [(and (> (string-length s) 4)
            (string=? (substring s (- (string-length s) 3)) "ing"))
       (normalize-id (substring s 0 (- (string-length s) 3)))]
      [else (normalize-id s)]))

  (define (resolve-kind-token kinds-hash words stx)
    (define raw (words->id words))
    (cond
      [(hash-has-key? kinds-hash raw) raw]
      [else
       (define sing (singularize-kind-token raw))
       (if (hash-has-key? kinds-hash sing)
           sing
           (raise-syntax-error 'lsl
                               (format "Unknown kind: ~a" (words->display words))
                               stx))]))

  ;; -------------------------------------------------------------------------
  ;; Rule Sub-Form Lowering
  ;; -------------------------------------------------------------------------

  (define (lower-phase-head stx)
    (define d (syntax->datum stx))
    (define tokens (if (and (pair? d) (eq? (car d) 'phase-head)) (cdr d) '()))
    (define joined (str-downcase (str-join tokens " ")))
    (cond
      [(string=? joined "before") 'before]
      [(string=? joined "check") 'check]
      [(string=? joined "instead") 'instead]
      [(string=? joined "carry out") 'carry-out]
      [(string=? joined "report") 'report]
      [else (raise-syntax-error 'lsl (format "Unknown rulebook phase: ~a" joined) stx)]))

  (define (lower-rule-action stx kinds-hash)
    (define-values (tag args) (stx->tag+args stx))
    (unless (and (eq? tag 'rule-action) (pair? args))
      (raise-syntax-error 'lsl "Malformed rule action" stx))
    (define verb (normalize-verb-gerund (syntax->datum (car args))))
    (define rest (cdr args))
    (define target-spec
      (cond
        [(null? rest) 'any]
        [else
         (define first-arg (car rest))
         (define d (syntax->datum first-arg))
         (cond
           [(symbol? d) (list 'id d)]
           [(and (pair? d) (or (eq? (car d) 'name) (eq? (car d) 'ref-name)))
            (define sym (words->id (extract-name-words-datum d)))
            (cond
              [(hash-has-key? kinds-hash sym) (list 'kind sym)]
              [(and (eq? (car d) 'name)
                    (hash-has-key? kinds-hash (singularize-kind-token sym)))
               (list 'kind (singularize-kind-token sym))]
              [else (list 'id sym)])]
           [else
            (raise-syntax-error 'lsl "Malformed rule target" first-arg)])]))
    (values verb target-spec))

  (define (lower-cond-atom stx)
    (define d (syntax->datum stx))
    (define parts (if (and (pair? d) (eq? (car d) 'cond-atom)) (cdr d) '()))
    (define neg? (and (pair? parts) (equal? (car parts) "not")))
    (define body (if neg? (cdr parts) parts))
    (define base-cond
      (cond
        [(and (= (length body) 2) (equal? (car body) "carrying"))
         (list 'carrying (words->id (extract-name-words-datum (cadr body))))]
        [(and (= (length body) 2) (equal? (car body) "in"))
         (list 'in-room (words->id (extract-name-words-datum (cadr body))))]
        [(and (= (length body) 1) (string? (car body)))
         (if neg?
             (list 'flag-not (normalize-id (car body)))
             (list 'flag-is (normalize-id (car body)) #t))]
        [else
         (raise-syntax-error 'lsl "Malformed condition atom" stx)]))
    (if (and neg? (not (eq? (car base-cond) 'flag-not)))
        (list 'not base-cond)
        base-cond))

  (define (lower-cond-expr stx)
    (define-values (tag args) (stx->tag+args stx))
    (unless (eq? tag 'cond-expr)
      (raise-syntax-error 'lsl "Expected cond-expr" stx))
    (define atoms (map lower-cond-atom args))
    (cond
      [(null? atoms) #t]
      [(null? (cdr atoms)) (car atoms)]
      [else (cons 'and atoms)]))

  (define (lower-single-effect stx kinds-hash)
    (define-values (tag args) (stx->tag+args stx))
    (define d (syntax->datum stx))
    (cond
      [(eq? tag 'refuse-effect)
       (cond
         [(= (length args) 2) (list 'refuse (cadr d) (caddr d))]
         [(= (length args) 1) (list 'refuse 403 (cadr d))]
         [else (raise-syntax-error 'lsl "Malformed refuse effect" stx)])]
      [(eq? tag 'say-effect)
       (list 'say (cadr d))]
      [(eq? tag 'set-effect)
       (list 'set-flag (normalize-id (cadr d)) (caddr d))]
      [(eq? tag 'create-effect)
       (define kind-sym
         (resolve-kind-token kinds-hash (extract-name-words-datum (cadr d)) (car args)))
       (define rel-sym
         (if (= (length args) 2)
             (words->id (extract-name-words-datum (caddr d)))
             #f))
       (list 'create-entity kind-sym rel-sym)]
      [(eq? tag 'delete-effect)
       (list 'delete-target)]
      [else
       (raise-syntax-error 'lsl "Unknown effect" stx)]))

  (define (lower-effect-list stx kinds-hash)
    (define-values (tag args) (stx->tag+args stx))
    (unless (and (eq? tag 'effect-list) (pair? args))
      (raise-syntax-error 'lsl "Expected non-empty effect-list" stx))
    (define effects (map (lambda (e) (lower-single-effect e kinds-hash)) args))
    (if (null? (cdr effects))
        (car effects)
        (cons 'seq effects)))

  ;; -------------------------------------------------------------------------
  ;; Multi-Pass Compile-Time Lowering Helpers
  ;; -------------------------------------------------------------------------

  ;; Collector state hash keys:
  ;; title, intro, kinds-hash, kind-order, kind-props-hash, relations-raw,
  ;; rooms-hash, room-order, exits-raw, things-hash, thing-order,
  ;; prop-assigns-raw, hotspots-raw, initial-room, initial-flags, rules-raw
  (define (make-collector)
    (define h (make-hasheq))
    (hash-set! h 'title "")
    (hash-set! h 'intro "")
    (hash-set! h 'kinds-hash (make-hasheq))
    (hash-set! h 'kind-order '())
    (hash-set! h 'kind-props-hash (make-hasheq))
    (hash-set! h 'relations-raw '())
    (hash-set! h 'rooms-hash (make-hasheq))
    (hash-set! h 'room-order '())
    (hash-set! h 'exits-raw '())
    (hash-set! h 'things-hash (make-hasheq))
    (hash-set! h 'thing-order '())
    (hash-set! h 'prop-assigns-raw '())
    (hash-set! h 'hotspots-raw '())
    (hash-set! h 'initial-room #f)
    (hash-set! h 'initial-flags (make-hasheq))
    (hash-set! h 'rules-raw '())
    h)

  (define (register-kind! col kname parent stx)
    (define kinds-hash (hash-ref col 'kinds-hash))
    (unless (hash-has-key? kinds-hash kname)
      (hash-set! col 'kind-order (append (hash-ref col 'kind-order) (list kname))))
    (hash-set! kinds-hash kname (cons parent stx)))

  (define (append-col! col key val)
    (hash-set! col key (append (hash-ref col key) (list val))))

  (define (collect-stmt! col stmt)
    (define-values (tag args) (stx->tag+args stmt))
    (case tag
      [(title-stmt)
       (hash-set! col 'title (syntax->datum (car args)))]
      [(intro-stmt)
       (hash-set! col 'intro (syntax->datum (car args)))]
      [(kind-decl)
       (register-kind! col (name-stx->id (car args)) (name-stx->id (cadr args)) stmt)]
      [(has-decl)
       (define kname (name-stx->id (car args)))
       (define kp-hash (hash-ref col 'kind-props-hash))
       (define new-props
         (map (lambda (ps)
                (define-values (ptag pargs) (stx->tag+args ps))
                (unless (eq? ptag 'prop-spec)
                  (raise-syntax-error 'lsl "Expected prop-spec" ps))
                (define req? (= (length pargs) 3))
                (define base-type (syntax->datum (if req? (cadr pargs) (car pargs))))
                (define raw-pname (syntax->datum (if req? (caddr pargs) (cadr pargs))))
                (define pname (normalize-id raw-pname))
                (define stored-type
                  (if req? (make-required-prop-type base-type) base-type))
                (prop-def pname stored-type (default-for-prop-type base-type)))
              (cdr args)))
       (hash-set! kp-hash kname (append (hash-ref kp-hash kname '()) new-props))]
      [(relation-decl)
       (append-col! col 'relations-raw (cons stmt args))]
      [(room-decl)
       (define rid (name-stx->id (car args)))
       (define rname (name-stx->display (car args)))
       (define rroute
         (if (pair? (cdr args))
             (syntax->datum (cadr args))
             (string-append "/" (symbol->string rid))))
       (define rooms-hash (hash-ref col 'rooms-hash))
       (unless (hash-has-key? rooms-hash rid)
         (append-col! col 'room-order rid))
       ;; vector: #(name route description backdrop exits-alist hotspots-alist stx)
       (hash-set! rooms-hash rid (vector rname rroute "" "" '() '() stmt))]
      [(room-exit-decl)
       (define d0 (syntax->datum (car args)))
       (define ex
         (if (symbol? d0)
             (list (name-stx->id (cadr args)) d0 (name-stx->id (caddr args)) stmt)
             (list (name-stx->id (caddr args)) (syntax->datum (cadr args)) (name-stx->id (car args)) stmt)))
       (append-col! col 'exits-raw ex)]
      [(prop-assign-stmt)
       (define key-d (syntax->datum (car args)))
       (define key-str (if (pair? key-d) (cadr key-d) key-d))
       (append-col! col 'prop-assigns-raw
                    (list (name-stx->id (cadr args))
                          (normalize-id key-str)
                          (syntax->datum (caddr args))
                          stmt))]
      [(hotspot-stmt)
       (append-col! col 'hotspots-raw
                    (list (name-stx->id (car args))
                          (syntax->datum (list-ref args 1))
                          (syntax->datum (list-ref args 2))
                          (syntax->datum (list-ref args 3))
                          (syntax->datum (list-ref args 4))
                          stmt))]
      [(thing-decl)
       (define tid (name-stx->id (car args)))
       (define tname (name-stx->display (car args)))
       (define kname (name-stx->id (cadr args)))
       (define room-id #f)
       (define prop-inits '())
       (for-each
        (lambda (arg)
          (define-values (atag aargs) (stx->tag+args arg))
          (cond
            [(eq? atag 'ref-name)
             (set! room-id (name-stx->id arg))]
            [(eq? atag 'prop-init)
             (set! prop-inits
                   (append prop-inits
                           (list (cons (normalize-id (syntax->datum (car aargs)))
                                       (syntax->datum (cadr aargs))))))]))
        (cddr args))
       (define things-hash (hash-ref col 'things-hash))
       (unless (hash-has-key? things-hash tid)
         (append-col! col 'thing-order tid))
       ;; vector: #(kind-sym name room-id props-alist desc portable-override stx)
       (hash-set! things-hash tid (vector kname tname room-id prop-inits "" 'unset stmt))]
      [(player-start-room)
       (hash-set! col 'initial-room (name-stx->id (car args)))]
      [(player-start-flag)
       (define ds (map syntax->datum args))
       (define flags (hash-ref col 'initial-flags))
       (if (= (length ds) 2)
           (hash-set! flags (normalize-id (cadr ds)) #f)
           (hash-set! flags (normalize-id (car ds)) #t))]
      [(rule-stmt)
       (append-col! col 'rules-raw (cons stmt args))]
      [else
       (raise-syntax-error 'lsl (format "Unhandled statement tag: ~a" tag) stmt)]))

  (define (finalize-kinds col prog-stx)
    (define kinds-hash (hash-ref col 'kinds-hash))
    (define kp-hash (hash-ref col 'kind-props-hash))
    (hash-for-each
     kp-hash
     (lambda (kname _ps)
       (unless (hash-has-key? kinds-hash kname)
         (raise-syntax-error 'lsl
                             (format "Properties declared for unknown kind: ~a" kname)
                             prog-stx))))
    (map (lambda (kname)
           (define entry (hash-ref kinds-hash kname))
           (define parent (car entry))
           (when (and parent (not (hash-has-key? kinds-hash parent)))
             (raise-syntax-error 'lsl
                                 (format "Unknown parent kind '~a' for kind '~a'" parent kname)
                                 (or (cdr entry) prog-stx)))
           (kind-def kname parent (hash-ref kp-hash kname '())))
         (hash-ref col 'kind-order)))

  (define (finalize-relations col)
    (define kinds-hash (hash-ref col 'kinds-hash))
    (map (lambda (entry)
           (define rstx (car entry))
           (define rargs (cdr entry))
           (define rname (name-stx->id (list-ref rargs 0)))
           (define c1 (cadr (syntax->datum (list-ref rargs 1))))
           (define k1 (resolve-kind-token kinds-hash (extract-name-words (list-ref rargs 2)) (list-ref rargs 2)))
           (define c2 (cadr (syntax->datum (list-ref rargs 3))))
           (define k2 (resolve-kind-token kinds-hash (extract-name-words (list-ref rargs 4)) (list-ref rargs 4)))
           (define card
             (cond
               [(and (equal? c1 "one") (equal? c2 "one")) 'one-to-one]
               [(and (equal? c1 "one") (equal? c2 "various")) 'one-to-many]
               [(and (equal? c1 "various") (equal? c2 "one")) 'many-to-one]
               [(and (equal? c1 "various") (equal? c2 "various")) 'many-to-many]
               [else (raise-syntax-error 'lsl "Invalid relation cardinality" rstx)]))
           (relation-def rname k1 k2 card))
         (hash-ref col 'relations-raw)))

  (define (apply-prop-assigns! col compile-spec)
    (define rooms-hash (hash-ref col 'rooms-hash))
    (define things-hash (hash-ref col 'things-hash))
    (define flags (hash-ref col 'initial-flags))
    (for-each
     (lambda (pa)
       (define target-id (list-ref pa 0))
       (define key-sym (list-ref pa 1))
       (define val (list-ref pa 2))
       (define pstx (list-ref pa 3))
       (cond
         [(hash-has-key? rooms-hash target-id)
          (define vec (hash-ref rooms-hash target-id))
          (cond
            [(eq? key-sym 'description)
             (unless (string? val) (raise-syntax-error 'lsl "Room description must be text" pstx))
             (vector-set! vec 2 val)]
            [(eq? key-sym 'backdrop)
             (unless (string? val) (raise-syntax-error 'lsl "Room backdrop must be text" pstx))
             (vector-set! vec 3 val)]
            [(eq? key-sym 'motif)
             (unless (string? val) (raise-syntax-error 'lsl "Room motif must be text" pstx))
             (vector-set! vec 3 (if (str-prefix? val "motif:") val (string-append "motif:" val)))]
            [(eq? key-sym 'route)
             (unless (string? val) (raise-syntax-error 'lsl "Room route must be text" pstx))
             (vector-set! vec 1 val)]
            [else
             (raise-syntax-error 'lsl (format "Unknown room property: ~a" key-sym) pstx)])]
         [(hash-has-key? things-hash target-id)
          (define vec (hash-ref things-hash target-id))
          (define kprops (world-kind-properties compile-spec (vector-ref vec 0)))
          (define has-kprop? (ormap (lambda (pd) (eq? (prop-def-name pd) key-sym)) kprops))
          (cond
            [(and (eq? key-sym 'description) (not has-kprop?))
             (unless (string? val) (raise-syntax-error 'lsl "Thing description must be text" pstx))
             (vector-set! vec 4 val)]
            [(and (eq? key-sym 'portable) (not has-kprop?))
             (unless (boolean? val) (raise-syntax-error 'lsl "Thing portable must be boolean" pstx))
             (vector-set! vec 5 val)]
            [else
             (when (and (eq? key-sym 'name) (string? val))
               (vector-set! vec 1 val))
             (vector-set! vec 3 (append (vector-ref vec 3) (list (cons key-sym val))))])]
         [(eq? target-id 'player)
          (hash-set! flags key-sym val)]
         [else
          (raise-syntax-error 'lsl (format "Unknown property target: ~a" target-id) pstx)]))
     (hash-ref col 'prop-assigns-raw)))

  (define (wire-exits-and-hotspots! col)
    (define rooms-hash (hash-ref col 'rooms-hash))
    (define things-hash (hash-ref col 'things-hash))
    (define (add-exit! rvec dir dst)
      (define cur (vector-ref rvec 4))
      (unless (assq dir cur)
        (vector-set! rvec 4 (append cur (list (cons dir dst))))))
    (for-each
     (lambda (ex)
       (define src-id (list-ref ex 0))
       (define dir (list-ref ex 1))
       (define dst-id (list-ref ex 2))
       (define estx (list-ref ex 3))
       (unless (hash-has-key? rooms-hash src-id)
         (raise-syntax-error 'lsl (format "Unknown room in exit: ~a" src-id) estx))
       (unless (hash-has-key? rooms-hash dst-id)
         (raise-syntax-error 'lsl (format "Unknown room in exit: ~a" dst-id) estx))
       (add-exit! (hash-ref rooms-hash src-id) dir dst-id)
       (define opp (opposite-dir dir))
       (when opp
         (add-exit! (hash-ref rooms-hash dst-id) opp src-id)))
     (hash-ref col 'exits-raw))
    (for-each
     (lambda (hs)
       (define tid (list-ref hs 0))
       (define hstx (list-ref hs 5))
       (unless (hash-has-key? things-hash tid)
         (raise-syntax-error 'lsl (format "Unknown thing in hotspot: ~a" tid) hstx))
       (define rid (vector-ref (hash-ref things-hash tid) 2))
       (unless (and rid (hash-has-key? rooms-hash rid))
         (raise-syntax-error 'lsl (format "Hotspot thing '~a' is not in a valid room" tid) hstx))
       (define rvec (hash-ref rooms-hash rid))
       (vector-set! rvec 5
                    (append (vector-ref rvec 5)
                            (list (cons tid (hotspot-def (list-ref hs 1)
                                                         (list-ref hs 2)
                                                         (list-ref hs 3)
                                                         (list-ref hs 4)))))))
     (hash-ref col 'hotspots-raw)))

  (define (finalize-things col compile-spec)
    (define rooms-hash (hash-ref col 'rooms-hash))
    (define things-hash (hash-ref col 'things-hash))
    (map (lambda (tid)
           (define tvec (hash-ref things-hash tid))
           (define kname (vector-ref tvec 0))
           (define raw-name (vector-ref tvec 1))
           (define rid (vector-ref tvec 2))
           (define raw-props (vector-ref tvec 3))
           (define final-desc (vector-ref tvec 4))
           (define portable-ov (vector-ref tvec 5))
           (define tstx (vector-ref tvec 6))
           (unless (world-kind-def compile-spec kname)
             (raise-syntax-error 'lsl (format "Unknown kind '~a' for thing '~a'" kname tid) tstx))
           (when (and rid (not (hash-has-key? rooms-hash rid)))
             (raise-syntax-error 'lsl (format "Unknown room '~a' for thing '~a'" rid tid) tstx))
           (define kprops (world-kind-properties compile-spec kname))
           (define (has-kprop? sym)
             (ormap (lambda (pd) (eq? (prop-def-name pd) sym)) kprops))
           (define clean-props '())
           (define final-portable
             (if (eq? portable-ov 'unset)
                 (default-portable-for-kind? compile-spec kname)
                 portable-ov))
           (for-each
            (lambda (p)
              (define pk (car p))
              (define pv (cdr p))
              (cond
                [(and (eq? pk 'description) (not (has-kprop? 'description)) (string? pv))
                 (set! final-desc pv)]
                [(and (eq? pk 'portable) (not (has-kprop? 'portable)) (boolean? pv))
                 (set! final-portable pv)]
                [else
                 (set! clean-props (append clean-props (list p)))]))
            raw-props)
           (define-values (validated-props err)
             (validate-props-for-kind compile-spec kname clean-props))
           (when err
             (raise-syntax-error 'lsl err tstx))
           (define prop-name (hash-ref validated-props 'name #f))
           (define final-name
             (if (and (string? prop-name) (> (string-length prop-name) 0))
                 prop-name
                 raw-name))
           (define final-props
             (if (and (has-kprop? 'name)
                      (string=? (hash-ref validated-props 'name "") ""))
                 (hash-set validated-props 'name final-name)
                 validated-props))
           (thing-inst tid kname final-name rid #f final-props final-desc final-portable))
         (hash-ref col 'thing-order)))

  (define (finalize-rules col)
    (define kinds-hash (hash-ref col 'kinds-hash))
    (define counter 0)
    (map (lambda (entry)
           (set! counter (+ counter 1))
           (define rargs (cdr entry))
           (define phase (lower-phase-head (list-ref rargs 0)))
           (define-values (verb target-spec)
             (lower-rule-action (list-ref rargs 1) kinds-hash))
           (define rest (cddr rargs))
           (define has-cond?
             (and (pair? rest)
                  (let-values ([(t _a) (stx->tag+args (car rest))])
                    (eq? t 'cond-expr))))
           (define cond-expr (if has-cond? (lower-cond-expr (car rest)) #t))
           (define eff-expr (lower-effect-list (if has-cond? (cadr rest) (car rest)) kinds-hash))
           (define target-score
             (cond
               [(and (pair? target-spec) (eq? (car target-spec) 'id)) 10]
               [(and (pair? target-spec) (eq? (car target-spec) 'kind)) 5]
               [else 0]))
           (define rid (string->symbol (string-append "rule-" (number->string counter))))
           (rule-def rid phase verb target-spec cond-expr eff-expr (+ target-score (if has-cond? 1 0))))
         (hash-ref col 'rules-raw)))

  (define (emit-world-spec-stx col kind-defs rel-defs thing-insts rule-defs resolved-initial-room)
    (define rooms-hash (hash-ref col 'rooms-hash))
    (define (alist->hasheq-stx pairs)
      (define kv-stxs
        (apply append
               (map (lambda (p)
                      (list #`(quote #,(car p))
                            (if (hotspot-def? (cdr p))
                                (let ([h (cdr p)])
                                  #`(hotspot-def #,(hotspot-def-x h)
                                                 #,(hotspot-def-y h)
                                                 #,(hotspot-def-w h)
                                                 #,(hotspot-def-h h)))
                                #`(quote #,(cdr p)))))
                    pairs)))
      #`(hasheq #,@kv-stxs))
    (define (props-hash->stx h)
      (define kv-stxs
        (apply append
               (map (lambda (p) (list #`(quote #,(car p)) #`(quote #,(cdr p))))
                    (hasheq->alist h))))
      #`(hasheq #,@kv-stxs))
    (define kind-stxs
      (map (lambda (kd)
             (define p-stxs
               (map (lambda (pd)
                      #`(prop-def '#,(prop-def-name pd)
                                  '#,(prop-def-type pd)
                                  '#,(prop-def-default pd)))
                    (kind-def-properties kd)))
             #`(kind-def '#,(kind-def-name kd) '#,(kind-def-parent kd) (list #,@p-stxs)))
           kind-defs))
    (define rel-stxs
      (map (lambda (rd)
             #`(relation-def '#,(relation-def-name rd)
                             '#,(relation-def-from-kind rd)
                             '#,(relation-def-to-kind rd)
                             '#,(relation-def-cardinality rd)))
           rel-defs))
    (define room-stxs
      (map (lambda (rid)
             (define rvec (hash-ref rooms-hash rid))
             #`(room-def '#,rid
                         #,(vector-ref rvec 0)
                         #,(vector-ref rvec 1)
                         #,(vector-ref rvec 2)
                         #,(vector-ref rvec 3)
                         #,(alist->hasheq-stx (vector-ref rvec 4))
                         #,(alist->hasheq-stx (vector-ref rvec 5))))
           (hash-ref col 'room-order)))
    (define thing-stxs
      (map (lambda (ti)
             #`(thing-inst '#,(thing-inst-id ti)
                           '#,(thing-inst-kind ti)
                           #,(thing-inst-name ti)
                           '#,(thing-inst-room-id ti)
                           '#,(thing-inst-owner-id ti)
                           #,(props-hash->stx (thing-inst-properties ti))
                           #,(thing-inst-description ti)
                           '#,(thing-inst-portable? ti)))
           thing-insts))
    (define rule-stxs
      (map (lambda (rd)
             #`(rule-def '#,(rule-def-id rd)
                         '#,(rule-def-phase rd)
                         '#,(rule-def-verb rd)
                         '#,(rule-def-target-spec rd)
                         '#,(rule-def-condition rd)
                         '#,(rule-def-effect rd)
                         #,(rule-def-priority rd)))
           rule-defs))
    #`(world-spec
       #,(hash-ref col 'title)
       #,(hash-ref col 'intro)
       (list #,@kind-stxs)
       (list #,@rel-stxs)
       (list #,@room-stxs)
       (list #,@thing-stxs)
       (list #,@rule-stxs)
       '#,resolved-initial-room
       #,(props-hash->stx (hash-ref col 'initial-flags))))

  (define (compile-lsl-program prog-stx)
    (define-values (prog-tag stmts) (stx->tag+args prog-stx))
    (unless (eq? prog-tag 'program)
      (raise-syntax-error 'lsl "Expected (program ...)" prog-stx))
    (define col (make-collector))
    (register-kind! col 'thing #f #f)
    (register-kind! col 'person 'thing #f)
    (register-kind! col 'scenery 'thing #f)
    (for-each (lambda (stmt) (collect-stmt! col stmt)) stmts)

    (define kind-defs (finalize-kinds col prog-stx))
    (define compile-spec
      (world-spec (hash-ref col 'title) (hash-ref col 'intro)
                  kind-defs '() '() '() '() #f (hasheq)))
    (define rel-defs (finalize-relations col))
    (apply-prop-assigns! col compile-spec)
    (wire-exits-and-hotspots! col)
    (define thing-insts (finalize-things col compile-spec))
    (define rule-defs (finalize-rules col))

    (define rooms-hash (hash-ref col 'rooms-hash))
    (define room-order (hash-ref col 'room-order))
    (define init-room (hash-ref col 'initial-room))
    (define resolved-initial-room
      (cond
        [init-room
         (unless (hash-has-key? rooms-hash init-room)
           (raise-syntax-error 'lsl (format "Player start room not found: ~a" init-room) prog-stx))
         init-room]
        [(pair? room-order) (car room-order)]
        [else #f]))

    (emit-world-spec-stx col kind-defs rel-defs thing-insts rule-defs resolved-initial-room)))

(define-syntax (lsl-module-begin stx)
  (define xs (syntax->list stx))
  (unless (and xs (= (length xs) 2))
    (raise-syntax-error 'lsl "Expected a single (program ...) parse tree" stx))
  (define spec-stx (compile-lsl-program (cadr xs)))
  #`(#%module-begin
      (provide (rename-out [lsl-world-spec world-spec])
               make-world-state)
      (define lsl-world-spec #,spec-stx)
      (define (make-world-state)
        (make-initial-state lsl-world-spec))))
