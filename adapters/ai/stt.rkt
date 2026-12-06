#lang racket/base

(require racket/file
         racket/port
         racket/string
         racket/system)

(provide
 (struct-out stt-result)
 default-whisper-model-path
 default-ffmpeg-bin
 default-whisper-cli-bin
 build-ffmpeg-args
 build-whisper-args
 normalize-audio-to-wav
 transcribe-audio)

(struct stt-result (ok? text error) #:transparent)

(define (default-whisper-model-path)
  (or (getenv "LSL_WHISPER_MODEL") "models/ggml-base.en.bin"))

(define (default-ffmpeg-bin)
  (or (getenv "LSL_FFMPEG_BIN") "/opt/homebrew/bin/ffmpeg"))

(define (default-whisper-cli-bin)
  (or (getenv "LSL_WHISPER_CLI") "/opt/homebrew/bin/whisper-cli"))

(define (ensure-path-string p)
  (if (path? p) (path->string p) p))

(define (build-ffmpeg-args in-path out-wav)
  (list "-y"
        "-nostdin"
        "-protocol_whitelist" "file"
        "-i" (ensure-path-string in-path)
        "-t" "60"
        "-ar" "16000"
        "-ac" "1"
        "-c:a" "pcm_s16le"
        (ensure-path-string out-wav)))

(define (build-whisper-args model-path wav-path)
  (list "-m" (ensure-path-string model-path)
        "-f" (ensure-path-string wav-path)
        "-nt"))

(define (default-process-runner bin args)
  (with-handlers ([exn:fail?
                   (lambda (e)
                     (values 1 "" (exn-message e)))])
    (define proc-list (apply process* bin args))
    (define stdout-in (list-ref proc-list 0))
    (define stdin-out (list-ref proc-list 1))
    (define stderr-in (list-ref proc-list 3))
    (define control (list-ref proc-list 4))
    (close-output-port stdin-out)
    (define stdout-str "")
    (define stderr-str "")
    (define out-thread
      (thread
       (lambda ()
         (set! stdout-str (port->string stdout-in))
         (close-input-port stdout-in))))
    (define err-thread
      (thread
       (lambda ()
         (set! stderr-str (port->string stderr-in))
         (close-input-port stderr-in))))
    (define waiter-thread
      (thread
       (lambda ()
         (thread-wait out-thread)
         (thread-wait err-thread)
         (control 'wait))))
    (cond
      [(sync/timeout 30 waiter-thread)
       (define exit-code
         (if (eq? (control 'status) 'done-ok)
             0
             (or (control 'exit-code) 1)))
       (values exit-code stdout-str stderr-str)]
      [else
       (with-handlers ([exn:fail? void]) (control 'kill))
       (with-handlers ([exn:fail? void]) (kill-thread out-thread))
       (with-handlers ([exn:fail? void]) (kill-thread err-thread))
       (with-handlers ([exn:fail? void]) (close-input-port stdout-in))
       (with-handlers ([exn:fail? void]) (close-input-port stderr-in))
       (values 124 "" "Subprocess timed out after 30s")])))

(define (format-proc-error tool-name code out err)
  (define err-trimmed (string-trim err))
  (define out-trimmed (string-trim out))
  (define detail (if (string=? err-trimmed "") out-trimmed err-trimmed))
  (if (string=? detail "")
      (format "~a exited with code ~a" tool-name code)
      (format "~a failed (~a): ~a" tool-name code detail)))

(define (normalize-audio-to-wav in-path
                                out-wav
                                #:ffmpeg [ffmpeg (default-ffmpeg-bin)]
                                #:runner [runner #f])
  (define exec (or runner default-process-runner))
  (define args (build-ffmpeg-args in-path out-wav))
  (define-values (code out err) (exec ffmpeg args))
  (if (zero? code)
      (stt-result #t (ensure-path-string out-wav) #f)
      (stt-result #f "" (format-proc-error "ffmpeg" code out err))))

(define (transcribe-audio audio-path
                          #:model [model (default-whisper-model-path)]
                          #:ffmpeg [ffmpeg (default-ffmpeg-bin)]
                          #:whisper-cli [whisper-cli (default-whisper-cli-bin)]
                          #:runner [runner #f])
  (cond
    [(and (not runner) (not (file-exists? audio-path)))
     (stt-result #f "" (format "Audio file not found: ~a" audio-path))]
    [(and (not runner) (not (file-exists? model)))
     (stt-result #f "" (format "Whisper model not found at ~a" model))]
    [else
     (define tmp-wav (make-temporary-file "lsl-stt-~a.wav"))
     (dynamic-wind
       void
       (lambda ()
         (define wav-str (path->string tmp-wav))
         (define norm-res
           (normalize-audio-to-wav audio-path wav-str #:ffmpeg ffmpeg #:runner runner))
         (if (not (stt-result-ok? norm-res))
             norm-res
             (let ()
               (define exec (or runner default-process-runner))
               (define w-args (build-whisper-args model wav-str))
               (define-values (code out err) (exec whisper-cli w-args))
               (if (zero? code)
                   (stt-result #t (string-trim out) #f)
                   (stt-result #f "" (format-proc-error "whisper-cli" code out err))))))
       (lambda ()
         (when (file-exists? tmp-wav)
           (with-handlers ([exn:fail:filesystem? void])
             (delete-file tmp-wav)))))]))
