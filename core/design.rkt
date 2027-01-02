#lang racket/base

;; Portable #lang lsl Design Preset Registry & Stdlib Fragment Definitions.
;; Strictly #lang racket/base for identical native Racket CS and RacketScript ES6 JS execution.

(require "strings.rkt")

(provide
 (struct-out design-preset)
 design-presets
 canonical-design-keys
 all-design-preset-keys
 canonical-design-key
 resolve-design-preset
 design-preset-info
 design-include-fragments
 design-include-fragment)

(struct design-preset
  (key
   label
   family
   theme
   site-presentation
   default-mode
   default-scope
   typography
   tokens
   chrome
   aliases)
  #:transparent)

(define (make-tokens bg paper surface ink muted border accent link dark-bg dark-paper dark-surface dark-ink dark-muted dark-border dark-accent dark-link)
  (hasheq
   'bg bg
   'paper paper
   'surface surface
   'ink ink
   'muted muted
   'border border
   'accent accent
   'link link
   'darkBg dark-bg
   'darkPaper dark-paper
   'darkSurface dark-surface
   'darkInk dark-ink
   'darkMuted dark-muted
   'darkBorder dark-border
   'darkAccent dark-accent
   'darkLink dark-link))

(define (make-typography heading-font body-font mono-font measure)
  (hasheq
   'headingFont heading-font
   'bodyFont body-font
   'monoFont mono-font
   'measure measure))

(define (make-chrome layout-style
                     #:sidebar? [sidebar? #f]
                     #:toc? [toc? #f]
                     #:tabs? [tabs? #f]
                     #:infobox? [infobox? #f]
                     #:breadcrumbs? [breadcrumbs? #f]
                     #:backlinks? [backlinks? #f]
                     #:revisions? [revisions? #f]
                     #:split-pane? [split-pane? #f]
                     #:white-label? [white-label? #t]
                     #:nav-style [nav-style "top"])
  (hasheq
   'layoutStyle layout-style
   'sidebar sidebar?
   'toc toc?
   'tabs tabs?
   'infobox infobox?
   'breadcrumbs breadcrumbs?
   'backlinks backlinks?
   'revisions revisions?
   'splitPane split-pane?
   'whiteLabel white-label?
   'navStyle nav-style))

(define SANS-STACK "system-ui, -apple-system, \"Segoe UI\", Roboto, sans-serif")
(define SERIF-STACK "Georgia, \"Iowan Old Style\", \"Palatino Linotype\", serif")
(define MONO-STACK "ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace")

(define design-presets
  (list
   ;; Wiki presets (family: "wiki")
   (design-preset
    "wikipedia"
    "Wikipedia"
    "wiki"
    "editorial"
    "wiki-design"
    "browse"
    "all"
    (make-typography SERIF-STACK SANS-STACK MONO-STACK "68ch")
    (make-tokens "#f8f9fa" "#ffffff" "#eaecf0" "#202122" "#54595d" "#a2a9b1"
                 "#3366cc" "#3366cc"
                 "#111214" "#18191c" "#202226" "#eaecf0" "#a2a9b1" "#3a3f47"
                 "#60a5fa" "#7cb3ff")
    (make-chrome "encyclopedia"
                 #:sidebar? #t
                 #:toc? #t
                 #:tabs? #t
                 #:infobox? #t
                 #:backlinks? #t
                 #:revisions? #t
                 #:nav-style "sidebar-and-tabs")
    '())

   (design-preset
    "dokuwiki"
    "DokuWiki"
    "wiki"
    "editorial"
    "wiki-design"
    "browse"
    "all"
    (make-typography SANS-STACK SANS-STACK MONO-STACK "68ch")
    (make-tokens "#fbfaf9" "#ffffff" "#f3f2ef" "#222222" "#595959" "#d6d4cf"
                 "#2b73b7" "#2b73b7"
                 "#111214" "#18191c" "#202226" "#f3f4f6" "#b6bcc8" "#343840"
                 "#60a5fa" "#93c5fd")
    (make-chrome "documentation-wiki"
                 #:sidebar? #t
                 #:toc? #t
                 #:breadcrumbs? #t
                 #:backlinks? #t
                 #:revisions? #t
                 #:nav-style "namespace-tree")
    '())

   (design-preset
    "c2wiki"
    "C2 Wiki"
    "wiki"
    "parchment"
    "wiki-design"
    "browse"
    "all"
    (make-typography SERIF-STACK SANS-STACK MONO-STACK "64ch")
    (make-tokens "#fafaf7" "#ffffff" "#f3f2ec" "#1f1f1f" "#555555" "#cccccc"
                 "#1d4ed8" "#003399"
                 "#111214" "#18191c" "#202226" "#f3f4f6" "#b6bcc8" "#343840"
                 "#60a5fa" "#93c5fd")
    (make-chrome "minimal-pattern-repo"
                 #:backlinks? #t
                 #:revisions? #t
                 #:nav-style "footer-links")
    '())

   ;; Vintage presets (family: "vintage")
   (design-preset
    "vintage-web-1996"
    "Vintage Web (1996)"
    "vintage"
    "parchment"
    "wiki-design"
    "browse"
    "all"
    (make-typography "\"Times New Roman\", Georgia, serif"
                     "\"Times New Roman\", Georgia, serif"
                     "\"Courier New\", Courier, monospace"
                     "66ch")
    (make-tokens "#c0c0c0" "#ffffff" "#dfdfdf" "#000000" "#404040" "#808080"
                 "#0000ee" "#0000ee"
                 "#c0c0c0" "#ffffff" "#dfdfdf" "#000000" "#404040" "#808080"
                 "#0000ee" "#0000ee")
    (make-chrome "browser-1996-table"
                 #:sidebar? #t
                 #:backlinks? #t
                 #:revisions? #t
                 #:nav-style "table-sidebar")
    '())

   (design-preset
    "vintage-crt"
    "Vintage CRT (Retrieval)"
    "vintage"
    "noir"
    "wiki-design"
    "browse"
    "all"
    (make-typography MONO-STACK MONO-STACK MONO-STACK "72ch")
    (make-tokens "#051107" "#051107" "#0a1f0e" "#33ff66" "#1b9e3e" "#1b9e3e"
                 "#33ff66" "#99ffb3"
                 "#051107" "#051107" "#0a1f0e" "#33ff66" "#1b9e3e" "#1b9e3e"
                 "#33ff66" "#99ffb3")
    (make-chrome "crt-split-pane"
                 #:split-pane? #t
                 #:backlinks? #t
                 #:revisions? #t
                 #:nav-style "crt-command-bar")
    '())

   ;; Business & Corporate Documentation presets (family: "business" / "wiki")
   (design-preset
    "corporate-wiki"
    "Corporate Wiki"
    "wiki"
    "editorial"
    "corporate-wiki"
    "browse"
    "all"
    (make-typography SANS-STACK SANS-STACK MONO-STACK "65ch")
    (make-tokens "#f8fafc" "#ffffff" "#f1f5f9" "#0f172a" "#475569" "#cbd5e1"
                 "#1d4ed8" "#1d4ed8"
                 "#111214" "#18191c" "#202226" "#f3f4f6" "#b6bcc8" "#343840"
                 "#60a5fa" "#93c5fd")
    (make-chrome "corporate-wiki"
                 #:sidebar? #t
                 #:toc? #t
                 #:breadcrumbs? #t
                 #:backlinks? #t
                 #:revisions? #t
                 #:nav-style "top-and-sidebar")
    '())

   (design-preset
    "docs-handbook"
    "Docs Handbook"
    "wiki"
    "editorial"
    "corporate-wiki"
    "browse"
    "all"
    (make-typography SANS-STACK SANS-STACK MONO-STACK "66ch")
    (make-tokens "#f8f7f3" "#ffffff" "#f1efe9" "#1b1e23" "#525866" "#d8d4c8"
                 "#0f766e" "#0f766e"
                 "#111214" "#18191c" "#202226" "#f3f4f6" "#b6bcc8" "#343840"
                 "#34d399" "#5eead4")
    (make-chrome "docs-handbook"
                 #:sidebar? #t
                 #:toc? #t
                 #:breadcrumbs? #t
                 #:backlinks? #t
                 #:revisions? #t
                 #:nav-style "top-and-sidebar")
    '())

   (design-preset
    "swiss-business"
    "Swiss Business"
    "business"
    "editorial"
    "standard-web"
    "browse"
    "all"
    (make-typography SANS-STACK SANS-STACK MONO-STACK "65ch")
    (make-tokens "#f8fafc" "#ffffff" "#f1f5f9" "#0f172a" "#475569" "#cbd5e1"
                 "#1d4ed8" "#1d4ed8"
                 "#111214" "#18191c" "#202226" "#f3f4f6" "#b6bcc8" "#343840"
                 "#60a5fa" "#93c5fd")
    (make-chrome "marketing-swiss" #:nav-style "top-bar")
    '("clean-business" "corporate-swiss"))

   (design-preset
    "classic-editorial"
    "Classic Editorial"
    "business"
    "editorial"
    "standard-web"
    "browse"
    "all"
    (make-typography SERIF-STACK SANS-STACK MONO-STACK "65ch")
    (make-tokens "#f8f7f3" "#ffffff" "#f1efe9" "#1b1e23" "#525866" "#d8d4c8"
                 "#0f766e" "#0f766e"
                 "#111214" "#18191c" "#202226" "#f3f4f6" "#b6bcc8" "#343840"
                 "#34d399" "#5eead4")
    (make-chrome "marketing-editorial" #:nav-style "top-bar")
    '("editorial" "corporate-editorial"))

   (design-preset
    "warm-craft"
    "Warm Craft"
    "business"
    "parchment"
    "standard-web"
    "browse"
    "all"
    (make-typography SERIF-STACK SANS-STACK MONO-STACK "65ch")
    (make-tokens "#faf6f0" "#ffffff" "#f4ede2" "#271d14" "#635141" "#ded1bf"
                 "#9a3412" "#9a3412"
                 "#151210" "#1d1815" "#27211d" "#f5efe6" "#c7b9a7" "#42372d"
                 "#fb923c" "#fdba74")
    (make-chrome "marketing-craft" #:nav-style "top-bar")
    '())

   (design-preset
    "minimal-studio"
    "Minimal Studio"
    "business"
    "editorial"
    "standard-web"
    "browse"
    "all"
    (make-typography SANS-STACK SANS-STACK MONO-STACK "65ch")
    (make-tokens "#fafafa" "#ffffff" "#f3f4f6" "#18181b" "#52525b" "#e4e4e7"
                 "#18181b" "#18181b"
                 "#111214" "#18191c" "#202226" "#fafafa" "#a1a1aa" "#343840"
                 "#fafafa" "#e4e4e7")
    (make-chrome "marketing-minimal" #:nav-style "top-bar")
    '())

   (design-preset
    "catalog-store"
    "Catalog Store"
    "business"
    "editorial"
    "catalog-store"
    "browse"
    "all"
    (make-typography SANS-STACK SANS-STACK MONO-STACK "72ch")
    (make-tokens "#f4f6f8" "#ffffff" "#eef2f6" "#0f172a" "#475569" "#cbd5e1"
                 "#0f766e" "#0f766e"
                 "#0d1117" "#161b22" "#1f2630" "#f1f5f9" "#94a3b8" "#303a48"
                 "#2dd4bf" "#5eead4")
    (make-chrome "storefront-grid" #:breadcrumbs? #t #:nav-style "top-bar")
    '("workgroups-catalog" "storefront"))

   (design-preset
    "zengarden"
    "CSS Zen Garden"
    "business"
    "editorial"
    "zengarden"
    "browse"
    "all"
    (make-typography SERIF-STACK SANS-STACK MONO-STACK "68ch")
    (make-tokens "#f7f6f2" "#ffffff" "#efede7" "#1d1d1b" "#57554e" "#d4d0c5"
                 "#2f5d50" "#2f5d50"
                 "#121311" "#1a1c19" "#232622" "#f2f1ec" "#b4b0a3" "#383c35"
                 "#7cc4ad" "#9ad6c2")
    (make-chrome "zengarden" #:nav-style "top-bar")
    '("zen-garden"))))

(define canonical-design-keys
  (safe-map design-preset-key design-presets))

(define design-alias-pairs
  (let loop ([ps design-presets] [acc '()])
    (if (null? ps)
        (safe-reverse acc)
        (let* ([p (car ps)]
               [k (design-preset-key p)]
               [als (design-preset-aliases p)]
               [next-acc
                (let loop-a ([as als] [aacc (cons (cons k k) acc)])
                  (if (null? as)
                      aacc
                      (loop-a (cdr as) (cons (cons (car as) k) aacc))))])
          (loop (cdr ps) next-acc)))))

(define all-design-preset-keys
  (safe-map car design-alias-pairs))

(define (normalize-design-input raw)
  (cond
    [(string? raw) (str-downcase (str-trim raw))]
    [(symbol? raw) (str-downcase (str-trim (symbol->string raw)))]
    [else ""]))

(define (canonical-design-key raw)
  (define norm (normalize-design-input raw))
  (if (string=? norm "")
      #f
      (let ([hit (assoc norm design-alias-pairs)])
        (and hit (cdr hit)))))

(define (resolve-design-preset raw)
  (define ckey (canonical-design-key raw))
  (and ckey
       (let loop ([ps design-presets])
         (cond
           [(null? ps) #f]
           [(string=? (design-preset-key (car ps)) ckey) (car ps)]
           [else (loop (cdr ps))]))))

(define (design-preset-info raw)
  (define preset
    (if (design-preset? raw)
        raw
        (resolve-design-preset raw)))
  (and preset
       (hasheq
        'key (design-preset-key preset)
        'label (design-preset-label preset)
        'family (design-preset-family preset)
        'theme (design-preset-theme preset)
        'sitePresentation (design-preset-site-presentation preset)
        'defaultMode (design-preset-default-mode preset)
        'defaultScope (design-preset-default-scope preset)
        'typography (design-preset-typography preset)
        'tokens (design-preset-tokens preset)
        'chrome (design-preset-chrome preset)
        'aliases (design-preset-aliases preset))))

(define (build-fragment-for-preset preset)
  (string-append
   "Design is \"" (design-preset-key preset) "\".\n"
   "Default mode is \"" (design-preset-default-mode preset) "\".\n"
   "Default scope is \"" (design-preset-default-scope preset) "\".\n"
   "Theme is \"" (design-preset-theme preset) "\".\n"))

(define design-include-fragments
  (safe-map
   (lambda (pair)
     (define raw-key (car pair))
     (define canon-key (cdr pair))
     (define preset (resolve-design-preset canon-key))
     (cons (string-append "design/" raw-key)
           (build-fragment-for-preset preset)))
   design-alias-pairs))

(define (design-include-fragment raw-name)
  (define norm (normalize-design-input raw-name))
  (define hit (assoc norm design-include-fragments))
  (and hit (cdr hit)))
