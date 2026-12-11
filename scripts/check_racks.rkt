#lang racket/base

(require racket/file
         racket/future
         racket/path
         racket/system
         setup/dirs)

(define (find-racket-exe)
  (define exec-p (find-system-path 'exec-file))
  (if (and (absolute-path? exec-p) (file-exists? exec-p))
      exec-p
      (or (find-executable-path "racket")
          (error 'check_racks "Could not locate racket executable"))))

(define (find-racks-cmd)
  (if (eq? (system-type 'os) 'windows)
      (cons (find-racket-exe) '("-l" "racketscript/compiler/main" "--"))
      (let ([user-bin (find-user-console-bin-dir)]
            [sys-bin (find-console-bin-dir)])
        (define exe
          (or (and user-bin (file-exists? (build-path user-bin "racks")) (build-path user-bin "racks"))
              (and sys-bin (file-exists? (build-path sys-bin "racks")) (build-path sys-bin "racks"))
              (find-executable-path "racks")))
        (if exe
            (cons exe '())
            (cons (find-racket-exe) '("-l" "racketscript/compiler/main" "--"))))))

(define (bundle-root-target? target)
  (define fname (file-name-from-path target))
  (and fname (equal? (path->string fname) "bundle-root.rkt")))

(define (parse-args argv)
  (let loop ([rest argv] [jobs #f] [targets '()])
    (cond
      [(null? rest)
       (when (null? targets)
         (error 'check_racks "Usage: racket scripts/check_racks.rkt [--jobs N] <module.rkt> ..."))
       (values jobs (reverse targets))]
      [(or (equal? (car rest) "--jobs") (equal? (car rest) "-j"))
       (when (null? (cdr rest))
         (error 'check_racks "--jobs requires a positive integer argument"))
       (define n (string->number (cadr rest)))
       (unless (and (exact-positive-integer? n))
         (error 'check_racks "Invalid --jobs value: ~a" (cadr rest)))
       (loop (cddr rest) n targets)]
      [(regexp-match? #rx"^--jobs=" (car rest))
       (define raw (substring (car rest) 7))
       (define n (string->number raw))
       (unless (and (exact-positive-integer? n))
         (error 'check_racks "Invalid --jobs value: ~a" raw))
       (loop (cdr rest) n targets)]
      [else
       (loop (cdr rest) jobs (cons (car rest) targets))])))

(define racks-cmd (find-racks-cmd))

(define (run-racks! out-dir target)
  (apply system* (car racks-cmd)
         (append (cdr racks-cmd)
                 (list "-t" "plain" "-n" "-d" out-dir target))))

(define (check-one! target)
  (if (bundle-root-target? target)
      (run-racks! "js-build" target)
      (let ([tmp-dir (make-temporary-directory "lsl-racks-~a")])
        (dynamic-wind
          void
          (lambda ()
            (run-racks! (path->string tmp-dir) target))
          (lambda ()
            (when (directory-exists? tmp-dir)
              (with-handlers ([exn:fail:filesystem? void])
                (delete-directory/files tmp-dir))))))))

(define-values (requested-jobs targets)
  (parse-args (vector->list (current-command-line-arguments))))

(define bundle-targets (filter bundle-root-target? targets))
(define non-bundle-targets (filter (lambda (t) (not (bundle-root-target? t))) targets))

(for ([target (in-list bundle-targets)])
  (unless (check-one! target)
    (exit 1)))

(when (pair? non-bundle-targets)
  (define max-jobs
    (max 1 (min (length non-bundle-targets) (or requested-jobs (processor-count)))))
  (if (or (= max-jobs 1) (= (length non-bundle-targets) 1))
      (for ([target (in-list non-bundle-targets)])
        (unless (check-one! target)
          (exit 1)))
      (let ([sem (make-semaphore max-jobs)]
            [failed-box (box #f)]
            [fail-lock (make-semaphore 1)])
        (define threads
          (for/list ([target (in-list non-bundle-targets)])
            (thread
             (lambda ()
               (semaphore-wait sem)
               (dynamic-wind
                 void
                 (lambda ()
                   (unless (check-one! target)
                     (semaphore-wait fail-lock)
                     (set-box! failed-box #t)
                     (semaphore-post fail-lock)))
                 (lambda ()
                   (semaphore-post sem)))))))
        (for ([th (in-list threads)])
          (thread-wait th))
        (when (unbox failed-box)
          (exit 1)))))
