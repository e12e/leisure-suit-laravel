#lang racket/base

;; Portable NextStar For Workgroups 3.11 Shop TAL/METAL renderer.
;; Strictly #lang racket/base for identical native Racket CS and RacketScript execution.

(require "../../core/tal-render.rkt"
         "templates.rkt")

(provide render-shop-tal-page)

(define (render-shop-tal-page template-name
                              [context (hash)]
                              #:templates-sxml [templates-sxml shop-tal-templates]
                              #:slot-overrides [slot-overrides (hash)]
                              #:inline-css [inline-css shop-inline-css]
                              #:allow-scripts? [allow-scripts? #f])
  (with-handlers ([exn:fail:contract?
                   (lambda (e)
                     (if (regexp-match? #rx"^render-tal-page:" (exn-message e))
                         (raise-argument-error 'render-shop-tal-page
                                               "known shop template name"
                                               template-name)
                         (raise e)))])
    (render-tal-page template-name
                     context
                     #:templates-sxml templates-sxml
                     #:slot-overrides slot-overrides
                     #:inline-css inline-css
                     #:allow-scripts? allow-scripts?)))
