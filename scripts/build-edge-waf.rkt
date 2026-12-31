#lang racket/base

;; Single-source RacketScript build pipeline for the Edge WAF engine.
;; Compiles adapters/edge/waf-entry.rkt (+ core/waf.rkt, core/strings.rkt,
;; core/validation.rkt, core/world.rkt) into a lean, self-contained ES6 bundle
;; under adapters/edge/cloudflare/src/edge/generated/waf-core.js with zero
;; host-specific paths.

(require racket/cmdline
         racket/file
         racket/list
         racket/path
         racket/runtime-path
         racket/string
         racket/system
         setup/dirs)

(define-runtime-path script-dir ".")

(define REQUIRED-EXPORTS
  '("WAF_VALID_MODES"
    "WAF_DEFAULT_SCRIPTS"
    "WAF_EXTRA_SCRIPTS"
    "WAF_STANDARD_METHODS"
    "normalizeWafMode"
    "isWafSensitiveKey"
    "detectWafScripts"
    "checkWafUnicodeText"
    "redactWafHeaders"
    "redactWafQuery"
    "compileDefaultEdgeWafPolicy"
    "compileWafPolicy"
    "extractWafShape"
    "evaluateWafRequest"
    "mergeWafLearnedShapes"
    "exportWafPolicy"))

(define STAGED-SOURCE-FILES
  '("core/strings.rkt"
    "core/validation.rkt"
    "core/world.rkt"
    "core/waf.rkt"
    "adapters/edge/waf-entry.rkt"))

