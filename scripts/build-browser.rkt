#lang racket/base

(require file/sha1
         json
         racket/cmdline
         racket/file
         racket/list
         racket/path
         racket/port
         racket/runtime-path
         racket/set
         racket/string
         racket/system
         setup/dirs)

(define-runtime-path script-dir ".")

(define REQUIRED-EXPORTS
  '("listWorlds"
    "initWorld"
    "tokenizeLsl"
    "formatLsl"
    "compileLsl"
    "initCustomWorld"
    "getScene"
    "getVocabulary"
    "getSitemap"
    "searchWorld"
    "isThingReadable"
    "runCommand"
    "runAction"
    "teleportArrive"
    "getBlueprint"
    "listSoundtracks"
    "getSoundtrack"
    "soundtrackForRoom"
    "exportState"
    "importState"
    "reconcileStateFixtures"
    "setSessionContext"
    "markdownExcerpt"
    "markdownToc"
    "evaluateTales"
    "renderTalMetalTemplate"
    "renderSiteWithTalMetal"
    "buildTalMetalContext"
    "renderShopTalPage"
    "markdownToHtml"))

(define REQUIRED-WEB-FILES
  '("NOTICE"
    "THIRD_PARTY_NOTICES.md"
    "js-entry.js"
    "index.html"
    "theme-init.js"
    "style.css"
    "app.js"
    "lazy-modules.js"
    "stage.js"
    "modes.js"
    "modes/catalog-pack.js"
    "modes/shop-cart.js"
    "modes/shop-view.js"
    "modes/lsl-editor.js"
    "splash.js"
    "lsl-sandbox.js"
    "world-browser.js"
    "world-picker-controller.js"
    "zengarden-browser.js"
    "author-assistant.js"
    "tickets-panel.js"
    "modes/browse-article.js"
    "map.js"
    "storage.js"
    "transport.js"
    "speech.js"
    "tts-engine.js"
    "media-capture.js"
    "audio-quick.js"
    "rss-client.js"
    "auth.js"
    "auth/vault.js"
    "static-bundle.js"
    "templates/corporate-shell.html"
    "templates/corporate-page.html"
    "templates/wiki-handbook.html"
    "visuals.js"
    "mod-parser.js"
    "mod-browser.js"
    "tracker.js"
    "sync.js"
    "pwa.js"
    "pub-audio.js"
    "pub-wiki.js"
    "vote-board.js"
    "computer-ui.js"
    "chat-companion.js"
    "ai-intent.js"
    "ai-worker.js"
    "admin-observability.js"
    "styles/computer.css"
    "styles/web-archetypes.css"
    "styles/shop.css"
    "styles/splash.css"
    "styles/sandbox.css"
    "styles/world-browser.css"
    "styles/zengarden-browser.css"
    "manifest.webmanifest"
    "sw.js"
    "sw-precache-manifest.json"
    "assets/favicon.svg"
    "assets/pwa-icon.svg"
    "assets/pwa-icon-192.png"
    "assets/pwa-icon-512.png"
    "assets/music/concorde-first-class.mod"
    "assets/music/pina-colada-cove.mod"
    "assets/music/mach2-midnight.mod"
    "assets/manifest.json"
    "assets/starters/studio-desk.webp"
    "assets/starters/editorial-table.webp"
    "assets/starters/craft-workshop.webp"
    "assets/starters/minimal-office.webp"
    "assets/posters/thinking-machines-1.webp"
    "assets/posters/thinking-machines-2.webp"
    "assets/posters/thinking-machines-3.webp"
    "assets/posters/lotus-notes-ad.webp"
    "assets/posters/powerbuilder-sign.webp"
    "assets/posters/powerbuilder-sign-back.webp"
    "assets/posters/os2-warp-ad.webp"
    "assets/posters/os2-neon-billboard.webp"
    "assets/posters/flopperus-sign.webp"
    "assets/alley-plate.webp"
    "assets/alley-noir-plate.webp"
    "assets/bar-plate.webp"
    "assets/bar-noir-plate.webp"
    "assets/vip-plate.webp"
    "assets/vip-noir-plate.webp"
    "assets/flopperus-plate.webp"
    "assets/flopperus-noir-plate.webp"
    "assets/blog-plate.webp"
    "assets/blog-noir-plate.webp"
    "assets/linkedin-plate.webp"
    "assets/linkedin-noir-plate.webp"
    "assets/bar-fg.png"
    "assets/vip-fg.png"
    "assets/larry-sheet.png"
    "assets/larry-noir-sheet.png"
    "assets/memo-sprite.svg"
    "assets/alley.svg"
    "assets/bar.svg"
    "assets/vip.svg"
    "assets/flopperus.svg"
    "assets/nsfw/catalog-pack.json"
    "assets/tts/LICENSES.md"
    "assets/tts/MANIFEST.json"
    "assets/tts/paradee.mjs"
    "assets/tts/paradee-worker.mjs"
    "assets/tts/player.mjs"
    "assets/tts/player-worklet.js"
    "assets/tts/engine/pdn.mjs"
    "assets/tts/engine/pdn.wasm"
    "assets/tts/engine/pdn_r.wasm"
    "assets/tts/frontend/espeak_chain.mjs"
    "assets/tts/frontend/misaki.js"
    "assets/tts/frontend/misaki_lite.mjs"
    "assets/tts/frontend/plx2.mjs"
    "assets/tts/frontend/plx2_nn.wasm"
    "assets/tts/frontend/tokenizer.mjs"
    "assets/tts/frontend/tokenizer.json"
    "assets/tts/frontend/us.plx2"
    "assets/tts/weights/v3.pdn"))

