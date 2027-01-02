#lang racket/base

;; Portable Fusebox + Zope TAL/METAL context builder and link rewriter.
;; Strictly #lang racket/base for identical native Racket CS and RacketScript execution.

(require "strings.rkt"
         "world.rkt"
         "format.rkt"
         "screenshots.rkt")

(provide
 resolve-template-key
 rewrite-wiki-hrefs
 build-tal-context)

;; ---------------------------------------------------------------------------
;; Portable Value, Hash, and Struct Accessors
;; ---------------------------------------------------------------------------

(define (val->str v)
  (cond
    [(not v) ""]
    [(string? v) v]
    [(symbol? v) (symbol->string v)]
    [(number? v) (number->string v)]
    [else (format "~a" v)]))

(define (non-empty-str v)
  (if (not v)
      #f
      (let ([s (str-trim (val->str v))])
        (if (string=? s "") #f s))))

(define (flex-has-key? h sym)
  (and (hash? h)
       (or (hash-has-key? h sym)
           (hash-has-key? h (symbol->string sym)))))

(define (flex-ref h sym [default #f])
  (if (not (hash? h))
      default
      (cond
        [(hash-has-key? h sym) (hash-ref h sym)]
        [else
         (define s (symbol->string sym))
         (if (hash-has-key? h s) (hash-ref h s) default)])))

(define (opts-has-any? h syms)
  (safe-ormap (lambda (s) (flex-has-key? h s)) syms))

(define (opts-ref h syms [default #f])
  (define cur syms)
  (define found #f)
  (define val default)
  (run-iterative
   (lambda () (and (not found) (pair? cur)))
   (lambda ()
     (let inner ([k 0])
       (when (and (< k 16) (not found) (pair? cur))
         (define sym (car cur))
         (cond
           [(and (hash? h) (hash-has-key? h sym))
            (set! found #t)
            (set! val (hash-ref h sym))]
           [(and (hash? h) (hash-has-key? h (symbol->string sym)))
            (set! found #t)
            (set! val (hash-ref h (symbol->string sym)))]
           [else
            (set! cur (cdr cur))
            (inner (+ k 1))])))))
  val)

(define (ctx-rec-id r)
  (cond
    [(thing-inst? r) (thing-inst-id r)]
    [(hash? r) (flex-ref r 'id #f)]
    [else #f]))

(define (ctx-rec-room-id r)
  (cond
    [(thing-inst? r) (thing-inst-room-id r)]
    [(hash? r) (or (flex-ref r 'roomId #f) (flex-ref r 'room-id #f))]
    [else #f]))

(define (ctx-rec-room-key r)
  (define raw (ctx-rec-room-id r))
  (if raw (str-downcase (str-trim (val->str raw))) ""))

(define (ctx-rec-name r)
  (cond
    [(thing-inst? r) (thing-inst-name r)]
    [(hash? r) (val->str (flex-ref r 'name ""))]
    [else ""]))

(define (ctx-rec-description r)
  (cond
    [(thing-inst? r) (thing-inst-description r)]
    [(hash? r) (val->str (flex-ref r 'description ""))]
    [else ""]))

(define (ctx-rec-props r)
  (cond
    [(thing-inst? r) (thing-inst-properties r)]
    [(hash? r)
     (define p1 (flex-ref r 'properties #f))
     (if (hash? p1)
         p1
         (let ([p2 (flex-ref r 'props #f)])
           (if (hash? p2) p2 (hasheq))))]
    [else (hasheq)]))

(define (record-slug-for item)
  (define props (ctx-rec-props item))
  (or (non-empty-str (flex-ref props 'slug #f))
      (and (hash? item) (non-empty-str (flex-ref item 'slug #f)))
      (non-empty-str (ctx-rec-id item))
      "record"))

(define (record-title-for item)
  (if (not item)
      "Record"
      (let ([props (ctx-rec-props item)])
        (or (non-empty-str (flex-ref props 'title #f))
            (and (hash? item) (non-empty-str (flex-ref item 'title #f)))
            (non-empty-str (flex-ref props 'role #f))
            (non-empty-str (ctx-rec-name item))
            (non-empty-str (ctx-rec-id item))
            "Record"))))

(define (record-body-prose item)
  (if (not item)
      ""
      (let ([props (ctx-rec-props item)])
        (or (non-empty-str (flex-ref props 'body #f))
            (and (hash? item) (non-empty-str (flex-ref item 'body #f)))
            (non-empty-str (flex-ref props 'summary #f))
            (and (hash? item) (non-empty-str (flex-ref item 'summary #f)))
            (non-empty-str (ctx-rec-description item))
            ""))))

(define (record-card-prose item)
  (if (not item)
      ""
      (let ([props (ctx-rec-props item)])
        (or (non-empty-str (flex-ref props 'body #f))
            (and (hash? item) (non-empty-str (flex-ref item 'body #f)))
            (non-empty-str (flex-ref props 'summary #f))
            (and (hash? item) (non-empty-str (flex-ref item 'summary #f)))
            (non-empty-str (flex-ref props 'notes #f))
            (non-empty-str (ctx-rec-description item))
            ""))))

(define (route-id r)
  (cond
    [(room-def? r) (room-def-id r)]
    [(hash? r) (flex-ref r 'id #f)]
    [else #f]))

(define (route-name r)
  (cond
    [(room-def? r) (room-def-name r)]
    [(hash? r) (flex-ref r 'name #f)]
    [else #f]))

(define (route-path r)
  (cond
    [(room-def? r) (room-def-route r)]
    [(hash? r) (val->str (flex-ref r 'route ""))]
    [else ""]))

(define (route-layout r)
  (cond
    [(room-def? r) (room-def-layout r)]
    [(hash? r) (val->str (flex-ref r 'layout ""))]
    [else ""]))

(define (route-locked? r)
  (and (hash? r) (eq? (flex-ref r 'locked #f) #t)))

(define (safe-http-url? raw-url)
  (define trimmed (str-trim (val->str raw-url)))
  (define len (string-length trimmed))
  (define low (str-downcase trimmed))
  (define has-bad-ws? #f)
  (define i 0)
  (run-iterative
   (lambda () (and (not has-bad-ws?) (< i len)))
   (lambda ()
     (let inner ([k 0])
       (when (and (< k 32) (not has-bad-ws?) (< i len))
         (when (<= (char->integer (string-ref trimmed i)) 32)
           (set! has-bad-ws? #t))
         (set! i (+ i 1))
         (inner (+ k 1))))))
  (and (not has-bad-ws?)
       (or (and (> len 7) (str-prefix? low "http://"))
           (and (> len 8) (str-prefix? low "https://")))))

(define (strip-trailing-slashes s)
  (define len (string-length s))
  (define end len)
  (run-iterative
   (lambda () (and (> end 0) (char=? (string-ref s (- end 1)) #\/)))
   (lambda ()
     (let inner ([k 0])
       (when (and (< k 16) (> end 0) (char=? (string-ref s (- end 1)) #\/))
         (set! end (- end 1))
         (inner (+ k 1))))))
  (substring s 0 end))

;; ---------------------------------------------------------------------------
;; Template Key Resolution
;; ---------------------------------------------------------------------------

(define (lookup-layout-binding layout-bindings layout-name)
  (define lkey (str-downcase (str-trim (val->str layout-name))))
  (cond
    [(or (string=? lkey "") (not (hash? layout-bindings))) #f]
    [(hash-has-key? layout-bindings lkey) (hash-ref layout-bindings lkey #f)]
    [(hash-has-key? layout-bindings (string->symbol lkey))
     (hash-ref layout-bindings (string->symbol lkey) #f)]
    [else
     (let loop ([ps (hash-map layout-bindings cons)])
       (cond
         [(null? ps) #f]
         [(string=? (str-downcase (str-trim (val->str (caar ps)))) lkey)
          (cdar ps)]
         [else (loop (cdr ps))]))]))

(define (resolve-template-name-only norm)
  (cond
    [(or (string=? norm "wiki-handbook")
         (string=? norm "wiki-handbook.html")
         (string=? norm "handbook")
         (string=? norm "docs-handbook"))
     "wiki-handbook.html"]
    [(or (string=? norm "corporate-page")
         (string=? norm "corporate-page.html")
         (string=? norm "corporate"))
     "corporate-page.html"]
    [(or (string=? norm "corporate-shell")
         (string=? norm "corporate-shell.html"))
     "corporate-shell.html"]
    [else #f]))

(define (resolve-template-key [template-name ""] [design-key ""] [layout-name ""] [layout-bindings (hash)])
  (define bound-raw (lookup-layout-binding layout-bindings layout-name))
  (define bound-norm (if bound-raw (str-downcase (str-trim (val->str bound-raw))) ""))
  (define bound-resolved (and (not (string=? bound-norm "")) (resolve-template-name-only bound-norm)))
  (or bound-resolved
      (let ([norm (str-downcase (str-trim (val->str template-name)))])
        (resolve-template-name-only norm))
      (let ([design (str-downcase (str-trim (val->str design-key)))]
            [layout (str-downcase (str-trim (val->str layout-name)))])
        (if (or (string=? design "corporate-wiki")
                (string=? design "docs-handbook")
                (string=? layout "sidebar-toc")
                (string=? layout "sidebar"))
            "wiki-handbook.html"
            "corporate-page.html"))))

;; ---------------------------------------------------------------------------
;; Wiki Href Rewriter
;; ---------------------------------------------------------------------------

(define (unescape-html-entities text)
  (define s (val->str text))
  (define len (string-length s))
  (define i 0)
  (define chunks '())
  (run-iterative
   (lambda () (< i len))
   (lambda ()
     (let inner ([k 0])
       (when (and (< k 32) (< i len))
         (define amp (bounded-find-char s #\& i len))
         (cond
           [(not amp)
            (set! chunks (cons (substring s i len) chunks))
            (set! i len)]
           [else
            (when (> amp i)
              (set! chunks (cons (substring s i amp) chunks)))
            (cond
              [(and (<= (+ amp 6) len) (string=? (substring s amp (+ amp 6)) "&quot;"))
               (set! chunks (cons "\"" chunks))
               (set! i (+ amp 6))]
              [(and (<= (+ amp 5) len) (string=? (substring s amp (+ amp 5)) "&#39;"))
               (set! chunks (cons "'" chunks))
               (set! i (+ amp 5))]
              [(and (<= (+ amp 4) len) (string=? (substring s amp (+ amp 4)) "&lt;"))
               (set! chunks (cons "<" chunks))
               (set! i (+ amp 4))]
              [(and (<= (+ amp 4) len) (string=? (substring s amp (+ amp 4)) "&gt;"))
               (set! chunks (cons ">" chunks))
               (set! i (+ amp 4))]
              [(and (<= (+ amp 5) len) (string=? (substring s amp (+ amp 5)) "&amp;"))
               (set! chunks (cons "&" chunks))
               (set! i (+ amp 5))]
              [else
               (set! chunks (cons "&" chunks))
               (set! i (+ amp 1))])
            (inner (+ k 1))])))))
  (safe-string-append (safe-reverse chunks)))

(define (build-href-index all-things)
  (define exact-idx (hash))
  (define norm-idx (hash))
  (when (list? all-things)
    (define cur all-things)
    (run-iterative
     (lambda () (pair? cur))
     (lambda ()
       (let inner ([k 0])
         (when (and (< k 16) (pair? cur))
           (define t (car cur))
           (set! cur (cdr cur))
           (when t
             (define props (ctx-rec-props t))
             (define prop-slug (non-empty-str (flex-ref props 'slug #f)))
             (define top-slug (and (hash? t) (non-empty-str (flex-ref t 'slug #f))))
             (define rid (non-empty-str (ctx-rec-id t)))
             (when (and prop-slug (not (hash-has-key? exact-idx prop-slug)))
               (set! exact-idx (hash-set exact-idx prop-slug t)))
             (when (and top-slug (not (hash-has-key? exact-idx top-slug)))
               (set! exact-idx (hash-set exact-idx top-slug t)))
             (when (and rid (not (hash-has-key? exact-idx rid)))
               (set! exact-idx (hash-set exact-idx rid t)))
             (safe-for-each
              (lambda (c)
                (define nk (normalize-lookup-key c))
                (when (and (not (string=? nk ""))
                           (not (hash-has-key? norm-idx nk)))
                  (set! norm-idx (hash-set norm-idx nk t))))
              (list (ctx-rec-id t)
                    top-slug
                    prop-slug
                    (and (hash? t) (flex-ref t 'title #f))
                    (flex-ref props 'title #f)
                    (ctx-rec-name t))))
           (inner (+ k 1)))))))
  (cons exact-idx norm-idx))

(define (rewrite-wiki-hrefs html base-path all-things [static-subpage? #f])
  (if (not (string? html))
      ""
      (let* ([raw-base (str-trim (val->str base-path))]
             [static-home? (or (eq? static-subpage? 'home)
                               (and (not static-subpage?)
                                    (or (string=? raw-base ".")
                                        (string=? raw-base "./"))))]
             [static-sub? (or (eq? static-subpage? #t)
                              (eq? static-subpage? 'subpage))]
             [clean-base (strip-trailing-slashes raw-base)]
             [indices (build-href-index all-things)]
             [exact-idx (car indices)]
             [norm-idx (cdr indices)]
             [len (string-length html)]
             [i 0]
             [chunks '()])
        (run-iterative
         (lambda () (< i len))
         (lambda ()
           (let inner ([k 0])
             (when (and (< k 32) (< i len))
               (define pos (bounded-find-substr html "href=\"" i len))
               (cond
                 [(not pos)
                  (set! chunks (cons (substring html i len) chunks))
                  (set! i len)]
                 [else
                  (when (> pos i)
                    (set! chunks (cons (substring html i pos) chunks)))
                  (define val-start (+ pos 6))
                  (define quote-end (bounded-find-char html #\" val-start len))
                  (cond
                    [(not quote-end)
                     (set! chunks (cons (substring html pos len) chunks))
                     (set! i len)]
                    [else
                     (define raw-attr (substring html val-start quote-end))
                     (define low-attr (str-downcase raw-attr))
                     (cond
                       [(str-prefix? low-attr "#wiki/")
                        (define raw-slug (substring raw-attr 6))
                        (define unescaped (unescape-html-entities raw-slug))
                        (define decoded (or (safe-decode-uri-component unescaped) unescaped))
                        (define matched
                          (or (hash-ref exact-idx decoded #f)
                              (hash-ref norm-idx (normalize-lookup-key decoded) #f)))
                        (define candidate (if matched (record-slug-for matched) decoded))
                        (define safe-seg
                          (safe-record-path-segment candidate
                                                    (if matched (ctx-rec-id matched) decoded)))
                        (define rewritten
                          (cond
                            [static-sub? (string-append "./" safe-seg ".html")]
                            [static-home? (string-append "./p/" safe-seg ".html")]
                            [else (string-append clean-base "/p/" safe-seg)]))
                        (set! chunks
                              (cons (string-append "href=\"" (escape-html-string rewritten) "\"")
                                    chunks))
                        (set! i (+ quote-end 1))]
                       [(string=? low-attr "lsl://tutorial")
                        (define rewritten
                          (cond
                            [static-sub? "../?mode=tutorial"]
                            [static-home? "./?mode=tutorial"]
                            [else "/?mode=tutorial"]))
                        (set! chunks
                              (cons (string-append "href=\"" (escape-html-string rewritten) "\"")
                                    chunks))
                        (set! i (+ quote-end 1))]
                       [(str-prefix? low-attr "lsl://world/")
                        (define raw-target (substring raw-attr 12))
                        (define unescaped (unescape-html-entities raw-target))
                        (define decoded (or (safe-decode-uri-component unescaped) unescaped))
                        (define slash (bounded-find-char decoded #\/ 0))
                        (define world-part (if slash (substring decoded 0 slash) decoded))
                        (define room-part (if slash (substring decoded slash) ""))
                        (define safe-world (encode-uri-component (str-trim world-part)))
                        (define room-query
                          (if (and (not (string=? room-part ""))
                                   (not (string=? room-part "/")))
                              (string-append "&room=" (encode-uri-component room-part))
                              ""))
                        (define rewritten
                          (string-append
                           (cond
                             [static-sub? "../?world="]
                             [static-home? "./?world="]
                             [else "/?world="])
                           safe-world
                           room-query))
                        (set! chunks
                              (cons (string-append "href=\"" (escape-html-string rewritten) "\"")
                                    chunks))
                        (set! i (+ quote-end 1))]
                       [else
                        (set! chunks (cons (substring html pos (+ quote-end 1)) chunks))
                        (set! i (+ quote-end 1))])
                     (inner (+ k 1))])])))))
        (safe-string-append (safe-reverse chunks)))))

;; ---------------------------------------------------------------------------
;; TAL/METAL Context Builder
;; ---------------------------------------------------------------------------

(define (take-up-to lst n)
  (define cur lst)
  (define acc '())
  (define cnt 0)
  (run-iterative
   (lambda () (and (< cnt n) (pair? cur)))
   (lambda ()
     (let inner ([k 0])
       (when (and (< k 16) (< cnt n) (pair? cur))
         (set! acc (cons (car cur) acc))
         (set! cur (cdr cur))
         (set! cnt (+ cnt 1))
         (inner (+ k 1))))))
  (safe-reverse acc))

(define (slice-last-n lst n)
  (define total (safe-length lst))
  (if (<= total n)
      lst
      (let ([skip (- total n)]
            [cur lst]
            [i 0])
        (run-iterative
         (lambda () (and (< i skip) (pair? cur)))
         (lambda ()
           (let inner ([k 0])
             (when (and (< k 32) (< i skip) (pair? cur))
               (set! cur (cdr cur))
               (set! i (+ i 1))
               (inner (+ k 1))))))
        cur)))

(define (lookup-backlinks-for backlinks-map rid)
  (if (not rid)
      '()
      (or (and (hash-has-key? backlinks-map rid) (hash-ref backlinks-map rid))
          (let ([s (val->str rid)])
            (and (hash-has-key? backlinks-map s) (hash-ref backlinks-map s)))
          (let ([sym (and (string? rid) (not (string=? rid "")) (string->symbol rid))])
            (and sym (hash-has-key? backlinks-map sym) (hash-ref backlinks-map sym)))
          '())))

(define (build-tal-context opts-hash)
  (define opts (if (hash? opts-hash) opts-hash (hasheq)))
  (define title (or (non-empty-str (opts-ref opts '(title) #f)) "Documentation"))
  (define subtitle (val->str (opts-ref opts '(subtitle) "")))
  (define intro (val->str (opts-ref opts '(intro) "")))
  (define static-mode? (if (opts-ref opts '(static-mode? staticMode) #f) #t #f))
  (define interactive?
    (if (opts-has-any? opts '(interactive? interactive))
        (if (opts-ref opts '(interactive? interactive) #t) #t #f)
        #t))
  (define show-audio?
    (if (opts-has-any? opts '(show-audio? showAudio))
        (if (opts-ref opts '(show-audio? showAudio) #t) #t #f)
        #t))
  (define record (opts-ref opts '(record) #f))
  (define is-home?
    (if (opts-has-any? opts '(is-home? isHome))
        (if (opts-ref opts '(is-home? isHome) #f) #t #f)
        (not record)))
  (define raw-base (str-trim (val->str (opts-ref opts '(base-site-path baseSitePath) ""))))
  (define clean-base (strip-trailing-slashes raw-base))
  (define home-href
    (if static-mode?
        (if is-home? "./index.html" "../index.html")
        (if (string=? raw-base "") "/" raw-base)))
  (define site-param (str-trim (val->str (opts-ref opts '(site-param siteParam) ""))))
  (define raw-things (opts-ref opts '(things) '()))
  (define things (if (list? raw-things) raw-things '()))
  (define raw-all-things (opts-ref opts '(all-things allThings) #f))
  (define all-things (if (list? raw-all-things) raw-all-things things))
  (define raw-routes (opts-ref opts '(routes) '()))
  (define routes (if (list? raw-routes) raw-routes '()))
  (define raw-revs (opts-ref opts '(revisions) '()))
  (define revisions (if (list? raw-revs) raw-revs '()))
  (define raw-site-ver (opts-ref opts '(site-version siteVersion) 1))
  (define site-version (if (number? raw-site-ver) raw-site-ver 1))
  (define spec (opts-ref opts '(spec world-spec worldSpec) #f))
  (define raw-slot-overrides (opts-ref opts '(slot-overrides slotOverrides) (hash)))
  (define slot-overrides
    (if (hash? raw-slot-overrides)
        (let ([acc (hash)])
          (safe-for-each
           (lambda (kv)
             (define ks (str-downcase (str-trim (val->str (car kv)))))
             (when (and (not (string=? ks "")) (string? (cdr kv)))
               (set! acc (hash-set acc ks (cdr kv)))))
           (hash-map raw-slot-overrides cons))
          acc)
        (hash)))
  (define raw-layout-bindings (opts-ref opts '(layout-bindings layoutBindings) (hash)))
  (define layout-bindings
    (if (hash? raw-layout-bindings)
        (let ([acc (hash)])
          (safe-for-each
           (lambda (kv)
             (define ks (str-downcase (str-trim (val->str (car kv)))))
             (when (and (not (string=? ks "")) (string? (cdr kv)))
               (set! acc (hash-set acc ks (cdr kv)))))
           (hash-map raw-layout-bindings cons))
          acc)
        (hash)))
  (define updated-at (str-trim (val->str (opts-ref opts '(updated-at updatedAt) ""))))
  (define raw-sponsor (str-trim (val->str (opts-ref opts '(sponsor-url sponsorUrl) ""))))
  (define clean-sponsor (if (safe-http-url? raw-sponsor) raw-sponsor ""))
  (define raw-sponsor-label (str-trim (val->str (opts-ref opts '(sponsor-label sponsorLabel) ""))))
  (define sponsor-label
    (cond
      [(not (string=? raw-sponsor-label "")) raw-sponsor-label]
      [(and static-mode? (string=? clean-sponsor "")) ""]
      [static-mode? "Support This Project"]
      [else "Sponsor Hosting"]))

  (define (page-href-for-seg slug-cand fallback-id)
    (define seg (safe-record-path-segment slug-cand fallback-id))
    (if static-mode?
        (if is-home?
            (string-append "./p/" seg ".html")
            (string-append "./" seg ".html"))
        (string-append clean-base "/p/" seg)))

  (define (page-href item)
    (page-href-for-seg (record-slug-for item) (or (ctx-rec-id item) "record")))

  (define (talk-href-for-seg slug-cand fallback-id)
    (define seg (safe-record-path-segment slug-cand fallback-id))
    (if static-mode?
        (if is-home?
            (string-append "./p/" seg "/talk.html")
            (string-append "./" seg "/talk.html"))
        (string-append clean-base "/p/" seg "/talk")))

  ;; Build route metadata & initial section buckets
  (define route-meta-by-key (hash))
  (define buckets (hash))
  (define bucket-order '())

  (let ([rcur routes])
    (run-iterative
     (lambda () (pair? rcur))
     (lambda ()
       (let inner ([k 0])
         (when (and (< k 16) (pair? rcur))
           (define r (car rcur))
           (set! rcur (cdr rcur))
           (when (and r (not (route-locked? r)))
             (define rid (route-id r))
             (define key (if rid (str-downcase (str-trim (val->str rid))) ""))
             (when (not (string=? key ""))
               (define rname (or (non-empty-str (route-name r)) (val->str rid)))
               (define rpath (route-path r))
               (define rlayout (route-layout r))
               (unless (hash-has-key? route-meta-by-key key)
                 (set! route-meta-by-key
                       (hash-set route-meta-by-key
                                 key
                                 (hasheq 'layout rlayout 'name rname 'route rpath))))
               (unless (hash-has-key? buckets key)
                 (set! buckets
                       (hash-set buckets
                                 key
                                 (hasheq 'key key 'label rname 'route rpath 'items '())))
                 (set! bucket-order (cons key bucket-order)))))
           (inner (+ k 1)))))))

  (define target (if is-home? #f record))
  (define target-id-str (if target (val->str (ctx-rec-id target)) ""))

  ;; Populate section buckets from things
  (let ([tcur things])
    (run-iterative
     (lambda () (pair? tcur))
     (lambda ()
       (let inner ([k 0])
         (when (and (< k 16) (pair? tcur))
           (define item (car tcur))
           (set! tcur (cdr tcur))
           (when item
             (define raw-room (ctx-rec-room-id item))
             (define rk-raw (if raw-room (str-trim (val->str raw-room)) ""))
             (define rk (if (string=? rk-raw "") "general" (str-downcase rk-raw)))
             (unless (hash-has-key? buckets rk)
               (define meta (hash-ref route-meta-by-key rk #f))
               (define lbl
                 (or (and meta (non-empty-str (hash-ref meta 'name #f)))
                     (and (not (string=? rk-raw "")) rk-raw)
                     "Pages"))
               (define rpath (if meta (hash-ref meta 'route "") ""))
               (set! buckets
                     (hash-set buckets
                               rk
                               (hasheq 'key rk 'label lbl 'route rpath 'items '())))
               (set! bucket-order (cons rk bucket-order)))
             (define item-id-str (val->str (ctx-rec-id item)))
             (define current?
               (and (not is-home?)
                    target
                    (not (string=? target-id-str ""))
                    (string=? target-id-str item-id-str)))
             (define entry
               (hasheq 'id item-id-str
                       'slug (record-slug-for item)
                       'title (record-title-for item)
                       'href (page-href item)
                       'ariaCurrent (if current? "page" #f)))
             (define b (hash-ref buckets rk))
             (set! buckets
                   (hash-set buckets
                             rk
                             (hash-set b 'items (cons entry (hash-ref b 'items))))))
           (inner (+ k 1)))))))

  (define sections
    (let ([keys (safe-reverse bucket-order)]
          [acc '()])
      (run-iterative
       (lambda () (pair? keys))
       (lambda ()
         (let inner ([k 0])
           (when (and (< k 16) (pair? keys))
             (define key (car keys))
             (set! keys (cdr keys))
             (define b (hash-ref buckets key))
             (define items (safe-reverse (hash-ref b 'items)))
             (when (pair? items)
               (set! acc (cons (hash-set b 'items items) acc)))
             (inner (+ k 1))))))
      (safe-reverse acc)))

  (define target-room-key (if target (ctx-rec-room-key target) ""))

  (define primary
    (cons (hasheq 'label "Home"
                  'href home-href
                  'ariaCurrent (if is-home? "page" #f))
          (safe-map
           (lambda (g)
             (define g-items (hash-ref g 'items))
             (define g-key (hash-ref g 'key))
             (hasheq 'label (hash-ref g 'label)
                     'href (if (pair? g-items) (hash-ref (car g-items) 'href) home-href)
                     'ariaCurrent (if (and (not is-home?)
                                           target
                                           (string=? target-room-key g-key))
                                      "page"
                                      #f)))
           (take-up-to sections 6))))

  (define section-meta
    (and (not (string=? target-room-key ""))
         (hash-ref route-meta-by-key target-room-key #f)))
  (define section-name
    (if target
        (or (and section-meta (non-empty-str (hash-ref section-meta 'name #f)))
            (non-empty-str (ctx-rec-room-id target))
            "")
        ""))

  (define home-lead
    (and is-home?
         (let ([cur things] [hit #f])
           (run-iterative
            (lambda () (and (not hit) (pair? cur)))
            (lambda ()
              (let inner ([k 0])
                (when (and (< k 16) (not hit) (pair? cur))
                  (define t (car cur))
                  (set! cur (cdr cur))
                  (when t
                    (define sl (str-downcase (record-slug-for t)))
                    (when (or (string=? sl "home")
                              (string=? sl "overview")
                              (string=? sl "welcome")
                              (string=? sl "index"))
                      (set! hit t)))
                  (inner (+ k 1))))))
           hit)))

  (define raw-body
    (cond
      [target (record-body-prose target)]
      [home-lead (record-body-prose home-lead)]
      [else intro]))

  (define rewrite-mode
    (if static-mode?
        (if is-home? 'home #t)
        #f))

  (define rendered-md
    (if (not (string=? (str-trim raw-body) ""))
        (rewrite-wiki-hrefs (markdown->html raw-body all-things)
                            raw-base
                            all-things
                            rewrite-mode)
        (string-append "<p>"
                       (escape-html-string
                        (if (not (string=? (str-trim intro) ""))
                            intro
                            "Published documentation."))
                       "</p>")))

  (define toc
    (let ([entries (markdown->toc raw-body)]
          [acc '()])
      (safe-for-each
       (lambda (entry)
         (define lvl (car entry))
         (when (and (>= lvl 1) (<= lvl 3))
           (set! acc
                 (cons (hasheq 'level lvl
                               'text (cadr entry)
                               'anchor (caddr entry))
                       acc))))
       entries)
      (safe-reverse acc)))

  (define (rewrite-gallery-src src)
    (if (and static-mode? (not is-home?) (str-prefix? src "./assets/"))
        (string-append "../assets/" (substring src 9))
        src))

  (define gallery-raw
    (collect-screenshots-list
     #:world-id (val->str (opts-ref opts '(world-id worldId) ""))
     #:target-thing (or target home-lead)
     #:things all-things
     #:rooms routes
     #:allow-backdrop-fallback? #f))

  (define gallery-len (safe-length gallery-raw))
  (define gallery
    (let ([cur gallery-raw] [idx 0] [acc '()])
      (run-iterative
       (lambda () (pair? cur))
       (lambda ()
         (let inner ([k 0])
           (when (and (< k 16) (pair? cur))
             (define pair (car cur))
             (set! cur (cdr cur))
             (define n (+ idx 1))
             (define prev-n (if (= idx 0) gallery-len idx))
             (define next-n (if (= n gallery-len) 1 (+ n 1)))
             (define src (rewrite-gallery-src (car pair)))
             (define cap (val->str (cdr pair)))
             (define alt (if (string=? (str-trim cap) "") (string-append "Screenshot " (number->string n)) cap))
             (set! acc
                   (cons (hasheq 'id (string-append "shot-" (number->string n))
                                 'href (string-append "#shot-" (number->string n))
                                 'src src
                                 'alt alt
                                 'caption cap
                                 'hasCaption (not (string=? (str-trim cap) ""))
                                 'prevHref (string-append "#shot-" (number->string prev-n))
                                 'nextHref (string-append "#shot-" (number->string next-n))
                                 'closeHref "#tal-gallery"
                                 'indexLabel (string-append (number->string n) " / " (number->string gallery-len))
                                 'hasNav (> gallery-len 1))
                         acc))
             (set! idx (+ idx 1))
             (inner (+ k 1))))))
      (safe-reverse acc)))

  (define backlinks-map (compute-backlinks all-things))
  (define inbound (if target (lookup-backlinks-for backlinks-map (ctx-rec-id target)) '()))
  (define backlinks
    (safe-map
     (lambda (ref)
       (define r-id (flex-ref ref 'id #f))
       (define r-slug (or (non-empty-str (flex-ref ref 'slug #f)) (val->str r-id)))
       (define r-title
         (or (non-empty-str (flex-ref ref 'title #f))
             (non-empty-str (flex-ref ref 'name #f))
             (non-empty-str r-id)
             "Page"))
       (hasheq 'title r-title
               'href (page-href-for-seg r-slug (or r-id "record"))))
     inbound))

  (define cards
    (safe-map
     (lambda (item)
       (define prose (record-card-prose item))
       (define item-title (record-title-for item))
       (hasheq 'title item-title
               'titleLower (str-downcase item-title)
               'roomId (ctx-rec-room-key item)
               'href (page-href item)
               'excerpt (if (string=? prose "") "" (markdown->excerpt prose 150))))
     things))

  (define sliced-revs (slice-last-n revisions 12))
  (define formatted-revisions
    (let ([cur sliced-revs] [idx 0] [acc '()])
      (run-iterative
       (lambda () (pair? cur))
       (lambda ()
         (let inner ([k 0])
           (when (and (< k 16) (pair? cur))
             (define rev (car cur))
             (set! cur (cdr cur))
             (define ver-val (or (and (hash? rev) (flex-ref rev 'version #f)) (+ idx 1)))
             (define summary-val
               (or (and (hash? rev) (non-empty-str (flex-ref rev 'summary #f)))
                   (and (hash? rev) (non-empty-str (flex-ref rev 'reason #f)))
                   "Updated revision"))
             (define ts-val
               (let ([ts (and (hash? rev) (flex-ref rev 'timestamp #f))])
                 (if ts (val->str ts) "")))
             (set! acc
                   (cons (hasheq 'versionLabel (string-append "v" (val->str ver-val))
                                 'summary summary-val
                                 'timestamp ts-val)
                         acc))
             (set! idx (+ idx 1))
             (inner (+ k 1))))))
      acc))

  (define rev-len (safe-length revisions))
  (define current-rev-num
    (if (> rev-len 0)
        (let ([last-rev (let ([cur revisions])
                          (run-iterative
                           (lambda () (and (pair? cur) (pair? (cdr cur))))
                           (lambda ()
                             (let inner ([k 0])
                               (when (and (< k 32) (pair? cur) (pair? (cdr cur)))
                                 (set! cur (cdr cur))
                                 (inner (+ k 1))))))
                          (car cur))])
          (or (and (hash? last-rev) (flex-ref last-rev 'version #f)) rev-len))
        (max 1 site-version)))

  (define home-meta
    (and is-home?
         (or (hash-ref route-meta-by-key "home" #f)
             (let loop-hm ([ps (hash-map route-meta-by-key cons)])
               (cond
                 [(null? ps) #f]
                 [(string=? (str-trim (val->str (hash-ref (cdar ps) 'route ""))) "/")
                  (cdar ps)]
                 [else (loop-hm (cdr ps))])))))

  (define layout-name
    (or (and section-meta (non-empty-str (hash-ref section-meta 'layout #f)))
        (and home-meta (non-empty-str (hash-ref home-meta 'layout #f)))
        (if is-home? "landing" "sidebar-toc")))

  (define target-kind-sym
    (if (not target)
        #f
        (let ([raw (cond
                     [(thing-inst? target) (thing-inst-kind target)]
                     [(hash? target) (flex-ref target 'kind #f)]
                     [else #f])])
          (cond
            [(symbol? raw) (normalize-id (symbol->string raw))]
            [(string? raw) (normalize-id raw)]
            [else #f]))))

  (define talk-notes-raw
    (if target
        (thing-talk-notes all-things target (if (world-spec? spec) spec #f))
        '()))

  (define talkable?
    (and (not is-home?)
         target
         (or (and (world-spec? spec)
                  target-kind-sym
                  (world-kind-talkable? spec target-kind-sym))
             (and (hash? target)
                  (let ([tk (opts-ref target '(talkable talkable?) 'missing)])
                    (eq? tk #t)))
             (pair? talk-notes-raw))))

  (define talk-count (if talkable? (safe-length talk-notes-raw) 0))
  (define talk-href
    (if talkable?
        (talk-href-for-seg (record-slug-for target) (or (ctx-rec-id target) "record"))
        ""))
  (define talk-label
    (cond
      [(not talkable?) ""]
      [(= talk-count 0) "Talk"]
      [else (string-append "Talk (" (number->string talk-count) ")")]))

  (define talk-notes-formatted
    (if (and talkable? (pair? talk-notes-raw))
        (safe-map
         (lambda (note)
           (define nprops (ctx-rec-props note))
           (define author
             (or (non-empty-str (flex-ref nprops 'author #f))
                 (and (hash? note) (non-empty-str (flex-ref note 'author #f)))
                 "Anonymous"))
           (define created-at
             (or (non-empty-str (flex-ref nprops 'created-at #f))
                 (non-empty-str (flex-ref nprops 'createdAt #f))
                 (and (hash? note) (non-empty-str (flex-ref note 'created-at #f)))
                 (and (hash? note) (non-empty-str (flex-ref note 'createdAt #f)))
                 ""))
           (define nbody (record-body-prose note))
           (define nbody-html
             (if (string=? (str-trim nbody) "")
                 ""
                 (rewrite-wiki-hrefs (markdown->html nbody all-things)
                                     raw-base
                                     all-things
                                     rewrite-mode)))
           (hasheq 'id (val->str (ctx-rec-id note))
                   'author author
                   'createdAt created-at
                   'body nbody
                   'bodyHtml nbody-html))
         talk-notes-raw)
        '()))

  (define doc-title
    (if is-home?
        title
        (string-append (record-title-for target) " \u2014 " title)))
  (define page-title
    (if is-home?
        title
        (record-title-for target)))

  (define sign-in-href
    (if (and (not static-mode?) (not (string=? site-param "")))
        (string-append "/?site=" (encode-uri-component site-param) "&mode=wizard")
        ""))

  (hasheq
   'layoutName layout-name
   'slotOverrides slot-overrides
   'layoutBindings layout-bindings
   'context
   (hasheq
    'site (hasheq 'title title
                  'subtitle subtitle
                  'footerNote (if (not (string=? updated-at ""))
                                  (string-append "Updated " updated-at)
                                  (if static-mode? "Static offline edition" "Public documentation"))
                  'hideAudio (not show-audio?)
                  'homeHref home-href)
    'nav (hasheq 'primary primary
                 'sections sections)
    'page (hasheq 'docTitle doc-title
                  'title page-title
                  'sectionName section-name
                  'bodyHtml rendered-md
                  'versionLabel (string-append "v" (val->str current-rev-num))
                  'updatedLabel (if (not (string=? updated-at ""))
                                    (string-append "Updated " updated-at)
                                    "")
                  'showSearch (and interactive? (or is-home? (pair? sections)))
                  'hasCards (and is-home? (pair? cards))
                  'cards cards
                  'hasBacklinks (and (not is-home?) (pair? backlinks))
                  'backlinks backlinks
                  'hasToc (pair? toc)
                  'toc toc
                  'hasGallery (pair? gallery)
                  'gallery gallery
                  'hasRevisions (and (not is-home?) (pair? formatted-revisions))
                  'revisionCount (safe-length formatted-revisions)
                  'revisions formatted-revisions
                  'talkable (if talkable? #t #f)
                  'talkHref talk-href
                  'talkCount talk-count
                  'talkLabel talk-label
                  'hasTalkNotes (if (and talkable? (> talk-count 0)) #t #f)
                  'talkNotes talk-notes-formatted)
    'xfa (hasheq 'signIn sign-in-href
                 'edit ""
                 'sponsor clean-sponsor
                 'sponsorLabel sponsor-label))))
