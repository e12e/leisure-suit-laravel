#lang racket/base

(require rackunit
         db
         json
         net/url
         racket/file
         racket/promise
         web-server/http
         (except-in "../core/world.rkt" world-spec)
         "../core/actions.rkt"
         "../core/rulebooks.rkt"
         "../adapters/ai/stt.rkt"
         "../adapters/ai/intent.rkt"
         "../adapters/ai/pipeline.rkt"
         "../adapters/server/db.rkt"
         "../adapters/server/http.rkt"
         "../adapters/server/main.rkt"
         (only-in "../examples/leftys-crud-bar.lsl" world-spec))

;; ---------------------------------------------------------------------------
;; Voice & NL Pipeline Round-Trip Tests (STT + Intent + Deterministic Gate)
;; Synthetic TTS moved on-device to browser mesm-tts WASM (ADR 0028).
;; ---------------------------------------------------------------------------

(test-case "run-voice-turn STT failure returns 422 without mutating state"
  (define st0 (make-initial-state world-spec))
  (define intent-called? #f)
  (define turn
    (run-voice-turn st0
                    "bad.wav"
                    #:stt-fn (lambda (_p) (stt-result #f "" "whisper-cli failed (2): bad wav"))
                    #:intent-fn (lambda (_s _t)
                                  (set! intent-called? #t)
                                  (intent-result #f #f 'rejected #f "nope"))))
  (check-false (hash-ref turn 'ok))
  (check-equal? (hash-ref turn 'status) 422)
  (check-false intent-called?)
  (check-false (hash-ref turn 'result))
  (check-equal? (hash-ref turn 'state) st0)
  (check-equal? (hash-ref turn 'messages) '("whisper-cli failed (2): bad wav")))

(test-case "run-nl-turn intent rejection returns 400 without mutating state"
  (define st0 (make-initial-state world-spec))
  (define turn
    (run-nl-turn st0
                 "drop table drinks;"
                 #:intent-fn (lambda (s text)
                               (parse-intent-with-llm
                                s text
                                #:chat-fn (lambda (_m _msgs _schema)
                                            "{\"verb\":\"order\",\"direct\":\"drink\",\"indirect\":null,\"name\":\"drop table drinks;\"}")
                                #:fallback? #f))))
  (check-false (hash-ref turn 'ok))
  (check-equal? (hash-ref turn 'status) 400)
  (check-false (hash-ref turn 'result))
  (check-equal? (hash-ref turn 'state) st0))

(test-case "run-voice-turn unauthenticated 'pour me a martini' -> 401 'Show some ID.'"
  (define st0 (make-initial-state world-spec))
  (define go-res (execute-action st0 (action 'go 'west #f (hasheq))))
  (check-true (action-result-ok? go-res))
  (define st-bar (action-result-state go-res))
  (check-equal? (world-state-current-room st-bar) 'leftys-bar)
  (check-false (world-flag st-bar 'authenticated #f))

  (define (mock-stt path)
    (check-equal? path "pour-martini.wav")
    (stt-result #t "pour me a martini" #f))
  (define (mock-intent state text)
    (parse-intent-with-llm
     state text
     #:chat-fn (lambda (_m _msgs _schema)
                 "{\"verb\":\"order\",\"direct\":\"drink\",\"indirect\":null,\"name\":\"Velvet Martini\"}")))

  (define turn
    (run-voice-turn st-bar
                    "pour-martini.wav"
                    #:stt-fn mock-stt
                    #:intent-fn mock-intent))

  (check-false (hash-ref turn 'ok))
  (check-equal? (hash-ref turn 'status) 401)
  (check-equal? (hash-ref turn 'messages) '("Show some ID."))
  (check-equal? (hash-ref turn 'state) st-bar)
  (check-equal? (world-related-to (hash-ref turn 'state) 'tab 'larry) '()))

(test-case "run-voice-turn authenticated 'order a drink' -> 201 + Tab relation"
  (define st0 (make-initial-state world-spec))
  (define r1 (execute-action st0 (action 'take 'id-card #f (hasheq))))
  (define r2 (execute-action (action-result-state r1) (action 'use 'id-card #f (hasheq))))
  (define r3 (execute-action (action-result-state r2) (action 'go 'west #f (hasheq))))
  (define st-auth-bar (action-result-state r3))
  (check-true (world-flag st-auth-bar 'authenticated #f))
  (check-equal? (world-state-current-room st-auth-bar) 'leftys-bar)

  (define (mock-stt path)
    (check-equal? path "order-drink.wav")
    (stt-result #t "order a drink" #f))
  (define (mock-intent state text)
    (parse-intent-with-llm
     state text
     #:chat-fn (lambda (_m _msgs _schema)
                 "{\"verb\":\"order\",\"direct\":\"drink\",\"indirect\":null,\"name\":\"Gimlet\"}")))

  (define turn
    (run-voice-turn st-auth-bar
                    "order-drink.wav"
                    #:stt-fn mock-stt
                    #:intent-fn mock-intent))

  (check-true (hash-ref turn 'ok))
  (check-equal? (hash-ref turn 'status) 201)
  (define next-state (hash-ref turn 'state))
  (define tab-drinks (world-related-to next-state 'tab 'larry))
  (check-equal? (length tab-drinks) 1)
  (define created-drink (world-get-thing next-state (car tab-drinks)))
  (check-not-false created-drink)
  (check-equal? (thing-inst-name created-drink) "Gimlet"))

;; ---------------------------------------------------------------------------
;; Server Intent & Voice Handler Integration Tests
;; ---------------------------------------------------------------------------

(define (make-test-request method-str path-str [body #f])
  (define body-bytes
    (cond
      [(not body) #f]
      [(bytes? body) body]
      [(string? body) (string->bytes/utf-8 body)]
      [else (jsexpr->bytes body)]))
  (define headers
    (if (and body (not (bytes? body)))
        (list (make-header #"Content-Type" #"application/json"))
        '()))
  (make-request (string->bytes/utf-8 method-str)
                (string->url path-str)
                headers
                (delay '())
                body-bytes
                "127.0.0.1"
                8080
                "127.0.0.1"))

(define (response-json resp)
  (define out (open-output-bytes))
  ((response-output resp) out)
  (bytes->jsexpr (get-output-bytes out)))

(test-case "make-server-intent-handler and make-server-voice-handler HTTP integration"
  (define st0 (make-initial-state world-spec))
  (define seen-temp-path #f)
  (define voice-handler
    (make-server-voice-handler
     #:stt-fn (lambda (path)
                (set! seen-temp-path path)
                (check-true (file-exists? path))
                (check-equal? (file->bytes path) #"RIFF-FAKE-WAV")
                (stt-result #t "take id card" #f))
     #:use-llm? #f))

  (define direct-res (voice-handler st0 #"RIFF-FAKE-WAV"))
  (check-true (action-result? direct-res))
  (check-true (action-result-ok? direct-res))
  (check-equal? (action-result-status direct-res) 200)
  (check-not-false seen-temp-path)
  (check-false (file-exists? seen-temp-path))

  (define empty-res (voice-handler st0 #""))
  (check-false (action-result-ok? empty-res))
  (check-equal? (action-result-status empty-res) 400)

  (define conn (open-world-db ":memory:" world-spec))
  (dynamic-wind
    void
    (lambda ()
      (define intent-handler (make-server-intent-handler #:use-llm? #f))
      (define req-voice-handler (make-request-voice-handler voice-handler))
      (define http-handler
        (make-lsl-handler world-spec
                          conn
                          #:ai-intent-fn intent-handler
                          #:ai-voice-fn req-voice-handler))

      (define r-voice
        (http-handler (make-test-request "POST" "/api/voice" #"RIFF-FAKE-WAV")))
      (check-equal? (response-code r-voice) 200)
      (define j-voice (response-json r-voice))
      (check-true (hash-ref j-voice 'ok))

      (define r-intent
        (http-handler (make-test-request "POST" "/api/intent" (hasheq 'text "use id card"))))
      (check-equal? (response-code r-intent) 200)
      (define j-intent (response-json r-intent))
      (check-true (hash-ref j-intent 'ok))
      (check-true (hash-ref (hash-ref (hash-ref j-intent 'scene) 'flags) 'authenticated)))
    (lambda ()
      (disconnect conn))))
