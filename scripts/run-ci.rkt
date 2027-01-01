#lang racket/base

(require racket/cmdline
         racket/file
         racket/format
         racket/future
         racket/list
         racket/path
         racket/port
         racket/runtime-path
         racket/string
         racket/system
         setup/dirs)

(define-runtime-path script-dir ".")

(define (find-exe-in-dir dir names)
  (and dir
       (for/or ([n (in-list names)])
         (define p (build-path dir n))
         (and (file-exists? p) p))))

(define (find-exe-on-path names)
  (for/or ([n (in-list names)])
    (find-executable-path n)))

(define (find-racket-exe)
  (define exec-p (find-system-path 'exec-file))
  (define names (if (eq? (system-type 'os) 'windows) '("Racket.exe" "racket.exe" "racket") '("racket")))
  (define candidate
    (or (and (absolute-path? exec-p) (file-exists? exec-p) exec-p)
        (find-exe-in-dir (find-console-bin-dir) names)
        (find-exe-on-path names)))
  (if candidate
      (path->string candidate)
      (error 'run-ci "Could not locate racket executable")))

(define (find-raco-exe)
  (define names (if (eq? (system-type 'os) 'windows) '("raco.exe" "raco") '("raco")))
  (define exec-p (find-system-path 'exec-file))
  (define exec-dir (and (absolute-path? exec-p) (path-only exec-p)))
  (define candidate
    (or (find-exe-in-dir exec-dir names)
        (find-exe-in-dir (find-console-bin-dir) names)
        (find-exe-on-path names)))
  (if candidate
      (path->string candidate)
      (error 'run-ci "Could not locate raco executable")))

(define (find-node-exe)
  (define names (if (eq? (system-type 'os) 'windows) '("node.exe" "node") '("node")))
  (define candidate
    (or (find-exe-on-path names)
        (for/or ([p (in-list '("/opt/homebrew/bin/node"
                               "/usr/local/bin/node"
                               "/usr/bin/node"))])
          (and (file-exists? p) (string->path p)))))
  (if candidate
      (path->string candidate)
      (error 'run-ci "Could not locate node executable")))

(define (drain-into! in-port out-bytes lock)
  (define buf (make-bytes 4096))
  (let loop ()
    (define n (read-bytes-avail! buf in-port))
    (when (exact-positive-integer? n)
      (semaphore-wait lock)
      (write-bytes buf out-bytes 0 n)
      (semaphore-post lock)
      (loop))))

(define (run-step name cmd cwd)
  (define started (current-inexact-monotonic-milliseconds))
  (define proc-info
    (parameterize ([current-directory cwd])
      (apply process* cmd)))
  (define stdout-in (list-ref proc-info 0))
  (define stdin-out (list-ref proc-info 1))
  (define stderr-in (list-ref proc-info 3))
  (define control (list-ref proc-info 4))
  (close-output-port stdin-out)

  (define combined (open-output-bytes))
  (define buf-lock (make-semaphore 1))
  (define t-out (thread (lambda () (drain-into! stdout-in combined buf-lock))))
  (define t-err (thread (lambda () (drain-into! stderr-in combined buf-lock))))

  (control 'wait)
  (thread-wait t-out)
  (thread-wait t-err)
  (close-input-port stdout-in)
  (close-input-port stderr-in)

  (define elapsed (/ (- (current-inexact-monotonic-milliseconds) started) 1000.0))
  (define rc (control 'exit-code))
  (define output (bytes->string/utf-8 (get-output-bytes combined) #\?))
  (list name rc elapsed output))

(define (run-parallel-stage stage-label tasks cwd max-jobs)
  (if (null? tasks)
      #t
      (let ()
        (define workers (max 1 (min max-jobs (length tasks))))
        (printf "[~a] Running ~a task(s) (workers=~a)...\n"
                stage-label
                (length tasks)
                workers)
        (flush-output)

        (define sem (make-semaphore workers))
        (define print-lock (make-semaphore 1))
        (define results (make-hash))
        (define failed? #f)

        (define threads
          (for/list ([task (in-list tasks)])
            (define name (car task))
            (define cmd (cdr task))
            (thread
             (lambda ()
               (semaphore-wait sem)
               (dynamic-wind
                 void
                 (lambda ()
                   (define res (run-step name cmd cwd))
                   (define rc (list-ref res 1))
                   (define elapsed (list-ref res 2))
                   (define out (list-ref res 3))
                   (define status
                     (if (= rc 0) "PASS" (format "FAIL(rc=~a)" rc)))
                   (semaphore-wait print-lock)
                   (hash-set! results name (list rc elapsed out))
                   (when (not (= rc 0))
                     (set! failed? #t))
                   (printf "  [~a] ~a (~as)\n"
                           status
                           name
                           (~r elapsed #:precision '(= 2)))
                   (flush-output)
                   (semaphore-post print-lock))
                 (lambda ()
                   (semaphore-post sem)))))))

        (for ([th (in-list threads)])
          (thread-wait th))

        (when failed?
          (for ([task (in-list tasks)])
            (define name (car task))
            (define entry (hash-ref results name))
            (define rc (list-ref entry 0))
            (define out (list-ref entry 2))
            (when (not (= rc 0))
              (eprintf "\n--- ~a output (rc=~a) ---\n" name rc)
              (eprintf "~a\n" out))))

        (not failed?))))

(define (list-unit-test-files repo-root)
  (define unit-dir (build-path repo-root "tests" "unit"))
  (if (not (directory-exists? unit-dir))
      '()
      (sort (for/list ([p (in-list (directory-list unit-dir #:build? #t))]
                       #:when (and (file-exists? p)
                                   (string-suffix? (path->string p) ".test.mjs")))
              (path->string (find-relative-path repo-root p)))
            string<?)))

(define (run-ci node-only? skip-e2e? jobs)
  (define repo-root (simplify-path (build-path script-dir "..")))
  (define started-all (current-inexact-monotonic-milliseconds))

  (unless node-only?
    (define racket-exe (find-racket-exe))
    (define raco-exe (find-raco-exe))
    (define racket-cores
      (number->string (max 2 (min 8 (processor-count)))))
    (define racks-targets
      '("core/tracker.rkt"
        "core/design.rkt"
        "core/lsl-compiler.rkt"
        "core/tal-html-parse.rkt"
        "core/tal-metal.rkt"
        "core/tal-context.rkt"
        "core/tal-builtins.rkt"
        "core/tal-render.rkt"
        "packs/shop/templates.rkt"
        "packs/shop/render.rkt"
        "core/format.rkt"
        "core/waf.rkt"
        "examples/leftys-crud-bar.lsl"
        "examples/blog-wiki.lsl"
        "examples/tiny-linkedin.lsl"
        "examples/rss-reader.lsl"
        "examples/chirper.lsl"
        "examples/client-homepage.lsl"
        "examples/webapp-tutorial.lsl"
        "examples/oregon-trail.lsl"
        "examples/where-in-the-world-is-larry.lsl"
        "examples/corporate-wiki.lsl"
        "examples/corporate-site.lsl"
        "examples/nsfw-catalog.lsl"))
    (define stage1-tasks
      (list
       (cons "hygiene" (list racket-exe "scripts/check-hygiene.rkt" "--all-history"))
       (cons "assets" (list racket-exe "scripts/check-assets.rkt"))
       (cons "retro-posters" (list racket-exe "scripts/check-retro-posters.rkt"))
       (cons "racket-tests" (list raco-exe "test" "-j" racket-cores "tests/"))
       (cons "racks-check" (append (list racket-exe "scripts/check_racks.rkt") racks-targets))
       (cons "tutorial-snippets" (list racket-exe "scripts/check-tutorial-snippets.rkt"))
       (cons "build-browser" (list racket-exe "scripts/build-browser.rkt"))))
    (unless (run-parallel-stage "stage-1" stage1-tasks repo-root jobs)
      (define total (/ (- (current-inexact-monotonic-milliseconds) started-all) 1000.0))
      (eprintf "[ci-fast] Stage 1 failed after ~as\n" (~r total #:precision '(= 2)))
      (exit 1)))

  (define node-exe (find-node-exe))
  (define unit-files (list-unit-test-files repo-root))
  (define base-stage2-tasks
    (list
     (cons "smoke-browser" (list node-exe "scripts/smoke_browser_bundle.mjs"))
     (cons "smoke-v2-worlds" (list node-exe "scripts/smoke_v2_worlds.mjs"))
     (cons "stage-smoke" (list node-exe "tests/test-stage-smoke.mjs"))
     (cons "tracker-mod" (list node-exe "tests/test-tracker-mod.mjs"))
     (cons "gherkin" (list node-exe "tests/gherkin/runner.mjs"))
     (cons "unit-tests" (append (list node-exe "--test") unit-files))
     (cons "edge-worker" (list node-exe "scripts/test_edge_worker.mjs"))))
  (define stage2-tasks
    (if skip-e2e?
        base-stage2-tasks
        (append base-stage2-tasks
                (list (cons "e2e" (list node-exe "tests/e2e/runner.mjs"))))))

  (unless (run-parallel-stage "stage-2" stage2-tasks repo-root jobs)
    (define total (/ (- (current-inexact-monotonic-milliseconds) started-all) 1000.0))
    (eprintf "[ci-fast] Stage 2 failed after ~as\n" (~r total #:precision '(= 2)))
    (exit 1))

  (define total (/ (- (current-inexact-monotonic-milliseconds) started-all) 1000.0))
  (printf "[ci-fast] All stages passed in ~as\n" (~r total #:precision '(= 2))))

(module+ main
  (define node-only? #f)
  (define skip-e2e? #f)
  (define jobs (max 2 (min 8 (processor-count))))
  (command-line
   #:program "run-ci.rkt"
   #:once-each
   [("--node-only") "Run only the Node smoke/unit/Gherkin/edge stage (assumes dist/ already exists)."
                    (set! node-only? #t)]
   [("--skip-e2e") "Skip tests/e2e/runner.mjs (used by environments without Chromium)."
                   (set! skip-e2e? #t)]
   [("--jobs" "-j") n "Max worker concurrency per stage."
                    (let ([parsed (string->number n)])
                      (unless (exact-positive-integer? parsed)
                        (raise-user-error 'run-ci "Invalid --jobs value: ~a" n))
                      (set! jobs parsed))])
  (run-ci node-only? skip-e2e? jobs))
