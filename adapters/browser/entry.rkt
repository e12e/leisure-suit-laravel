#lang racketscript/base

(require racketscript/interop
         (except-in "../../core/world.rkt" world-spec)
         "../../core/actions.rkt"
         "../../core/rulebooks.rkt"
         "../../core/parser.rkt"
         "../../examples/leftys-crud-bar.lsl")

(provide
 initWorld
 getScene
 getVocabulary
 runCommand
 runAction
 exportState
 importState)

;; ---------------------------------------------------------------------------
;; Pure Racket <-> Plain JS Conversion Helpers
;; ---------------------------------------------------------------------------

(define (rkt->js v)
  (cond
    [(null? v) ($/array)]
    [(boolean? v) v]
    [(number? v) v]
    [(symbol? v) (js-string (symbol->string v))]
    [(string? v) (js-string v)]
    [(hash? v)
     (define obj ($/obj))
     (for-each
      (lambda (p)
        (define k (car p))
        (define jk
          (cond
            [(symbol? k) (js-string (symbol->string k))]
            [(string? k) (js-string k)]
            [($/typeof k "string") k]
            [else (js-string (format "~a" k))]))
        ($/:= ($ obj jk) (rkt->js (cdr p))))
      (hash-map v cons))
     obj]
    [(list? v)
     (define arr ($/array))
     (for-each (lambda (item) ($$ arr.push (rkt->js item))) v)
     arr]
    [(pair? v)
     ($/array (rkt->js (car v)) (rkt->js (cdr v)))]
    [(vector? v)
     (define arr ($/array))
     (for-each (lambda (item) ($$ arr.push (rkt->js item))) (vector->list v))
     arr]
    [($/typeof v "string") v]
    [(or ($/null? v) (not ($/defined? v))) $/null]
    [else v]))

(define (js->rkt v)
  (cond
    [(or ($/null? v) (not ($/defined? v))) #f]
    [($/typeof v "boolean") v]
    [($/typeof v "number") v]
    [($/typeof v "string") (js-string->string v)]
    [(js-array? v)
     (map js->rkt (js-array->list v))]
    [(js-object? v)
     (define keys (($ ($ 'Object) 'keys) v))
     (define len ($ keys 'length))
     (let loop ([i 0] [acc (hash)])
       (if (>= i len)
           acc
           (let* ([jk ($ keys i)]
                  [rk (js-string->string jk)]
                  [rv (js->rkt ($ v jk))])
             (loop (+ i 1) (hash-set acc rk rv)))))]
    [else v]))

(define (js-text->rkt v)
  (cond
    [(string? v) v]
    [($/typeof v "string") (js-string->string v)]
    [(or ($/null? v) (not ($/defined? v))) ""]
    [else (js-string->string ($$ v.toString))]))

(define (js-arg->target v)
  (define r (js->rkt v))
  (cond
    [(not r) #f]
    [(symbol? r) r]
    [(string? r)
     (if (string=? (str-trim r) "")
         #f
         r)]
    [else (format "~a" r)]))

;; ---------------------------------------------------------------------------
;; Response Envelope Formatting
;; ---------------------------------------------------------------------------

(define (make-envelope ok? status messages diffs state [extra-candidates #f])
  (define base
    ($/obj
     [ok (if ok? #t #f)]
     [status status]
     [messages (rkt->js messages)]
     [diffs (rkt->js diffs)]
     [scene (rkt->js (build-scene-data state))]
     [vocabulary (rkt->js (valid-vocabulary state))]
     [state state]))
  (when extra-candidates
    ($/:= ($ base 'candidates) (rkt->js extra-candidates)))
  base)

(define (action-result->js res)
  (make-envelope (action-result-ok? res)
                 (action-result-status res)
                 (action-result-messages res)
                 (action-result-diffs res)
                 (action-result-state res)))

;; ---------------------------------------------------------------------------
;; Exported Browser Bridge API
;; ---------------------------------------------------------------------------

(define (initWorld)
  (make-world-state))

(define (getScene state)
  (rkt->js (build-scene-data state)))

(define (getVocabulary state)
  (rkt->js (valid-vocabulary state)))

(define (runCommand state text)
  (define raw-text (js-text->rkt text))
  (define parsed (parse-command state raw-text))
  (cond
    [(parse-ok? parsed)
     (action-result->js (execute-action state (parse-ok-action parsed)))]
    [(parse-ambiguous? parsed)
     (make-envelope #f
                    300
                    (list (parse-ambiguous-prompt parsed))
                    '()
                    state
                    (parse-ambiguous-candidates parsed))]
    [(parse-error? parsed)
     (make-envelope #f
                    400
                    (list (parse-error-message parsed))
                    '()
                    state)]
    [else
     (make-envelope #f
                    400
                    (list "Unable to parse command.")
                    '()
                    state)]))

(define (runAction state verb [direct #f] [indirect #f] [payload-obj #f])
  (define verb-sym (as-sym (js->rkt verb)))
  (cond
    [(not verb-sym)
     (make-envelope #f
                    400
                    (list "Missing action verb.")
                    '()
                    state)]
    [else
     (define direct-val (js-arg->target direct))
     (define indirect-val (js-arg->target indirect))
     (define raw-payload (js->rkt payload-obj))
     (define payload
       (if (hash? raw-payload)
           raw-payload
           (hasheq)))
     (action-result->js
      (execute-action state (action verb-sym direct-val indirect-val payload)))]))

(define (exportState state)
  (rkt->js (world-state->data state)))

(define (importState js-obj)
  (define data (js->rkt js-obj))
  (if (hash? data)
      (data->world-state world-spec data)
      ($/throw ($/new (($ 'Error) ($/str "importState expects a plain state object."))))))
