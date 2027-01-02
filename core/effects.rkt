#lang racket/base

;; Pure portable rulebook condition evaluator, effect executor, and sitemap
;; lock probe. Extracted from core/actions.rkt cleanly with zero cycles.

(require "strings.rkt"
         "world.rkt"
         "format.rkt"
         "search.rkt"
         "actions.rkt")

(provide
 stable-sort-rules-desc
 phase-rules
 player-is-owner?
 player-is-admin?
 player-is-editor?
 player-is-super-admin?
 player-is-authenticated?
 protected-auth-flag?
 eval-condition
 target-spec-matches?
 rule-matches-action?
 apply-effect
 run-matching-rules
 find-first-matching-rule
 room-lock-status
 check-action-before-and-check
 search-hit-auth-status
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

(define (session-explicitly-unauthenticated? state)
  (define flags (world-state-flags state))
  (and (world-flag state 'session-auth-enforced #f)
       (hash-has-key? flags 'authenticated)
       (not (world-flag state 'authenticated #f))))

(define (player-is-owner? state act)
  (define t (resolve-action-thing state act))
  (define enforced? (if (world-flag state 'session-auth-enforced #f) #t #f))
  (define role (normalized-user-sym (world-flag state 'session-role #f)))
  (define session-uid (normalized-user-sym (world-flag state 'session-user-id #f)))
  (define session-handle (normalized-user-sym (world-flag state 'session-handle #f)))
  (define target-owner (and t (thing-inst-owner-id t) (normalized-user-sym (thing-inst-owner-id t))))
  (cond
    [(session-explicitly-unauthenticated? state)
     #f]
    [(and target-owner (not (or (eq? target-owner 'player) (eq? target-owner 'local-player))))
     (or (and session-uid (eq? target-owner session-uid))
         (and session-handle (eq? target-owner session-handle)))]
    [(eq? role 'owner)
     #t]
    [enforced?
     #f]
    [(and t (or (eq? (thing-inst-owner-id t) 'player)
                (eq? (thing-inst-owner-id t) 'local-player)))
     #t]
    [else
     (if (world-flag state 'owner #f) #t #f)]))

(define (player-is-super-admin? state)
  (define role (normalized-user-sym (world-flag state 'session-role #f)))
  (cond
    [(session-explicitly-unauthenticated? state) #f]
    [(eq? role 'super-admin) #t]
    [(world-flag state 'session-auth-enforced #f) #f]
    [else (if (world-flag state 'super-admin #f) #t #f)]))

(define (player-is-admin? state)
  (define role (normalized-user-sym (world-flag state 'session-role #f)))
  (cond
    [(session-explicitly-unauthenticated? state) #f]
    [(or (eq? role 'admin) (eq? role 'super-admin) (eq? role 'owner)) #t]
    [(world-flag state 'session-auth-enforced #f) #f]
    [else (if (world-flag state 'admin #f) #t #f)]))

(define (player-is-editor? state)
  (define role (normalized-user-sym (world-flag state 'session-role #f)))
  (cond
    [(session-explicitly-unauthenticated? state) #f]
    [(or (eq? role 'editor) (eq? role 'admin) (eq? role 'super-admin) (eq? role 'owner)) #t]
    [(world-flag state 'session-auth-enforced #f) #f]
    [else (if (world-flag state 'editor #f) #t #f)]))

(define (player-is-authenticated? state)
  (define role (normalized-user-sym (world-flag state 'session-role #f)))
  (define flags (world-state-flags state))
  (define has-auth? (hash-has-key? flags 'authenticated))
  (define auth-flag? (if (world-flag state 'authenticated #f) #t #f))
  (define role-auth?
    (if (and role (memq role '(user member editor admin owner super-admin))) #t #f))
  (if (world-flag state 'session-auth-enforced #f)
      (if (and has-auth? (not auth-flag?))
          #f
          (or role-auth?
              (and auth-flag? (not (memq role '(guest anonymous))))))
      (or auth-flag? role-auth?)))

(define (protected-auth-flag? k)
  (and (memq k '(authenticated admin editor owner super-admin session-user-id session-handle session-role session-auth-enforced))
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

(define (resolve-num-operand state act op)
  (cond
    [(number? op) op]
    [(and (pair? op) (eq? (car op) 'prop-ref))
     (let* ([t (resolve-action-thing state act)]
            [v (and t (target-prop-value t (as-sym (cadr op)) #f))])
       (and (number? v) v))]
    [(and (pair? op) (eq? (car op) 'thing-prop-ref))
     (let* ([t (world-get-thing state (as-sym (cadr op)))]
            [v (and t (target-prop-value t (as-sym (caddr op)) #f))])
       (and (number? v) v))]
    [(and (pair? op) (eq? (car op) 'flag-ref))
     (let ([v (world-flag state (as-sym (cadr op)) #f)])
       (and (number? v) v))]
    [else #f]))

(define (compare-num op val threshold)
  (and (number? val)
       (number? threshold)
       (cond
         [(eq? op 'gt) (> val threshold)]
         [(eq? op 'lt) (< val threshold)]
         [(eq? op 'gte) (>= val threshold)]
         [(eq? op 'lte) (<= val threshold)]
         [(eq? op 'eq) (= val threshold)]
         [else #f])))

(define (resolve-action-indirect state act)
  (define ind (and act (action-indirect act)))
  (and ind
       (or (resolve-thing-by-token state ind (world-visible-things state))
           (resolve-thing-by-token state ind (world-things-list state))
           ind)))

(define (count-things-matching state kind-sym scope)
  (define spec (world-state-spec state))
  (define pool
    (cond
      [(eq? scope 'inventory) (world-inventory state)]
      [(and (pair? scope) (eq? (car scope) 'room))
       (world-room-things state (as-sym (cadr scope)))]
      [else
       (safe-filter (lambda (t)
                      (or (thing-inst-room-id t)
                          (thing-inst-owner-id t)))
                    (world-things-list state))]))
  (define ts pool)
  (define cnt 0)
  (run-iterative
   (lambda () (pair? ts))
   (lambda ()
     (let inner ([k 0])
       (when (and (< k 32) (pair? ts))
         (define t (car ts))
         (set! ts (cdr ts))
         (when (world-kind-is-a? spec (thing-inst-kind t) kind-sym)
           (set! cnt (+ cnt 1)))
         (inner (+ k 1))))))
  cnt)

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
            [(and (eq? k 'authenticated) (eq? v #t)) (player-is-authenticated? state)]
            [(and (eq? k 'authenticated) (eq? v #f)) (not (player-is-authenticated? state))]
            [(and (eq? k 'owner) (eq? v #t)) (player-is-owner? state act)]
            [(and (eq? k 'admin) (eq? v #t)) (player-is-admin? state)]
            [(and (eq? k 'editor) (eq? v #t)) (player-is-editor? state)]
            [(and (eq? k 'super-admin) (eq? v #t)) (player-is-super-admin? state)]
            [(and (eq? k 'super-admin) (eq? v #f)) (not (player-is-super-admin? state))]
            [else (equal? (world-flag state k #f) v)]))]
       [(eq? head 'flag-not)
        (let ([k (as-sym (cadr cond-expr))])
          (cond
            [(eq? k 'authenticated) (not (player-is-authenticated? state))]
            [(eq? k 'owner) (not (player-is-owner? state act))]
            [(eq? k 'admin) (not (player-is-admin? state))]
            [(eq? k 'editor) (not (player-is-editor? state))]
            [(eq? k 'super-admin) (not (player-is-super-admin? state))]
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
               [threshold (resolve-num-operand state act (caddr cond-expr))]
               [t (resolve-action-thing state act)]
               [val (and t (target-prop-value t prop-sym #f))])
          (compare-num 'gt val threshold))]
       [(eq? head 'prop-lt)
        (let* ([prop-sym (as-sym (cadr cond-expr))]
               [threshold (resolve-num-operand state act (caddr cond-expr))]
               [t (resolve-action-thing state act)]
               [val (and t (target-prop-value t prop-sym #f))])
          (compare-num 'lt val threshold))]
       [(eq? head 'prop-gte)
        (let* ([prop-sym (as-sym (cadr cond-expr))]
               [threshold (resolve-num-operand state act (caddr cond-expr))]
               [t (resolve-action-thing state act)]
               [val (and t (target-prop-value t prop-sym #f))])
          (compare-num 'gte val threshold))]
       [(eq? head 'prop-lte)
        (let* ([prop-sym (as-sym (cadr cond-expr))]
               [threshold (resolve-num-operand state act (caddr cond-expr))]
               [t (resolve-action-thing state act)]
               [val (and t (target-prop-value t prop-sym #f))])
          (compare-num 'lte val threshold))]
       [(eq? head 'thing-prop-is)
        (let* ([tsym (as-sym (cadr cond-expr))]
               [prop-sym (as-sym (caddr cond-expr))]
               [expected (cadddr cond-expr)]
               [t (and tsym (world-get-thing state tsym))])
          (and t (equal? (target-prop-value t prop-sym #f) expected)))]
       [(eq? head 'thing-prop-cmp)
        (let* ([op (cadr cond-expr)]
               [tsym (as-sym (caddr cond-expr))]
               [prop-sym (as-sym (cadddr cond-expr))]
               [threshold (resolve-num-operand state act (car (cddddr cond-expr)))]
               [t (and tsym (world-get-thing state tsym))]
               [val (and t (target-prop-value t prop-sym #f))])
          (compare-num op val threshold))]
       [(eq? head 'flag-cmp)
        (let* ([op (cadr cond-expr)]
               [k (as-sym (caddr cond-expr))]
               [threshold (resolve-num-operand state act (cadddr cond-expr))]
               [val (and k (world-flag state k #f))])
          (compare-num op val threshold))]
       [(eq? head 'thing-in-room)
        (let* ([tsym (as-sym (cadr cond-expr))]
               [rsym (as-sym (caddr cond-expr))]
               [t (and tsym (world-get-thing state tsym))])
          (and t (eq? (thing-inst-room-id t) rsym)))]
       [(eq? head 'count-kind-cmp)
        (let* ([op (cadr cond-expr)]
               [ksam (as-sym (caddr cond-expr))]
               [scope (cadddr cond-expr)]
               [threshold (resolve-num-operand state act (car (cddddr cond-expr)))]
               [cnt (if ksam (count-things-matching state ksam scope) 0)])
          (compare-num op cnt threshold))]
       [(eq? head 'indirect-is)
        (let* ([wanted (as-sym (cadr cond-expr))]
               [ind (action-indirect act)]
               [ind-sym (as-sym ind)]
               [t-ind (and ind
                           (or (resolve-thing-by-token state ind (world-visible-things state))
                               (resolve-thing-by-token state ind (world-things-list state))))])
          (and ind
               (or (eq? ind-sym wanted)
                   (and t-ind (eq? (thing-inst-id t-ind) wanted)))))]
       [(eq? head 'indirect-is-kind)
        (let* ([wanted-kind (as-sym (cadr cond-expr))]
               [ind (action-indirect act)]
               [ind-sym (as-sym ind)]
               [t-ind (and ind
                           (or (resolve-thing-by-token state ind (world-visible-things state))
                               (resolve-thing-by-token state ind (world-things-list state))))])
          (and ind
               (or (and ind-sym
                        (world-kind-def spec ind-sym)
                        (world-kind-is-a? spec ind-sym wanted-kind))
                   (and t-ind (world-kind-is-a? spec (thing-inst-kind t-ind) wanted-kind)))))]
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
       [(eq? head 'target-in-room)
        (let* ([wanted-room (as-sym (cadr cond-expr))]
               [verb (action-verb act)]
               [t (resolve-action-thing state act)]
               [payload-room (or (as-sym (hash-ref payload 'roomId #f))
                                 (as-sym (hash-ref payload 'room-id #f)))]
               [effective-room
                (cond
                  [(or (eq? verb 'go) (eq? verb 'travel))
                   (resolve-go-target state (action-direct act))]
                  [(and t (thing-inst-room-id t))
                   (thing-inst-room-id t)]
                  [payload-room payload-room]
                  [else (world-state-current-room state)])])
          (eq? effective-room wanted-room))]
       [(eq? head 'route-matches)
        (let* ([glob-pat (cadr cond-expr)]
               [explicit-route
                (or (let ([r (hash-ref payload 'route #f)])
                      (and (string? r) (not (string=? (str-trim r) "")) r))
                    (let ([r (hash-ref payload 'request-path #f)])
                      (and (string? r) (not (string=? (str-trim r) "")) r))
                    (let ([r (hash-ref payload 'path #f)])
                      (and (string? r) (not (string=? (str-trim r) "")) r)))]
               [t (resolve-action-thing state act)]
               [room-id (cond
                          [(and t (thing-inst-room-id t)) (thing-inst-room-id t)]
                          [(or (eq? (action-verb act) 'go) (eq? (action-verb act) 'travel))
                           (resolve-go-target state (action-direct act))]
                          [else (world-state-current-room state)])]
               [rdef (and room-id (world-room spec room-id))]
               [room-route (and rdef (room-def-route rdef))])
          (or (and explicit-route (route-glob-match? glob-pat explicit-route))
              (and room-route (route-glob-match? glob-pat room-route))
              #f))]
       [(eq? head 'action-has-target)
        (let ([exp-kind (or (as-sym (hash-ref payload 'expected-kind #f))
                            (as-sym (hash-ref payload 'kind #f)))]
              [t (resolve-action-thing state act)])
          (or (if t #t #f)
              (if exp-kind #t #f)))]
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

(define (next-rng-seed cur-seed)
  (define s0 (if (and (integer? cur-seed) (> cur-seed 0) (< cur-seed 2147483647))
                 (inexact->exact cur-seed)
                 1848))
  (define prod (* s0 48271))
  (define nxt (remainder prod 2147483647))
  (if (<= nxt 0) 1848 nxt))

(define (update-thing-prop-value cur-state spec t prop-sym val status messages diffs)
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
                                              "id" (symbol->string (thing-inst-id t))))))))))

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
               [ind-arg (resolve-action-indirect cur-state act)]
               [msg (interpolate-template raw-msg cur-state act tinst ind-arg)])
          (values #f code cur-state (list msg) '()))]
       [(eq? head 'say)
        (let* ([tinst (resolve-action-thing cur-state act)]
               [ind-arg (resolve-action-indirect cur-state act)]
               [msg (interpolate-template (cadr eff) cur-state act tinst ind-arg)])
          (values #t status cur-state (append messages (list msg)) diffs))]
       [(eq? head 'set-flag)
        (let* ([k (as-sym (cadr eff))]
               [v (caddr eff)])
          (cond
            [(not k)
             (values #f 400 cur-state (list "Invalid flag name.") '())]
            [(and (world-flag cur-state 'session-auth-enforced #f)
                  (protected-auth-flag? k))
             (values #f 403 cur-state
                     (list "Authentication and role flags are enforced by the server session.")
                     '())]
            [else
             (let ([next-state (world-set-flag cur-state k v)]
                   [diff (hash "type" "flag"
                               "key" (symbol->string k)
                               "value" (json-safe-val v))])
               (values #t status next-state messages (append diffs (list diff))))]))]
       [(eq? head 'set-prop)
        (let* ([prop-sym (as-sym (cadr eff))]
               [val (caddr eff)]
               [t (resolve-action-thing cur-state act)])
          (update-thing-prop-value cur-state spec t prop-sym val status messages diffs))]
       [(eq? head 'set-thing-prop)
        (let* ([tsym (as-sym (cadr eff))]
               [prop-sym (as-sym (caddr eff))]
               [val (cadddr eff)]
               [t (and tsym (world-get-thing cur-state tsym))])
          (update-thing-prop-value cur-state spec t prop-sym val status messages diffs))]
       [(or (eq? head 'inc-flag) (eq? head 'dec-flag) (eq? head 'clamp-flag))
        (let* ([k (as-sym (cadr eff))]
               [cur-val (and k (world-flag cur-state k 0))])
          (cond
            [(not k)
             (values #f 400 cur-state (list "Invalid flag name.") '())]
            [(and (world-flag cur-state 'session-auth-enforced #f)
                  (protected-auth-flag? k))
             (values #f 403 cur-state
                     (list "Authentication and role flags are enforced by the server session.")
                     '())]
            [(not (number? cur-val))
             (values #f 422 cur-state
                     (list (string-append "Flag '" (symbol->string k) "' is not numeric."))
                     '())]
            [(eq? head 'clamp-flag)
             (let ([lo (resolve-num-operand cur-state act (caddr eff))]
                   [hi (resolve-num-operand cur-state act (cadddr eff))])
               (if (not (and (number? lo) (number? hi)))
                   (values #f 422 cur-state (list "Invalid clamp bounds.") '())
                   (let* ([next-val (max lo (min hi cur-val))]
                          [next-state (world-set-flag cur-state k next-val)]
                          [diff (hash "type" "flag"
                                      "key" (symbol->string k)
                                      "value" next-val)])
                     (values #t status next-state messages (append diffs (list diff))))))]
            [else
             (let ([delta (resolve-num-operand cur-state act (caddr eff))]
                   [bound (and (cadddr eff) (resolve-num-operand cur-state act (cadddr eff)))])
               (if (not (number? delta))
                   (values #f 422 cur-state (list "Invalid numeric delta.") '())
                   (let* ([raw-val (if (eq? head 'inc-flag) (+ cur-val delta) (- cur-val delta))]
                          [next-val (if (number? bound)
                                        (if (eq? head 'inc-flag) (min raw-val bound) (max raw-val bound))
                                        raw-val)]
                          [next-state (world-set-flag cur-state k next-val)]
                          [diff (hash "type" "flag"
                                      "key" (symbol->string k)
                                      "value" next-val)])
                     (values #t status next-state messages (append diffs (list diff))))))]))]
       [(or (eq? head 'inc-prop) (eq? head 'dec-prop) (eq? head 'clamp-prop))
        (let* ([target-sym (as-sym (cadr eff))]
               [prop-sym (as-sym (caddr eff))]
               [t (if target-sym
                      (world-get-thing cur-state target-sym)
                      (resolve-action-thing cur-state act))]
               [cur-val (and t (target-prop-value t prop-sym #f))])
          (cond
            [(not t)
             (values #f 404 cur-state (list "Entity not found.") '())]
            [(not (number? cur-val))
             (values #f 422 cur-state
                     (list (string-append "Property '" (symbol->string prop-sym) "' is not numeric."))
                     '())]
            [(eq? head 'clamp-prop)
             (let ([lo (resolve-num-operand cur-state act (cadddr eff))]
                   [hi (resolve-num-operand cur-state act (car (cddddr eff)))])
               (if (not (and (number? lo) (number? hi)))
                   (values #f 422 cur-state (list "Invalid clamp bounds.") '())
                   (update-thing-prop-value cur-state spec t prop-sym (max lo (min hi cur-val))
                                          status messages diffs)))]
            [else
             (let ([delta (resolve-num-operand cur-state act (cadddr eff))]
                   [bound (and (car (cddddr eff))
                               (resolve-num-operand cur-state act (car (cddddr eff))))])
               (if (not (number? delta))
                   (values #f 422 cur-state (list "Invalid numeric delta.") '())
                   (let* ([raw-val (if (eq? head 'inc-prop) (+ cur-val delta) (- cur-val delta))]
                          [next-val (if (number? bound)
                                        (if (eq? head 'inc-prop) (min raw-val bound) (max raw-val bound))
                                        raw-val)])
                     (update-thing-prop-value cur-state spec t prop-sym next-val
                                            status messages diffs))))]))]
       [(eq? head 'roll-flag)
        (let* ([k (as-sym (cadr eff))]
               [min-v (caddr eff)]
               [max-v (cadddr eff)])
          (cond
            [(not k)
             (values #f 400 cur-state (list "Invalid flag name.") '())]
            [(and (world-flag cur-state 'session-auth-enforced #f)
                  (protected-auth-flag? k))
             (values #f 403 cur-state
                     (list "Authentication and role flags are enforced by the server session.")
                     '())]
            [(not (and (integer? min-v) (integer? max-v) (<= min-v max-v)))
             (values #f 422 cur-state (list "Invalid roll bounds.") '())]
            [else
             (let* ([cur-seed (world-flag cur-state '__rng (world-flag cur-state 'seed 1848))]
                    [nxt (next-rng-seed cur-seed)]
                    [span (+ 1 (- max-v min-v))]
                    [val (+ min-v (remainder nxt span))]
                    [st1 (world-set-flag cur-state '__rng nxt)]
                    [st2 (world-set-flag st1 k val)]
                    [diff (hash "type" "flag"
                                "key" (symbol->string k)
                                "value" val)])
               (values #t status st2 messages (append diffs (list diff))))]))]
       [(eq? head 'teleport)
        (let* ([raw-wid (and (pair? (cdr eff)) (cadr eff))]
               [raw-route (and (pair? (cddr eff)) (caddr eff))]
               [world-id (if (string? raw-wid) (str-trim raw-wid) "")]
               [room-route (if (string? raw-route) (str-trim raw-route) "")])
          (if (string=? world-id "")
              (values #f 400 cur-state (list "Teleport target world ID cannot be empty.") '())
              (values #t status cur-state messages
                      (append diffs (list (hash "type" "teleport"
                                                "worldId" world-id
                                                "roomRoute" room-route))))))]
       [(eq? head 'open-screen)
        (let* ([raw-tab (and (pair? (cdr eff)) (cadr eff))]
               [raw-mode (and (pair? (cddr eff)) (caddr eff))]
               [raw-kind (and (pair? (cdddr eff)) (cadddr eff))]
               [tab-str (if (string? raw-tab) (str-downcase (str-trim raw-tab)) "form")]
               [mode-str (if (string? raw-mode) (str-downcase (str-trim raw-mode)) "")]
               [kind-str (cond
                           [(symbol? raw-kind) (symbol->string raw-kind)]
                           [(string? raw-kind) (str-trim raw-kind)]
                           [else ""])])
          (if (string=? tab-str "")
              (values #f 400 cur-state (list "Open screen tab cannot be empty.") '())
              (values #t status cur-state messages
                      (append diffs (list (hash "type" "open-screen"
                                                "tab" tab-str
                                                "mode" mode-str
                                                "kind" kind-str))))))]
       [(eq? head 'move-thing)
        (let* ([target-sym (as-sym (cadr eff))]
               [dest-type (caddr eff)]
               [dest-room (as-sym (cadddr eff))]
               [t (if target-sym
                      (world-get-thing cur-state target-sym)
                      (resolve-action-thing cur-state act))])
          (cond
            [(not t)
             (values #f 404 cur-state (list "Entity not found.") '())]
            [(eq? dest-type 'inventory)
             (let ([next-state (world-move-thing cur-state (thing-inst-id t) #f 'player)])
               (values #t status next-state messages
                       (append diffs (list (hash "type" "move"
                                                 "id" (symbol->string (thing-inst-id t))
                                                 "ownerId" "player")))))]
            [(eq? dest-type 'nowhere)
             (let ([next-state (world-move-thing cur-state (thing-inst-id t) #f #f)])
               (values #t status next-state messages
                       (append diffs (list (hash "type" "move"
                                                 "id" (symbol->string (thing-inst-id t))
                                                 "roomId" #f
                                                 "ownerId" #f)))))]
            [(and (eq? dest-type 'room) dest-room (world-room spec dest-room))
             (let ([next-state (world-move-thing cur-state (thing-inst-id t) dest-room #f)])
               (values #t status next-state messages
                       (append diffs (list (hash "type" "move"
                                                 "id" (symbol->string (thing-inst-id t))
                                                 "roomId" (symbol->string dest-room))))))]
            [else
             (values #f 404 cur-state (list "Unknown destination room.") '())]))]
       [(eq? head 'if-eff)
        (if (eval-condition cur-state act (cadr eff))
            (apply-effect cur-state act (caddr eff) status messages diffs)
            (if (and (pair? (cdddr eff)) (cadddr eff))
                (apply-effect cur-state act (cadddr eff) status messages diffs)
                (values #t status cur-state messages diffs)))]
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
              (let* ([tid (thing-inst-id t)]
                     [tid-str (symbol->string tid)]
                     [already-recorded?
                      (let loop ([ds diffs])
                        (cond
                          [(null? ds) #f]
                          [(and (equal? (hash-ref (car ds) "type" #f) "revision")
                                (equal? (hash-ref (car ds) "id" #f) tid-str))
                           #t]
                          [else (loop (cdr ds))]))])
                (if already-recorded?
                    (values #t status cur-state messages diffs)
                    (let* ([next-state (world-append-revision cur-state tid)]
                           [revs (world-entity-revisions next-state tid)]
                           [ver (if (pair? revs)
                                    (let loop-last ([xs revs])
                                      (if (null? (cdr xs))
                                          (hash-ref (car xs) "version" (length revs))
                                          (loop-last (cdr xs))))
                                    1)])
                      (values #t status next-state messages
                              (append diffs (list (hash "type" "revision"
                                                        "id" tid-str
                                                        "version" ver)))))))))]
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
       [(eq? head 'delete-thing)
        (let* ([tsym (as-sym (cadr eff))]
               [t (and tsym (world-get-thing cur-state tsym))])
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

(define (check-action-before-and-check state act)
  (define spec (world-state-spec state))
  (define-values (b-ok? b-status b-state b-msgs _bd _bm)
    (run-matching-rules (phase-rules spec 'before) state act 200 '() '()))
  (if (not b-ok?)
      (values #f b-status b-msgs act)
      (let-values ([(c-ok? c-status _c-state c-msgs _cd _cm)
                    (run-matching-rules (phase-rules spec 'check) b-state act b-status b-msgs '())])
        (if (not c-ok?)
            (values #f c-status c-msgs act)
            (values #t 200 '() act)))))

(define (search-hit-auth-status state hit)
  (define hid (search-hit-id hit))
  (define hkind (search-hit-kind hit))
  (define rid (search-hit-room-id hit))
  (define payload (hasheq 'expected-kind hkind))
  (define ex-act (action 'examine hid #f payload))
  (define sr-act (action 'search hid #f payload))
  (define-values (ex-ok? ex-status ex-msgs _ex-a) (check-action-before-and-check state ex-act))
  (define-values (sr-ok? sr-status sr-msgs _sr-a) (check-action-before-and-check state sr-act))
  (define-values (tr-ok? tr-status tr-msgs tr-act)
    (if rid
        (check-action-before-and-check state (action 'travel rid #f (hasheq 'http-route? #t)))
        (values #t 200 '() #f)))
  (cond
    [(not tr-ok?) (values #f tr-status tr-msgs tr-act)]
    [(and ex-ok? sr-ok?) (values #t 200 '() #f)]
    [(and (not ex-ok?) (= ex-status 401)) (values #f 401 ex-msgs ex-act)]
    [(and (not sr-ok?) (= sr-status 401)) (values #f 401 sr-msgs sr-act)]
    [(not ex-ok?) (values #f ex-status ex-msgs ex-act)]
    [else (values #f sr-status sr-msgs sr-act)]))

(define (build-sitemap-data state)
  (build-sitemap-data/locks state room-lock-status))
