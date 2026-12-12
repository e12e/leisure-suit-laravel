#lang racket/base

;; CLI helper for synthesizing text to audio via adapters/ai/tts.rkt.

(require racket/cmdline
         racket/file
         racket/string
         "../adapters/ai/tts.rkt"
         "../adapters/ai/tts-edge-native.rkt")

(define allowed-backends
  '("auto" "edge-native" "sherpa-onnx" "edge-tts" "piper" "say" "macos-say"))

(define (env-edge-native-disabled?)
  (define raw (getenv "LSL_EDGE_NATIVE_TTS"))
  (and (string? raw)
       (not (not (member (string-downcase (string-trim raw)) '("0" "false" "no" "off"))))))

(module+ main
  (define text-arg #f)
  (define in-file-arg #f)
  (define out-arg #f)
  (define voice-arg default-edge-native-voice)
  (define backend-arg "auto")
  (define rate-arg #f)
  (define host-arg (default-edge-native-host))
  (define port-arg (default-edge-native-port))
  (define tls-arg (default-edge-native-tls?))

  (command-line
   #:program "speak-text.rkt"
   #:once-each
   [("--text") t
               "Inline UTF-8 text to synthesize."
               (set! text-arg t)]
   [("--in-file") path
                  "Path to UTF-8 text file to synthesize."
                  (set! in-file-arg path)]
   [("--out") path
              "Output audio file path (e.g. out.mp3 or out.wav)."
              (set! out-arg path)]
   [("--voice") v
                "Voice identifier (default: en-GB-SoniaNeural)."
                (set! voice-arg v)]
   [("--backend") b
                  "Backend: auto, edge-native, sherpa-onnx, edge-tts, piper, say."
                  (set! backend-arg (string-downcase (string-trim b)))]
   [("--rate") r
               "Optional speaking rate multiplier between 0.5 and 2.0."
               (define parsed (string->number r))
               (unless (and parsed (rational? parsed) (<= 0.5 parsed 2.0))
                 (raise-user-error 'speak-text "Invalid --rate (expected 0.5..2.0): ~a" r))
               (set! rate-arg parsed)]
   [("--host") h
               "Override Edge Native WebSocket host."
               (set! host-arg h)]
   [("--port") p
               "Override Edge Native WebSocket port."
               (define parsed (string->number p))
               (unless (and parsed (exact-integer? parsed) (<= 1 parsed 65535))
                 (raise-user-error 'speak-text "Invalid --port: ~a" p))
               (set! port-arg parsed)]
   [("--no-tls") "Disable TLS for Edge Native (for local loopback testing)."
                 (set! tls-arg #f)])

  (when (and text-arg in-file-arg)
    (eprintf "Error: specify either --text or --in-file, not both.\n")
    (exit 1))
  (unless (or text-arg in-file-arg)
    (eprintf "Error: one of --text or --in-file is required.\n")
    (exit 1))
  (unless (member backend-arg allowed-backends)
    (eprintf "Error: unsupported --backend ~s (expected one of: ~a).\n"
             backend-arg
             (string-join allowed-backends ", "))
    (exit 1))

  (define input-text
    (if in-file-arg
        (if (file-exists? in-file-arg)
            (file->string in-file-arg)
            (begin
              (eprintf "Error: input file not found: ~a\n" in-file-arg)
              (exit 1)))
        text-arg))

  (define auto-edge-native?
    (and (string=? backend-arg "auto")
         (not (env-edge-native-disabled?))))

  (define res
    (tts-speak input-text
               #:backend backend-arg
               #:voice voice-arg
               #:out-file out-arg
               #:rate rate-arg
               #:edge-native? auto-edge-native?
               #:edge-native-host host-arg
               #:edge-native-port port-arg
               #:edge-native-tls? tls-arg
               #:collect-bytes? (not (not out-arg))))

  (cond
    [(tts-result-ok? res)
     (define audio (tts-result-audio-bytes res))
     (define byte-len (if (bytes? audio) (bytes-length audio) 0))
     (printf "ok backend=~a out=~a bytes=~a mime=~a\n"
             (tts-result-backend res)
             (or (tts-result-output-path res) "-")
             byte-len
             (or (tts-result-mime-type res) "-"))]
    [else
     (eprintf "error backend=~a message=~a\n"
              (tts-result-backend res)
              (or (tts-result-error res) "TTS synthesis failed."))
     (exit 1)]))
