#lang racket/base

;; Portable generic Zope TAL/METAL page renderer and template registry helpers.
;; Strictly #lang racket/base for identical native Racket CS and RacketScript execution.

(require "strings.rkt"
         "tal-builtins.rkt"
         "tal-html-parse.rkt"
         "tal-metal.rkt")

(provide render-tal-page
         merge-tal-templates
         resolve-pack-templates)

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

(define (normalize-template-key raw-key)
  (cond
    [(string? raw-key) (str-trim raw-key)]
    [(symbol? raw-key) (str-trim (symbol->string raw-key))]
    [else ""]))

(define (merge-tal-templates base-templates override-templates)
  (define acc (hash))
  (when (hash? base-templates)
    (safe-for-each
     (lambda (kv)
       (define k (normalize-template-key (car kv)))
       (unless (string=? k "")
         (set! acc (hash-set acc k (cdr kv)))))
     (hash-map base-templates cons)))
  (when (hash? override-templates)
    (safe-for-each
     (lambda (kv)
       (define k (normalize-template-key (car kv)))
       (unless (string=? k "")
         (set! acc (hash-set acc k (cdr kv)))))
     (hash-map override-templates cons)))
  acc)

(define (resolve-pack-templates pack-name [pack-registry (hash)])
  (define norm
    (str-downcase
     (cond
       [(string? pack-name) (str-trim pack-name)]
       [(symbol? pack-name) (str-trim (symbol->string pack-name))]
       [else ""])))
  (cond
    [(or (string=? norm "")
         (string=? norm "builtin")
         (string=? norm "default"))
     builtin-tal-templates]
    [(and (hash? pack-registry) (hash-has-key? pack-registry norm))
     (hash-ref pack-registry norm)]
    [(and (hash? pack-registry) (hash-has-key? pack-registry (string->symbol norm)))
     (hash-ref pack-registry (string->symbol norm))]
    [else #f]))

(define (lookup-template-sxml templates-sxml raw-name)
  (define name-str (normalize-template-key raw-name))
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

(define (normalize-tal-context context inline-css)
  (define base-ctx (to-imm-equal-hash context))
  (cond
    [(not (string? inline-css)) base-ctx]
    [else
     (define-values (has-site? raw-site) (lookup-flex-opt base-ctx 'site "site"))
     (define site-h (if (and has-site? (hash? raw-site)) (to-imm-equal-hash raw-site) (hash)))
     (define-values (has-css? existing-css) (lookup-flex-opt site-h 'inlineCss "inlineCss"))
     (define next-site
       (if (or (not has-css?) (not existing-css))
           (hash-set (hash-remove site-h "inlineCss") 'inlineCss inline-css)
           site-h))
     (hash-set (hash-remove base-ctx "site") 'site next-site)]))

(define (ensure-doctype html)
  (if (str-prefix? (str-downcase (str-trim html)) "<!doctype")
      html
      (string-append "<!DOCTYPE html>\n" html)))

(define (render-tal-page template-name
                         [context (hash)]
                         #:templates-sxml [templates-sxml builtin-tal-templates]
                         #:slot-overrides [slot-overrides (hash)]
                         #:inline-css [inline-css #f]
                         #:allow-scripts? [allow-scripts? #f])
  (define tmpl-sxml (lookup-template-sxml templates-sxml template-name))
  (unless tmpl-sxml
    (raise-argument-error 'render-tal-page
                          "known template name"
                          template-name))
  (define norm-ctx (normalize-tal-context context inline-css))
  (define rendered
    (render-tal-metal-sxml tmpl-sxml
                           norm-ctx
                           #:templates-sxml templates-sxml
                           #:slot-overrides slot-overrides
                           #:allow-scripts? allow-scripts?))
  (ensure-doctype (sxml->html-string rendered)))
