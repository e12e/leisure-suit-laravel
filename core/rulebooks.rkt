#lang racket/base

(require "world.rkt"
         "actions.rkt"
         "effects.rkt")

(provide
 (all-from-out "effects.rkt")
 execute-action
 arrive-at-teleport-room
 dispatch-http-intent)

;; ---------------------------------------------------------------------------
;; 5-Phase Rulebook Execution Pipeline
;; (Pure condition, matching, and effect helpers live in core/actions.rkt)
;; ---------------------------------------------------------------------------

(define (effect-refuses-401? eff)
  (cond
    [(not (pair? eff)) #f]
    [(eq? (car eff) 'refuse)
     (equal? (cadr eff) 401)]
    [(eq? (car eff) 'seq)
     (ormap effect-refuses-401? (cdr eff))]
    [(eq? (car eff) 'if-eff)
     (or (effect-refuses-401? (caddr eff))
         (and (pair? (cdddr eff)) (cadddr eff) (effect-refuses-401? (cadddr eff))))]
    [else #f]))

(define (effect-sets-flag-true? eff flag-sym)
  (cond
    [(not (pair? eff)) #f]
    [(eq? (car eff) 'set-flag)
     (and (eq? (as-sym (cadr eff)) flag-sym)
          (eq? (caddr eff) #t))]
    [(eq? (car eff) 'seq)
     (ormap (lambda (sub) (effect-sets-flag-true? sub flag-sym)) (cdr eff))]
    [(eq? (car eff) 'if-eff)
     (or (effect-sets-flag-true? (caddr eff) flag-sym)
         (and (pair? (cdddr eff)) (cadddr eff) (effect-sets-flag-true? (cadddr eff) flag-sym)))]
    [else #f]))

(define (extract-negated-flag cond-expr)
  (cond
    [(not (pair? cond-expr)) #f]
    [(eq? (car cond-expr) 'flag-not)
     (as-sym (cadr cond-expr))]
    [(and (eq? (car cond-expr) 'flag-is)
          (eq? (caddr cond-expr) #f))
     (as-sym (cadr cond-expr))]
    [(and (eq? (car cond-expr) 'not)
          (pair? (cadr cond-expr))
          (eq? (car (cadr cond-expr)) 'flag-is)
          (eq? (caddr (cadr cond-expr)) #t))
     (as-sym (cadr (cadr cond-expr)))]
    [(or (eq? (car cond-expr) 'and)
         (eq? (car cond-expr) 'or))
     (let loop ([xs (cdr cond-expr)])
       (cond
         [(null? xs) #f]
         [(extract-negated-flag (car xs)) => (lambda (f) f)]
         [else (loop (cdr xs))]))]
    [else #f]))

(define (resolve-unlock-target state ts)
  (define spec (world-state-spec state))
  (cond
    [(not ts) #f]
    [(symbol? ts) (world-get-thing state ts)]
    [(and (pair? ts) (eq? (car ts) 'id))
     (world-get-thing state (as-sym (cadr ts)))]
    [(and (pair? ts) (eq? (car ts) 'kind))
     (define target-kind (as-sym (cadr ts)))
     (define (find-in pool)
       (define xs (sort-things-by-id pool))
       (define found #f)
       (run-iterative
        (lambda () (and (not found) (pair? xs)))
        (lambda ()
          (let inner ([k 0])
            (when (and (< k 16) (not found) (pair? xs))
              (define t (car xs))
              (set! xs (cdr xs))
              (if (world-kind-is-a? spec (thing-inst-kind t) target-kind)
                  (set! found t)
                  (inner (+ k 1)))))))
       found)
     (or (find-in (world-visible-things state))
         (find-in (world-things-list state)))]
    [else #f]))

(define (find-unlock-rule-for-flag state flag-sym)
  (define spec (world-state-spec state))
  (define candidates (append (phase-rules spec 'instead)
                             (phase-rules spec 'carry-out)))
  (let loop ([rs candidates])
    (cond
      [(null? rs) #f]
      [else
       (define u (car rs))
       (if (effect-sets-flag-true? (rule-def-effect u) flag-sym)
           (let ([t (resolve-unlock-target state (rule-def-target-spec u))])
             (if t
                 (hash "thingId" (symbol->string (thing-inst-id t))
                       "name" (thing-inst-name t)
                       "verb" (symbol->string (or (rule-def-verb u) 'use)))
                 (loop (cdr rs))))
           (loop (cdr rs)))])))

(define (discover-unlock-hint state act)
  (define spec (world-state-spec state))
  (define blocking-rule
    (let loop ([rs (append (phase-rules spec 'before)
                           (phase-rules spec 'check)
                           (phase-rules spec 'instead)
                           (phase-rules spec 'carry-out))])
      (cond
        [(null? rs) #f]
        [(and (effect-refuses-401? (rule-def-effect (car rs)))
              (or (not act) (rule-matches-action? state (car rs) act)))
         (car rs)]
        [else (loop (cdr rs))])))
  (define target-flag
    (or (and blocking-rule (extract-negated-flag (rule-def-condition blocking-rule)))
        'authenticated))
  (or (find-unlock-rule-for-flag state target-flag)
      (and (not (eq? target-flag 'authenticated))
           (find-unlock-rule-for-flag state 'authenticated))))

(define (finalize-ok initial-state final-state status messages diffs [meta (hasheq)])
  (define logged-state
    (if (null? messages)
        final-state
        (world-append-log final-state (str-join messages " "))))
  (action-result #t status logged-state messages diffs (build-scene-data logged-state) meta))

(define (refuse-unchanged initial-state status messages [act #f] [meta (hasheq)])
  (define final-meta
    (if (and (= status 401) (not (hash-has-key? meta 'unlockHint)))
        (let ([hint (discover-unlock-hint initial-state act)])
          (if hint (hash-set meta 'unlockHint hint) meta))
        meta))
  (action-result #f status initial-state messages '() (build-scene-data initial-state) final-meta))

(define (skip-every-turn? act diffs)
  (define verb (action-verb act))
  (define payload (normalize-payload (action-payload act)))
  (define has-teleport?
    (let loop ([ds diffs])
      (cond
        [(null? ds) #f]
        [(or (equal? (hash-ref (car ds) "type" #f) "teleport")
             (equal? (hash-ref (car ds) "type" #f) "stage-portal"))
         #t]
        [else (loop (cdr ds))])))
  (or has-teleport?
      (memq verb '(help inventory search))
      (and (eq? verb 'travel) (not (action-direct act)))
      (and (eq? verb 'look) (if (hash-ref payload 'http-route? #f) #t #f))))

(define (finish-with-every-turn initial-state final-state act status messages diffs [meta (hasheq)])
  (define spec (world-state-spec final-state))
  (define et-rules (phase-rules spec 'every-turn))
  (if (or (null? et-rules) (skip-every-turn? act diffs))
      (finalize-ok initial-state final-state status messages diffs meta)
      (let-values ([(et-ok? et-status et-state et-msgs et-diffs _et-matched?)
                    (run-matching-rules et-rules final-state act status messages diffs)])
        (if (not et-ok?)
            (refuse-unchanged initial-state et-status et-msgs act meta)
            (finalize-ok initial-state et-state et-status et-msgs et-diffs meta)))))

(define (extract-saved-target-id act diffs)
  (let loop ([ds diffs] [fallback #f])
    (cond
      [(null? ds) (or fallback (action-direct act))]
      [else
       (define d (car ds))
       (define dtype (and (hash? d) (hash-ref d "type" #f)))
       (define did (and (hash? d) (hash-ref d "id" #f)))
       (cond
         [(and (equal? dtype "create") (string? did) (not (string=? did "")))
          (string->symbol did)]
         [(and (not fallback) (equal? dtype "update") (string? did) (not (string=? did "")))
          (loop (cdr ds) (string->symbol did))]
         [else (loop (cdr ds) fallback)])])))

(define (run-after-save-rules state act status messages diffs)
  (define spec (world-state-spec state))
  (define as-rules (phase-rules spec 'after-save))
  (if (or (null? as-rules)
          (not (memq (action-verb act) '(create update))))
      (values #t status state messages diffs)
      (let* ([target-id (extract-saved-target-id act diffs)]
             [save-act (action 'save target-id (action-indirect act) (action-payload act))])
        (define-values (as-ok? as-status as-state as-msgs as-diffs _as-matched?)
          (run-matching-rules as-rules state save-act status messages diffs))
        (values as-ok? as-status as-state as-msgs as-diffs))))

(define (strip-internal-route-key act)
  (define p (normalize-payload (action-payload act)))
  (if (hash-has-key? p 'request-path)
      (action (action-verb act)
              (action-direct act)
              (action-indirect act)
              (hash-remove p 'request-path))
      act))

(define (execute-action state act)
  (define spec (world-state-spec state))
  (define co-act (strip-internal-route-key act))
  ;; Phase 1: Before
  (define-values (b-ok? b-status b-state b-msgs b-diffs _b-matched?)
    (run-matching-rules (phase-rules spec 'before) state act 200 '() '()))
  (if (not b-ok?)
      (refuse-unchanged state b-status b-msgs act)
      ;; Phase 2: Check
      (let-values ([(c-ok? c-status c-state c-msgs c-diffs _c-matched?)
                    (run-matching-rules (phase-rules spec 'check) b-state act b-status b-msgs b-diffs)])
        (if (not c-ok?)
            (refuse-unchanged state c-status c-msgs act)
            ;; Phase 3: Instead
            (let ([instead-rule (find-first-matching-rule (phase-rules spec 'instead) c-state act)])
              (if instead-rule
                  (let-values ([(i-ok? i-status i-state i-msgs i-diffs)
                                (apply-effect c-state act (rule-def-effect instead-rule) c-status c-msgs c-diffs)])
                    (if (not i-ok?)
                        (refuse-unchanged state i-status i-msgs act)
                        (finish-with-every-turn state i-state act i-status i-msgs i-diffs)))
                  ;; Phase 4: Carry out
                  (let-values ([(co-ok? co-status co-state co-msgs co-diffs co-matched?)
                                (run-matching-rules (phase-rules spec 'carry-out) c-state co-act c-status c-msgs c-diffs)])
                    (cond
                      [(not co-ok?)
                       (refuse-unchanged state co-status co-msgs act)]
                      [co-matched?
                       (define has-update-diff?
                         (let loop ([ds co-diffs])
                           (cond
                             [(null? ds) #f]
                             [(equal? (hash-ref (car ds) "type" #f) "update") #t]
                             [else (loop (cdr ds))])))
                       (define-values (eff-ok? eff-status eff-state eff-msgs eff-diffs eff-meta)
                         (if (and (eq? (action-verb act) 'update) (not has-update-diff?))
                             (let ([upd-res (default-carry-out co-state co-act room-lock-status search-hit-auth-status)])
                               (if (action-result-ok? upd-res)
                                   (values #t
                                           (action-result-status upd-res)
                                           (action-result-state upd-res)
                                           (append (action-result-messages upd-res) co-msgs)
                                           (append co-diffs (action-result-diffs upd-res))
                                           (action-result-meta upd-res))
                                   (values #f
                                           (action-result-status upd-res)
                                           co-state
                                           (action-result-messages upd-res)
                                           '()
                                           (action-result-meta upd-res))))
                             (values #t co-status co-state co-msgs co-diffs (hasheq))))
                       (if (not eff-ok?)
                           (refuse-unchanged state eff-status eff-msgs act eff-meta)
                           (let-values ([(as-ok? as-status as-state as-msgs as-diffs)
                                         (run-after-save-rules eff-state act eff-status eff-msgs eff-diffs)])
                             (if (not as-ok?)
                                 (refuse-unchanged state as-status as-msgs act eff-meta)
                                 ;; Phase 5: Report (after custom carry-out)
                                 (let-values ([(r-ok? r-status r-state r-msgs r-diffs _r-matched?)
                                               (run-matching-rules (phase-rules spec 'report)
                                                                   as-state act as-status as-msgs as-diffs)])
                                   (if (not r-ok?)
                                       (refuse-unchanged state r-status r-msgs act eff-meta)
                                       (finish-with-every-turn state r-state act r-status r-msgs r-diffs eff-meta))))))]
                      [else
                       (let* ([def-res (default-carry-out c-state co-act room-lock-status search-hit-auth-status)]
                              [def-meta (action-result-meta def-res)]
                              [hint-act (or (hash-ref def-meta 'blocking-act #f) act)]
                              [clean-meta (if (hash-has-key? def-meta 'blocking-act)
                                              (hash-remove def-meta 'blocking-act)
                                              def-meta)])
                         (if (not (action-result-ok? def-res))
                             (refuse-unchanged state
                                               (action-result-status def-res)
                                               (append c-msgs (action-result-messages def-res))
                                               hint-act
                                               clean-meta)
                             (let-values ([(as-ok? as-status as-state as-msgs as-diffs)
                                           (run-after-save-rules (action-result-state def-res)
                                                                 act
                                                                 (action-result-status def-res)
                                                                 (append c-msgs (action-result-messages def-res))
                                                                 (append c-diffs (action-result-diffs def-res)))])
                               (if (not as-ok?)
                                   (refuse-unchanged state as-status as-msgs act clean-meta)
                                   (let-values ([(r-ok? r-status r-state r-msgs r-diffs _r-matched?)
                                                 (run-matching-rules (phase-rules spec 'report)
                                                                     as-state
                                                                     act
                                                                     as-status
                                                                     as-msgs
                                                                     as-diffs)])
                                     (if (not r-ok?)
                                         (refuse-unchanged state r-status r-msgs act clean-meta)
                                         (finish-with-every-turn state r-state act r-status r-msgs r-diffs clean-meta)))))))]))))))))

;; ---------------------------------------------------------------------------
;; Teleport Room Arrival (Browser Portal Landing Only)
;; ---------------------------------------------------------------------------

(define (arrive-at-teleport-room state raw-room-id)
  (define spec (world-state-spec state))
  (define room-sym (as-sym raw-room-id))
  (define rdef
    (or (and room-sym (world-room spec room-sym))
        (and (string? raw-room-id)
             (let ([trimmed (str-trim raw-room-id)])
               (and (> (string-length trimmed) 0)
                    (world-find-room-by-route
                     spec
                     (if (char=? (string-ref trimmed 0) #\/)
                         trimmed
                         (string-append "/" trimmed))))))))
  (cond
    [(not rdef)
     (refuse-unchanged state 404
                       (list (string-append "Unknown teleport room: "
                                            (if raw-room-id (format "~a" raw-room-id) ""))))]
    [else
     (define target-room (room-def-id rdef))
     (define already-there? (eq? target-room (world-state-current-room state)))
     (define moved-state
       (if already-there?
           state
           (world-set-current-room state target-room)))
     (define base-msgs (list (format-room-summary moved-state rdef)))
     (define base-diffs
       (if already-there?
           '()
           (list (hash "type" "enter" "room" (symbol->string target-room)))))
     (define report-act (action 'go target-room #f (hasheq)))
     (define-values (r-ok? r-status r-state r-msgs r-diffs _r-matched?)
       (run-matching-rules (phase-rules spec 'report)
                           moved-state
                           report-act
                           200
                           base-msgs
                           base-diffs))
     (if (not r-ok?)
         (refuse-unchanged state r-status r-msgs report-act)
         (finalize-ok state r-state r-status r-msgs r-diffs))]))

;; ---------------------------------------------------------------------------
;; HTTP Route Intent Dispatcher
;; ---------------------------------------------------------------------------

(define (normalize-http-method m)
  (define s (str-downcase (str-trim (if (symbol? m) (symbol->string m) (format "~a" m)))))
  (cond
    [(string=? s "get") 'GET]
    [(string=? s "post") 'POST]
    [(string=? s "put") 'PUT]
    [(string=? s "patch") 'PATCH]
    [(string=? s "delete") 'DELETE]
    [else 'OTHER]))

(define (split-http-path path)
  (define clean-path (car (str-split-char (str-trim path) #\?)))
  (define raw-parts (str-split-char clean-path #\/))
  (let loop ([ps raw-parts] [acc '()])
    (cond
      [(null? ps) (reverse acc)]
      [(string=? (car ps) "") (loop (cdr ps) acc)]
      [else (loop (cdr ps) (cons (car ps) acc))])))

(define (resolve-room-segment spec seg)
  (or (world-find-room-by-route spec (string-append "/" seg))
      (world-room spec (as-sym seg))))

(define (resolve-kind-segment spec seg)
  (define raw-sym (as-sym seg))
  (define sing-sym (and raw-sym (singularize-kind-token raw-sym)))
  (cond
    [(and sing-sym (world-kind-def spec sing-sym)) sing-sym]
    [(and raw-sym (world-kind-def spec raw-sym)) raw-sym]
    [else #f]))

(define (has-verb-rule-for-kind? spec verb kind-sym)
  (let loop ([rs (world-spec-rules spec)])
    (cond
      [(null? rs) #f]
      [else
       (define r (car rs))
       (define ts (rule-def-target-spec r))
       (define matches-kind?
         (or (eq? ts kind-sym)
             (and (pair? ts)
                  (eq? (car ts) 'kind)
                  (world-kind-is-a? spec kind-sym (as-sym (cadr ts))))))
       (if (and (eq? (rule-def-verb r) verb) matches-kind?)
           #t
           (loop (cdr rs)))])))

(define (pick-post-verb spec kind-sym)
  (cond
    [(and (has-verb-rule-for-kind? spec 'order kind-sym)
          (not (has-verb-rule-for-kind? spec 'create kind-sym)))
     'order]
    [else 'create]))

(define (combine-http-result original-state enter-res inner-res)
  (if (not (action-result-ok? inner-res))
      (refuse-unchanged original-state
                        (action-result-status inner-res)
                        (action-result-messages inner-res)
                        #f
                        (action-result-meta inner-res))
      (let ([combined-diffs (append (action-result-diffs enter-res)
                                    (action-result-diffs inner-res))])
        (action-result #t
                       (action-result-status inner-res)
                       (action-result-state inner-res)
                       (action-result-messages inner-res)
                       combined-diffs
                       (action-result-scene inner-res)
                       (action-result-meta inner-res)))))

(define (dispatch-http-intent state method path [payload (hasheq)])
  (define spec (world-state-spec state))
  (define norm-method (normalize-http-method method))
  (define segments (split-http-path path))
  (define base-payload
    (hash-set (hash-set (normalize-payload payload) 'http-route? #t)
              'request-path path))
  (cond
    [(or (null? segments) (> (length segments) 3))
     (refuse-unchanged state 404 (list (string-append "Route not found: " path)))]
    [else
     (define rdef (resolve-room-segment spec (car segments)))
     (if (not rdef)
         (refuse-unchanged state 404 (list (string-append "Unknown room route: /" (car segments))))
         (let* ([room-id (room-def-id rdef)]
                [enter-res (execute-action state (action 'go room-id #f base-payload))])
           (if (not (action-result-ok? enter-res))
               enter-res
               (let ([entered-state (action-result-state enter-res)]
                     [seg-count (length segments)])
                 (cond
                   [(= seg-count 1)
                    (if (eq? norm-method 'GET)
                        (combine-http-result
                         state
                         enter-res
                         (execute-action entered-state (action 'look #f #f base-payload)))
                        (refuse-unchanged state 405 (list "Method not allowed for room route.")))]
                   [else
                    (define kind-sym (resolve-kind-segment spec (cadr segments)))
                    (if (not kind-sym)
                        (refuse-unchanged state 404 (list (string-append "Unknown resource kind: " (cadr segments))))
                        (let ([kind-payload (hash-set base-payload 'expected-kind kind-sym)])
                          (cond
                            [(= seg-count 2)
                             (cond
                               [(eq? norm-method 'GET)
                                (combine-http-result
                                 state enter-res
                                 (execute-action entered-state (action 'look kind-sym #f kind-payload)))]
                               [(eq? norm-method 'POST)
                                (let ([post-verb (pick-post-verb spec kind-sym)])
                                  (combine-http-result
                                   state enter-res
                                   (execute-action entered-state (action post-verb kind-sym #f base-payload))))]
                               [else
                                (refuse-unchanged state 405 (list "Method not allowed for collection route."))])]
                            [else
                             (define id-seg (caddr segments))
                             (define exact-sym (string->symbol id-seg))
                             (define target-id
                               (if (world-get-thing entered-state exact-sym)
                                   exact-sym
                                   (as-sym id-seg)))
                             (cond
                               [(eq? norm-method 'GET)
                                (combine-http-result
                                 state enter-res
                                 (execute-action entered-state (action 'examine target-id #f kind-payload)))]
                               [(or (eq? norm-method 'PUT) (eq? norm-method 'PATCH))
                                (combine-http-result
                                 state enter-res
                                 (execute-action entered-state (action 'update target-id #f kind-payload)))]
                               [(eq? norm-method 'DELETE)
                                (combine-http-result
                                 state enter-res
                                 (execute-action entered-state (action 'delete target-id #f kind-payload)))]
                               [else
                                (refuse-unchanged state 405 (list "Method not allowed for item route."))])])))])))))]))
