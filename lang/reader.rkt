#lang racket/base

;; Unified #lang lsl reader.
;; Compiles #lang lsl source directly via core/lsl-compiler.rkt into pure
;; literal constructor forms (zero runtime macro or brag dependency).

(require racket/port
         racket/path
         syntax/strip-context
         "../core/world.rkt"
         "../core/lsl-compiler.rkt")

(provide resolve-world-templates-dir
         (rename-out [lsl-read read]
                     [lsl-read-syntax read-syntax]))

(define (path-prefix-parts? prefix-parts full-parts)
  (let loop ([ps prefix-parts] [fs full-parts])
    (cond
      [(null? ps) #t]
      [(null? fs) #f]
      [(equal? (car ps) (car fs)) (loop (cdr ps) (cdr fs))]
      [else #f])))

(define (validate-safe-relative-templates-dir raw-dir)
  (define trimmed (str-trim raw-dir))
  (when (or (string=? trimmed "")
            (bounded-find-char trimmed #\nul 0)
            (str-contains? trimmed "\\")
            (str-contains? trimmed ":")
            (str-prefix? trimmed "/")
            (member ".." (str-split-char trimmed #\/))
            (str-contains? trimmed ".."))
    (error 'lsl-reader "Unsafe Templates live in path (traversal/absolute path rejected): ~a" raw-dir))
  (define p (string->path trimmed))
  (when (or (absolute-path? p)
            (memq 'up (explode-path p)))
    (error 'lsl-reader "Unsafe Templates live in path (traversal/absolute path rejected): ~a" raw-dir))
  trimmed)

(define (resolve-world-templates-dir world-root-dir raw-dir)
  (define clean-rel (validate-safe-relative-templates-dir raw-dir))
  (define base-root (simple-form-path world-root-dir))
  (define real-root (if (directory-exists? base-root)
                        (resolve-path base-root)
                        base-root))
  (define root-parts (explode-path real-root))
  (define cur-path base-root)
  (for ([seg (in-list (explode-path (string->path clean-rel)))])
    (cond
      [(eq? seg 'same) (void)]
      [(eq? seg 'up)
       (error 'lsl-reader "Path traversal rejected in Templates live in: ~a" raw-dir)]
      [else
       (set! cur-path (build-path cur-path seg))
       (when (or (link-exists? cur-path) (directory-exists? cur-path) (file-exists? cur-path))
         (define resolved-seg (resolve-path (simple-form-path cur-path)))
         (unless (path-prefix-parts? root-parts (explode-path resolved-seg))
           (error 'lsl-reader "Symlink escape outside world root rejected in Templates live in: ~a" raw-dir)))]))
  (define final-dir (simple-form-path cur-path))
  (when (and (file-exists? final-dir) (not (directory-exists? final-dir)))
    (error 'lsl-reader "Templates live in target is not a directory: ~a" raw-dir))
  final-dir)

(define (value->ctor-datum v)
  (cond
    [(or (boolean? v) (number? v) (string? v)) v]
    [(null? v) '(quote ())]
    [(symbol? v) `(quote ,v)]
    [(prop-def? v)
     `(prop-def ,(value->ctor-datum (prop-def-name v))
                ,(value->ctor-datum (prop-def-type v))
                ,(value->ctor-datum (prop-def-default v)))]
    [(kind-def? v)
     `(kind-def ,(value->ctor-datum (kind-def-name v))
                ,(value->ctor-datum (kind-def-parent v))
                ,(value->ctor-datum (kind-def-properties v))
                ,(value->ctor-datum (kind-def-traits v)))]
    [(relation-def? v)
     `(relation-def ,(value->ctor-datum (relation-def-name v))
                    ,(value->ctor-datum (relation-def-from-kind v))
                    ,(value->ctor-datum (relation-def-to-kind v))
                    ,(value->ctor-datum (relation-def-cardinality v)))]
    [(hotspot-def? v)
     `(hotspot-def ,(value->ctor-datum (hotspot-def-x v))
                   ,(value->ctor-datum (hotspot-def-y v))
                   ,(value->ctor-datum (hotspot-def-w v))
                   ,(value->ctor-datum (hotspot-def-h v)))]
    [(room-def? v)
     `(room-def ,(value->ctor-datum (room-def-id v))
                ,(value->ctor-datum (room-def-name v))
                ,(value->ctor-datum (room-def-route v))
                ,(value->ctor-datum (room-def-description v))
                ,(value->ctor-datum (room-def-backdrop v))
                ,(value->ctor-datum (room-def-exits v))
                ,(value->ctor-datum (room-def-hotspots v))
                ,(value->ctor-datum (room-def-soundtrack v))
                ,(value->ctor-datum (room-def-visual-prompt v))
                ,(value->ctor-datum (room-def-exit-hotspots v))
                ,(value->ctor-datum (room-def-layout v))
                ,(value->ctor-datum (room-def-section? v))
                ,(value->ctor-datum (room-def-splash v)))]
    [(thing-inst? v)
     `(thing-inst ,(value->ctor-datum (thing-inst-id v))
                  ,(value->ctor-datum (thing-inst-kind v))
                  ,(value->ctor-datum (thing-inst-name v))
                  ,(value->ctor-datum (thing-inst-room-id v))
                  ,(value->ctor-datum (thing-inst-owner-id v))
                  ,(value->ctor-datum (thing-inst-properties v))
                  ,(value->ctor-datum (thing-inst-description v))
                  ,(value->ctor-datum (thing-inst-portable? v))
                  ,(value->ctor-datum (thing-inst-visual-prompt v)))]
    [(rule-def? v)
     `(rule-def ,(value->ctor-datum (rule-def-id v))
                ,(value->ctor-datum (rule-def-phase v))
                ,(value->ctor-datum (rule-def-verb v))
                ,(value->ctor-datum (rule-def-target-spec v))
                ,(value->ctor-datum (rule-def-condition v))
                ,(value->ctor-datum (rule-def-effect v))
                ,(value->ctor-datum (rule-def-priority v)))]
    [(understand-def? v)
     `(understand-def ,(value->ctor-datum (understand-def-pattern v))
                      ,(value->ctor-datum (understand-def-verb v))
                      ,(value->ctor-datum (understand-def-direct v))
                      ,(value->ctor-datum (understand-def-indirect v)))]
    [(transclusion-ref? v)
     `(transclusion-ref ,(value->ctor-datum (transclusion-ref-id v))
                        ,(value->ctor-datum (transclusion-ref-scope v))
                        ,(value->ctor-datum (transclusion-ref-handle v))
                        ,(value->ctor-datum (transclusion-ref-site-slug v))
                        ,(value->ctor-datum (transclusion-ref-version v))
                        ,(value->ctor-datum (transclusion-ref-sha256 v))
                        ,(value->ctor-datum (transclusion-ref-room-id v)))]
    [(stage-link-def? v)
     `(stage-link-def ,(value->ctor-datum (stage-link-def-id v))
                      ,(value->ctor-datum (stage-link-def-kind v))
                      ,(value->ctor-datum (stage-link-def-direction v))
                      ,(value->ctor-datum (stage-link-def-from-room-id v))
                      ,(value->ctor-datum (stage-link-def-mount-route v))
                      ,(value->ctor-datum (stage-link-def-handle v))
                      ,(value->ctor-datum (stage-link-def-site-slug v))
                      ,(value->ctor-datum (stage-link-def-target-room v)))]
    [(allow-policy-def? v)
     `(allow-policy-def ,(value->ctor-datum (allow-policy-def-verb v))
                        ,(value->ctor-datum (allow-policy-def-target-spec v))
                        ,(value->ctor-datum (allow-policy-def-label v))
                        ,(value->ctor-datum (allow-policy-def-roles v))
                        ,(value->ctor-datum (allow-policy-def-scope v)))]
    [(world-spec? v)
     `(make-world-spec ,(value->ctor-datum (world-spec-title v))
                       ,(value->ctor-datum (world-spec-intro v))
                       ,(value->ctor-datum (world-spec-kinds v))
                       ,(value->ctor-datum (world-spec-relations v))
                       ,(value->ctor-datum (world-spec-rooms v))
                       ,(value->ctor-datum (world-spec-initial-things v))
                       ,(value->ctor-datum (world-spec-rules v))
                       ,(value->ctor-datum (world-spec-initial-room v))
                       ,(value->ctor-datum (world-spec-initial-flags v))
                       ,(value->ctor-datum (world-spec-subtitle v))
                       ,(value->ctor-datum (world-spec-default-mode v))
                       ,(value->ctor-datum (world-spec-default-scope v))
                       ,(value->ctor-datum (world-spec-theme v))
                       ,(value->ctor-datum (world-spec-map-title v))
                       ,(value->ctor-datum (world-spec-soundtrack v))
                       ,(value->ctor-datum (world-spec-status-kinds v))
                       ,(value->ctor-datum (world-spec-understand-rules v))
                       ,(value->ctor-datum (world-spec-design v))
                       ,(value->ctor-datum (world-spec-companion-prompt v))
                       ,(value->ctor-datum (world-spec-deploy-surface v))
                       ,(value->ctor-datum (world-spec-template v))
                       ,(value->ctor-datum (world-spec-slot-overrides v))
                       ,(value->ctor-datum (world-spec-layout-bindings v))
                       ,(value->ctor-datum (world-spec-transclusions v))
                       ,(value->ctor-datum (world-spec-stage-links v))
                       ,(value->ctor-datum (world-spec-allow-policies v))
                       ,(value->ctor-datum (world-spec-splash v))
                       ,(value->ctor-datum (world-spec-templates-dir v))
                       ,(value->ctor-datum (world-spec-template-pack v))
                       ,(value->ctor-datum (world-spec-design-css v)))]
    [(hash? v)
     (define pairs
       (sort (hash->list v)
             (lambda (a b)
               (string<? (format "~a" (car a)) (format "~a" (car b))))))
     (define flat-args
       (let loop ([ps pairs] [acc '()])
         (if (null? ps)
             (reverse acc)
             (let ([kv (car ps)])
               (loop (cdr ps)
                     (cons (value->ctor-datum (cdr kv))
                           (cons (value->ctor-datum (car kv)) acc)))))))
     (define ctor-sym
       (cond
         [(hash-eq? v) 'hasheq]
         [(hash-eqv? v) 'hasheqv]
         [else 'hash]))
     `(,ctor-sym ,@flat-args)]
    [(list? v)
     `(list ,@(map value->ctor-datum v))]
    [(pair? v)
     `(cons ,(value->ctor-datum (car v))
            ,(value->ctor-datum (cdr v)))]
    [else
     (error 'lsl-reader "Unsupported value in compiled world-spec: ~e" v)]))

(define (lsl-read [in (current-input-port)])
  (syntax->datum (lsl-read-syntax #f in)))

(define (lsl-read-syntax [src #f] [in (current-input-port)])
  (port-count-lines! in)
  (define-values (start-line start-col _pos) (port-next-location in))
  (define src-str (port->string in))
  (define res (compile-lsl-source src-str))
  (unless (lsl-compile-result-ok? res)
    (define err (car (lsl-compile-result-errors res)))
    (define err-line (+ (or start-line 1) (- (lsl-compile-error-line err) 1)))
    (define err-col (lsl-compile-error-column err))
    (define loc-stx
      (datum->syntax #f src (list src err-line err-col #f #f)))
    (raise-syntax-error
     'lsl
     (format "Line ~a, col ~a: ~a"
             (lsl-compile-error-line err)
             err-col
             (lsl-compile-error-message err))
     loc-stx))
  (define spec (lsl-compile-result-spec res))
  (define raw-tdir (str-trim (world-spec-templates-dir spec)))
  (when (not (string=? raw-tdir ""))
    (with-handlers ([exn:fail?
                     (lambda (e)
                       (define loc-stx (datum->syntax #f src (list src (or start-line 1) (or start-col 1) #f #f)))
                       (raise-syntax-error 'lsl (exn-message e) loc-stx))])
      (validate-safe-relative-templates-dir raw-tdir)
      (define src-path
        (cond
          [(path? src) src]
          [(and (string? src) (not (string=? src "")) (file-exists? src)) (string->path src)]
          [else #f]))
      (when src-path
        (define world-root (or (path-only src-path) (current-directory)))
        (resolve-world-templates-dir world-root raw-tdir))))
  (define spec-datum (value->ctor-datum spec))
  (strip-context
   #`(module lsl-world racket/base
       (require (rename-in lsl/core/world [world-spec make-world-spec]))
       (provide world-spec
                make-world-state)
       (define world-spec #,(datum->syntax #f spec-datum))
       (define (make-world-state)
         (make-initial-state world-spec)))))
