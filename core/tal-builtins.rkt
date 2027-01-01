#lang racket/base

;; Built-in Zope TAL/METAL templates compiled to pure SXML literals at compile time.
;; Zero runtime dependency on html-parsing, racket/file, or filesystem paths.

(require "../lang/tal.rkt")

(provide corporate-shell-sxml
         corporate-page-sxml
         wiki-handbook-sxml
         builtin-tal-templates)

(define-tal-template corporate-shell-sxml
  "../adapters/browser/web/templates/corporate-shell.html")

(define-tal-template corporate-page-sxml
  "../adapters/browser/web/templates/corporate-page.html")

(define-tal-template wiki-handbook-sxml
  "../adapters/browser/web/templates/wiki-handbook.html")

(define builtin-tal-templates
  (hash "corporate-shell.html" corporate-shell-sxml
        "corporate-page.html"  corporate-page-sxml
        "wiki-handbook.html"   wiki-handbook-sxml))
