#lang racket/base

;; Translator-only multimodal voice/text -> #lang lsl authoring patch generator (ADR 0036).
;; Every proposed patch MUST pass compile-lsl-source and format-lsl-source before use.
;; Never emit JavaScript, SQL, HTML, or direct state mutations.

(require racket/list
         racket/string
         "../../core/lsl-compiler.rkt")

(provide
 build-author-patch-prompt
 deterministic-author-patch
 propose-author-patch)

;; ---------------------------------------------------------------------------
;; Prompt & Safety Guards
;; ---------------------------------------------------------------------------

(define (build-author-patch-prompt current-source instruction)
  (define src (if (string? current-source) current-source ""))
  (define inst (if (string? instruction) (string-trim instruction) ""))
  (string-append
   "You translate an authoring instruction into an updated #lang lsl world file.\n"
   "Rules:\n"
   "- Output ONLY the complete updated #lang lsl source.\n"
   "- Do NOT include markdown fences, commentary, prose, HTML, JavaScript, or SQL.\n"
   "- Preserve unrelated existing statements verbatim.\n"
   "- Every statement must end with a period '.' and obey #lang lsl grammar.\n\n"
   "Current #lang lsl source:\n"
   src "\n\n"
   "Authoring instruction:\n"
   inst "\n"))

