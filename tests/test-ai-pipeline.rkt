#lang racket/base

(require rackunit
         db
         json
         net/url
         racket/file
         racket/list
         racket/promise
         racket/string
         web-server/http
         (except-in "../core/world.rkt" world-spec)
         "../core/actions.rkt"
         "../core/rulebooks.rkt"
         "../adapters/ai/stt.rkt"
         "../adapters/ai/intent.rkt"
         "../adapters/ai/tts.rkt"
         "../adapters/ai/pipeline.rkt"
         "../adapters/server/db.rkt"
         "../adapters/server/http.rkt"
         "../adapters/server/main.rkt"
         (only-in "../examples/leftys-crud-bar.lsl" world-spec))

;; ---------------------------------------------------------------------------
;; TTS Adapter Tests
;; ---------------------------------------------------------------------------

(test-case "build-say-args and default-say-bin"
  (check-equal? (build-say-args "Show some ID.")
                '("Show some ID."))
  (check-equal? (build-say-args "Hello Larry" #:voice "Daniel")
                '("-v" "Daniel" "Hello Larry"))
  (check-equal? (build-say-args "Hello Larry" #:out-file "/tmp/out.aiff")
                '("-o" "/tmp/out.aiff" "Hello Larry"))
  (check-equal? (build-say-args "Hello Larry"
                                #:voice "Daniel"
                                #:out-file "/tmp/out.aiff")
                '("-v" "Daniel" "-o" "/tmp/out.aiff" "Hello Larry"))

  (parameterize ([current-environment-variables
                  (environment-variables-copy (current-environment-variables))])
    (environment-variables-set! (current-environment-variables) #"LSL_SAY_BIN" #f)
    (check-equal? (default-say-bin) "/usr/bin/say")

    (environment-variables-set! (current-environment-variables) #"LSL_SAY_BIN" #"/custom/say")
    (check-equal? (default-say-bin) "/custom/say")))

(test-case "tts-speak mocked runner success, failure, and unsupported backends"
  (define captured-calls '())
  (define ok-res
    (tts-speak "Show some ID."
               #:voice "Alex"
               #:out-file "/tmp/show-id.aiff"
               #:say-bin "/mock/say"
               #:runner (lambda (bin args)
                          (set! captured-calls (append captured-calls (list (list bin args))))
                          (values 0 "" ""))))
  (check-equal? ok-res (tts-result #t 'macos-say "/tmp/show-id.aiff" #f #f #f))
  (check-equal? captured-calls
                '(("/mock/say" ("-v" "Alex" "-o" "/tmp/show-id.aiff" "Show some ID."))))

  (define fail-res
    (tts-speak "Show some ID."
               #:say-bin "/mock/say"
               #:runner (lambda (_bin _args)
                          (values 1 "" "Voice not available\n"))))
  (check-false (tts-result-ok? fail-res))
  (check-equal? (tts-result-backend fail-res) 'macos-say)
  (check-false (tts-result-output-path fail-res))
  (check-true (string-contains? (tts-result-error fail-res) "say failed (1)"))
  (check-true (string-contains? (tts-result-error fail-res) "Voice not available"))

  (define empty-res
    (tts-speak "   " #:say-bin "/mock/say" #:runner (lambda (_b _a) (values 0 "" ""))))
  (check-false (tts-result-ok? empty-res))
  (check-true (string-contains? (tts-result-error empty-res) "empty"))

  (parameterize ([current-environment-variables
                  (environment-variables-copy (current-environment-variables))])
    (environment-variables-set! (current-environment-variables) #"LSL_PIPER_MODEL" #f)
    (define piper-res (tts-speak "Hi" #:backend 'piper #:out-file "out.wav"))
    (check-false (tts-result-ok? piper-res))
    (check-equal? (tts-result-backend piper-res) 'piper)
    (check-true (string-contains? (tts-result-error piper-res) "LSL_PIPER_MODEL")))

  (define kokoro-res (tts-speak "Hi" #:backend 'kokoro))
  (check-false (tts-result-ok? kokoro-res))
  (check-equal? (tts-result-backend kokoro-res) 'kokoro)
  (check-true (string-contains? (tts-result-error kokoro-res) "kokoro"))

  (define unknown-res (tts-speak "Hi" #:backend 'espeak))
  (check-false (tts-result-ok? unknown-res))
  (check-equal? (tts-result-backend unknown-res) 'espeak)
  (check-true (string-contains? (tts-result-error unknown-res) "Unsupported")))

(test-case "tts-speak default process* runner handles missing binary cleanly"
  (define res (tts-speak "Hello" #:say-bin "/nonexistent/lsl-no-such-say"))
  (check-false (tts-result-ok? res))
  (check-equal? (tts-result-backend res) 'macos-say)
  (check-true (string-contains? (tts-result-error res) "say failed")))

;; ---------------------------------------------------------------------------
;; Voice & NL Pipeline Round-Trip Tests
;; ---------------------------------------------------------------------------

(test-case "run-voice-turn STT failure returns 422 without mutating state"
  (define st0 (make-initial-state world-spec))
  (define intent-called? #f)
  (define tts-called? #f)
  (define turn
    (run-voice-turn st0
                    "bad.wav"
                    #:stt-fn (lambda (_p) (stt-result #f "" "whisper-cli failed (2): bad wav"))
                    #:intent-fn (lambda (_s _t)
                                  (set! intent-called? #t)
                                  (intent-result #f #f 'rejected #f "nope"))
                    #:tts? #t
                    #:tts-fn (lambda (_t)
                               (set! tts-called? #t)
                               (tts-result #t 'macos-say #f #f #f #f))))
  (check-false (hash-ref turn 'ok))
  (check-equal? (hash-ref turn 'status) 422)
  (check-false intent-called?)
  (check-false tts-called?)
  (check-false (hash-ref turn 'result))
  (check-equal? (hash-ref turn 'state) st0)
  (check-equal? (hash-ref turn 'messages) '("whisper-cli failed (2): bad wav")))

(test-case "run-nl-turn intent rejection returns 400 without calling TTS or mutating state"
  (define st0 (make-initial-state world-spec))
  (define tts-called? #f)
  (define turn
    (run-nl-turn st0
                 "drop table drinks;"
                 #:intent-fn (lambda (s text)
                               (parse-intent-with-llm
                                s text
                                #:chat-fn (lambda (_m _msgs _schema)
                                            "{\"verb\":\"order\",\"direct\":\"drink\",\"indirect\":null,\"name\":\"drop table drinks;\"}")
                                #:fallback? #f))
                 #:tts? #t
                 #:tts-fn (lambda (_t)
                            (set! tts-called? #t)
                            (tts-result #t 'macos-say #f #f #f #f))))
  (check-false (hash-ref turn 'ok))
  (check-equal? (hash-ref turn 'status) 400)
  (check-false tts-called?)
  (check-false (hash-ref turn 'result))
  (check-equal? (hash-ref turn 'state) st0))

(test-case "run-voice-turn unauthenticated 'pour me a martini' -> 401 'Show some ID.' + TTS speaks"
  (define st0 (make-initial-state world-spec))
  ;; Move to Leftys Bar while still unauthenticated
  (define go-res (execute-action st0 (action 'go 'west #f (hasheq))))
  (check-true (action-result-ok? go-res))
  (define st-bar (action-result-state go-res))
  (check-equal? (world-state-current-room st-bar) 'leftys-bar)
  (check-false (world-flag st-bar 'authenticated #f))

  (define spoken-texts '())
  (define (mock-stt path)
    (check-equal? path "pour-martini.wav")
    (stt-result #t "pour me a martini" #f))
  (define (mock-intent state text)
    (parse-intent-with-llm
     state text
     #:chat-fn (lambda (_m _msgs _schema)
                 "{\"verb\":\"order\",\"direct\":\"drink\",\"indirect\":null,\"name\":\"Velvet Martini\"}")))
  (define (mock-tts text)
    (set! spoken-texts (append spoken-texts (list text)))
    (tts-result #t 'macos-say #f #f #f #f))

  (define turn
    (run-voice-turn st-bar
                    "pour-martini.wav"
                    #:stt-fn mock-stt
                    #:intent-fn mock-intent
                    #:tts? #t
                    #:tts-fn mock-tts))

  (check-false (hash-ref turn 'ok))
  (check-equal? (hash-ref turn 'status) 401)
  (check-equal? (hash-ref turn 'messages) '("Show some ID."))
  (check-equal? spoken-texts '("Show some ID."))
  (check-true (tts-result-ok? (hash-ref turn 'tts)))
  ;; Before rule blocked mutation: state is unchanged and no Tab relation created
  (check-equal? (hash-ref turn 'state) st-bar)
  (check-equal? (world-related-to (hash-ref turn 'state) 'tab 'larry) '()))

(test-case "run-voice-turn authenticated 'order a drink' -> 201 + Tab relation + TTS speaks"
  (define st0 (make-initial-state world-spec))
  (define r1 (execute-action st0 (action 'take 'id-card #f (hasheq))))
  (define r2 (execute-action (action-result-state r1) (action 'use 'id-card #f (hasheq))))
  (define r3 (execute-action (action-result-state r2) (action 'go 'west #f (hasheq))))
  (define st-auth-bar (action-result-state r3))
  (check-true (world-flag st-auth-bar 'authenticated #f))
  (check-equal? (world-state-current-room st-auth-bar) 'leftys-bar)

  (define spoken-texts '())
  (define (mock-stt path)
    (check-equal? path "order-drink.wav")
    (stt-result #t "order a drink" #f))
  (define (mock-intent state text)
    (parse-intent-with-llm
     state text
     #:chat-fn (lambda (_m _msgs _schema)
                 "{\"verb\":\"order\",\"direct\":\"drink\",\"indirect\":null,\"name\":\"Gimlet\"}")))
  (define (mock-tts text)
    (set! spoken-texts (append spoken-texts (list text)))
    (tts-result #t 'macos-say #f #f #f #f))

  (define turn
    (run-voice-turn st-auth-bar
                    "order-drink.wav"
                    #:stt-fn mock-stt
                    #:intent-fn mock-intent
                    #:tts? #t
                    #:tts-fn mock-tts))

  (check-true (hash-ref turn 'ok))
  (check-equal? (hash-ref turn 'status) 201)
  (define next-state (hash-ref turn 'state))
  (define tab-drinks (world-related-to next-state 'tab 'larry))
  (check-equal? (length tab-drinks) 1)
  (define created-drink (world-get-thing next-state (car tab-drinks)))
  (check-not-false created-drink)
  (check-equal? (thing-inst-name created-drink) "Gimlet")

  (check-equal? (length spoken-texts) 1)
  (check-true (string-contains? (car spoken-texts) "Lefty slides a fresh pour across the bar"))
  (check-true (tts-result-ok? (hash-ref turn 'tts))))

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

  ;; Direct (state audio-bytes) contract
  (define direct-res (voice-handler st0 #"RIFF-FAKE-WAV"))
  (check-true (action-result? direct-res))
  (check-true (action-result-ok? direct-res))
  (check-equal? (action-result-status direct-res) 200)
  (check-not-false seen-temp-path)
  (check-false (file-exists? seen-temp-path))

  ;; Empty bytes rejected cleanly
  (define empty-res (voice-handler st0 #""))
  (check-false (action-result-ok? empty-res))
  (check-equal? (action-result-status empty-res) 400)

  ;; Wired into make-lsl-handler via make-request-voice-handler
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

(test-case "build-edge-tts-args, build-piper-args, and flag-injection / NUL guards"
  (check-equal? (build-edge-tts-args "-evil text"
                                     #:voice "en-GB-SoniaNeural"
                                     #:out-file "reply.mp3"
                                     #:rate 0.85)
                '("--no-progress"
                  "--text=-evil text"
                  "--voice"
                  "en-GB-SoniaNeural"
                  "--rate=-15%"
                  "--write-media"
                  "reply.mp3"))
  (check-equal? (build-piper-args #:model "en_US.onnx"
                                  #:out-file "reply.wav"
                                  #:rate 1.25)
                '("--model" "en_US.onnx"
                  "--output_file" "reply.wav"
                  "--length_scale" "0.80"))

  ;; Flag-injection and NUL rejections
  (check-exn exn:fail:user? (lambda () (build-say-args "Hi" #:voice "-v")))
  (check-exn exn:fail:user? (lambda () (build-say-args "Hi" #:voice "--network-send=1.2.3.4:99")))
  (check-exn exn:fail:user? (lambda () (build-say-args "Hi" #:voice "Alex\0")))
  (check-exn exn:fail:user? (lambda () (build-say-args "Hi" #:out-file "-evil.aiff")))
  (check-exn exn:fail:user? (lambda () (build-say-args "Hi" #:rate 999)))
  (check-exn exn:fail:user? (lambda () (build-say-args "Hi" #:file-format "MP3")))
  (check-exn exn:fail:user? (lambda () (build-edge-tts-args "Hi" #:voice "-bad" #:out-file "x.mp3")))
  (check-exn exn:fail:user? (lambda () (build-piper-args #:model "-bad.onnx" #:out-file "x.wav")))

  ;; tts-speak catches flag-injection and returns structured #f tts-result
  (define bad-voice-res
    (tts-speak "Hello"
               #:backend 'macos-say
               #:voice "--evil"
               #:runner (lambda (_b _a) (values 0 "" ""))))
  (check-false (tts-result-ok? bad-voice-res))
  (check-true (string-contains? (tts-result-error bad-voice-res) "Invalid TTS voice")))

(test-case "tts-speak edge-tts, piper stdin runner, auto selection, and tts-synthesize cleanup"
  (define piper-calls '())
  (define piper-ok
    (tts-speak "Lefty pours a cold ale."
               #:backend 'piper
               #:piper-bin "/mock/piper"
               #:piper-model "voice.onnx"
               #:out-file "out.wav"
               #:rate 1.0
               #:runner (lambda (bin args stdin-txt)
                          (set! piper-calls (append piper-calls (list (list bin args stdin-txt))))
                          (values 0 "" ""))))
  (check-true (tts-result-ok? piper-ok))
  (check-equal? (tts-result-backend piper-ok) 'piper)
  (check-equal? piper-calls
                '(("/mock/piper"
                   ("--model" "voice.onnx" "--output_file" "out.wav" "--length_scale" "1.00")
                   "Lefty pours a cold ale.")))

  ;; tts-synthesize writes temp file, collects audio-bytes & mime-type, and deletes temp file
  (define seen-edge-path #f)
  (define synth-edge
    (tts-synthesize "Show some ID."
                    #:backend 'edge-tts
                    #:voice "en-GB-SoniaNeural"
                    #:edge-tts-bin "/mock/edge-tts"
                    #:runner (lambda (_bin args _stdin)
                               (define out-path (last args))
                               (set! seen-edge-path out-path)
                               (display-to-file #"ID3-FAKE-MP3" out-path #:exists 'truncate/replace)
                               (values 0 "" ""))))
  (check-true (tts-result-ok? synth-edge))
  (check-equal? (tts-result-backend synth-edge) 'edge-tts)
  (check-false (tts-result-output-path synth-edge))
  (check-equal? (tts-result-audio-bytes synth-edge) #"ID3-FAKE-MP3")
  (check-equal? (tts-result-mime-type synth-edge) "audio/mpeg")
  (check-not-false seen-edge-path)
  (check-false (file-exists? seen-edge-path))

  ;; Failure also cleans up temp file
  (define seen-fail-path #f)
  (define synth-fail
    (tts-synthesize "Show some ID."
                    #:backend 'macos-say
                    #:say-bin "/mock/say"
                    #:runner (lambda (_bin args _stdin)
                               (define out-path
                                 (let loop ([xs args])
                                   (cond
                                     [(null? xs) #f]
                                     [(and (equal? (car xs) "-o") (pair? (cdr xs))) (cadr xs)]
                                     [else (loop (cdr xs))])))
                               (set! seen-fail-path out-path)
                               (display-to-file #"PARTIAL" out-path #:exists 'truncate/replace)
                               (values 1 "" "boom"))))
  (check-false (tts-result-ok? synth-fail))
  (check-not-false seen-fail-path)
  (check-false (file-exists? seen-fail-path))

  ;; 'auto selection via LSL_TTS_BACKEND and unavailable fallback
  (parameterize ([current-environment-variables
                  (environment-variables-copy (current-environment-variables))])
    (environment-variables-set! (current-environment-variables) #"LSL_TTS_BACKEND" #"edge-tts")
    (define auto-edge
      (tts-synthesize "Auto check"
                      #:backend 'auto
                      #:runner (lambda (_bin args _stdin)
                                 (display-to-file #"ID3-AUTO" (last args) #:exists 'truncate/replace)
                                 (values 0 "" ""))))
    (check-true (tts-result-ok? auto-edge))
    (check-equal? (tts-result-backend auto-edge) 'edge-tts)

    (environment-variables-set! (current-environment-variables) #"LSL_TTS_BACKEND" #f)
    (define auto-none
      (tts-synthesize "Auto missing"
                      #:backend 'auto
                      #:say-bin "/nonexistent/say"
                      #:edge-tts-bin "/nonexistent/edge-tts"
                      #:piper-bin "/nonexistent/piper"
                      #:piper-model #f))
    (check-false (tts-result-ok? auto-none))
    (check-equal? (tts-result-backend auto-none) 'auto)
    (check-true (string-contains? (tts-result-error auto-none) "No local TTS backend"))))

(test-case "default-process-runner enforces subprocess timeout and custodian cleanup"
  (define sleep-exe (find-executable-path "sleep"))
  (when sleep-exe
    (define t0 (current-inexact-milliseconds))
    (define-values (code _out err)
      (default-process-runner (path->string sleep-exe) '("5") #:timeout-secs 0.1))
    (define elapsed-ms (- (current-inexact-milliseconds) t0))
    (check-equal? code 124)
    (check-true (string-contains? err "timed out"))
    (check-true (< elapsed-ms 2500))))

(test-case "make-request-tts-handler integrates with make-lsl-handler for POST /api/tts"
  (define conn (open-world-db ":memory:" world-spec))
  (dynamic-wind
    void
    (lambda ()
      (define tts-handler
        (make-request-tts-handler
         #:runner (lambda (_bin args _stdin)
                    (display-to-file #"ID3-SERVER-TTS" (last args) #:exists 'truncate/replace)
                    (values 0 "" ""))))
      (define http-handler
        (make-lsl-handler world-spec conn #:ai-tts-fn tts-handler))
      (define r-tts
        (http-handler (make-test-request "POST" "/api/tts"
                                         (hasheq 'text "Show some ID."
                                                 'backend "edge-tts"
                                                 'voice "en-GB-SoniaNeural"))))
      (check-equal? (response-code r-tts) 200)
      (check-equal? (response-mime r-tts) #"audio/mpeg")
      (define out (open-output-bytes))
      ((response-output r-tts) out)
      (check-equal? (get-output-bytes out) #"ID3-SERVER-TTS"))
    (lambda ()
      (disconnect conn))))
