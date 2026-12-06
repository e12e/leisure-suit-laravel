#lang racket/base

(require racket/port
         racket/string
         racket/system)

(provide
 (struct-out tts-result)
 default-say-bin
 build-say-args
 tts-speak)

(struct tts-result (ok? backend output-path error) #:transparent)

(define (default-say-bin)
  (or (getenv "LSL_SAY_BIN") "/usr/bin/say"))

(define (ensure-path-string p)
  (if (path? p) (path->string p) p))

(define (non-empty-str? v)
  (and v
       (let ([s (ensure-path-string v)])
         (and (string? s) (not (string=? (string-trim s) ""))))))

(define (build-say-args text
                        #:voice [voice #f]
                        #:out-file [out-file #f])
  (define raw-text-str (if (string? text) text (format "~a" text)))
  (define text-str
    (if (and (> (string-length raw-text-str) 0)
             (char=? (string-ref raw-text-str 0) #\-))
        (string-append " " raw-text-str)
        raw-text-str))
  (define with-voice
    (if (non-empty-str? voice)
        (list "-v" (ensure-path-string voice))
        '()))
  (define with-out
    (if (non-empty-str? out-file)
        (list "-o" (ensure-path-string out-file))
        '()))
  (append with-voice with-out (list text-str)))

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

;; Future ONNX TTS backends ('piper, 'kokoro) are documented here and return
;; a structured unsupported-backend tts-result until wired.
(define (tts-speak text
                   #:backend [backend 'macos-say]
                   #:voice [voice #f]
                   #:out-file [out-file #f]
                   #:say-bin [say-bin (default-say-bin)]
                   #:runner [runner #f])
  (define out-str (and (non-empty-str? out-file) (ensure-path-string out-file)))
  (define text-str (if (string? text) text (format "~a" text)))
  (cond
    [(eq? backend 'macos-say)
     (cond
       [(string=? (string-trim text-str) "")
        (tts-result #f backend out-str "TTS text is empty.")]
       [else
        (define exec (or runner default-process-runner))
        (define args (build-say-args text-str #:voice voice #:out-file out-str))
        (define-values (code out err) (exec say-bin args))
        (if (zero? code)
            (tts-result #t backend out-str #f)
            (tts-result #f backend out-str (format-proc-error "say" code out err)))])]
    [(or (eq? backend 'piper) (eq? backend 'kokoro))
     (tts-result #f
                 backend
                 out-str
                 (format "TTS backend '~a' is not yet implemented (planned ONNX backend)." backend))]
    [else
     (tts-result #f
                 backend
                 out-str
                 (format "Unsupported TTS backend: ~a" backend))]))
