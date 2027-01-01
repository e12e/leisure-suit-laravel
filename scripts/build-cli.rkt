#lang racket/base

(require racket/cmdline
         racket/file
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

(define (find-raco-exe)
  (define names (if (eq? (system-type 'os) 'windows) '("raco.exe" "raco") '("raco")))
  (define exec-p (find-system-path 'exec-file))
  (define exec-dir (and (absolute-path? exec-p) (path-only exec-p)))
  (define candidate
    (or (find-exe-in-dir exec-dir names)
        (find-exe-in-dir (find-console-bin-dir) names)
        (for/or ([n (in-list names)]) (find-executable-path n))))
  (unless candidate
    (error 'build-cli "Could not locate raco executable"))
  (path->string candidate))

(define (run-capture exe args cwd)
  (define out-str (open-output-string))
  (define err-str (open-output-string))
  (define code
    (parameterize ([current-directory cwd]
                   [current-output-port out-str]
                   [current-error-port err-str])
      (apply system*/exit-code exe args)))
  (values code (get-output-string out-str) (get-output-string err-str)))

(define (walk-files root)
  (if (not (directory-exists? root))
      '()
      (for/list ([p (in-directory root)]
                 #:when (file-exists? p))
        p)))

(define (verify-bundled-assets! dist-dir)
  (define lib-dir (build-path dist-dir "lib"))
  (unless (directory-exists? lib-dir)
    (error 'build-cli "Missing distributed lib directory: ~a" lib-dir))
  (define files (walk-files lib-dir))
  (define (has-file-named? target)
    (for/or ([p (in-list files)])
      (equal? (path->string (file-name-from-path p)) target)))
  (unless (has-file-named? "favicon.svg")
    (error 'build-cli "Bundled runtime asset favicon.svg missing from ~a" lib-dir))
  (unless (has-file-named? "catalog-pack.json")
    (error 'build-cli "Bundled runtime asset catalog-pack.json missing from ~a" lib-dir))
  (define webp-count
    (for/sum ([p (in-list files)]
              #:when (string-suffix? (path->string p) ".webp"))
      1))
  (unless (> webp-count 50)
    (error 'build-cli "Expected bundled NSFW .webp images inside ~a (found ~a)" lib-dir webp-count))
  (printf "Verified bundled runtime assets in ~a (~a files, ~a .webp images)\n"
          lib-dir
          (length files)
          webp-count))

(define (smoke-test-cli! bin-path repo-root)
  (define smoke-td (make-temporary-directory "lsl-cli-smoke-~a"))
  (dynamic-wind
    void
    (lambda ()
      (define ext-cwd (build-path smoke-td "external-cwd"))
      (make-directory* ext-cwd)

      ;; 1. --help & --version from external directory
      (define-values (rc-help out-help err-help)
        (run-capture bin-path '("--help") ext-cwd))
      (unless (and (= rc-help 0) (string-contains? out-help "build"))
        (error 'build-cli "lsl --help smoke failed (~a): ~a" rc-help err-help))

      (define-values (rc-ver out-ver err-ver)
        (run-capture bin-path '("--version") ext-cwd))
      (unless (and (= rc-ver 0) (string-contains? out-ver "lsl "))
        (error 'build-cli "lsl --version smoke failed (~a): ~a" rc-ver err-ver))

      ;; 2. lsl check on nsfw-catalog.lsl from external directory
      (define nsfw-lsl (path->string (build-path repo-root "examples" "nsfw-catalog.lsl")))
      (define-values (rc-chk out-chk err-chk)
        (run-capture bin-path (list "check" nsfw-lsl) ext-cwd))
      (unless (and (= rc-chk 0) (string-contains? out-chk "OK:"))
        (error 'build-cli "lsl check smoke failed (~a): ~a" rc-chk err-chk))

      ;; 3. lsl build --target web on nsfw-catalog.lsl from external directory
      (define nsfw-out (build-path smoke-td "nsfw-web"))
      (define-values (rc-nsfw _out-nsfw err-nsfw)
        (run-capture bin-path
                     (list "build" nsfw-lsl "--target" "web" "--out" (path->string nsfw-out))
                     ext-cwd))
      (unless (= rc-nsfw 0)
        (error 'build-cli "lsl build nsfw-catalog failed (~a): ~a" rc-nsfw err-nsfw))
      (define nsfw-index (build-path nsfw-out "index.html"))
      (define nsfw-sku
        (build-path nsfw-out "products" "drawing-accessories" "canvas-zipper-tool-bag.html"))
      (unless (and (file-exists? nsfw-index) (file-exists? nsfw-sku))
        (error 'build-cli "Standalone lsl build missing expected shop HTML outputs"))
      (when (regexp-match? #rx"(?i:<script\\b)" (file->string nsfw-index))
        (error 'build-cli "Standalone lsl build emitted unexpected <script> tag"))

      ;; 4. lsl build --target web on client-homepage.lsl from external directory
      (define client-lsl (path->string (build-path repo-root "examples" "client-homepage.lsl")))
      (define client-out (build-path smoke-td "client-web"))
      (define-values (rc-cli _out-cli err-cli)
        (run-capture bin-path
                     (list "build" client-lsl "--target" "web" "--out" (path->string client-out))
                     ext-cwd))
      (unless (= rc-cli 0)
        (error 'build-cli "lsl build client-homepage failed (~a): ~a" rc-cli err-cli))
      (unless (and (file-exists? (build-path client-out "index.html"))
                   (file-exists? (build-path client-out "p" "home.html"))
                   (file-exists? (build-path client-out "assets" "favicon.svg")))
        (error 'build-cli "Standalone lsl build missing expected client-homepage outputs"))
      (when (regexp-match? #rx"(?i:<script\\b)" (file->string (build-path client-out "index.html")))
        (error 'build-cli "Standalone client-homepage emitted unexpected <script> tag"))

      ;; 5. lsl build --target game fails cleanly with non-zero user error when standalone
      (define game-out (build-path smoke-td "game-out"))
      (define-values (rc-game _out-game err-game)
        (run-capture bin-path
                     (list "build" client-lsl "--target" "game" "--out" (path->string game-out))
                     ext-cwd))
      (when (= rc-game 0)
        (error 'build-cli "Expected standalone lsl build --target game to fail non-zero outside source checkout"))
      (unless (> (string-length (string-trim err-game)) 0)
        (error 'build-cli "Expected descriptive stderr error for --target game failure"))

      (printf "Standalone CLI smoke checks passed from external directory (~a).\n" ext-cwd))
    (lambda ()
      (with-handlers ([exn:fail:filesystem? void])
        (delete-directory/files smoke-td)))))

(define (build-cli! out-arg skip-smoke?)
  (define repo-root (simplify-path (build-path script-dir "..")))
  (define raco-exe (find-raco-exe))
  (define lsl-entry (path->string (build-path repo-root "adapters" "cli" "lsl.rkt")))
  (define out-dir
    (let ([p (string->path out-arg)])
      (if (absolute-path? p) p (simplify-path (build-path (current-directory) p)))))

  (define build-td (make-temporary-directory "lsl-cli-exe-~a"))
  (dynamic-wind
    void
    (lambda ()
      (define exe-name (if (eq? (system-type 'os) 'windows) "lsl.exe" "lsl"))
      (define tmp-exe (path->string (build-path build-td exe-name)))
      (define launcher-rkt (path->string (build-path build-td "lsl-launcher.rkt")))
      (call-with-output-file launcher-rkt
        (lambda (out)
          (display "#lang racket/base\n" out)
          (display "(require lsl/adapters/cli/lsl)\n" out)
          (display "(define exit-code (run-lsl (vector->list (current-command-line-arguments))))\n" out)
          (display "(unless (= exit-code 0) (exit exit-code))\n" out))
        #:exists 'truncate/replace)
      (printf "Compiling standalone CLI executable via raco exe...\n")
      (define-values (rc-exe out-exe err-exe)
        (run-capture raco-exe (list "exe" "-o" tmp-exe launcher-rkt) repo-root))
      (unless (= rc-exe 0)
        (error 'build-cli "raco exe failed (~a):\n~a\n~a" rc-exe out-exe err-exe))

      (when (or (directory-exists? out-dir) (file-exists? out-dir))
        (delete-directory/files out-dir))
      (make-directory* (path-only out-dir))

      (printf "Distributing standalone CLI bundle into ~a via raco distribute...\n" out-dir)
      (define-values (rc-dist out-dist err-dist)
        (run-capture raco-exe (list "distribute" (path->string out-dir) tmp-exe) repo-root))
      (unless (= rc-dist 0)
        (error 'build-cli "raco distribute failed (~a):\n~a\n~a" rc-dist out-dist err-dist))

      (define bin-path
        (let ([bin-dir (build-path out-dir "bin")])
          (if (file-exists? (build-path bin-dir exe-name))
              (build-path bin-dir exe-name)
              (build-path out-dir exe-name))))
      (unless (file-exists? bin-path)
        (error 'build-cli "Distributed CLI binary not found: ~a" bin-path))

      (verify-bundled-assets! out-dir)
      (unless skip-smoke?
        (smoke-test-cli! (path->string bin-path) repo-root))
      (printf "Built standalone lsl CLI bundle at ~a\n" bin-path))
    (lambda ()
      (with-handlers ([exn:fail:filesystem? void])
        (delete-directory/files build-td)))))

(module+ main
  (define out-arg "dist-cli/lsl")
  (define skip-smoke? #f)
  (command-line
   #:program "build-cli.rkt"
   #:once-each
   [("--out" "-o") o "Output distribution directory (default: dist-cli/lsl)" (set! out-arg o)]
   [("--skip-smoke") "Skip external-directory smoke checks" (set! skip-smoke? #t)])
  (build-cli! out-arg skip-smoke?))