(define HTML-ABS-RE
  #px"(?:src|href|action|poster)\\s*=\\s*[\"']/(?!/)[^\"']*[\"']")

(define CSS-ABS-RE
  #px"url\\(\\s*[\"']?/(?!/)[^)\"']*[\"']?\\)|@import\\s+[\"']/(?!/)[^\"']*[\"']")

(define JS-ABS-RE
  #px"(?:from\\s+|import\\s*\\(\\s*|(?:src|href)\\s*=\\s*)[\"']/(?!/)[^\"']*[\"']|url\\(\\s*[\"']?/(?!/)[^)\"']*[\"']?\\)|[\"']/(?:assets|js|css|style\\.css|app\\.js|stage\\.js|modes\\.js|map\\.js|auth\\.js|js-entry\\.js|transport\\.js|storage\\.js|speech\\.js|manifest\\.json|index\\.html)[^\"']*[\"']")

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
                  (error 'build-browser "Could not locate racket executable"))))]
    [else
     (or (find-executable-path "racket")
         (error 'build-browser "Could not locate racket executable"))]))

(define (path->posix-relative base target)
  (define rel (find-relative-path base target))
  (string-join (map path->string (explode-path rel)) "/"))

(define (path-has-component? p target-name)
  (for/or ([part (in-list (explode-path p))])
    (equal? (path->string part) target-name)))

(define (walk-files root)
  (if (not (directory-exists? root))
      '()
      (for/fold ([acc '()])
                ([p (in-directory root)])
        (if (file-exists? p)
            (cons p acc)
            acc))))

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
  (for ([rel (in-list '("core" "lang" "tal" "packs" "examples" "adapters/browser" "scripts"))])
    (define src (build-path repo-root rel))
    (when (directory-exists? src)
      (copy-tree! src (build-path stage-root rel) #:ignore? stage-ignore-name?)))
  (define info-rkt (build-path repo-root "info.rkt"))
  (when (file-exists? info-rkt)
    (copy-file info-rkt (build-path stage-root "info.rkt") #t))
  (define exports-list (string-join REQUIRED-EXPORTS " "))
  (define bundle-root (build-path stage-root "bundle-root.rkt"))
  (call-with-output-file bundle-root
    (lambda (out)
      (display "#lang racketscript/base\n" out)
      (display "(require \"adapters/browser/entry.rkt\")\n" out)
      (fprintf out "(provide ~a)\n" exports-list)
      (fprintf out "(void (list ~a))\n" exports-list))
    #:exists 'truncate/replace))

(define (link-or-copy! src dst)
  (with-handlers ([exn:fail:filesystem?
                   (lambda (_e)
                     (cond
                       [(and (eq? (system-type 'os) 'windows) (directory-exists? src))
                        (define cmd-exe (or (find-executable-path "cmd.exe") "cmd.exe"))
                        (define ok? (system* cmd-exe "/c" "mklink" "/J" (path->string dst) (path->string src)))
                        (unless ok?
                          (copy-tree! src dst))]
                       [(directory-exists? src) (copy-tree! src dst)]
                       [(file-exists? src) (copy-file src dst #t)]))])
    (make-file-or-directory-link src dst)))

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
        (link-or-copy! (build-path real-ver-dir item)
                       (build-path temp-ver-dir item)))))
  (define staged-links (build-path temp-ver-dir "links.rktd"))
  (define stage-path-str (path->string (simple-form-path stage-root)))
  (define entries
    (if (file-exists? real-links)
        (let ([v (call-with-input-file real-links read)])
          (if (list? v) v '()))
        '()))
  (define kept
    (filter (lambda (e) (not (and (pair? e) (equal? (car e) "lsl")))) entries))
  (define updated
    (append kept (list (list "lsl" (string->bytes/utf-8 stage-path-str)))))
  (call-with-output-file staged-links
    (lambda (p)
      (write updated p)
      (newline p))
    #:exists 'truncate/replace)
  (define parsed-staged (call-with-input-file staged-links read))
  (unless (and (list? parsed-staged)
               (ormap (lambda (e)
                        (and (pair? e)
                             (equal? (car e) "lsl")
                             (pair? (cdr e))
                             (equal? (cadr e) (string->bytes/utf-8 stage-path-str))))
                      parsed-staged))
    (error 'build-browser "Failed to rewrite links.rktd with stage_root"))
  (define env (environment-variables-copy (current-environment-variables)))
  (environment-variables-set! env #"PLTADDONDIR"
                              (string->bytes/utf-8 (path->string addon-tmp)))
  env)

(define (compute-racketscript-digest repo-root)
  (define out (open-output-bytes))
  (define exports-json
    (string-append "[" (string-join (map jsexpr->string REQUIRED-EXPORTS) ", ") "]"))
  (write-bytes (string->bytes/utf-8 exports-json) out)

  (define rel-map (make-hash))
  (for ([rel-dir (in-list '("core" "lang" "tal" "packs" "examples"))])
    (define base (build-path repo-root rel-dir))
    (for ([p (in-list (walk-files base))])
      (define ext (path-get-extension p))
      (when (and (not (path-has-component? p "compiled"))
                 (or (equal? ext #".rkt")
                     (equal? ext #".lsl")
                     (equal? ext #".html")
                     (equal? ext #".css")))
        (hash-set! rel-map (path->posix-relative repo-root p) p))))

  (define tpl-dir (build-path repo-root "adapters" "browser" "web" "templates"))
  (when (directory-exists? tpl-dir)
    (for ([entry (in-list (walk-files tpl-dir))])
      (when (equal? (path-get-extension entry) #".html")
        (hash-set! rel-map (path->posix-relative repo-root entry) entry))))

  (for ([rel-file (in-list '("adapters/browser/entry.rkt"
                             "info.rkt"
                             "scripts/check_racks.rkt"))])
    (define p (build-path repo-root rel-file))
    (when (file-exists? p)
      (hash-set! rel-map (path->posix-relative repo-root p) p)))

  (for ([rel (in-list (sort (hash-keys rel-map) string<?))])
    (define full-p (hash-ref rel-map rel))
    (write-bytes (string->bytes/utf-8 rel) out)
    (write-byte 0 out)
    (write-bytes (file->bytes full-p) out)
    (write-byte 0 out))

  (bytes->hex-string (sha256-bytes (get-output-bytes out))))

(define (write-sw-precache-manifest dist-dir)
  (define excluded-exact
    (set "sw.js"
         "sw-precache-manifest.json"
         "_headers"
         "NOTICE"
         "THIRD_PARTY_NOTICES.md"
         "assets/tts/LICENSES.md"
         "assets/tts/MANIFEST.json"))
  (define precache (mutable-set "./"))

  (for ([file-path (in-list (walk-files dist-dir))])
    (define rel (path->posix-relative dist-dir file-path))
    (unless (set-member? excluded-exact rel)
      (define parts (string-split rel "/"))
      (define ext (let ([e (path-get-extension file-path)])
                    (if e (bytes->string/utf-8 e) "")))
      (cond
        [(equal? (car parts) "shop")
         (void)]
        [(equal? (car parts) "js")
         (when (and (not (member "compiled" parts))
                    (equal? ext ".js"))
           (set-add! precache (string-append "./" rel)))]
        [(equal? (car parts) "assets")
         (cond
           [(or (string-prefix? rel "assets/tts/")
                (string-prefix? rel "assets/posters/")
                (string-prefix? rel "assets/nsfw/img/"))
            ;; Cached lazily on first fetch in sw.js to keep initial SW install fast.
            (void)]
           [(and (string-suffix? rel "-plate.png")
                 (file-exists? (build-path dist-dir
                                           (string-replace rel "-plate.png" "-plate.webp"))))
            (void)]
           [(member ext '(".webp" ".svg" ".png" ".mod" ".json"))
            (set-add! precache (string-append "./" rel))])]
        [else
         (when (member ext '(".html" ".css" ".js" ".mjs" ".webmanifest" ".json"))
           (set-add! precache (string-append "./" rel)))])))

  (define files (sort (set->list precache) string<?))
  (define manifest-path (build-path dist-dir "sw-precache-manifest.json"))
  (define formatted-files
    (string-join (for/list ([f (in-list files)])
                   (string-append "    " (jsexpr->string f)))
                 ",\n"))
  (call-with-output-file manifest-path
    (lambda (out)
      (display "{\n  \"version\": 1,\n  \"files\": [\n" out)
      (display formatted-files out)
      (display "\n  ]\n}\n" out))
    #:exists 'truncate/replace)
  (length files))

(define (verify-dist-files dist-dir)
  (define missing
    (for/list ([rel (in-list REQUIRED-WEB-FILES)]
               #:unless (file-exists? (build-path dist-dir rel)))
      rel))
  (unless (null? missing)
    (error 'build-browser "Missing required file(s) in ~a: ~a" dist-dir missing)))

(define (check-no-root-absolute-assets dist-dir)
  (define files
    (sort (walk-files dist-dir)
          string<?
          #:key (lambda (p) (path->posix-relative dist-dir p))))
  (for ([p (in-list files)])
    (define rel (path->posix-relative dist-dir p))
    (define ext (path-get-extension p))
    (cond
      [(equal? ext #".html")
       (define matches (regexp-match* HTML-ABS-RE (file->string p)))
       (when (pair? matches)
         (error 'build-browser "Root-absolute asset path(s) found in dist/~a: ~a" rel matches))]
      [(equal? ext #".css")
       (define matches (regexp-match* CSS-ABS-RE (file->string p)))
       (when (pair? matches)
         (error 'build-browser "Root-absolute asset path(s) found in dist/~a: ~a" rel matches))]
      [(or (equal? ext #".js") (equal? ext #".mjs"))
       (define matches (regexp-match* JS-ABS-RE (file->string p)))
       (when (pair? matches)
         (error 'build-browser "Root-absolute asset path(s) found in dist/~a: ~a" rel matches))])))

(define (find-entry-js-files modules-dir)
  (sort (for/list ([p (in-list (walk-files modules-dir))]
                   #:when (equal? (path->string (file-name-from-path p)) "entry.rkt.js"))
          p)
        string<?
        #:key path->string))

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

(define (run-build! force?)
  (define repo-root (simplify-path (build-path script-dir "..")))
  (define racket-exe (find-racket-exe))
  (define js-build-dir (build-path repo-root "js-build"))
  (define dist-dir (build-path repo-root "dist"))
  (define web-dir (build-path repo-root "adapters" "browser" "web"))
  (define hash-file (build-path js-build-dir ".lsl-build-hash"))
  (define expected-digest (compute-racketscript-digest repo-root))

  (define cache-hit?
    (and (not force?)
         (directory-exists? js-build-dir)
         (file-exists? hash-file)
         (equal? (string-trim (file->string hash-file)) expected-digest)
         (directory-exists? (build-path js-build-dir "modules"))
         (pair? (find-entry-js-files (build-path js-build-dir "modules")))))

  (if cache-hit?
      (displayln "Reused cached RacketScript build (unchanged sources).")
      (let ()
        (when (or (directory-exists? js-build-dir) (file-exists? js-build-dir))
          (delete-directory/files js-build-dir))
        (define td (make-temporary-directory "lsl-browser-build-~a"))
        (dynamic-wind
          void
          (lambda ()
            (define stage-root (build-path td "src"))
            (define addon-tmp (build-path td "addon"))
            (make-directory* stage-root)
            (make-directory* addon-tmp)
            (stage-sources repo-root stage-root)
            (define env (build-staged-env stage-root addon-tmp))
            (define ok?
              (parameterize ([current-directory stage-root]
                             [current-environment-variables env])
                (system* racket-exe "scripts/check_racks.rkt" "bundle-root.rkt")))
            (unless ok?
              (error 'build-browser "RacketScript bundle compilation failed"))
            (define staged-js-build (build-path stage-root "js-build"))
            (unless (directory-exists? staged-js-build)
              (error 'build-browser "Expected RacketScript output directory: ~a" staged-js-build))
            (copy-tree! staged-js-build js-build-dir))
          (lambda ()
            (when (directory-exists? td)
              (define temp-ver-dir (build-path td "addon" (version)))
              (when (directory-exists? temp-ver-dir)
                (for ([item (in-list (directory-list temp-ver-dir #:build? #f))])
                  (define p (build-path temp-ver-dir item))
                  (when (and (eq? (system-type 'os) 'windows)
                             (not (equal? (path->string item) "links.rktd"))
                             (directory-exists? p))
                    (with-handlers ([exn:fail:filesystem? void])
                      (delete-directory p)))))
              (with-handlers ([exn:fail:filesystem? void])
                (delete-directory/files td)))))
        (call-with-output-file hash-file
          (lambda (out)
            (displayln expected-digest out))
          #:exists 'truncate/replace)))

  (cond
    [(file-exists? dist-dir)
     (delete-directory/files dist-dir)
     (make-directory* dist-dir)]
    [(directory-exists? dist-dir)
     (for ([entry (in-list (directory-list dist-dir #:build? #f))])
       (unless (equal? (path->string entry) "shop")
         (delete-directory/files (build-path dist-dir entry))))]
    [else
     (make-directory* dist-dir)])

  (copy-tree! js-build-dir
              (build-path dist-dir "js")
              #:ignore? (lambda (name) (equal? name ".lsl-build-hash")))
  (normalize-windows-js-imports! (build-path dist-dir "js"))

  (define modules-dir (build-path dist-dir "js" "modules"))
  (define entry-matches (find-entry-js-files modules-dir))
  (when (null? entry-matches)
    (error 'build-browser "Could not find entry.rkt.js under ~a" modules-dir))

  (define entry-rel (string-append "./" (path->posix-relative dist-dir (car entry-matches))))
  (define exports-csv (string-join REQUIRED-EXPORTS ", "))
  (call-with-output-file (build-path dist-dir "js-entry.js")
    (lambda (out)
      (display "// Auto-generated by scripts/build-browser.rkt\n" out)
      (fprintf out "export { ~a } from \"~a\";\n" exports-csv entry-rel))
    #:exists 'truncate/replace)

  (define precache-count
    (if (directory-exists? web-dir)
        (let ()
          (copy-tree! web-dir
                      dist-dir
                      #:ignore? (lambda (name) (or (equal? name ".DS_Store") (equal? name "voice"))))
          (for ([notice-name (in-list '("NOTICE" "THIRD_PARTY_NOTICES.md"))])
            (define notice-src (build-path repo-root notice-name))
            (when (file-exists? notice-src)
              (copy-file notice-src (build-path dist-dir notice-name) #t)))
          (define zg-examples-src (build-path repo-root "packs" "zengarden" "examples"))
          (when (directory-exists? zg-examples-src)
            (copy-tree! zg-examples-src
                        (build-path dist-dir "assets" "zengarden" "examples")))
          (define count (write-sw-precache-manifest dist-dir))
          (verify-dist-files dist-dir)
          (check-no-root-absolute-assets dist-dir)
          count)
        0))

  (printf "Built browser bundle into ~a (entry: ~a, precache=~a files)\n"
          dist-dir
          entry-rel
          precache-count))

(module+ main
  (define force? #f)
  (command-line
   #:program "build-browser.rkt"
   #:once-each
   [("--force") "Bypass the RacketScript build cache and force a clean recompilation."
                (set! force? #t)])
  (run-build! force?))