(define (find-racket-exe)
  (define exec-p (find-system-path 'exec-file))
  (cond
    [(and (absolute-path? exec-p) (file-exists? exec-p)) exec-p]
    [(find-console-bin-dir)
     => (lambda (d)
          (define names (if (eq? (system-type 'os) 'windows) '("Racket.exe" "racket.exe") '("racket")))
          (or (for/or ([n (in-list names)])
                (define c (build-path d n))
                (and (file-exists? c) c))
              (find-executable-path "racket")
              (error 'build-edge-waf "Could not locate racket executable")))]
    [else
     (or (find-executable-path "racket")
         (error 'build-edge-waf "Could not locate racket executable"))]))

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

(define (find-esbuild-cmd repo-root)
  (define bin-dir (build-path repo-root "adapters" "edge" "cloudflare" "node_modules" ".bin"))
  (define candidates
    (if (eq? (system-type 'os) 'windows)
        (list (build-path bin-dir "esbuild.cmd")
              (build-path bin-dir "esbuild.exe")
              (find-executable-path "esbuild.cmd")
              (find-executable-path "esbuild"))
        (list (build-path bin-dir "esbuild")
              (find-executable-path "esbuild"))))
  (for/or ([c (in-list candidates)])
    (and c (file-exists? c) c)))

(define (walk-files root)
  (if (not (directory-exists? root))
      '()
      (for/fold ([acc '()])
                ([p (in-directory root)])
        (if (file-exists? p)
            (cons p acc)
            acc))))

(define (normalize-windows-js-imports! js-root)
  (when (eq? (system-type 'os) 'windows)
    (for ([p (in-list (walk-files js-root))]
          #:when (string-suffix? (path->string p) ".js"))
      (define src (file->string p))
      (define fixed
        (regexp-replace* #px"(from\\s+|import\\s+)([\"'])((?:[^\"'\\\\]|\\\\[^\"'])*\\.js)\\2"
                         src
                         (lambda (_all kw q spec)
                           (string-append kw q (string-replace spec "\\" "/") q))))
      (unless (string=? fixed src)
        (call-with-output-file p
          (lambda (out) (display fixed out))
          #:exists 'truncate/replace)))))

(define (stage-waf-sources! repo-root stage-root)
  (for ([rel (in-list STAGED-SOURCE-FILES)])
    (define src (build-path repo-root rel))
    (unless (file-exists? src)
      (error 'build-edge-waf "Missing source file: ~a" src))
    (define dst (build-path stage-root rel))
    (define parent (path-only dst))
    (when parent (make-directory* parent))
    (copy-file src dst #t))
  (define exports-list (string-join REQUIRED-EXPORTS " "))
  (define bundle-root (build-path stage-root "waf-bundle-root.rkt"))
  (call-with-output-file bundle-root
    (lambda (out)
      (display "#lang racketscript/base\n" out)
      (display "(require \"adapters/edge/waf-entry.rkt\")\n" out)
      (fprintf out "(provide ~a)\n" exports-list)
      (fprintf out "(void (list ~a))\n" exports-list))
    #:exists 'truncate/replace)
  bundle-root)

(define (find-waf-entry-js modules-dir)
  (sort (for/list ([p (in-list (walk-files modules-dir))]
                   #:when (equal? (path->string (file-name-from-path p)) "waf-entry.rkt.js"))
          p)
        string<?
        #:key path->string))

(define (run-esbuild-bundle! esbuild-exe entry-js out-file)
  (define args
    (list (path->string entry-js)
          "--bundle"
          "--format=esm"
          "--platform=neutral"
          "--target=es2022"
          "--minify"
          "--legal-comments=none"
          (string-append "--outfile=" (path->string out-file))))
  (if (and (eq? (system-type 'os) 'windows)
           (string-suffix? (string-downcase (path->string esbuild-exe)) ".cmd"))
      (let ([cmd-exe (or (find-executable-path "cmd.exe") "cmd.exe")])
        (apply system* cmd-exe "/c" (path->string esbuild-exe) args))
      (apply system* esbuild-exe args)))

(define (verify-no-host-paths! out-file)
  (define text (file->string out-file))
  (define host-re (pregexp (string-append "(?<![A-Za-z0-9_])/(?:" "Us" "ers|" "ho" "me)/[A-Za-z0-9._-]*")))
  (define win-re (pregexp (string-append "[A-Za-z]:\\\\" "Us" "ers\\\\")))
  (when (or (regexp-match? host-re text) (regexp-match? win-re text))
    (error 'build-edge-waf "Host-specific path leaked into generated bundle: ~a" out-file)))

(define (run-build!)
  (define repo-root (simplify-path (build-path script-dir "..")))
  (define gen-dir (build-path repo-root "adapters" "edge" "cloudflare" "src" "edge" "generated"))
  (define out-file (build-path gen-dir "waf-core.js"))
  (define racks-cmd (find-racks-cmd))
  (define esbuild-exe (find-esbuild-cmd repo-root))
  (unless esbuild-exe
    (error 'build-edge-waf
           "Could not locate esbuild (expected under adapters/edge/cloudflare/node_modules/.bin/esbuild)"))

  (define td (make-temporary-directory "lsl-edge-waf-build-~a"))
  (dynamic-wind
    void
    (lambda ()
      (define stage-root (build-path td "src"))
      (make-directory* stage-root)
      (stage-waf-sources! repo-root stage-root)

      (define racks-out (build-path stage-root "racks-out"))
      (define ok?
        (parameterize ([current-directory stage-root])
          (apply system*
                 (car racks-cmd)
                 (append (cdr racks-cmd)
                         (list "-t" "plain" "-n" "-d" "racks-out" "waf-bundle-root.rkt")))))
      (unless ok?
        (error 'build-edge-waf "RacketScript compilation of adapters/edge/waf-entry.rkt failed"))

      (normalize-windows-js-imports! racks-out)

      (define modules-dir (build-path racks-out "modules"))
      (define matches (find-waf-entry-js modules-dir))
      (when (null? matches)
        (error 'build-edge-waf "Could not locate compiled waf-entry.rkt.js under ~a" modules-dir))
      (define entry-js (car matches))

      (define wrapper-js (build-path td "waf-wrapper.js"))
      (define exports-csv (string-join REQUIRED-EXPORTS ", "))
      (define rel-entry
        (string-replace (path->string (find-relative-path td entry-js)) "\\" "/"))
      (call-with-output-file wrapper-js
        (lambda (out)
          (fprintf out "export { ~a } from \"./~a\";\n" exports-csv rel-entry))
        #:exists 'truncate/replace)

      (make-directory* gen-dir)
      (define tmp-bundle (build-path td "waf-core.js"))
      (unless (run-esbuild-bundle! esbuild-exe wrapper-js tmp-bundle)
        (error 'build-edge-waf "esbuild bundling of compiled WAF module failed"))

      (define header
        (string-append
         "// Auto-generated by scripts/build-edge-waf.rkt from core/waf.rkt via RacketScript.\n"
         "// Do not edit by hand; run `racket scripts/build-edge-waf.rkt` to regenerate.\n"))
      (define bundled (file->string tmp-bundle))
      (call-with-output-file out-file
        (lambda (out)
          (display header out)
          (display bundled out))
        #:exists 'truncate/replace)

      (verify-no-host-paths! out-file)
      (printf "Built Edge WAF ES6 bundle: ~a (~a bytes)\n"
              out-file
              (file-size out-file)))
    (lambda ()
      (when (directory-exists? td)
        (with-handlers ([exn:fail:filesystem? void])
          (delete-directory/files td))))))

(module+ main
  (command-line
   #:program "build-edge-waf.rkt"
   #:args ()
   (run-build!)))
