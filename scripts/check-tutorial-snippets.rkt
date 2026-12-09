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

(define FENCE-OPEN-RE
  #px"^ {0,3}(`{3,}|~{3,})\\s*([^\\s`~]*)(.*)$")

(struct snippet (rel-path index-in-file start-line code) #:transparent)

(define (find-racket-exe)
  (define exec-p (find-system-path 'exec-file))
  (cond
    [(and (absolute-path? exec-p) (file-exists? exec-p)) exec-p]
    [(find-console-bin-dir)
     => (lambda (d)
          (define candidate (build-path d "racket"))
          (if (file-exists? candidate)
              candidate
              (or (find-executable-path "racket")
                  (error 'check-tutorial-snippets "Could not locate racket executable"))))]
    [else
     (or (find-executable-path "racket")
         (error 'check-tutorial-snippets "Could not locate racket executable"))]))

(define (find-racks-cmd racket-exe)
  (define user-bin (find-user-console-bin-dir))
  (define sys-bin (find-console-bin-dir))
  (define candidate
    (or (and user-bin (file-exists? (build-path user-bin "racks")) (build-path user-bin "racks"))
        (and sys-bin (file-exists? (build-path sys-bin "racks")) (build-path sys-bin "racks"))
        (find-executable-path "racks")))
  (if candidate
      (list candidate)
      (list racket-exe "-l-" "racketscript/compiler/main.rkt")))

(define (path->posix-relative base target)
  (define rel (find-relative-path base target))
  (string-join (map path->string (explode-path rel)) "/"))

(define (stage-ignore-name? name)
  (or (equal? name "compiled")
      (equal? name ".DS_Store")
      (string-suffix? name ".zo")
      (string-suffix? name ".dep")
      (string-suffix? name ".js")))

(define (copy-tree! src dst #:ignore? [ignore? (lambda (_name) #f)])
  (when (directory-exists? src)
    (make-directory* dst)
    (for ([entry (in-list (directory-list src #:build? #f))])
      (define name (path->string entry))
      (unless (ignore? name)
        (define src-p (build-path src entry))
        (define dst-p (build-path dst entry))
        (cond
          [(directory-exists? src-p)
           (copy-tree! src-p dst-p #:ignore? ignore?)]
          [(file-exists? src-p)
           (copy-file src-p dst-p #t)])))))

(define (stage-sources repo-root stage-root)
  (for ([rel (in-list '("core" "lang"))])
    (define src (build-path repo-root rel))
    (unless (directory-exists? src)
      (error 'check-tutorial-snippets "Missing required directory: ~a" src))
    (copy-tree! src (build-path stage-root rel) #:ignore? stage-ignore-name?))
  (define info-rkt (build-path repo-root "info.rkt"))
  (unless (file-exists? info-rkt)
    (error 'check-tutorial-snippets "Missing required file: ~a" info-rkt))
  (copy-file info-rkt (build-path stage-root "info.rkt") #t))

(define (build-staged-env stage-root addon-tmp)
  (define real-addon (find-system-path 'addon-dir))
  (define real-links (find-user-links-file))
  (define racket-ver (version))
  (define real-ver-dir (build-path real-addon racket-ver))
  (define temp-ver-dir (build-path addon-tmp racket-ver))
  (make-directory* temp-ver-dir)
  (when (directory-exists? real-ver-dir)
    (for ([item (in-list (directory-list real-ver-dir #:build? #f))])
      (define name (path->string item))
      (unless (equal? name "links.rktd")
        (make-file-or-directory-link (build-path real-ver-dir item)
                                     (build-path temp-ver-dir item)))))
  (define temp-links (build-path temp-ver-dir "links.rktd"))
  (define stage-path-str (path->string (simple-form-path stage-root)))
  (define entries
    (if (file-exists? real-links)
        (let ([v (call-with-input-file real-links read)])
          (if (list? v) v '()))
        '()))
  (define filtered
    (filter (lambda (e) (not (and (pair? e) (equal? (car e) "lsl")))) entries))
  (define updated
    (append filtered (list (list "lsl" (string->bytes/utf-8 stage-path-str)))))
  (call-with-output-file temp-links
    (lambda (out)
      (write updated out)
      (newline out))
    #:exists 'truncate/replace)
  (define env (environment-variables-copy (current-environment-variables)))
  (environment-variables-set! env #"PLTADDONDIR"
                              (string->bytes/utf-8 (path->string addon-tmp)))
  env)

(define (all-char? str ch)
  (for/and ([c (in-string str)])
    (char=? c ch)))

(define (first-non-empty-line lines)
  (or (for/or ([ln (in-list lines)])
        (define trimmed (string-trim ln))
        (and (non-empty-string? trimmed) trimmed))
      ""))

(define (extract-snippets-from-file md-path repo-root)
  (define rel-path
    (let ([norm-repo (simple-form-path repo-root)]
          [norm-md (simple-form-path md-path)])
      (if (string-prefix? (path->string norm-md) (path->string norm-repo))
          (path->posix-relative norm-repo norm-md)
          (path->string md-path))))
  (define lines (file->lines md-path #:mode 'text))

  (let loop ([rest lines]
             [lineno 1]
             [in-fence? #f]
             [fence-char #\nul]
             [fence-len 0]
             [fence-lang ""]
             [block-start-line 0]
             [block-lines '()]
             [file-idx 0]
             [snippets '()])
    (cond
      [(null? rest)
       (when in-fence?
         (error 'snippet-parse "~a:~a: unclosed fenced code block"
                rel-path
                (- block-start-line 1)))
       (reverse snippets)]
      [else
       (define line (car rest))
       (if (not in-fence?)
           (let ([m (regexp-match FENCE-OPEN-RE line)])
             (if m
                 (let* ([fence (cadr m)]
                        [lang (string-downcase (string-trim (caddr m)))])
                   (loop (cdr rest)
                         (+ lineno 1)
                         #t
                         (string-ref fence 0)
                         (string-length fence)
                         lang
                         (+ lineno 1)
                         '()
                         file-idx
                         snippets))
                 (loop (cdr rest)
                       (+ lineno 1)
                       #f
                       #\nul
                       0
                       ""
                       0
                       '()
                       file-idx
                       snippets)))
           (let ([stripped (string-trim line)])
             (if (and (non-empty-string? stripped)
                      (all-char? stripped fence-char)
                      (>= (string-length stripped) fence-len))
                 (let* ([ordered-lines (reverse block-lines)]
                        [code (string-trim (string-join ordered-lines "\n"))]
                        [first-non-empty (first-non-empty-line ordered-lines)]
                        [is-lsl? (or (equal? fence-lang "lsl")
                                     (equal? first-non-empty "#lang lsl"))]
                        [next-idx (if is-lsl? (+ file-idx 1) file-idx)]
                        [next-snippets
                         (if is-lsl?
                             (cons (snippet rel-path
                                            next-idx
                                            block-start-line
                                            (string-append code "\n"))
                                   snippets)
                             snippets)])
                   (loop (cdr rest)
                         (+ lineno 1)
                         #f
                         #\nul
                         0
                         ""
                         0
                         '()
                         next-idx
                         next-snippets))
                 (loop (cdr rest)
                       (+ lineno 1)
                       #t
                       fence-char
                       fence-len
                       fence-lang
                       block-start-line
                       (cons line block-lines)
                       file-idx
                       snippets))))])))

(define (run-cmd-capture cmd cwd env)
  (define proc-info
    (parameterize ([current-directory cwd]
                   [current-environment-variables env])
      (apply process* cmd)))
  (define stdout-in (list-ref proc-info 0))
  (define stdin-out (list-ref proc-info 1))
  (define stderr-in (list-ref proc-info 3))
  (define control (list-ref proc-info 4))
  (close-output-port stdin-out)
  (define out-box (box ""))
  (define err-box (box ""))
  (define t-out (thread (lambda () (set-box! out-box (port->string stdout-in)))))
  (define t-err (thread (lambda () (set-box! err-box (port->string stderr-in)))))
  (control 'wait)
  (thread-wait t-out)
  (thread-wait t-err)
  (close-input-port stdout-in)
  (close-input-port stderr-in)
  (values (control 'exit-code) (unbox out-box) (unbox err-box)))

(define (pick-detail out-str err-str)
  (define trimmed-err (string-trim err-str))
  (if (non-empty-string? trimmed-err)
      trimmed-err
      (string-trim out-str)))

(define (verify-snippet s idx racket-exe racks-cmd stage-root js-root staged-env)
  (define first-non-empty
    (first-non-empty-line (string-split (snippet-code s) "\n")))
  (if (not (equal? first-non-empty "#lang lsl"))
      (cons #f
            (format "~a#~a (line ~a): fenced lsl block must start with '#lang lsl'"
                    (snippet-rel-path s)
                    (snippet-index-in-file s)
                    (snippet-start-line s)))
      (let ()
        (define tag (format "snippet_~a" (~r idx #:min-width 3 #:pad-string "0")))
        (define fname (string-append tag ".lsl"))
        (define snippet-path (build-path stage-root fname))
        (call-with-output-file snippet-path
          (lambda (out) (display (snippet-code s) out))
          #:exists 'truncate/replace)

        (define racket-expr
          (format "(require (file ~s) (except-in lsl/core/world world-spec)) (unless (world-spec? world-spec) (error (quote check_tutorial_snippets) \"exported world-spec is invalid\")) (void (make-world-state))"
                  fname))
        (define-values (native-rc native-out native-err)
          (run-cmd-capture (list racket-exe "-e" racket-expr) stage-root staged-env))
        (if (not (= native-rc 0))
            (cons #f
                  (format "~a#~a (line ~a): native #lang lsl compile failed:\n~a"
                          (snippet-rel-path s)
                          (snippet-index-in-file s)
                          (snippet-start-line s)
                          (pick-detail native-out native-err)))
            (let ()
              (define snippet-js-dir (build-path js-root tag))
              (make-directory* snippet-js-dir)
              (define-values (racks-rc racks-out racks-err)
                (run-cmd-capture (append racks-cmd
                                         (list "-t" "plain" "-n" "-d"
                                               (path->string snippet-js-dir)
                                               fname))
                                 stage-root
                                 staged-env))
              (define expected-js
                (build-path snippet-js-dir "modules" (string-append fname ".js")))
              (define js-exists? (file-exists? expected-js))
              (if (or (not (= racks-rc 0)) (not js-exists?))
                  (cons #f
                        (format "~a#~a (line ~a): racketscript compile failed (rc=~a, js_exists=~a):\n~a"
                                (snippet-rel-path s)
                                (snippet-index-in-file s)
                                (snippet-start-line s)
                                racks-rc
                                js-exists?
                                (pick-detail racks-out racks-err)))
                  (cons #t
                        (format "[ok] ~a#~a (line ~a): #lang lsl + racks -> modules/~a.js"
                                (snippet-rel-path s)
                                (snippet-index-in-file s)
                                (snippet-start-line s)
                                fname))))))))

(define (run-checks docs-dir-opt jobs)
  (define repo-root (simplify-path (build-path script-dir "..")))
  (define docs-dir
    (if docs-dir-opt
        (simple-form-path (string->path docs-dir-opt))
        (build-path repo-root "docs" "tutorial")))
  (unless (directory-exists? docs-dir)
    (eprintf "[fail] Tutorial directory not found: ~a\n" docs-dir)
    (exit 1))

  (define md-files
    (sort (for/list ([p (in-list (directory-list docs-dir #:build? #t))]
                     #:when (and (file-exists? p)
                                 (equal? (path-get-extension p) #".md")))
            p)
          string<?
          #:key path->string))
  (when (null? md-files)
    (eprintf "[fail] No markdown files found in ~a\n" docs-dir)
    (exit 1))

  (define snippets
    (with-handlers ([exn:fail?
                     (lambda (ex)
                       (eprintf "[fail] ~a\n" (exn-message ex))
                       (exit 1))])
      (apply append
             (for/list ([md (in-list md-files)])
               (extract-snippets-from-file md repo-root)))))

  (when (null? snippets)
    (eprintf "[fail] Found 0 #lang lsl code snippets across ~a tutorial file(s)\n"
             (length md-files))
    (exit 1))

  (define racket-exe (find-racket-exe))
  (define racks-cmd (find-racks-cmd racket-exe))
  (define total (length snippets))
  (define results (make-vector total #f))

  (define td (make-temporary-directory "lsl-snippets-~a"))
  (dynamic-wind
    void
    (lambda ()
      (define stage-root (build-path td "src"))
      (define addon-tmp (build-path td "addon"))
      (define js-root (build-path td "js"))
      (make-directory* stage-root)
      (make-directory* addon-tmp)
      (make-directory* js-root)

      (stage-sources repo-root stage-root)
      (define staged-env (build-staged-env stage-root addon-tmp))
      (define workers (max 1 (min jobs total)))

      (if (= workers 1)
          (for ([s (in-list snippets)]
                [idx (in-naturals 1)])
            (vector-set! results (- idx 1)
                         (verify-snippet s idx racket-exe racks-cmd stage-root js-root staged-env)))
          (let ([sem (make-semaphore workers)])
            (define threads
              (for/list ([s (in-list snippets)]
                         [idx (in-naturals 1)])
                (thread
                 (lambda ()
                   (semaphore-wait sem)
                   (dynamic-wind
                     void
                     (lambda ()
                       (vector-set! results (- idx 1)
                                    (verify-snippet s idx racket-exe racks-cmd stage-root js-root staged-env)))
                     (lambda ()
                       (semaphore-post sem)))))))
            (for ([th (in-list threads)])
              (thread-wait th)))))
    (lambda ()
      (when (directory-exists? td)
        (with-handlers ([exn:fail:filesystem? void])
          (delete-directory/files td)))))

  (define fail-count
    (for/fold ([fails 0])
              ([res (in-vector results)])
      (if (car res)
          (begin
            (displayln (cdr res))
            fails)
          (begin
            (eprintf "[fail] ~a\n" (cdr res))
            (+ fails 1)))))

  (when (> fail-count 0)
    (eprintf "[fail] ~a of ~a tutorial snippet(s) failed\n" fail-count total)
    (exit 1))

  (printf "[ok] Verified ~a #lang lsl snippet(s) across ~a tutorial file(s) under #lang lsl and RacketScript\n"
          total
          (length md-files)))

(module+ main
  (define docs-dir-opt #f)
  (define jobs (min 8 (max 1 (processor-count))))
  (command-line
   #:program "check-tutorial-snippets.rkt"
   #:once-each
   [("--docs-dir") dir "Tutorial markdown directory (defaults to docs/tutorial)."
                  (set! docs-dir-opt dir)]
   [("--jobs" "-j") n "Maximum parallel snippet verification workers."
                    (let ([parsed (string->number n)])
                      (unless (exact-positive-integer? parsed)
                        (raise-user-error 'check-tutorial-snippets
                                          "Invalid --jobs value: ~a" n))
                      (set! jobs parsed))])
  (run-checks docs-dir-opt jobs))
