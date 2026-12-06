#lang racket/base

(require rackunit
         racket/file
         racket/string
         "../adapters/ai/stt.rkt")

(test-case "build-ffmpeg-args and build-whisper-args"
  (check-equal? (build-ffmpeg-args "clip.m4a" "/tmp/out.wav")
                '("-y" "-nostdin" "-protocol_whitelist" "file" "-i" "clip.m4a" "-t" "60" "-ar" "16000" "-ac" "1" "-c:a" "pcm_s16le" "/tmp/out.wav"))
  (check-equal? (build-whisper-args "models/ggml-base.en.bin" "/tmp/out.wav")
                '("-m" "models/ggml-base.en.bin" "-f" "/tmp/out.wav" "-nt")))

(test-case "default path helpers and environment overrides"
  (parameterize ([current-environment-variables
                  (environment-variables-copy (current-environment-variables))])
    (environment-variables-set! (current-environment-variables) #"LSL_WHISPER_MODEL" #f)
    (environment-variables-set! (current-environment-variables) #"LSL_FFMPEG_BIN" #f)
    (environment-variables-set! (current-environment-variables) #"LSL_WHISPER_CLI" #f)
    (check-equal? (default-whisper-model-path) "models/ggml-base.en.bin")
    (check-equal? (default-ffmpeg-bin) "/opt/homebrew/bin/ffmpeg")
    (check-equal? (default-whisper-cli-bin) "/opt/homebrew/bin/whisper-cli")

    (environment-variables-set! (current-environment-variables) #"LSL_WHISPER_MODEL" #"/custom/model.bin")
    (environment-variables-set! (current-environment-variables) #"LSL_FFMPEG_BIN" #"/custom/ffmpeg")
    (environment-variables-set! (current-environment-variables) #"LSL_WHISPER_CLI" #"/custom/whisper-cli")
    (check-equal? (default-whisper-model-path) "/custom/model.bin")
    (check-equal? (default-ffmpeg-bin) "/custom/ffmpeg")
    (check-equal? (default-whisper-cli-bin) "/custom/whisper-cli")))

(test-case "missing audio file and missing model error handling"
  (define res-missing-audio
    (transcribe-audio "/nonexistent/lsl-test-clip.wav"
                      #:model "/nonexistent/lsl-test-model.bin"))
  (check-false (stt-result-ok? res-missing-audio))
  (check-equal? (stt-result-text res-missing-audio) "")
  (check-true (string-contains? (stt-result-error res-missing-audio) "Audio file not found"))

  (define tmp-audio (make-temporary-file "lsl-stt-input-~a.m4a"))
  (dynamic-wind
    void
    (lambda ()
      (define res-missing-model
        (transcribe-audio tmp-audio
                          #:model "/nonexistent/lsl-test-model.bin"))
      (check-false (stt-result-ok? res-missing-model))
      (check-equal? (stt-result-text res-missing-model) "")
      (check-true (string-contains? (stt-result-error res-missing-model) "Whisper model not found")))
    (lambda ()
      (when (file-exists? tmp-audio)
        (delete-file tmp-audio)))))

(test-case "mocked runner success with trimmed transcription and temp cleanup"
  (define calls '())
  (define captured-wav #f)
  (define (mock-runner bin args)
    (set! calls (append calls (list (list bin args))))
    (cond
      [(string=? bin "/mock/ffmpeg")
       (set! captured-wav (list-ref args (- (length args) 1)))
       (check-true (file-exists? captured-wav))
       (values 0 "" "ffmpeg ok")]
      [(string=? bin "/mock/whisper-cli")
       (values 0 "   can i grab a gin fizz \n\t" "whisper info")]
      [else
       (error 'mock-runner "unexpected binary ~a" bin)]))

  (define res
    (transcribe-audio "clip.webm"
                      #:model "models/ggml-base.en.bin"
                      #:ffmpeg "/mock/ffmpeg"
                      #:whisper-cli "/mock/whisper-cli"
                      #:runner mock-runner))

  (check-equal? res (stt-result #t "can i grab a gin fizz" #f))
  (check-equal? (length calls) 2)
  (check-equal? (car (car calls)) "/mock/ffmpeg")
  (check-equal? (cadr (car calls)) (build-ffmpeg-args "clip.webm" captured-wav))
  (check-equal? (car (cadr calls)) "/mock/whisper-cli")
  (check-equal? (cadr (cadr calls)) (build-whisper-args "models/ggml-base.en.bin" captured-wav))
  (check-false (file-exists? captured-wav)))

(test-case "mocked ffmpeg non-zero exit skips whisper-cli and cleans up temp wav"
  (define calls '())
  (define captured-wav #f)
  (define (mock-runner bin args)
    (set! calls (append calls (list bin)))
    (when (string=? bin "/mock/ffmpeg")
      (set! captured-wav (list-ref args 9)))
    (values 1 "" "Invalid data found when processing input\n"))

  (define res
    (transcribe-audio "bad.webm"
                      #:model "models/ggml-base.en.bin"
                      #:ffmpeg "/mock/ffmpeg"
                      #:whisper-cli "/mock/whisper-cli"
                      #:runner mock-runner))

  (check-false (stt-result-ok? res))
  (check-equal? (stt-result-text res) "")
  (check-true (string-contains? (stt-result-error res) "ffmpeg"))
  (check-true (string-contains? (stt-result-error res) "Invalid data found"))
  (check-equal? calls '("/mock/ffmpeg"))
  (check-false (file-exists? captured-wav)))

(test-case "mocked whisper-cli non-zero exit returns error and cleans up temp wav"
  (define captured-wav #f)
  (define (mock-runner bin args)
    (cond
      [(string=? bin "/mock/ffmpeg")
       (set! captured-wav (list-ref args (- (length args) 1)))
       (values 0 "" "")]
      [(string=? bin "/mock/whisper-cli")
       (values 2 "" "failed to initialize whisper context\n")]
      [else
       (values 1 "" "unexpected")]))

  (define res
    (transcribe-audio "clip.wav"
                      #:model "models/ggml-base.en.bin"
                      #:ffmpeg "/mock/ffmpeg"
                      #:whisper-cli "/mock/whisper-cli"
                      #:runner mock-runner))

  (check-false (stt-result-ok? res))
  (check-equal? (stt-result-text res) "")
  (check-true (string-contains? (stt-result-error res) "whisper-cli"))
  (check-true (string-contains? (stt-result-error res) "failed to initialize whisper context"))
  (check-false (file-exists? captured-wav)))

(test-case "normalize-audio-to-wav direct mocked runner"
  (define ok-res
    (normalize-audio-to-wav "in.ogg"
                            "out.wav"
                            #:ffmpeg "/mock/ffmpeg"
                            #:runner (lambda (bin args)
                                       (check-equal? bin "/mock/ffmpeg")
                                       (check-equal? args (build-ffmpeg-args "in.ogg" "out.wav"))
                                       (values 0 "" ""))))
  (check-equal? ok-res (stt-result #t "out.wav" #f))

  (define fail-res
    (normalize-audio-to-wav "in.ogg"
                            "out.wav"
                            #:ffmpeg "/mock/ffmpeg"
                            #:runner (lambda (_bin _args)
                                       (values 127 "" "not found"))))
  (check-false (stt-result-ok? fail-res))
  (check-equal? (stt-result-text fail-res) "")
  (check-true (string-contains? (stt-result-error fail-res) "not found")))

(test-case "default process* runner executes subprocess without shell and handles missing binary"
  (define echo-bin (find-executable-path "echo"))
  (when echo-bin
    (define tmp-audio (make-temporary-file "lsl-stt-echo-audio-~a.wav"))
    (define tmp-model (make-temporary-file "lsl-stt-echo-model-~a.bin"))
    (dynamic-wind
      void
      (lambda ()
        (define res
          (transcribe-audio tmp-audio
                            #:model tmp-model
                            #:ffmpeg echo-bin
                            #:whisper-cli echo-bin))
        (check-true (stt-result-ok? res))
        (check-true (string-contains? (stt-result-text res) (path->string tmp-model))))
      (lambda ()
        (when (file-exists? tmp-audio) (delete-file tmp-audio))
        (when (file-exists? tmp-model) (delete-file tmp-model)))))

  (define missing-bin-res
    (normalize-audio-to-wav "in.ogg"
                            "out.wav"
                            #:ffmpeg "/nonexistent/lsl-no-such-ffmpeg"))
  (check-false (stt-result-ok? missing-bin-res))
  (check-equal? (stt-result-text missing-bin-res) "")
  (check-true (string-contains? (stt-result-error missing-bin-res) "ffmpeg failed")))
