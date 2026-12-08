#lang racket/base

(require rackunit
         json
         racket/string
         "../adapters/server/telemetry.rkt")

(test-case "telemetry-sanitize-path strips origin and redacts secret query parameters"
  (define dirty
    "https://user:pw@example.org/api/auth/verify?token=tok123&key=k456&secret=s789&code=112233&auth=a00&password=pw00&window=24h&q=search")
  (define clean (telemetry-sanitize-path dirty))
  (check-true (string-prefix? clean "/api/auth/verify?"))
  (check-false (string-contains? clean "tok123"))
  (check-false (string-contains? clean "k456"))
  (check-false (string-contains? clean "s789"))
  (check-false (string-contains? clean "112233"))
  (check-false (string-contains? clean "pw00"))
  (check-false (string-contains? clean "user:pw"))
  (check-true (string-contains? clean "token=[REDACTED]"))
  (check-true (string-contains? clean "key=[REDACTED]"))
  (check-true (string-contains? clean "secret=[REDACTED]"))
  (check-true (string-contains? clean "code=[REDACTED]"))
  (check-true (string-contains? clean "auth=[REDACTED]"))
  (check-true (string-contains? clean "password=[REDACTED]"))
  (check-true (string-contains? clean "window=24h"))
  (check-true (string-contains? clean "q=search"))
  (check-equal? (telemetry-sanitize-path "/u/alice@example.org/wiki")
                "/u/[REDACTED_EMAIL]/wiki"))

(test-case "telemetry-scrub-message redacts credentials, API keys, cookies, and emails"
  (define bearer-tok (string-append "Bearer " "tok" "0123456789abcdef012345"))
  (define aiza-tok (string-append "AI" "za" "TestKey01234567890123456789012345678"))
  (define sk-or-tok (string-append "sk" "-or-v1-test0123456789abcdef0123"))
  (define msg
    (format "Auth failed for bob@example.com with ~a, x-goog-api-key=~a, ~a, Cookie: lsl_session=sess12345"
            bearer-tok aiza-tok sk-or-tok))
  (define scrubbed (telemetry-scrub-message msg '("sess12345")))
  (check-false (string-contains? scrubbed "bob@example.com"))
  (check-false (string-contains? scrubbed "0123456789abcdef"))
  (check-false (string-contains? scrubbed aiza-tok))
  (check-false (string-contains? scrubbed sk-or-tok))
  (check-false (string-contains? scrubbed "sess12345"))
  (check-true (string-contains? scrubbed "[REDACTED_EMAIL]"))
  (check-true (string-contains? scrubbed "[REDACTED]")))

(test-case "telemetry-classify-route groups endpoints generically"
  (check-equal? (telemetry-classify-route "/api/admin/metrics") "admin")
  (check-equal? (telemetry-classify-route "/api/auth/login") "auth")
  (check-equal? (telemetry-classify-route "/api/vault/keys") "vault")
  (check-equal? (telemetry-classify-route "/api/intent") "ai")
  (check-equal? (telemetry-classify-route "/api/mcp") "mcp")
  (check-equal? (telemetry-classify-route "/api/action") "world_api")
  (check-equal? (telemetry-classify-route "/u/bob/notes") "published_site")
  (check-equal? (telemetry-classify-route "/app.js") "static")
  (check-equal? (telemetry-classify-route "/") "app"))

(test-case "ring buffer collector aggregates metrics, filters logs, and serializes clean JSON without Postgres"
  (define col (make-telemetry-collector #:pg-url #f #:capacity 3))
  (define now-ms 1796752800000.0)

  (record-request-telemetry! col
                             #:method "GET"
                             #:path "/api/scene?token=secret1"
                             #:status-code 200
                             #:duration-ms 10.0
                             #:timestamp-ms (- now-ms 120000.0))
  (record-request-telemetry! col
                             #:method "POST"
                             #:path "/api/auth/verify?code=999111"
                             #:status-code 401
                             #:duration-ms 20.0
                             #:error-message "Denied for alice@example.org"
                             #:timestamp-ms (- now-ms 60000.0))
  (record-request-telemetry! col
                             #:method "POST"
                             #:path "/api/intent"
                             #:status-code 502
                             #:duration-ms 120.0
                             #:error-message "Upstream timeout"
                             #:timestamp-ms (- now-ms 30000.0))
  (record-request-telemetry! col
                             #:method "POST"
                             #:path "/api/mcp"
                             #:status-code 200
                             #:duration-ms 40.0
                             #:timestamp-ms (- now-ms 10000.0))

  (define m (telemetry-metrics-hash col #:window "1h" #:now-ms now-ms))
  (check-equal? (hash-ref m 'ok) #t)
  (check-equal? (hash-ref m 'status) 200)
  (check-equal? (hash-ref m 'backend) "memory")
  (check-equal? (hash-ref m 'window) "1h")
  (define totals (hash-ref m 'totals))
  ;; Capacity=3 evicted the first /api/scene entry
  (check-equal? (hash-ref totals 'requests) 3)
  (check-equal? (hash-ref totals 'errors4xx) 1)
  (check-equal? (hash-ref totals 'errors5xx) 1)
  (check-equal? (hash-ref totals 'errorRatePct) 66.67)
  (check-equal? (hash-ref totals 'avgLatencyMs) 60.0)
  (check-equal? (hash-ref totals 'p95LatencyMs) 120.0)
  (check-equal? (length (hash-ref m 'series)) 12)
  (check-true (pair? (hash-ref m 'topRoutes)))

  ;; Ensure JSON encoding works cleanly
  (check-true (string? (jsexpr->string m)))

  (define err-logs (telemetry-logs-hash col #:window "1h" #:status "errors" #:route-group "auth" #:limit 10 #:now-ms now-ms))
  (check-equal? (hash-ref err-logs 'ok) #t)
  (check-equal? (hash-ref err-logs 'backend) "memory")
  (check-equal? (hash-ref err-logs 'total) 1)
  (define log-row (car (hash-ref err-logs 'logs)))
  (check-equal? (hash-ref log-row 'statusCode) 401)
  (check-false (string-contains? (hash-ref log-row 'path) "999111"))
  (check-false (string-contains? (hash-ref log-row 'errorMessage) "alice@example.org"))
  (check-true (string? (jsexpr->string err-logs))))

(test-case "failing Postgres connector fails open to memory-fallback without crashing"
  (define col
    (make-telemetry-collector
     #:pg-url "postgres://lsl:pass@127.0.0.1:59999/lsl"
     #:capacity 10
     #:pg-connector (lambda (_url) (error 'pg "connection refused"))))
  (define now-ms 1796752800000.0)
  (define entry
    (record-request-telemetry! col
                               #:method "GET"
                               #:path "/api/world"
                               #:status-code 500
                               #:duration-ms 55.0
                               #:error-message "DB unavailable"
                               #:timestamp-ms (- now-ms 5000.0)))
  (check-equal? (hash-ref entry 'statusCode) 500)

  (define m (telemetry-metrics-hash col #:window "24h" #:now-ms now-ms))
  (check-equal? (hash-ref m 'backend) "memory-fallback")
  (check-equal? (hash-ref (hash-ref m 'totals) 'requests) 1)

  (define l (telemetry-logs-hash col #:window "24h" #:status "5xx" #:now-ms now-ms))
  (check-equal? (hash-ref l 'backend) "memory-fallback")
  (check-equal? (hash-ref l 'total) 1))
