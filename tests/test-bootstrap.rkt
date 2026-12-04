#lang racket/base

(require rackunit)

(test-case "lsl collection resolves and core repository docs exist"
  (define root (collection-path "lsl"))
  (check-true (directory-exists? root))
  (check-true (file-exists? (build-path root "README.md")))
  (check-true (file-exists? (build-path root "PLAN.md")))
  (check-true (file-exists? (build-path root "NOTICE")))
  (check-true (file-exists? (build-path root "LICENSE"))))
