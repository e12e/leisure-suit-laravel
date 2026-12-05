#lang racket/base

;; Pure portable natural-prose entity formatting and Inform-7-style
;; single-pass string template interpolation ([name of target], [room], etc.).

(require "strings.rkt"
         "world.rkt")

(provide
 format-thing-prose
 interpolate-template)

(define (val->display v)
  (cond
    [(eq? v #t) "true"]
    [(eq? v #f) "false"]
    [(string? v) v]
    [(symbol? v) (symbol->string v)]
    [(number? v) (number->string v)]
    [else (format "~a" v)]))

(define (resolve-thing-name-in state id-or-sym)
  (define t (and state (world-get-thing state id-or-sym)))
  (if t
      (thing-inst-name t)
      (symbol->string id-or-sym)))

(define (format-thing-prose t [state #f])
  (define props (thing-inst-properties t))
  (define tname (thing-inst-name t))
  (define tkind (symbol->string (thing-inst-kind t)))
  (define tdesc (str-trim (thing-inst-description t)))
  (define prop-keys
    (sort-strings-asc
     (hash-map props (lambda (k _v) (symbol->string k)))))
  (define prop-parts
    (let loop ([ks prop-keys] [acc '()])
      (cond
        [(null? ks) (reverse acc)]
        [else
         (define kstr (car ks))
         (define sym (string->symbol kstr))
         (define raw-v (hash-ref props sym ""))
         (define val-str (if (string? raw-v) (str-trim raw-v) (val->display raw-v)))
         ;; Skip redundant 'name' when identical to object display name
         (define redundant-name?
           (and (string=? kstr "name")
                (string=? val-str tname)))
         (define empty-val?
           (and (string? raw-v) (string=? val-str "")))
         (if (or redundant-name? empty-val?)
             (loop (cdr ks) acc)
             (loop (cdr ks) (cons (string-append kstr ": " val-str) acc)))])))
  (define rel-notes
    (if (not state)
        '()
        (let* ([rel-names (sort-strings-asc
                           (hash-map (world-state-relations state)
                                     (lambda (k _v) (symbol->string k))))])
          (let loop ([rns rel-names] [acc '()])
            (cond
              [(null? rns) (reverse acc)]
              [else
               (define rn (string->symbol (car rns)))
               (define tos (world-related-to state rn (thing-inst-id t)))
               (define froms (world-related-from state rn (thing-inst-id t)))
               (define note
                 (cond
                   [(pair? tos)
                    (string-append (car rns) ": "
                                   (str-join (map (lambda (id) (resolve-thing-name-in state id)) tos) ", "))]
                   [(pair? froms)
                    (string-append "on " (car rns) " from "
                                   (str-join (map (lambda (id) (resolve-thing-name-in state id)) froms) ", "))]
                   [else #f]))
               (loop (cdr rns) (if note (cons note acc) acc))])))))
  (define lead
    (if (string=? tdesc "")
        (string-append tname " (" tkind ").")
        (string-append tname " (" tkind ") — " tdesc)))
  (define details (append prop-parts rel-notes))
  (if (null? details)
      lead
      (string-append lead " (" (str-join details "; ") ")")))

(define (resolve-template-token raw-expr state act target-inst)
  (define expr (str-downcase (str-trim raw-expr)))
  (define spec (world-state-spec state))
  (define cur-room-id (world-state-current-room state))
  (define rdef (world-room spec cur-room-id))
  (cond
    [(string=? expr "room")
     (if rdef (room-def-name rdef) (symbol->string cur-room-id))]
    [(string=? expr "route")
     (if rdef (room-def-route rdef) "/")]
    [(string=? expr "player")
     "Player"]
    [(or (string=? expr "name") (string=? expr "name of target"))
     (if target-inst
         (thing-inst-name target-inst)
         (format "~a" (or act "")))]
    [(or (string=? expr "kind") (string=? expr "kind of target"))
     (if target-inst
         (symbol->string (thing-inst-kind target-inst))
         "thing")]
    [(or (string=? expr "id") (string=? expr "id of target"))
     (if target-inst
         (symbol->string (thing-inst-id target-inst))
         "")]
    [(or (string=? expr "description") (string=? expr "description of target"))
     (if target-inst
         (thing-inst-description target-inst)
         "")]
    [else
     ;; Check "<prop> of target" or bare "<prop>"
     (define prop-key-str
       (let ([suffix " of target"])
         (define elen (string-length expr))
         (define slen (string-length suffix))
         (if (and (> elen slen)
                  (string=? (substring expr (- elen slen)) suffix))
             (str-trim (substring expr 0 (- elen slen)))
             expr)))
     (define prop-sym (normalize-id prop-key-str))
     (cond
       [(and target-inst (hash-has-key? (thing-inst-properties target-inst) prop-sym))
        (val->display (hash-ref (thing-inst-properties target-inst) prop-sym))]
       [(and target-inst (eq? prop-sym 'name))
        (thing-inst-name target-inst)]
       [(and target-inst (eq? prop-sym 'description))
        (thing-inst-description target-inst)]
       [(and target-inst (eq? prop-sym 'kind))
        (symbol->string (thing-inst-kind target-inst))]
       [else
        (string-append "[" raw-expr "]")])]))

;; Single-pass non-recursive template expansion.
;; Values substituted from entity properties are appended verbatim without re-scanning.
(define (interpolate-template tmpl state [act #f] [target-inst #f])
  (if (not (string? tmpl))
      (format "~a" tmpl)
      (let ([len (string-length tmpl)])
        (let loop ([i 0] [chunks '()])
          (cond
            [(>= i len)
             (apply string-append (reverse chunks))]
            ;; Escaped \[ -> literal [
            [(and (char=? (string-ref tmpl i) #\\)
                  (< (+ i 1) len)
                  (char=? (string-ref tmpl (+ i 1)) #\[))
             (loop (+ i 2) (cons "[" chunks))]
            ;; [...] substitution expression
            [(char=? (string-ref tmpl i) #\[)
             (let find-close ([j (+ i 1)])
               (cond
                 [(>= j len)
                  ;; Unterminated '[' emitted literally
                  (loop len (cons (substring tmpl i len) chunks))]
                 [(char=? (string-ref tmpl j) #\])
                  (define inner (substring tmpl (+ i 1) j))
                  (define val (resolve-template-token inner state act target-inst))
                  (loop (+ j 1) (cons val chunks))]
                 [else
                  (find-close (+ j 1))]))]
            [else
             ;; Accumulate literal span until next '[' or '\'
             (let lit-loop ([j (+ i 1)])
               (if (and (< j len)
                        (not (char=? (string-ref tmpl j) #\[))
                        (not (char=? (string-ref tmpl j) #\\)))
                   (lit-loop (+ j 1))
                   (loop j (cons (substring tmpl i j) chunks))))])))))
