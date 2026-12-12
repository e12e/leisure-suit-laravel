#lang racket/base

;; CLI tool to compile a positive-security WAF policy from any #lang lsl world,
;; optionally merge observed training shapes from a JSONL capture file, and
;; export JSON policy, native Caddyfile snippet, or Cloudflare `cf rulesets` JSON.

(require json
         racket/file
         racket/port
         racket/string
         "../core/lsl-compiler.rkt"
         "../core/waf.rkt")

(provide
 load-world-spec-from-file
 read-learned-jsonl-file
 build-waf-policy-from-files
 jsexpr-normalize)

(define (jsexpr-normalize v)
  (cond
    [(hash? v)
     (for/fold ([acc (hasheq)])
               ([(k val) (in-hash v)])
       (define sym-k
         (cond
           [(symbol? k) k]
           [(string? k) (string->symbol k)]
           [else (string->symbol (format "~a" k))]))
       (hash-set acc sym-k (jsexpr-normalize val)))]
    [(list? v) (map jsexpr-normalize v)]
    [(symbol? v) (symbol->string v)]
    [(or (string? v) (number? v) (boolean? v)) v]
    [(eq? v 'null) 'null]
    [else (format "~a" v)]))

(define (jsexpr->string-keyed v)
  (cond
    [(hash? v)
     (for/fold ([acc (hash)])
               ([(k val) (in-hash v)])
       (define sk (if (symbol? k) (symbol->string k) (format "~a" k)))
       (hash-set acc sk (jsexpr->string-keyed val)))]
    [(list? v) (map jsexpr->string-keyed v)]
    [else v]))

(define (strip-lang-header src)
  (define lines (string-split src "\n"))
  (if (and (pair? lines)
           (regexp-match? #px"^\\s*#lang\\s+lsl\\s*$" (string-trim (car lines))))
      (string-join (cdr lines) "\n")
      src))

(define (load-world-spec-from-file world-path)
  (unless (file-exists? world-path)
    (error 'waf-profile "World file not found: ~a" world-path))
  (define raw-src (file->string world-path))
  (define src (strip-lang-header raw-src))
  (define res (compile-lsl-source src))
  (unless (lsl-compile-result-ok? res)
    (define errs
      (string-join
       (for/list ([e (in-list (lsl-compile-result-errors res))])
         (format "line ~a:~a: ~a"
                 (lsl-compile-error-line e)
                 (lsl-compile-error-column e)
                 (lsl-compile-error-message e)))
       "; "))
    (error 'waf-profile "Failed to compile ~a: ~a" world-path errs))
  (lsl-compile-result-spec res))

(define (read-learned-jsonl-file jsonl-path)
  (unless (file-exists? jsonl-path)
    (error 'waf-profile "Learned JSONL file not found: ~a" jsonl-path))
  (call-with-input-file jsonl-path
    (lambda (in)
      (let loop ([acc '()])
        (define line (read-line in 'any))
        (cond
          [(eof-object? line) (reverse acc)]
          [else
           (define trimmed (string-trim line))
           (if (string=? trimmed "")
               (loop acc)
               (let ([parsed (with-handlers ([exn:fail? (lambda (_) #f)])
                               (string->jsexpr trimmed))])
                 (if (hash? parsed)
                     (loop (cons (jsexpr->string-keyed parsed) acc))
                     (loop acc))))])))))

(define (build-waf-policy-from-files world-path
                                     #:mode [mode waf-default-mode]
                                     #:allowed-scripts [scripts waf-default-scripts]
                                     #:include-edge-routes? [include-edge? #f]
                                     #:merge-learned [learned-path #f]
                                     #:allow-script-promotion? [promo-scripts? #f])
  (define spec (load-world-spec-from-file world-path))
  (define base-policy
    (compile-waf-policy spec
                        #:mode mode
                        #:allowed-scripts scripts
                        #:include-edge-routes? include-edge?))
  (if learned-path
      (waf-merge-learned-shapes base-policy
                                (read-learned-jsonl-file learned-path)
                                #:allow-script-promotion? promo-scripts?)
      base-policy))

(define (format-json-pretty data)
  (string-append (jsexpr->string (jsexpr-normalize data)) "\n"))

(module+ main
  (define mode-opt waf-default-mode)
  (define scripts-opt waf-default-scripts)
  (define merge-learned-opt #f)
  (define include-edge-opt #f)
  (define promo-scripts-opt #f)
  (define out-path-opt #f)
  (define export-caddy-opt #f)
  (define export-cf-opt #f)
  (define world-path-opt #f)

  (define (parse-cli argv)
    (let loop ([rest argv] [pos '()])
      (cond
        [(null? rest) (reverse pos)]
        [(or (string=? (car rest) "--world") (string=? (car rest) "-w"))
         (when (null? (cdr rest)) (error 'waf-profile "--world requires a path"))
         (set! world-path-opt (cadr rest))
         (loop (cddr rest) pos)]
        [(or (string=? (car rest) "--mode") (string=? (car rest) "-m"))
         (when (null? (cdr rest)) (error 'waf-profile "--mode requires a value"))
         (set! mode-opt (cadr rest))
         (loop (cddr rest) pos)]
        [(string=? (car rest) "--scripts")
         (when (null? (cdr rest)) (error 'waf-profile "--scripts requires a CSV value"))
         (set! scripts-opt
               (filter (lambda (s) (not (string=? s "")))
                       (map string-trim (string-split (cadr rest) ","))))
         (loop (cddr rest) pos)]
        [(string=? (car rest) "--merge-learned")
         (when (null? (cdr rest)) (error 'waf-profile "--merge-learned requires a JSONL path"))
         (set! merge-learned-opt (cadr rest))
         (loop (cddr rest) pos)]
        [(string=? (car rest) "--include-edge-routes")
         (set! include-edge-opt #t)
         (loop (cdr rest) pos)]
        [(string=? (car rest) "--allow-script-promotion")
         (set! promo-scripts-opt #t)
         (loop (cdr rest) pos)]
        [(or (string=? (car rest) "--out") (string=? (car rest) "-o"))
         (when (null? (cdr rest)) (error 'waf-profile "--out requires a path"))
         (set! out-path-opt (cadr rest))
         (loop (cddr rest) pos)]
        [(string=? (car rest) "--export-caddy")
         (set! export-caddy-opt #t)
         (loop (cdr rest) pos)]
        [(string=? (car rest) "--export-cf")
         (set! export-cf-opt #t)
         (loop (cdr rest) pos)]
        [(or (string=? (car rest) "--help") (string=? (car rest) "-h"))
         (displayln "Usage: racket scripts/waf-profile.rkt <world.lsl> [--mode off|shadow|learn|enforce] [--scripts Latin,Common] [--merge-learned <jsonl>] [--include-edge-routes] [--allow-script-promotion] [--export-caddy | --export-cf] [--out <file>]")
         (exit 0)]
        [(string-prefix? (car rest) "-")
         (error 'waf-profile "Unknown option: ~a" (car rest))]
        [else
         (loop (cdr rest) (cons (car rest) pos))])))

  (define rest-args (parse-cli (vector->list (current-command-line-arguments))))

  (define resolved-world
    (or world-path-opt
        (and (pair? rest-args) (car rest-args))
        (error 'waf-profile "Usage: racket scripts/waf-profile.rkt <world.lsl> [--merge-learned <jsonl>] [--export-caddy | --export-cf] [--out <file>]")))

  (when (and export-caddy-opt export-cf-opt)
    (error 'waf-profile "Choose only one of --export-caddy or --export-cf."))

  (define policy
    (build-waf-policy-from-files resolved-world
                                 #:mode mode-opt
                                 #:allowed-scripts scripts-opt
                                 #:include-edge-routes? include-edge-opt
                                 #:merge-learned merge-learned-opt
                                 #:allow-script-promotion? promo-scripts-opt))

  (define output-str
    (cond
      [export-caddy-opt
       (string-append (waf-policy->caddy-snippet policy) "\n")]
      [export-cf-opt
       (format-json-pretty (waf-policy->cf-ruleset-json policy))]
      [else
       (format-json-pretty (waf-policy->data policy))]))

  (if out-path-opt
      (display-to-file output-str out-path-opt #:exists 'replace)
      (display output-str)))
