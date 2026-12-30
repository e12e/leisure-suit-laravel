#lang racket/base

;; Poster close-up registry check for Lefty's CRUD Bar.
;;
;; Verifies all authored/raster-matched WebP poster close-ups under
;; adapters/browser/web/assets/posters/ are present and non-empty.

(require racket/list
         racket/path
         racket/runtime-path
         racket/string)

(define-runtime-path script-dir ".")

(define posters-dir
  (simple-form-path (build-path script-dir 'up "adapters" "browser" "web" "assets" "posters")))

(define PROTECTED-POSTERS
  '("powerbuilder-sign.webp"
    "powerbuilder-sign-back.webp"
    "os2-warp-ad.webp"
    "thinking-machines-1.webp"
    "thinking-machines-2.webp"
    "thinking-machines-3.webp"
    "lotus-notes-ad.webp"
    "os2-neon-billboard.webp"
    "flopperus-sign.webp"
    "flopperus-sign-noir.webp"))

(define missing
  (for/list ([name (in-list PROTECTED-POSTERS)]
             #:when (let ([p (build-path posters-dir name)])
                      (or (not (file-exists? p)) (<= (file-size p) 0))))
    name))

(cond
  [(pair? missing)
   (eprintf "missing poster(s): ~a\n" (string-join missing ", "))
   (exit 1)]
  [else
   (printf "[ok] verified ~a raster poster asset(s) preserved\n" (length PROTECTED-POSTERS))])
