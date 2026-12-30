#lang racket/base

(require json
         rackunit
         racket/file
         racket/path
         racket/port
         racket/runtime-path
         racket/string
         racket/system
         setup/dirs)

(define-runtime-path tests-dir ".")
(define repo-root (simplify-path (build-path tests-dir "..")))
(define build-app-rkt (build-path repo-root "scripts" "build-app.rkt"))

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
                  (error 'test-build-app "Could not locate racket executable"))))]
    [else
     (or (find-executable-path "racket")
         (error 'test-build-app "Could not locate racket executable"))]))

(define racket-exe (find-racket-exe))

(define (run-build-app . args)
  (define out-str (open-output-string))
  (define err-str (open-output-string))
  (define code
    (parameterize ([current-directory repo-root]
                   [current-output-port out-str]
                   [current-error-port err-str])
      (apply system*/exit-code racket-exe build-app-rkt args)))
  (values code (get-output-string out-str) (get-output-string err-str)))

(define (walk-rel-files root)
  (for/list ([p (in-directory root)]
             #:when (file-exists? p))
    (path->string (find-relative-path root p))))

(define (with-temp-dir proc)
  (define td (make-temporary-directory "lsl-build-app-test-~a"))
  (dynamic-wind
    void
    (lambda () (proc td))
    (lambda ()
      (with-handlers ([exn:fail:filesystem? void])
        (delete-directory/files td)))))

(test-case "build-app validates flags, missing files, and invalid LSL non-zero"
  (with-temp-dir
    (lambda (td)
      (define-values (rc-bad-target _out1 err1)
        (run-build-app "--world" "examples/client-homepage.lsl"
                       "--target" "desktop"
                       "--out" (path->string (build-path td "bad-target"))))
      (check-true (not (= rc-bad-target 0)))
      (check-regexp-match #rx"Invalid --target" err1)

      (define-values (rc-missing _out2 err2)
        (run-build-app "--world" "examples/nonexistent-world.lsl"
                       "--target" "web"
                       "--out" (path->string (build-path td "missing-world"))))
      (check-true (not (= rc-missing 0)))
      (check-regexp-match #rx"(?i:not found)" err2)

      (define bad-lsl (build-path td "broken.lsl"))
      (call-with-output-file bad-lsl
        (lambda (out) (display "#lang lsl\nCompletely invalid syntax line\n" out))
        #:exists 'truncate/replace)
      (define-values (rc-compile _out3 err3)
        (run-build-app "--world" (path->string bad-lsl)
                       "--target" "web"
                       "--out" (path->string (build-path td "bad-compile"))))
      (check-true (not (= rc-compile 0)))
      (check-true (> (string-length (string-trim err3)) 0)))))

(test-case "build-app --target web emits 0-JS static pages and --interactive adds pub-search.js"
  (with-temp-dir
    (lambda (td)
      (define out-web (build-path td "client-web"))
      (define-values (rc-web _out err-web)
        (run-build-app "--world" "examples/client-homepage.lsl"
                       "--target" "web"
                       "--base-url" "https://northwind.example"
                       "--out" (path->string out-web)))
      (check-equal? rc-web 0 err-web)

      (define rels (walk-rel-files out-web))
      (check-not-false (member "index.html" rels))
      (check-not-false (member "p/home.html" rels))
      (check-not-false (member "p/website-design.html" rels))
      (check-not-false (member "sitemap.xml" rels))
      (check-not-false (member "feed.xml" rels))
      (check-not-false (member "robots.txt" rels))
      (check-not-false (member "assets/favicon.svg" rels))
      (check-false (ormap (lambda (r) (or (string-suffix? r ".js") (string-suffix? r ".mjs"))) rels))

      (for ([r (in-list rels)]
            #:when (string-suffix? r ".html"))
        (define html (file->string (build-path out-web r)))
        (check-false (regexp-match? #rx"(?i:<script\\b)" html))
        (check-false (regexp-match? #rx"mode-adventure-btn|mode-wizard-btn|world-select|adventure-view|wizard-view|quick-worlds-bar" html))
        (check-false (regexp-match? #rx"<details[^>]*class=\"footer-audio-disclosure\"|id=\"pub-(?:read|stop|describe)-btn\"|id=\"pub-search-input\"" html)))

      (define out-int (build-path td "client-web-int"))
      (define-values (rc-int _out2 err-int)
        (run-build-app "--world" "examples/client-homepage.lsl"
                       "--target" "web"
                       "--interactive"
                       "--out" (path->string out-int)))
      (check-equal? rc-int 0 err-int)
      (check-true (file-exists? (build-path out-int "pub-search.js")))
      (define int-index (file->string (build-path out-int "index.html")))
      (check-regexp-match #rx"<script src=\"\\./pub-search\\.js\" defer></script>" int-index))))

(test-case "build-app --target game emits scoped Oregon Trail bundle and --no-tts omits assets/tts/"
  (with-temp-dir
    (lambda (td)
      (define out-game (build-path td "oregon-game"))
      (define-values (rc-game _out err-game)
        (run-build-app "--world" "examples/oregon-trail.lsl"
                       "--target" "game"
                       "--out" (path->string out-game)))
      (check-equal? rc-game 0 err-game)

      (check-true (file-exists? (build-path out-game "js-entry.js")))
      (check-true (file-exists? (build-path out-game "assets" "music" "mach2-midnight.mod")))
      (check-false (file-exists? (build-path out-game "assets" "music" "concorde-first-class.mod")))
      (check-false (file-exists? (build-path out-game "assets" "music" "pina-colada-cove.mod")))
      (check-true (file-exists? (build-path out-game "assets" "tts" "weights" "v3.pdn")))

      (for ([omitted (in-list '("modes/wizard.js"
                                "modes/lsl-editor.js"
                                "auth/publish.js"
                                "static-bundle.js"
                                "admin-observability.js"
                                "vote-board.js"
                                "chat-companion.js"
                                "ai-intent.js"
                                "ai-worker.js"
                                "computer-ui.js"))])
        (check-false (file-exists? (build-path out-game omitted))))

      (define game-html (file->string (build-path out-game "index.html")))
      (check-regexp-match #rx"data-surface=\"game\"" game-html)
      (check-false (regexp-match? #rx"id=\"browse-view\"|id=\"wizard-view\"|class=\"mode-switcher\"|id=\"world-select\"|id=\"quick-worlds-bar\"|id=\"stage-open-browse-btn\"|id=\"open-computer-btn\"|id=\"open-companion-btn\"" game-html))
      (define cfg-m (regexp-match #rx"<script type=\"application/json\" id=\"lsl-standalone-config\">([^<]+)</script>" game-html))
      (check-not-false cfg-m)
      (define cfg (string->jsexpr (cadr cfg-m)))
      (check-equal? (hash-ref cfg 'surface) "game")
      (check-equal? (hash-ref cfg 'worldId) "oregon-trail")
      (check-equal? (hash-ref cfg 'ttsEnabled) #t)

      (define out-no-tts (build-path td "oregon-game-no-tts"))
      (define-values (rc-no-tts _out2 err-no-tts)
        (run-build-app "--world" "examples/oregon-trail.lsl"
                       "--target" "game"
                       "--no-tts"
                       "--out" (path->string out-no-tts)))
      (check-equal? rc-no-tts 0 err-no-tts)
      (check-false (directory-exists? (build-path out-no-tts "assets" "tts")))
      (define no-tts-html (file->string (build-path out-no-tts "index.html")))
      (define no-tts-m (regexp-match #rx"<script type=\"application/json\" id=\"lsl-standalone-config\">([^<]+)</script>" no-tts-html))
      (check-not-false no-tts-m)
      (define no-tts-cfg (string->jsexpr (cadr no-tts-m)))
      (check-equal? (hash-ref no-tts-cfg 'ttsEnabled) #f))))
