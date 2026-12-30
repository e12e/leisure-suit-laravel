#lang racket/base

(require racket/file
         racket/path
         "../core/tracker.rkt")

(define BUILTIN-MOD-IDS
  '("concorde-first-class"
    "pina-colada-cove"
    "mach2-midnight"))

(module+ main
  (define music-dir
    (build-path "adapters" "browser" "web" "assets" "music"))
  (make-directory* music-dir)
  (for ([song-id (in-list BUILTIN-MOD-IDS)])
    (define out-path (build-path music-dir (string-append song-id ".mod")))
    (define mod-bytes (export-soundtrack->mod-bytes song-id))
    (call-with-output-file out-path
      (lambda (out) (write-bytes mod-bytes out))
      #:exists 'truncate/replace)
    (printf "Generated ~a (~a bytes)\n" out-path (bytes-length mod-bytes))))
