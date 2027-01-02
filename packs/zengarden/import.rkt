#lang racket/base

;; Minimal security-only CSS Zen Garden theme importer and manifest loader (ADR 0035).
;; Preserves valid CSS selectors, custom properties, media queries, pseudo-elements,
;; data:image/* URIs, and relative url(...) asset references without destructive mangling.

(require json
         racket/file
         racket/list
         racket/path
         racket/string)

(provide sanitize-zengarden-css
         extract-relative-css-assets
         import-zengarden-theme!
         load-theme-manifest)

;; ---------------------------------------------------------------------------
;; Low-level CSS Character & Token Helpers
;; ---------------------------------------------------------------------------

(define (ident-char? ch)
  (or (and (char>=? ch #\a) (char<=? ch #\z))
      (and (char>=? ch #\A) (char<=? ch #\Z))
      (and (char>=? ch #\0) (char<=? ch #\9))
      (eqv? ch #\_)
      (eqv? ch #\-)))

(define (ws-char? ch)
  (or (eqv? ch #\space)
      (eqv? ch #\tab)
      (eqv? ch #\newline)
      (eqv? ch #\return)
      (eqv? ch #\page)))

(define (prev-is-ident? s idx)
  (and (> idx 0) (ident-char? (string-ref s (- idx 1)))))

(define (match-ci-at? s idx token)
  (define n (string-length s))
  (define m (string-length token))
  (and (<= (+ idx m) n)
       (string-ci=? (substring s idx (+ idx m)) token)))

(define (skip-css-ws s idx)
  (define n (string-length s))
  (let loop ([i idx])
    (if (and (< i n) (ws-char? (string-ref s i)))
        (loop (+ i 1))
        i)))

(define (find-comment-end s start)
  (define n (string-length s))
  (let loop ([i start])
    (cond
      [(>= (+ i 1) n) n]
      [(and (eqv? (string-ref s i) #\*)
            (eqv? (string-ref s (+ i 1)) #\/))
       (+ i 2)]
      [else (loop (+ i 1))])))

(define (find-quoted-end s start qch)
  (define n (string-length s))
  (let loop ([i (+ start 1)])
    (cond
      [(>= i n) n]
      [(eqv? (string-ref s i) #\\) (loop (min n (+ i 2)))]
      [(eqv? (string-ref s i) qch) (+ i 1)]
      [else (loop (+ i 1))])))

;; Starting at the index immediately after `(`, returns the index immediately
;; after the matching `)` (or string length if unclosed).
(define (find-paren-end s after-open)
  (define n (string-length s))
  (let loop ([i after-open] [depth 1])
    (cond
      [(>= i n) n]
      [(= depth 0) i]
      [else
       (define ch (string-ref s i))
       (cond
         [(or (eqv? ch #\") (eqv? ch #\'))
          (loop (find-quoted-end s i ch) depth)]
         [(and (eqv? ch #\/) (< (+ i 1) n) (eqv? (string-ref s (+ i 1)) #\*))
          (loop (find-comment-end s (+ i 2)) depth)]
         [(eqv? ch #\()
          (loop (+ i 1) (+ depth 1))]
         [(eqv? ch #\))
          (if (= depth 1)
              (+ i 1)
              (loop (+ i 1) (- depth 1)))]
         [else (loop (+ i 1) depth)])])))

(define (find-import-end s start)
  (define n (string-length s))
  (let loop ([i start] [paren-depth 0])
    (cond
      [(>= i n) n]
      [else
       (define ch (string-ref s i))
       (cond
         [(or (eqv? ch #\") (eqv? ch #\'))
          (loop (find-quoted-end s i ch) paren-depth)]
         [(and (eqv? ch #\/) (< (+ i 1) n) (eqv? (string-ref s (+ i 1)) #\*))
          (loop (find-comment-end s (+ i 2)) paren-depth)]
         [(eqv? ch #\()
          (loop (+ i 1) (+ paren-depth 1))]
         [(eqv? ch #\))
          (loop (+ i 1) (max 0 (- paren-depth 1)))]
         [(and (= paren-depth 0) (eqv? ch #\;))
          (+ i 1)]
         [else (loop (+ i 1) paren-depth)])])))

(define (unquote-css-value raw)
  (define t (string-trim raw))
  (define n (string-length t))
  (if (and (>= n 2)
           (or (and (eqv? (string-ref t 0) #\") (eqv? (string-ref t (- n 1)) #\"))
               (and (eqv? (string-ref t 0) #\') (eqv? (string-ref t (- n 1)) #\'))))
      (substring t 1 (- n 1))
      t))

(define (normalize-scheme-probe raw)
  (define s (unquote-css-value raw))
  (define out (open-output-string))
  (for ([ch (in-string s)])
    (when (> (char->integer ch) 32)
      (write-char (char-downcase ch) out)))
  (get-output-string out))

(define (unsafe-css-url? raw-inner)
  (define probe (normalize-scheme-probe raw-inner))
  (or (string-prefix? probe "javascript:")
      (string-prefix? probe "vbscript:")
      (string-prefix? probe "file:")
      (string-prefix? probe "data:text/html")
      (string-prefix? probe "data:application/xhtml+xml")
      (string-prefix? probe "data:text/javascript")))

(define (extract-import-target raw-stmt)
  (define after-kw (skip-css-ws raw-stmt 7)) ; skip "@import"
  (define n (string-length raw-stmt))
  (cond
    [(>= after-kw n) #f]
    [(match-ci-at? raw-stmt after-kw "url(")
     (define end-p (find-paren-end raw-stmt (+ after-kw 4)))
     (define inner-end (if (and (> end-p (+ after-kw 4))
                                (eqv? (string-ref raw-stmt (- end-p 1)) #\)))
                           (- end-p 1)
                           end-p))
     (substring raw-stmt (+ after-kw 4) inner-end)]
    [(or (eqv? (string-ref raw-stmt after-kw) #\")
         (eqv? (string-ref raw-stmt after-kw) #\'))
     (define qch (string-ref raw-stmt after-kw))
     (define end-q (find-quoted-end raw-stmt after-kw qch))
     (substring raw-stmt after-kw end-q)]
    [else #f]))

;; ---------------------------------------------------------------------------
;; Security-Only CSS Sanitizer
;; ---------------------------------------------------------------------------

(define (sanitize-zengarden-css css-str)
  (unless (string? css-str)
    (raise-argument-error 'sanitize-zengarden-css "string?" css-str))
  (define n (string-length css-str))
  (define out (open-output-string))
  (define warnings '())
  (define changed? #f)
  (define (warn! msg)
    (set! changed? #t)
    (set! warnings (cons msg warnings)))

  (let loop ([i 0])
    (when (< i n)
      (define ch (string-ref css-str i))
      (cond
        ;; Preserve CSS comments verbatim.
        [(and (eqv? ch #\/) (< (+ i 1) n) (eqv? (string-ref css-str (+ i 1)) #\*))
         (define end-c (find-comment-end css-str (+ i 2)))
         (display (substring css-str i end-c) out)
         (loop end-c)]

        ;; Preserve quoted strings verbatim.
        [(or (eqv? ch #\") (eqv? ch #\'))
         (define end-q (find-quoted-end css-str i ch))
         (display (substring css-str i end-q) out)
         (loop end-q)]

        ;; Block unsafe @import schemes.
        [(and (eqv? ch #\@)
              (not (prev-is-ident? css-str i))
              (match-ci-at? css-str i "@import")
              (or (= (+ i 7) n) (not (ident-char? (string-ref css-str (+ i 7))))))
         (define end-imp (find-import-end css-str (+ i 7)))
         (define stmt (substring css-str i end-imp))
         (define target (extract-import-target stmt))
         (if (and target (unsafe-css-url? target))
             (begin
               (warn! (format "Blocked unsafe @import URL: ~a" (normalize-scheme-probe target)))
               (loop end-imp))
             (begin
               (display stmt out)
               (loop end-imp)))]

        ;; Block legacy IE expression(...).
        [(and (or (eqv? ch #\e) (eqv? ch #\E))
              (not (prev-is-ident? css-str i))
              (match-ci-at? css-str i "expression")
              (let ([p (skip-css-ws css-str (+ i 10))])
                (and (< p n) (eqv? (string-ref css-str p) #\())))
         (define open-p (skip-css-ws css-str (+ i 10)))
         (define end-e (find-paren-end css-str (+ open-p 1)))
         (warn! "Blocked legacy IE expression() directive")
         (display "none" out)
         (loop end-e)]

        ;; Block unsafe url(...) schemes while preserving relative and safe URLs.
        [(and (or (eqv? ch #\u) (eqv? ch #\U))
              (not (prev-is-ident? css-str i))
              (match-ci-at? css-str i "url("))
         (define end-u (find-paren-end css-str (+ i 4)))
         (define inner-end (if (and (> end-u (+ i 4))
                                    (eqv? (string-ref css-str (- end-u 1)) #\)))
                               (- end-u 1)
                               end-u))
         (define inner (substring css-str (+ i 4) inner-end))
         (if (unsafe-css-url? inner)
             (begin
               (warn! (format "Blocked unsafe CSS url() scheme: ~a" (normalize-scheme-probe inner)))
               (display "none" out)
               (loop end-u))
             (begin
               (display (substring css-str i end-u) out)
               (loop end-u)))]

        [else
         (write-char ch out)
         (loop (+ i 1))])))

  (if changed?
      (values (get-output-string out) (reverse warnings))
      (values css-str '())))

;; ---------------------------------------------------------------------------
;; Relative Asset Extraction
;; ---------------------------------------------------------------------------

(define (strip-query-and-fragment s)
  (define n (string-length s))
  (let loop ([i 0])
    (cond
      [(>= i n) s]
      [(or (eqv? (string-ref s i) #\?) (eqv? (string-ref s i) #\#))
       (substring s 0 i)]
      [else (loop (+ i 1))])))

(define (has-uri-scheme? s)
  (regexp-match? #px"^[a-zA-Z][a-zA-Z0-9+.-]*:" s))

(define (normalize-safe-relative-asset raw-inner)
  (define unquoted (string-trim (unquote-css-value raw-inner)))
  (cond
    [(string=? unquoted "") #f]
    [(string-prefix? unquoted "#") #f]
    [(string-prefix? unquoted "//") #f]
    [(string-prefix? unquoted "/") #f]
    [(string-prefix? unquoted "\\") #f]
    [(has-uri-scheme? unquoted) #f]
    [else
     (define clean0 (strip-query-and-fragment unquoted))
     (define clean (string-replace clean0 "\\" "/"))
     (define probe (string-downcase clean))
     (cond
       [(string=? clean "") #f]
       [(string-contains? clean "\0") #f]
       [(string-contains? probe "%2e%2e") #f]
       [(string-prefix? clean "/") #f]
       [else
        (define raw-segs (string-split clean "/" #:trim? #f))
        (cond
          [(member ".." raw-segs) #f]
          [else
           (define filtered
             (filter (lambda (seg) (and (not (string=? seg "")) (not (string=? seg "."))))
                     raw-segs))
           (if (null? filtered)
               #f
               (string-join filtered "/"))])])]))

(define (extract-relative-css-assets css-str)
  (unless (string? css-str)
    (raise-argument-error 'extract-relative-css-assets "string?" css-str))
  (define n (string-length css-str))
  (define seen (make-hash))
  (define acc '())
  (let loop ([i 0])
    (when (< i n)
      (define ch (string-ref css-str i))
      (cond
        [(and (eqv? ch #\/) (< (+ i 1) n) (eqv? (string-ref css-str (+ i 1)) #\*))
         (loop (find-comment-end css-str (+ i 2)))]
        [(or (eqv? ch #\") (eqv? ch #\'))
         (loop (find-quoted-end css-str i ch))]
        [(and (or (eqv? ch #\u) (eqv? ch #\U))
              (not (prev-is-ident? css-str i))
              (match-ci-at? css-str i "url("))
         (define end-u (find-paren-end css-str (+ i 4)))
         (define inner-end (if (and (> end-u (+ i 4))
                                    (eqv? (string-ref css-str (- end-u 1)) #\)))
                               (- end-u 1)
                               end-u))
         (define inner (substring css-str (+ i 4) inner-end))
         (define rel (normalize-safe-relative-asset inner))
         (when (and rel (not (hash-has-key? seen rel)))
           (hash-set! seen rel #t)
           (set! acc (cons rel acc)))
         (loop end-u)]
        [else (loop (+ i 1))])))
  (reverse acc))

;; ---------------------------------------------------------------------------
;; Path Containment & Theme Importer
;; ---------------------------------------------------------------------------

(define (resolve-existing-chain p)
  (let loop ([cur (simplify-path (path->complete-path p))] [steps 0])
    (cond
      [(>= steps 16) cur]
      [(or (file-exists? cur) (directory-exists? cur) (link-exists? cur))
       (define next (resolve-path cur))
       (if (equal? next cur)
           cur
           (loop (simplify-path (if (absolute-path? next)
                                    next
                                    (build-path (or (path-only cur) (current-directory)) next)))
                 (+ steps 1)))]
      [else cur])))

(define (find-real-path p)
  (define abs-p (simplify-path (path->complete-path p)))
  (let loop ([cur abs-p] [suffix '()])
    (cond
      [(or (file-exists? cur) (directory-exists? cur))
       (define resolved (resolve-existing-chain cur))
       (simplify-path (if (null? suffix) resolved (apply build-path resolved suffix)))]
      [else
       (define-values (base name _dir?) (split-path cur))
       (if (and (path? base) (not (equal? base cur)))
           (loop base (cons name suffix))
           abs-p)])))

(define (path-within-dir? root-dir candidate-path)
  (define root-parts (explode-path (find-real-path root-dir)))
  (define cand-parts (explode-path (find-real-path candidate-path)))
  (let loop ([rp root-parts] [cp cand-parts])
    (cond
      [(null? rp) (pair? cp)]
      [(null? cp) #f]
      [(equal? (car rp) (car cp)) (loop (cdr rp) (cdr cp))]
      [else #f])))

(define (default-commercial-notice license)
  (define lc (string-downcase (string-trim license)))
  (cond
    [(string-contains? lc "cc by-nc-sa")
     "Non-commercial CSS license (CC BY-NC-SA). Verify graphics copyright with the original author before commercial use or redistribution."]
    [(string-contains? lc "apache-2.0")
     "Original Apache-2.0 stylesheet."]
    [else
     "Respect the original theme license and author graphics copyright."]))

(define (import-zengarden-theme! css-path
                                 #:out-dir out-dir
                                 #:design [design "Untitled Zen Garden Theme"]
                                 #:author [author "Unknown"]
                                 #:source-url [source-url "https://csszengarden.com/"]
                                 #:license [license "CC BY-NC-SA 4.0"]
                                 #:commercial-notice [commercial-notice #f])
  (define src-css (find-real-path css-path))
  (unless (file-exists? src-css)
    (raise-arguments-error 'import-zengarden-theme!
                           "CSS file does not exist"
                           "css-path" css-path))
  (define src-dir (or (path-only src-css) (current-directory)))
  (define out-dir-p (find-real-path out-dir))
  (define raw-css (file->string src-css))
  (define-values (sanitized-css warnings) (sanitize-zengarden-css raw-css))

  (make-directory* out-dir-p)
  (define out-css (build-path out-dir-p "style.css"))
  (call-with-output-file out-css
    (lambda (port) (display sanitized-css port))
    #:exists 'replace)

  (define rel-assets (extract-relative-css-assets sanitized-css))
  (define copied-assets '())
  (for ([rel (in-list rel-assets)])
    (define segs (string-split rel "/"))
    (define src-asset (apply build-path src-dir segs))
    (define dst-asset (apply build-path out-dir-p segs))
    (when (and (path-within-dir? src-dir src-asset)
               (path-within-dir? out-dir-p dst-asset)
               (file-exists? src-asset))
      (define dst-parent (path-only dst-asset))
      (when dst-parent
        (make-directory* dst-parent))
      (copy-file src-asset dst-asset #t)
      (set! copied-assets (cons rel copied-assets))))
  (set! copied-assets (reverse copied-assets))

  (define notice (or commercial-notice (default-commercial-notice license)))
  (define manifest
    (hasheq 'design design
            'author author
            'sourceUrl source-url
            'license license
            'commercialNotice notice
            'assets copied-assets))
  (define manifest-path (build-path out-dir-p "theme.json"))
  (call-with-output-file manifest-path
    (lambda (port)
      (write-json manifest port)
      (newline port))
    #:exists 'replace)

  (hasheq 'stylePath (path->string out-css)
          'manifestPath (path->string manifest-path)
          'manifest manifest
          'assets copied-assets
          'warnings warnings))

;; ---------------------------------------------------------------------------
;; Manifest Loader
;; ---------------------------------------------------------------------------

(define (json-val->str v fallback)
  (cond
    [(and (string? v) (not (string=? (string-trim v) ""))) (string-trim v)]
    [else fallback]))

(define (lookup-json-key h sym fallback)
  (cond
    [(not (hash? h)) fallback]
    [(hash-has-key? h sym) (hash-ref h sym)]
    [(hash-has-key? h (symbol->string sym)) (hash-ref h (symbol->string sym))]
    [else fallback]))

(define (load-theme-manifest css-or-dir-path)
  (define p (path->complete-path css-or-dir-path))
  (define manifest-path
    (if (directory-exists? p)
        (build-path p "theme.json")
        (build-path (or (path-only p) (current-directory)) "theme.json")))
  (cond
    [(not (file-exists? manifest-path)) #f]
    [else
     (with-handlers ([exn:fail? (lambda (_e) #f)])
       (define raw (call-with-input-file manifest-path read-json))
       (if (not (hash? raw))
           #f
           (let* ([license (json-val->str (lookup-json-key raw 'license "CC BY-NC-SA 4.0")
                                          "CC BY-NC-SA 4.0")]
                  [raw-assets (lookup-json-key raw 'assets '())]
                  [assets (if (list? raw-assets)
                              (filter string? raw-assets)
                              '())])
             (hasheq 'design (json-val->str (lookup-json-key raw 'design "CSS Zen Garden")
                                            "CSS Zen Garden")
                     'author (json-val->str (lookup-json-key raw 'author "Original Author")
                                            "Original Author")
                     'sourceUrl (json-val->str (lookup-json-key raw 'sourceUrl "https://csszengarden.com/")
                                               "https://csszengarden.com/")
                     'license license
                     'commercialNotice (json-val->str
                                        (lookup-json-key raw 'commercialNotice "")
                                        (default-commercial-notice license))
                     'assets assets))))]))
