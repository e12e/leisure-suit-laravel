#lang racket/base

(require json
         ollama
         "../../core/world.rkt"
         "../../core/actions.rkt"
         "../../core/parser.rkt")

(provide
 (struct-out intent-result)
 default-ollama-model
 build-intent-schema
 build-intent-system-prompt
 validate-intent-jsexpr
 parse-intent-with-llm)

;; ---------------------------------------------------------------------------
;; Intent Result & Model Configuration
;; ---------------------------------------------------------------------------

;; source is one of: 'ollama, 'deterministic-fallback, 'rejected
(struct intent-result (ok? action source raw-json error) #:transparent)

;; Default local model per ADR 0003; alternatives include "gemma4:e4b" and
;; future instruction-tuned / GGUF derivatives of OpenEuroLLM Prelude 9B.
(define (default-ollama-model)
  (or (getenv "LSL_OLLAMA_MODEL") "qwen3:4b"))

;; ---------------------------------------------------------------------------
;; JSON Schema & System Prompt Construction
;; ---------------------------------------------------------------------------

(define (build-intent-schema vocab)
  (hasheq 'type "object"
          'additionalProperties #f
          'required '("verb" "direct" "indirect" "name")
          'properties
          (hasheq 'verb (hasheq 'type "string"
                                'enum (hash-ref vocab 'verbs '()))
                  'direct (hasheq 'type '("string" "null"))
                  'indirect (hasheq 'type '("string" "null"))
                  'name (hasheq 'type '("string" "null")))))

(define (format-thing-entries entries)
  (if (null? entries)
      "none"
      (str-join
       (map (lambda (e)
              (string-append (car e) " (" (cadr e) ", kind: " (caddr e) ")"))
            entries)
       "; ")))

(define (format-exit-entries entries)
  (if (null? entries)
      "none"
      (str-join
       (map (lambda (e)
              (string-append (car e) " -> " (cadr e) " (" (caddr e) ")"))
            entries)
       "; ")))

(define (build-intent-system-prompt state-or-vocab)
  (define vocab
    (if (world-state? state-or-vocab)
        (valid-vocabulary state-or-vocab)
        state-or-vocab))
  (define verbs (str-join (hash-ref vocab 'verbs '()) ", "))
  (define visible (format-thing-entries (hash-ref vocab 'visible-things '())))
  (define inv (format-thing-entries (hash-ref vocab 'inventory '())))
  (define exits (format-exit-entries (hash-ref vocab 'exits '())))
  (define kinds (str-join (hash-ref vocab 'kinds '()) ", "))
  (string-append
   "You translate player speech or text into a single JSON command object "
   "with keys \"verb\", \"direct\", \"indirect\", and \"name\".\n"
   "Rules:\n"
   "- Output ONLY valid JSON matching the schema. Never emit SQL, code, or prose.\n"
   "- \"verb\" MUST be one of: " verbs ".\n"
   "- \"direct\" and \"indirect\" MUST be null or an exact ID/direction/kind from the active context below.\n"
   "- For \"order\" or \"create\", set \"direct\" to the kind (e.g. \"drink\") and put any requested custom title in \"name\" (or null if none).\n"
   "- For \"look\" around the current room, set \"direct\" to null.\n"
   "- Use null for unused slots.\n\n"
   "Active context:\n"
   "- Visible things: " visible "\n"
   "- Inventory: " inv "\n"
   "- Exits: " exits "\n"
   "- Kinds: " (if (string=? kinds "") "none" kinds)))

;; ---------------------------------------------------------------------------
;; Bounded Validation & Normalization
;; ---------------------------------------------------------------------------

(define missing-sentinel (gensym 'missing))

(define (hash-ref-field h sym-key)
  (define str-key (symbol->string sym-key))
  (define v1 (hash-ref h sym-key missing-sentinel))
  (if (eq? v1 missing-sentinel)
      (hash-ref h str-key missing-sentinel)
      v1))

(define allowed-intent-keys
  '(verb direct indirect name))

(define (unexpected-key-in-intent h)
  (let loop ([ks (hash-map h (lambda (k _v) k))])
    (cond
      [(null? ks) #f]
      [else
       (define k (car ks))
       (define sym
         (cond
           [(symbol? k) k]
           [(string? k) (string->symbol k)]
           [else #f]))
       (if (and sym (memq sym allowed-intent-keys))
           (loop (cdr ks))
           k)])))

(define (null-or-empty-slot? v)
  (or (not v)
      (eq? v (json-null))
      (and (string? v) (string=? (str-trim v) ""))))

(define (expand-dir-abbrev lower-str)
  (cond
    [(string=? lower-str "n") "north"]
    [(string=? lower-str "s") "south"]
    [(string=? lower-str "e") "east"]
    [(string=? lower-str "w") "west"]
    [(string=? lower-str "u") "up"]
    [(string=? lower-str "d") "down"]
    [else #f]))

(define (match-thing-entries entries lower slug)
  (or (let loop ([es entries])
        (cond
          [(null? es) #f]
          [else
           (define id-str (car (car es)))
           (if (or (string=? lower (str-downcase id-str))
                   (eq? slug (string->symbol id-str)))
               (string->symbol id-str)
               (loop (cdr es)))]))
      (let loop ([es entries])
        (cond
          [(null? es) #f]
          [else
           (define id-str (car (car es)))
           (define name-str (cadr (car es)))
           (if (or (string=? lower (str-downcase name-str))
                   (eq? slug (normalize-id name-str)))
               (string->symbol id-str)
               (loop (cdr es)))]))))

(define (match-exit-entries exits lower slug)
  (define abbrev-dir (expand-dir-abbrev lower))
  (or (let loop ([es exits])
        (cond
          [(null? es) #f]
          [else
           (define dir-str (car (car es)))
           (define dir-lower (str-downcase dir-str))
           (if (or (string=? lower dir-lower)
                   (and abbrev-dir (string=? abbrev-dir dir-lower)))
               (string->symbol dir-str)
               (loop (cdr es)))]))
      (let loop ([es exits])
        (cond
          [(null? es) #f]
          [else
           (define dst-str (cadr (car es)))
           (define dst-name (caddr (car es)))
           (if (or (string=? lower (str-downcase dst-str))
                   (eq? slug (string->symbol dst-str))
                   (string=? lower (str-downcase dst-name))
                   (eq? slug (normalize-id dst-name)))
               (string->symbol dst-str)
               (loop (cdr es)))]))))

(define (match-kind-entries kinds lower slug)
  (define singular-slug (singularize-kind-token slug))
  (let loop ([ks kinds])
    (cond
      [(null? ks) #f]
      [else
       (define kstr (car ks))
       (define ksym (string->symbol kstr))
       (if (or (string=? lower (str-downcase kstr))
               (eq? slug ksym)
               (eq? singular-slug ksym))
           ksym
           (loop (cdr ks)))])))

(define (resolve-bounded-token vocab raw-val)
  (cond
    [(null-or-empty-slot? raw-val) (values #f #f)]
    [(not (string? raw-val))
     (values #f "Target slot must be a string or null.")]
    [else
     (define trimmed (str-trim raw-val))
     (define lower (str-downcase trimmed))
     (define slug (normalize-id trimmed))
     (define thing-pool
       (append (hash-ref vocab 'visible-things '())
               (hash-ref vocab 'inventory '())))
     (define resolved
       (or (match-thing-entries thing-pool lower slug)
           (match-exit-entries (hash-ref vocab 'exits '()) lower slug)
           (match-kind-entries (hash-ref vocab 'kinds '()) lower slug)))
     (if resolved
         (values resolved #f)
         (values #f (string-append "Target not in active vocabulary: " trimmed)))]))

(define (contains-control-chars? s)
  (let loop ([cs (string->list s)])
    (cond
      [(null? cs) #f]
      [else
       (define code (char->integer (car cs)))
       (if (or (< code 32) (= code 127))
           #t
           (loop (cdr cs)))])))

(define (looks-like-sql-injection? s)
  (or (str-contains? s ";")
      (str-contains? s "--")
      (str-contains? s "/*")
      (str-contains? s "*/")
      (regexp-match?
       #px"(?i:\\b(drop\\s+table|delete\\s+from|insert\\s+into|union\\s+(all\\s+)?select|select\\s+.+\\s+from|alter\\s+table|truncate\\s+table|or\\s+1\\s*=\\s*1)\\b)"
       s)
      (regexp-match?
       #px"(?i:('|\")\\s*(or|and)\\s*('|\")?[0-9a-z_]+\\s*=)"
       s)))

(define (validate-name-slot raw-name)
  (cond
    [(eq? raw-name missing-sentinel) (values #f #f)]
    [(or (not raw-name) (eq? raw-name (json-null))) (values #f #f)]
    [(not (string? raw-name))
     (values #f "Invalid 'name' field: expected string or null.")]
    [(contains-control-chars? raw-name)
     (values #f "Invalid 'name' field: control characters are not allowed.")]
    [else
     (define trimmed (str-trim raw-name))
     (cond
       [(string=? trimmed "") (values #f #f)]
       [(> (string-length trimmed) 80)
        (values #f "Invalid 'name' field: exceeds 80 characters.")]
       [(looks-like-sql-injection? trimmed)
        (values #f "Invalid 'name' field: rejected unsafe characters or SQL pattern.")]
       [else (values trimmed #f)])]))

(define (validate-intent-jsexpr state parsed-json)
  (cond
    [(not (hash? parsed-json))
     (values #f "Intent must be a JSON object.")]
    [(unexpected-key-in-intent parsed-json)
     => (lambda (bad-key)
          (values #f (format "Unexpected field in intent object: ~a" bad-key)))]
    [else
     (define vocab (valid-vocabulary state))
     (define allowed-verbs (hash-ref vocab 'verbs '()))
     (define raw-verb (hash-ref-field parsed-json 'verb))
     (cond
       [(eq? raw-verb missing-sentinel)
        (values #f "Missing required 'verb' field.")]
       [(not (string? raw-verb))
        (values #f "Field 'verb' must be a string.")]
       [(not (member raw-verb allowed-verbs))
        (values #f (string-append "Unknown or disallowed verb: " raw-verb))]
       [else
        (define raw-direct (hash-ref-field parsed-json 'direct))
        (define raw-indirect (hash-ref-field parsed-json 'indirect))
        (define raw-name (hash-ref-field parsed-json 'name))
        (define-values (direct-sym d-err)
          (if (eq? raw-direct missing-sentinel)
              (values #f #f)
              (resolve-bounded-token vocab raw-direct)))
        (if d-err
            (values #f d-err)
            (let ()
              (define-values (indirect-sym i-err)
                (if (eq? raw-indirect missing-sentinel)
                    (values #f #f)
                    (resolve-bounded-token vocab raw-indirect)))
              (if i-err
                  (values #f i-err)
                  (let ()
                    (define-values (clean-name n-err)
                      (validate-name-slot raw-name))
                    (if n-err
                        (values #f n-err)
                        (let ([payload (if clean-name
                                           (hasheq 'name clean-name)
                                           (hasheq))])
                          (values (action (string->symbol raw-verb)
                                          direct-sym
                                          indirect-sym
                                          payload)
                                  #f)))))))])]))

;; ---------------------------------------------------------------------------
;; Ollama Invocation & Deterministic Fallback
;; ---------------------------------------------------------------------------

(define (extract-chunk-content chunk)
  (cond
    [(not (hash? chunk)) #f]
    [else
     (define msg
       (let ([m (hash-ref chunk 'message missing-sentinel)])
         (if (eq? m missing-sentinel)
             (hash-ref chunk "message" missing-sentinel)
             m)))
     (cond
       [(hash? msg)
        (define c
          (let ([v (hash-ref msg 'content missing-sentinel)])
            (if (eq? v missing-sentinel)
                (hash-ref msg "content" "")
                v)))
        (if (string? c) c "")]
       [else
        (define r
          (let ([v (hash-ref chunk 'response missing-sentinel)])
            (if (eq? v missing-sentinel)
                (hash-ref chunk "response" #f)
                v)))
        (and (string? r) r)])]))

(define (collect-streamed-content next-chunk)
  (let loop ([parts '()])
    (define chunk (next-chunk))
    (if (eof-object? chunk)
        (apply string-append (reverse parts))
        (let ([piece (extract-chunk-content chunk)])
          (loop (if (string? piece) (cons piece parts) parts))))))

(define (invoke-chat-raw client model messages schema chat-fn)
  (define raw-resp
    (if chat-fn
        (chat-fn model messages schema)
        (let ()
          (define active-client (or client (make-ollama-client)))
          (define-values (next-chunk _cont)
            (ollama-start-chat active-client
                               model
                               messages
                               #:options (hasheq 'temperature 0)
                               #:format schema))
          (collect-streamed-content next-chunk))))
  (cond
    [(procedure? raw-resp)
     (values (collect-streamed-content raw-resp) #f)]
    [(string? raw-resp)
     (values raw-resp #f)]
    [(hash? raw-resp)
     (define maybe-content (extract-chunk-content raw-resp))
     (if (string? maybe-content)
         (values maybe-content #f)
         (values (jsexpr->string raw-resp) raw-resp))]
    [else
     (values (format "~s" raw-resp) raw-resp)]))

(define (fallback-parse state raw-text raw-json llm-reason)
  (define res (parse-command state raw-text))
  (cond
    [(parse-ok? res)
     (intent-result #t
                    (parse-ok-action res)
                    'deterministic-fallback
                    raw-json
                    llm-reason)]
    [(parse-ambiguous? res)
     (intent-result #f
                    #f
                    'rejected
                    raw-json
                    (or llm-reason (parse-ambiguous-prompt res)))]
    [else
     (intent-result #f
                    #f
                    'rejected
                    raw-json
                    (or llm-reason (parse-error-message res)))]))

(define (parse-intent-with-llm state raw-text
                               #:client [client #f]
                               #:model [model (default-ollama-model)]
                               #:chat-fn [chat-fn #f]
                               #:fallback? [fallback? #t])
  (define raw-str (if (string? raw-text) raw-text (format "~a" raw-text)))
  (cond
    [(string=? (str-trim raw-str) "")
     (intent-result #f #f 'rejected #f "Please enter a command.")]
    [else
     (define vocab (valid-vocabulary state))
     (define schema (build-intent-schema vocab))
     (define sys-prompt (build-intent-system-prompt vocab))
     (define messages
       (list (make-message #:role 'system sys-prompt)
             (make-message #:role 'user raw-str)))
     (define captured-raw #f)
     (define-values (parsed-or-false err-reason)
       (with-handlers ([exn:fail?
                        (lambda (e)
                          (values #f (exn-message e)))])
         (define-values (raw-json maybe-parsed)
           (invoke-chat-raw client model messages schema chat-fn))
         (set! captured-raw raw-json)
         (values (or maybe-parsed (string->jsexpr raw-json)) #f)))
     (cond
       [err-reason
        (if fallback?
            (fallback-parse state raw-str captured-raw err-reason)
            (intent-result #f #f 'rejected captured-raw err-reason))]
       [else
        (define-values (act val-err)
          (validate-intent-jsexpr state parsed-or-false))
        (cond
          [act
           (intent-result #t act 'ollama captured-raw #f)]
          [fallback?
           (fallback-parse state raw-str captured-raw val-err)]
          [else
           (intent-result #f #f 'rejected captured-raw val-err)])])]))
