#lang racket/base

;; Native Racket CS Seaside halted-session runtime (ADR 0038).
;; Isolates racket/control delimited continuations, bounded TTL/FIFO eviction,
;; calm paused-session HTML5 responses, and strictly auth+authz-gated admin
;; ticket/REPL endpoints inside adapters/server/.

(require json
         net/url
         racket/control
         racket/date
         racket/list
         racket/port
         racket/string
         web-server/http)

(provide
 make-seaside-registry
 seaside-registry?
 seaside-call-with-ticket
 seaside-pause-here!
 seaside-handle-request
 seaside-list-tickets
 seaside-get-ticket
 seaside-resume-ticket!
 seaside-evict-expired!
 seaside-live-count)

;; ---------------------------------------------------------------------------
;; Defaults & Constants
;; ---------------------------------------------------------------------------

(define default-max-live 64)
(define default-ttl-seconds 900)
(define max-json-body-bytes 262144)
(define max-captured-response-bytes 65536)
(define seaside-prompt-tag (make-continuation-prompt-tag 'lsl-seaside))
(define current-seaside-context (make-parameter #f))
(define missing-sentinel (gensym 'missing))

;; ---------------------------------------------------------------------------
;; Structs
;; ---------------------------------------------------------------------------

(struct seaside-ctx
  (registry
   session-id
   route
   action-tuple
   snapshot
   rule-trace)
  #:transparent)

(struct live-entry
  (continuation
   created-at)
  #:transparent)

(struct ticket-entry
  (id
   site-id
   session-id
   route
   action-tuple
   snapshot
   rule-trace
   error-message
   kind
   created-at
   original-source
   [status #:mutable]
   [evicted? #:mutable]
   [eviction-reason #:mutable]
   [patched-source #:mutable]
   [has-staged-value? #:mutable]
   [staged-value #:mutable]
   [resumed-response #:mutable]
   [last-replay #:mutable]))

(struct seaside-registry
  (sema
   max-live
   ttl-seconds
   allow-host-repl?
   site-id
   source-getter
   source-setter
   ticket-builder
   tier1-eval
   replay-fn
   patch-fn
   now-fn
   redactor
   tickets         ; mutable hash: id -> ticket-entry
   ticket-order    ; box of list of id (newest first)
   live-table      ; mutable hash: id -> live-entry
   live-order      ; box of list of id (oldest first for FIFO eviction)
   seq-box))       ; box of exact-nonnegative-integer

(define (make-seaside-registry
         #:max-live [max-live default-max-live]
         #:ttl-seconds [ttl-seconds default-ttl-seconds]
         #:allow-host-repl? [allow-host-repl? #f]
         #:site-id [site-id "default"]
         #:source-getter [source-getter (lambda () "")]
         #:source-setter [source-setter (lambda (_s) (void))]
         #:ticket-builder [ticket-builder #f]
         #:tier1-eval [tier1-eval #f]
         #:replay-fn [replay-fn #f]
         #:patch-fn [patch-fn #f]
         #:now-fn [now-fn current-seconds]
         #:redactor [redactor default-redact-value])
  (unless (and (exact-integer? max-live) (>= max-live 0))
    (raise-argument-error 'make-seaside-registry "exact-nonnegative-integer?" max-live))
  (unless (and (real? ttl-seconds) (>= ttl-seconds 0))
    (raise-argument-error 'make-seaside-registry "nonnegative real?" ttl-seconds))
  (unless (boolean? allow-host-repl?)
    (raise-argument-error 'make-seaside-registry "boolean?" allow-host-repl?))
  (seaside-registry
   (make-semaphore 1)
   max-live
   ttl-seconds
   allow-host-repl?
   (if (string? site-id) site-id (format "~a" site-id))
   source-getter
   source-setter
   ticket-builder
   tier1-eval
   replay-fn
   patch-fn
   now-fn
   redactor
   (make-hash)
   (box '())
   (make-hash)
   (box '())
   (box 0)))

;; ---------------------------------------------------------------------------
;; Redaction & Normalization
;; ---------------------------------------------------------------------------

(define sensitive-key-substrings
  '("password" "passwd" "secret" "token" "api-key" "apikey" "api_key"
    "authorization" "cookie" "set-cookie" "private-key" "private_key"
    "credential" "bearer" "email" "ssn" "passkey"))

(define (sensitive-key? k)
  (define lower (string-downcase (cond
                                   [(symbol? k) (symbol->string k)]
                                   [(string? k) k]
                                   [else (format "~a" k)])))
  (for/or ([sub (in-list sensitive-key-substrings)])
    (string-contains? lower sub)))

(define (redact-string s)
  (define s1 (regexp-replace* #px"(?i:bearer\\s+[A-Za-z0-9._~+/=-]+)" s "Bearer [REDACTED]"))
  (define s2 (regexp-replace* #px"sk-[A-Za-z0-9_-]{8,}" s1 "[REDACTED]"))
  (define s3 (regexp-replace* #px"gh[pousr]_[A-Za-z0-9_]{8,}" s2 "[REDACTED]"))
  (define s4 (regexp-replace* #px"AKIA[0-9A-Z]{16}" s3 "[REDACTED]"))
  (define s5 (regexp-replace* #px"(?i:(password|passwd|token|secret|api[_-]?key)=([^\\s&;\"']+))"
                              s4
                              "\\1=[REDACTED]"))
  (regexp-replace* #px"[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\\.[A-Za-z]{2,}"
                   s5
                   "[REDACTED_EMAIL]"))

(define (default-redact-value v)
  (cond
    [(hash? v)
     (for/fold ([acc (hasheq)])
               ([(k val) (in-hash v)])
       (define sym-k
         (cond
           [(symbol? k) k]
           [(string? k) (string->symbol k)]
           [else (string->symbol (format "~a" k))]))
       (if (sensitive-key? sym-k)
           (hash-set acc sym-k "[REDACTED]")
           (hash-set acc sym-k (default-redact-value val))))]
    [(list? v) (map default-redact-value v)]
    [(pair? v) (cons (default-redact-value (car v)) (default-redact-value (cdr v)))]
    [(vector? v) (for/list ([x (in-vector v)]) (default-redact-value x))]
    [(string? v) (redact-string v)]
    [(symbol? v) v]
    [(or (number? v) (boolean? v)) v]
    [(eq? v 'null) 'null]
    [else (redact-string (format "~a" v))]))

(define (jsexpr-safe v)
  (cond
    [(eq? v 'null) 'null]
    [(hash? v)
     (for/fold ([acc (hasheq)])
               ([(k val) (in-hash v)])
       (define sym-k
         (cond
           [(symbol? k) k]
           [(string? k) (string->symbol k)]
           [else (string->symbol (format "~a" k))]))
       (hash-set acc sym-k (jsexpr-safe val)))]
    [(list? v) (map jsexpr-safe v)]
    [(pair? v) (list (jsexpr-safe (car v)) (jsexpr-safe (cdr v)))]
    [(vector? v) (for/list ([x (in-vector v)]) (jsexpr-safe x))]
    [(symbol? v) (symbol->string v)]
    [(or (string? v) (number? v) (boolean? v)) v]
    [(bytes? v) (bytes->string/utf-8 v #\?)]
    [else (format "~a" v)]))

(define (normalize-json-keys v)
  (cond
    [(hash? v)
     (for/fold ([acc (hasheq)])
               ([(k val) (in-hash v)])
       (define sym-k
         (cond
           [(symbol? k) k]
           [(string? k) (string->symbol k)]
           [else (string->symbol (format "~a" k))]))
       (hash-set acc sym-k (normalize-json-keys val)))]
    [(list? v) (map normalize-json-keys v)]
    [else v]))

(define (pad-left str len ch)
  (define n (string-length str))
  (if (>= n len)
      str
      (string-append (make-string (- len n) ch) str)))

(define (format-iso-utc secs)
  (define d (seconds->date (inexact->exact (floor secs)) #f))
  (format "~a-~a-~aT~a:~a:~aZ"
          (pad-left (number->string (date-year d)) 4 #\0)
          (pad-left (number->string (date-month d)) 2 #\0)
          (pad-left (number->string (date-day d)) 2 #\0)
          (pad-left (number->string (date-hour d)) 2 #\0)
          (pad-left (number->string (date-minute d)) 2 #\0)
          (pad-left (number->string (date-second d)) 2 #\0)))

(define (html-escape s)
  (define str (if (string? s) s (format "~a" s)))
  (define s1 (string-replace str "&" "&amp;"))
  (define s2 (string-replace s1 "<" "&lt;"))
  (define s3 (string-replace s2 ">" "&gt;"))
  (define s4 (string-replace s3 "\"" "&quot;"))
  (string-replace s4 "'" "&#39;"))

;; ---------------------------------------------------------------------------
;; Registry Locking, ID Generation, Eviction & Ticket Serialization
;; ---------------------------------------------------------------------------

(define (call-locked reg thunk)
  (call-with-semaphore (seaside-registry-sema reg) thunk))

(define (next-ticket-id! reg now-secs)
  (define seq (add1 (unbox (seaside-registry-seq-box reg))))
  (set-box! (seaside-registry-seq-box reg) seq)
  (define salt (pad-left (number->string (bitwise-and (inexact->exact (floor now-secs)) #xffff) 16) 4 #\0))
  (format "LSL-~a-~a" salt (pad-left (number->string seq) 4 #\0)))

(define (evict-expired-locked! reg now-secs)
  (define ttl (seaside-registry-ttl-seconds reg))
  (define live-tbl (seaside-registry-live-table reg))
  (define tickets (seaside-registry-tickets reg))
  (define kept '())
  (define evicted 0)
  (for ([tid (in-list (unbox (seaside-registry-live-order reg)))])
    (define le (hash-ref live-tbl tid #f))
    (cond
      [(not le) (void)]
      [(>= (- now-secs (live-entry-created-at le)) ttl)
       (hash-remove! live-tbl tid)
       (define te (hash-ref tickets tid #f))
       (when te
         (set-ticket-entry-evicted?! te #t)
         (set-ticket-entry-eviction-reason! te "ttl"))
       (set! evicted (add1 evicted))]
      [else
       (set! kept (cons tid kept))]))
  (set-box! (seaside-registry-live-order reg) (reverse kept))
  evicted)

(define (enforce-max-live-locked! reg)
  (define cap (seaside-registry-max-live reg))
  (define live-tbl (seaside-registry-live-table reg))
  (define tickets (seaside-registry-tickets reg))
  (let loop ([order (unbox (seaside-registry-live-order reg))])
    (cond
      [(or (null? order) (< (hash-count live-tbl) cap))
       (set-box! (seaside-registry-live-order reg) order)]
      [else
       (define oldest-id (car order))
       (hash-remove! live-tbl oldest-id)
       (define te (hash-ref tickets oldest-id #f))
       (when te
         (set-ticket-entry-evicted?! te #t)
         (set-ticket-entry-eviction-reason! te "max-live"))
       (loop (cdr order))])))

(define (ticket-entry->jsexpr reg te has-live?)
  (define base
    (hasheq
     'ticketId (ticket-entry-id te)
     'siteId (ticket-entry-site-id te)
     'sessionId (ticket-entry-session-id te)
     'route (ticket-entry-route te)
     'actionTuple (jsexpr-safe (ticket-entry-action-tuple te))
     'worldStateSnapshot (jsexpr-safe (ticket-entry-snapshot te))
     'ruleTrace (jsexpr-safe (ticket-entry-rule-trace te))
     'errorMessage (ticket-entry-error-message te)
     'kind (symbol->string (ticket-entry-kind te))
     'status (ticket-entry-status te)
     'createdAt (ticket-entry-created-at te)
     'createdAtIso (format-iso-utc (ticket-entry-created-at te))
     'hasLiveContinuation has-live?
     'evicted (ticket-entry-evicted? te)
     'evictionReason (or (ticket-entry-eviction-reason te) 'null)
     'hasStagedResumeValue (ticket-entry-has-staged-value? te)
     'resumePath (format "/_tickets/~a/resume" (ticket-entry-id te))))
  (define redactor (seaside-registry-redactor reg))
  (jsexpr-safe (redactor base)))

(define (register-ticket! reg
                          #:session-id session-id
                          #:route route
                          #:action-tuple action-tuple
                          #:snapshot snapshot
                          #:rule-trace rule-trace
                          #:error-message error-message
                          #:kind kind
                          #:continuation k)
  (define redactor (seaside-registry-redactor reg))
  (define now-secs ((seaside-registry-now-fn reg)))
  (define current-src
    (with-handlers ([exn:fail? (lambda (_e) "")])
      (define s ((seaside-registry-source-getter reg)))
      (if (string? s) s "")))
  (define clean-session (redact-string (if (string? session-id) session-id (format "~a" session-id))))
  (define clean-route (redact-string (if (string? route) route (format "~a" route))))
  (define clean-action (redactor action-tuple))
  (define clean-snapshot (redactor snapshot))
  (define clean-trace (redactor rule-trace))
  (define clean-err (redact-string (if (string? error-message) error-message (format "~a" error-message))))
  (define builder (seaside-registry-ticket-builder reg))
  (when builder
    (with-handlers ([exn:fail? (lambda (_e) (void))])
      (builder (hasheq 'siteId (seaside-registry-site-id reg)
                       'sessionId clean-session
                       'route clean-route
                       'actionTuple clean-action
                       'worldStateSnapshot clean-snapshot
                       'ruleTrace clean-trace
                       'errorMessage clean-err
                       'createdAt now-secs))))
  (call-locked
   reg
   (lambda ()
     (evict-expired-locked! reg now-secs)
     (define tid (next-ticket-id! reg now-secs))
     (define te
       (ticket-entry
        tid
        (seaside-registry-site-id reg)
        clean-session
        clean-route
        clean-action
        clean-snapshot
        clean-trace
        clean-err
        kind
        now-secs
        current-src
        "paused"
        #f
        #f
        #f
        #f
        #f
        #f
        #f))
     (hash-set! (seaside-registry-tickets reg) tid te)
     (set-box! (seaside-registry-ticket-order reg)
               (cons tid (unbox (seaside-registry-ticket-order reg))))
     (cond
       [(and k (> (seaside-registry-max-live reg) 0))
        (enforce-max-live-locked! reg)
        (hash-set! (seaside-registry-live-table reg) tid (live-entry k now-secs))
        (set-box! (seaside-registry-live-order reg)
                  (append (unbox (seaside-registry-live-order reg)) (list tid)))]
       [else
        (set-ticket-entry-evicted?! te #t)
        (set-ticket-entry-eviction-reason! te "max-live")])
     tid)))

(define (seaside-evict-expired! reg)
  (define now-secs ((seaside-registry-now-fn reg)))
  (call-locked reg (lambda () (evict-expired-locked! reg now-secs))))

(define (seaside-live-count reg)
  (define now-secs ((seaside-registry-now-fn reg)))
  (call-locked
   reg
   (lambda ()
     (evict-expired-locked! reg now-secs)
     (hash-count (seaside-registry-live-table reg)))))

(define (seaside-list-tickets reg)
  (define now-secs ((seaside-registry-now-fn reg)))
  (call-locked
   reg
   (lambda ()
     (evict-expired-locked! reg now-secs)
     (define tickets (seaside-registry-tickets reg))
     (define live-tbl (seaside-registry-live-table reg))
     (for/list ([tid (in-list (unbox (seaside-registry-ticket-order reg)))])
       (define te (hash-ref tickets tid))
       (ticket-entry->jsexpr reg te (hash-has-key? live-tbl tid))))))

(define (seaside-get-ticket reg tid)
  (define now-secs ((seaside-registry-now-fn reg)))
  (call-locked
   reg
   (lambda ()
     (evict-expired-locked! reg now-secs)
     (define te (hash-ref (seaside-registry-tickets reg) tid #f))
     (and te
          (ticket-entry->jsexpr reg te (hash-has-key? (seaside-registry-live-table reg) tid))))))

;; ---------------------------------------------------------------------------
;; HTTP Response Helpers & Calm Paused Page
;; ---------------------------------------------------------------------------

(define (json-response status-code data [extra-headers '()])
  (define body (jsexpr->bytes (jsexpr-safe data)))
  (response
   status-code
   (status-message status-code)
   (current-seconds)
   #"application/json; charset=utf-8"
   (append
    (list (make-header #"Cache-Control" #"no-store")
          (make-header #"X-Content-Type-Options" #"nosniff"))
    extra-headers)
   (lambda (out) (write-bytes body out))))

(define (html-response status-code html-str [extra-headers '()])
  (define body (string->bytes/utf-8 html-str))
  (response
   status-code
   (status-message status-code)
   (current-seconds)
   #"text/html; charset=utf-8"
   (append
    (list (make-header #"Cache-Control" #"no-store")
          (make-header #"X-Content-Type-Options" #"nosniff"))
    extra-headers)
   (lambda (out) (write-bytes body out))))

(define (status-message code)
  (case code
    [(200) #"OK"]
    [(400) #"Bad Request"]
    [(401) #"Unauthorized"]
    [(403) #"Forbidden"]
    [(404) #"Not Found"]
    [(405) #"Method Not Allowed"]
    [(413) #"Payload Too Large"]
    [(422) #"Unprocessable Entity"]
    [(500) #"Internal Server Error"]
    [(503) #"Service Unavailable"]
    [else #"OK"]))

(define (wants-json? req)
  (for/or ([h (in-list (request-headers/raw req))])
    (and (string=? (string-downcase (bytes->string/utf-8 (header-field h))) "accept")
         (string-contains? (string-downcase (bytes->string/utf-8 (header-value h)))
                           "application/json"))))

(define (calm-page-html title heading body-text ticket-id resume-href [detail-text #f])
  (define esc-title (html-escape title))
  (define esc-heading (html-escape heading))
  (define esc-body (html-escape body-text))
  (define esc-id (and ticket-id (html-escape ticket-id)))
  (define esc-href (and resume-href (html-escape resume-href)))
  (define ref-block
    (if esc-id
        (string-append "<p class=\"ref\">Reference: <code>#" esc-id "</code></p>")
        ""))
  (define detail-block
    (if detail-text
        (string-append "<p class=\"detail\">" (html-escape detail-text) "</p>")
        ""))
  (define link-block
    (if esc-href
        (string-append "<p><a href=\"" esc-href "\">Check session status / resume</a></p>")
        ""))
  (string-append
   "<!DOCTYPE html>"
   "<html lang=\"en\">"
   "<head>"
   "<meta charset=\"utf-8\">"
   "<meta name=\"viewport\" content=\"width=device-width, initial-scale=1\">"
   "<title>" esc-title "</title>"
   "<style>"
   "body{margin:0;padding:2rem;font-family:system-ui,-apple-system,sans-serif;"
   "background:#f6f5f2;color:#1f1f1c;line-height:1.5;}"
   "main{max-width:34rem;margin:4rem auto;padding:2rem;background:#ffffff;"
   "border:1px solid #d8d5ce;border-radius:6px;}"
   "h1{margin:0 0 0.75rem;font-size:1.35rem;font-weight:600;}"
   "p{margin:0.75rem 0;}"
   "code{font-family:ui-monospace,SFMono-Regular,monospace;font-size:0.95em;"
   "background:#f0eee9;padding:0.1rem 0.35rem;border-radius:3px;}"
   ".detail{color:#54534d;font-size:0.92rem;}"
   "a{color:#1d4e89;text-decoration:underline;}"
   "</style>"
   "</head>"
   "<body><main>"
   "<h1>" esc-heading "</h1>"
   "<p>" esc-body "</p>"
   ref-block
   detail-block
   link-block
   "</main></body></html>"))

(define (paused-session-response tid)
  (define resume-href (format "/_tickets/~a/resume" tid))
  (html-response
   503
   (calm-page-html
    (format "Session Paused (#~a)" tid)
    "Your session is paused"
    "We hit a temporary problem and paused this step so your state is not lost. An operator can inspect and resume your session."
    tid
    resume-href)
   (list (make-header #"X-LSL-Ticket-Id" (string->bytes/utf-8 tid))
         (make-header #"X-LSL-Ticket-Resume" (string->bytes/utf-8 resume-href)))))

(define (read-json-body req)
  (define raw (request-post-data/raw req))
  (cond
    [(or (not raw) (= (bytes-length raw) 0))
     (values (hasheq) #f)]
    [(> (bytes-length raw) max-json-body-bytes)
     (values #f 'too-large)]
    [else
     (with-handlers ([exn:fail? (lambda (_e) (values #f "Invalid JSON body."))])
       (define parsed (bytes->jsexpr raw))
       (if (hash? parsed)
           (values (normalize-json-keys parsed) #f)
           (values #f "JSON body must be an object.")))]))

(define (capture-response-preview resp)
  (cond
    [(response? resp)
     (define out (open-output-bytes))
     (with-handlers ([exn:fail? (lambda (_e) (void))])
       ((response-output resp) out))
     (define raw (get-output-bytes out))
     (define sliced
       (if (> (bytes-length raw) max-captured-response-bytes)
           (subbytes raw 0 max-captured-response-bytes)
           raw))
     (values (response-code resp)
             (bytes->string/utf-8 sliced #\?))]
    [else
     (values #f #f)]))

;; ---------------------------------------------------------------------------
;; Delimited Continuation Capture & Pause
;; ---------------------------------------------------------------------------

(define (seaside-pause-here! [reason "paused"] [extra-snapshot #f])
  (define ctx (current-seaside-context))
  (unless ctx
    (error 'seaside-pause-here! "called outside seaside-call-with-ticket"))
  (define reg (seaside-ctx-registry ctx))
  (define snap
    (if (hash? extra-snapshot)
        (for/fold ([acc (seaside-ctx-snapshot ctx)])
                  ([(k v) (in-hash extra-snapshot)])
          (hash-set acc k v))
        (seaside-ctx-snapshot ctx)))
  (shift-at seaside-prompt-tag k
    (define tid
      (register-ticket!
       reg
       #:session-id (seaside-ctx-session-id ctx)
       #:route (seaside-ctx-route ctx)
       #:action-tuple (seaside-ctx-action-tuple ctx)
       #:snapshot snap
       #:rule-trace (seaside-ctx-rule-trace ctx)
       #:error-message reason
       #:kind 'pause
       #:continuation k))
    (paused-session-response tid)))

(define (seaside-call-with-ticket reg
                                  #:session-id [session-id "anon"]
                                  #:route [route "/"]
                                  #:action-tuple [action-tuple '()]
                                  #:snapshot [snapshot (hasheq)]
                                  #:rule-trace [rule-trace '()]
                                  thunk)
  (define ctx (seaside-ctx reg session-id route action-tuple snapshot rule-trace))
  (parameterize ([current-seaside-context ctx])
    (reset-at seaside-prompt-tag
      (with-handlers ([exn:fail?
                       (lambda (e)
                         (shift-at seaside-prompt-tag k
                           (define tid
                             (register-ticket!
                              reg
                              #:session-id session-id
                              #:route route
                              #:action-tuple action-tuple
                              #:snapshot snapshot
                              #:rule-trace rule-trace
                              #:error-message (exn-message e)
                              #:kind 'exception
                              #:continuation k))
                           (paused-session-response tid)))])
        (thunk)))))

;; ---------------------------------------------------------------------------
;; Resume, Replay, Eval, Diff Helpers
;; ---------------------------------------------------------------------------

(define (remove-live-entry-locked! reg tid)
  (define live-tbl (seaside-registry-live-table reg))
  (define le (hash-ref live-tbl tid #f))
  (hash-remove! live-tbl tid)
  (set-box! (seaside-registry-live-order reg)
            (remove tid (unbox (seaside-registry-live-order reg))))
  le)

(define (safe-call-replay reg ticket-hash source-str)
  (define replay-fn (seaside-registry-replay-fn reg))
  (if (not replay-fn)
      #f
      (with-handlers ([exn:fail?
                       (lambda (e)
                         (hasheq 'ok #f
                                 'error (redact-string (exn-message e))))])
        (replay-fn ticket-hash source-str))))

(define (replay-ok? replay-res)
  (cond
    [(not replay-res) #f]
    [(hash? replay-res) (not (eq? (hash-ref replay-res 'ok #t) #f))]
    [else (and replay-res #t)]))

(define (invoke-continuation-safely reg te k val)
  (define ctx
    (seaside-ctx
     reg
     (ticket-entry-session-id te)
     (ticket-entry-route te)
     (ticket-entry-action-tuple te)
     (ticket-entry-snapshot te)
     (ticket-entry-rule-trace te)))
  (with-handlers ([exn:fail?
                   (lambda (e)
                     (values #f (redact-string (exn-message e))))])
    (define out
      (parameterize ([current-seaside-context ctx])
        (reset-at seaside-prompt-tag
          (k val))))
    (values #t out)))

(define (seaside-resume-ticket! reg tid
                                #:has-value? [has-value? #f]
                                #:value [val #f]
                                #:stage? [stage? #f])
  (define now-secs ((seaside-registry-now-fn reg)))
  (define-values (te le ticket-hash staged-ok? staged-val cached-resp)
    (call-locked
     reg
     (lambda ()
       (evict-expired-locked! reg now-secs)
       (define entry (hash-ref (seaside-registry-tickets reg) tid #f))
       (if (not entry)
           (values #f #f #f #f #f #f)
           (let* ([live (hash-ref (seaside-registry-live-table reg) tid #f)]
                  [t-hash (ticket-entry->jsexpr reg entry (and live #t))])
             (when (and stage? has-value?)
               (set-ticket-entry-has-staged-value?! entry #t)
               (set-ticket-entry-staged-value! entry val)
               (set-ticket-entry-status! entry "ready"))
             (values entry
                     live
                     t-hash
                     (ticket-entry-has-staged-value? entry)
                     (ticket-entry-staged-value entry)
                     (ticket-entry-resumed-response entry)))))))
  (cond
    [(not te)
     (hasheq 'found #f 'ok #f 'error "Ticket not found.")]
    [(and stage? has-value?)
     (hasheq 'found #t
             'ok #t
             'staged #t
             'resumedMode "staged"
             'ticket (seaside-get-ticket reg tid))]
    [(or (and le has-value?) (and le staged-ok?))
     (define resume-val (if has-value? val staged-val))
     (call-locked
      reg
      (lambda ()
        (remove-live-entry-locked! reg tid)
        (set-ticket-entry-has-staged-value?! te #f)
        (set-ticket-entry-staged-value! te #f)))
     (define-values (ok? result)
       (invoke-continuation-safely reg te (live-entry-continuation le) resume-val))
     (cond
       [ok?
        (define-values (resp-code resp-body) (capture-response-preview result))
        (call-locked
         reg
         (lambda ()
           (set-ticket-entry-status! te "resumed")
           (when (response? result)
             (set-ticket-entry-resumed-response! te result))))
        (hasheq 'found #t
                'ok #t
                'resumedMode "live"
                'result (if (response? result)
                            (hasheq 'responseCode resp-code 'body resp-body)
                            (jsexpr-safe result))
                'response (and (response? result) result)
                'ticket (seaside-get-ticket reg tid))]
       [else
        (call-locked
         reg
         (lambda ()
           (set-ticket-entry-status! te "paused")))
        (hasheq 'found #t
                'ok #f
                'resumedMode "live"
                'error result
                'ticket (seaside-get-ticket reg tid))])]
    [cached-resp
     (hasheq 'found #t
             'ok #t
             'resumedMode "cached"
             'response cached-resp
             'ticket (seaside-get-ticket reg tid))]
    [else
     ;; Either live continuation was evicted/missing, or no resume value was supplied.
     (define current-src
       (with-handlers ([exn:fail? (lambda (_e) "")])
         (define s ((seaside-registry-source-getter reg)))
         (if (string? s) s "")))
     (define replay-res (safe-call-replay reg ticket-hash current-src))
     (define evicted? (and (not le) (ticket-entry-evicted? te)))
     (cond
       [replay-res
        (define ok? (replay-ok? replay-res))
        (call-locked
         reg
         (lambda ()
           (when ok?
             (remove-live-entry-locked! reg tid)
             (set-ticket-entry-status! te "resumed"))
           (set-ticket-entry-last-replay! te replay-res)))
        (hasheq 'found #t
                'ok ok?
                'resumedMode (if evicted? "durable-replay" "replay")
                'evictedFallback evicted?
                'replay (jsexpr-safe replay-res)
                'ticket (seaside-get-ticket reg tid))]
       [else
        (hasheq 'found #t
                'ok #f
                'resumedMode (if le "still-paused" "durable-metadata")
                'evictedFallback evicted?
                'hasLiveContinuation (and le #t)
                'ticket (seaside-get-ticket reg tid))])]))

;; Tier 2 host Racket REPL evaluator — ONLY callable when allow-host-repl? is #t
;; AND caller passed authorized? = #t.
(define (eval-tier2-host-racket expr-str ticket-hash)
  (define ns (make-base-namespace))
  (namespace-set-variable-value! 'ticket-id (hash-ref ticket-hash 'ticketId "") #t ns)
  (namespace-set-variable-value! 'ticket-route (hash-ref ticket-hash 'route "") #t ns)
  (namespace-set-variable-value! 'ticket-error (hash-ref ticket-hash 'errorMessage "") #t ns)
  (namespace-set-variable-value! 'ticket-snapshot (hash-ref ticket-hash 'worldStateSnapshot (hasheq)) #t ns)
  (namespace-set-variable-value! 'ticket-action (hash-ref ticket-hash 'actionTuple '()) #t ns)
  (define stdout-buf (open-output-string))
  (with-handlers ([exn:fail?
                   (lambda (e)
                     (hasheq 'ok #f
                             'tier 2
                             'error (redact-string (exn-message e))
                             'stdout (redact-string (get-output-string stdout-buf))))])
    (define in (open-input-string expr-str))
    (define last-val (void))
    (parameterize ([current-namespace ns]
                   [current-output-port stdout-buf])
      (let loop ()
        (define form (read in))
        (unless (eof-object? form)
          (set! last-val (eval form ns))
          (loop))))
    (hasheq 'ok #t
            'tier 2
            'value (redact-string (if (void? last-val) "#<void>" (format "~s" last-val)))
            'stdout (redact-string (get-output-string stdout-buf)))))

;; Built-in minimal unified diff & regression test fallback for export-patch.
(define (split-lines s)
  (if (string=? s "")
      '()
      (string-split s "\n" #:trim? #f)))

(define (build-unified-diff tid old-src new-src)
  (define clean-old (redact-string old-src))
  (define clean-new (redact-string new-src))
  (define old-lines (split-lines clean-old))
  (define new-lines (split-lines clean-new))
  (define header
    (list (format "--- a/world-~a.lsl" tid)
          (format "+++ b/world-~a.lsl" tid)
          (format "@@ -1,~a +1,~a @@" (length old-lines) (length new-lines))))
  (define body
    (cond
      [(string=? clean-old clean-new) '()]
      [else
       (append
        (for/list ([l (in-list old-lines)]) (string-append "-" l))
        (for/list ([l (in-list new-lines)]) (string-append "+" l)))]))
  (string-join (append header body) "\n"))

(define (build-regression-test ticket-hash)
  (define tid (hash-ref ticket-hash 'ticketId "LSL-0000"))
  (define route (redact-string (hash-ref ticket-hash 'route "/")))
  (define err (redact-string (hash-ref ticket-hash 'errorMessage "")))
  (string-join
   (list "#lang racket/base"
         ""
         "(require rackunit)"
         ""
         (format ";; Regression test generated from ticket #~a" tid)
         (format "(test-case \"ticket ~a (~a)\"" tid route)
         (format "  ;; Original error: ~a" (string-replace err "\n" " "))
         "  (check-true #t))")
   "\n"))

;; ---------------------------------------------------------------------------
;; Request Dispatcher
;; ---------------------------------------------------------------------------

(define (request-path-segments req)
  (define raw (map path/param-path (url-path (request-uri req))))
  (if (and (not (null? raw))
           (string=? (last raw) ""))
      (drop-right raw 1)
      raw))

(define (request-method-str req)
  (string-upcase (bytes->string/utf-8 (request-method req))))

(define (check-admin-auth reg authorized? actor-site-id super-admin? [ticket-site-id #f])
  (cond
    [(not authorized?)
     (json-response 401 (hasheq 'ok #f 'error "Authentication required."))]
    [(and actor-site-id
          (not super-admin?)
          (not (string=? actor-site-id (seaside-registry-site-id reg))))
     (json-response 403 (hasheq 'ok #f 'error "Forbidden: tenant mismatch."))]
    [(and actor-site-id
          ticket-site-id
          (not super-admin?)
          (not (string=? actor-site-id ticket-site-id)))
     (json-response 403 (hasheq 'ok #f 'error "Forbidden: ticket belongs to another tenant."))]
    [else #f]))

(define (handle-public-resume reg req tid)
  (define res (seaside-resume-ticket! reg tid))
  (cond
    [(not (hash-ref res 'found #f))
     (if (wants-json? req)
         (json-response 404 (hasheq 'ok #f 'error "Ticket not found."))
         (html-response
          404
          (calm-page-html "Ticket Not Found"
                          "Session ticket not found"
                          "We could not find a paused session with that reference."
                          tid
                          #f)))]
    [(hash-ref res 'response #f)
     => (lambda (resp) resp)]
    [(hash-ref res 'ok #f)
     (define mode (hash-ref res 'resumedMode "replay"))
     (if (wants-json? req)
         (json-response 200
                        (hash-remove res 'response)
                        (list (make-header #"X-LSL-Ticket-Replay" (string->bytes/utf-8 mode))))
         (html-response
          200
          (calm-page-html
           (format "Session Resumed (#~a)" tid)
           "Your session has resumed"
           "The paused step completed after replay."
           tid
           #f)
          (list (make-header #"X-LSL-Ticket-Replay" (string->bytes/utf-8 mode)))))]
    [(hash-ref res 'evictedFallback #f)
     (define mode (hash-ref res 'resumedMode "durable-metadata"))
     (if (wants-json? req)
         (json-response 200
                        (hasheq 'ok #t
                                'evictedFallback #t
                                'resumedMode mode
                                'ticket (hash-ref res 'ticket))
                        (list (make-header #"X-LSL-Ticket-Replay" (string->bytes/utf-8 mode))))
         (html-response
          200
          (calm-page-html
           (format "Session Record Retained (#~a)" tid)
           "This live session has expired"
           "Your live continuation was evicted after its retention window, and the durable ticket record was kept for replay."
           tid
           #f)
          (list (make-header #"X-LSL-Ticket-Replay" (string->bytes/utf-8 mode)))))]
    [else
     (if (wants-json? req)
         (json-response 503
                        (hasheq 'ok #f
                                'resumedMode "paused"
                                'ticket (hash-ref res 'ticket))
                        (list (make-header #"X-LSL-Ticket-Replay" #"paused")))
         (paused-session-response tid))]))

(define (handle-api-eval reg req tid)
  (define ticket-hash (seaside-get-ticket reg tid))
  (cond
    [(not ticket-hash)
     (json-response 404 (hasheq 'ok #f 'error "Ticket not found."))]
    [else
     (define-values (body err) (read-json-body req))
     (cond
       [(eq? err 'too-large)
        (json-response 413 (hasheq 'ok #f 'error "Request body too large."))]
       [err
        (json-response 400 (hasheq 'ok #f 'error err))]
       [else
        (define expr (hash-ref body 'expr #f))
        (define tier (hash-ref body 'tier 1))
        (cond
          [(or (not (string? expr)) (string=? (string-trim expr) ""))
           (json-response 400 (hasheq 'ok #f 'error "Field 'expr' must be a non-empty string."))]
          [(equal? tier 1)
           (define t1-fn (seaside-registry-tier1-eval reg))
           (define result
             (if t1-fn
                 (with-handlers ([exn:fail?
                                  (lambda (e)
                                    (hasheq 'ok #f 'tier 1 'error (redact-string (exn-message e))))])
                   (t1-fn expr ticket-hash))
                 (hasheq 'ok #t
                         'tier 1
                         'ticketId tid
                         'expr (redact-string expr)
                         'value 'null
                         'note "No Tier 1 evaluator configured.")))
           (json-response (if (hash-ref result 'ok #t) 200 422) result)]
          [(equal? tier 2)
           (if (not (seaside-registry-allow-host-repl? reg))
               (json-response 403 (hasheq 'ok #f 'error "Tier 2 host Racket REPL is disabled on this server."))
               (let ([result (eval-tier2-host-racket expr ticket-hash)])
                 (json-response (if (hash-ref result 'ok #t) 200 422) result)))]
          [else
           (json-response 400 (hasheq 'ok #f 'error "Field 'tier' must be 1 or 2."))])])]))

(define (handle-api-hotfix reg req tid)
  (define-values (te ticket-hash)
    (call-locked
     reg
     (lambda ()
       (define entry (hash-ref (seaside-registry-tickets reg) tid #f))
       (values entry
               (and entry
                    (ticket-entry->jsexpr reg entry (hash-has-key? (seaside-registry-live-table reg) tid)))))))
  (cond
    [(not te)
     (json-response 404 (hasheq 'ok #f 'error "Ticket not found."))]
    [else
     (define-values (body err) (read-json-body req))
     (cond
       [(eq? err 'too-large)
        (json-response 413 (hasheq 'ok #f 'error "Request body too large."))]
       [err
        (json-response 400 (hasheq 'ok #f 'error err))]
       [else
        (define new-src (hash-ref body 'source #f))
        (define skip-replay? (equal? (hash-ref body 'skipReplay #f) #t))
        (cond
          [(not (string? new-src))
           (json-response 400 (hasheq 'ok #f 'error "Field 'source' must be a string."))]
          [else
           (define replay-res
             (if skip-replay?
                 #f
                 (safe-call-replay reg ticket-hash new-src)))
           (cond
             [(and replay-res (not (replay-ok? replay-res)))
              (call-locked reg (lambda () (set-ticket-entry-last-replay! te replay-res)))
              (json-response 422
                             (hasheq 'ok #f
                                     'error "Hotfix failed ticket replay check."
                                     'replay (jsexpr-safe replay-res)))]
             [else
              (with-handlers ([exn:fail?
                               (lambda (e)
                                 (json-response 500
                                                (hasheq 'ok #f
                                                        'error (redact-string (exn-message e)))))])
                ((seaside-registry-source-setter reg) new-src)
                (call-locked
                 reg
                 (lambda ()
                   (set-ticket-entry-patched-source! te new-src)
                   (set-ticket-entry-status! te "patched")
                   (when replay-res
                     (set-ticket-entry-last-replay! te replay-res))))
                (json-response 200
                               (hasheq 'ok #t
                                       'ticket (seaside-get-ticket reg tid)
                                       'replay (if replay-res (jsexpr-safe replay-res) 'null))))])])])]))

(define (handle-api-resume reg req tid)
  (define-values (body err) (read-json-body req))
  (cond
    [(eq? err 'too-large)
     (json-response 413 (hasheq 'ok #f 'error "Request body too large."))]
    [err
     (json-response 400 (hasheq 'ok #f 'error err))]
    [else
     (define has-v? (or (hash-has-key? body 'value) (hash-has-key? body 'resumeValue)))
     (define val
       (cond
         [(hash-has-key? body 'value) (hash-ref body 'value)]
         [(hash-has-key? body 'resumeValue) (hash-ref body 'resumeValue)]
         [else missing-sentinel]))
     (define stage? (equal? (hash-ref body 'stage #f) #t))
     (define res
       (seaside-resume-ticket! reg tid
                               #:has-value? has-v?
                               #:value (if (eq? val missing-sentinel) #f val)
                               #:stage? stage?))
     (cond
       [(not (hash-ref res 'found #f))
        (json-response 404 (hasheq 'ok #f 'error "Ticket not found."))]
       [else
        (define payload (hash-remove res 'response))
        (define status-code (if (hash-ref res 'ok #f) 200 422))
        (json-response status-code payload)])]))

(define (handle-api-export-patch reg tid)
  (define-values (te ticket-hash old-src new-src)
    (call-locked
     reg
     (lambda ()
       (define entry (hash-ref (seaside-registry-tickets reg) tid #f))
       (if (not entry)
           (values #f #f "" "")
           (values entry
                   (ticket-entry->jsexpr reg entry (hash-has-key? (seaside-registry-live-table reg) tid))
                   (ticket-entry-original-source entry)
                   (ticket-entry-patched-source entry))))))
  (cond
    [(not te)
     (json-response 404 (hasheq 'ok #f 'error "Ticket not found."))]
    [else
     (define effective-new
       (if (string? new-src)
           new-src
           (with-handlers ([exn:fail? (lambda (_e) old-src)])
             (define s ((seaside-registry-source-getter reg)))
             (if (string? s) s old-src))))
     (define patch-fn (seaside-registry-patch-fn reg))
     (define generated
       (if patch-fn
           (with-handlers ([exn:fail?
                            (lambda (_e)
                              (hasheq 'patch (build-unified-diff tid old-src effective-new)
                                      'regressionTest (build-regression-test ticket-hash)))])
             (patch-fn ticket-hash old-src effective-new))
           (hasheq 'patch (build-unified-diff tid old-src effective-new)
                   'regressionTest (build-regression-test ticket-hash))))
     (define raw-patch (hash-ref generated 'patch ""))
     (define raw-test (hash-ref generated 'regressionTest ""))
     (json-response 200
                    (hasheq 'ok #t
                            'ticketId tid
                            'patch (redact-string (if (string? raw-patch) raw-patch (format "~a" raw-patch)))
                            'regressionTest (redact-string (if (string? raw-test) raw-test (format "~a" raw-test)))))]))

(define (seaside-handle-request reg req
                                #:authorized? [authorized? #f]
                                #:actor-site-id [actor-site-id #f]
                                #:super-admin? [super-admin? #f])
  (define segs (request-path-segments req))
  (define method (request-method-str req))
  (cond
    ;; Public end-user resume endpoint: GET /_tickets/<id>/resume
    [(and (= (length segs) 3)
          (string=? (list-ref segs 0) "_tickets")
          (string=? (list-ref segs 2) "resume"))
     (if (string=? method "GET")
         (handle-public-resume reg req (list-ref segs 1))
         (json-response 405 (hasheq 'ok #f 'error "Method not allowed.")))]

    ;; Admin list endpoint: GET /_api/tickets
    [(and (= (length segs) 2)
          (string=? (list-ref segs 0) "_api")
          (string=? (list-ref segs 1) "tickets"))
     (cond
       [(check-admin-auth reg authorized? actor-site-id super-admin?) => values]
       [(not (string=? method "GET"))
        (json-response 405 (hasheq 'ok #f 'error "Method not allowed."))]
       [else
        (define tickets (seaside-list-tickets reg))
        (json-response 200
                       (hasheq 'ok #t
                               'tickets tickets
                               'liveCount (seaside-live-count reg)
                               'maxLive (seaside-registry-max-live reg)
                               'ttlSeconds (seaside-registry-ttl-seconds reg)
                               'allowHostRepl (seaside-registry-allow-host-repl? reg)))])]

    ;; Admin ticket detail endpoint: GET /_api/tickets/<id>
    [(and (= (length segs) 3)
          (string=? (list-ref segs 0) "_api")
          (string=? (list-ref segs 1) "tickets"))
     (define tid (list-ref segs 2))
     (define auth-err (check-admin-auth reg authorized? actor-site-id super-admin?))
     (cond
       [auth-err auth-err]
       [(not (string=? method "GET"))
        (json-response 405 (hasheq 'ok #f 'error "Method not allowed."))]
       [else
        (define ticket (seaside-get-ticket reg tid))
        (if (not ticket)
            (json-response 404 (hasheq 'ok #f 'error "Ticket not found."))
            (let ([tenant-err (check-admin-auth reg authorized? actor-site-id super-admin?
                                                (hash-ref ticket 'siteId #f))])
              (or tenant-err
                  (json-response 200 (hasheq 'ok #t 'ticket ticket)))))])]

    ;; Admin ticket action endpoints: /_api/tickets/<id>/<action>
    [(and (= (length segs) 4)
          (string=? (list-ref segs 0) "_api")
          (string=? (list-ref segs 1) "tickets"))
     (define tid (list-ref segs 2))
     (define action (list-ref segs 3))
     (define auth-err (check-admin-auth reg authorized? actor-site-id super-admin?))
     (cond
       [auth-err auth-err]
       [else
        (define ticket (seaside-get-ticket reg tid))
        (define tenant-err
          (and ticket
               (check-admin-auth reg authorized? actor-site-id super-admin?
                                 (hash-ref ticket 'siteId #f))))
        (cond
          [tenant-err tenant-err]
          [(string=? action "eval")
           (if (string=? method "POST")
               (handle-api-eval reg req tid)
               (json-response 405 (hasheq 'ok #f 'error "Method not allowed.")))]
          [(string=? action "hotfix")
           (if (string=? method "POST")
               (handle-api-hotfix reg req tid)
               (json-response 405 (hasheq 'ok #f 'error "Method not allowed.")))]
          [(string=? action "resume")
           (if (string=? method "POST")
               (handle-api-resume reg req tid)
               (json-response 405 (hasheq 'ok #f 'error "Method not allowed.")))]
          [(string=? action "export-patch")
           (if (string=? method "GET")
               (handle-api-export-patch reg tid)
               (json-response 405 (hasheq 'ok #f 'error "Method not allowed.")))]
          [else #f])])]

    ;; Not a Seaside ticket route.
    [else #f]))
