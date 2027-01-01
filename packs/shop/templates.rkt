#lang racket/base

;; NextStar For Workgroups 3.11 Shop TAL/METAL templates and CSS compiled to
;; pure SXML/string literals at compile time.
;; Strictly #lang racket/base for identical native Racket CS and RacketScript execution.

(require "../../lang/tal.rkt")

(provide shop-shell-sxml
         shop-catalog-sxml
         shop-product-sxml
         shop-order-sxml
         shop-wishlist-sxml
         shop-account-sxml
         shop-architecture-sxml
         shop-tal-templates
         shop-inline-css)

(define-tal-template shop-shell-sxml
  "templates/shell.html")

(define-tal-template shop-catalog-sxml
  "templates/catalog.html")

(define-tal-template shop-product-sxml
  "templates/product.html")

(define-tal-template shop-order-sxml
  "templates/order.html")

(define-tal-template shop-wishlist-sxml
  "templates/wishlist.html")

(define-tal-template shop-account-sxml
  "templates/account.html")

(define-tal-template shop-architecture-sxml
  "templates/architecture.html")

(define shop-tal-templates
  (hash "shell.html"        shop-shell-sxml
        "catalog.html"      shop-catalog-sxml
        "product.html"      shop-product-sxml
        "order.html"        shop-order-sxml
        "wishlist.html"     shop-wishlist-sxml
        "account.html"      shop-account-sxml
        "architecture.html" shop-architecture-sxml))

(define-css-literal shop-inline-css
  "styles/workgroups.css")
