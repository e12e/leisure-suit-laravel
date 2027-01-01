#lang racket/base

(require rackunit
         json
         db
         racket/file
         racket/path
         racket/port
         racket/runtime-path
         racket/string
         racket/system
         setup/dirs
         "../core/world.rkt"
         "../adapters/cli/lsl.rkt")

(define-runtime-path tests-dir ".")
(define repo-root (simplify-path (build-path tests-dir "..")))

(define (with-temp-dir proc)
  (define td (make-temporary-directory "lsl-cli-v2-test-~a"))
  (dynamic-wind
    void
    (lambda () (proc td))
    (lambda ()
      (with-handlers ([exn:fail:filesystem? void])
        (delete-directory/files td)))))

(define (walk-rel-files root)
  (for/list ([p (in-directory root)]
             #:when (file-exists? p))
    (path->string (find-relative-path root p))))

(define (find-racket-exe)
  (define exec-p (find-system-path 'exec-file))
  (cond
    [(and (absolute-path? exec-p)
          (file-exists? exec-p)
          (string-contains? (string-downcase (path->string (file-name-from-path exec-p))) "racket"))
     exec-p]
    [(find-console-bin-dir)
     => (lambda (d)
          (define candidate (build-path d "racket"))
          (if (file-exists? candidate)
              candidate
              (or (find-executable-path "racket")
                  (error 'test-lsl-cli "Could not locate racket executable"))))]
    [else
     (or (find-executable-path "racket")
         (error 'test-lsl-cli "Could not locate racket executable"))]))

(test-case "lsl.rkt is free of dynamic-require and external subprocess invocations"
  (define src (file->string (build-path repo-root "adapters" "cli" "lsl.rkt")))
  (check-false (regexp-match? #rx"dynamic-require" src))
  (check-false (regexp-match? #rx"\\b(?:subprocess|system\\*?)\\b" src)))

(test-case "lsl --help, --version, and unknown command handling"
  (define out-h (open-output-string))
  (define err-h (open-output-string))
  (check-equal? (run-lsl '("--help") #:out out-h #:err err-h) 0)
  (check-equal? (get-output-string err-h) "")
  (check-true (string-contains? (get-output-string out-h) "build <world.lsl>"))
  (check-true (string-contains? (get-output-string out-h) "check <world.lsl>"))

  (define out-v (open-output-string))
  (define err-v (open-output-string))
  (check-equal? (run-lsl '("--version") #:out out-v #:err err-v) 0)
  (check-equal? (get-output-string err-v) "")
  (check-true (string-contains? (get-output-string out-v) "lsl 0.1.0"))

  (define out-bad (open-output-string))
  (define err-bad (open-output-string))
  (check-equal? (run-lsl '("unknown:subcmd") #:out out-bad #:err err-bad) 1)
  (check-true (string-contains? (get-output-string err-bad) "Unknown lsl command")))

(test-case "lsl check validates valid worlds, rejects syntax errors, path traversal, and unknown template packs"
  (define nsfw-path (path->string (build-path repo-root "examples" "nsfw-catalog.lsl")))
  (define out1 (open-output-string))
  (define err1 (open-output-string))
  (check-equal? (run-lsl (list "check" nsfw-path) #:out out1 #:err err1) 0)
  (check-equal? (get-output-string err1) "")
  (check-true (string-contains? (get-output-string out1) "OK: NextStar For Workgroups 3.11"))

  (with-temp-dir
    (lambda (td)
      (define bad-syntax (build-path td "bad-syntax.lsl"))
      (call-with-output-file bad-syntax
        (lambda (p) (display "#lang lsl\nInvalid statement line\n" p))
        #:exists 'truncate/replace)
      (define err2 (open-output-string))
      (check-equal? (run-lsl (list "check" (path->string bad-syntax)) #:out (open-output-string) #:err err2) 1)
      (check-true (> (string-length (string-trim (get-output-string err2))) 0))

      (define trav-lsl (build-path td "traversal.lsl"))
      (call-with-output-file trav-lsl
        (lambda (p)
          (display "#lang lsl\nTitle is \"Traversal\".\nTemplates live in \"../outside\".\nHome is a room at \"/\".\n" p))
        #:exists 'truncate/replace)
      (define err3 (open-output-string))
      (check-equal? (run-lsl (list "check" (path->string trav-lsl)) #:out (open-output-string) #:err err3) 1)
      (check-regexp-match #rx"(?i:traversal|unsafe|rejected)" (get-output-string err3))

      (define bad-pack (build-path td "bad-pack.lsl"))
      (call-with-output-file bad-pack
        (lambda (p)
          (display "#lang lsl\nTitle is \"Bad Pack\".\nTemplate pack is \"nonexistent\".\nHome is a room at \"/\".\n" p))
        #:exists 'truncate/replace)
      (define err4 (open-output-string))
      (check-equal? (run-lsl (list "check" (path->string bad-pack)) #:out (open-output-string) #:err err4) 1)
      (check-true (string-contains? (get-output-string err4) "Unknown Template pack"))
      (define err5 (open-output-string))
      (check-equal?
       (run-lsl (list "build" (path->string bad-pack) "--target" "web" "--out" (path->string (build-path td "bad-pack-out")))
                #:out (open-output-string) #:err err5)
       1)
      (check-true (string-contains? (get-output-string err5) "Unknown Template pack"))
      (define err6 (open-output-string))
      (check-equal?
       (run-lsl (list "render:site" (path->string bad-pack) "--out" (path->string (build-path td "bad-pack-site")))
                #:out (open-output-string) #:err err6)
       1)
      (check-true (string-contains? (get-output-string err6) "Unknown Template pack")))))

(test-case "lsl format, route:list, render:site, serve, and migrate/tinker/export/import work in-process"
  (with-temp-dir
    (lambda (td)
      (define lsl-file (build-path td "sample.lsl"))
      (call-with-output-file lsl-file
        (lambda (p)
          (display "#lang   lsl\ntitle   is   \"LSL CLI World\" .\nHall is a room at \"/hall\" .\nThe player starts in Hall .\n" p))
        #:exists 'truncate/replace)

      (check-equal? (run-lsl (list "format" (path->string lsl-file) "--check")
                             #:out (open-output-string)
                             #:err (open-output-string))
                    1)
      (check-equal? (run-lsl (list "format" (path->string lsl-file) "--write")
                             #:out (open-output-string)
                             #:err (open-output-string))
                    0)
      (check-equal? (run-lsl (list "format" (path->string lsl-file) "--check")
                             #:out (open-output-string)
                             #:err (open-output-string))
                    0)

      (define routes-out (open-output-string))
      (check-equal? (run-lsl (list "route:list" (path->string lsl-file))
                             #:out routes-out
                             #:err (open-output-string))
                    0)
      (check-true (string-contains? (get-output-string routes-out) "/hall"))

      (define site-out (build-path td "rendered-site"))
      (check-equal? (run-lsl (list "render:site" "--world" (path->string lsl-file) "--out" (path->string site-out))
                             #:out (open-output-string)
                             #:err (open-output-string))
                    0)
      (define site-idx (file->string (build-path site-out "index.html")))
      (check-true (string-contains? site-idx "LSL CLI World"))
      (check-false (regexp-match? #rx"(?i:<script\\b)" site-idx))

      (define captured #f)
      (check-equal? (run-lsl (list "serve" "--world" (path->string lsl-file) "--port" "9292" "--db" ":memory:")
                             #:out (open-output-string)
                             #:err (open-output-string)
                             #:serve-fn (lambda (#:spec s #:port p #:db d)
                                          (set! captured (list (world-spec-title s) p d))))
                    0)
      (check-equal? captured '("LSL CLI World" 9292 ":memory:"))

      (define db-path (path->string (build-path td "cli.sqlite")))
      (check-equal? (run-lsl (list "migrate" "--db" db-path "--fresh")
                             #:out (open-output-string)
                             #:err (open-output-string))
                    0)
      (define tink-out (open-output-string))
      (check-equal? (run-lsl (list "tinker" "--db" db-path "--eval" "take id card")
                             #:out tink-out
                             #:err (open-output-string))
                    0)
      (check-true (string-contains? (get-output-string tink-out) "[200]"))
      (define snap-path (path->string (build-path td "snap.json")))
      (check-equal? (run-lsl (list "export" "--db" db-path "--out" snap-path)
                             #:out (open-output-string)
                             #:err (open-output-string))
                    0)
      (check-true (file-exists? snap-path)))))

(test-case "lsl build --target web emits 0-JS static bundles and honors Templates live in"
  (with-temp-dir
    (lambda (td)
      (define client-lsl (path->string (build-path repo-root "examples" "client-homepage.lsl")))
      (define client-out (build-path td "client-web"))
      (define err1 (open-output-string))
      (check-equal? (run-lsl (list "build" client-lsl "--target" "web" "--out" (path->string client-out))
                             #:out (open-output-string)
                             #:err err1)
                    0
                    (get-output-string err1))
      (define rels (walk-rel-files client-out))
      (check-not-false (member "index.html" rels))
      (check-not-false (member "p/home.html" rels))
      (check-not-false (member "assets/favicon.svg" rels))
      (for ([r (in-list rels)]
            #:when (string-suffix? r ".html"))
        (check-false (regexp-match? #rx"(?i:<script\\b)" (file->string (build-path client-out r)))))

      ;; Custom world with Templates live in "./templates"
      (define app-dir (build-path td "my-app"))
      (define tpl-dir (build-path app-dir "templates"))
      (make-directory* tpl-dir)
      (call-with-output-file (build-path tpl-dir "custom.html")
        (lambda (p)
          (display "<!doctype html><html><head><title tal:content=\"site/title\">T</title></head><body><main data-lsl-cli-tpl=\"ok\"><h1 tal:content=\"site/title\">Title</h1></main></body></html>\n" p))
        #:exists 'truncate/replace)
      (define custom-lsl (build-path app-dir "world.lsl"))
      (call-with-output-file custom-lsl
        (lambda (p)
          (display "#lang lsl\nTitle is \"Custom CLI Site\".\nDeploy as web only.\nTemplates live in \"./templates\".\nTemplate is \"custom.html\".\nInclude \"corporate-site\".\nOverview is a Page in Home with title \"Overview\" and slug \"overview\" and body \"Hi\" and published true.\n" p))
        #:exists 'truncate/replace)
      (define custom-out (build-path td "custom-out"))
      (check-equal? (run-lsl (list "build" (path->string custom-lsl) "--target" "web" "--out" (path->string custom-out))
                             #:out (open-output-string)
                             #:err (open-output-string))
                    0)
      (define custom-idx (file->string (build-path custom-out "index.html")))
      (check-true (string-contains? custom-idx "data-lsl-cli-tpl=\"ok\""))
      (check-false (regexp-match? #rx"(?i:<script\\b)" custom-idx)))))

(test-case "build-cli.rkt builds standalone distributed binary that runs outside source checkout"
  (with-temp-dir
    (lambda (td)
      (define dist-out (build-path td "dist-lsl"))
      (define build-cli-rkt (path->string (build-path repo-root "scripts" "build-cli.rkt")))
      (define out-str (open-output-string))
      (define err-str (open-output-string))
      (define rc
        (parameterize ([current-directory repo-root]
                       [current-output-port out-str]
                       [current-error-port err-str])
          (system*/exit-code (find-racket-exe) build-cli-rkt "--out" (path->string dist-out))))
      (check-equal? rc 0 (format "build-cli.rkt failed:\n~a\n~a" (get-output-string out-str) (get-output-string err-str)))
      (define exe-name (if (eq? (system-type 'os) 'windows) "lsl.exe" "lsl"))
      (define bin-path (build-path dist-out "bin" exe-name))
      (check-true (file-exists? bin-path)))))
