#lang racketscript/base

(require (for-syntax racket/base)
         racketscript/interop
         "../../core/world.rkt"
         "../../core/actions.rkt"
         "../../core/rulebooks.rkt"
         "../../core/parser.rkt"
         "../../core/search.rkt"
         "../../core/format.rkt"
         "../../core/strings.rkt"
         "../../core/tracker.rkt"
         "../../core/lsl-compiler.rkt"
         "../../core/tal-html-parse.rkt"
         "../../core/tal-metal.rkt"
         "../../core/tal-context.rkt"
         "../../core/tal-builtins.rkt"
         "../../core/tal-render.rkt"
         "../../packs/shop/templates.rkt"
         "../../packs/shop/render.rkt"
         (prefix-in bar: "../../examples/leftys-crud-bar.lsl")
         (prefix-in blog: "../../examples/blog-wiki.lsl")
         (prefix-in linkedin: "../../examples/tiny-linkedin.lsl")
         (prefix-in oregon: "../../examples/oregon-trail.lsl")
         (prefix-in larryhunt: "../../examples/where-in-the-world-is-larry.lsl")
         (prefix-in chirper: "../../examples/chirper.lsl")
         (prefix-in rss: "../../examples/rss-reader.lsl")
         (prefix-in client: "../../examples/client-homepage.lsl")
         (prefix-in workshop: "../../examples/webapp-tutorial.lsl")
         (prefix-in nsfw: "../../examples/nsfw-catalog.lsl")
         (prefix-in corpwiki: "../../examples/corporate-wiki.lsl"))

(provide
 listWorlds
 initWorld
 tokenizeLsl
 formatLsl
 compileLsl
 initCustomWorld
 getScene
 getVocabulary
 getSitemap
 searchWorld
 isThingReadable
 runCommand
 runAction
 teleportArrive
 getBlueprint
 listSoundtracks
 getSoundtrack
 soundtrackForRoom
 exportState
 importState
 reconcileStateFixtures
 setSessionContext
 markdownExcerpt
 markdownToc
 evaluateTales
 renderTalMetalTemplate
 renderSiteWithTalMetal
 buildTalMetalContext
 renderShopTalPage
 markdownToHtml)

;; ---------------------------------------------------------------------------
;; Compile-Time .lsl Source Embedding (Zero Runtime FS Dependencies)
;; ---------------------------------------------------------------------------

