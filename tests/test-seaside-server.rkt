#lang racket/base

(require json
         net/url
         racket/port
         racket/promise
         racket/string
         rackunit
         web-server/http
         "../adapters/server/seaside.rkt")

;; ---------------------------------------------------------------------------
;; Test Helpers
;; ---------------------------------------------------------------------------

(define (make-test-req method-str path-str [json-body #f] [extra-headers '()])
  (define body-bytes
    (cond
      [(not json-body) #f]
      [(bytes? json-body) json-body]
      [(string? json-body) (string->bytes/utf-8 json-body)]
      [else (jsexpr->bytes json-body)]))
  (define headers
    (append
     (if body-bytes
         (list (make-header #"Content-Type" #"application/json"))
         '())
     extra-headers))
  (make-request (string->bytes/utf-8 method-str)
                (string->url path-str)
                headers
                (delay '())
                body-bytes
                "127.0.0.1"
                8080
                "127.0.0.1"))

(define (resp-body-str resp)
  (define out (open-output-bytes))
  ((response-output resp) out)
  (bytes->string/utf-8 (get-output-bytes out)))

(define (resp-json resp)
  (bytes->jsexpr (string->bytes/utf-8 (resp-body-str resp))))

(define (resp-header resp name-str)
  (define target (string-downcase name-str))
  (for/or ([h (in-list (response-headers resp))])
    (and (string=? (string-downcase (bytes->string/utf-8 (header-field h))) target)
         (bytes->string/utf-8 (header-value h)))))

(define (make-text-resp body [code 200])
  (define b (string->bytes/utf-8 body))
  (response code
            #"OK"
            (current-seconds)
            #"text/plain; charset=utf-8"
            '()
            (lambda (out) (write-bytes b out))))

;; ---------------------------------------------------------------------------
;; Tests
;; ---------------------------------------------------------------------------

(test-case "live continuation pause and direct resume with hotfix value"
  (define reg (make-seaside-registry #:site-id "site-a"))
  (define paused-resp
    (seaside-call-with-ticket
     reg
     #:session-id "sess-1"
     #:route "/checkout"
     #:action-tuple '(buy "widget")
     #:snapshot (hasheq 'cartTotal 42)
     (lambda ()
       (define coupon-factor (seaside-pause-here! "coupon rule missing"))
       (make-text-resp (format "Total after coupon: ~a" (* 42 coupon-factor))))))

  (check-equal? (response-code paused-resp) 503)
  (define tid (resp-header paused-resp "X-LSL-Ticket-Id"))
  (check-true (and (string? tid) (string-prefix? tid "LSL-")))
  (define html (resp-body-str paused-resp))
  (check-true (string-contains? html (string-append "#" tid)))
  (check-true (string-contains? html (format "/_tickets/~a/resume" tid)))
  (check-equal? (seaside-live-count reg) 1)

  ;; Resume directly via admin POST with replacement value 0.5 -> 21.0
  (define resume-req
    (make-test-req "POST"
                   (format "/_api/tickets/~a/resume" tid)
                   (hasheq 'value 0.5)))
  (define resume-resp (seaside-handle-request reg resume-req #:authorized? #t))
  (check-equal? (response-code resume-resp) 200)
  (define rj (resp-json resume-resp))
  (check-true (hash-ref rj 'ok))
  (check-equal? (hash-ref rj 'resumedMode) "live")
  (check-equal? (hash-ref (hash-ref rj 'result) 'body) "Total after coupon: 21.0")
  (check-equal? (seaside-live-count reg) 0)

  ;; Subsequent public GET returns the exact cached resumed HTTP response
  (define pub-resp
    (seaside-handle-request reg (make-test-req "GET" (format "/_tickets/~a/resume" tid))))
  (check-equal? (response-code pub-resp) 200)
  (check-equal? (resp-body-str pub-resp) "Total after coupon: 21.0"))

(test-case "staged live continuation resume completes on end-user GET"
  (define reg (make-seaside-registry))
  (define paused-resp
    (seaside-call-with-ticket
     reg
     #:session-id "sess-staged"
     #:route "/greet"
     (lambda ()
       (define name (seaside-pause-here! "missing display name"))
       (make-text-resp (format "Hello, ~a." name)))))

  (define tid (resp-header paused-resp "X-LSL-Ticket-Id"))
  (define stage-resp
    (seaside-handle-request
     reg
     (make-test-req "POST"
                    (format "/_api/tickets/~a/resume" tid)
                    (hasheq 'stage #t 'value "Ada"))
     #:authorized? #t))
  (check-equal? (response-code stage-resp) 200)
  (check-true (hash-ref (resp-json stage-resp) 'staged))
  (check-equal? (seaside-live-count reg) 1)

  (define pub-resp
    (seaside-handle-request reg (make-test-req "GET" (format "/_tickets/~a/resume" tid))))
  (check-equal? (response-code pub-resp) 200)
  (check-equal? (resp-body-str pub-resp) "Hello, Ada.")
  (check-equal? (seaside-live-count reg) 0))

(test-case "unhandled exception capture produces calm HTML5 503 and redacts secrets"
  (define reg (make-seaside-registry))
  (define paused-resp
    (seaside-call-with-ticket
     reg
     #:session-id "sess-err"
     #:route "/login?token=supersecret123"
     #:action-tuple '(submit "Bearer abcdefgh12345678")
     #:snapshot (hasheq 'user "player"
                        'password "hunter2"
                        'apiKey "sk-1234567890abcdef"
                        'contactEmail "alice@example.com")
     (lambda ()
       (error "boom with sk-9999999999abcdef and alice@example.com"))))

  (check-equal? (response-code paused-resp) 503)
  (define tid (resp-header paused-resp "X-LSL-Ticket-Id"))
  (define html (resp-body-str paused-resp))
  (check-true (string-contains? html "<!DOCTYPE html>"))
  (check-true (string-contains? html (string-append "#" tid)))
  (check-true (string-contains? html (format "/_tickets/~a/resume" tid)))
  (check-false (string-contains? html "sk-9999999999abcdef"))
  (check-false (string-contains? html "hunter2"))
  (check-false (string-contains? html "alice@example.com"))

  (define t (seaside-get-ticket reg tid))
  (check-true (hash-ref t 'hasLiveContinuation))
  (check-equal? (hash-ref t 'kind) "exception")
  (check-equal? (hash-ref t 'status) "paused")
  (define snap (hash-ref t 'worldStateSnapshot))
  (check-equal? (hash-ref snap 'password) "[REDACTED]")
  (check-equal? (hash-ref snap 'apiKey) "[REDACTED]")
  (check-equal? (hash-ref snap 'contactEmail) "[REDACTED]")
  (check-false (string-contains? (hash-ref t 'errorMessage) "sk-9999999999abcdef"))
  (check-false (string-contains? (hash-ref t 'errorMessage) "alice@example.com"))
  (check-false (string-contains? (hash-ref t 'route) "supersecret123")))

(test-case "all admin endpoints fail closed (401) and enforce tenant authz (403)"
  (define reg (make-seaside-registry #:site-id "tenant-1"))
  (define paused-resp
    (seaside-call-with-ticket reg #:route "/boom" (lambda () (error "fail"))))
  (define tid (resp-header paused-resp "X-LSL-Ticket-Id"))

  (define admin-reqs
    (list (make-test-req "GET" "/_api/tickets")
          (make-test-req "GET" (format "/_api/tickets/~a" tid))
          (make-test-req "POST" (format "/_api/tickets/~a/eval" tid) (hasheq 'expr "look" 'tier 1))
          (make-test-req "POST" (format "/_api/tickets/~a/hotfix" tid) (hasheq 'source "world x"))
          (make-test-req "POST" (format "/_api/tickets/~a/resume" tid) (hasheq))
          (make-test-req "GET" (format "/_api/tickets/~a/export-patch" tid))))

  (for ([req (in-list admin-reqs)])
    (define resp (seaside-handle-request reg req #:authorized? #f))
    (check-equal? (response-code resp) 401))

  ;; Tenant mismatch -> 403
  (define wrong-tenant
    (seaside-handle-request reg
                            (make-test-req "GET" "/_api/tickets")
                            #:authorized? #t
                            #:actor-site-id "tenant-2"))
  (check-equal? (response-code wrong-tenant) 403)

  ;; Super-admin bypasses tenant mismatch -> 200
  (define super-ok
    (seaside-handle-request reg
                            (make-test-req "GET" "/_api/tickets")
                            #:authorized? #t
                            #:actor-site-id "tenant-2"
                            #:super-admin? #t))
  (check-equal? (response-code super-ok) 200)

  ;; Non-Seaside route returns #f
  (check-false (seaside-handle-request reg (make-test-req "GET" "/api/scene") #:authorized? #t))

  ;; Unknown ticket returns 404
  (define missing-pub
    (seaside-handle-request reg (make-test-req "GET" "/_tickets/LSL-NOPE/resume")))
  (check-equal? (response-code missing-pub) 404))

(test-case "Tier 1 eval works and Tier 2 host Racket REPL requires allow-host-repl? #t"
  (define reg-safe
    (make-seaside-registry
     #:allow-host-repl? #f
     #:tier1-eval (lambda (expr t)
                    (hasheq 'ok #t
                            'tier 1
                            'value (format "lsl-eval:~a:~a" expr (hash-ref t 'route))))))
  (define p1
    (seaside-call-with-ticket reg-safe #:route "/bar" (lambda () (error "oops"))))
  (define tid1 (resp-header p1 "X-LSL-Ticket-Id"))

  ;; Tier 1 allowed when authorized
  (define t1-resp
    (seaside-handle-request
     reg-safe
     (make-test-req "POST" (format "/_api/tickets/~a/eval" tid1) (hasheq 'expr "look" 'tier 1))
     #:authorized? #t))
  (check-equal? (response-code t1-resp) 200)
  (check-equal? (hash-ref (resp-json t1-resp) 'value) "lsl-eval:look:/bar")

  ;; Tier 2 blocked with 403 when allow-host-repl? is #f
  (define t2-denied
    (seaside-handle-request
     reg-safe
     (make-test-req "POST" (format "/_api/tickets/~a/eval" tid1) (hasheq 'expr "(+ 20 22)" 'tier 2))
     #:authorized? #t))
  (check-equal? (response-code t2-denied) 403)
  (check-equal? (hash-ref (resp-json t2-denied) 'error)
                "Tier 2 host Racket REPL is disabled on this server.")

  ;; Tier 2 still 401 when unauthorized even if allow-host-repl? is #t
  (define reg-repl (make-seaside-registry #:allow-host-repl? #t))
  (define p2
    (seaside-call-with-ticket reg-repl #:route "/lab" (lambda () (error "lab err"))))
  (define tid2 (resp-header p2 "X-LSL-Ticket-Id"))

  (define t2-unauth
    (seaside-handle-request
     reg-repl
     (make-test-req "POST" (format "/_api/tickets/~a/eval" tid2) (hasheq 'expr "(+ 20 22)" 'tier 2))
     #:authorized? #f))
  (check-equal? (response-code t2-unauth) 401)

  ;; Tier 2 succeeds when authorized AND allow-host-repl? is #t
  (define t2-ok
    (seaside-handle-request
     reg-repl
     (make-test-req "POST" (format "/_api/tickets/~a/eval" tid2)
                    (hasheq 'expr "(list (+ 20 22) ticket-route)" 'tier 2))
     #:authorized? #t))
  (check-equal? (response-code t2-ok) 200)
  (define t2j (resp-json t2-ok))
  (check-true (hash-ref t2j 'ok))
  (check-equal? (hash-ref t2j 'tier) 2)
  (check-equal? (hash-ref t2j 'value) "(42 \"/lab\")"))

(test-case "max-live FIFO eviction and TTL expiry keep durable metadata for replay"
  (define clock (box 1000))
  (define replay-calls (box 0))
  (define reg
    (make-seaside-registry
     #:max-live 2
     #:ttl-seconds 60
     #:now-fn (lambda () (unbox clock))
     #:source-getter (lambda () "fixed-world")
     #:replay-fn (lambda (t src)
                   (set-box! replay-calls (add1 (unbox replay-calls)))
                   (hasheq 'ok #t 'replayedSource src 'ticketId (hash-ref t 'ticketId)))))

  (define r1 (seaside-call-with-ticket reg #:route "/r1" (lambda () (error "e1"))))
  (define t1 (resp-header r1 "X-LSL-Ticket-Id"))
  (set-box! clock 1010)
  (define r2 (seaside-call-with-ticket reg #:route "/r2" (lambda () (error "e2"))))
  (define t2 (resp-header r2 "X-LSL-Ticket-Id"))
  (set-box! clock 1020)
  (define r3 (seaside-call-with-ticket reg #:route "/r3" (lambda () (error "e3"))))
  (define t3 (resp-header r3 "X-LSL-Ticket-Id"))

  ;; Cap of 2 evicted t1 (FIFO), kept t2 and t3 live
  (check-equal? (seaside-live-count reg) 2)
  (define t1-meta (seaside-get-ticket reg t1))
  (check-false (hash-ref t1-meta 'hasLiveContinuation))
  (check-true (hash-ref t1-meta 'evicted))
  (check-equal? (hash-ref t1-meta 'evictionReason) "max-live")
  (check-true (hash-ref (seaside-get-ticket reg t2) 'hasLiveContinuation))
  (check-true (hash-ref (seaside-get-ticket reg t3) 'hasLiveContinuation))

  ;; Evicted ticket falls back to durable replay on GET /_tickets/<id>/resume
  (define replay-resp
    (seaside-handle-request
     reg
     (make-test-req "GET"
                    (format "/_tickets/~a/resume" t1)
                    #f
                    (list (make-header #"Accept" #"application/json")))))
  (check-equal? (response-code replay-resp) 200)
  (check-equal? (resp-header replay-resp "X-LSL-Ticket-Replay") "durable-replay")
  (define replay-json (resp-json replay-resp))
  (check-true (hash-ref replay-json 'evictedFallback))
  (check-equal? (unbox replay-calls) 1)

  ;; Advance clock so t2 expires (1010 + 60 = 1070 <= 1075), t3 remains live (1020 + 60 = 1080 > 1075)
  (set-box! clock 1075)
  (check-equal? (seaside-evict-expired! reg) 1)
  (check-equal? (seaside-live-count reg) 1)
  (define t2-meta (seaside-get-ticket reg t2))
  (check-false (hash-ref t2-meta 'hasLiveContinuation))
  (check-equal? (hash-ref t2-meta 'evictionReason) "ttl")
  (check-true (hash-ref (seaside-get-ticket reg t3) 'hasLiveContinuation)))

(test-case "hotfix replay gate and export-patch redacted unified diff + test"
  (define src-box (box "(world old)\n(token \"sk-secret1234567890\")"))
  (define reg
    (make-seaside-registry
     #:source-getter (lambda () (unbox src-box))
     #:source-setter (lambda (s) (set-box! src-box s))
     #:replay-fn (lambda (_t src)
                   (if (string-contains? src "fixed")
                       (hasheq 'ok #t 'summary "passed")
                       (hasheq 'ok #f 'error "still broken")))))

  (define p (seaside-call-with-ticket reg #:route "/patch-me" (lambda () (error "old bug"))))
  (define tid (resp-header p "X-LSL-Ticket-Id"))

  ;; Bad hotfix rejected with 422, source unchanged
  (define bad-hf
    (seaside-handle-request
     reg
     (make-test-req "POST" (format "/_api/tickets/~a/hotfix" tid)
                    (hasheq 'source "(world broken)"))
     #:authorized? #t))
  (check-equal? (response-code bad-hf) 422)
  (check-true (string-contains? (unbox src-box) "(world old)"))

  ;; Valid hotfix accepted and updates source
  (define good-hf
    (seaside-handle-request
     reg
     (make-test-req "POST" (format "/_api/tickets/~a/hotfix" tid)
                    (hasheq 'source "(world fixed)\n(note \"ok\")"))
     #:authorized? #t))
  (check-equal? (response-code good-hf) 200)
  (check-equal? (unbox src-box) "(world fixed)\n(note \"ok\")")
  (check-equal? (hash-ref (hash-ref (resp-json good-hf) 'ticket) 'status) "patched")

  ;; export-patch emits redacted unified diff and rackunit regression test
  (define exp-resp
    (seaside-handle-request
     reg
     (make-test-req "GET" (format "/_api/tickets/~a/export-patch" tid))
     #:authorized? #t))
  (check-equal? (response-code exp-resp) 200)
  (define ej (resp-json exp-resp))
  (define patch (hash-ref ej 'patch))
  (define reg-test (hash-ref ej 'regressionTest))
  (check-true (string-contains? patch "--- a/"))
  (check-true (string-contains? patch "+++ b/"))
  (check-true (string-contains? patch "-(world old)"))
  (check-true (string-contains? patch "+(world fixed)"))
  (check-false (string-contains? patch "sk-secret1234567890"))
  (check-true (string-contains? reg-test "(require rackunit)"))
  (check-true (string-contains? reg-test tid)))
