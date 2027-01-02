#lang racket/base

;; Portable Seaside halted-session Ticket IR, PII/secret redaction,
;; Tier 1 sandboxed declarative evaluation, deterministic replay,
;; and unified Git patch + rackunit regression test generation (ADR 0038).
;;
;; Strictly #lang racket/base: ZERO racket/control, continuations, ffi/unsafe,
;; threads, db, racket/web-server, or regexp. Safe on both Racket CS and RacketScript.

(require "world.rkt"
         "lsl-compiler.rkt"
         "actions.rkt"
         "rulebooks.rkt"
         "parser.rkt"
         "tal-metal.rkt")

(provide
 (struct-out execution-ticket)
 make-execution-ticket
 valid-ticket-statuses
 redact-ticket-value
 execution-ticket->jsexpr
 jsexpr->execution-ticket
 eval-lsl-in-ticket
 replay-ticket-with-source
 generate-ticket-patch-and-test)

;; ---------------------------------------------------------------------------
;; Ticket IR Struct & Constructor
;; ---------------------------------------------------------------------------

(define valid-ticket-statuses
  '("halted" "inspecting" "patched" "resumed" "closed"))

(struct execution-ticket
  (ticket-id
   site-id
   session-id
   route
   action-tuple
   world-state-snapshot
   rule-trace
   error-message
   status
   created-at)
  #:transparent)

(define (make-execution-ticket
         #:ticket-id ticket-id
         #:site-id site-id
         #:session-id session-id
         #:route route
         #:action-tuple action-tuple
         #:world-state-snapshot world-state-snapshot
         #:rule-trace rule-trace
         #:error-message error-message
         #:status [status "halted"]
         #:created-at [created-at ""])
  (define status-str (if (symbol? status) (symbol->string status) status))
  (unless (and (string? status-str) (member status-str valid-ticket-statuses))
    (error 'make-execution-ticket
           "Invalid ticket status ~a (expected one of: halted, inspecting, patched, resumed, closed)"
           status))
  (execution-ticket ticket-id
                    site-id
                    session-id
                    route
                    action-tuple
                    world-state-snapshot
                    rule-trace
                    error-message
                    status-str
                    created-at))

;; ---------------------------------------------------------------------------
;; Small Portable Character & Collection Helpers (No regexp, No hash-eq?)
;; ---------------------------------------------------------------------------

(define (ascii-alpha? ch)
  (define c (char->integer ch))
  (or (and (>= c 65) (<= c 90))
      (and (>= c 97) (<= c 122))))

(define (ascii-digit? ch)
  (define c (char->integer ch))
  (and (>= c 48) (<= c 57)))

(define (ascii-alnum? ch)
  (or (ascii-alpha? ch) (ascii-digit? ch)))

(define (ident-boundary-char? ch)
  (or (ascii-alnum? ch)
      (char=? ch #\_)
      (char=? ch #\-)))

(define (bearer-token-char? ch)
  (or (ascii-alnum? ch)
      (char=? ch #\.)
      (char=? ch #\_)
      (char=? ch #\~)
      (char=? ch #\+)
      (char=? ch #\/)
      (char=? ch #\=)
      (char=? ch #\-)))

(define (sk-key-char? ch)
  (or (ascii-alnum? ch)
      (char=? ch #\_)
      (char=? ch #\-)))

(define (char-ci=? a b)
  (char=? (char-downcase a) (char-downcase b)))

(define (match-ci-at? s idx needle)
  (define slen (string-length s))
  (define nlen (string-length needle))
  (and (<= (+ idx nlen) slen)
       (let loop ([k 0])
         (cond
           [(>= k nlen) #t]
           [(char-ci=? (string-ref s (+ idx k)) (string-ref needle k))
            (loop (+ k 1))]
           [else #f]))))

(define (str-suffix? s suffix)
  (define slen (string-length s))
  (define plen (string-length suffix))
  (and (>= slen plen)
       (string=? (substring s (- slen plen) slen) suffix)))

(define (replace-char ch target repl)
  (if (char=? ch target) repl ch))

(define (normalize-key-name k)
  (define raw
    (cond
      [(symbol? k) (symbol->string k)]
      [(string? k) k]
      [else (format "~a" k)]))
  (define lower (str-downcase raw))
  (define len (string-length lower))
  (define chars '())
  (define i 0)
  (run-iterative
   (lambda () (< i len))
   (lambda ()
     (let inner ([m 0])
       (when (and (< m 32) (< i len))
         (set! chars (cons (replace-char (string-ref lower i) #\_ #\-) chars))
         (set! i (+ i 1))
         (inner (+ m 1))))))
  (list->string (safe-reverse chars)))

(define (any->string v)
  (cond
    [(string? v) v]
    [(symbol? v) (symbol->string v)]
    [(number? v) (number->string v)]
    [(boolean? v) (if v "true" "false")]
    [(not v) ""]
    [else (format "~a" v)]))

(define (key->sym k)
  (cond
    [(symbol? k) k]
    [(string? k) (string->symbol k)]
    [else (string->symbol (format "~a" k))]))

(define (hash-flex-ref h keys default)
  (cond
    [(not (hash? h)) default]
    [else
     (let loop ([ks keys])
       (cond
         [(null? ks) default]
         [(hash-has-key? h (car ks)) (hash-ref h (car ks))]
         [else (loop (cdr ks))]))]))

(define (all-keys-symbols? pairs)
  (let loop ([ps pairs])
    (cond
      [(null? ps) #t]
      [(symbol? (caar ps)) (loop (cdr ps))]
      [else #f])))

;; ---------------------------------------------------------------------------
;; PII & Secret Redaction
;; ---------------------------------------------------------------------------

(define REDACTED-VALUE "[REDACTED]")

(define sensitive-ticket-keys
  '("password"
    "token"
    "secret"
    "apikey"
    "api-key"
    "authorization"
    "cookie"
    "set-cookie"
    "email"
    "ssn"
    "private-key"
    "access-token"
    "refresh-token"
    "client-secret"
    "session-token"
    "x-api-key"))

(define sensitive-ticket-key-suffixes
  '("-password"
    "-token"
    "-secret"
    "-apikey"
    "-api-key"
    "-authorization"
    "-cookie"
    "-email"
    "-ssn"
    "-private-key"))

(define (sensitive-key? k)
  (define norm (normalize-key-name k))
  (if (or (member norm sensitive-ticket-keys)
          (safe-ormap (lambda (sfx) (str-suffix? norm sfx))
                      sensitive-ticket-key-suffixes))
      #t
      #f))

(define (redact-string-secrets s)
  (define len (string-length s))
  (define i 0)
  (define seg-start 0)
  (define chunks '())
  (define (flush-up-to! pos)
    (when (> pos seg-start)
      (set! chunks (cons (substring s seg-start pos) chunks))))
  (run-iterative
   (lambda () (< i len))
   (lambda ()
     (let inner ([k 0])
       (when (and (< k 32) (< i len))
         (define at-boundary?
           (or (= i 0)
               (not (ascii-alnum? (string-ref s (- i 1))))))
         (cond
           ;; Bearer <token>
           [(and at-boundary? (match-ci-at? s i "bearer"))
            (define ws-start (+ i 6))
            (define ws-end
              (let loop ([j ws-start])
                (if (and (< j len) (char-whitespace? (string-ref s j)))
                    (loop (+ j 1))
                    j)))
            (define tok-end
              (let loop ([j ws-end])
                (if (and (< j len) (bearer-token-char? (string-ref s j)))
                    (loop (+ j 1))
                    j)))
            (if (and (> ws-end ws-start) (> tok-end ws-end))
                (begin
                  (flush-up-to! i)
                  (set! chunks (cons REDACTED-VALUE (cons (substring s i ws-end) chunks)))
                  (set! i tok-end)
                  (set! seg-start tok-end))
                (begin
                  (set! i (+ i 1))
                  (inner (+ k 1))))]
           ;; sk-<key> (at least 4 key chars after sk-)
           [(and at-boundary? (match-ci-at? s i "sk-"))
            (define key-start (+ i 3))
            (define key-end
              (let loop ([j key-start])
                (if (and (< j len) (sk-key-char? (string-ref s j)))
                    (loop (+ j 1))
                    j)))
            (if (>= (- key-end key-start) 4)
                (begin
                  (flush-up-to! i)
                  (set! chunks (cons REDACTED-VALUE chunks))
                  (set! i key-end)
                  (set! seg-start key-end))
                (begin
                  (set! i (+ i 1))
                  (inner (+ k 1))))]
           [else
            (set! i (+ i 1))
            (inner (+ k 1))])))))
  (flush-up-to! len)
  (if (null? chunks)
      s
      (safe-string-append (safe-reverse chunks))))

(define (redact-ticket-value v)
  (cond
    [(string? v) (redact-string-secrets v)]
    [(hash? v)
     (define ps (hash-map v cons))
     (define base (if (all-keys-symbols? ps) (hasheq) (hash)))
     (define acc base)
     (define cur ps)
     (run-iterative
      (lambda () (pair? cur))
      (lambda ()
        (let inner ([k 0])
          (when (and (< k 32) (pair? cur))
            (define pair (car cur))
            (define key (car pair))
            (define val (cdr pair))
            (set! cur (cdr cur))
            (set! acc
                  (hash-set acc
                            key
                            (if (sensitive-key? key)
                                REDACTED-VALUE
                                (redact-ticket-value val))))
            (inner (+ k 1))))))
     acc]
    [(list? v) (safe-map redact-ticket-value v)]
    [(pair? v) (cons (redact-ticket-value (car v)) (redact-ticket-value (cdr v)))]
    [(vector? v) (list->vector (safe-map redact-ticket-value (vector->list v)))]
    [else v]))

;; ---------------------------------------------------------------------------
;; JSON Serialization & Lossless Round-Trip
;; ---------------------------------------------------------------------------

(define (ticket-val->jsexpr v)
  (cond
    [(eq? v 'null) 'null]
    [(boolean? v) v]
    [(number? v) v]
    [(string? v) v]
    [(symbol? v) (symbol->string v)]
    [(hash? v)
     (define ps (hash-map v cons))
     (define acc (hasheq))
     (define cur ps)
     (run-iterative
      (lambda () (pair? cur))
      (lambda ()
        (let inner ([k 0])
          (when (and (< k 32) (pair? cur))
            (define pair (car cur))
            (set! cur (cdr cur))
            (set! acc (hash-set acc (key->sym (car pair)) (ticket-val->jsexpr (cdr pair))))
            (inner (+ k 1))))))
     acc]
    [(list? v) (safe-map ticket-val->jsexpr v)]
    [(pair? v) (list (ticket-val->jsexpr (car v)) (ticket-val->jsexpr (cdr v)))]
    [(vector? v) (safe-map ticket-val->jsexpr (vector->list v))]
    [else (format "~a" v)]))

(define (execution-ticket->jsexpr t #:redact? [redact? #t])
  (define (prep v)
    (ticket-val->jsexpr (if redact? (redact-ticket-value v) v)))
  (hasheq 'ticketId (prep (execution-ticket-ticket-id t))
          'siteId (prep (execution-ticket-site-id t))
          'sessionId (prep (execution-ticket-session-id t))
          'route (prep (execution-ticket-route t))
          'actionTuple (prep (execution-ticket-action-tuple t))
          'worldStateSnapshot (prep (execution-ticket-world-state-snapshot t))
          'ruleTrace (prep (execution-ticket-rule-trace t))
          'errorMessage (prep (execution-ticket-error-message t))
          'status (execution-ticket-status t)
          'createdAt (prep (execution-ticket-created-at t))))

(define (jsexpr->execution-ticket h)
  (unless (hash? h)
    (error 'jsexpr->execution-ticket "Expected hash jsexpr for execution ticket."))
  (make-execution-ticket
   #:ticket-id (hash-flex-ref h '(ticketId "ticketId" ticket-id "ticket-id" ticket_id "ticket_id") "")
   #:site-id (hash-flex-ref h '(siteId "siteId" site-id "site-id" site_id "site_id") "")
   #:session-id (hash-flex-ref h '(sessionId "sessionId" session-id "session-id" session_id "session_id") "")
   #:route (hash-flex-ref h '(route "route") "")
   #:action-tuple (hash-flex-ref h '(actionTuple "actionTuple" action-tuple "action-tuple" action_tuple "action_tuple") #f)
   #:world-state-snapshot (hash-flex-ref h '(worldStateSnapshot "worldStateSnapshot" world-state-snapshot "world-state-snapshot" world_state_snapshot "world_state_snapshot") (hasheq))
   #:rule-trace (hash-flex-ref h '(ruleTrace "ruleTrace" rule-trace "rule-trace" rule_trace "rule_trace") '())
   #:error-message (hash-flex-ref h '(errorMessage "errorMessage" error-message "error-message" error_message "error_message") "")
   #:status (hash-flex-ref h '(status "status") "halted")
   #:created-at (hash-flex-ref h '(createdAt "createdAt" created-at "created-at" created_at "created_at") "")))

;; ---------------------------------------------------------------------------
;; Snapshot & Action Helpers (Pure Functional, Never Mutating Inputs)
;; ---------------------------------------------------------------------------

(define (hash->string-keyed h)
  (define ps (hash-map h cons))
  (define acc (hash))
  (define cur ps)
  (run-iterative
   (lambda () (pair? cur))
   (lambda ()
     (let inner ([k 0])
       (when (and (< k 32) (pair? cur))
         (define pair (car cur))
         (define ks (if (symbol? (car pair)) (symbol->string (car pair)) (format "~a" (car pair))))
         (set! cur (cdr cur))
         (set! acc (hash-set acc ks (cdr pair)))
         (inner (+ k 1))))))
  acc)

(define (normalize-snapshot-flags snap)
  (define raw (and (hash? snap) (hash-flex-ref snap '(flags "flags") #f)))
  (cond
    [(not (hash? raw)) (hasheq)]
    [else
     (define clean
       (hash-remove (hash-remove raw '__revisions) "__revisions"))
     (define clean2
       (hash-remove (hash-remove clean '__rng) "__rng"))
     (define ps (hash-map clean2 cons))
     (define acc (hasheq))
     (define cur ps)
     (run-iterative
      (lambda () (pair? cur))
      (lambda ()
        (let inner ([k 0])
          (when (and (< k 32) (pair? cur))
            (define pair (car cur))
            (set! cur (cdr cur))
            (set! acc (hash-set acc (key->sym (car pair)) (cdr pair)))
            (inner (+ k 1))))))
     acc]))

(define (snapshot->room-sym snap)
  (define raw
    (and (hash? snap)
         (hash-flex-ref snap '(currentRoom "currentRoom" current-room "current-room" room "room") #f)))
  (cond
    [(not raw) #f]
    [(symbol? raw) raw]
    [(string? raw)
     (define t (str-trim raw))
     (if (string=? t "") #f (string->symbol t))]
    [else #f]))

(define (snapshot->inventory-list snap state)
  (cond
    [(world-state? state)
     (safe-map (lambda (t)
                 (hasheq 'id (symbol->string (thing-inst-id t))
                         'name (thing-inst-name t)
                         'kind (symbol->string (thing-inst-kind t))))
               (sort-things-by-id (world-inventory state)))]
    [(hash? snap)
     (define inv (hash-flex-ref snap '(inventory "inventory") #f))
     (cond
       [(list? inv) inv]
       [else
        (define ts (hash-flex-ref snap '(things "things") '()))
        (if (list? ts)
            (safe-filter
             (lambda (item)
               (and (hash? item)
                    (let ([owner (hash-flex-ref item '(ownerId "ownerId" owner-id "owner-id") #f)])
                      (or (eq? owner 'player) (equal? owner "player")))))
             ts)
            '())])]
    [else '()]))

(define (normalize-data-for-world-state snap)
  (define base (hash->string-keyed snap))
  (define raw-things (hash-ref base "things" #f))
  (define norm-things
    (if (list? raw-things)
        (safe-map (lambda (item)
                    (if (hash? item)
                        (let* ([sh (hash->string-keyed item)]
                               [props (hash-ref sh "properties" #f)]
                               [nprops (if (hash? props) (hash->string-keyed props) (hash))])
                          (hash-set sh "properties" nprops))
                        item))
                  raw-things)
        #f))
  (define raw-flags (hash-ref base "flags" #f))
  (define norm-flags (if (hash? raw-flags) (hash->string-keyed raw-flags) (hash)))
  (define raw-rels (hash-ref base "relations" #f))
  (define norm-rels (if (hash? raw-rels) (hash->string-keyed raw-rels) (hash)))
  (define step1 (hash-set base "flags" norm-flags))
  (define step2 (hash-set step1 "relations" norm-rels))
  (if norm-things (hash-set step2 "things" norm-things) step2))

(define (apply-snapshot-to-state spec base-state snap [route #f])
  (define state0
    (cond
      [(not (hash? snap)) base-state]
      [(and (list? (hash-flex-ref snap '(things "things") #f))
            (hash-flex-ref snap '(currentRoom "currentRoom") #f))
       (with-handlers ([exn:fail? (lambda (_e) base-state)])
         (define loaded (data->world-state spec (normalize-data-for-world-state snap)))
         (if (world-room spec (world-state-current-room loaded))
             loaded
             (world-set-current-room loaded (world-state-current-room base-state))))]
      [else
       (define snap-room (snapshot->room-sym snap))
       (define with-room
         (if (and snap-room (world-room spec snap-room))
             (world-set-current-room base-state snap-room)
             (let ([norm-room (and snap-room (normalize-id snap-room))])
               (if (and norm-room (world-room spec norm-room))
                   (world-set-current-room base-state norm-room)
                   base-state))))
       (define flags-h (normalize-snapshot-flags snap))
       (define ps (hash-map flags-h cons))
       (define cur-state with-room)
       (define cur ps)
       (run-iterative
        (lambda () (pair? cur))
        (lambda ()
          (let inner ([k 0])
            (when (and (< k 32) (pair? cur))
              (define pair (car cur))
              (set! cur (cdr cur))
              (set! cur-state (world-set-flag cur-state (car pair) (cdr pair)))
              (inner (+ k 1))))))
       cur-state]))
  (define snap-room (snapshot->room-sym snap))
  (if (and (not (and snap-room
                     (or (world-room spec snap-room)
                         (world-room spec (normalize-id snap-room)))))
           (string? route)
           (not (string=? (str-trim route) "")))
      (let ([rdef (world-find-room-by-route spec (str-trim route))])
        (if rdef
            (world-set-current-room state0 (room-def-id rdef))
            state0))
      state0))

(define (resolve-ticket-action state raw-act)
  (cond
    [(action? raw-act) (values raw-act #f)]
    [(string? raw-act)
     (define trimmed (str-trim raw-act))
     (if (string=? trimmed "")
         (values (action 'look #f #f (hasheq)) #f)
         (let ([pres (parse-command state trimmed)])
           (cond
             [(parse-ok? pres) (values (parse-ok-action pres) #f)]
             [(parse-ambiguous? pres) (values #f (parse-ambiguous-prompt pres))]
             [(parse-error? pres) (values #f (parse-error-message pres))]
             [else (values #f "Failed to parse ticket command.")])))]
    [(or (not raw-act) (eq? raw-act 'null))
     (values (action 'look #f #f (hasheq)) #f)]
    [(hash? raw-act)
     (define verb-raw (hash-flex-ref raw-act '(verb "verb") #f))
     (define verb-sym (as-sym verb-raw))
     (if (not verb-sym)
         (values #f "Ticket action-tuple hash missing valid verb.")
         (let* ([direct-raw (hash-flex-ref raw-act '(direct "direct") #f)]
                [indirect-raw (hash-flex-ref raw-act '(indirect "indirect") #f)]
                [payload-raw (hash-flex-ref raw-act '(payload "payload") (hasheq))]
                [direct (if (eq? direct-raw 'null) #f direct-raw)]
                [indirect (if (eq? indirect-raw 'null) #f indirect-raw)]
                [payload (if (hash? payload-raw) payload-raw (hasheq))])
           (values (action verb-sym direct indirect payload) #f)))]
    [(and (list? raw-act) (pair? raw-act))
     (define verb-sym (as-sym (car raw-act)))
     (if (not verb-sym)
         (values #f "Ticket action-tuple list missing valid verb.")
         (let* ([len (safe-length raw-act)]
                [direct-raw (if (>= len 2) (list-ref raw-act 1) #f)]
                [indirect-raw (if (>= len 3) (list-ref raw-act 2) #f)]
                [payload-raw (if (>= len 4) (list-ref raw-act 3) (hasheq))]
                [direct (if (eq? direct-raw 'null) #f direct-raw)]
                [indirect (if (eq? indirect-raw 'null) #f indirect-raw)]
                [payload (if (hash? payload-raw) payload-raw (hasheq))])
           (values (action verb-sym direct indirect payload) #f)))]
    [else
     (values #f "Invalid action-tuple format in ticket.")]))

;; ---------------------------------------------------------------------------
;; Tier 1 Sandbox Guard (Host-Escape Rejection)
;; ---------------------------------------------------------------------------

(define unsafe-substring-patterns
  '("ffi/unsafe"
    "<script"
    "javascript:"
    "python:"
    "js:"
    "nocall:"
    "drop table"
    "alter table"
    "truncate table"
    "create table"
    "drop database"
    "drop view"
    "delete from"
    "insert into"
    "grant all"
    "revoke all"))

(define unsafe-keyword-patterns
  '("system"
    "eval"
    "require"
    "subprocess"
    "dynamic-require"
    "open-input-file"
    "open-output-file"
    "delete-file"
    "namespace-attach"))

(define (contains-ident-keyword? lower kw)
  (define slen (string-length lower))
  (define klen (string-length kw))
  (define pos 0)
  (define hit? #f)
  (run-iterative
   (lambda () (and (not hit?) (<= (+ pos klen) slen)))
   (lambda ()
     (define found (bounded-find-substr lower kw pos slen))
     (cond
       [(not found)
        (set! pos slen)]
       [else
        (define before-ok?
          (or (= found 0)
              (not (ident-boundary-char? (string-ref lower (- found 1))))))
        (define end-idx (+ found klen))
        (define after-ok?
          (or (>= end-idx slen)
              (not (ident-boundary-char? (string-ref lower end-idx)))))
        (if (and before-ok? after-ok?)
            (set! hit? #t)
            (set! pos (+ found 1)))])))
  hit?)

(define (detect-unsafe-eval-pattern expr-str)
  (define lower (str-downcase expr-str))
  (or (safe-ormap (lambda (pat)
                    (and (str-contains? lower pat) pat))
                  unsafe-substring-patterns)
      (safe-ormap (lambda (kw)
                    (and (contains-ident-keyword? lower kw) kw))
                  unsafe-keyword-patterns)))

;; ---------------------------------------------------------------------------
;; Tier 1 Sandboxed Declarative Evaluation (Strictly Pure core/)
;; ---------------------------------------------------------------------------

(define (format-compile-errors errs)
  (safe-map (lambda (e)
              (string-append "Line "
                             (number->string (lsl-compile-error-line e))
                             ":"
                             (number->string (lsl-compile-error-column e))
                             ": "
                             (lsl-compile-error-message e)))
            errs))

(define (strip-eval-prefix s prefixes)
  (define lower (str-downcase s))
  (let loop ([ps prefixes])
    (cond
      [(null? ps) #f]
      [(str-prefix? lower (car ps))
       (str-trim (substring s (string-length (car ps))))]
      [else (loop (cdr ps))])))

(define (eval-compile-snippet src-str)
  (define trimmed (str-trim src-str))
  (define full-src
    (if (str-prefix? (str-downcase trimmed) "#lang lsl")
        trimmed
        (string-append "#lang lsl\n" trimmed)))
  (define cres (compile-lsl-source full-src))
  (cond
    [(lsl-compile-result-ok? cres)
     (define sp (lsl-compile-result-spec cres))
     (hasheq 'ok #t
             'tier 1
             'result (hasheq 'mode "compile"
                             'compiled? #t
                             'title (world-spec-title sp)
                             'roomCount (safe-length (world-rooms-list sp))
                             'kindCount (safe-length (world-kinds-list sp))
                             'ruleCount (safe-length (world-spec-rules sp))
                             'errors '())
             'error #f)]
    [else
     (define err-strs (format-compile-errors (lsl-compile-result-errors cres)))
     (hasheq 'ok #f
             'tier 1
             'result (hasheq 'mode "compile"
                             'compiled? #f
                             'errors err-strs)
             'error (if (pair? err-strs) (str-join err-strs "; ") "Compilation failed."))]))

(define (eval-command-simulation eval-state cmd-str)
  (cond
    [(not (world-state? eval-state))
     (hasheq 'ok #f
             'tier 1
             'result #f
             'error "No world spec or state available to simulate command.")]
    [else
     (define pres (parse-command eval-state cmd-str))
     (cond
       [(parse-ok? pres)
        (define act (parse-ok-action pres))
        (define res (execute-action eval-state act))
        (define next-state (action-result-state res))
        (define msgs (action-result-messages res))
        (hasheq 'ok (action-result-ok? res)
                'tier 1
                'result (hasheq 'mode "command"
                                'command cmd-str
                                'action (hasheq 'verb (symbol->string (action-verb act))
                                                'direct (ticket-val->jsexpr (action-direct act))
                                                'indirect (ticket-val->jsexpr (action-indirect act)))
                                'status (action-result-status res)
                                'room (symbol->string (world-state-current-room next-state))
                                'messages msgs
                                'diffs (ticket-val->jsexpr (action-result-diffs res)))
                'error (if (action-result-ok? res) #f (str-join msgs " ")))]
       [(parse-ambiguous? pres)
        (hasheq 'ok #f
                'tier 1
                'result (hasheq 'mode "command"
                                'command cmd-str
                                'candidates (parse-ambiguous-candidates pres)
                                'prompt (parse-ambiguous-prompt pres))
                'error (parse-ambiguous-prompt pres))]
       [(parse-error? pres)
        (hasheq 'ok #f
                'tier 1
                'result #f
                'error (parse-error-message pres))]
       [else
        (hasheq 'ok #f
                'tier 1
                'result #f
                'error "Command parsing failed.")])]))

(define (eval-tal-expr tales-expr ctx)
  (with-handlers ([exn:fail? (lambda (e)
                               (hasheq 'ok #f
                                       'tier 1
                                       'result #f
                                       'error (exn-message e)))])
    (define-values (exists? val) (evaluate-tales-with-presence tales-expr ctx))
    (if exists?
        (hasheq 'ok #t
                'tier 1
                'result (ticket-val->jsexpr (if (symbol? val) (symbol->string val) val))
                'error #f)
        (hasheq 'ok #f
                'tier 1
                'result #f
                'error (string-append "TAL expression did not resolve: " tales-expr)))))

(define (looks-like-lsl-snippet? lower)
  (or (str-prefix? lower "#lang lsl")
      (str-prefix? lower "title is ")
      (str-prefix? lower "before ")
      (str-prefix? lower "instead ")
      (str-prefix? lower "carry out ")
      (str-prefix? lower "after save ")
      (str-prefix? lower "report ")
      (and (str-prefix? lower "check ") (str-contains? lower ":"))))

(define (looks-like-tal-expr? lower)
  (or (str-prefix? lower "string:")
      (str-prefix? lower "not:")
      (str-prefix? lower "exists:")
      (str-prefix? lower "path:")
      (and (str-contains? lower "/")
           (not (str-contains? lower " ")))))

(define (eval-lsl-in-ticket ticket expr-str #:spec [spec #f] #:state [state #f])
  (cond
    [(not (string? expr-str))
     (hasheq 'ok #f 'tier 1 'result #f 'error "Expression must be a string.")]
    [else
     (define trimmed (str-trim expr-str))
     (define lower (str-downcase trimmed))
     (cond
       [(string=? trimmed "")
        (hasheq 'ok #f 'tier 1 'result #f 'error "Empty expression.")]
       [(detect-unsafe-eval-pattern trimmed)
        => (lambda (pat)
             (hasheq 'ok #f
                     'tier 1
                     'result #f
                     'error (string-append "Rejected unsafe pattern in Tier 1 sandbox: " pat)))]
       [else
        (define snap (execution-ticket-world-state-snapshot ticket))
        (define eval-state
          (cond
            [(world-state? state) state]
            [(world-spec? spec)
             (apply-snapshot-to-state spec
                                      (make-initial-state spec)
                                      snap
                                      (execution-ticket-route ticket))]
            [else #f]))
        (define room-val
          (cond
            [(world-state? eval-state) (symbol->string (world-state-current-room eval-state))]
            [(snapshot->room-sym snap) => symbol->string]
            [else (execution-ticket-route ticket)]))
        (define flags-val
          (redact-ticket-value
           (if (world-state? eval-state)
               (hash-remove (hash-remove (world-state-flags eval-state) '__revisions) '__rng)
               (normalize-snapshot-flags snap))))
        (define inv-val
          (redact-ticket-value (snapshot->inventory-list snap eval-state)))
        (define ctx
          (hasheq 'ticketId (redact-ticket-value (execution-ticket-ticket-id ticket))
                  'siteId (redact-ticket-value (execution-ticket-site-id ticket))
                  'sessionId (redact-ticket-value (execution-ticket-session-id ticket))
                  'route (redact-ticket-value (execution-ticket-route ticket))
                  'status (execution-ticket-status ticket)
                  'error (redact-ticket-value (execution-ticket-error-message ticket))
                  'errorMessage (redact-ticket-value (execution-ticket-error-message ticket))
                  'room room-val
                  'flags flags-val
                  'inventory inv-val
                  'action (redact-ticket-value (execution-ticket-action-tuple ticket))
                  'trace (redact-ticket-value (execution-ticket-rule-trace ticket))
                  'snapshot (redact-ticket-value snap)))
        (cond
          ;; Direct metadata inspection queries
          [(string=? lower "route")
           (hasheq 'ok #t 'tier 1 'result (ticket-val->jsexpr (hash-ref ctx 'route)) 'error #f)]
          [(string=? lower "status")
           (hasheq 'ok #t 'tier 1 'result (execution-ticket-status ticket) 'error #f)]
          [(or (string=? lower "error")
               (string=? lower "error-message")
               (string=? lower "errormessage"))
           (hasheq 'ok #t 'tier 1 'result (ticket-val->jsexpr (hash-ref ctx 'error)) 'error #f)]
          [(or (string=? lower "ticket-id") (string=? lower "ticketid"))
           (hasheq 'ok #t 'tier 1 'result (ticket-val->jsexpr (hash-ref ctx 'ticketId)) 'error #f)]
          [(or (string=? lower "site-id") (string=? lower "siteid"))
           (hasheq 'ok #t 'tier 1 'result (ticket-val->jsexpr (hash-ref ctx 'siteId)) 'error #f)]
          [(or (string=? lower "session-id") (string=? lower "sessionid"))
           (hasheq 'ok #t 'tier 1 'result (ticket-val->jsexpr (hash-ref ctx 'sessionId)) 'error #f)]
          [(string=? lower "room")
           (hasheq 'ok #t 'tier 1 'result room-val 'error #f)]
          [(string=? lower "flags")
           (hasheq 'ok #t 'tier 1 'result (ticket-val->jsexpr flags-val) 'error #f)]
          [(string=? lower "inventory")
           (hasheq 'ok #t 'tier 1 'result (ticket-val->jsexpr inv-val) 'error #f)]
          [(or (string=? lower "action")
               (string=? lower "action-tuple")
               (string=? lower "actiontuple"))
           (hasheq 'ok #t 'tier 1 'result (ticket-val->jsexpr (hash-ref ctx 'action)) 'error #f)]
          [(or (string=? lower "trace")
               (string=? lower "rule-trace")
               (string=? lower "ruletrace"))
           (hasheq 'ok #t 'tier 1 'result (ticket-val->jsexpr (hash-ref ctx 'trace)) 'error #f)]
          [(string=? lower "snapshot")
           (hasheq 'ok #t 'tier 1 'result (ticket-val->jsexpr (hash-ref ctx 'snapshot)) 'error #f)]
          ;; Explicit compile/check prefix
          [(strip-eval-prefix trimmed '("compile:" "check:"))
           => eval-compile-snippet]
          ;; Explicit TAL prefix
          [(strip-eval-prefix trimmed '("tal:" "tales:"))
           => (lambda (expr) (eval-tal-expr expr ctx))]
          ;; Explicit command simulation prefix
          [(strip-eval-prefix trimmed '("cmd:" "command:" "sim:" "run:"))
           => (lambda (cmd) (eval-command-simulation eval-state cmd))]
          ;; LSL snippet heuristic
          [(looks-like-lsl-snippet? lower)
           (eval-compile-snippet trimmed)]
          ;; TAL expression heuristic
          [(looks-like-tal-expr? lower)
           (eval-tal-expr trimmed ctx)]
          ;; Command simulation when world state/spec is available
          [(world-state? eval-state)
           (eval-command-simulation eval-state trimmed)]
          ;; Fallback TAL lookup against ticket context
          [else
           (eval-tal-expr trimmed ctx)])])]))

;; ---------------------------------------------------------------------------
;; Deterministic Replay With Patched Source
;; ---------------------------------------------------------------------------

(define (replay-ticket-with-source ticket patched-lsl-source)
  (cond
    [(not (string? patched-lsl-source))
     (hasheq 'ok #f
             'compiled? #f
             'actionOk? #f
             'messages '()
             'errors (list "Patched source must be a string."))]
    [else
     (define cres (compile-lsl-source patched-lsl-source))
     (cond
       [(not (lsl-compile-result-ok? cres))
        (hasheq 'ok #f
                'compiled? #f
                'actionOk? #f
                'messages '()
                'errors (format-compile-errors (lsl-compile-result-errors cres)))]
       [else
        (define spec (lsl-compile-result-spec cres))
        (define base-state (make-initial-state spec))
        (define snap-state
          (apply-snapshot-to-state spec
                                   base-state
                                   (execution-ticket-world-state-snapshot ticket)
                                   (execution-ticket-route ticket)))
        (define-values (act act-err)
          (resolve-ticket-action snap-state (execution-ticket-action-tuple ticket)))
        (cond
          [act-err
           (hasheq 'ok #f
                   'compiled? #t
                   'actionOk? #f
                   'messages '()
                   'errors (list act-err))]
          [else
           (with-handlers ([exn:fail? (lambda (e)
                                        (hasheq 'ok #f
                                                'compiled? #t
                                                'actionOk? #f
                                                'messages '()
                                                'errors (list (exn-message e))))])
             (define res (execute-action snap-state act))
             (define ok? (action-result-ok? res))
             (define msgs (action-result-messages res))
             (hasheq 'ok ok?
                     'compiled? #t
                     'actionOk? ok?
                     'messages msgs
                     'errors (if ok? '() msgs)))])])]))

;; ---------------------------------------------------------------------------
;; Pure Unified Git Diff & rackunit Regression Test Generator
;; ---------------------------------------------------------------------------

(define (split-source-lines src)
  (define s (or src ""))
  (define len (string-length s))
  (cond
    [(= len 0) '()]
    [else
     (define raw (str-split-char s #\newline))
     (define cleaned
       (safe-map (lambda (ln)
                   (define l (string-length ln))
                   (if (and (> l 0) (char=? (string-ref ln (- l 1)) #\return))
                       (substring ln 0 (- l 1))
                       ln))
                 raw))
     (if (char=? (string-ref s (- len 1)) #\newline)
         (let ([rev (safe-reverse cleaned)])
           (if (and (pair? rev) (string=? (car rev) ""))
               (safe-reverse (cdr rev))
               cleaned))
         cleaned)]))

(define (compute-diff-ops old-vec new-vec)
  (define m (vector-length old-vec))
  (define n (vector-length new-vec))
  ;; Common prefix & suffix trimming keeps DP small and avoids blowup
  (define pfx
    (let loop ([i 0])
      (if (and (< i m) (< i n) (string=? (vector-ref old-vec i) (vector-ref new-vec i)))
          (loop (+ i 1))
          i)))
  (define sfx
    (let loop ([k 0])
      (if (and (< (+ pfx k) m)
               (< (+ pfx k) n)
               (string=? (vector-ref old-vec (- m 1 k))
                         (vector-ref new-vec (- n 1 k))))
          (loop (+ k 1))
          k)))
  (define mid-m (- m pfx sfx))
  (define mid-n (- n pfx sfx))
  (define pfx-ops
    (let loop ([i 0] [acc '()])
      (if (>= i pfx)
          (safe-reverse acc)
          (loop (+ i 1) (cons (cons 'eq (vector-ref old-vec i)) acc)))))
  (define sfx-ops
    (let loop ([i (- m sfx)] [acc '()])
      (if (>= i m)
          (safe-reverse acc)
          (loop (+ i 1) (cons (cons 'eq (vector-ref old-vec i)) acc)))))
  (define mid-ops
    (cond
      [(and (= mid-m 0) (= mid-n 0)) '()]
      [(<= (* mid-m mid-n) 40000)
       (define stride (+ mid-n 1))
       (define dp (make-vector (* (+ mid-m 1) stride) 0))
       (let row ([i (- mid-m 1)])
         (when (>= i 0)
           (let col ([j (- mid-n 1)])
             (when (>= j 0)
               (define val
                 (if (string=? (vector-ref old-vec (+ pfx i))
                               (vector-ref new-vec (+ pfx j)))
                     (+ 1 (vector-ref dp (+ (* (+ i 1) stride) (+ j 1))))
                     (max (vector-ref dp (+ (* (+ i 1) stride) j))
                          (vector-ref dp (+ (* i stride) (+ j 1))))))
               (vector-set! dp (+ (* i stride) j) val)
               (col (- j 1))))
           (row (- i 1))))
       (define i 0)
       (define j 0)
       (define ops-rev '())
       (run-iterative
        (lambda () (or (< i mid-m) (< j mid-n)))
        (lambda ()
          (cond
            [(and (< i mid-m)
                  (< j mid-n)
                  (string=? (vector-ref old-vec (+ pfx i))
                            (vector-ref new-vec (+ pfx j))))
             (set! ops-rev (cons (cons 'eq (vector-ref old-vec (+ pfx i))) ops-rev))
             (set! i (+ i 1))
             (set! j (+ j 1))]
            [(and (< i mid-m)
                  (or (>= j mid-n)
                      (>= (vector-ref dp (+ (* (+ i 1) stride) j))
                          (vector-ref dp (+ (* i stride) (+ j 1))))))
             (set! ops-rev (cons (cons 'del (vector-ref old-vec (+ pfx i))) ops-rev))
             (set! i (+ i 1))]
            [else
             (set! ops-rev (cons (cons 'add (vector-ref new-vec (+ pfx j))) ops-rev))
             (set! j (+ j 1))])))
       (safe-reverse ops-rev)]
      [else
       (define del-ops
         (let loop ([i 0] [acc '()])
           (if (>= i mid-m)
               (safe-reverse acc)
               (loop (+ i 1) (cons (cons 'del (vector-ref old-vec (+ pfx i))) acc)))))
       (define add-ops
         (let loop ([j 0] [acc '()])
           (if (>= j mid-n)
               (safe-reverse acc)
               (loop (+ j 1) (cons (cons 'add (vector-ref new-vec (+ pfx j))) acc)))))
       (safe-append del-ops add-ops)]))
  (safe-append pfx-ops (safe-append mid-ops sfx-ops)))

(define (op-changed? op)
  (not (eq? (car op) 'eq)))

(define (build-unified-diff target-file old-source new-source)
  (define old-lines (split-source-lines old-source))
  (define new-lines (split-source-lines new-source))
  (define old-vec (list->vector old-lines))
  (define new-vec (list->vector new-lines))
  (define ops (compute-diff-ops old-vec new-vec))
  (define ops-vec (list->vector ops))
  (define total (vector-length ops-vec))
  (define header
    (string-append "--- a/" target-file "\n+++ b/" target-file "\n"))
  (define changed-idxs
    (let loop ([i 0] [acc '()])
      (cond
        [(>= i total) (safe-reverse acc)]
        [(op-changed? (vector-ref ops-vec i))
         (loop (+ i 1) (cons i acc))]
        [else (loop (+ i 1) acc)])))
  (cond
    [(null? changed-idxs) header]
    [else
     (define ctx 3)
     ;; Group nearby change indices into [start . end] hunk ranges
     (define ranges
       (let loop ([cs (cdr changed-idxs)]
                  [cur-s (max 0 (- (car changed-idxs) ctx))]
                  [cur-e (min (- total 1) (+ (car changed-idxs) ctx))]
                  [acc '()])
         (cond
           [(null? cs)
            (safe-reverse (cons (cons cur-s cur-e) acc))]
           [else
            (define next-s (max 0 (- (car cs) ctx)))
            (define next-e (min (- total 1) (+ (car cs) ctx)))
            (if (<= next-s (+ cur-e 1))
                (loop (cdr cs) cur-s (max cur-e next-e) acc)
                (loop (cdr cs) next-s next-e (cons (cons cur-s cur-e) acc)))])))
     ;; Precompute 1-based line numbers before each op
     (define old-pos-vec (make-vector (+ total 1) 1))
     (define new-pos-vec (make-vector (+ total 1) 1))
     (let loop ([i 0] [o 1] [n 1])
       (when (< i total)
         (vector-set! old-pos-vec i o)
         (vector-set! new-pos-vec i n)
         (define tag (car (vector-ref ops-vec i)))
         (loop (+ i 1)
               (if (eq? tag 'add) o (+ o 1))
               (if (eq? tag 'del) n (+ n 1)))))
     (define hunks
       (safe-map
        (lambda (rng)
          (define s (car rng))
          (define e (cdr rng))
          (define old-cnt 0)
          (define new-cnt 0)
          (define lines-rev '())
          (let loop ([i s])
            (when (<= i e)
              (define op (vector-ref ops-vec i))
              (define tag (car op))
              (define text (cdr op))
              (cond
                [(eq? tag 'eq)
                 (set! old-cnt (+ old-cnt 1))
                 (set! new-cnt (+ new-cnt 1))
                 (set! lines-rev (cons (string-append " " text) lines-rev))]
                [(eq? tag 'del)
                 (set! old-cnt (+ old-cnt 1))
                 (set! lines-rev (cons (string-append "-" text) lines-rev))]
                [else
                 (set! new-cnt (+ new-cnt 1))
                 (set! lines-rev (cons (string-append "+" text) lines-rev))])
              (loop (+ i 1))))
          (define raw-o-start (vector-ref old-pos-vec s))
          (define raw-n-start (vector-ref new-pos-vec s))
          (define o-start (if (= old-cnt 0) (max 0 (- raw-o-start 1)) raw-o-start))
          (define n-start (if (= new-cnt 0) (max 0 (- raw-n-start 1)) raw-n-start))
          (define hunk-hdr
            (string-append "@@ -"
                           (number->string o-start) "," (number->string old-cnt)
                           " +"
                           (number->string n-start) "," (number->string new-cnt)
                           " @@"))
          (string-append hunk-hdr "\n" (str-join (safe-reverse lines-rev) "\n") "\n"))
        ranges))
     (safe-string-append (cons header hunks))]))

(define (datum->racket-src v)
  (cond
    [(eq? v #t) "#t"]
    [(eq? v #f) "#f"]
    [(number? v) (number->string v)]
    [(string? v) (format "~s" v)]
    [(symbol? v) (format "'~s" v)]
    [(null? v) "'()"]
    [(list? v)
     (string-append "(list "
                    (str-join (safe-map datum->racket-src v) " ")
                    ")")]
    [(hash? v)
     (define ps (hash-map v cons))
     (define parts
       (safe-map (lambda (pair)
                   (string-append (datum->racket-src (key->sym (car pair)))
                                  " "
                                  (datum->racket-src (cdr pair))))
                 ps))
     (if (null? parts)
         "(hasheq)"
         (string-append "(hasheq " (str-join parts " ") ")"))]
    [else (format "~s" (format "~a" v))]))

(define (generate-ticket-patch-and-test ticket old-source new-source #:target-file [target-file "world.lsl"])
  (define safe-old (redact-string-secrets (if (string? old-source) old-source "")))
  (define safe-new (redact-string-secrets (if (string? new-source) new-source "")))
  (define safe-file (if (and (string? target-file) (not (string=? (str-trim target-file) "")))
                        (str-trim target-file)
                        "world.lsl"))
  (define patch-str (build-unified-diff safe-file safe-old safe-new))
  (define safe-js (execution-ticket->jsexpr ticket #:redact? #t))
  (define tid (any->string (hash-ref safe-js 'ticketId "unknown")))
  (define test-src
    (safe-string-append
     (list
      "#lang racket/base\n\n"
      "(require rackunit\n"
      "         \"../core/tickets.rkt\")\n\n"
      "(test-case " (format "~s" (string-append "regression: ticket " tid)) "\n"
      "  (define ticket\n"
      "    (make-execution-ticket\n"
      "     #:ticket-id " (datum->racket-src (hash-ref safe-js 'ticketId "")) "\n"
      "     #:site-id " (datum->racket-src (hash-ref safe-js 'siteId "")) "\n"
      "     #:session-id " (datum->racket-src (hash-ref safe-js 'sessionId "")) "\n"
      "     #:route " (datum->racket-src (hash-ref safe-js 'route "")) "\n"
      "     #:action-tuple " (datum->racket-src (hash-ref safe-js 'actionTuple #f)) "\n"
      "     #:world-state-snapshot " (datum->racket-src (hash-ref safe-js 'worldStateSnapshot (hasheq))) "\n"
      "     #:rule-trace " (datum->racket-src (hash-ref safe-js 'ruleTrace '())) "\n"
      "     #:error-message " (datum->racket-src (hash-ref safe-js 'errorMessage "")) "\n"
      "     #:status " (datum->racket-src (hash-ref safe-js 'status "halted")) "\n"
      "     #:created-at " (datum->racket-src (hash-ref safe-js 'createdAt "")) "))\n"
      "  (define patched-source " (format "~s" safe-new) ")\n"
      "  (define res (replay-ticket-with-source ticket patched-source))\n"
      "  (check-true (hash-ref res 'compiled?))\n"
      "  (check-true (hash-ref res 'actionOk?))\n"
      "  (check-true (hash-ref res 'ok)))\n")))
  (hasheq 'patch patch-str
          'regressionTest test-src))
