#lang racket/base

;; Pure portable rulebook condition evaluator, effect executor, and sitemap
;; lock probe. Extracted from core/actions.rkt cleanly with zero cycles.

(require "strings.rkt"
         "world.rkt"
         "format.rkt"
         "actions.rkt")

(provide
 stable-sort-rules-desc
 phase-rules
 player-is-owner?
 player-is-admin?
 player-is-editor?
 protected-auth-flag?
 eval-condition
 target-spec-matches?
 rule-matches-action?
 apply-effect
 run-matching-rules
 find-first-matching-rule
 room-lock-status
 build-sitemap-data)

(define (stable-sort-rules-desc rules)
  (safe-merge-sort
   rules
   (lambda (a b)
     (>= (rule-def-priority a) (rule-def-priority b)))))

(define (phase-rules spec phase)
  (define filtered
    (safe-filter (lambda (r) (eq? (rule-def-phase r) phase))
                 (world-spec-rules spec)))
  (stable-sort-rules-desc filtered))

;; ---------------------------------------------------------------------------
;; Pure Condition Evaluation & Rule Matching
;; ---------------------------------------------------------------------------

(define (player-is-owner? state act)
  (define t (resolve-action-thing state act))
  (define enforced? (if (world-flag state 'session-auth-enforced #f) #t #f))
  (define session-uid (normalized-user-sym (world-flag state 'session-user-id #f)))
  (define session-handle (normalized-user-sym (world-flag state 'session-handle #f)))
  (define target-owner (and t (thing-inst-owner-id t) (normalized-user-sym (thing-inst-owner-id t))))
  (cond
    [(and target-owner (not (eq? target-owner 'player)))
     (or (and session-uid (eq? target-owner session-uid))
         (and session-handle (eq? target-owner session-handle)))]
    [enforced?
     #f]
    [(and t (eq? (thing-inst-owner-id t) 'player))
     #t]
    [else
     (if (world-flag state 'owner #f) #t #f)]))

(define (player-is-admin? state)
  (define role (normalized-user-sym (world-flag state 'session-role #f)))
  (cond
    [(or (eq? role 'admin) (eq? role 'owner)) #t]
    [(world-flag state 'session-auth-enforced #f) #f]
    [else (if (world-flag state 'admin #f) #t #f)]))

(define (player-is-editor? state)
  (define role (normalized-user-sym (world-flag state 'session-role #f)))
  (cond
    [(or (eq? role 'editor) (eq? role 'admin) (eq? role 'owner)) #t]
    [(world-flag state 'session-auth-enforced #f) #f]
    [else (if (world-flag state 'editor #f) #t #f)]))

(define (protected-auth-flag? k)
  (and (memq k '(authenticated admin editor owner session-user-id session-handle session-role session-auth-enforced))
       #t))

(define (target-prop-value t prop-sym [default #f])
  (cond
    [(not t) default]
    [(hash-has-key? (thing-inst-properties t) prop-sym)
     (hash-ref (thing-inst-properties t) prop-sym)]
    [(eq? prop-sym 'name) (thing-inst-name t)]
    [(eq? prop-sym 'description) (thing-inst-description t)]
    [(eq? prop-sym 'portable) (thing-inst-portable? t)]
    [else default]))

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
          (cond
            [(and (eq? k 'owner) (eq? v #t)) (player-is-owner? state act)]
            [(and (eq? k 'admin) (eq? v #t)) (player-is-admin? state)]
            [(and (eq? k 'editor) (eq? v #t)) (player-is-editor? state)]
            [else (equal? (world-flag state k #f) v)]))]
       [(eq? head 'flag-not)
        (let ([k (as-sym (cadr cond-expr))])
          (cond
            [(eq? k 'owner) (not (player-is-owner? state act))]
            [(eq? k 'admin) (not (player-is-admin? state))]
            [(eq? k 'editor) (not (player-is-editor? state))]
            [else (not (world-flag state k #f))]))]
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
       [(eq? head 'prop-is)
        (let* ([prop-sym (as-sym (cadr cond-expr))]
               [expected (caddr cond-expr)]
               [t (resolve-action-thing state act)])
          (and t (equal? (target-prop-value t prop-sym #f) expected)))]
       [(eq? head 'prop-gt)
        (let* ([prop-sym (as-sym (cadr cond-expr))]
               [threshold (caddr cond-expr)]
               [t (resolve-action-thing state act)]
               [val (and t (target-prop-value t prop-sym #f))])
          (and (number? val) (number? threshold) (> val threshold)))]
       [(eq? head 'prop-lt)
        (let* ([prop-sym (as-sym (cadr cond-expr))]
               [threshold (caddr cond-expr)]
               [t (resolve-action-thing state act)]
               [val (and t (target-prop-value t prop-sym #f))])
          (and (number? val) (number? threshold) (< val threshold)))]
       [(eq? head 'target-owned)
        (let ([t (resolve-action-thing state act)])
          (if (and t (thing-inst-owner-id t)) #t #f))]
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

(define (resolve-relation-endpoints spec rel-sym t other)
  (define rdef (world-relation-def spec rel-sym))
  (cond
    [(not (and rdef t other)) (values #f #f)]
    [else
     (define from-kind (relation-def-from-kind rdef))
     (define to-kind (relation-def-to-kind rdef))
     (define t-kind (thing-inst-kind t))
     (define o-kind (thing-inst-kind other))
     (cond
       [(and (world-kind-is-a? spec t-kind from-kind)
             (world-kind-is-a? spec o-kind to-kind))
        (values (thing-inst-id t) (thing-inst-id other))]
       [(and (world-kind-is-a? spec o-kind from-kind)
             (world-kind-is-a? spec t-kind to-kind))
        (values (thing-inst-id other) (thing-inst-id t))]
       [else
        (values (thing-inst-id t) (thing-inst-id other))])]))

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
        (let* ([code (cadr eff)]
               [raw-msg (caddr eff)]
               [tinst (resolve-action-thing cur-state act)]
               [msg (interpolate-template raw-msg cur-state act tinst)])
          (values #f code cur-state (list msg) '()))]
       [(eq? head 'say)
        (let* ([tinst (resolve-action-thing cur-state act)]
               [msg (interpolate-template (cadr eff) cur-state act tinst)])
          (values #t status cur-state (append messages (list msg)) diffs))]
       [(eq? head 'set-flag)
        (let* ([k (as-sym (cadr eff))]
               [v (caddr eff)])
          (if (and (world-flag cur-state 'session-auth-enforced #f)
                   (protected-auth-flag? k))
              (values #f 403 cur-state
                      (list "Authentication and role flags are enforced by the server session.")
                      '())
              (let ([next-state (world-set-flag cur-state k v)]
                    [diff (hash "type" "flag"
                                "key" (symbol->string k)
                                "value" (json-safe-val v))])
                (values #t status next-state messages (append diffs (list diff))))))]
       [(eq? head 'set-prop)
        (let* ([prop-sym (as-sym (cadr eff))]
               [val (caddr eff)]
               [t (resolve-action-thing cur-state act)])
          (if (not t)
              (values #f 404 cur-state (list "Entity not found.") '())
              (let* ([kprops (world-kind-properties spec (thing-inst-kind t))]
                     [has-kprop? (ormap (lambda (pd) (eq? (prop-def-name pd) prop-sym)) kprops)]
                     [new-name (if (and (eq? prop-sym 'name) (not has-kprop?) (string? val)) val #f)]
                     [new-desc (if (and (eq? prop-sym 'description) (not has-kprop?) (string? val)) val #f)]
                     [prop-hash (if (or new-name new-desc) (hasheq) (hasheq prop-sym val))])
                (define-values (next-state upd-or-err)
                  (world-update-thing cur-state (thing-inst-id t) prop-hash new-name new-desc))
                (if (not next-state)
                    (values #f 422 cur-state (list upd-or-err) '())
                    (values #t status next-state messages
                            (append diffs (list (hash "type" "update"
                                                      "id" (symbol->string (thing-inst-id t))))))))))]
       [(eq? head 'relate-target)
        (let* ([rel-sym (as-sym (cadr eff))]
               [other-ref (caddr eff)]
               [t (resolve-action-thing cur-state act)]
               [other (resolve-thing-by-token cur-state other-ref (world-things-list cur-state))])
          (define-values (from-id to-id) (resolve-relation-endpoints spec rel-sym t other))
          (if (not (and from-id to-id))
              (values #f 404 cur-state (list "Unable to resolve entities for relation.") '())
              (let-values ([(rel-state rel-err) (world-relate cur-state rel-sym from-id to-id)])
                (if (not rel-state)
                    (values #f 422 cur-state (list rel-err) '())
                    (values #t status rel-state messages
                            (append diffs (list (hash "type" "relate"
                                                      "relation" (symbol->string rel-sym)
                                                      "from" (symbol->string from-id)
                                                      "to" (symbol->string to-id)))))))))]
       [(eq? head 'unrelate-target)
        (let* ([rel-sym (as-sym (cadr eff))]
               [other-ref (caddr eff)]
               [t (resolve-action-thing cur-state act)]
               [other (resolve-thing-by-token cur-state other-ref (world-things-list cur-state))])
          (define-values (from-id to-id) (resolve-relation-endpoints spec rel-sym t other))
          (if (not (and from-id to-id))
              (values #f 404 cur-state (list "Unable to resolve entities for relation.") '())
              (let ([unrel-state (world-unrelate cur-state rel-sym from-id to-id)])
                (values #t status unrel-state messages
                        (append diffs (list (hash "type" "unrelate"
                                                  "relation" (symbol->string rel-sym)
                                                  "from" (symbol->string from-id)
                                                  "to" (symbol->string to-id))))))))]
       [(eq? head 'record-revision)
        (let ([t (resolve-action-thing cur-state act)])
          (if (not t)
              (values #t status cur-state messages diffs)
              (let ([next-state (world-append-revision cur-state (thing-inst-id t))])
                (values #t status next-state messages
                        (append diffs (list (hash "type" "revision"
                                                  "id" (symbol->string (thing-inst-id t)))))))))]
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
  (define rs rules)
  (define st cur-state)
  (define code status)
  (define msgs messages)
  (define ds diffs)
  (define matched? #f)
  (define refused? #f)
  (run-iterative
   (lambda () (and (not refused?) (pair? rs)))
   (lambda ()
     (let inner ([k 0])
       (when (and (< k 16) (not refused?) (pair? rs))
         (define r (car rs))
         (set! rs (cdr rs))
         (when (rule-matches-action? st r act)
           (set! matched? #t)
           (define-values (ok? next-code next-st next-msgs next-ds)
             (apply-effect st act (rule-def-effect r) code msgs ds))
           (set! code next-code)
           (set! st next-st)
           (set! msgs next-msgs)
           (set! ds next-ds)
           (unless ok?
             (set! refused? #t)))
         (inner (+ k 1))))))
  (values (not refused?) code st msgs ds matched?))

(define (find-first-matching-rule rules state act)
  (define rs rules)
  (define found #f)
  (run-iterative
   (lambda () (and (not found) (pair? rs)))
   (lambda ()
     (let inner ([k 0])
       (when (and (< k 16) (not found) (pair? rs))
         (define r (car rs))
         (set! rs (cdr rs))
         (if (rule-matches-action? state r act)
             (set! found r)
             (inner (+ k 1)))))))
  found)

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

(define (build-sitemap-data state)
  (build-sitemap-data/locks state room-lock-status))
