#lang racket/base

(require "world.rkt"
         "actions.rkt")

(provide
 eval-condition
 rule-matches-action?
 execute-action
 dispatch-http-intent)

;; ---------------------------------------------------------------------------
;; Portable Helpers (racket/base + RacketScript safe)
;; ---------------------------------------------------------------------------

(define (json-safe-val v)
  (cond
    [(symbol? v) (symbol->string v)]
    [(list? v) (map json-safe-val v)]
    [else v]))

(define (resolve-action-thing state act)
  (define direct (action-direct act))
  (and direct
       (or (resolve-thing-by-token state direct (world-visible-things state))
           (resolve-thing-by-token state direct (world-things-list state)))))

(define (resolve-go-target state direct)
  (define spec (world-state-spec state))
  (define dir-sym (as-sym direct))
  (and dir-sym
       (or (resolve-exit-target state dir-sym)
           (and (world-room spec dir-sym) dir-sym))))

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
;; Condition Evaluation
;; ---------------------------------------------------------------------------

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
          (equal? (world-flag state k #f) v))]
       [(eq? head 'flag-not)
        (let ([k (as-sym (cadr cond-expr))])
          (not (world-flag state k #f)))]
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
            [(eq? (action-verb act) 'go)
             (let ([go-target (resolve-go-target state (action-direct act))])
               (or (eq? go-target wanted) (eq? direct-sym wanted)))]
            [else
             (or (eq? direct-sym wanted)
                 (and t (eq? (thing-inst-id t) wanted)))]))]
       [(eq? head 'target-is-kind)
        (let* ([wanted-kind (as-sym (cadr cond-expr))]
               [direct-sym (as-sym (action-direct act))]
               [exp-kind (as-sym (hash-ref payload 'expected-kind #f))]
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

;; ---------------------------------------------------------------------------
;; Rule Matching
;; ---------------------------------------------------------------------------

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
                (eq? (action-verb act) 'go))
            (let ([go-target (resolve-go-target state direct)])
              (or (eq? go-target wanted)
                  (eq? direct-sym wanted)))
            (let ([t (resolve-action-thing state act)])
              (or (eq? direct-sym wanted)
                  (and t (eq? (thing-inst-id t) wanted)))))]
       [(eq? tag 'kind)
        (define wanted-kind (as-sym (cadr tspec)))
        (define exp-kind (as-sym (hash-ref payload 'expected-kind #f)))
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
  (define verb-ok?
    (or (eq? rverb '*)
        (eq? rverb 'any)
        (eq? rverb (action-verb act))))
  (and verb-ok?
       (target-spec-matches? state rule act)
       (eval-condition state act (rule-def-condition rule))))

;; ---------------------------------------------------------------------------
;; Effect Execution
;; ---------------------------------------------------------------------------

;; Returns (values ok? status next-state messages diffs)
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
                 (let ([guest (find-active-guest created-state)])
                   (if (not guest)
                       (values #f 422 cur-state
                               (list "No active guest found for relation.")
                               '())
                       (let-values ([(rel-state rel-err)
                                     (world-relate created-state rel-sym (thing-inst-id guest) new-id)])
                         (if (not rel-state)
                             (values #f 422 cur-state (list rel-err) '())
                             (let ([rel-diff
                                    (hash "type" "relate"
                                          "relation" (symbol->string rel-sym)
                                          "from" (symbol->string (thing-inst-id guest))
                                          "to" (symbol->string new-id))])
                               (values #t 201 rel-state
                                       (append messages (list create-msg))
                                       (append diffs (list create-diff rel-diff)))))))))]))]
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

;; ---------------------------------------------------------------------------
;; 5-Phase Rulebook Execution Pipeline
;; ---------------------------------------------------------------------------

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

(define (finalize-ok initial-state final-state status messages diffs)
  (define logged-state
    (if (null? messages)
        final-state
        (world-append-log final-state (str-join messages " "))))
  (action-result #t status logged-state messages diffs (build-scene-data logged-state)))

(define (refuse-unchanged initial-state status messages)
  (action-result #f status initial-state messages '() (build-scene-data initial-state)))

(define (execute-action state act)
  (define spec (world-state-spec state))
  ;; Phase 1: Before
  (define-values (b-ok? b-status b-state b-msgs b-diffs _b-matched?)
    (run-matching-rules (phase-rules spec 'before) state act 200 '() '()))
  (if (not b-ok?)
      (refuse-unchanged state b-status b-msgs)
      ;; Phase 2: Check
      (let-values ([(c-ok? c-status c-state c-msgs c-diffs _c-matched?)
                    (run-matching-rules (phase-rules spec 'check) b-state act b-status b-msgs b-diffs)])
        (if (not c-ok?)
            (refuse-unchanged state c-status c-msgs)
            ;; Phase 3: Instead
            (let ([instead-rule (find-first-matching-rule (phase-rules spec 'instead) c-state act)])
              (if instead-rule
                  (let-values ([(i-ok? i-status i-state i-msgs i-diffs)
                                (apply-effect c-state act (rule-def-effect instead-rule) c-status c-msgs c-diffs)])
                    (if (not i-ok?)
                        (refuse-unchanged state i-status i-msgs)
                        (finalize-ok state i-state i-status i-msgs i-diffs)))
                  ;; Phase 4: Carry out
                  (let-values ([(co-ok? co-status co-state co-msgs co-diffs co-matched?)
                                (run-matching-rules (phase-rules spec 'carry-out) c-state act c-status c-msgs c-diffs)])
                    (cond
                      [(not co-ok?)
                       (refuse-unchanged state co-status co-msgs)]
                      [co-matched?
                       ;; Phase 5: Report (after custom carry-out)
                       (let-values ([(r-ok? r-status r-state r-msgs r-diffs _r-matched?)
                                     (run-matching-rules (phase-rules spec 'report) co-state act co-status co-msgs co-diffs)])
                         (if (not r-ok?)
                             (refuse-unchanged state r-status r-msgs)
                             (finalize-ok state r-state r-status r-msgs r-diffs)))]
                      [else
                       (let ([def-res (default-carry-out c-state act)])
                         (if (not (action-result-ok? def-res))
                             (refuse-unchanged state
                                               (action-result-status def-res)
                                               (append c-msgs (action-result-messages def-res)))
                             (let-values ([(r-ok? r-status r-state r-msgs r-diffs _r-matched?)
                                           (run-matching-rules (phase-rules spec 'report)
                                                               (action-result-state def-res)
                                                               act
                                                               (action-result-status def-res)
                                                               (append c-msgs (action-result-messages def-res))
                                                               (append c-diffs (action-result-diffs def-res)))])
                               (if (not r-ok?)
                                   (refuse-unchanged state r-status r-msgs)
                                   (finalize-ok state r-state r-status r-msgs r-diffs)))))]))))))))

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
                        (action-result-messages inner-res))
      (let ([combined-diffs (append (action-result-diffs enter-res)
                                    (action-result-diffs inner-res))])
        (action-result #t
                       (action-result-status inner-res)
                       (action-result-state inner-res)
                       (action-result-messages inner-res)
                       combined-diffs
                       (action-result-scene inner-res)))))

(define (dispatch-http-intent state method path [payload (hasheq)])
  (define spec (world-state-spec state))
  (define norm-method (normalize-http-method method))
  (define segments (split-http-path path))
  (define base-payload (hash-set (normalize-payload payload) 'http-route? #t))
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
