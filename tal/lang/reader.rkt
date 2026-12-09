#lang racket/base

;; Reader entry point for #lang lsl/tal (delegating to lang/tal.rkt's reader submodule).

(require (submod lsl/lang/tal reader))

(provide read
         read-syntax)
