#lang racket/base

;; Download a whisper.cpp GGML model from Hugging Face into models/.

(require racket/cmdline
         racket/file
         racket/path
         racket/port
         racket/runtime-path
         net/url)

(define-runtime-path script-dir ".")

(define HF-BASE-URL "https://huggingface.co/ggerganov/whisper.cpp/resolve/main")
(define DEFAULT-MODEL "ggml-base.en.bin")

(define (repo-models-dir)
  (simple-form-path (build-path script-dir 'up "models")))

(define (validate-model-name model)
  (when (or (not (string? model))
            (string=? model "")
            (regexp-match? #rx"[/\\\\]" model)
            (regexp-match? #rx"\\.\\." model))
    (error 'validate-model-name "Invalid model filename: ~s" model))
  model)

(define (download-model model dest-dir force?)
  (validate-model-name model)
  (make-directory* dest-dir)
  (define target (build-path dest-dir model))
  (cond
    [(and (file-exists? target) (> (file-size target) 0) (not force?))
     (printf "Model already present at ~a; skipping (use --force to re-download).\n" target)
     target]
    [else
     (define url-str (format "~a/~a" HF-BASE-URL model))
     (define tmp-path (build-path dest-dir (format "~a.part" model)))
     (printf "Downloading ~a -> ~a\n" url-str target)
     (flush-output)
     (with-handlers ([exn:fail?
                      (lambda (e)
                        (when (file-exists? tmp-path)
                          (delete-file tmp-path))
                        (raise e))])
       (define in-port (get-pure-port (string->url url-str) #:redirections 10))
       (dynamic-wind
         void
         (lambda ()
           (call-with-output-file tmp-path
             #:exists 'truncate/replace
             (lambda (out-port)
               (copy-port in-port out-port))))
         (lambda ()
           (close-input-port in-port)))
       (rename-file-or-directory tmp-path target #t))
     (printf "Saved model to ~a (~a bytes).\n" target (file-size target))
     target]))

(module+ main
  (define model-name DEFAULT-MODEL)
  (define dest-dir (repo-models-dir))
  (define force? #f)
  (command-line
   #:program "download-whisper-model.rkt"
   #:once-each
   [("--model") m
                "GGML model filename in ggerganov/whisper.cpp (default: ggml-base.en.bin)"
                (set! model-name m)]
   [("--dest-dir") d
                   "Destination directory (default: <repo>/models)"
                   (set! dest-dir (string->path d))]
   [("--force")
    "Re-download even if the model file already exists."
    (set! force? #t)])
  (with-handlers ([exn:fail?
                   (lambda (e)
                     (eprintf "Error: ~a\n" (exn-message e))
                     (exit 1))])
    (download-model model-name dest-dir force?)))
