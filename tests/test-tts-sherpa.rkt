#lang racket/base

(require rackunit
         racket/file
         racket/string
         "../adapters/ai/tts.rkt"
         "../adapters/ai/tts-sherpa.rkt")

;; ---------------------------------------------------------------------------
;; Lazy FFI Availability Tests
;; ---------------------------------------------------------------------------

(test-case "sherpa-onnx-available? and sherpa-onnx-ready? fail lazily without crashing"
  (check-false (sherpa-onnx-available? #:lib-path "/nonexistent/lsl-no-such-sherpa-lib"))
  (check-false (sherpa-onnx-available? #:lib-path "-invalid-flag-path"))
  (check-false (sherpa-onnx-ready? #:lib-path "/nonexistent/lsl-no-such-sherpa-lib"
                                   #:model-path "/nonexistent/model.onnx"
                                   #:tokens-path "/nonexistent/tokens.txt")))

;; ---------------------------------------------------------------------------
;; Pure Racket Float32 PCM -> 16-bit Little-Endian WAV Encoder Tests
;; ---------------------------------------------------------------------------

(test-case "float-sample->int16 clamps extremes and guards NaN/Inf"
  (check-equal? (float-sample->int16 0.0) 0)
  (check-equal? (float-sample->int16 1.0) 32767)
  (check-equal? (float-sample->int16 -1.0) -32768)
  (check-equal? (float-sample->int16 0.5) 16384)
  (check-equal? (float-sample->int16 -0.5) -16384)
  (check-equal? (float-sample->int16 2.5) 32767)
  (check-equal? (float-sample->int16 -3.0) -32768)
  (check-equal? (float-sample->int16 +nan.0) 0)
  (check-equal? (float-sample->int16 +inf.0) 0)
  (check-equal? (float-sample->int16 -inf.0) 0))

(test-case "float-samples->wav-bytes writes valid RIFF/WAVE PCM16 header and samples"
  (define samples (vector 0.0 1.0 -1.0 0.5))
  (define wav (float-samples->wav-bytes samples #:sample-rate 24000 #:channels 1))
  ;; 44-byte header + 4 samples * 2 bytes = 52 bytes
  (check-equal? (bytes-length wav) 52)
  (check-equal? (subbytes wav 0 4) #"RIFF")
  (check-equal? (integer-bytes->integer (subbytes wav 4 8) #f #f) 44)
  (check-equal? (subbytes wav 8 12) #"WAVE")
  (check-equal? (subbytes wav 12 16) #"fmt ")
  (check-equal? (integer-bytes->integer (subbytes wav 16 20) #f #f) 16)
  (check-equal? (integer-bytes->integer (subbytes wav 20 22) #f #f) 1)
  (check-equal? (integer-bytes->integer (subbytes wav 22 24) #f #f) 1)
  (check-equal? (integer-bytes->integer (subbytes wav 24 28) #f #f) 24000)
  (check-equal? (integer-bytes->integer (subbytes wav 28 32) #f #f) 48000)
  (check-equal? (integer-bytes->integer (subbytes wav 32 34) #f #f) 2)
  (check-equal? (integer-bytes->integer (subbytes wav 34 36) #f #f) 16)
  (check-equal? (subbytes wav 36 40) #"data")
  (check-equal? (integer-bytes->integer (subbytes wav 40 44) #f #f) 8)
  ;; Verify signed 16-bit LE sample values
  (check-equal? (integer-bytes->integer (subbytes wav 44 46) #t #f) 0)
  (check-equal? (integer-bytes->integer (subbytes wav 46 48) #t #f) 32767)
  (check-equal? (integer-bytes->integer (subbytes wav 48 50) #t #f) -32768)
  (check-equal? (integer-bytes->integer (subbytes wav 50 52) #t #f) 16384)

  ;; Validation errors on malformed PCM/header arguments
  (check-exn exn:fail:user? (lambda () (pcm16->wav-bytes #"\x00\x01\x02")))
  (check-exn exn:fail:user? (lambda () (pcm16->wav-bytes #"\x00\x00" #:sample-rate 100)))
  (check-exn exn:fail:user? (lambda () (pcm16->wav-bytes #"\x00\x00" #:channels 4))))

;; ---------------------------------------------------------------------------
;; Input Guards & Graceful Fallback Tests
;; ---------------------------------------------------------------------------

(test-case "valid-sherpa-path? and valid-sherpa-voice? reject injection and control characters"
  (check-true (valid-sherpa-path? "models/vits.onnx"))
  (check-false (valid-sherpa-path? "-evil.onnx"))
  (check-false (valid-sherpa-path? "bad\0path.onnx"))
  (check-false (valid-sherpa-path? "bad\r\npath.onnx"))
  (check-false (valid-sherpa-path? "   "))

  (check-true (valid-sherpa-voice? 0))
  (check-true (valid-sherpa-voice? "3"))
  (check-true (valid-sherpa-voice? "vits_en_0"))
  (check-false (valid-sherpa-voice? -1))
  (check-false (valid-sherpa-voice? "-evil"))
  (check-false (valid-sherpa-voice? "bad/voice"))
  (check-false (valid-sherpa-voice? "bad\\voice"))
  (check-false (valid-sherpa-voice? "bad\0voice"))
  (check-false (valid-sherpa-voice? "bad\nvoice")))

(test-case "sherpa-onnx-synthesize returns structured fallback when model or shared library is absent"
  ;; Input validation guards
  (define nul-res (sherpa-onnx-synthesize "Hi\0there"))
  (check-false (tts-result-ok? nul-res))
  (check-equal? (tts-result-backend nul-res) 'sherpa-onnx)
  (check-true (string-contains? (tts-result-error nul-res) "NUL"))

  (define empty-res (sherpa-onnx-synthesize "   "))
  (check-false (tts-result-ok? empty-res))
  (check-true (string-contains? (tts-result-error empty-res) "empty"))

  (define bad-out (sherpa-onnx-synthesize "Hi" #:out-file "-evil.wav"))
  (check-false (tts-result-ok? bad-out))
  (check-true (string-contains? (tts-result-error bad-out) "Invalid sherpa-onnx output path"))

  (define bad-voice (sherpa-onnx-synthesize "Hi" #:voice "--evil"))
  (check-false (tts-result-ok? bad-voice))
  (check-true (string-contains? (tts-result-error bad-voice) "Invalid sherpa-onnx voice"))

  (define bad-rate (sherpa-onnx-synthesize "Hi" #:rate 4.0))
  (check-false (tts-result-ok? bad-rate))
  (check-true (string-contains? (tts-result-error bad-rate) "rate"))

  ;; Missing model config -> clean fallback
  (parameterize ([current-environment-variables
                  (environment-variables-copy (current-environment-variables))])
    (environment-variables-set! (current-environment-variables) #"LSL_SHERPA_MODEL" #f)
    (environment-variables-set! (current-environment-variables) #"LSL_SHERPA_TOKENS" #f)
    (define no-model (sherpa-onnx-synthesize "Hello"))
    (check-false (tts-result-ok? no-model))
    (check-equal? (tts-result-backend no-model) 'sherpa-onnx)
    (check-true (string-contains? (tts-result-error no-model) "not configured")))

  ;; Existing model + tokens files, but missing shared library -> clean fallback (zero crash)
  (define tmp-dir (make-temporary-file "lsl-sherpa-~a" 'directory))
  (define fake-model (build-path tmp-dir "model.onnx"))
  (define fake-tokens (build-path tmp-dir "tokens.txt"))
  (dynamic-wind
    void
    (lambda ()
      (display-to-file #"ONNX-PLACEHOLDER" fake-model #:exists 'truncate/replace)
      (display-to-file #"a 0\n" fake-tokens #:exists 'truncate/replace)
      (define no-lib
        (sherpa-onnx-synthesize "Hello"
                                #:lib-path "/nonexistent/libsherpa-onnx-c-api"
                                #:model-path (path->string fake-model)
                                #:tokens-path (path->string fake-tokens)))
      (check-false (tts-result-ok? no-lib))
      (check-equal? (tts-result-backend no-lib) 'sherpa-onnx)
      (check-true (string-contains? (tts-result-error no-lib) "not available")))
    (lambda ()
      (when (directory-exists? tmp-dir)
        (delete-directory/files tmp-dir)))))

;; ---------------------------------------------------------------------------
;; End-to-End Mock Synthesis & tts.rkt Dispatch Order Tests
;; ---------------------------------------------------------------------------

(test-case "sherpa-onnx integrates with tts-speak, tts-synthesize, and auto dispatch priority"
  (define captured #f)
  (define (mock-generate text sid speed)
    (set! captured (list text sid speed))
    (values (vector 0.0 0.25 -0.25 0.0) 22050))

  (define tmp-wav (make-temporary-file "lsl-sherpa-out-~a.wav"))
  (dynamic-wind
    void
    (lambda ()
      (define speak-res
        (tts-speak "Lefty polishes a glass."
                   #:backend 'sherpa-onnx
                   #:voice "2"
                   #:rate 1.25
                   #:out-file (path->string tmp-wav)
                   #:sherpa-generate-fn mock-generate
                   #:collect-bytes? #t))
      (check-true (tts-result-ok? speak-res))
      (check-equal? (tts-result-backend speak-res) 'sherpa-onnx)
      (check-equal? (tts-result-mime-type speak-res) "audio/wav")
      (check-equal? captured '("Lefty polishes a glass." 2 1.25))
      (define wav-bytes (tts-result-audio-bytes speak-res))
      (check-equal? (subbytes wav-bytes 0 4) #"RIFF")
      (check-equal? (file->bytes tmp-wav) wav-bytes))
    (lambda ()
      (when (file-exists? tmp-wav)
        (delete-file tmp-wav))))

  ;; 'auto dispatch: sherpa-onnx beats edge-tts/piper/macos-say when edge-native is not enabled
  (parameterize ([current-environment-variables
                  (environment-variables-copy (current-environment-variables))])
    (environment-variables-set! (current-environment-variables) #"LSL_TTS_BACKEND" #f)
    (environment-variables-set! (current-environment-variables) #"LSL_EDGE_NATIVE_TTS" #f)
    (define auto-sherpa
      (tts-synthesize "Auto picks sherpa."
                      #:backend 'auto
                      #:edge-native? #f
                      #:sherpa-generate-fn mock-generate
                      #:edge-tts-bin "/nonexistent/edge-tts"
                      #:piper-bin "/nonexistent/piper"
                      #:say-bin "/nonexistent/say"))
    (check-true (tts-result-ok? auto-sherpa))
    (check-equal? (tts-result-backend auto-sherpa) 'sherpa-onnx)
    (check-equal? (tts-result-mime-type auto-sherpa) "audio/wav")

    ;; 'auto dispatch: edge-native beats sherpa-onnx when edge-native is enabled
    (define auto-edge-priority
      (tts-synthesize "Auto prefers edge-native first."
                      #:backend 'auto
                      #:edge-native? #t
                      #:edge-native-host "127.0.0.1"
                      #:edge-native-port 1
                      #:edge-native-tls? #f
                      #:sherpa-generate-fn mock-generate))
    (check-equal? (tts-result-backend auto-edge-priority) 'edge-native)))
