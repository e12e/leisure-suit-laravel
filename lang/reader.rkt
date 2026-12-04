#lang racket/base

(require syntax/strip-context
         "lexer.rkt"
         "grammar.rkt")

(provide (rename-out [lsl-read read]
                     [lsl-read-syntax read-syntax]))

(define (lsl-read [in (current-input-port)])
  (syntax->datum (lsl-read-syntax #f in)))

(define (lsl-read-syntax [src #f] [in (current-input-port)])
  (port-count-lines! in)
  (define (next-token) (lsl-lexer in))
  (define parse-tree
    (if src
        (parse src next-token)
        (parse next-token)))
  (strip-context
   #`(module lsl-world lsl/lang/expander
       #,parse-tree)))
