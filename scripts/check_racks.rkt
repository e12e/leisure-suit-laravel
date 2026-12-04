#lang racket/base

(require racket/system
         setup/dirs)

(define (find-racks-exe)
  (define user-bin (find-user-console-bin-dir))
  (define sys-bin (find-console-bin-dir))
  (or (and user-bin (file-exists? (build-path user-bin "racks")) (build-path user-bin "racks"))
      (and sys-bin (file-exists? (build-path sys-bin "racks")) (build-path sys-bin "racks"))
      (find-executable-path "racks")
      (error 'check_racks "Could not locate racks executable in user/system console bin dir or PATH")))

(define args (vector->list (current-command-line-arguments)))
(define target
  (if (pair? args)
      (car args)
      (error 'check_racks "Usage: racket scripts/check_racks.rkt <module.rkt>")))

(define racks-exe (find-racks-exe))
(define ok? (system* racks-exe "-t" "plain" "-n" "-d" "js-build" target))
(unless ok?
  (exit 1))
