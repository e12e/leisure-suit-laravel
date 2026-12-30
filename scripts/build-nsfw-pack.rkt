#lang racket/base

;; Deterministic offline 1,024-SKU Shop pack builder for Leisure Suit Laravel.
;;
;; Reads the mirrored 1M-SKU SQLite database and local WebP images from a sibling
;; `open-letter-web-devs` checkout, selects 1,024 representative real SKUs
;; (always including `canvas-zipper-tool-bag`, stratified across categories so
;; every major collection is represented), encodes deduplicated crisp 96x96 WebP
;; thumbnails into `adapters/browser/web/assets/nsfw/img/<key>.webp`, and writes
;; `adapters/browser/web/assets/nsfw/catalog-pack.json`.
;;
;; Usage:
;;   racket scripts/build-nsfw-pack.rkt [--db <nsfw.db>] [--images-dir <dir>] [--count 1024]

(require db
         file/sha1
         json
         racket/cmdline
         racket/file
         racket/list
         racket/path
         racket/port
         racket/runtime-path
         racket/set
         racket/string
         racket/system)

(define-runtime-path scripts-dir ".")

(define (money->string cents)
  (define neg? (< cents 0))
  (define abs-c (abs cents))
  (define dollars (quotient abs-c 100))
  (define rem (remainder abs-c 100))
  (define rem-s (if (< rem 10)
                    (string-append "0" (number->string rem))
                    (number->string rem)))
  (string-append (if neg? "-$" "$") (number->string dollars) "." rem-s))

(define (image-url->key url)
  (define digest (bytes->hex-string (sha256-bytes (string->bytes/utf-8 url))))
  (string-append (substring digest 0 32) ".webp"))

