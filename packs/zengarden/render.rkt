#lang racket/base

;; Portable CSS Zen Garden HTML5 page renderer (ADR 0035).
;; Strictly #lang racket/base for identical native Racket CS and RacketScript execution.

(require "../../core/format.rkt"
         "../../core/strings.rkt"
         "../../core/tal-html-parse.rkt"
         "../../core/tal-metal.rkt"
         "../../core/world.rkt"
         "templates.rkt")

(provide render-zengarden-page)

;; ---------------------------------------------------------------------------
;; Small Portable Helpers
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

(define (flex-ref h sym [default #f])
  (cond
    [(not (hash? h)) default]
    [(hash-has-key? h sym) (hash-ref h sym)]
    [else
     (define k (symbol->string sym))
     (if (hash-has-key? h k) (hash-ref h k) default)]))

(define (published-thing? t)
  (define props (thing-inst-properties t))
  (define pub (flex-ref props 'published #t))
  (not (or (eq? pub #f)
           (equal? pub "false")
           (equal? pub "no")
           (equal? pub 0))))

(define (thing-slug t)
  (define props (thing-inst-properties t))
  (define raw
    (or (non-empty-str (flex-ref props 'slug #f))
        (non-empty-str (flex-ref props 'title #f))
        (non-empty-str (thing-inst-name t))
        (val->str (thing-inst-id t))))
  (safe-record-path-segment raw (val->str (thing-inst-id t))))

(define (thing-title t)
  (define props (thing-inst-properties t))
  (or (non-empty-str (flex-ref props 'title #f))
      (non-empty-str (thing-inst-name t))
      (val->str (thing-inst-id t))))

(define (thing-body-markdown t)
  (define props (thing-inst-properties t))
  (or (non-empty-str (flex-ref props 'body #f))
      (non-empty-str (flex-ref props 'content #f))
      (non-empty-str (thing-inst-description t))
      ""))

(define (thing-meta t)
  (define props (thing-inst-properties t))
  (define date-str
    (or (non-empty-str (flex-ref props 'date #f))
        (non-empty-str (flex-ref props 'published-at #f))
        (non-empty-str (flex-ref props 'publishedAt #f))))
  (define author-str (non-empty-str (flex-ref props 'author #f)))
  (cond
    [(and author-str date-str) (string-append author-str " · " date-str)]
    [author-str author-str]
    [date-str date-str]
    [else ""]))

(define (normalize-attribution attr)
  (define h (if (hash? attr) attr (hash)))
  (define license
    (or (non-empty-str (flex-ref h 'license #f))
        "CC BY-NC-SA 4.0"))
  (define notice
    (or (non-empty-str (flex-ref h 'commercialNotice #f))
        (non-empty-str (flex-ref h 'commercial-notice #f))
        (if (str-contains? (str-downcase license) "apache-2.0")
            "Original Apache-2.0 stylesheet."
            "Verify original theme license and graphics copyright before commercial use.")))
  (hasheq 'design (or (non-empty-str (flex-ref h 'design #f)) "CSS Zen Garden")
          'author (or (non-empty-str (flex-ref h 'author #f)) "Original Author")
          'sourceUrl (or (non-empty-str (flex-ref h 'sourceUrl #f))
                         (non-empty-str (flex-ref h 'source-url #f))
                         "https://csszengarden.com/")
          'license license
          'commercialNotice notice))

(define (build-post-view t all-things idx [page-prefix "./"])
  (define sl (thing-slug t))
  (define body-md (thing-body-markdown t))
  (define body-html (markdown->html body-md all-things))
  (define href (string-append page-prefix sl ".html"))
  (define dom-id (if (= idx 0) "zen-explanation" (string-append "zen-post-" sl)))
  (hasheq 'slug sl
          'title (thing-title t)
          'meta (thing-meta t)
          'href href
          'domId dom-id
          'cssClass (if (= idx 0) "explanation zen-entry" "zen-entry")
          'bodyHtml body-html))

(define (ensure-doctype html)
  (if (str-prefix? (str-downcase (str-trim html)) "<!doctype")
      html
      (string-append "<!doctype html>\n" html)))

;; ---------------------------------------------------------------------------
;; Public Renderer
;; ---------------------------------------------------------------------------

(define (render-zengarden-page spec
                               state
                               #:css-href [css-href "./style.css"]
                               #:inline-css [inline-css #f]
                               #:attribution [attr #f]
                               #:active-slug [slug #f]
                               #:page-prefix [page-prefix "./"]
                               #:home-href [home-href "./index.html"])
  (define site-title
    (or (and (world-spec? spec) (non-empty-str (world-spec-title spec)))
        "CSS Zen Garden"))
  (define site-subtitle
    (or (and (world-spec? spec) (non-empty-str (world-spec-subtitle spec)))
        "Semantic HTML5 styled with CSS"))
  (define site-intro
    (or (and (world-spec? spec) (non-empty-str (world-spec-intro spec)))
        "Pure semantic HTML5 and CSS with zero client JavaScript."))

  (define all-things
    (if (world-state? state) (world-things-list state) '()))
  (define pub-things
    (safe-filter published-thing? all-things))

  (define target-slug
    (let ([s (non-empty-str slug)])
      (and s (str-downcase s))))

  (define visible-things
    (if target-slug
        (let ([hits (safe-filter
                     (lambda (t) (string=? (str-downcase (thing-slug t)) target-slug))
                     pub-things)])
          (if (null? hits) pub-things hits))
        pub-things))

  (define posts
    (let loop ([rest visible-things] [i 0] [acc '()])
      (if (null? rest)
          (safe-reverse acc)
          (loop (cdr rest)
                (+ i 1)
                (cons (build-post-view (car rest) all-things i page-prefix) acc)))))

  (define nav-posts
    (safe-map
     (lambda (t)
       (define sl (thing-slug t))
       (define current? (and target-slug (string=? (str-downcase sl) target-slug)))
       (hasheq 'title (thing-title t)
               'meta (thing-meta t)
               'href (string-append page-prefix sl ".html")
               'ariaCurrent (if current? "page" #f)))
     pub-things))

  (define active-title
    (if (and target-slug (= (safe-length posts) 1))
        (string-append (flex-ref (car posts) 'title site-title) " — " site-title)
        site-title))

  (define norm-attr (normalize-attribution attr))
  (define norm-css-href (non-empty-str css-href))
  (define norm-inline-css (non-empty-str inline-css))

  (define context
    (hasheq 'site (hasheq 'title site-title
                          'subtitle site-subtitle
                          'summary site-intro
                          'preambleTitle "About"
                          'preambleHtml #f
                          'preamble #f
                          'postsHeading "Entries")
            'page (hasheq 'title active-title
                          'description site-intro
                          'cssHref norm-css-href
                          'inlineCss norm-inline-css
                          'posts posts
                          'emptyMessage (if (null? posts)
                                            "No published entries are available."
                                            #f)
                          'navPosts nav-posts
                          'archives (list (hasheq 'label "All Entries"
                                                  'href home-href))
                          'resources (list (hasheq 'label "CSS Zen Garden"
                                                   'href "https://csszengarden.com/")
                                           (hasheq 'label "Theme Source"
                                                   'href (flex-ref norm-attr 'sourceUrl "https://csszengarden.com/"))))
            'attribution norm-attr))

  (define rendered
    (render-tal-metal-sxml zengarden-sxml
                           context
                           #:templates-sxml zengarden-tal-templates
                           #:allow-scripts? #f))
  (ensure-doctype (sxml->html-string rendered)))
