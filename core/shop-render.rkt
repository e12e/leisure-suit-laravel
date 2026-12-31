#lang racket/base

;; Portable NextStar For Workgroups 3.11 Shop TAL/METAL renderer.
;; Strictly #lang racket/base for identical native Racket CS and RacketScript execution.

(require "strings.rkt"
         "tal-builtins.rkt"
         "tal-html-parse.rkt"
         "tal-metal.rkt")

(provide render-shop-tal-page)

(define (to-imm-equal-hash h)
  (cond
    [(not (hash? h)) (hash)]
    [else
     (define acc (hash))
     (safe-for-each
      (lambda (kv)
        (set! acc (hash-set acc (car kv) (cdr kv))))
      (hash-map h cons))
     acc]))

(define (lookup-template-sxml templates-sxml raw-name)
  (define name-str
    (cond
      [(string? raw-name) (str-trim raw-name)]
      [(symbol? raw-name) (str-trim (symbol->string raw-name))]
      [else ""]))
  (cond
    [(or (string=? name-str "") (not (hash? templates-sxml))) #f]
    [(hash-has-key? templates-sxml name-str)
     (hash-ref templates-sxml name-str)]
    [(hash-has-key? templates-sxml (string->symbol name-str))
     (hash-ref templates-sxml (string->symbol name-str))]
    [(not (and (>= (string-length name-str) 5)
               (string=? (str-downcase (substring name-str (- (string-length name-str) 5)))
                         ".html")))
     (define with-ext (string-append name-str ".html"))
     (cond
       [(hash-has-key? templates-sxml with-ext)
        (hash-ref templates-sxml with-ext)]
       [(hash-has-key? templates-sxml (string->symbol with-ext))
        (hash-ref templates-sxml (string->symbol with-ext))]
       [else #f])]
    [else #f]))

(define (lookup-flex-opt h sym key-str)
  (cond
    [(not (hash? h)) (values #f #f)]
    [(hash-has-key? h key-str) (values #t (hash-ref h key-str))]
    [(hash-has-key? h sym) (values #t (hash-ref h sym))]
    [else (values #f #f)]))

(define (normalize-shop-context context inline-css)
  (define base-ctx (to-imm-equal-hash context))
  (define-values (has-site? raw-site) (lookup-flex-opt base-ctx 'site "site"))
  (define site-h (if (and has-site? (hash? raw-site)) (to-imm-equal-hash raw-site) (hash)))
  (define-values (has-css? existing-css) (lookup-flex-opt site-h 'inlineCss "inlineCss"))
  (define next-site
    (if (and (string? inline-css)
             (or (not has-css?) (not existing-css)))
        (hash-set (hash-remove site-h "inlineCss") 'inlineCss inline-css)
        site-h))
  (hash-set (hash-remove base-ctx "site") 'site next-site))

(define (ensure-doctype html)
  (if (str-prefix? (str-downcase (str-trim html)) "<!doctype")
      html
      (string-append "<!DOCTYPE html>\n" html)))

(define (render-shop-tal-page template-name
                              [context (hash)]
                              #:templates-sxml [templates-sxml shop-tal-templates]
                              #:slot-overrides [slot-overrides (hash)]
                              #:inline-css [inline-css shop-inline-css]
                              #:allow-scripts? [allow-scripts? #f])
  (define tmpl-sxml (lookup-template-sxml templates-sxml template-name))
  (unless tmpl-sxml
    (raise-argument-error 'render-shop-tal-page
                          "known shop template name"
                          template-name))
  (define norm-ctx (normalize-shop-context context inline-css))
  (define rendered
    (render-tal-metal-sxml tmpl-sxml
                           norm-ctx
                           #:templates-sxml templates-sxml
                           #:slot-overrides slot-overrides
                           #:allow-scripts? allow-scripts?))
  (ensure-doctype (sxml->html-string rendered)))
