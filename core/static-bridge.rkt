#lang racket/base

;; Portable static --target web progressive-enhancement write bridge (ADR 0037).
;; Strictly #lang racket/base (zero db, ffi/unsafe, threads, web-server, continuations).

(require "strings.rkt")

(provide
 valid-api-base-url?
 normalize-api-base-url
 build-write-bridge-endpoints
 render-bridge-form-sxml
 extract-api-endpoint-from-source)

;; ---------------------------------------------------------------------------
;; Small Portable Character & URL Validation Helpers
;; ---------------------------------------------------------------------------

(define (ascii-digit? ch)
  (define code (char->integer ch))
  (and (>= code 48) (<= code 57)))

(define (forbidden-url-char? ch)
  (define code (char->integer ch))
  (or (<= code 31)
      (= code 127)
      (and (>= code 128) (<= code 159))
      (char-whitespace? ch)
      (char=? ch #\")
      (char=? ch #\')
      (char=? ch #\`)
      (char=? ch #\<)
      (char=? ch #\>)
      (char=? ch #\\)))

(define (has-forbidden-url-char? s)
  (define len (string-length s))
  (define i 0)
  (define bad? #f)
  (run-iterative
   (lambda () (and (not bad?) (< i len)))
   (lambda ()
     (let inner ([k 0])
       (when (and (< k 32) (not bad?) (< i len))
         (if (forbidden-url-char? (string-ref s i))
             (set! bad? #t)
             (begin
               (set! i (+ i 1))
               (inner (+ k 1))))))))
  bad?)

(define (find-authority-end s start)
  (define len (string-length s))
  (define i start)
  (define done? #f)
  (run-iterative
   (lambda () (and (not done?) (< i len)))
   (lambda ()
     (let inner ([k 0])
       (when (and (< k 32) (not done?) (< i len))
         (define ch (string-ref s i))
         (if (or (char=? ch #\/)
                 (char=? ch #\?)
                 (char=? ch #\#))
             (set! done? #t)
             (begin
               (set! i (+ i 1))
               (inner (+ k 1))))))))
  i)

(define (valid-port-string? p)
  (define len (string-length p))
  (cond
    [(= len 0) #f]
    [else
     (define ok? #t)
     (define val 0)
     (define i 0)
     (run-iterative
      (lambda () (and ok? (< i len)))
      (lambda ()
        (let inner ([k 0])
          (when (and (< k 16) ok? (< i len))
            (define ch (string-ref p i))
            (cond
              [(ascii-digit? ch)
               (set! val (+ (* val 10) (- (char->integer ch) 48)))
               (when (> val 65535)
                 (set! ok? #f))
               (set! i (+ i 1))
               (inner (+ k 1))]
              [else
               (set! ok? #f)])))))
     (and ok? (>= val 1) (<= val 65535))]))

(define (valid-authority? auth)
  (define len (string-length auth))
  (cond
    [(= len 0) #f]
    ;; Reject userinfo credentials (e.g., https://u:p@host or https://token@host)
    [(bounded-find-char auth #\@ 0 len) #f]
    ;; Bracketed IPv6 literal: [::1] or [::1]:8080
    [(char=? (string-ref auth 0) #\[)
     (define close-idx (bounded-find-char auth #\] 1 len))
     (cond
       [(or (not close-idx) (= close-idx 1)) #f]
       [(= (+ close-idx 1) len) #t]
       [(and (< (+ close-idx 1) len)
             (char=? (string-ref auth (+ close-idx 1)) #\:))
        (valid-port-string? (substring auth (+ close-idx 2) len))]
       [else #f])]
    [else
     (define colon-idx (bounded-find-char auth #\: 0 len))
     (cond
       [(not colon-idx)
        ;; Host must not be empty and must not contain brackets
        (and (not (bounded-find-char auth #\[ 0 len))
             (not (bounded-find-char auth #\] 0 len)))]
       [(= colon-idx 0) #f]
       [(bounded-find-char auth #\: (+ colon-idx 1) len) #f]
       [else
        (define host (substring auth 0 colon-idx))
        (define port (substring auth (+ colon-idx 1) len))
        (and (not (bounded-find-char host #\[ 0 (string-length host)))
             (not (bounded-find-char host #\] 0 (string-length host)))
             (valid-port-string? port))])]))

(define (http-scheme-prefix-len s)
  (define len (string-length s))
  (cond
    [(and (>= len 8) (string=? (str-downcase (substring s 0 8)) "https://")) 8]
    [(and (>= len 7) (string=? (str-downcase (substring s 0 7)) "http://")) 7]
    [else #f]))

(define (valid-api-base-url? raw)
  (and (string? raw)
       (> (string-length raw) 0)
       (not (has-forbidden-url-char? raw))
       (let ([scheme-len (http-scheme-prefix-len raw)])
         (and scheme-len
              (let ([auth-end (find-authority-end raw scheme-len)])
                (and (> auth-end scheme-len)
                     (valid-authority? (substring raw scheme-len auth-end))))))))

(define (strip-trailing-slashes s)
  (define end (string-length s))
  (run-iterative
   (lambda () (and (> end 0) (char=? (string-ref s (- end 1)) #\/)))
   (lambda ()
     (let inner ([k 0])
       (when (and (< k 32) (> end 0) (char=? (string-ref s (- end 1)) #\/))
         (set! end (- end 1))
         (inner (+ k 1))))))
  (substring s 0 end))

(define (normalize-api-base-url raw)
  (cond
    [(not (string? raw)) ""]
    [else
     (define trimmed (str-trim raw))
     (cond
       [(not (valid-api-base-url? trimmed)) ""]
       [else
        (define stripped (strip-trailing-slashes trimmed))
        (if (valid-api-base-url? stripped)
            stripped
            "")])]))

;; ---------------------------------------------------------------------------
;; Endpoint Construction
;; ---------------------------------------------------------------------------

(define (safe-segment-char? ch)
  (or (char-alphabetic? ch)
      (ascii-digit? ch)
      (char=? ch #\-)
      (char=? ch #\_)))

(define (clean-site-segment raw)
  (cond
    [(not (string? raw)) ""]
    [else
     (define t (str-trim raw))
     (define len (string-length t))
     (cond
       [(= len 0) ""]
       [(or (string=? t ".") (string=? t "..")) ""]
       [else
        (define i 0)
        (define chunks '())
        (define run-start #f)
        (define need-dash? #f)
        (run-iterative
         (lambda () (< i len))
         (lambda ()
           (let inner ([k 0])
             (when (and (< k 32) (< i len))
               (define ch (string-ref t i))
               (cond
                 [(safe-segment-char? ch)
                  (unless run-start
                    (when need-dash?
                      (set! chunks (cons "-" chunks))
                      (set! need-dash? #f))
                    (set! run-start i))]
                 [else
                  (when run-start
                    (set! chunks (cons (substring t run-start i) chunks))
                    (set! run-start #f)
                    (set! need-dash? #t))])
               (set! i (+ i 1))
               (inner (+ k 1))))))
        (when run-start
          (set! chunks (cons (substring t run-start len) chunks)))
        (safe-string-append (safe-reverse chunks))])]))

(define DEFAULT-READONLY-NOTICE
  "This static site is read-only. Configure an API endpoint to enable interactive submissions.")

(define (build-write-bridge-endpoints api-base
                                      #:site-handle [handle ""]
                                      #:site-slug [slug ""])
  (define base (normalize-api-base-url api-base))
  (cond
    [(string=? base "")
     (hasheq 'enabled? #f
             'apiBase ""
             'commentAction #f
             'talkAction #f
             'voteAction #f
             'checkoutAction #f
             'readonlyNotice DEFAULT-READONLY-NOTICE)]
    [else
     (define clean-handle (clean-site-segment handle))
     (define clean-slug (clean-site-segment slug))
     (define has-site? (and (> (string-length clean-handle) 0)
                            (> (string-length clean-slug) 0)))
     (define site-prefix
       (if has-site?
           (string-append base "/api/sites/public/" clean-handle "/" clean-slug)
           #f))
     (hasheq 'enabled? #t
             'apiBase base
             'commentAction (if site-prefix
                                (string-append site-prefix "/comment")
                                (string-append base "/api/comment"))
             'talkAction (if site-prefix
                             (string-append site-prefix "/talk")
                             (string-append base "/api/talk"))
             'voteAction (string-append base "/api/votes")
             'checkoutAction (if site-prefix
                                 (string-append site-prefix "/checkout")
                                 (string-append base "/shop/checkout"))
             'readonlyNotice "")]))

;; ---------------------------------------------------------------------------
;; Zero-JS HTML5 Progressive-Enhancement Form Renderer (SXML)
;; ---------------------------------------------------------------------------

(define (normalize-form-kind kind)
  (define s
    (cond
      [(symbol? kind) (str-downcase (symbol->string kind))]
      [(string? kind) (str-downcase (str-trim kind))]
      [else ""]))
  (cond
    [(or (string=? s "comment") (string=? s "comments")) 'comment]
    [(or (string=? s "talk") (string=? s "talk-note") (string=? s "talknote")) 'talk]
    [(or (string=? s "vote") (string=? s "votes")) 'vote]
    [(or (string=? s "checkout") (string=? s "cart")) 'checkout]
    [else (error 'render-bridge-form-sxml "unknown bridge form kind: ~s" kind)]))

(define (readonly-notice-for-kind k)
  (case k
    [(comment)
     "Comments are read-only in this static build. Configure an API endpoint to enable submissions."]
    [(talk)
     "Talk page notes are read-only in this static build. Configure an API endpoint to enable submissions."]
    [(vote)
     "Voting is read-only in this static build. Configure an API endpoint to enable submissions."]
    [(checkout)
     "Checkout is unavailable in this static build. Configure an API endpoint to enable orders."]
    [else DEFAULT-READONLY-NOTICE]))

(define (hidden-input-if-present name val)
  (if (and (string? val) (> (string-length (str-trim val)) 0))
      (list `(input (@ (type "hidden") (name ,name) (value ,(str-trim val)))))
      '()))

(define (wrap-fieldset-if-heading heading controls)
  (if (and (string? heading) (> (string-length (str-trim heading)) 0))
      (list (cons 'fieldset (cons `(legend ,(str-trim heading)) controls)))
      controls))

(define (render-bridge-form-sxml kind
                                 api-base
                                 #:site-handle [handle ""]
                                 #:site-slug [slug ""]
                                 #:target-slug [target-slug ""]
                                 #:item-id [item-id ""]
                                 #:id-prefix [id-prefix #f]
                                 #:heading [heading #f])
  (define norm-kind (normalize-form-kind kind))
  (define endpoints
    (build-write-bridge-endpoints api-base #:site-handle handle #:site-slug slug))
  (cond
    [(not (hash-ref endpoints 'enabled? #f))
     `(p (@ (class "static-readonly-notice")
            (role "note"))
         ,(readonly-notice-for-kind norm-kind))]
    [else
     (define pfx
       (let ([raw (if (and (string? id-prefix) (> (string-length (str-trim id-prefix)) 0))
                      (clean-site-segment id-prefix)
                      "")])
         (if (string=? raw "")
             (string-append "bridge-" (symbol->string norm-kind))
             raw)))
     (define (field-id suffix)
       (string-append pfx "-" suffix))
     (case norm-kind
       [(comment)
        (define action (hash-ref endpoints 'commentAction))
        (define author-id (field-id "author"))
        (define body-id (field-id "body"))
        (define controls
          (safe-append
           (hidden-input-if-present "targetSlug" target-slug)
           (list
            `(div (@ (class "bridge-field"))
                  (label (@ (for ,author-id)) "Name")
                  (input (@ (id ,author-id)
                            (name "author")
                            (type "text")
                            (autocomplete "name")
                            (required "required"))))
            `(div (@ (class "bridge-field"))
                  (label (@ (for ,body-id)) "Comment")
                  (textarea (@ (id ,body-id)
                               (name "body")
                               (rows "4")
                               (required "required"))
                            ""))
            `(button (@ (type "submit") (class "bridge-submit")) "Post comment"))))
        `(form (@ (class "static-bridge-form static-bridge-comment")
                  (method "post")
                  (action ,action)
                  (aria-label "Post a comment"))
               ,@(wrap-fieldset-if-heading heading controls))]
       [(talk)
        (define action (hash-ref endpoints 'talkAction))
        (define author-id (field-id "author"))
        (define body-id (field-id "body"))
        (define controls
          (safe-append
           (hidden-input-if-present "targetSlug" target-slug)
           (list
            `(div (@ (class "bridge-field"))
                  (label (@ (for ,author-id)) "Name")
                  (input (@ (id ,author-id)
                            (name "author")
                            (type "text")
                            (autocomplete "name")
                            (required "required"))))
            `(div (@ (class "bridge-field"))
                  (label (@ (for ,body-id)) "Talk note")
                  (textarea (@ (id ,body-id)
                               (name "body")
                               (rows "4")
                               (required "required"))
                            ""))
            `(button (@ (type "submit") (class "bridge-submit")) "Add talk note"))))
        `(form (@ (class "static-bridge-form static-bridge-talk")
                  (method "post")
                  (action ,action)
                  (aria-label "Add a talk page note"))
               ,@(wrap-fieldset-if-heading heading controls))]
       [(vote)
        (define action (hash-ref endpoints 'voteAction))
        (define dir-id (field-id "direction"))
        (define controls
          (safe-append
           (hidden-input-if-present "itemId" item-id)
           (safe-append
            (hidden-input-if-present "targetSlug" target-slug)
            (list
             `(div (@ (class "bridge-field"))
                   (label (@ (for ,dir-id)) "Vote")
                   (select (@ (id ,dir-id)
                              (name "direction"))
                           (option (@ (value "up")) "Upvote")
                           (option (@ (value "down")) "Downvote")))
             `(button (@ (type "submit") (class "bridge-submit")) "Submit vote")))))
        `(form (@ (class "static-bridge-form static-bridge-vote")
                  (method "post")
                  (action ,action)
                  (aria-label "Submit a vote"))
               ,@(wrap-fieldset-if-heading heading controls))]
       [(checkout)
        (define action (hash-ref endpoints 'checkoutAction))
        (define name-id (field-id "name"))
        (define email-id (field-id "email"))
        (define qty-id (field-id "quantity"))
        (define controls
          (safe-append
           (hidden-input-if-present "itemId" item-id)
           (safe-append
            (hidden-input-if-present "targetSlug" target-slug)
            (list
             `(div (@ (class "bridge-field"))
                   (label (@ (for ,name-id)) "Full name")
                   (input (@ (id ,name-id)
                             (name "name")
                             (type "text")
                             (autocomplete "name")
                             (required "required"))))
             `(div (@ (class "bridge-field"))
                   (label (@ (for ,email-id)) "Email")
                   (input (@ (id ,email-id)
                             (name "email")
                             (type "email")
                             (autocomplete "email")
                             (required "required"))))
             `(div (@ (class "bridge-field"))
                   (label (@ (for ,qty-id)) "Quantity")
                   (input (@ (id ,qty-id)
                             (name "quantity")
                             (type "number")
                             (min "1")
                             (value "1")
                             (required "required"))))
             `(button (@ (type "submit") (class "bridge-submit")) "Complete checkout")))))
        `(form (@ (class "static-bridge-form static-bridge-checkout")
                  (method "post")
                  (action ,action)
                  (aria-label "Checkout"))
               ,@(wrap-fieldset-if-heading heading controls))])]))

;; ---------------------------------------------------------------------------
;; Lightweight Source Scanner for `Api endpoint is "https://...".`
;; ---------------------------------------------------------------------------

(define (comment-line? trimmed)
  (or (str-prefix? trimmed "#")
      (str-prefix? trimmed ";")
      (str-prefix? trimmed "//")))

(define (update-string-state line in-string?)
  (define len (string-length line))
  (define i 0)
  (define state in-string?)
  (define escaped? #f)
  (run-iterative
   (lambda () (< i len))
   (lambda ()
     (let inner ([k 0])
       (when (and (< k 32) (< i len))
         (define ch (string-ref line i))
         (cond
           [state
            (cond
              [escaped? (set! escaped? #f)]
              [(char=? ch #\\) (set! escaped? #t)]
              [(char=? ch #\") (set! state #f)])]
           [(char=? ch #\")
            (set! state #t)])
         (set! i (+ i 1))
         (inner (+ k 1))))))
  state)

(define (match-api-endpoint-line trimmed)
  (define lower (str-downcase trimmed))
  (define prefix "api endpoint is ")
  (cond
    [(not (str-prefix? lower prefix)) 'no-match]
    [else
     (define after (str-trim (substring trimmed (string-length prefix))))
     (define len (string-length after))
     (cond
       [(or (= len 0) (not (char=? (string-ref after 0) #\"))) 'invalid]
       [else
        (define close-idx (bounded-find-char after #\" 1 len))
        (cond
          [(not close-idx) 'invalid]
          [else
           (define raw-url (substring after 1 close-idx))
           (define trailing (str-trim (substring after (+ close-idx 1) len)))
           (if (or (string=? trailing "") (string=? trailing "."))
               raw-url
               'invalid)])])]))

(define (extract-api-endpoint-from-source src)
  (cond
    [(not (string? src)) #f]
    [else
     (define lines (str-split-char src #\newline))
     (define cur lines)
     (define in-string? #f)
     (define found #f)
     (run-iterative
      (lambda () (pair? cur))
      (lambda ()
        (let inner ([k 0])
          (when (and (< k 32) (pair? cur))
            (define line (car cur))
            (set! cur (cdr cur))
            (define trimmed (str-trim line))
            (cond
              [in-string?
               (set! in-string? (update-string-state line #t))]
              [(or (string=? trimmed "") (comment-line? trimmed))
               (void)]
              [else
               (define hit (match-api-endpoint-line trimmed))
               (cond
                 [(string? hit)
                  (define norm (normalize-api-base-url hit))
                  (set! found (if (string=? norm "") #f norm))]
                 [(eq? hit 'invalid)
                  (set! found #f)])
               (set! in-string? (update-string-state line #f))])
            (inner (+ k 1))))))
     found]))
