#lang racket/base

(require json
         racket/cmdline
         racket/file
         racket/format
         racket/path
         racket/port
         racket/string
         "../../core/world.rkt"
         "../../core/format.rkt"
         "../../core/lsl-compiler.rkt"
         "../../core/tal-builtins.rkt"
         "../../core/tal-render.rkt"
         "../../core/tal-html-parse.rkt"
         "../../core/tal-context.rkt"
         "../../core/aria-audit.rkt"
         "../../core/sql-ddl.rkt"
         "../../core/static-bridge.rkt"
         "../../packs/shop/templates.rkt"
         "../../packs/zengarden/import.rkt"
         "../../packs/zengarden/render.rkt"
         "../server/http.rkt"
         "../ai/pipeline.rkt"
         (only-in "../../scripts/build-app.rkt"
                  build-lsl-app!
                  load-world-merged-templates
                  render-static-web-page
                  find-shop-catalog-pack-rel
                  shop-world-spec?)
         "artisan.rkt")

(provide
 lsl-cli-version
 compile-world-spec-from-file
 run-lsl)

(define lsl-cli-version "1.0.0")

(define (resolve-cli-world-path raw-path)
  (unless (and (string? raw-path) (not (string=? (str-trim raw-path) "")))
    (raise-user-error 'lsl "World file path must be a non-empty string."))
  (define candidate (simple-form-path raw-path))
  (unless (file-exists? candidate)
    (raise-user-error 'lsl "World file not found: ~a" raw-path))
  candidate)

(define (compile-world-spec-from-file raw-path err)
  (define resolved (resolve-cli-world-path raw-path))
  (define src
    (with-handlers ([exn:fail?
                     (lambda (e)
                       (raise-user-error 'lsl "Failed to read ~a: ~a" raw-path (exn-message e)))])
      (file->string resolved)))
  (define res (compile-lsl-source src))
  (unless (lsl-compile-result-ok? res)
    (for ([e (in-list (lsl-compile-result-errors res))])
      (fprintf err "~a:~a:~a: ~a~n"
               raw-path
               (lsl-compile-error-line e)
               (lsl-compile-error-column e)
               (lsl-compile-error-message e)))
    (raise-user-error 'lsl "Failed to compile ~a" raw-path))
  (values resolved (lsl-compile-result-spec res)))

(define (print-lsl-usage out)
  (displayln "Usage: lsl [--world <file.lsl>] <command> [options]" out)
  (displayln "" out)
  (displayln "Commands:" out)
  (displayln "  build <world.lsl> [--target web|game] [--out _site] [--base-url url] [--api-base url] [--interactive] [--no-tts]" out)
  (displayln "  serve [--world file.lsl] [--port 8080] [--listen-ip 127.0.0.1] [--db path|postgres://...] [--static-dir dir] [--debug-tickets] [--allow-host-repl]" out)
  (displayln "  check <world.lsl>                 Compile and validate #lang lsl world and templates" out)
  (displayln "  format [<file.lsl>] [--check|--write] Deterministically format #lang lsl source" out)
  (displayln "  route:list [--world file.lsl]     List derived routes and Before/Check middleware" out)
  (displayln "  render:site [--world file.lsl] [--out dir] Render static TAL/METAL HTML5 pages" out)
  (displayln "  theme import-zengarden <css> [--out dir] [--design name] [--author name] [--url url] [--license lic]" out)
  (displayln "  audit a11y <world.lsl> [--json]   Run structural SXML ARIA audit" out)
  (displayln "  export:supabase <world.lsl> [--out file.sql] Emit PostgreSQL + Supabase RLS migration SQL" out)
  (displayln "  migrate [--db path] [--fresh]     Migrate and seed SQLite world database" out)
  (displayln "  import --from json [--db path]    Import JSON snapshot into SQLite" out)
  (displayln "  export [--db path] [--out json]   Export SQLite world state as portable JSON" out)
  (displayln "  tinker [--db path] [--eval cmd]   Evaluate commands against SQLite world state" out)
  (displayln "" out)
  (displayln "Options:" out)
  (displayln "  --world <file.lsl>                Path to #lang lsl world file" out)
  (displayln "  --version, -V                     Print lsl version" out)
  (displayln "  --help, -h                        Print this help message" out))

(define (extract-positional-world args existing-world flags-with-value)
  (let loop ([rest args] [found existing-world] [kept-rev '()])
    (cond
      [(null? rest)
       (values found (reverse kept-rev))]
      [(string=? (car rest) "--")
       (values found (append (reverse kept-rev) (cdr rest)))]
      [(member (car rest) flags-with-value)
       (if (pair? (cdr rest))
           (loop (cddr rest) found (cons (cadr rest) (cons (car rest) kept-rev)))
           (loop (cdr rest) found (cons (car rest) kept-rev)))]
      [(string-prefix? (car rest) "-")
       (loop (cdr rest) found (cons (car rest) kept-rev))]
      [(not found)
       (loop (cdr rest) (car rest) kept-rev)]
      [else
       (raise-user-error 'lsl "Unexpected positional argument: ~a" (car rest))])))

(define (cmd-build sub-args world-path out _err)
  (define target-arg "web")
  (define out-dir "_site")
  (define base-url "")
  (define api-base "")
  (define interactive? #f)
  (define no-tts? #f)
  (define-values (pos-world clean-args)
    (extract-positional-world sub-args world-path '("--target" "--out" "-o" "--base-url" "--api-base")))
  (define help? #f)
  (let loop ([rest clean-args])
    (when (pair? rest)
      (define a (car rest))
      (cond
        [(or (string=? a "-h") (string=? a "--help"))
         (set! help? #t)]
        [(string=? a "--target")
         (when (null? (cdr rest))
           (raise-user-error 'build "Missing argument for --target"))
         (set! target-arg (cadr rest))
         (loop (cddr rest))]
        [(string-prefix? a "--target=")
         (set! target-arg (substring a (string-length "--target=")))
         (loop (cdr rest))]
        [(or (string=? a "--out") (string=? a "-o"))
         (when (null? (cdr rest))
           (raise-user-error 'build "Missing argument for --out"))
         (set! out-dir (cadr rest))
         (loop (cddr rest))]
        [(string-prefix? a "--out=")
         (set! out-dir (substring a (string-length "--out=")))
         (loop (cdr rest))]
        [(string=? a "--base-url")
         (when (null? (cdr rest))
           (raise-user-error 'build "Missing argument for --base-url"))
         (set! base-url (cadr rest))
         (loop (cddr rest))]
        [(string-prefix? a "--base-url=")
         (set! base-url (substring a (string-length "--base-url=")))
         (loop (cdr rest))]
        [(string=? a "--api-base")
         (when (null? (cdr rest))
           (raise-user-error 'build "Missing argument for --api-base"))
         (set! api-base (cadr rest))
         (loop (cddr rest))]
        [(string-prefix? a "--api-base=")
         (set! api-base (substring a (string-length "--api-base=")))
         (loop (cdr rest))]
        [(string=? a "--interactive")
         (set! interactive? #t)
         (loop (cdr rest))]
        [(string=? a "--no-tts")
         (set! no-tts? #t)
         (loop (cdr rest))]
        [else
         (raise-user-error 'build "Unknown option for build: ~a" a)])))
  (cond
    [help?
     (displayln "Usage: lsl build <world.lsl> [--target web|game] [--out _site] [--base-url url] [--interactive] [--no-tts]" out)
     0]
    [else
     (unless (and pos-world (not (string=? (str-trim pos-world) "")))
       (raise-user-error 'build "Missing <world.lsl> path (or pass --world <world.lsl>)."))
     (build-lsl-app! #:world pos-world
                     #:target target-arg
                     #:out out-dir
                     #:base-url base-url
                     #:api-base api-base
                     #:interactive? interactive?
                     #:tts? (not no-tts?))
     0]))

(define (cmd-check sub-args world-path out err)
  (define-values (pos-world clean-args)
    (extract-positional-world sub-args world-path '()))
  (when (member "--help" clean-args)
    (displayln "Usage: lsl check <world.lsl>" out)
    (set! clean-args '("--help")))
  (cond
    [(or (member "--help" clean-args) (member "-h" clean-args))
     (displayln "Usage: lsl check <world.lsl>" out)
     0]
    [(pair? clean-args)
     (raise-user-error 'check "Unknown option for check: ~a" (car clean-args))]
    [else
     (unless (and pos-world (not (string=? (str-trim pos-world) "")))
       (raise-user-error 'check "Missing <world.lsl> path (or pass --world <world.lsl>)."))
     (define-values (resolved-path spec) (compile-world-spec-from-file pos-world err))
     (define raw-pack (string-downcase (string-trim (or (world-spec-template-pack spec) ""))))
     (unless (string=? raw-pack "")
       (define pack-reg (hash "shop" shop-tal-templates
                              "builtin" builtin-tal-templates
                              "default" builtin-tal-templates))
       (unless (resolve-pack-templates raw-pack pack-reg)
         (raise-user-error 'check "Unknown Template pack in ~a: ~s" pos-world raw-pack)))
     (load-world-merged-templates resolved-path
                                  spec
                                  (if (shop-world-spec? spec) shop-tal-templates builtin-tal-templates))
     (when (shop-world-spec? spec)
       (find-shop-catalog-pack-rel spec))
     (fprintf out
              "OK: ~a (~a room(s), ~a kind(s), ~a rule(s))~n"
              (world-spec-title spec)
              (length (world-rooms-list spec))
              (length (world-kinds-list spec))
              (length (world-spec-rules spec)))
     0]))

(define (detect-default-static-dir world-path)
  (define world-dir (and world-path (path-only world-path)))
  (define cwd (current-directory))
  (define candidates
    (filter values
            (list (and world-dir (build-path world-dir "dist"))
                  (build-path cwd "dist")
                  (build-path cwd "adapters" "browser" "web"))))
  (for/first ([d (in-list candidates)]
              #:when (and (directory-exists? d)
                          (file-exists? (build-path d "index.html"))))
    (path->string (simple-form-path d))))

(define (cmd-lsl-serve sub-args world-path out _err serve-fn)
  (define port 8080)
  (define listen-ip "127.0.0.1")
  (define db-path "lsl-world.sqlite")
  (define static-dir #f)
  (define debug-tickets? #f)
  (define allow-host-repl? #f)
  (define-values (pos-world clean-args)
    (extract-positional-world sub-args world-path '("--port" "-p" "--listen-ip" "--db" "--static-dir")))
  (define help? #f)
  (let loop ([rest clean-args])
    (when (pair? rest)
      (define a (car rest))
      (cond
        [(or (string=? a "-h") (string=? a "--help"))
         (set! help? #t)]
        [(or (string=? a "--port") (string=? a "-p"))
         (when (null? (cdr rest))
           (raise-user-error 'serve "Missing value for --port"))
         (define p (string->number (cadr rest)))
         (unless (and p (exact-integer? p) (<= 1 p 65535))
           (raise-user-error 'serve "Invalid port: ~a" (cadr rest)))
         (set! port p)
         (loop (cddr rest))]
        [(string=? a "--listen-ip")
         (when (null? (cdr rest))
           (raise-user-error 'serve "Missing value for --listen-ip"))
         (set! listen-ip (cadr rest))
         (loop (cddr rest))]
        [(string=? a "--db")
         (when (null? (cdr rest))
           (raise-user-error 'serve "Missing value for --db"))
         (set! db-path (cadr rest))
         (loop (cddr rest))]
        [(string=? a "--static-dir")
         (when (null? (cdr rest))
           (raise-user-error 'serve "Missing value for --static-dir"))
         (set! static-dir (cadr rest))
         (loop (cddr rest))]
        [(string=? a "--debug-tickets")
         (set! debug-tickets? #t)
         (loop (cdr rest))]
        [(string=? a "--allow-host-repl")
         (set! allow-host-repl? #t)
         (loop (cdr rest))]
        [else
         (raise-user-error 'serve "Unknown option for serve: ~a" a)])))
  (cond
    [help?
     (displayln "Usage: lsl serve [--world file.lsl] [--port 8080] [--listen-ip 127.0.0.1] [--db lsl-world.sqlite] [--static-dir dir]" out)
     0]
    [else
     (define-values (resolved-path spec)
       (if pos-world
           (compile-world-spec-from-file pos-world (current-error-port))
           (values #f default-world-spec)))
     (cond
       [(procedure? serve-fn)
        (serve-fn #:spec spec #:port port #:db db-path)
        0]
       [else
        (define chosen-static (or static-dir (detect-default-static-dir resolved-path)))
        (start-lsl-server spec
                          #:port port
                          #:listen-ip listen-ip
                          #:db db-path
                          #:static-dir chosen-static
                          #:ai-intent-fn (make-server-intent-handler)
                          #:debug-tickets? debug-tickets?
                          #:allow-host-repl? allow-host-repl?)
        0])]))

(define (cmd-theme sub-args out err)
  (when (or (null? sub-args)
            (member (car sub-args) '("-h" "--help" "help")))
    (displayln "Usage: lsl theme import-zengarden <css-path> [--out dir] [--design name] [--author name] [--url url] [--license lic]" out)
    (set! sub-args '("--help")))
  (cond
    [(member (car sub-args) '("-h" "--help" "help")) 0]
    [(not (string=? (car sub-args) "import-zengarden"))
     (fprintf err "Unknown theme subcommand: ~a~n" (car sub-args))
     1]
    [else
     (define css-path #f)
     (define out-dir "theme")
     (define design #f)
     (define author "Unknown")
     (define source-url "https://www.csszengarden.com/")
     (define license "CC-BY-NC-SA-3.0")
     (let loop ([rest (cdr sub-args)])
       (when (pair? rest)
         (define a (car rest))
         (cond
           [(string=? a "--out") (set! out-dir (cadr rest)) (loop (cddr rest))]
           [(string=? a "--design") (set! design (cadr rest)) (loop (cddr rest))]
           [(string=? a "--author") (set! author (cadr rest)) (loop (cddr rest))]
           [(string=? a "--url") (set! source-url (cadr rest)) (loop (cddr rest))]
           [(string=? a "--license") (set! license (cadr rest)) (loop (cddr rest))]
           [(not (string-prefix? a "-")) (set! css-path a) (loop (cdr rest))]
           [else (raise-user-error 'theme "Unknown option: ~a" a)])))
     (unless (and css-path (file-exists? css-path))
       (raise-user-error 'theme "CSS file not found: ~a" (or css-path "(missing)")))
     (define import-res
       (import-zengarden-theme!
        css-path
        #:out-dir out-dir
        #:design (or design (path->string (file-name-from-path css-path)))
        #:author author
        #:source-url source-url
        #:license license))
     (define manifest (hash-ref import-res 'manifest import-res))
     (fprintf out "Imported Zen Garden theme ~s into ~a (~a asset(s))~n"
              (hash-ref manifest 'design)
              out-dir
              (length (hash-ref import-res 'assets '())))
     0]))

(define (cmd-audit sub-args world-path out err)
  (when (or (null? sub-args)
            (member (car sub-args) '("-h" "--help" "help")))
    (displayln "Usage: lsl audit a11y <world.lsl> [--json]" out)
    (set! sub-args '("--help")))
  (cond
    [(member (car sub-args) '("-h" "--help" "help")) 0]
    [(not (string=? (car sub-args) "a11y"))
     (fprintf err "Unknown audit subcommand: ~a~n" (car sub-args))
     1]
    [else
     (define json? (if (member "--json" (cdr sub-args)) #t #f))
     (define clean-rest (filter (lambda (a) (not (string=? a "--json"))) (cdr sub-args)))
     (define-values (pos-world _extra)
       (extract-positional-world clean-rest world-path '()))
     (unless (and pos-world (not (string=? (str-trim pos-world) "")))
       (raise-user-error 'audit "Missing <world.lsl> path."))
     (define-values (_resolved spec) (compile-world-spec-from-file pos-world err))
     (define state (make-initial-state spec))
     (define design-lc (string-downcase (string-trim (or (world-spec-design spec) ""))))
     (define html
       (if (or (string=? design-lc "zengarden") (string=? design-lc "zen-garden"))
           (render-zengarden-page spec state #:css-href "./theme/style.css")
           (let ([rooms (world-rooms-list spec)]
                 [things (world-things-list state)])
             (render-static-web-page spec
                                    rooms
                                    things
                                    things
                                    builtin-tal-templates
                                    #:record #f
                                    #:is-home? #t
                                    #:interactive? #f))))
     (define sxml (parse-html->sxml html))
     (define report (audit-sxml-aria sxml))
     (if json?
         (write-json (aria-report->jsexpr report) out)
         (display (aria-report->spoken-text report) out))
     (newline out)
     (if (= (hash-ref report 'errorCount 0) 0) 0 1)]))

(define (cmd-export-supabase sub-args world-path out err)
  (define out-file #f)
  (define-values (pos-world clean-args)
    (extract-positional-world sub-args world-path '("--out" "-o")))
  (define help? #f)
  (let loop ([rest clean-args])
    (when (pair? rest)
      (define a (car rest))
      (cond
        [(or (string=? a "-h") (string=? a "--help")) (set! help? #t)]
        [(or (string=? a "--out") (string=? a "-o"))
         (when (null? (cdr rest)) (raise-user-error 'export:supabase "Missing value for --out"))
         (set! out-file (cadr rest))
         (loop (cddr rest))]
        [else (raise-user-error 'export:supabase "Unknown option: ~a" a)])))
  (cond
    [help?
     (displayln "Usage: lsl export:supabase <world.lsl> [--out schema.sql]" out)
     0]
    [else
     (unless (and pos-world (not (string=? (str-trim pos-world) "")))
       (raise-user-error 'export:supabase "Missing <world.lsl> path."))
     (define-values (_resolved spec) (compile-world-spec-from-file pos-world err))
     (define sql (world-spec->supabase-sql spec))
     (cond
       [out-file
        (call-with-output-file out-file
          (lambda (p) (display sql p))
          #:exists 'truncate/replace)
        (fprintf out "Wrote Supabase RLS migration SQL to ~a~n" out-file)]
       [else (display sql out)])
     0]))

(define (run-lsl args
                 #:spec [spec default-world-spec]
                 #:out [out (current-output-port)]
                 #:err [err (current-error-port)]
                 #:serve-fn [serve-fn #f])
  (parameterize ([current-output-port out]
                 [current-error-port err])
    (with-handlers ([exn:fail:user?
                     (lambda (e)
                       (displayln (exn-message e) err)
                       1)]
                    [exn:fail?
                     (lambda (e)
                       (displayln (exn-message e) err)
                       1)])
      (define-values (world-path clean-args) (extract-world-arg args))
      (cond
        [(or (null? clean-args)
             (member (car clean-args) '("-h" "--help" "help")))
         (print-lsl-usage out)
         0]
        [(member (car clean-args) '("-V" "--version" "version"))
         (fprintf out "lsl ~a~n" lsl-cli-version)
         0]
        [else
         (define cmd (car clean-args))
         (define sub-args (cdr clean-args))
         (cond
           [(string=? cmd "build")
            (cmd-build sub-args world-path out err)]
           [(string=? cmd "check")
            (cmd-check sub-args world-path out err)]
           [(string=? cmd "format")
            (cmd-format sub-args world-path out err)]
           [(string=? cmd "serve")
            (cmd-lsl-serve sub-args world-path out err serve-fn)]
           [(string=? cmd "theme")
            (cmd-theme sub-args out err)]
           [(string=? cmd "audit")
            (cmd-audit sub-args world-path out err)]
           [(string=? cmd "export:supabase")
            (cmd-export-supabase sub-args world-path out err)]
           [(member cmd '("route:list" "migrate" "import" "export" "tinker" "render:site"))
            (define-values (pos-world remaining-args)
              (extract-positional-world
               sub-args
               world-path
               '("--db" "--port" "--eval" "--from" "--out" "-o" "--extract-world")))
            (define-values (resolved-path active-spec)
              (if pos-world
                  (compile-world-spec-from-file pos-world err)
                  (values #f spec)))
            (cond
              [(string=? cmd "route:list") (cmd-route-list remaining-args active-spec out err)]
              [(string=? cmd "migrate") (cmd-migrate remaining-args active-spec out err)]
              [(string=? cmd "import") (cmd-import remaining-args active-spec out err)]
              [(string=? cmd "export") (cmd-export remaining-args active-spec out err)]
              [(string=? cmd "tinker") (cmd-tinker remaining-args active-spec out err)]
              [(string=? cmd "render:site")
               (define wdir (and resolved-path (path-only resolved-path)))
               (cmd-render-site remaining-args active-spec out err wdir)])]
           [else
            (fprintf err "Unknown lsl command: ~a~n" cmd)
            (print-lsl-usage err)
            1])]))))

(module+ main
  (define exit-code (run-lsl (vector->list (current-command-line-arguments))))
  (unless (= exit-code 0)
    (exit exit-code)))
