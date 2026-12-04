#lang racket/base

(require rackunit
         json
         "../core/world.rkt"
         "../core/actions.rkt"
         "../core/parser.rkt"
         "../adapters/ai/intent.rkt")

;; ---------------------------------------------------------------------------
;; Test World Fixture
;; ---------------------------------------------------------------------------

(define (make-intent-test-state)
  (define thing-kd (kind-def 'thing #f '()))
  (define person-kd (kind-def 'person 'thing '()))
  (define drink-kd
    (kind-def 'drink 'thing
              (list (prop-def 'name 'text "")
                    (prop-def 'price 'number 8))))
  (define guest-kd
    (kind-def 'guest 'person
              (list (prop-def 'name 'text "")
                    (prop-def 'vip 'boolean #f))))
  (define badge-kd
    (kind-def 'badge 'thing
              (list (prop-def 'code 'text "000"))))

  (define alley
    (room-def 'alley "The Back Alley" "/alley" "A damp alley." "alley.svg"
              (hasheq 'west 'bar)
              (hasheq)))
  (define bar
    (room-def 'bar "Leftys Bar" "/bar" "A dim mahogany bar." "bar.svg"
              (hasheq 'east 'alley 'north 'vip)
              (hasheq)))
  (define vip
    (room-def 'vip "The VIP Lounge" "/vip" "Velvet booths." "vip.svg"
              (hasheq 'south 'bar)
              (hasheq)))

  (define id-card
    (thing-inst 'id-card 'badge "ID Card" #f 'player
                (hasheq 'code "777") "A laminated ID card." #t))
  (define secret-key
    (thing-inst 'secret-vault-key 'thing "Secret Vault Key" 'vip #f
                (hasheq) "Hidden in the VIP lounge." #t))
  (define larry
    (thing-inst 'larry 'guest "Larry" 'bar #f
                (hasheq 'name "Larry" 'vip #f) "A hopeful patron." #f))
  (define lefty
    (thing-inst 'lefty 'person "Lefty" 'bar #f
                (hasheq 'dialogue "What'll it be, pal?") "The bartender." #f))
  (define ale
    (thing-inst 'house-ale 'drink "House Ale" 'bar #f
                (hasheq 'name "House Ale" 'price 6) "A cold mug of ale." #t))

  (define spec
    (world-spec "Lefty's Intent Test World"
                "Welcome."
                (list thing-kd person-kd drink-kd guest-kd badge-kd)
                '()
                (list alley bar vip)
                (list id-card secret-key larry lefty ale)
                '()
                'bar
                (hasheq)))
  (make-initial-state spec))

;; ---------------------------------------------------------------------------
;; Model Configuration & Schema Tests
;; ---------------------------------------------------------------------------

(test-case "default-ollama-model and LSL_OLLAMA_MODEL override"
  (parameterize ([current-environment-variables
                  (environment-variables-copy (current-environment-variables))])
    (environment-variables-set! (current-environment-variables) #"LSL_OLLAMA_MODEL" #f)
    (check-equal? (default-ollama-model) "qwen3:4b")

    (environment-variables-set! (current-environment-variables) #"LSL_OLLAMA_MODEL" #"gemma4:e4b")
    (check-equal? (default-ollama-model) "gemma4:e4b")))

(test-case "build-intent-schema produces strict JSON schema"
  (define state (make-intent-test-state))
  (define vocab (valid-vocabulary state))
  (define schema (build-intent-schema vocab))

  (check-true (hash? schema))
  (check-equal? (hash-ref schema 'type) "object")
  (check-equal? (hash-ref schema 'additionalProperties) #f)
  (check-equal? (hash-ref schema 'required) '("verb" "direct" "indirect" "name"))

  (define props (hash-ref schema 'properties))
  (check-equal? (hash-ref (hash-ref props 'verb) 'type) "string")
  (check-equal? (hash-ref (hash-ref props 'verb) 'enum) (hash-ref vocab 'verbs))
  (check-equal? (hash-ref (hash-ref props 'direct) 'type) '("string" "null"))
  (check-equal? (hash-ref (hash-ref props 'indirect) 'type) '("string" "null"))
  (check-equal? (hash-ref (hash-ref props 'name) 'type) '("string" "null")))

(test-case "build-intent-system-prompt bounds context to active room"
  (define state (make-intent-test-state))
  (define prompt (build-intent-system-prompt (valid-vocabulary state)))
  (check-true (string? prompt))
  (check-true (str-contains? prompt "house-ale"))
  (check-true (str-contains? prompt "id-card"))
  (check-true (str-contains? prompt "north -> vip"))
  (check-true (str-contains? prompt "drink"))
  (check-false (str-contains? prompt "secret-vault-key")))

;; ---------------------------------------------------------------------------
;; Validation & Normalization Tests
;; ---------------------------------------------------------------------------

(test-case "validate-intent-jsexpr normalizes valid entities, exits, kinds, and names"
  (define state (make-intent-test-state))

  ;; Kind target + null slots
  (define-values (act1 err1)
    (validate-intent-jsexpr state
                            (hasheq 'verb "order"
                                    'direct "drink"
                                    'indirect 'null
                                    'name 'null)))
  (check-false err1)
  (check-equal? act1 (action 'order 'drink #f (hasheq)))

  ;; Plural kind singularized + custom name payload
  (define-values (act2 err2)
    (validate-intent-jsexpr state
                            (hasheq 'verb "order"
                                    'direct "drinks"
                                    'indirect #f
                                    'name "Gin Fizz")))
  (check-false err2)
  (check-equal? act2 (action 'order 'drink #f (hasheq 'name "Gin Fizz")))

  ;; Visible entity matched by display name + inventory item as indirect
  (define-values (act3 err3)
    (validate-intent-jsexpr state
                            (hasheq 'verb "use"
                                    'direct "ID Card"
                                    'indirect "Lefty"
                                    'name "")))
  (check-false err3)
  (check-equal? act3 (action 'use 'id-card 'lefty (hasheq)))

  ;; Exit direction / destination
  (define-values (act4 err4)
    (validate-intent-jsexpr state
                            (hasheq 'verb "go"
                                    'direct "north"
                                    'indirect #f
                                    'name #f)))
  (check-false err4)
  (check-equal? act4 (action 'go 'north #f (hasheq)))

  (define-values (act5 err5)
    (validate-intent-jsexpr state
                            (hasheq 'verb "go"
                                    'direct "vip"
                                    'indirect #f
                                    'name #f)))
  (check-false err5)
  (check-equal? act5 (action 'go 'vip #f (hasheq))))

(test-case "validate-intent-jsexpr hard-rejects hallucinated verbs, out-of-room entities, and bad JSON"
  (define state (make-intent-test-state))

  ;; Hallucinated verbs
  (define-values (v1 e1)
    (validate-intent-jsexpr state
                            (hasheq 'verb "drop_table"
                                    'direct "house-ale"
                                    'indirect #f
                                    'name #f)))
  (check-false v1)
  (check-true (string? e1))

  (define-values (v2 e2)
    (validate-intent-jsexpr state
                            (hasheq 'verb "eval"
                                    'direct #f
                                    'indirect #f
                                    'name #f)))
  (check-false v2)
  (check-true (string? e2))

  ;; Out-of-room entity (secret-vault-key is in 'vip, player is in 'bar)
  (define-values (v3 e3)
    (validate-intent-jsexpr state
                            (hasheq 'verb "take"
                                    'direct "secret-vault-key"
                                    'indirect #f
                                    'name #f)))
  (check-false v3)
  (check-true (string? e3))

  ;; Out-of-room entity in indirect slot
  (define-values (v4 e4)
    (validate-intent-jsexpr state
                            (hasheq 'verb "use"
                                    'direct "id-card"
                                    'indirect "secret-vault-key"
                                    'name #f)))
  (check-false v4)
  (check-true (string? e4))

  ;; Non-object JSON values
  (for ([bad (in-list (list "look" 42 #t '() (json-null)))])
    (define-values (vb eb) (validate-intent-jsexpr state bad))
    (check-false vb)
    (check-true (string? eb)))

  ;; Unexpected field & unsafe name payloads
  (define-values (v5 e5)
    (validate-intent-jsexpr state
                            (hasheq 'verb "look"
                                    'direct #f
                                    'indirect #f
                                    'name #f
                                    'sql "DROP TABLE things")))
  (check-false v5)
  (check-true (string? e5))

  (define-values (v6 e6)
    (validate-intent-jsexpr state
                            (hasheq 'verb "order"
                                    'direct "drink"
                                    'indirect #f
                                    'name "'; DROP TABLE things; --")))
  (check-false v6)
  (check-true (string? e6))

  (define-values (v7 e7)
    (validate-intent-jsexpr state
                            (hasheq 'verb "order"
                                    'direct "drink"
                                    'indirect #f
                                    'name "bad\nname")))
  (check-false v7)
  (check-true (string? e7)))

;; ---------------------------------------------------------------------------
;; Mocked Ollama Chat & Deterministic Fallback Tests
;; ---------------------------------------------------------------------------

(test-case "parse-intent-with-llm maps mocked streamed Ollama JSON response"
  (define state (make-intent-test-state))
  (define captured-model #f)
  (define captured-messages #f)
  (define captured-schema #f)

  (define (mock-stream-chat model messages schema)
    (set! captured-model model)
    (set! captured-messages messages)
    (set! captured-schema schema)
    (define chunks
      (list
       (hasheq 'message (hasheq 'role "assistant" 'content "{\"verb\":\"order\","))
       (hasheq 'message (hasheq 'role "assistant" 'content "\"direct\":\"drink\","))
       (hasheq 'message (hasheq 'role "assistant" 'content "\"indirect\":null,\"name\":null}"))))
    (lambda ()
      (if (null? chunks)
          eof
          (let ([head (car chunks)])
            (set! chunks (cdr chunks))
            head))))

  (define res
    (parse-intent-with-llm state
                           "pour me a drink"
                           #:model "qwen3:4b"
                           #:chat-fn mock-stream-chat))

  (check-true (intent-result-ok? res))
  (check-equal? (intent-result-source res) 'ollama)
  (check-equal? (intent-result-action res) (action 'order 'drink #f (hasheq)))
  (check-false (intent-result-error res))
  (check-equal? (intent-result-raw-json res)
                "{\"verb\":\"order\",\"direct\":\"drink\",\"indirect\":null,\"name\":null}")
  (check-equal? captured-model "qwen3:4b")
  (check-equal? (length captured-messages) 2)
  (check-equal? (hash-ref captured-schema 'type) "object"))

(test-case "parse-intent-with-llm falls back to deterministic parser on exception, bad JSON, or rejection"
  (define state (make-intent-test-state))

  ;; 1. Exception in chat-fn -> deterministic fallback succeeds
  (define res-exc
    (parse-intent-with-llm state
                           "examine House Ale"
                           #:chat-fn (lambda (_m _msgs _s)
                                       (error 'ollama "connection refused"))))
  (check-true (intent-result-ok? res-exc))
  (check-equal? (intent-result-source res-exc) 'deterministic-fallback)
  (check-equal? (intent-result-action res-exc) (action 'examine 'house-ale #f (hasheq)))
  (check-true (str-contains? (intent-result-error res-exc) "connection refused"))

  ;; 2. Malformed JSON -> deterministic fallback succeeds
  (define res-bad-json
    (parse-intent-with-llm state
                           "go north"
                           #:chat-fn (lambda (_m _msgs _s) "{not valid json")))
  (check-true (intent-result-ok? res-bad-json))
  (check-equal? (intent-result-source res-bad-json) 'deterministic-fallback)
  (check-equal? (intent-result-action res-bad-json) (action 'go 'north #f (hasheq)))
  (check-equal? (intent-result-raw-json res-bad-json) "{not valid json")

  ;; 3. Rejected hallucinated verb -> deterministic fallback succeeds
  (define res-rejected-fallback
    (parse-intent-with-llm state
                           "take house-ale"
                           #:chat-fn (lambda (_m _msgs _s)
                                       "{\"verb\":\"drop_table\",\"direct\":\"house-ale\",\"indirect\":null,\"name\":null}")))
  (check-true (intent-result-ok? res-rejected-fallback))
  (check-equal? (intent-result-source res-rejected-fallback) 'deterministic-fallback)
  (check-equal? (intent-result-action res-rejected-fallback) (action 'take 'house-ale #f (hasheq)))

  ;; 4. Rejected LLM + deterministic parser failure -> 'rejected
  (define res-total-fail
    (parse-intent-with-llm state
                           "xyzzy plugh"
                           #:chat-fn (lambda (_m _msgs _s)
                                       "{\"verb\":\"eval\",\"direct\":null,\"indirect\":null,\"name\":null}")))
  (check-false (intent-result-ok? res-total-fail))
  (check-false (intent-result-action res-total-fail))
  (check-equal? (intent-result-source res-total-fail) 'rejected)
  (check-true (string? (intent-result-error res-total-fail)))

  ;; 5. #:fallback? #f returns 'rejected directly when LLM output is invalid
  (define res-no-fallback
    (parse-intent-with-llm state
                           "examine House Ale"
                           #:fallback? #f
                           #:chat-fn (lambda (_m _msgs _s)
                                       "{\"verb\":\"take\",\"direct\":\"secret-vault-key\",\"indirect\":null,\"name\":null}")))
  (check-false (intent-result-ok? res-no-fallback))
  (check-false (intent-result-action res-no-fallback))
  (check-equal? (intent-result-source res-no-fallback) 'rejected)
  (check-true (str-contains? (intent-result-error res-no-fallback) "secret-vault-key")))
