#lang racket/base

(require racket/file
         racket/path
         racket/system
         setup/dirs)

(define (find-racks-exe)
  (define user-bin (find-user-console-bin-dir))
  (define sys-bin (find-console-bin-dir))
  (or (and user-bin (file-exists? (build-path user-bin "racks")) (build-path user-bin "racks"))
      (and sys-bin (file-exists? (build-path sys-bin "racks")) (build-path sys-bin "racks"))
      (find-executable-path "racks")
      (error 'check_racks "Could not locate racks executable in user/system console bin dir or PATH")))

(define (bundle-root-target? target)
  (define fname (file-name-from-path target))
  (and fname (equal? (path->string fname) "bundle-root.rkt")))

(define args (vector->list (current-command-line-arguments)))
(unless (pair? args)
  (error 'check_racks "Usage: racket scripts/check_racks.rkt <module.rkt> ..."))

(define racks-exe (find-racks-exe))

(define (check-target! target)
  (if (bundle-root-target? target)
      (unless (system* racks-exe "-t" "plain" "-n" "-d" "js-build" target)
        (exit 1))
      (let ([tmp-dir (make-temporary-directory "lsl-racks-~a")])
        (dynamic-wind
          void
          (lambda ()
            (unless (system* racks-exe "-t" "plain" "-n" "-d" (path->string tmp-dir) target)
              (exit 1)))
          (lambda ()
            (when (directory-exists? tmp-dir)
              (with-handlers ([exn:fail:filesystem? void])
                (delete-directory/files tmp-dir))))))))

(for-each check-target! args)
