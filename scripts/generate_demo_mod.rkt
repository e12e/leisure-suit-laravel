#lang racket/base

(require racket/file
         racket/path
         "../core/tracker.rkt")

(module+ main
  (define out-path
    (build-path "adapters" "browser" "web" "assets" "leftys-theme.mod"))
  (make-directory* (path-only out-path))
  (define mod-bytes (export-soundtrack->mod-bytes "leftys-lounge"))
  (call-with-output-file out-path
    (lambda (out) (write-bytes mod-bytes out))
    #:exists 'replace)
  (printf "Generated ~a (~a bytes)\n" out-path (bytes-length mod-bytes)))
