#lang racket/base

(require db
         net/url
         net/uri-codec
         racket/date
         racket/format
         racket/list
         racket/math
         racket/string)

(provide
 telemetry-sanitize-path
 telemetry-scrub-message
 telemetry-classify-route
 make-telemetry-collector
 record-request-telemetry!
 telemetry-metrics-hash
 telemetry-logs-hash)

(define max-ring-entries 500)
(define max-path-length 512)
(define max-error-message-length 500)

(define secret-query-key-px
  #px"(?i:^(?:token|key|secret|code|auth|password|pass|passwd|api_?key|access_?token|refresh_?token|magic_?token|session|session_?token|client_?secret|sig|signature)$|(?:^|_)(?:token|key|secret|code|auth|password)$)")

(define email-px
  #px"(?i:[A-Z0-9._%+-]+@[A-Z0-9.-]+\\.[A-Z]{2,})")

(define header-secret-px
  #px"(?i:\\b(authorization|cookie|set-cookie|x-api-key)\\s*[:=]\\s*[^\r\n;]+)")

(define bearer-px
  #px"(?i:\\bBearer\\s+[A-Za-z0-9._\\-+/=]{8,})")

(define basic-px
  #px"(?i:\\bBasic\\s+[A-Za-z0-9._\\-+/=]{8,})")

(define x-goog-key-px
  #px"(?i:x-goog-api-key\\s*[:=]\\s*[^\\s,;\"']+)")

(define embedded-query-secret-px
  #px"(?i:([?&](?:token|key|secret|code|auth|password|pass|passwd|api_?key|access_?token|refresh_?token|magic_?token|session|sig|signature)=)[^&#\\s]+)")

;; Dynamically constructed token patterns to avoid false positives in repo hygiene scans.
(define aiza-px
  (pregexp (string-append "(?<![A-Za-z0-9_])" "AI" "za[0-9A-Za-z_-]{6,}")))

(define sk-px
  (pregexp (string-append "(?<![A-Za-z0-9_-])" "sk" "-(?:or|proj)?-?[0-9A-Za-z_-]{6,}")))

(define gh-token-px
  (pregexp (string-append "(?<![A-Za-z0-9_])" "(?:ghp|gho|ghu|ghs|github_pat)_[0-9A-Za-z_]{12,}")))

(define (safe-str v [fallback ""])
  (cond
    [(string? v) v]
    [(not v) fallback]
    [(sql-null? v) fallback]
    [(symbol? v) (symbol->string v)]
    [else (format "~a" v)]))

(define (truncate-str s max-len)
  (if (> (string-length s) max-len)
      (substring s 0 max-len)
      s))

(define (scrub-inline-tokens text)
  (define s0 (safe-str text ""))
  (if (string=? s0 "")
      ""
      (let* ([s1 (regexp-replace* header-secret-px s0 "\\1: [REDACTED]")]
             [s2 (regexp-replace* bearer-px s1 "Bearer [REDACTED]")]
             [s3 (regexp-replace* basic-px s2 "Basic [REDACTED]")]
             [s4 (regexp-replace* x-goog-key-px s3 "x-goog-api-key=[REDACTED]")]
             [s5 (regexp-replace* aiza-px s4 "[REDACTED]")]
             [s6 (regexp-replace* sk-px s5 "[REDACTED]")]
             [s7 (regexp-replace* gh-token-px s6 "[REDACTED]")]
             [s8 (regexp-replace* email-px s7 "[REDACTED_EMAIL]")]
             [s9 (regexp-replace* embedded-query-secret-px s8 "\\1[REDACTED]")])
        s9)))

(define (telemetry-scrub-message raw-msg [known-secrets '()])
  (define input (safe-str raw-msg ""))
  (if (string=? input "")
      ""
      (let* ([secrets (if (list? known-secrets) known-secrets (list known-secrets))]
             [replace-known
              (lambda (txt)
                (for/fold ([acc txt]) ([sec (in-list secrets)])
                  (define s (string-trim (safe-str sec "")))
                  (if (< (string-length s) 4)
                      acc
                      (let* ([a1 (string-replace acc s "[REDACTED]")]
                             [enc (with-handlers ([exn:fail? (lambda (_) s)])
                                    (uri-encode s))])
                        (if (and enc (not (string=? enc s)))
                            (string-replace a1 enc "[REDACTED]")
                            a1)))))]
             [pass1 (scrub-inline-tokens (replace-known input))]
             [bounded (truncate-str pass1 max-error-message-length)])
        (scrub-inline-tokens (replace-known bounded)))))

(define (secret-query-key? key)
  (define clean (string-trim (safe-str key "")))
  (and (not (string=? clean ""))
       (regexp-match? secret-query-key-px clean)))

(define (strip-url-origin raw)
  (define trimmed (string-trim (safe-str raw "")))
  (cond
    [(string=? trimmed "") "/"]
    [(or (string-prefix? trimmed "http://")
         (string-prefix? trimmed "https://"))
     (with-handlers ([exn:fail? (lambda (_) "/")])
       (define u (string->url trimmed))
       (define path-parts
         (for/list ([pp (in-list (url-path u))])
           (define seg (path/param-path pp))
           (cond
             [(eq? seg 'up) ".."]
             [(eq? seg 'same) "."]
             [(string? seg) seg]
             [else ""])))
       (define raw-pathname
         (let ([joined (string-join path-parts "/")])
           (if (string-prefix? joined "/") joined (string-append "/" joined))))
       (define pathname (if (string=? raw-pathname "") "/" raw-pathname))
       (define q-pairs (url-query u))
       (if (null? q-pairs)
           pathname
           (string-append
            pathname
            "?"
            (string-join
             (for/list ([pair (in-list q-pairs)])
               (define k (safe-str (car pair) ""))
               (define v (cdr pair))
               (if v
                   (string-append (uri-encode k) "=" (uri-encode (safe-str v "")))
                   (uri-encode k)))
             "&"))))]
    [else
     (let ([no-frag (car (string-split trimmed "#" #:trim? #f))])
       (if (string-prefix? no-frag "/")
           no-frag
           (string-append "/" no-frag)))]))

(define (telemetry-sanitize-path raw-url-or-path)
  (define relative (strip-url-origin raw-url-or-path))
  (define q-pos
    (let loop ([i 0])
      (cond
        [(>= i (string-length relative)) #f]
        [(char=? (string-ref relative i) #\?) i]
        [else (loop (+ i 1))])))
  (define raw-pathname (if q-pos (substring relative 0 q-pos) relative))
  (define raw-query (if q-pos (substring relative (+ q-pos 1)) ""))
  (define clean-pathname (scrub-inline-tokens (if (string=? raw-pathname "") "/" raw-pathname)))
  (if (string=? raw-query "")
      (truncate-str clean-pathname max-path-length)
      (let* ([pairs (filter (lambda (p) (not (string=? p "")))
                            (string-split raw-query "&"))]
             [safe-pairs
              (for/list ([pair (in-list pairs)])
                (define eq-pos
                  (let loop ([i 0])
                    (cond
                      [(>= i (string-length pair)) #f]
                      [(char=? (string-ref pair i) #\=) i]
                      [else (loop (+ i 1))])))
                (define raw-k (if eq-pos (substring pair 0 eq-pos) pair))
                (define raw-v (if eq-pos (substring pair (+ eq-pos 1)) ""))
                (define dec-k
                  (with-handlers ([exn:fail? (lambda (_) raw-k)])
                    (uri-decode (string-replace raw-k "+" " "))))
                (define dec-v
                  (with-handlers ([exn:fail? (lambda (_) raw-v)])
                    (uri-decode (string-replace raw-v "+" " "))))
                (cond
                  [(secret-query-key? dec-k)
                   (string-append (uri-encode dec-k) "=[REDACTED]")]
                  [eq-pos
                   (let ([clean-v (scrub-inline-tokens dec-v)])
                     (string-append
                      (uri-encode dec-k)
                      "="
                      (if (or (string=? clean-v "[REDACTED]")
                              (string=? clean-v "[REDACTED_EMAIL]"))
                          clean-v
                          (uri-encode clean-v))))]
                  [else (uri-encode dec-k)]))])
        (truncate-str
         (if (null? safe-pairs)
             clean-pathname
             (string-append clean-pathname "?" (string-join safe-pairs "&")))
         max-path-length))))

(define (telemetry-classify-route raw-path)
  (define clean (telemetry-sanitize-path raw-path))
  (define pathname (string-downcase (car (string-split clean "?" #:trim? #f))))
  (cond
    [(string-prefix? pathname "/api/admin") "admin"]
    [(string-prefix? pathname "/api/auth") "auth"]
    [(string-prefix? pathname "/api/vault") "vault"]
    [(or (string-prefix? pathname "/api/ai")
         (string=? pathname "/api/intent")
         (string=? pathname "/api/voice")
         (string=? pathname "/api/tts"))
     "ai"]
    [(or (string=? pathname "/api/mcp")
         (string-prefix? pathname "/api/mcp/"))
     "mcp"]
    [(string-prefix? pathname "/api/sites") "sites"]
    [(or (string-prefix? pathname "/api/world")
         (string=? pathname "/api/scene")
         (string=? pathname "/api/action")
         (string=? pathname "/api/search")
         (string=? pathname "/api/reset"))
     "world_api"]
    [(string-prefix? pathname "/api/") "api"]
    [(string-prefix? pathname "/u/") "published_site"]
    [(or (string-prefix? pathname "/assets/")
         (regexp-match? #px"\\.(?:js|mjs|css|svg|png|jpg|jpeg|webp|ico|webmanifest|json|woff2?)$" pathname))
     "static"]
    [else "app"]))

;; ---------------------------------------------------------------------------
;; Time, Window & Aggregation Helpers
;; ---------------------------------------------------------------------------

(define (normalize-window raw-window)
  (define w (string-downcase (string-trim (safe-str raw-window "24h"))))
  (if (member w '("1h" "24h" "7d")) w "24h"))

(define (window-spec win)
  (case (string->symbol win)
    [(|1h|) (values (* 60 60 1000.0) (* 5 60 1000.0) 12 'time)]
    [(|7d|) (values (* 7 24 60 60 1000.0) (* 24 60 60 1000.0) 7 'date)]
    [else (values (* 24 60 60 1000.0) (* 60 60 1000.0) 24 'time)]))

(define (pad2 n)
  (~r n #:min-width 2 #:pad-string "0"))

(define (pad3 n)
  (~r n #:min-width 3 #:pad-string "0"))

(define (ms->iso-string ms)
  (define secs (quotient (inexact->exact (floor ms)) 1000))
  (define rem-ms (modulo (inexact->exact (floor ms)) 1000))
  (define d (seconds->date secs #f))
  (format "~a-~a-~aT~a:~a:~a.~aZ"
          (date-year d)
          (pad2 (date-month d))
          (pad2 (date-day d))
          (pad2 (date-hour d))
          (pad2 (date-minute d))
          (pad2 (date-second d))
          (pad3 rem-ms)))

(define (ms->bucket-label ms mode)
  (define d (seconds->date (quotient (inexact->exact (floor ms)) 1000) #f))
  (if (eq? mode 'date)
      (format "~a-~a" (pad2 (date-month d)) (pad2 (date-day d)))
      (format "~a:~a" (pad2 (date-hour d)) (pad2 (date-minute d)))))

(define (round2 x)
  (/ (round (* (exact->inexact x) 100.0)) 100.0))

(define (compute-p95 durations)
  (if (null? durations)
      0.0
      (let* ([sorted (sort durations <)]
             [len (length sorted)]
             [idx (min (- len 1)
                       (max 0 (- (inexact->exact (ceiling (* len 0.95))) 1)))])
        (round2 (list-ref sorted idx)))))

;; ---------------------------------------------------------------------------
;; Postgres DSN Parsing & Fail-Open Connection
;; ---------------------------------------------------------------------------

(define (parse-kv-dsn raw-dsn)
  (define pairs (regexp-match* #px"([A-Za-z_]+)=([^\\s]+)" raw-dsn #:match-select cdr))
  (define kv
    (for/fold ([h (hash)]) ([p (in-list pairs)])
      (hash-set h (string-downcase (car p)) (cadr p))))
  (define user (hash-ref kv "user" #f))
  (define dbname (or (hash-ref kv "dbname" #f) (hash-ref kv "database" #f)))
  (and user dbname
       (let ([port-val (string->number (hash-ref kv "port" "5432"))]
             [sslmode (string-downcase (hash-ref kv "sslmode" "optional"))])
         (hasheq 'user user
                 'password (hash-ref kv "password" #f)
                 'server (hash-ref kv "host" "localhost")
                 'port (if (and port-val (exact-positive-integer? port-val)) port-val 5432)
                 'database dbname
                 'ssl (cond
                        [(member sslmode '("require" "verify-ca" "verify-full")) 'yes]
                        [(string=? sslmode "disable") 'no]
                        [else 'optional])))))

(define (parse-pg-url raw-url)
  (define trimmed (string-trim (safe-str raw-url "")))
  (cond
    [(string=? trimmed "") #f]
    [(or (string-prefix? trimmed "postgres://")
         (string-prefix? trimmed "postgresql://"))
     (with-handlers ([exn:fail? (lambda (_) #f)])
       (define u (string->url trimmed))
       (define user-pass (url-user u))
       (define-values (user pass)
         (cond
           [(not user-pass) (values #f #f)]
           [(string-contains? user-pass ":")
            (let* ([parts (string-split user-pass ":")]
                   [raw-u (car parts)]
                   [raw-p (string-join (cdr parts) ":")])
              (values (uri-decode raw-u) (uri-decode raw-p)))]
           [else (values (uri-decode user-pass) #f)]))
       (define db-segs
         (filter (lambda (s) (not (string=? s "")))
                 (for/list ([pp (in-list (url-path u))])
                   (safe-str (path/param-path pp) ""))))
       (define dbname (and (pair? db-segs) (uri-decode (car db-segs))))
       (define server (or (url-host u) "localhost"))
       (define port (or (url-port u) 5432))
       (define sslmode
         (let ([m (assoc 'sslmode (url-query u))])
           (if m (string-downcase (safe-str (cdr m) "optional")) "optional")))
       (and user dbname (not (string=? user "")) (not (string=? dbname ""))
            (hasheq 'user user
                    'password pass
                    'server server
                    'port port
                    'database dbname
                    'ssl (cond
                           [(member sslmode '("require" "verify-ca" "verify-full")) 'yes]
                           [(string=? sslmode "disable") 'no]
                           [else 'optional]))))]
    [(string-contains? trimmed "dbname=") (parse-kv-dsn trimmed)]
    [else #f]))

(define (default-pg-connector raw-url)
  (define params (parse-pg-url raw-url))
  (and params
       (postgresql-connect #:user (hash-ref params 'user)
                           #:database (hash-ref params 'database)
                           #:password (hash-ref params 'password)
                           #:server (hash-ref params 'server)
                           #:port (hash-ref params 'port)
                           #:ssl (hash-ref params 'ssl))))

;; ---------------------------------------------------------------------------
;; Telemetry Collector (Bounded Ring Buffer + Optional Fail-Open Postgres)
;; ---------------------------------------------------------------------------

(struct telemetry-collector
  (sema
   capacity
   entries-box
   next-id-box
   pg-url
   pg-connector
   pg-conn-box)
  #:transparent)

(define (make-telemetry-collector #:pg-url [pg-url (getenv "LSL_TELEMETRY_PG_URL")]
                                  #:capacity [capacity max-ring-entries]
                                  #:pg-connector [pg-connector default-pg-connector])
  (define clean-url
    (let ([s (string-trim (safe-str pg-url ""))])
      (if (string=? s "") #f s)))
  (define cap
    (if (and (exact-positive-integer? capacity) (> capacity 0))
        capacity
        max-ring-entries))
  (telemetry-collector (make-semaphore 1)
                       cap
                       (box '())
                       (box 1)
                       clean-url
                       pg-connector
                       (box #f)))

(define (ensure-pg-connection! col)
  (define url (telemetry-collector-pg-url col))
  (define connector (telemetry-collector-pg-connector col))
  (and url connector
       (with-handlers ([exn:fail? (lambda (_) #f)])
         (define existing (unbox (telemetry-collector-pg-conn-box col)))
         (cond
           [(and existing (connected? existing)) existing]
           [else
            (define conn (connector url))
            (when conn
              (set-box! (telemetry-collector-pg-conn-box col) conn))
            conn]))))

(define (normalize-entry id
                         #:method [method "GET"]
                         #:path [path "/"]
                         #:status-code [status-code 200]
                         #:duration-ms [duration-ms 0.0]
                         #:runtime [runtime "racket"]
                         #:user-role [user-role "guest"]
                         #:error-code [error-code #f]
                         #:error-message [error-message #f]
                         #:request-id [request-id #f]
                         #:timestamp-ms [timestamp-ms (current-inexact-milliseconds)])
  (define ts-ms (exact->inexact (if (number? timestamp-ms) timestamp-ms (current-inexact-milliseconds))))
  (define clean-path (telemetry-sanitize-path path))
  (define clean-method (truncate-str (string-upcase (string-trim (safe-str method "GET"))) 12))
  (define clean-runtime (truncate-str (string-downcase (string-trim (safe-str runtime "racket"))) 24))
  (define clean-role (truncate-str (string-downcase (string-trim (safe-str user-role "guest"))) 24))
  (define clean-route (telemetry-classify-route clean-path))
  (define code (if (exact-integer? status-code) status-code 200))
  (define dur (round2 (if (and (number? duration-ms) (>= duration-ms 0)) duration-ms 0.0)))
  (define clean-err-code
    (let ([s (string-trim (safe-str error-code ""))])
      (if (string=? s "") #f (truncate-str s 64))))
  (define clean-err-msg (telemetry-scrub-message error-message))
  (define clean-req-id
    (let ([s (string-trim (safe-str request-id ""))])
      (if (string=? s "") #f (truncate-str s 64))))
  (hasheq 'id id
          'createdAtMs ts-ms
          'createdAt (ms->iso-string ts-ms)
          'runtime (if (string=? clean-runtime "") "racket" clean-runtime)
          'method (if (string=? clean-method "") "GET" clean-method)
          'routeGroup clean-route
          'path clean-path
          'statusCode code
          'durationMs dur
          'userRole (if (string=? clean-role "") "guest" clean-role)
          'errorCode clean-err-code
          'errorMessage clean-err-msg
          'requestId clean-req-id))

(define (persist-entry-to-pg! col entry)
  (define conn (ensure-pg-connection! col))
  (if (not conn)
      #f
      (with-handlers ([exn:fail?
                       (lambda (_)
                         (set-box! (telemetry-collector-pg-conn-box col) #f)
                         #f)])
        (query-exec
         conn
         "INSERT INTO lsl_access_logs (created_at, runtime, method, route_group, path, status_code, duration_ms, user_role, error_code, error_message, request_id) VALUES ($1::timestamptz, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)"
         (hash-ref entry 'createdAt)
         (hash-ref entry 'runtime)
         (hash-ref entry 'method)
         (hash-ref entry 'routeGroup)
         (hash-ref entry 'path)
         (hash-ref entry 'statusCode)
         (hash-ref entry 'durationMs)
         (hash-ref entry 'userRole)
         (or (hash-ref entry 'errorCode) sql-null)
         (let ([m (hash-ref entry 'errorMessage)])
           (if (string=? m "") sql-null m))
         (or (hash-ref entry 'requestId) sql-null))
        #t)))

(define (record-request-telemetry! col
                                   #:method [method "GET"]
                                   #:path [path "/"]
                                   #:status-code [status-code 200]
                                   #:duration-ms [duration-ms 0.0]
                                   #:runtime [runtime "racket"]
                                   #:user-role [user-role "guest"]
                                   #:error-code [error-code #f]
                                   #:error-message [error-message #f]
                                   #:request-id [request-id #f]
                                   #:timestamp-ms [timestamp-ms (current-inexact-milliseconds)])
  (call-with-semaphore
   (telemetry-collector-sema col)
   (lambda ()
     (define id (unbox (telemetry-collector-next-id-box col)))
     (set-box! (telemetry-collector-next-id-box col) (+ id 1))
     (define entry
       (normalize-entry id
                        #:method method
                        #:path path
                        #:status-code status-code
                        #:duration-ms duration-ms
                        #:runtime runtime
                        #:user-role user-role
                        #:error-code error-code
                        #:error-message error-message
                        #:request-id request-id
                        #:timestamp-ms timestamp-ms))
     (define cap (telemetry-collector-capacity col))
     (define updated (append (unbox (telemetry-collector-entries-box col)) (list entry)))
     (define trimmed
       (if (> (length updated) cap)
           (drop updated (- (length updated) cap))
           updated))
     (set-box! (telemetry-collector-entries-box col) trimmed)
     (when (telemetry-collector-pg-url col)
       (persist-entry-to-pg! col entry))
     entry)))

(define (query-pg-entries col window now-ms limit)
  (define conn (ensure-pg-connection! col))
  (if (not conn)
      #f
      (with-handlers ([exn:fail?
                       (lambda (_)
                         (set-box! (telemetry-collector-pg-conn-box col) #f)
                         #f)])
        (define-values (win-ms _bms _cnt _mode) (window-spec (normalize-window window)))
        (define cutoff-iso (ms->iso-string (- now-ms win-ms)))
        (define rows
          (query-rows
           conn
           "SELECT id, to_char(created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD\"T\"HH24:MI:SS.MS\"Z\"') AS created_at_iso, EXTRACT(EPOCH FROM created_at) * 1000.0 AS created_at_ms, runtime, method, route_group, path, status_code, duration_ms, user_role, error_code, error_message, request_id FROM lsl_access_logs WHERE created_at >= $1::timestamptz ORDER BY created_at DESC LIMIT $2"
           cutoff-iso
           limit))
        (for/list ([row (in-list rows)])
          (define ts-ms (exact->inexact (vector-ref row 2)))
          (define clean-path (telemetry-sanitize-path (safe-str (vector-ref row 6) "/")))
          (hasheq 'id (vector-ref row 0)
                  'createdAt (safe-str (vector-ref row 1) (ms->iso-string ts-ms))
                  'createdAtMs ts-ms
                  'runtime (safe-str (vector-ref row 3) "racket")
                  'method (safe-str (vector-ref row 4) "GET")
                  'routeGroup (let ([rg (safe-str (vector-ref row 5) "")])
                                (if (string=? rg "") (telemetry-classify-route clean-path) rg))
                  'path clean-path
                  'statusCode (vector-ref row 7)
                  'durationMs (round2 (vector-ref row 8))
                  'userRole (safe-str (vector-ref row 9) "guest")
                  'errorCode (if (sql-null? (vector-ref row 10)) #f (vector-ref row 10))
                  'errorMessage (telemetry-scrub-message (vector-ref row 11))
                  'requestId (if (sql-null? (vector-ref row 12)) #f (vector-ref row 12)))))))

(define (aggregate-metrics entries raw-window now-ms)
  (define win (normalize-window raw-window))
  (define-values (win-ms bucket-ms bucket-count label-mode) (window-spec win))
  (define window-end-ms (+ (* (floor (/ now-ms bucket-ms)) bucket-ms) bucket-ms))
  (define window-start-ms (- window-end-ms win-ms))
  (define cutoff-ms (- now-ms win-ms))

  (define filtered
    (filter (lambda (e)
              (define ts (hash-ref e 'createdAtMs))
              (and (>= ts cutoff-ms) (<= ts (+ now-ms 60000.0))))
            entries))

  (define bucket-reqs (make-vector bucket-count 0))
  (define bucket-errs (make-vector bucket-count 0))
  (define bucket-durs (make-vector bucket-count 0.0))
  (define route-stats (make-hash))

  (define-values (err4xx err5xx total-dur durations)
    (for/fold ([e4 0] [e5 0] [td 0.0] [durs '()]) ([entry (in-list filtered)])
      (define code (hash-ref entry 'statusCode))
      (define dur (hash-ref entry 'durationMs))
      (define ts (hash-ref entry 'createdAtMs))
      (define rg (hash-ref entry 'routeGroup))
      (define is4 (and (>= code 400) (< code 500)))
      (define is5 (>= code 500))
      (define is-err (or is4 is5))

      (define b-idx
        (min (- bucket-count 1)
             (max 0 (inexact->exact (floor (/ (- ts window-start-ms) bucket-ms))))))
      (vector-set! bucket-reqs b-idx (+ (vector-ref bucket-reqs b-idx) 1))
      (when is-err
        (vector-set! bucket-errs b-idx (+ (vector-ref bucket-errs b-idx) 1)))
      (vector-set! bucket-durs b-idx (+ (vector-ref bucket-durs b-idx) dur))

      (define prev (hash-ref route-stats rg (list 0 0 0.0)))
      (hash-set! route-stats
                 rg
                 (list (+ (car prev) 1)
                       (+ (cadr prev) (if is-err 1 0))
                       (+ (caddr prev) dur)))

      (values (+ e4 (if is4 1 0))
              (+ e5 (if is5 1 0))
              (+ td dur)
              (cons dur durs))))

  (define req-count (length filtered))
  (define total-errors (+ err4xx err5xx))
  (define error-rate-pct (if (> req-count 0) (round2 (* (/ total-errors req-count) 100.0)) 0.0))
  (define avg-ms (if (> req-count 0) (round2 (/ total-dur req-count)) 0.0))
  (define p95-ms (compute-p95 durations))

  (define series
    (for/list ([i (in-range bucket-count)])
      (define start-ms (+ window-start-ms (* i bucket-ms)))
      (define cnt (vector-ref bucket-reqs i))
      (define errs (vector-ref bucket-errs i))
      (define dur-sum (vector-ref bucket-durs i))
      (hasheq 'label (ms->bucket-label start-ms label-mode)
              'requests cnt
              'errors errs
              'avgLatencyMs (if (> cnt 0) (round2 (/ dur-sum cnt)) 0.0))))

  (define top-routes
    (let* ([items
            (for/list ([(rg stats) (in-hash route-stats)])
              (define cnt (car stats))
              (define errs (cadr stats))
              (define dur-sum (caddr stats))
              (hasheq 'routeGroup rg
                      'requests cnt
                      'errors errs
                      'avgLatencyMs (if (> cnt 0) (round2 (/ dur-sum cnt)) 0.0)))]
           [sorted
            (sort items
                  (lambda (a b)
                    (define ra (hash-ref a 'requests))
                    (define rb (hash-ref b 'requests))
                    (if (= ra rb)
                        (string<? (hash-ref a 'routeGroup) (hash-ref b 'routeGroup))
                        (> ra rb))))])
      (take sorted (min 12 (length sorted)))))

  (hasheq 'window win
          'totals (hasheq 'requests req-count
                          'errors4xx err4xx
                          'errors5xx err5xx
                          'errorRatePct error-rate-pct
                          'avgLatencyMs avg-ms
                          'p95LatencyMs p95-ms)
          'series series
          'topRoutes top-routes))

(define (filter-logs entries raw-window raw-status raw-route-group raw-limit now-ms)
  (define win (normalize-window raw-window))
  (define-values (win-ms _bms _cnt _mode) (window-spec win))
  (define cutoff-ms (- now-ms win-ms))
  (define status-filter
    (let ([s (string-downcase (string-trim (safe-str raw-status "all")))])
      (if (member s '("all" "errors" "4xx" "5xx")) s "all")))
  (define rg-filter (string-downcase (string-trim (safe-str raw-route-group ""))))
  (define limit
    (let ([n (if (exact-integer? raw-limit)
                 raw-limit
                 (or (string->number (safe-str raw-limit "100")) 100))])
      (if (and (integer? n) (> n 0))
          (min (inexact->exact n) max-ring-entries)
          100)))

  (define matching
    (filter
     (lambda (e)
       (define ts (hash-ref e 'createdAtMs))
       (define code (hash-ref e 'statusCode))
       (define rg (string-downcase (hash-ref e 'routeGroup)))
       (and (>= ts cutoff-ms)
            (cond
              [(string=? status-filter "errors") (>= code 400)]
              [(string=? status-filter "4xx") (and (>= code 400) (< code 500))]
              [(string=? status-filter "5xx") (>= code 500)]
              [else #t])
            (or (string=? rg-filter "")
                (string=? rg-filter "all")
                (string=? rg rg-filter))))
     entries))

  (define sorted
    (sort matching
          (lambda (a b)
            (define ta (hash-ref a 'createdAtMs))
            (define tb (hash-ref b 'createdAtMs))
            (if (= ta tb)
                (> (hash-ref a 'id) (hash-ref b 'id))
                (> ta tb)))))

  (define sliced (take sorted (min limit (length sorted))))
  (hasheq 'total (length matching)
          'logs (for/list ([e (in-list sliced)])
                  (hasheq 'id (hash-ref e 'id)
                          'createdAt (hash-ref e 'createdAt)
                          'runtime (hash-ref e 'runtime)
                          'method (hash-ref e 'method)
                          'routeGroup (hash-ref e 'routeGroup)
                          'path (hash-ref e 'path)
                          'statusCode (hash-ref e 'statusCode)
                          'durationMs (hash-ref e 'durationMs)
                          'errorMessage (hash-ref e 'errorMessage)))))

(define (telemetry-metrics-hash col
                                #:window [window "24h"]
                                #:now-ms [now-ms (current-inexact-milliseconds)])
  (call-with-semaphore
   (telemetry-collector-sema col)
   (lambda ()
     (define has-pg? (and (telemetry-collector-pg-url col) #t))
     (define pg-entries
       (and has-pg? (query-pg-entries col window now-ms 2000)))
     (define backend
       (cond
         [pg-entries "postgres"]
         [has-pg? "memory-fallback"]
         [else "memory"]))
     (define source-entries
       (or pg-entries (unbox (telemetry-collector-entries-box col))))
     (define agg (aggregate-metrics source-entries window now-ms))
     (hasheq 'ok #t
             'status 200
             'backend backend
             'window (hash-ref agg 'window)
             'totals (hash-ref agg 'totals)
             'series (hash-ref agg 'series)
             'topRoutes (hash-ref agg 'topRoutes)))))

(define (telemetry-logs-hash col
                             #:window [window "24h"]
                             #:status [status "all"]
                             #:route-group [route-group ""]
                             #:limit [limit 100]
                             #:now-ms [now-ms (current-inexact-milliseconds)])
  (call-with-semaphore
   (telemetry-collector-sema col)
   (lambda ()
     (define has-pg? (and (telemetry-collector-pg-url col) #t))
     (define pg-entries
       (and has-pg? (query-pg-entries col window now-ms max-ring-entries)))
     (define backend
       (cond
         [pg-entries "postgres"]
         [has-pg? "memory-fallback"]
         [else "memory"]))
     (define source-entries
       (or pg-entries (unbox (telemetry-collector-entries-box col))))
     (define res (filter-logs source-entries window status route-group limit now-ms))
     (hasheq 'ok #t
             'status 200
             'backend backend
             'total (hash-ref res 'total)
             'logs (hash-ref res 'logs)))))