(define (truncate-clean s max-len)
  (define trimmed
    (string-trim (regexp-replace* #px"\\s+" (if (string? s) s "") " ")))
  (cond
    [(<= (string-length trimmed) max-len) trimmed]
    [else
     (string-append (string-trim (substring trimmed 0 (- max-len 1))) "\u2026")]))

(define (clean-ascii-slug? s)
  (and (string? s)
       (> (string-length s) 0)
       (<= (string-length s) 120)
       (regexp-match? #px"^[A-Za-z0-9._-]+$" s)))

(define (encode-96px-webp! src-256 dst-96 cwebp-exe)
  (cond
    [(and (file-exists? dst-96) (> (file-size dst-96) 0)) #t]
    [cwebp-exe
     (define part (string-append dst-96 ".part"))
     (define-values (proc stdout stdin stderr)
       (subprocess #f #f #f cwebp-exe "-quiet" "-q" "74" "-resize" "96" "96" src-256 "-o" part))
     (close-output-port stdin)
     (define t1 (thread (lambda () (port->bytes stdout))))
     (define t2 (thread (lambda () (port->bytes stderr))))
     (subprocess-wait proc)
     (thread-wait t1)
     (thread-wait t2)
     (close-input-port stdout)
     (close-input-port stderr)
     (cond
       [(and (= (subprocess-status proc) 0) (file-exists? part) (> (file-size part) 0))
        (rename-file-or-directory part dst-96 #t)
        #t]
       [else
        (when (file-exists? part) (delete-file part))
        #f])]
    [else #f]))

(define (select-stratified-rows conn target-count)
  ;; Grab up to 24 clean SKUs per category (first rows from each category ordered by name)
  ;; plus `canvas-zipper-tool-bag` if present, then interleave round-robin across
  ;; categories until we hit `target-count`.
  (define hero-rows
    (query-rows conn
                "SELECT p.slug, p.name, p.description, p.cents, cat.name, sub.name, p.image
                 FROM products p
                 JOIN subcategories sub ON sub.slug = p.subcategory_slug
                 JOIN subcollections sc ON sc.id = sub.subcollection_id
                 JOIN categories cat ON cat.slug = sc.category_slug
                 WHERE p.slug = 'canvas-zipper-tool-bag'
                 LIMIT 1"))
  (define cat-rows
    (query-rows conn
                "SELECT slug, name FROM categories ORDER BY name"))
  (define buckets '())
  (define stmt
    (prepare conn
             "SELECT p.slug, p.name, p.description, p.cents, ?, sub.name, p.image
              FROM products p
              JOIN subcategories sub ON sub.slug = p.subcategory_slug
              JOIN subcollections sc ON sc.id = sub.subcollection_id
              WHERE sc.category_slug = ?
              ORDER BY p.slug
              LIMIT 16"))
  (for ([cr (in-list cat-rows)])
    (define cslug (vector-ref cr 0))
    (define cname (vector-ref cr 1))
    (define rows
      (filter (lambda (r)
                (and (clean-ascii-slug? (vector-ref r 0))
                     (string? (vector-ref r 6))
                     (string-prefix? (vector-ref r 6) "http")))
              (query-rows conn stmt cname cslug)))
    (when (pair? rows)
      (set! buckets (cons rows buckets))))
  (set! buckets (reverse buckets))

  (define seen (mutable-set))
  (define picked-rev '())
  (for ([r (in-list hero-rows)])
    (define s (vector-ref r 0))
    (unless (set-member? seen s)
      (set-add! seen s)
      (set! picked-rev (cons r picked-rev))))

  ;; Round-robin pick across all categories so 1,024 SKUs span ~500+ categories
  ;; and reuse a compact set of unique product images.
  (let loop ([round-idx 0])
    (when (< (length picked-rev) target-count)
      (define added-this-round 0)
      (for ([b (in-list buckets)]
            #:break (>= (length picked-rev) target-count))
        (when (< round-idx (length b))
          (define r (list-ref b round-idx))
          (define s (vector-ref r 0))
          (unless (set-member? seen s)
            (set-add! seen s)
            (set! picked-rev (cons r picked-rev))
            (set! added-this-round (+ added-this-round 1)))))
      (when (> added-this-round 0)
        (loop (+ round-idx 1)))))
  (reverse picked-rev))

(module+ main
  (define repo-root (simple-form-path (build-path scripts-dir 'up)))
  (define default-fork (simple-form-path (build-path repo-root 'up "open-letter-web-devs")))
  (define db-path (path->string (build-path default-fork "data" "nsfw.db")))
  (define images-dir (path->string (build-path default-fork "data" "nsfw-images")))
  (define target-count 1024)
  (define out-dir (path->string (build-path repo-root "adapters" "browser" "web" "assets" "nsfw")))

  (command-line
   #:program "build-nsfw-pack"
   #:once-each
   [("--db") p "Path to nsfw.db" (set! db-path p)]
   [("--images-dir") d "Path to mirrored {48,256}/*.webp directory" (set! images-dir d)]
   [("--count") n "Number of SKUs to pack (default: 1024)" (set! target-count (string->number n))]
   [("--out-dir") o "Output directory (default: adapters/browser/web/assets/nsfw)" (set! out-dir o)])

  (unless (file-exists? db-path)
    (raise-user-error 'build-nsfw-pack "Database not found: ~a" db-path))
  (define dir-256 (build-path images-dir "256"))
  (define dir-48 (build-path images-dir "48"))
  (unless (and (directory-exists? dir-256) (directory-exists? dir-48))
    (raise-user-error 'build-nsfw-pack "Mirrored images directory incomplete: ~a" images-dir))
  (define cwebp-exe (find-executable-path "cwebp"))

  (define img-out-dir (build-path out-dir "img"))
  (when (directory-exists? img-out-dir)
    (delete-directory/files img-out-dir))
  (make-directory* img-out-dir)

  (define conn (sqlite3-connect #:database db-path #:mode 'read-only))
  (define rows
    (dynamic-wind
      void
      (lambda () (select-stratified-rows conn target-count))
      (lambda () (disconnect conn))))

  (define used-keys (mutable-set))
  (define cat-set (mutable-set))
  (define items-rev '())
  (define copied-bytes 0)

  (for ([r (in-list rows)])
    (define slug (vector-ref r 0))
    (define title (vector-ref r 1))
    (define desc (truncate-clean (vector-ref r 2) 120))
    (define cents (vector-ref r 3))
    (define cat (vector-ref r 4))
    (define sub (vector-ref r 5))
    (define img-url (vector-ref r 6))
    (define key (image-url->key img-url))
    (define src-256 (path->string (build-path dir-256 key)))
    (define src-48 (path->string (build-path dir-48 key)))
    (define dst-img (path->string (build-path img-out-dir key)))
    (when (or (file-exists? src-256) (file-exists? src-48))
      (unless (set-member? used-keys key)
        (cond
          [(and cwebp-exe (file-exists? src-256) (encode-96px-webp! src-256 dst-img cwebp-exe))
           (set-add! used-keys key)
           (set! copied-bytes (+ copied-bytes (file-size dst-img)))]
          [(file-exists? src-48)
           (copy-file src-48 dst-img #t)
           (set-add! used-keys key)
           (set! copied-bytes (+ copied-bytes (file-size dst-img)))]))
      (when (set-member? used-keys key)
        (set-add! cat-set cat)
        (set! items-rev
              (cons (hasheq 'slug slug
                            'title title
                            'category cat
                            'subcategory sub
                            'cents cents
                            'price (money->string cents)
                            'imageKey key
                            'summary desc)
                    items-rev)))))

  (define items (reverse items-rev))
  (define categories (sort (set->list cat-set) string<?))
  (define pack-json-path (build-path out-dir "catalog-pack.json"))
  (define payload
    (hasheq 'version 1
            'count (length items)
            'uniqueImages (set-count used-keys)
            'imageBase "./assets/nsfw/img/"
            'imageCdnBase ""
            'categories categories
            'items items))
  (call-with-output-file pack-json-path
    (lambda (out)
      (write-json payload out))
    #:exists 'truncate/replace)

  (define json-kb (round (/ (file-size pack-json-path) 1024.0)))
  (define img-mb (/ (round (/ copied-bytes 10485.76)) 100.0))
  (printf "Built ~a: items=~a categories=~a uniqueImages=~a json=~aKB img=~aMB\n"
          (path->string pack-json-path)
          (length items)
          (length categories)
          (set-count used-keys)
          json-kb
          img-mb))
