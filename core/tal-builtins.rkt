#lang racket/base

;; Built-in Zope TAL/METAL templates compiled to pure SXML literals at compile time.
;; Zero runtime dependency on html-parsing, racket/file, or filesystem paths.

(require "../lang/tal.rkt")

(provide corporate-shell-sxml
         corporate-page-sxml
         wiki-handbook-sxml
         builtin-tal-templates
         shop-shell-sxml
         shop-catalog-sxml
         shop-product-sxml
         shop-order-sxml
         shop-wishlist-sxml
         shop-account-sxml
         shop-architecture-sxml
         shop-tal-templates
         shop-inline-css)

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

(define-tal-template shop-shell-sxml
  "../adapters/browser/web/templates/shop/shell.html")

(define-tal-template shop-catalog-sxml
  "../adapters/browser/web/templates/shop/catalog.html")

(define-tal-template shop-product-sxml
  "../adapters/browser/web/templates/shop/product.html")

(define-tal-template shop-order-sxml
  "../adapters/browser/web/templates/shop/order.html")

(define-tal-template shop-wishlist-sxml
  "../adapters/browser/web/templates/shop/wishlist.html")

(define-tal-template shop-account-sxml
  "../adapters/browser/web/templates/shop/account.html")

(define-tal-template shop-architecture-sxml
  "../adapters/browser/web/templates/shop/architecture.html")

(define shop-tal-templates
  (hash "shell.html"        shop-shell-sxml
        "catalog.html"      shop-catalog-sxml
        "product.html"      shop-product-sxml
        "order.html"        shop-order-sxml
        "wishlist.html"     shop-wishlist-sxml
        "account.html"      shop-account-sxml
        "architecture.html" shop-architecture-sxml))

(define-css-literal shop-inline-css
  "../adapters/browser/web/styles/workgroups.css")
