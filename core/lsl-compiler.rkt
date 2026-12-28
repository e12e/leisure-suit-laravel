#lang racket/base

;; Portable Runtime #lang lsl Lexer, Parser & IR Compiler.
;; Thin backward-compatible facade over core/compiler/{lexer,ast,rules,emit}.rkt.
;; Strictly #lang racket/base so both Racket CS and RacketScript execute it cleanly.

(require "compiler/lexer.rkt"
         "compiler/ast.rkt"
         "compiler/emit.rkt")

(provide
 (struct-out lsl-compile-error)
 (struct-out lsl-compile-result)
 (struct-out lsl-format-result)
 tokenize-lsl-source
 format-lsl-source
 compile-lsl-source)