(begin-for-syntax
  (define (read-lsl-file path)
    (call-with-input-file path
      (lambda (in)
        (let loop ([chunks '()])
          (define chunk (read-string 4096 in))
          (if (eof-object? chunk)
              (apply string-append (reverse chunks))
              (loop (cons chunk chunks))))))))

(define-syntax (include-lsl-source stx)
  (define xs (syntax->list stx))
  (unless (and xs (= (length xs) 2) (string? (syntax-e (cadr xs))))
    (raise-syntax-error 'include-lsl-source "expected a filename string" stx))
  (define fname (syntax-e (cadr xs)))
  (define src (syntax-source stx))
  (define base-dir
    (cond
      [(path? src)
       (let-values ([(dir _name _must-be-dir) (split-path src)])
         (if (path? dir) dir (current-directory)))]
      [(string? src)
       (let-values ([(dir _name _must-be-dir) (split-path (string->path src))])
         (if (path? dir) dir (current-directory)))]
      [else (current-directory)]))
  (define full-path (build-path base-dir 'up 'up "examples" fname))
  (unless (file-exists? full-path)
    (raise-syntax-error 'include-lsl-source
                        (format "LSL source file not found: ~a" full-path)
                        stx))
  (datum->syntax stx (read-lsl-file full-path)))

(define bar-lsl-source (include-lsl-source "leftys-crud-bar.lsl"))
(define blog-lsl-source (include-lsl-source "blog-wiki.lsl"))
(define linkedin-lsl-source (include-lsl-source "tiny-linkedin.lsl"))
(define oregon-lsl-source (include-lsl-source "oregon-trail.lsl"))
(define larryhunt-lsl-source (include-lsl-source "where-in-the-world-is-larry.lsl"))
(define chirper-lsl-source (include-lsl-source "chirper.lsl"))
(define rss-lsl-source (include-lsl-source "rss-reader.lsl"))
(define client-lsl-source (include-lsl-source "client-homepage.lsl"))
(define workshop-lsl-source (include-lsl-source "webapp-tutorial.lsl"))
(define nsfw-lsl-source (include-lsl-source "nsfw-catalog.lsl"))
(define corpwiki-lsl-source (include-lsl-source "corporate-wiki.lsl"))

;; ---------------------------------------------------------------------------
;; Multi-World Registry & Opaque State Wrapper
;; ---------------------------------------------------------------------------

(define default-world-id "leftys-bar")

(struct world-entry (id spec make-state lsl-source) #:transparent)
(struct wrapped-state (world-id world-state lsl-source) #:transparent)

(define world-entries
  (list
   (world-entry "leftys-bar" bar:world-spec bar:make-world-state bar-lsl-source)
   (world-entry "blog-wiki" blog:world-spec blog:make-world-state blog-lsl-source)
   (world-entry "tiny-linkedin" linkedin:world-spec linkedin:make-world-state linkedin-lsl-source)
   (world-entry "oregon-trail" oregon:world-spec oregon:make-world-state oregon-lsl-source)
   (world-entry "where-is-larry" larryhunt:world-spec larryhunt:make-world-state larryhunt-lsl-source)
   (world-entry "chirper" chirper:world-spec chirper:make-world-state chirper-lsl-source)
   (world-entry "rss-reader" rss:world-spec rss:make-world-state rss-lsl-source)
   (world-entry "client-homepage" client:world-spec client:make-world-state client-lsl-source)
   (world-entry "webapp-tutorial" workshop:world-spec workshop:make-world-state workshop-lsl-source)
   (world-entry "nsfw-catalog" nsfw:world-spec nsfw:make-world-state nsfw-lsl-source)
   (world-entry "corporate-wiki" corpwiki:world-spec corpwiki:make-world-state corpwiki-lsl-source)))

(define featured-world-ids
  '("leftys-bar" "webapp-tutorial" "nsfw-catalog"))

(define (find-world-entry wid)
  (let loop ([es world-entries])
    (cond
      [(null? es) #f]
      [(string=? (world-entry-id (car es)) wid) (car es)]
      [else (loop (cdr es))])))

(define (infer-world-id-from-spec spec)
  (define title (if (world-spec? spec) (world-spec-title spec) #f))
  (let loop ([es world-entries])
    (cond
      [(null? es) default-world-id]
      [(or (eq? (world-entry-spec (car es)) spec)
           (and (string? title)
                (string=? (world-spec-title (world-entry-spec (car es))) title)))
       (world-entry-id (car es))]
      [else (loop (cdr es))])))

;; ---------------------------------------------------------------------------
;; Pure Racket <-> Plain JS Conversion Helpers
;; ---------------------------------------------------------------------------

(define (rkt->js v)
  (cond
    [(null? v) ($/array)]
    [(boolean? v) v]
    [(number? v) v]
    [(symbol? v) (js-string (symbol->string v))]
    [(string? v) (js-string v)]
    [(hash? v)
     (define obj ($/obj))
     (safe-for-each
      (lambda (p)
        (define k (car p))
        (define jk
          (cond
            [(symbol? k) (js-string (symbol->string k))]
            [(string? k) (js-string k)]
            [($/typeof k "string") k]
            [else (js-string (format "~a" k))]))
        ($/:= ($ obj jk) (rkt->js (cdr p))))
      (hash-map v cons))
     obj]
    [(list? v)
     (define arr ($/array))
     (safe-for-each (lambda (item) ($$ arr.push (rkt->js item))) v)
     arr]
    [(pair? v)
     ($/array (rkt->js (car v)) (rkt->js (cdr v)))]
    [(vector? v)
     (define arr ($/array))
     (safe-for-each (lambda (item) ($$ arr.push (rkt->js item))) (vector->list v))
     arr]
    [($/typeof v "string") v]
    [(void? v) $/null]
    [(or ($/null? v) (not ($/defined? v))) $/null]
    [else v]))

(define (sexpr->js v)
  (cond
    [(null? v) ($/array)]
    [(boolean? v) v]
    [(number? v) v]
    [(symbol? v) (js-string (symbol->string v))]
    [(string? v) (js-string v)]
    [(list? v)
     (define arr ($/array))
     (safe-for-each (lambda (item) ($$ arr.push (sexpr->js item))) v)
     arr]
    [(pair? v)
     ($/array (sexpr->js (car v)) (sexpr->js (cdr v)))]
    [(vector? v)
     (define arr ($/array))
     (safe-for-each (lambda (item) ($$ arr.push (sexpr->js item))) (vector->list v))
     arr]
    [(hash? v) (rkt->js v)]
    [(procedure? v) (js-string "<procedure>")]
    [(void? v) $/null]
    [(or ($/null? v) (not ($/defined? v))) $/null]
    [else (js-string (format "~a" v))]))

(define (js->rkt v)
  (cond
    [(or ($/null? v) (not ($/defined? v))) #f]
    [($/typeof v "boolean") v]
    [($/typeof v "number") v]
    [($/typeof v "string") (js-string->string v)]
    [(js-array? v)
     (safe-map js->rkt (js-array->list v))]
    [(js-object? v)
     (define keys (($ ($ 'Object) 'keys) v))
     (define len ($ keys 'length))
     (define i 0)
     (define acc (hash))
     (run-iterative
      (lambda () (< i len))
      (lambda ()
        (let inner ([k 0])
          (when (and (< k 16) (< i len))
            (define jk ($ keys i))
            (define rk (js-string->string jk))
            (define rv (js->rkt ($ v jk)))
            (set! acc (hash-set acc rk rv))
            (set! i (+ i 1))
            (inner (+ k 1))))))
     acc]
    [else v]))

(define (js-text->rkt v)
  (cond
    [(string? v) v]
    [($/typeof v "string") (js-string->string v)]
    [(symbol? v) (symbol->string v)]
    [(or (not v) ($/null? v) (not ($/defined? v))) ""]
    [($/typeof ($ v 'toString) "function")
     (js-string->string ($$ v.toString))]
    [else ""]))

(define (js-arg->target v)
  (define r (js->rkt v))
  (cond
    [(not r) #f]
    [(symbol? r) r]
    [(string? r)
     (if (string=? (str-trim r) "")
         #f
         r)]
    [else (format "~a" r)]))

(define (resolve-optional-world-id raw)
  (cond
    [(or (not raw) ($/null? raw) (not ($/defined? raw))) #f]
    [(string? raw)
     (let ([trimmed (str-trim raw)])
       (if (string=? trimmed "") #f trimmed))]
    [($/typeof raw "string")
     (let ([trimmed (str-trim (js-string->string raw))])
       (if (string=? trimmed "") #f trimmed))]
    [(symbol? raw)
     (let ([trimmed (str-trim (symbol->string raw))])
       (if (string=? trimmed "") #f trimmed))]
    [else
     (let ([trimmed (str-trim (format "~a" (js->rkt raw)))])
       (if (string=? trimmed "") #f trimmed))]))

(define (resolve-world-entry [raw-world-id #f])
  (define wid (or (resolve-optional-world-id raw-world-id) default-world-id))
  (define entry (find-world-entry wid))
  (unless entry
    ($/throw ($/new (($ 'Error) (js-string (format "Unknown worldId: ~a" wid))))))
  entry)

(define (unwrap-world-session st)
  (cond
    [(wrapped-state? st)
     (values (wrapped-state-world-id st)
             (wrapped-state-world-state st)
             (wrapped-state-lsl-source st))]
    [(world-state? st)
     (values (infer-world-id-from-spec (world-state-spec st)) st #f)]
    [else
     ($/throw ($/new (($ 'Error) ($/str "Expected a valid world state."))))]))

(define (unwrap-world-id+state st)
  (define-values (wid ws _src) (unwrap-world-session st))
  (values wid ws))

;; ---------------------------------------------------------------------------
;; Blueprint Struct -> Plain JS Serializers
;; ---------------------------------------------------------------------------

(define (pairs-from-hash-or-alist v)
  (cond
    [(not v) '()]
    [(hash? v) (hash-map v cons)]
    [(list? v) v]
    [else '()]))

(define (exits->js exits)
  (define obj ($/obj))
  (safe-for-each
   (lambda (p)
     (define k (if (symbol? (car p)) (symbol->string (car p)) (format "~a" (car p))))
     (define v (if (symbol? (cdr p)) (symbol->string (cdr p)) (format "~a" (cdr p))))
     ($/:= ($ obj (js-string k)) (js-string v)))
   (pairs-from-hash-or-alist exits))
  obj)

(define (hotspots->js hotspots)
  (define obj ($/obj))
  (safe-for-each
   (lambda (p)
     (define k (if (symbol? (car p)) (symbol->string (car p)) (format "~a" (car p))))
     (define hs (cdr p))
     (define hs-obj
       (cond
         [(hotspot-def? hs)
          ($/obj
           [x (hotspot-def-x hs)]
           [y (hotspot-def-y hs)]
           [w (hotspot-def-w hs)]
           [h (hotspot-def-h hs)])]
         [(hash? hs) (rkt->js hs)]
         [else ($/obj [x 0] [y 0] [w 0] [h 0])]))
     ($/:= ($ obj (js-string k)) hs-obj))
   (pairs-from-hash-or-alist hotspots))
  obj)

(define (prop-defs->js prop-defs)
  (define arr ($/array))
  (safe-for-each
   (lambda (pd)
     ($$ arr.push
         ($/obj
          [name (js-string (symbol->string (prop-def-name pd)))]
          [type (js-string (symbol->string (prop-base-type (prop-def-type pd))))]
          [required (if (prop-type-required? (prop-def-type pd)) #t #f)]
          [default (rkt->js (prop-def-default pd))])))
   prop-defs)
  arr)

;; ---------------------------------------------------------------------------
;; Response Envelope Formatting
;; ---------------------------------------------------------------------------

(define (search-results->js results)
  (define arr ($/array))
  (safe-for-each
   (lambda (item)
     (define rid (hash-ref item "roomId" #f))
     ($$ arr.push
         ($/obj
          [id (js-string (hash-ref item "id" ""))]
          [kind (js-string (hash-ref item "kind" ""))]
          [title (js-string (hash-ref item "title" ""))]
          [slug (js-string (hash-ref item "slug" ""))]
          [roomId (if (and (string? rid) (not (string=? rid ""))) (js-string rid) $/null)]
          [snippet (js-string (hash-ref item "snippet" ""))]
          [isContent (if (hash-ref item "isContent" #f) #t #f)])))
   results)
  arr)

(define (create-kinds->js cks)
  (define arr ($/array))
  (safe-for-each
   (lambda (ck)
     (define dr (hash-ref ck "defaultRoomId" #f))
     ($$ arr.push
         ($/obj
          [kind (js-string (hash-ref ck "kind" ""))]
          [label (js-string (hash-ref ck "label" ""))]
          [primaryVerb (js-string (hash-ref ck "primaryVerb" "create"))]
          [defaultRoomId (if (and (string? dr) (not (string=? dr ""))) (js-string dr) $/null)]
          [isContent (if (hash-ref ck "isContent" #f) #t #f)]
          [properties (rkt->js (hash-ref ck "properties" '()))])))
   cks)
  arr)

(define (splash->js sp)
  (if (hash? sp)
      (let ([t (hash-ref sp 'target (hash-ref sp "target" #f))]
            [m (hash-ref sp 'mode (hash-ref sp "mode" "once"))])
        (if (and (string? t) (not (string=? (str-trim t) "")))
            ($/obj
             [target (js-string (str-trim t))]
             [mode (js-string (if (and (string? m) (not (string=? (str-trim m) "")))
                                  (str-downcase (str-trim m))
                                  "once"))])
            $/null))
      $/null))

(define (scene->js ws)
  (define obj (rkt->js (build-scene-data ws)))
  (define spec (world-state-spec ws))
  (define cur-room-id (world-state-current-room ws))
  (define rdef (world-room spec cur-room-id))
  ($/:= ($ obj 'splash) (splash->js (world-spec-splash spec)))
  (when ($ obj 'room)
    ($/:= ($ ($ obj 'room) 'splash)
          (splash->js (and rdef (room-def-splash rdef)))))
  obj)

(define (make-envelope ok? status messages diffs world-id ws [lsl-source #f] [extra-candidates #f] [results-list #f] [unlock-hint #f])
  (define wrapped (wrapped-state world-id ws lsl-source))
  (define base
    ($/obj
     [ok (if ok? #t #f)]
     [status status]
     [messages (rkt->js messages)]
     [diffs (rkt->js diffs)]
     [scene (scene->js ws)]
     [vocabulary (rkt->js (valid-vocabulary ws))]
     [state wrapped]))
  (when extra-candidates
    ($/:= ($ base 'candidates) (rkt->js extra-candidates)))
  (when (list? results-list)
    ($/:= ($ base 'results) (search-results->js results-list)))
  (when (hash? unlock-hint)
    ($/:= ($ base 'unlockHint) (rkt->js unlock-hint)))
  base)

(define (action-result->js world-id res [lsl-source #f])
  (make-envelope (action-result-ok? res)
                 (action-result-status res)
                 (action-result-messages res)
                 (action-result-diffs res)
                 world-id
                 (action-result-state res)
                 lsl-source
                 #f
                 (action-result-results res)
                 (action-result-unlock-hint res)))

;; ---------------------------------------------------------------------------
;; Exported Browser Bridge API
;; ---------------------------------------------------------------------------

(define (backdrop->plate-asset raw-backdrop)
  (define b (str-downcase (str-trim (if (string? raw-backdrop) raw-backdrop ""))))
  (cond
    [(or (string=? b "alley.svg") (string=? b "motif:alley")) "./assets/alley-plate.webp"]
    [(or (string=? b "bar.svg") (string=? b "motif:bar")) "./assets/bar-plate.webp"]
    [(or (string=? b "vip.svg") (string=? b "motif:vip")) "./assets/vip-plate.webp"]
    [(or (string=? b "flopperus.svg") (string=? b "motif:flopperus")) "./assets/flopperus-plate.webp"]
    [(or (string=? b "blog.svg") (string=? b "site.svg") (string=? b "wiki.svg") (string=? b "drafts.svg")) "./assets/blog-plate.webp"]
    [(or (string=? b "linkedin.svg") (string=? b "lobby.svg") (string=? b "rolodex.svg") (string=? b "cv.svg")) "./assets/linkedin-plate.webp"]
    [(string=? b "motif:studio") "./assets/starters/studio-desk.webp"]
    [(string=? b "motif:editorial") "./assets/starters/editorial-table.webp"]
    [(string=? b "motif:craft") "./assets/starters/craft-workshop.webp"]
    [(or (string=? b "motif:office") (string=? b "motif:archive")) "./assets/starters/minimal-office.webp"]
    [else #f]))

(define (safe-gallery-url? raw-url)
  (define u (str-trim (if (string? raw-url) raw-url "")))
  (cond
    [(string=? u "") #f]
    [(str-contains? u "..") #f]
    [(or (str-prefix? u "./assets/")
         (str-prefix? u "https://"))
     #t]
    [else #f]))

(define (parse-screenshots-prop raw)
  (cond
    [(not (string? raw)) '()]
    [(string=? (str-trim raw) "") '()]
    [else
     (define lines (str-split-char raw #\newline))
     (define out '())
     (safe-for-each
      (lambda (line)
        (define trimmed (str-trim line))
        (when (not (string=? trimmed ""))
          (define parts (str-split-char trimmed #\|))
          (define src (str-trim (car parts)))
          (define cap (if (pair? (cdr parts)) (str-trim (cadr parts)) ""))
          (when (safe-gallery-url? src)
            (set! out (cons (cons src cap) out)))))
      lines)
     (safe-reverse out)]))

(define (find-splash-target-thing spec target-str)
  (define clean (str-downcase (str-trim (if (string? target-str) target-str ""))))
  (cond
    [(string=? clean "") #f]
    [else
     (let loop ([ts (world-spec-initial-things spec)])
       (cond
         [(null? ts) #f]
         [else
          (define t (car ts))
          (define props (thing-inst-properties t))
          (define slug (str-downcase (str-trim (if (string? (hash-ref props 'slug #f)) (hash-ref props 'slug "") ""))))
          (define id-str (str-downcase (symbol->string (thing-inst-id t))))
          (define nm-str (str-downcase (str-trim (thing-inst-name t))))
          (if (or (string=? slug clean) (string=? id-str clean) (string=? nm-str clean))
              t
              (loop (cdr ts)))]))]))

(define (collect-world-screenshots spec target-thing)
  (define explicit-raw
    (and target-thing
         (let ([p (thing-inst-properties target-thing)])
           (or (and (string? (hash-ref p 'screenshots #f)) (hash-ref p 'screenshots #f))
               (and (string? (hash-ref p 'gallery #f)) (hash-ref p 'gallery #f))
               ""))))
  (define explicit-items (parse-screenshots-prop (or explicit-raw "")))
  (define chosen
    (if (pair? explicit-items)
        explicit-items
        (let ([seen '()] [acc '()])
          (safe-for-each
           (lambda (r)
             (define plate (backdrop->plate-asset (room-def-backdrop r)))
             (when (and plate (not (member plate seen)))
               (set! seen (cons plate seen))
               (set! acc (cons (cons plate (room-def-name r)) acc))))
           (world-rooms-list spec))
          (safe-reverse acc))))
  (define arr ($/array))
  (safe-for-each
   (lambda (pair)
     ($$ arr.push
         ($/obj
          [src (js-string (car pair))]
          [caption (js-string (cdr pair))])))
   chosen)
  arr)

(define (listWorlds)
  (define arr ($/array))
  (safe-for-each
   (lambda (entry)
     (define spec (world-entry-spec entry))
     (define kinds-arr ($/array))
     (safe-for-each
      (lambda (kd)
        ($$ kinds-arr.push (js-string (symbol->string (kind-def-name kd)))))
      (world-kinds-list spec))
     (define sp (world-spec-splash spec))
     (define sp-target (and (hash? sp) (hash-ref sp 'target (hash-ref sp "target" #f))))
     (define sp-thing (and sp-target (find-splash-target-thing spec sp-target)))
     (define sp-title
       (cond
         [(and sp-thing (string? (hash-ref (thing-inst-properties sp-thing) 'title #f))
               (not (string=? (str-trim (hash-ref (thing-inst-properties sp-thing) 'title "")) "")))
          (hash-ref (thing-inst-properties sp-thing) 'title "")]
         [sp-thing (thing-inst-name sp-thing)]
         [else (world-spec-title spec)]))
     (define sp-body
       (cond
         [(and sp-thing (string? (hash-ref (thing-inst-properties sp-thing) 'body #f))
               (not (string=? (str-trim (hash-ref (thing-inst-properties sp-thing) 'body "")) "")))
          (hash-ref (thing-inst-properties sp-thing) 'body "")]
         [(and sp-thing (not (string=? (str-trim (thing-inst-description sp-thing)) "")))
          (thing-inst-description sp-thing)]
         [else (world-spec-intro spec)]))
     (define sp-summary
       (let ([ex (markdown->excerpt sp-body 180)])
         (if (string=? (str-trim ex) "") (world-spec-intro spec) ex)))
     ($$ arr.push
         ($/obj
          [id (js-string (world-entry-id entry))]
          [title (js-string (world-spec-title spec))]
          [subtitle (js-string (world-spec-subtitle spec))]
          [intro (js-string (world-spec-intro spec))]
          [defaultMode (js-string (world-spec-default-mode spec))]
          [defaultScope (js-string (world-spec-default-scope spec))]
          [theme (js-string (world-spec-theme spec))]
          [design (js-string (world-spec-design spec))]
          [deploySurface (js-string (or (world-spec-deploy-surface spec) "hybrid"))]
          [template (js-string (or (world-spec-template spec) ""))]
          [routeCount (safe-length (world-rooms-list spec))]
          [featured (if (member (world-entry-id entry) featured-world-ids) #t #f)]
          [kinds kinds-arr]
          [splash (splash->js sp)]
          [splashTitle (js-string sp-title)]
          [splashSummary (js-string sp-summary)]
          [splashBody (js-string sp-body)]
          [screenshots (collect-world-screenshots spec sp-thing)])))
   world-entries)
  arr)

(define (initWorld [world-id #f])
  (define entry (resolve-world-entry world-id))
  (wrapped-state (world-entry-id entry)
                 ((world-entry-make-state entry))
                 #f))

(define (spec->blueprint-js wid spec lsl-source-str)
  (define routes-arr ($/array))
  (safe-for-each
   (lambda (r)
     (define rst (room-def-soundtrack r))
     (define rvp (room-def-visual-prompt r))
     ($$ routes-arr.push
         ($/obj
          [id (js-string (symbol->string (room-def-id r)))]
          [name (js-string (room-def-name r))]
          [route (js-string (room-def-route r))]
          [description (js-string (room-def-description r))]
          [backdrop (js-string (room-def-backdrop r))]
          [exits (exits->js (room-def-exits r))]
          [hotspots (hotspots->js (room-def-hotspots r))]
          [soundtrack (if (and (string? rst) (not (string=? (str-trim rst) ""))) (js-string rst) $/null)]
          [visualPrompt (if (and (string? rvp) (not (string=? (str-trim rvp) ""))) (js-string rvp) $/null)]
          [exitHotspots (hotspots->js (room-def-exit-hotspots r))]
          [layout (js-string (or (room-def-layout r) ""))]
          [isSection (if (room-def-section? r) #t #f)]
          [splash (splash->js (room-def-splash r))])))
   (world-rooms-list spec))

  (define raw-kinds (world-kinds-list spec))
  (define ordered-kinds
    (safe-append
     (safe-filter (lambda (kd) (memq (kind-def-name kd) '(thing content person scenery))) raw-kinds)
     (safe-append
      (safe-filter (lambda (kd) (not (memq (kind-def-name kd) '(thing content person scenery map)))) raw-kinds)
      (safe-filter (lambda (kd) (eq? (kind-def-name kd) 'map)) raw-kinds))))
  (define models-arr ($/array))
  (safe-for-each
   (lambda (kd)
     (define kname (kind-def-name kd))
     (define parent (kind-def-parent kd))
     ($$ models-arr.push
         ($/obj
          [name (js-string (symbol->string kname))]
          [parent (if parent (js-string (symbol->string parent)) $/null)]
          [properties (prop-defs->js (world-kind-properties spec kname))]
          [ownProperties (prop-defs->js (kind-def-properties kd))])))
   ordered-kinds)

  (define rels-arr ($/array))
  (safe-for-each
   (lambda (rd)
     ($$ rels-arr.push
         ($/obj
          [name (js-string (symbol->string (relation-def-name rd)))]
          [fromKind (js-string (symbol->string (relation-def-from-kind rd)))]
          [toKind (js-string (symbol->string (relation-def-to-kind rd)))]
          [cardinality (js-string (symbol->string (relation-def-cardinality rd)))])))
   (world-spec-relations spec))

  (define rules-arr ($/array))
  (safe-for-each
   (lambda (r)
     (define rv (rule-def-verb r))
     ($$ rules-arr.push
         ($/obj
          [id (js-string (symbol->string (rule-def-id r)))]
          [phase (js-string (symbol->string (rule-def-phase r)))]
          [verb (if rv (js-string (symbol->string rv)) $/null)]
          [targetSpec (sexpr->js (rule-def-target-spec r))]
          [condition (sexpr->js (rule-def-condition r))]
          [effect (sexpr->js (rule-def-effect r))]
          [priority (rule-def-priority r)])))
   (world-spec-rules spec))

  (define (sym-or-str->js v)
    (cond
      [(symbol? v) (js-string (symbol->string v))]
      [(and (string? v) (not (string=? v ""))) (js-string v)]
      [else $/null]))

  (define transclusions-arr ($/array))
  (safe-for-each
   (lambda (tr)
     (define rid (transclusion-ref-room-id tr))
     (define sha (transclusion-ref-sha256 tr))
     ($$ transclusions-arr.push
         ($/obj
          [id (sym-or-str->js (transclusion-ref-id tr))]
          [scope (sym-or-str->js (transclusion-ref-scope tr))]
          [handle (js-string (transclusion-ref-handle tr))]
          [siteSlug (js-string (transclusion-ref-site-slug tr))]
          [version (transclusion-ref-version tr)]
          [sha256 (if (and (string? sha) (not (string=? sha ""))) (js-string sha) $/null)]
          [roomId (sym-or-str->js rid)])))
   (world-spec-transclusions spec))

  (define stage-links-arr ($/array))
  (safe-for-each
   (lambda (sl)
     (define dir (stage-link-def-direction sl))
     (define from-r (stage-link-def-from-room-id sl))
     (define mr (stage-link-def-mount-route sl))
     ($$ stage-links-arr.push
         ($/obj
          [id (sym-or-str->js (stage-link-def-id sl))]
          [kind (sym-or-str->js (stage-link-def-kind sl))]
          [direction (sym-or-str->js dir)]
          [fromRoomId (sym-or-str->js from-r)]
          [mountRoute (if (and (string? mr) (not (string=? mr ""))) (js-string mr) $/null)]
          [handle (js-string (stage-link-def-handle sl))]
          [siteSlug (js-string (stage-link-def-site-slug sl))]
          [targetRoom (js-string (stage-link-def-target-room sl))])))
   (world-spec-stage-links spec))

  (define allow-policies-arr ($/array))
  (safe-for-each
   (lambda (ap)
     (define roles-arr ($/array))
     (safe-for-each
      (lambda (rsym)
        ($$ roles-arr.push (sym-or-str->js rsym)))
      (allow-policy-def-roles ap))
     ($$ allow-policies-arr.push
         ($/obj
          [verb (sym-or-str->js (allow-policy-def-verb ap))]
          [targetSpec (sexpr->js (allow-policy-def-target-spec ap))]
          [label (js-string (allow-policy-def-label ap))]
          [roles roles-arr])))
   (world-spec-allow-policies spec))

  (define init-room (world-spec-initial-room spec))
  (define st-str (str-trim (world-spec-soundtrack spec)))
  ($/obj
   [worldId (js-string wid)]
   [title (js-string (world-spec-title spec))]
   [subtitle (js-string (world-spec-subtitle spec))]
   [intro (js-string (world-spec-intro spec))]
   [defaultMode (js-string (world-spec-default-mode spec))]
   [defaultScope (js-string (world-spec-default-scope spec))]
   [theme (js-string (world-spec-theme spec))]
   [design (js-string (world-spec-design spec))]
   [deploySurface (js-string (or (world-spec-deploy-surface spec) "hybrid"))]
   [template (js-string (or (world-spec-template spec) ""))]
   [templatesDir (js-string (or (world-spec-templates-dir spec) ""))]
   [templatePack (js-string (or (world-spec-template-pack spec) ""))]
   [slotOverrides (rkt->js (or (world-spec-slot-overrides spec) (hash)))]
   [layoutBindings (rkt->js (or (world-spec-layout-bindings spec) (hash)))]
   [companionPrompt (js-string (world-spec-companion-prompt spec))]
   [soundtrack (if (string=? st-str "") $/null (js-string st-str))]
   [splash (splash->js (world-spec-splash spec))]
   [mapTheme (rkt->js (build-map-theme-data spec))]
   [createKinds (create-kinds->js (build-create-kinds spec))]
   [initialRoom (if init-room (js-string (symbol->string init-room)) $/null)]
   [routes routes-arr]
   [models models-arr]
   [relations rels-arr]
   [rules rules-arr]
   [allowPolicies allow-policies-arr]
   [transclusions transclusions-arr]
   [stageLinks stage-links-arr]
   [lslSource (js-string (or lsl-source-str ""))]))

(define (compile-errors->js errs)
  (define arr ($/array))
  (safe-for-each
   (lambda (e)
     ($$ arr.push
         ($/obj
          [line (lsl-compile-error-line e)]
          [column (lsl-compile-error-column e)]
          [message (js-string (lsl-compile-error-message e))])))
   errs)
  arr)

(define (compileLsl source-text)
  (define src (js-text->rkt source-text))
  (define res (compile-lsl-source src))
  (if (lsl-compile-result-ok? res)
      (let ([spec (lsl-compile-result-spec res)])
        ($/obj
         [ok #t]
         [errors ($/array)]
         [blueprint (spec->blueprint-js "custom" spec src)]))
      ($/obj
       [ok #f]
       [errors (compile-errors->js (lsl-compile-result-errors res))]
       [blueprint $/null])))

(define (initCustomWorld source-text [raw-world-id #f])
  (define src (js-text->rkt source-text))
  (define wid (or (resolve-optional-world-id raw-world-id) "custom"))
  (define res (compile-lsl-source src))
  (unless (lsl-compile-result-ok? res)
    (define errs (lsl-compile-result-errors res))
    (define err-msg
      (if (pair? errs)
          (let ([e (car errs)])
            (string-append "Line "
                           (number->string (lsl-compile-error-line e))
                           ":"
                           (number->string (lsl-compile-error-column e))
                           " "
                           (lsl-compile-error-message e)))
          "Failed to compile #lang lsl source."))
    ($/throw ($/new (($ 'Error) (js-string err-msg)))))
  (define spec (lsl-compile-result-spec res))
  (wrapped-state wid (make-initial-state spec) src))

(define (getScene state)
  (define-values (_wid ws) (unwrap-world-id+state state))
  (scene->js ws))

(define (getVocabulary state)
  (define-values (_wid ws) (unwrap-world-id+state state))
  (rkt->js (valid-vocabulary ws)))

(define (getSitemap state)
  (define-values (_wid ws) (unwrap-world-id+state state))
  (rkt->js (build-sitemap-data ws)))

(define (searchWorld state [query ""] [kind #f])
  (define-values (_wid ws) (unwrap-world-id+state state))
  (define spec (world-state-spec ws))
  (define q-str (js-text->rkt query))
  (define kind-val (js-arg->target kind))
  (define raw-hits (search-world ws q-str kind-val))
  (define hits
    (safe-filter (lambda (h)
                   (define-values (ok? _st _msgs _act) (search-hit-auth-status ws h))
                   ok?)
                 raw-hits))
  (define arr ($/array))
  (safe-for-each
   (lambda (h)
     (define rid (search-hit-room-id h))
     (define t (world-get-thing ws (search-hit-id h)))
     (define raw-slug (and t (hash-ref (thing-inst-properties t) 'slug #f)))
     (define slug-str
       (if (and (string? raw-slug) (> (string-length (str-trim raw-slug)) 0))
           (str-trim raw-slug)
           (symbol->string (search-hit-id h))))
     (define is-content?
       (if (and t (world-kind-is-content? spec (thing-inst-kind t))) #t #f))
     ($$ arr.push
         ($/obj
          [id (js-string (symbol->string (search-hit-id h)))]
          [kind (js-string (symbol->string (search-hit-kind h)))]
          [title (js-string (search-hit-title h))]
          [slug (js-string slug-str)]
          [roomId (if rid (js-string (symbol->string rid)) $/null)]
          [score (search-hit-score h)]
          [snippet (js-string (search-hit-snippet h))]
          [isContent is-content?])))
   hits)
  arr)

(define (isThingReadable state thing-id)
  (define-values (_wid ws) (unwrap-world-id+state state))
  (define tid (as-sym (js-arg->target thing-id)))
  (define t (and tid (world-get-thing ws tid)))
  (if (not t)
      #f
      (let* ([props (thing-inst-properties t)]
             [pub-val (hash-ref props 'published 'unset)])
        (cond
          [(eq? pub-val #f) #f]
          [(eq? pub-val #t)
           (let-values ([(ex-ok? _st _msgs _act)
                         (check-action-before-and-check
                          ws
                          (action 'examine (thing-inst-id t) #f
                                  (hasheq 'expected-kind (thing-inst-kind t))))])
             (if ex-ok? #t #f))]
          [else
           (let-values ([(ok? _st _msgs _act)
                         (search-hit-auth-status
                          ws
                          (search-hit (thing-inst-id t)
                                      (thing-inst-kind t)
                                      (thing-inst-name t)
                                      (thing-inst-room-id t)
                                      0
                                      ""))])
             (if ok? #t #f))]))))

(define (runCommand state text)
  (define-values (wid ws lsl-src) (unwrap-world-session state))
  (define raw-text (js-text->rkt text))
  (define parsed (parse-command ws raw-text))
  (cond
    [(parse-ok? parsed)
     (define act (parse-ok-action parsed))
     (define out (action-result->js wid (execute-action ws act) lsl-src))
     (define direct-sym (as-sym (action-direct act)))
     (when (and direct-sym (world-get-thing ws direct-sym))
       ($/:= ($ out 'resolvedTargetId) (js-string (symbol->string direct-sym))))
     out]
    [(parse-ambiguous? parsed)
     (make-envelope #f
                    300
                    (list (parse-ambiguous-prompt parsed))
                    '()
                    wid
                    ws
                    lsl-src
                    (parse-ambiguous-candidates parsed))]
    [(parse-error? parsed)
     (make-envelope #f
                    400
                    (list (parse-error-message parsed))
                    '()
                    wid
                    ws
                    lsl-src)]
    [else
     (make-envelope #f
                    400
                    (list "Unable to parse command.")
                    '()
                    wid
                    ws
                    lsl-src)]))

(define (runAction state verb [direct #f] [indirect #f] [payload-obj #f])
  (define-values (wid ws lsl-src) (unwrap-world-session state))
  (define verb-sym (as-sym (js->rkt verb)))
  (cond
    [(not verb-sym)
     (make-envelope #f
                    400
                    (list "Missing action verb.")
                    '()
                    wid
                    ws
                    lsl-src)]
    [else
     (define direct-val (js-arg->target direct))
     (define indirect-val (js-arg->target indirect))
     (define raw-payload (js->rkt payload-obj))
     (define payload
       (if (hash? raw-payload)
           raw-payload
           (hasheq)))
     (define act (action verb-sym direct-val indirect-val payload))
     (define out (action-result->js wid (execute-action ws act) lsl-src))
     (define direct-sym (as-sym direct-val))
     (when (and direct-sym (world-get-thing ws direct-sym))
       ($/:= ($ out 'resolvedTargetId) (js-string (symbol->string direct-sym))))
     out]))

(define (teleportArrive state room-id)
  (define-values (wid ws lsl-src) (unwrap-world-session state))
  (define rid (js-text->rkt room-id))
  (action-result->js wid (arrive-at-teleport-room ws rid) lsl-src))

(define (getBlueprint [world-id-or-state #f])
  (cond
    [(wrapped-state? world-id-or-state)
     (define wid (wrapped-state-world-id world-id-or-state))
     (define ws (wrapped-state-world-state world-id-or-state))
     (define lsl-src
       (or (wrapped-state-lsl-source world-id-or-state)
           (let ([entry (find-world-entry wid)])
             (and entry (world-entry-lsl-source entry)))))
     (spec->blueprint-js wid (world-state-spec ws) lsl-src)]
    [else
     (define entry (resolve-world-entry world-id-or-state))
     (spec->blueprint-js (world-entry-id entry)
                         (world-entry-spec entry)
                         (world-entry-lsl-source entry))]))

(define (exportState state)
  (define-values (wid ws lsl-src) (unwrap-world-session state))
  (define obj (rkt->js (world-state->data ws)))
  ($/:= ($ obj 'worldId) (js-string wid))
  (when (and (string? lsl-src) (not (string=? (str-trim lsl-src) "")))
    ($/:= ($ obj 'lslSource) (js-string lsl-src)))
  obj)

(define (importState js-obj [world-id #f])
  (define data (js->rkt js-obj))
  (unless (hash? data)
    ($/throw ($/new (($ 'Error) ($/str "importState expects a plain state object.")))))
  (define explicit-wid (resolve-optional-world-id world-id))
  (define snapshot-wid (resolve-optional-world-id (hash-ref data "worldId" #f)))
  (define raw-lsl-source (hash-ref data "lslSource" #f))
  (define has-custom-source?
    (and (string? raw-lsl-source) (not (string=? (str-trim raw-lsl-source) ""))))
  (when (and explicit-wid snapshot-wid (not (string=? explicit-wid snapshot-wid)))
    ($/throw ($/new (($ 'Error)
                     (js-string
                      (format "Cross-world import mismatch: snapshot is for '~a', expected '~a'."
                              snapshot-wid
                              explicit-wid))))))
  (define wid (or explicit-wid snapshot-wid default-world-id))
  (cond
    [has-custom-source?
     (define res (compile-lsl-source raw-lsl-source))
     (unless (lsl-compile-result-ok? res)
       ($/throw ($/new (($ 'Error) ($/str "Snapshot contains invalid #lang lsl source.")))))
     (define spec (lsl-compile-result-spec res))
     (define ws (data->world-state spec data))
     (define room-id (world-state-current-room ws))
     (unless (world-room spec room-id)
       ($/throw ($/new (($ 'Error)
                        (js-string
                         (format "Invalid currentRoom '~a' for custom world '~a'."
                                 room-id
                                 wid))))))
     (wrapped-state wid ws raw-lsl-source)]
    [else
     (define entry (resolve-world-entry wid))
     (define spec (world-entry-spec entry))
     (define ws (data->world-state spec data))
     (define room-id (world-state-current-room ws))
     (unless (world-room spec room-id)
       ($/throw ($/new (($ 'Error)
                        (js-string
                         (format "Invalid currentRoom '~a' for world '~a'."
                                 room-id
                                 (world-entry-id entry)))))))
     (wrapped-state (world-entry-id entry) ws #f)]))

(define (reconcileStateFixtures state)
  (define-values (wid ws lsl-src) (unwrap-world-session state))
  (wrapped-state wid (reconcile-state-fixtures ws) lsl-src))

(define (setSessionContext state [user-id #f] [handle #f] [authenticated #f] [role #f] [auth-enforced #f])
  (define-values (wid ws lsl-src) (unwrap-world-session state))
  (define uid-str (js-text->rkt user-id))
  (define handle-str (js-text->rkt handle))
  (define role-str (js-text->rkt role))
  (define auth? (if authenticated #t #f))
  (define enforced? (if auth-enforced #t #f))
  (define cur-flags (world-state-flags ws))
  (define had-session?
    (or (hash-has-key? cur-flags 'session-user-id)
        (hash-has-key? cur-flags 'session-handle)
        (hash-has-key? cur-flags 'session-role)))
  (define base-flags
    (let* ([f0 (hash-remove
                (hash-remove
                 (hash-remove cur-flags 'session-user-id)
                 'session-handle)
                'session-role)]
           [f1 (if enforced?
                   (hash-set
                    (hash-remove
                     (hash-remove
                      (hash-remove
                       (hash-remove f0 'owner)
                       'admin)
                      'editor)
                     'super-admin)
                    'session-auth-enforced
                    #t)
                   (hash-remove f0 'session-auth-enforced))])
      f1))
  (define next-flags
    (cond
      [auth?
       (define f1 (hash-set base-flags 'authenticated #t))
       (define f2
         (if (not (string=? (str-trim uid-str) ""))
             (hash-set f1 'session-user-id (str-trim uid-str))
             f1))
       (define f3
         (if (not (string=? (str-trim handle-str) ""))
             (hash-set f2 'session-handle (str-trim handle-str))
             f2))
       (if (not (string=? (str-trim role-str) ""))
           (hash-set f3 'session-role (str-trim role-str))
           f3)]
      [else
       (define f1
         (if (or had-session? enforced?)
             (hash-set base-flags 'authenticated #f)
             base-flags))
       (if (not (string=? (str-trim role-str) ""))
           (hash-set f1 'session-role (str-trim role-str))
           f1)]))
  (wrapped-state
   wid
   (world-state (world-state-spec ws)
                (world-state-current-room ws)
                (world-state-things ws)
                (world-state-relations ws)
                next-flags
                (world-state-next-id ws)
                (world-state-log ws))
   lsl-src))

;; ---------------------------------------------------------------------------
;; Tracker Soundtrack Exports (PR #30)
;; ---------------------------------------------------------------------------

(define (listSoundtracks)
  (rkt->js (list-soundtracks)))

(define (getSoundtrack song-id)
  (define sid (js-text->rkt song-id))
  (rkt->js (get-soundtrack sid)))

(define (soundtrackForRoom world-or-state [room-id #f])
  (cond
    [(or (wrapped-state? world-or-state) (world-state? world-or-state))
     (define-values (_wid ws) (unwrap-world-id+state world-or-state))
     (define rid
       (if (or (not room-id) ($/null? room-id) (not ($/defined? room-id)))
           #f
           (js-text->rkt room-id)))
     (js-string (soundtrack-for-room ws rid))]
    [else
     (define wid (js-text->rkt world-or-state))
     (define rid (js-text->rkt room-id))
     (define entry (find-world-entry wid))
     (if entry
         (js-string (soundtrack-for-room (world-entry-spec entry) rid))
         (js-string (soundtrack-for-room wid rid)))]))

;; ---------------------------------------------------------------------------
;; Portable Markdown Helpers (ADR 0017)
;; ---------------------------------------------------------------------------

(define (js-strict-str->rkt v)
  (cond
    [(string? v) v]
    [($/typeof v "string") (js-string->string v)]
    [(and v (not ($/null? v)) ($/defined? v) ($/instanceof v ($ 'String)))
     (js-string->string ($$ v.toString))]
    [else #f]))

(define (markdownExcerpt md [max-len #f])
  (define s (js-strict-str->rkt md))
  (if (not s)
      (js-string "")
      (let ([n (if (and (number? max-len) (> max-len 0) (< max-len +inf.0))
                   max-len
                   160)])
        (js-string (markdown->excerpt s n)))))

(define (markdownToc md)
  (define s (js-strict-str->rkt md))
  (define arr ($/array))
  (when s
    (define entries (markdown->toc s))
    (safe-for-each
     (lambda (item)
       ($$ arr.push
           ($/obj
            [level (car item)]
            [text (js-string (cadr item))]
            [anchor (js-string (caddr item))])))
     entries))
  arr)

(define (tokenizeLsl source)
  (define s (js-strict-str->rkt source))
  (define arr ($/array))
  (when s
    (define tokens (tokenize-lsl-source s))
    (safe-for-each
     (lambda (tok-hash)
       ($$ arr.push
           ($/obj
            [type (js-string (hash-ref tok-hash 'type "identifier"))]
            [text (js-string (hash-ref tok-hash 'text ""))]
            [line (hash-ref tok-hash 'line 1)]
            [col (hash-ref tok-hash 'col 1)])))
     tokens))
  arr)

(define (formatLsl source)
  (define s (js-strict-str->rkt source))
  (cond
    [(not s)
     ($/obj
      [ok #f]
      [text $/null]
      [errors ($/array
               ($/obj
                [line 1]
                [column 1]
                [message (js-string "Source must be a string.")]))]
      [error (js-string "Line 1:1 Source must be a string.")])]
    [else
     (define res (format-lsl-source s))
     (if (lsl-format-result-ok? res)
         ($/obj
          [ok #t]
          [text (js-string (lsl-format-result-text res))]
          [errors ($/array)]
          [error $/null])
         (let* ([errs (lsl-format-result-errors res)]
                [err-msg
                 (if (pair? errs)
                     (let ([e (car errs)])
                       (string-append "Line "
                                      (number->string (lsl-compile-error-line e))
                                      ":"
                                      (number->string (lsl-compile-error-column e))
                                      " "
                                      (lsl-compile-error-message e)))
                     "Failed to format #lang lsl source.")])
           ($/obj
            [ok #f]
            [text $/null]
            [errors (compile-errors->js errs)]
            [error (js-string err-msg)])))]))

;; ---------------------------------------------------------------------------
;; Zope TAL/METAL, Markdown->HTML, and Fusebox Context Exports (ADR 0026)
;; ---------------------------------------------------------------------------

(define (tal-js->rkt v)
  (cond
    [(not ($/defined? v)) 'undef]
    [($/null? v) 'null]
    [($/typeof v "boolean") v]
    [($/typeof v "number") v]
    [($/typeof v "string") (js-string->string v)]
    [(js-array? v)
     (define len ($ v 'length))
     (define i 0)
     (define acc '())
     (run-iterative
      (lambda () (< i len))
      (lambda ()
        (let inner ([k 0])
          (when (and (< k 16) (< i len))
            (define elem (tal-js->rkt ($ v i)))
            (set! acc (cons (if (eq? elem 'undef) 'null elem) acc))
            (set! i (+ i 1))
            (inner (+ k 1))))))
     (safe-reverse acc)]
    [(js-object? v)
     (define keys (($ ($ 'Object) 'keys) v))
     (define len ($ keys 'length))
     (define i 0)
     (define acc (hash))
     (run-iterative
      (lambda () (< i len))
      (lambda ()
        (let inner ([k 0])
          (when (and (< k 16) (< i len))
            (define jk ($ keys i))
            (define rk (js-string->string jk))
            (unless (or (string=? rk "__proto__")
                        (string=? rk "constructor")
                        (string=? rk "prototype"))
              (define rv (tal-js->rkt ($ v jk)))
              (unless (eq? rv 'undef)
                (set! acc (hash-set acc rk rv))))
            (set! i (+ i 1))
            (inner (+ k 1))))))
     acc]
    [else v]))

(define (tal-rkt->js v)
  (cond
    [(eq? v 'null) $/null]
    [(eq? v 'undef) $/undefined]
    [(boolean? v) v]
    [(number? v) v]
    [(symbol? v) (js-string (symbol->string v))]
    [(string? v) (js-string v)]
    [(hash? v)
     (define obj ($/obj))
     (define pairs (hash-map v cons))
     (safe-for-each
      (lambda (pair)
        (define key-str
          (if (symbol? (car pair))
              (symbol->string (car pair))
              (format "~a" (car pair))))
        (unless (or (string=? key-str "__proto__")
                    (string=? key-str "constructor")
                    (string=? key-str "prototype"))
          ($/:= ($ obj (js-string key-str)) (tal-rkt->js (cdr pair)))))
      pairs)
     obj]
    [(list? v)
     (define arr ($/array))
     (safe-for-each (lambda (item) ($$ arr.push (tal-rkt->js item))) v)
     arr]
    [(or (void? v) (not v)) $/null]
    [else (js-string (format "~a" v))]))

(define (parse-extra-templates-hash raw-templates allow-scripts?)
  (define src (if (and raw-templates (not ($/null? raw-templates)) ($/defined? raw-templates) (js-object? raw-templates))
                  (tal-js->rkt raw-templates)
                  (hash)))
  (if (not (hash? src))
      (hash)
      (for/fold ([acc (hash)])
                ([pair (in-list (hash-map src cons))])
        (define k-str (if (symbol? (car pair)) (symbol->string (car pair)) (format "~a" (car pair))))
        (define v (cdr pair))
        (if (string? v)
            (hash-set acc k-str (parse-html->sxml v #:allow-scripts? allow-scripts?))
            acc))))

(define (markdownToHtml md [all-things #f])
  (define s (js-strict-str->rkt md))
  (define recs
    (if (and all-things (not ($/null? all-things)) ($/defined? all-things))
        (let ([decoded (tal-js->rkt all-things)])
          (if (list? decoded) decoded '()))
        '()))
  (js-string (markdown->html (or s "") recs)))

(define (evaluateTales raw-expr [raw-scope #f])
  (define expr (or (js-strict-str->rkt raw-expr) ""))
  (define raw-rkt (if (and raw-scope (not ($/null? raw-scope)) ($/defined? raw-scope))
                      (tal-js->rkt raw-scope)
                      (hash)))
  (define scope (if (hash? raw-rkt) raw-rkt (hash)))
  (define-values (ex? val) (evaluate-tales-with-presence expr scope))
  (cond
    [(not ex?) $/undefined]
    [(not (tal-rkt-present-sentinel? val)) (tal-rkt->js val)]
    [else $/undefined]))

(define (tal-rkt-present-sentinel? v)
  (and (not (boolean? v))
       (not (number? v))
       (not (string? v))
       (not (symbol? v))
       (not (list? v))
       (not (hash? v))))

(define (renderTalMetalTemplate raw-html [raw-context #f] [raw-opts #f])
  (define html (or (js-strict-str->rkt raw-html) ""))
  (define ctx-rkt
    (if (and raw-context (not ($/null? raw-context)) ($/defined? raw-context))
        (let ([v (tal-js->rkt raw-context)])
          (if (hash? v) v (hash)))
        (hash)))
  (define opts-obj (if (and raw-opts (not ($/null? raw-opts)) ($/defined? raw-opts) (js-object? raw-opts))
                       raw-opts
                       #f))
  (define allow-scripts?
    (if opts-obj
        (eq? ($ opts-obj 'allowScripts) #t)
        #f))
  (define templates-raw (if opts-obj ($ opts-obj 'templates) #f))
  (define extra-sxml (parse-extra-templates-hash templates-raw allow-scripts?))
  (define slot-overrides-raw (if opts-obj ($ opts-obj 'slotOverrides) #f))
  (define slot-overrides
    (if (and slot-overrides-raw (not ($/null? slot-overrides-raw)) ($/defined? slot-overrides-raw))
        (let ([v (tal-js->rkt slot-overrides-raw)])
          (if (hash? v) v (hash)))
        (hash)))
  (define doc-sxml (parse-html->sxml html #:allow-scripts? allow-scripts?))
  (define out-sxml
    (render-tal-metal-sxml doc-sxml ctx-rkt
                           #:templates-sxml extra-sxml
                           #:slot-overrides slot-overrides
                           #:allow-scripts? allow-scripts?))
  (js-string (sxml->html-string out-sxml)))

(define (buildTalMetalContext raw-opts)
  (define rkt-opts
    (if (and raw-opts (not ($/null? raw-opts)) ($/defined? raw-opts))
        (let ([v (tal-js->rkt raw-opts)])
          (if (hash? v) v (hash)))
        (hash)))
  (tal-rkt->js (build-tal-context rkt-opts)))

(define (renderSiteWithTalMetal raw-opts)
  (define opts-obj (if (and raw-opts (not ($/null? raw-opts)) ($/defined? raw-opts) (js-object? raw-opts))
                       raw-opts
                       #f))
  (define tname (if opts-obj (or (js-strict-str->rkt ($ opts-obj 'templateName)) "") ""))
  (define custom-html (if opts-obj (str-trim (or (js-strict-str->rkt ($ opts-obj 'customTemplateHtml)) "")) ""))
  (define dkey (if opts-obj (or (js-strict-str->rkt ($ opts-obj 'designKey)) "") ""))
  (define lname (if opts-obj (or (js-strict-str->rkt ($ opts-obj 'layoutName)) "") ""))
  (define allow-scripts?
    (if opts-obj (eq? ($ opts-obj 'allowScripts) #t) #f))
  (define ctx-raw (if opts-obj ($ opts-obj 'context) #f))
  (define ctx-rkt
    (if (and ctx-raw (not ($/null? ctx-raw)) ($/defined? ctx-raw))
        (let ([v (tal-js->rkt ctx-raw)])
          (if (hash? v) v (hash)))
        (hash)))
  (define layout-bindings-raw (if opts-obj ($ opts-obj 'layoutBindings) #f))
  (define layout-bindings
    (if (and layout-bindings-raw (not ($/null? layout-bindings-raw)) ($/defined? layout-bindings-raw))
        (let ([v (tal-js->rkt layout-bindings-raw)])
          (if (hash? v) v (hash)))
        (hash)))
  (define slot-overrides-raw (if opts-obj ($ opts-obj 'slotOverrides) #f))
  (define slot-overrides
    (if (and slot-overrides-raw (not ($/null? slot-overrides-raw)) ($/defined? slot-overrides-raw))
        (let ([v (tal-js->rkt slot-overrides-raw)])
          (if (hash? v) v (hash)))
        (hash)))
  (define extra-sxml (parse-extra-templates-hash (if opts-obj ($ opts-obj 'extraTemplates) #f) allow-scripts?))
  (define merged-sxml
    (for/fold ([acc builtin-tal-templates])
              ([pair (in-list (hash-map extra-sxml cons))])
      (hash-set acc (car pair) (cdr pair))))
  (define resolved-key (resolve-template-key tname dkey lname layout-bindings))
  (define target-sxml
    (if (not (string=? custom-html ""))
        (parse-html->sxml custom-html #:allow-scripts? allow-scripts?)
        (or (hash-ref merged-sxml resolved-key #f)
            (hash-ref merged-sxml "corporate-page.html" #f)
            '(*TOP*))))
  (define out-sxml
    (render-tal-metal-sxml target-sxml ctx-rkt
                           #:templates-sxml merged-sxml
                           #:slot-overrides slot-overrides
                           #:allow-scripts? allow-scripts?))
  (js-string (sxml->html-string out-sxml)))

(define (renderShopTalPage template-name-or-opts [raw-context #f] [raw-opts #f])
  (define first-is-opts?
    (and template-name-or-opts
         (not ($/null? template-name-or-opts))
         ($/defined? template-name-or-opts)
         (js-object? template-name-or-opts)
         (not (js-array? template-name-or-opts))
         (not ($/instanceof template-name-or-opts ($ 'String)))))
  (define opts-obj
    (cond
      [first-is-opts? template-name-or-opts]
      [(and raw-opts (not ($/null? raw-opts)) ($/defined? raw-opts) (js-object? raw-opts)) raw-opts]
      [else #f]))
  (define template-name
    (if first-is-opts?
        (or (js-strict-str->rkt ($ opts-obj 'template))
            (js-strict-str->rkt ($ opts-obj 'templateName))
            "")
        (or (js-strict-str->rkt template-name-or-opts) "")))
  (define ctx-raw
    (if first-is-opts?
        ($ opts-obj 'context)
        raw-context))
  (define ctx-rkt
    (if (and ctx-raw (not ($/null? ctx-raw)) ($/defined? ctx-raw))
        (let ([v (tal-js->rkt ctx-raw)])
          (if (hash? v) v (hash)))
        (hash)))
  (define slot-overrides-raw (if opts-obj ($ opts-obj 'slotOverrides) #f))
  (define slot-overrides
    (if (and slot-overrides-raw (not ($/null? slot-overrides-raw)) ($/defined? slot-overrides-raw))
        (let ([v (tal-js->rkt slot-overrides-raw)])
          (if (hash? v) v (hash)))
        (hash)))
  (define inline-css-raw (if opts-obj (js-strict-str->rkt ($ opts-obj 'inlineCss)) #f))
  (define inline-css (if inline-css-raw inline-css-raw shop-inline-css))
  (js-string
   (render-shop-tal-page template-name
                         ctx-rkt
                         #:slot-overrides slot-overrides
                         #:inline-css inline-css
                         #:allow-scripts? #f)))
