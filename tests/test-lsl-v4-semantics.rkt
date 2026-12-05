#lang racket/base

(require rackunit
         racket/string
         "../core/world.rkt"
         "../core/actions.rkt"
         "../core/rulebooks.rkt"
         "../core/lsl-compiler.rkt"
         "../lang/reader.rkt")

(test-case "lang/reader delegates directly to core/lsl-compiler without lsl/lang/expander"
  (define src
    "#lang lsl\nTitle is \"Unified Reader\".\nA Note is a kind of content.\nA Note has a text called body.\nStudy is a room at \"/study\".\nDraft Note is a Note in Study with body \"Hello\".\nThe player starts in Study.\n")
  (define stx (read-syntax 'unified-test (open-input-string src)))
  (define d (syntax->datum stx))
  (check-equal? (car d) 'module)
  (check-not-equal? (caddr d) 'lsl/lang/expander)

  ;; Evaluate reader module in isolated namespace attached to lsl/core/world
  (define parent-ns (current-namespace))
  (define ns (make-base-namespace))
  (define spec
    (parameterize ([current-namespace ns])
      (namespace-attach-module parent-ns "../core/world.rkt")
      (eval stx)
      (dynamic-require ''lsl-world 'world-spec)))
  (check-true (world-spec? spec))
  (check-equal? (world-spec-title spec) "Unified Reader")
  (check-true (world-kind-is-a? spec 'note 'content))
  (check-true (world-kind-is-a? spec 'note 'thing)))

(test-case "v4 entity-field conditions, set prop of target, relate/unrelate, and record revision"
  (define src
    (string-append
     "#lang lsl\n"
     "Title is \"Wiki v4\".\n"
     "A Page is a kind of content.\n"
     "A Page has a required unique slug called slug and a text called title and a markdown called body and a boolean called published and a number called score.\n"
     "A Tag is a kind of thing.\n"
     "A Tag has a text called name.\n"
     "Tagging relates various Tags to various Pages.\n"
     "Archive is a room at \"/archive\".\n"
     "CoreTag is a Tag in Archive with name \"architecture\".\n"
     "Main Page is a Page in Archive with slug \"main-page\" and title \"Main\" and body \"v1\" and published false and score 15.\n"
     "The player starts in Archive.\n"
     "Check examining a Page when target's published is false: say \"Unpublished draft preview.\".\n"
     "Report examining a Page when target's score is greater than 10: say \"High priority ([score of target]).\".\n"
     "Carry out using a Page: set published of target to true and relate target to CoreTag via Tagging and say \"Published [title of target].\".\n"
     "Carry out updating a Page: record revision and say \"Saved revision for [title of target].\".\n"
     "Carry out dropping a Page: unrelate target from CoreTag via Tagging and say \"Untagged [title of target].\".\n"))
  (define cr (compile-lsl-source src))
  (check-true (lsl-compile-result-ok? cr) (format "~a" (lsl-compile-result-errors cr)))
  (define s0 (make-initial-state (lsl-compile-result-spec cr)))

  ;; Scene exposes isContent boolean for content vs stage props
  (define scene0 (build-scene-data s0))
  (define all-things0 (hash-ref scene0 "allThings"))
  (define main-scene (for/first ([t (in-list all-things0)] #:when (equal? (hash-ref t "id") "main-page")) t))
  (define tag-scene (for/first ([t (in-list all-things0)] #:when (equal? (hash-ref t "id") "coretag")) t))
  (check-true (hash-ref main-scene "isContent"))
  (check-false (hash-ref tag-scene "isContent"))

  ;; Examine evaluates field condition + template
  (define ex-res (execute-action s0 (action 'examine 'main-page #f (hasheq))))
  (check-true (action-result-ok? ex-res))
  (define ex-msg (string-join (action-result-messages ex-res) " "))
  (check-true (string-contains? ex-msg "Unpublished draft preview."))
  (check-true (string-contains? ex-msg "High priority (15)."))

  ;; Use mutates property on target and creates relation edge
  (define use-res (execute-action (action-result-state ex-res) (action 'use 'main-page #f (hasheq))))
  (check-true (action-result-ok? use-res))
  (define s1 (action-result-state use-res))
  (check-true (hash-ref (thing-inst-properties (world-get-thing s1 'main-page)) 'published))
  (check-not-false (member 'main-page (world-related-to s1 'tagging 'coretag)))
  (check-true (string-contains? (string-join (action-result-messages use-res) " ") "Published Main."))

  ;; Drop unrelates target from CoreTag via Tagging
  (define drop-res (execute-action s1 (action 'drop 'main-page #f (hasheq))))
  (check-true (action-result-ok? drop-res))
  (check-false (member 'main-page (world-related-to (action-result-state drop-res) 'tagging 'coretag)))
  (check-true (string-contains? (string-join (action-result-messages drop-res) " ") "Untagged Main."))

  ;; Update records revision snapshot before mutating
  (define upd-res (execute-action s1 (action 'update 'main-page #f (hasheq 'body "v2"))))
  (check-true (action-result-ok? upd-res))
  (define s2 (action-result-state upd-res))
  (define revs (world-entity-revisions s2 'main-page))
  (check-equal? (length revs) 1)
  (check-equal? (hash-ref (hash-ref (car revs) "properties") "body") "v1")

  ;; Round-trip serialization preserves revisions & timestamps
  (define restored (data->world-state (world-state-spec s2) (world-state->data s2)))
  (check-equal? (length (world-entity-revisions restored 'main-page)) 1))
