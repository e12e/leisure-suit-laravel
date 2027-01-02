#lang racket/base

;; Semantic CSS Zen Garden HTML5 TAL/METAL template compiled to a pure SXML
;; literal at compile time (ADR 0035).
;; Strictly #lang racket/base for identical native Racket CS and RacketScript execution.

(require "../../lang/tal.rkt")

(provide zengarden-sxml
         zengarden-tal-templates)

(define-tal-template zengarden-sxml
  "templates/zengarden.html")

(define zengarden-tal-templates
  (hash "zengarden.html" zengarden-sxml))