(define unsafe-pattern-specs
  (list
   (cons #px"(?i:<script\\b)" "Disallowed <script> tag in proposal.")
   (cons #px"(?i:</script\\b)" "Disallowed </script> tag in proposal.")
   (cons #px"(?i:\\bjavascript\\s*:)" "Disallowed javascript: URI in proposal.")
   (cons #px"(?i:\\bon(?:error|load|click)\\s*=)" "Disallowed inline event handler in proposal.")
   (cons #px"(?i:\\beval\\s*\\()" "Disallowed eval() call in proposal.")
   (cons #px"(?i:\\bnew\\s+Function\\b)" "Disallowed Function constructor in proposal.")
   (cons #px"(?i:\\b(?:innerHTML|outerHTML|insertAdjacentHTML)\\b)" "Disallowed raw HTML DOM mutation in proposal.")
   (cons #px"(?i:\\bDROP\\s+TABLE\\b)" "Disallowed SQL DROP TABLE in proposal.")
   (cons #px"(?i:\\bDELETE\\s+FROM\\b)" "Disallowed SQL DELETE FROM in proposal.")
   (cons #px"(?i:\\bINSERT\\s+INTO\\b)" "Disallowed SQL INSERT INTO in proposal.")
   (cons #px"(?i:\\bALTER\\s+TABLE\\b)" "Disallowed SQL ALTER TABLE in proposal.")
   (cons #px"(?i:\\bTRUNCATE\\s+TABLE\\b)" "Disallowed SQL TRUNCATE TABLE in proposal.")
   (cons #px"(?i:\\bSELECT\\b[\\s\\S]{0,80}\\bFROM\\b)" "Disallowed SQL SELECT ... FROM in proposal.")
   (cons #px"(?i:\\bUPDATE\\b[\\s\\S]{0,60}\\bSET\\b)" "Disallowed SQL UPDATE ... SET in proposal.")))

(define (find-unsafe-patterns text)
  (for/list ([spec (in-list unsafe-pattern-specs)]
             #:when (regexp-match? (car spec) text))
    (cdr spec)))

;; ---------------------------------------------------------------------------
;; Normalization & Patch Insertion Helpers
;; ---------------------------------------------------------------------------

(define (strip-outer-quotes s)
  (define trimmed (string-trim s))
  (define len (string-length trimmed))
  (if (and (>= len 2)
           (or (and (char=? (string-ref trimmed 0) #\")
                    (char=? (string-ref trimmed (- len 1)) #\"))
               (and (char=? (string-ref trimmed 0) #\')
                    (char=? (string-ref trimmed (- len 1)) #\'))))
      (substring trimmed 1 (- len 1))
      trimmed))

(define (strip-trailing-dot s)
  (define trimmed (string-trim s))
  (define len (string-length trimmed))
  (if (and (> len 0) (char=? (string-ref trimmed (- len 1)) #\.))
      (string-trim (substring trimmed 0 (- len 1)))
      trimmed))

(define (escape-lsl-string s)
  (define single-line (regexp-replace* #rx"[\r\n]+" s " "))
  (define esc-bs (regexp-replace* #rx"\\\\" single-line "\\\\\\\\"))
  (regexp-replace* #rx"\"" esc-bs "\\\\\""))

(define (normalize-route raw-route)
  (define clean (strip-outer-quotes (strip-trailing-dot raw-route)))
  (cond
    [(string=? clean "") "/"]
    [(string-prefix? clean "/") clean]
    [else (string-append "/" clean)]))

(define (normalize-design-preset raw-preset)
  (define clean (string-downcase (strip-outer-quotes (strip-trailing-dot raw-preset))))
  (cond
    [(or (string=? clean "zen garden")
         (string=? clean "zen-garden")
         (string=? clean "zengarden"))
     "zengarden"]
    [else clean]))

(define (normalize-kind-name raw)
  (define clean (strip-trailing-dot raw))
  (define no-article (regexp-replace #px"(?i:^(?:a|an|the)\\s+)" clean ""))
  (string-trim no-article))

(define (ensure-trailing-newline s)
  (cond
    [(string=? s "") ""]
    [(string-suffix? s "\n") s]
    [else (string-append s "\n")]))

(define (split-lines s)
  (if (string=? s "")
      '()
      (string-split (regexp-replace* #rx"\r\n" s "\n") "\n")))

(define (join-lines lines)
  (if (null? lines)
      ""
      (string-append (string-join lines "\n") "\n")))

(define (source-contains-ci? source needle)
  (string-contains? (string-downcase source) (string-downcase needle)))

(define (append-statement source stmt)
  (if (source-contains-ci? source stmt)
      source
      (let ([base (string-trim source #:left? #f)])
        (if (string=? base "")
            (string-append stmt "\n")
            (string-append base "\n" stmt "\n")))))

(define (replace-or-insert-line source match-rx new-line after-rx-list)
  (define lines (split-lines source))
  (define replaced? #f)
  (define updated
    (for/list ([line (in-list lines)])
      (if (and (not replaced?) (regexp-match? match-rx line))
          (begin (set! replaced? #t) new-line)
          line)))
  (cond
    [replaced? (join-lines updated)]
    [(null? lines) (string-append new-line "\n")]
    [else
     (define insert-idx
       (for/fold ([best #f])
                 ([rx (in-list after-rx-list)]
                  #:break best)
         (for/fold ([last-idx #f])
                   ([line (in-list lines)]
                    [i (in-naturals)])
           (if (regexp-match? rx line) i last-idx))))
     (cond
       [insert-idx
        (join-lines
         (append (take lines (+ insert-idx 1))
                 (list new-line)
                 (drop lines (+ insert-idx 1))))]
       [else
        (join-lines (cons new-line lines))])]))

(define (insert-talkable-statement source kind-name)
  (define stmt (string-append "A " kind-name " is talkable."))
  (cond
    [(source-contains-ci? source stmt) source]
    [else
     (define lines (split-lines source))
     (define kind-rx
       (pregexp (string-append "(?i:^\\s*(?:A|An)\\s+" (regexp-quote kind-name) "\\s+is\\s+a\\s+kind\\b)")))
     (define any-kind-rx #px"(?i:^\\s*(?:A|An)\\s+\\S+\\s+is\\s+a\\s+kind\\b)")
     (define include-rx #px"(?i:^\\s*Include\\s+\")")
     (define insert-idx
       (or (for/fold ([last-idx #f]) ([line (in-list lines)] [i (in-naturals)])
             (if (regexp-match? kind-rx line) i last-idx))
           (for/fold ([last-idx #f]) ([line (in-list lines)] [i (in-naturals)])
             (if (regexp-match? any-kind-rx line) i last-idx))
           (for/fold ([last-idx #f]) ([line (in-list lines)] [i (in-naturals)])
             (if (regexp-match? include-rx line) i last-idx))))
     (if insert-idx
         (join-lines
          (append (take lines (+ insert-idx 1))
                  (list stmt)
                  (drop lines (+ insert-idx 1))))
         (append-statement source stmt))]))

(define (make-patch-result ok? source diff-summary errors used-llm?)
  (hasheq 'ok ok?
          'source source
          'diffSummary diff-summary
          'errors errors
          'usedLlm? used-llm?))

(define (format-compile-errors errs)
  (for/list ([e (in-list (if (list? errs) errs '()))])
    (if (lsl-compile-error? e)
        (string-append "Line "
                       (number->string (lsl-compile-error-line e))
                       ":"
                       (number->string (lsl-compile-error-column e))
                       " "
                       (lsl-compile-error-message e))
        (format "~a" e))))

;; ---------------------------------------------------------------------------
;; Deterministic Authoring Patch Translator
;; ---------------------------------------------------------------------------

(define (deterministic-author-patch current-source instruction)
  (define src (if (string? current-source) (ensure-trailing-newline current-source) ""))
  (define inst (if (string? instruction) (string-trim instruction) ""))
  (cond
    [(string=? inst "")
     (make-patch-result #f src "" (list "Instruction must not be empty.") #f)]

    ;; 1. Add talk page to <Kind> / make <Kind> talkable
    [(or (regexp-match #px"(?i:^add\\s+(?:a\\s+)?talk\\s+page\\s+to\\s+(.+?)\\.?$)" inst)
         (regexp-match #px"(?i:^make\\s+(.+?)\\s+talkable\\.?$)" inst))
     => (lambda (m)
          (define kind-name (normalize-kind-name (cadr m)))
          (if (string=? kind-name "")
              (make-patch-result #f src "" (list "Missing kind name for talk page.") #f)
              (let ([next (insert-talkable-statement src kind-name)])
                (make-patch-result
                 #t
                 next
                 (string-append "Added talk page trait to " kind-name ".")
                 '()
                 #f))))]

    ;; 2a. Lock editing on <route> to <role>
    [(regexp-match #px"(?i:^lock\\s+(?:editing\\s+)?on\\s+(\"?/[^\\s\"]+\"?|\"[^\"]+\")\\s+to\\s+([A-Za-z][A-Za-z0-9_-]*)\\.?$)" inst)
     => (lambda (m)
          (define route (normalize-route (cadr m)))
          (define role (string-downcase (string-trim (caddr m))))
          (define stmt (string-append "Allow " role " to update on \"" (escape-lsl-string route) "\"."))
          (make-patch-result
           #t
           (append-statement src stmt)
           (string-append "Locked editing on \"" route "\" to " role ".")
           '()
           #f))]

    ;; 2b. Lock <Room> to <role> / Lock editing in <Room> to <role>
    [(regexp-match #px"(?i:^lock\\s+(?:editing\\s+in\\s+)?(.+?)\\s+to\\s+([A-Za-z][A-Za-z0-9_-]*)\\.?$)" inst)
     => (lambda (m)
          (define room-name (strip-trailing-dot (cadr m)))
          (define role (string-downcase (string-trim (caddr m))))
          (define stmt (string-append "Allow " role " to update in " room-name "."))
          (make-patch-result
           #t
           (append-statement src stmt)
           (string-append "Locked editing in " room-name " to " role ".")
           '()
           #f))]

    ;; 3a. Use zen garden theme / switch to zen garden
    [(regexp-match? #px"(?i:^(?:use|switch\\s+(?:design\\s+)?to)\\s+(?:the\\s+)?zen[\\s-]?garden(?:\\s+(?:theme|design))?\\.?$)" inst)
     (let* ([stmt "Design is \"zengarden\"."]
            [next (replace-or-insert-line
                   src
                   #px"(?i:^\\s*Design\\s+is\\s+\")"
                   stmt
                   (list #px"(?i:^\\s*Subtitle\\s+is\\s+)"
                         #px"(?i:^\\s*Title\\s+is\\s+)"
                         #px"(?i:^\\s*Include\\s+)"
                         #px"^\\s*#lang\\s+lsl\\b"))])
       (make-patch-result #t next "Switched design preset to \"zengarden\"." '() #f))]

    ;; 3b. Switch design to <preset> / set design to <preset> / use <preset> theme
    [(or (regexp-match #px"(?i:^(?:switch|set|change)\\s+design\\s+to\\s+(.+?)\\.?$)" inst)
         (regexp-match #px"(?i:^use\\s+(?:the\\s+)?(.+?)\\s+(?:theme|design)\\.?$)" inst))
     => (lambda (m)
          (define preset (normalize-design-preset (cadr m)))
          (if (string=? preset "")
              (make-patch-result #f src "" (list "Missing design preset name.") #f)
              (let* ([stmt (string-append "Design is \"" (escape-lsl-string preset) "\".")]
                     [next (replace-or-insert-line
                            src
                            #px"(?i:^\\s*Design\\s+is\\s+\")"
                            stmt
                            (list #px"(?i:^\\s*Subtitle\\s+is\\s+)"
                                  #px"(?i:^\\s*Title\\s+is\\s+)"
                                  #px"(?i:^\\s*Include\\s+)"
                                  #px"^\\s*#lang\\s+lsl\\b"))])
                (make-patch-result
                 #t
                 next
                 (string-append "Switched design preset to \"" preset "\".")
                 '()
                 #f))))]

    ;; 4. Add room <Name> at <route>
    [(regexp-match #px"(?i:^add\\s+(?:a\\s+)?(?:new\\s+)?room\\s+(.+?)\\s+at\\s+(\"?[^\\s\"]+\"?|\"[^\"]+\")\\.?$)" inst)
     => (lambda (m)
          (define room-name (strip-trailing-dot (cadr m)))
          (define route (normalize-route (caddr m)))
          (define stmt (string-append room-name " is a room at \"" (escape-lsl-string route) "\"."))
          (make-patch-result
           #t
           (append-statement src stmt)
           (string-append "Added room " room-name " at \"" route "\".")
           '()
           #f))]

    ;; 5a. Set subtitle to <Text>
    [(regexp-match #px"(?i:^set\\s+subtitle\\s+to\\s+(.+)$)" inst)
     => (lambda (m)
          (define raw-val (string-trim (cadr m)))
          (define clean (if (and (string-prefix? raw-val "\"") (string-suffix? raw-val "\"."))
                            (strip-outer-quotes (substring raw-val 0 (- (string-length raw-val) 1)))
                            (strip-outer-quotes (strip-trailing-dot raw-val))))
          (define escaped (escape-lsl-string clean))
          (define stmt (string-append "Subtitle is \"" escaped "\"."))
          (define next
            (replace-or-insert-line
             src
             #px"(?i:^\\s*Subtitle\\s+is\\s+\")"
             stmt
             (list #px"(?i:^\\s*Title\\s+is\\s+)"
                   #px"(?i:^\\s*Include\\s+)"
                   #px"^\\s*#lang\\s+lsl\\b")))
          (make-patch-result
           #t
           next
           (string-append "Set subtitle to \"" escaped "\".")
           '()
           #f))]

    ;; 5b. Set title to <Text>
    [(regexp-match #px"(?i:^set\\s+title\\s+to\\s+(.+)$)" inst)
     => (lambda (m)
          (define raw-val (string-trim (cadr m)))
          (define clean (if (and (string-prefix? raw-val "\"") (string-suffix? raw-val "\"."))
                            (strip-outer-quotes (substring raw-val 0 (- (string-length raw-val) 1)))
                            (strip-outer-quotes (strip-trailing-dot raw-val))))
          (define escaped (escape-lsl-string clean))
          (define stmt (string-append "Title is \"" escaped "\"."))
          (define next
            (replace-or-insert-line
             src
             #px"(?i:^\\s*Title\\s+is\\s+\")"
             stmt
             (list #px"(?i:^\\s*Include\\s+)"
                   #px"^\\s*#lang\\s+lsl\\b")))
          (make-patch-result
           #t
           next
           (string-append "Set title to \"" escaped "\".")
           '()
           #f))]

    [else
     (make-patch-result
      #f
      src
      ""
      (list "No deterministic authoring patch rule matched this instruction.")
      #f)]))

;; ---------------------------------------------------------------------------
;; Strict Validated Patch Proposal Pipeline
;; ---------------------------------------------------------------------------

(define (validate-and-format-candidate candidate summary used-llm?)
  (cond
    [(or (not (string? candidate)) (string=? (string-trim candidate) ""))
     (make-patch-result #f "" summary (list "Proposed #lang lsl source is empty.") used-llm?)]
    [else
     (define unsafe (find-unsafe-patterns candidate))
     (cond
       [(pair? unsafe)
        (make-patch-result #f candidate summary unsafe used-llm?)]
       [else
        (define comp (compile-lsl-source candidate))
        (cond
          [(not (lsl-compile-result-ok? comp))
           (make-patch-result #f
                              candidate
                              summary
                              (format-compile-errors (lsl-compile-result-errors comp))
                              used-llm?)]
          [else
           (define fmt (format-lsl-source candidate))
           (cond
             [(not (lsl-format-result-ok? fmt))
              (make-patch-result #f
                                 candidate
                                 summary
                                 (format-compile-errors (lsl-format-result-errors fmt))
                                 used-llm?)]
             [else
              (define formatted-text (lsl-format-result-text fmt))
              (define fmt-unsafe (find-unsafe-patterns formatted-text))
              (if (pair? fmt-unsafe)
                  (make-patch-result #f formatted-text summary fmt-unsafe used-llm?)
                  (make-patch-result #t formatted-text summary '() used-llm?))])])])]))

(define (propose-author-patch current-source instruction #:llm-fn [llm-fn #f])
  (define src (if (string? current-source) current-source ""))
  (define inst (if (string? instruction) (string-trim instruction) ""))
  (cond
    [(string=? inst "")
     (make-patch-result #f src "" (list "Instruction must not be empty.") #f)]
    [else
     (define det (deterministic-author-patch src inst))
     (cond
       [(hash-ref det 'ok #f)
        (validate-and-format-candidate
         (hash-ref det 'source "")
         (hash-ref det 'diffSummary "Applied deterministic authoring patch.")
         #f)]
       [(procedure? llm-fn)
        (define prompt (build-author-patch-prompt src inst))
        (define-values (candidate err)
          (with-handlers ([exn:fail? (lambda (e) (values #f (exn-message e)))])
            (define raw (llm-fn prompt))
            (cond
              [(string? raw) (values raw #f)]
              [(and (hash? raw) (string? (hash-ref raw 'source #f)))
               (values (hash-ref raw 'source) #f)]
              [(not raw) (values #f "LLM translator returned no patch.")]
              [else (values #f "Unexpected LLM translator output.")])))
        (if err
            (make-patch-result #f src "" (list err) #t)
            (validate-and-format-candidate
             candidate
             "Proposed patch translated by LLM."
             #t))]
       [else
        (make-patch-result
         #f
         src
         ""
         (hash-ref det 'errors (list "No matching patch rule and no LLM translator configured."))
         #f)])]))
