#lang racket/base

;; Portable Positive-Security WAF Policy Compiler, Evaluator, Training Sampler,
;; and Caddy / Cloudflare Ruleset Exporters.
;; Strictly #lang racket/base (zero ffi/unsafe, RacketScript ES6 compatible).

(require "strings.rkt"
         "world.rkt"
         "validation.rkt")

(provide
 (struct-out waf-route-rule)
 (struct-out waf-policy)
 (struct-out waf-request)
 (struct-out waf-decision)
 (struct-out waf-shape)

 waf-valid-modes
 waf-default-mode
 waf-default-scripts
 waf-supported-extra-scripts
 waf-normalize-mode

 make-waf-request
 compile-waf-policy
 waf-policy-with-mode
 waf-policy->data
 data->waf-policy
 waf-shape->data
 data->waf-shape

 waf-check-ascii-safe-text
 safe-catalog-slug-segment?
 waf-check-unicode-text
 waf-detect-scripts
 waf-redact-headers
 waf-redact-query-pairs
 waf-sensitive-key?

 waf-extract-shape
 waf-evaluate-request
 waf-merge-learned-shapes

 waf-policy->caddy-snippet
 waf-policy->cf-ruleset-json)

;; ---------------------------------------------------------------------------
;; Core Structs & Constants
;; ---------------------------------------------------------------------------

(struct waf-route-rule (pattern methods query-keys form-keys max-body-bytes) #:transparent)

(struct waf-policy
  (world-title
   version
   mode
   routes
   allowed-methods
   allowed-scripts
   max-path-length
   max-query-length
   max-header-count
   max-header-length
   max-body-bytes
   max-json-depth
   learned-shapes)
  #:transparent)

(struct waf-request
  (method
   raw-path
   query-pairs
   headers
   content-type
   body-bytes
   body-text
   body-keys
   json-depth)
  #:transparent)

(struct waf-decision
  (allow?
   status
   rule-id
   reason
   mode
   event-hash)
  #:transparent)

(struct waf-shape
  (fingerprint
   method
   route-template
   query-keys
   content-type
   form-keys
   body-bytes
   observed-scripts)
  #:transparent)

(define waf-valid-modes '("off" "shadow" "learn" "enforce"))
(define waf-default-mode "enforce")
(define waf-default-scripts '("Latin" "Common"))
(define waf-supported-extra-scripts '("Arabic" "Greek" "Cyrillic" "CJK"))
(define waf-standard-methods '("GET" "HEAD" "POST" "PUT" "PATCH" "DELETE" "OPTIONS"))

(define default-max-path-length 512)
(define default-max-query-length 1024)
(define default-max-header-count 64)
(define default-max-header-length 8192)
(define default-max-body-bytes 262144)
(define default-max-voice-bytes (* 10 1024 1024))
(define default-max-json-depth 12)
(define max-learned-body-cap (* 10 1024 1024))

(define (waf-normalize-mode m)
  (define s
    (cond
      [(string? m) (str-downcase (str-trim m))]
      [(symbol? m) (str-downcase (str-trim (symbol->string m)))]
      [else ""]))
  (if (member s waf-valid-modes) s waf-default-mode))

;; ---------------------------------------------------------------------------
;; Small Portable Utilities
;; ---------------------------------------------------------------------------

(define (str-upcase-ascii s)
  (define len (string-length s))
  (define out (make-string len #\space))
  (define i 0)
  (run-iterative
   (lambda () (< i len))
   (lambda ()
     (let inner ([k 0])
       (when (and (< k 64) (< i len))
         (define c (string-ref s i))
         (define code (char->integer c))
         (string-set! out i
                      (if (and (>= code 97) (<= code 122))
                          (integer->char (- code 32))
                          c))
         (set! i (+ i 1))
         (inner (+ k 1))))))
  out)

(define (str-suffix? s suffix)
  (define slen (string-length s))
  (define suflen (string-length suffix))
  (and (>= slen suflen)
       (string=? (substring s (- slen suflen) slen) suffix)))

(define (str-member? x xs)
  (if (safe-ormap (lambda (v) (string=? v x)) xs) #t #f))

(define (dedupe-sorted-strings xs)
  (define sorted (sort-strings-asc xs))
  (define cur sorted)
  (define acc '())
  (define prev #f)
  (run-iterative
   (lambda () (pair? cur))
   (lambda ()
     (let inner ([k 0])
       (when (and (< k 64) (pair? cur))
         (define s (car cur))
         (unless (and prev (string=? prev s))
           (set! acc (cons s acc))
           (set! prev s))
         (set! cur (cdr cur))
         (inner (+ k 1))))))
  (safe-reverse acc))

(define (union-sorted-strings a b)
  (dedupe-sorted-strings (safe-append a b)))

(define (truncate-string s max-len)
  (if (> (string-length s) max-len)
      (substring s 0 max-len)
      s))

(define (to-str v)
  (cond
    [(string? v) v]
    [(symbol? v) (symbol->string v)]
    [(number? v) (number->string v)]
    [(boolean? v) (if v "true" "false")]
    [(not v) ""]
    [else ""]))

(define (hex-digit-val ch)
  (define c (char->integer ch))
  (cond
    [(and (>= c 48) (<= c 57)) (- c 48)]
    [(and (>= c 65) (<= c 70)) (- c 55)]
    [(and (>= c 97) (<= c 102)) (- c 87)]
    [else #f]))

(define (ascii-alnum? code)
  (or (and (>= code 48) (<= code 57))
      (and (>= code 65) (<= code 90))
      (and (>= code 97) (<= code 122))))

(define (ascii-key-char? c)
  (define code (char->integer c))
  (or (ascii-alnum? code)
      (= code 45) ; -
      (= code 46) ; .
      (= code 95))) ; _

;; Opt-in catalog slug charset for `:<param>~` routes (e.g., real product slugs
;; containing apostrophes, quotes, colons, parentheses, or plus signs). Still
;; rejects NUL, control bytes, whitespace, %, \, /, ?, #, <, >, ;, and non-ASCII.
(define (ascii-catalog-slug-char? c)
  (define code (char->integer c))
  (or (ascii-key-char? c)
      (= code 33) ; !
      (= code 34) ; "
      (= code 38) ; &
      (= code 39) ; '
      (= code 40) ; (
      (= code 41) ; )
      (= code 43) ; +
      (= code 44) ; ,
      (= code 58))) ; :

(define (ascii-header-name-char? c)
  (define code (char->integer c))
  (or (ascii-alnum? code)
      (= code 33) (= code 35) (= code 36) (= code 37) (= code 38)
      (= code 39) (= code 42) (= code 43) (= code 45) (= code 46)
      (= code 94) (= code 95) (= code 96) (= code 124) (= code 126)))

(define (ascii-digits-only? s)
  (define len (string-length s))
  (and (> len 0)
       (let ([i 0] [ok? #t])
         (run-iterative
          (lambda () (and ok? (< i len)))
          (lambda ()
            (let inner ([k 0])
              (when (and (< k 64) ok? (< i len))
                (define code (char->integer (string-ref s i)))
                (if (and (>= code 48) (<= code 57))
                    (begin
                      (set! i (+ i 1))
                      (inner (+ k 1)))
                    (set! ok? #f))))))
         ok?)))

;; ---------------------------------------------------------------------------
;; Locked Sensible Unicode Policy (Latin + Common Default, Opt-In Scripts)
;; ---------------------------------------------------------------------------

(define (combining-mark-cp? cp)
  (and (>= cp #x0300) (<= cp #x036F)))

(define (bidi-control-cp? cp)
  (or (and (>= cp #x202A) (<= cp #x202E))
      (and (>= cp #x2066) (<= cp #x2069))
      (= cp #x200E)
      (= cp #x200F)
      (= cp #x061C)))

(define (surrogate-cp? cp)
  (and (>= cp #xD800) (<= cp #xDFFF)))

(define (nonchar-cp? cp)
  (or (and (>= cp #xFDD0) (<= cp #xFDEF))
      (= cp #xFFFE)
      (= cp #xFFFF)
      (let ([low (remainder cp #x10000)])
        (or (= low #xFFFE) (= low #xFFFF)))))

(define (c0-control-cp? cp allow-body-ws?)
  (and (>= cp 1)
       (<= cp #x1F)
       (not (and allow-body-ws?
                 (or (= cp 9) (= cp 10) (= cp 13))))))

(define (c1-or-del-cp? cp)
  (or (= cp #x7F)
      (and (>= cp #x80) (<= cp #x9F))))

(define (latin-cp? cp)
  (or (and (>= cp #x41) (<= cp #x5A)) ; A-Z
      (and (>= cp #x61) (<= cp #x7A)) ; a-z
      (and (>= cp #xC0) (<= cp #xD6)) ; Latin-1 letters (incl. Æ, Å)
      (and (>= cp #xD8) (<= cp #xF6)) ; Latin-1 letters (incl. Ø, æ, å)
      (and (>= cp #xF8) (<= cp #xFF)) ; Latin-1 letters (incl. ø, ÿ)
      (and (>= cp #x0100) (<= cp #x024F)) ; Latin Extended-A & B
      (and (>= cp #x1E00) (<= cp #x1EFF)))) ; Latin Extended Additional

(define (common-cp? cp)
  (or (= cp 9) (= cp 10) (= cp 13) ; whitespace when allowed
      (and (>= cp #x20) (<= cp #x40)) ; space, digits, ASCII punct
      (and (>= cp #x5B) (<= cp #x60)) ; [ \ ] ^ _ `
      (and (>= cp #x7B) (<= cp #x7E)) ; { | } ~
      (and (>= cp #xA0) (<= cp #xBF)) ; NBSP, currency, punct
      (= cp #xD7) ; multiplication sign
      (= cp #xF7) ; division sign
      (combining-mark-cp? cp)
      (and (>= cp #x2010) (<= cp #x2027)) ; dashes, quotes, bullets
      (and (>= cp #x2030) (<= cp #x205E)) ; general punctuation
      (and (>= cp #x2070) (<= cp #x20CF)) ; super/subscripts, currency (EUR)
      (and (>= cp #x2100) (<= cp #x22FF)))) ; letterlike, arrows, math ops

(define (greek-cp? cp)
  (or (and (>= cp #x0370) (<= cp #x03FF))
      (and (>= cp #x1F00) (<= cp #x1FFF))))

(define (cyrillic-cp? cp)
  (or (and (>= cp #x0400) (<= cp #x04FF))
      (and (>= cp #x0500) (<= cp #x052F))))

(define (arabic-cp? cp)
  (or (and (>= cp #x0600) (<= cp #x06FF))
      (and (>= cp #x0750) (<= cp #x077F))
      (and (>= cp #x08A0) (<= cp #x08FF))))

(define (cjk-cp? cp)
  (or (and (>= cp #x3000) (<= cp #x30FF)) ; CJK punct, Hiragana, Katakana
      (and (>= cp #x4E00) (<= cp #x9FFF)) ; CJK Unified Ideographs
      (and (>= cp #xAC00) (<= cp #xD7AF)) ; Hangul Syllables
      (and (>= cp #xFF00) (<= cp #xFFEF)))) ; Fullwidth forms

(define (classify-cp-script cp)
  (cond
    [(latin-cp? cp) "Latin"]
    [(common-cp? cp) "Common"]
    [(greek-cp? cp) "Greek"]
    [(cyrillic-cp? cp) "Cyrillic"]
    [(arabic-cp? cp) "Arabic"]
    [(cjk-cp? cp) "CJK"]
    [else "Other"]))

(define (waf-check-ascii-safe-text s #:max-len [max-len 128] #:kind [kind "identifier"])
  (cond
    [(not (string? s))
     (values #f "waf-ascii-invalid" (string-append "Expected ASCII string for " kind "."))]
    [(> (string-length s) max-len)
     (values #f "waf-ascii-too-long" (string-append "Exceeded maximum length for " kind "."))]
    [else
     (define len (string-length s))
     (define i 0)
     (define err-rule #f)
     (define err-msg #f)
     (run-iterative
      (lambda () (and (not err-rule) (< i len)))
      (lambda ()
        (let inner ([k 0])
          (when (and (< k 64) (not err-rule) (< i len))
            (define c (string-ref s i))
            (define cp (char->integer c))
            (cond
              [(= cp 0)
               (set! err-rule "waf-unicode-nul")
               (set! err-msg (string-append "NUL byte rejected in " kind "."))]
              [(or (< cp #x21) (> cp #x7E))
               (set! err-rule "waf-ascii-invalid")
               (set! err-msg (string-append "Non-ASCII or control character rejected in " kind "."))]
              [(and (or (string=? kind "query-key")
                        (string=? kind "form-key")
                        (string=? kind "slug"))
                    (not (ascii-key-char? c)))
               (set! err-rule "waf-ascii-invalid")
               (set! err-msg (string-append "Unsafe character rejected in " kind "."))]
              [(and (string=? kind "header-name")
                    (not (ascii-header-name-char? c)))
               (set! err-rule "waf-header-invalid")
               (set! err-msg "Unsafe character rejected in header name.")]
              [else
               (set! i (+ i 1))
               (inner (+ k 1))])))))
     (if err-rule
         (values #f err-rule err-msg)
         (values #t #f #f))]))

;; Inspects a codepoint stream (both raw characters and JSON \uXXXX escapes when json-aware? is #t)
(define (waf-check-unicode-text s
                                [allowed-scripts waf-default-scripts]
                                #:allow-body-ws? [allow-body-ws? #t]
                                #:decode-json-escapes? [decode-json? #f])
  (define len (string-length s))
  (define i 0)
  (define combining-run 0)
  (define err-rule #f)
  (define err-msg #f)
  (define scripts-seen (hash))
  (define (record-script! sc)
    (unless (hash-has-key? scripts-seen sc)
      (set! scripts-seen (hash-set scripts-seen sc #t))))
  (define (check-cp! cp)
    (cond
      [(= cp 0)
       (set! err-rule "waf-unicode-nul")
       (set! err-msg "NUL character rejected.")]
      [(surrogate-cp? cp)
       (set! err-rule "waf-unicode-surrogate")
       (set! err-msg "Unpaired Unicode surrogate rejected.")]
      [(nonchar-cp? cp)
       (set! err-rule "waf-unicode-nonchar")
       (set! err-msg "Unicode non-character rejected.")]
      [(bidi-control-cp? cp)
       (set! err-rule "waf-unicode-bidi")
       (set! err-msg "Bidirectional spoofing control character rejected.")]
      [(c0-control-cp? cp allow-body-ws?)
       (set! err-rule "waf-unicode-control")
       (set! err-msg "C0 control character rejected.")]
      [(c1-or-del-cp? cp)
       (set! err-rule "waf-unicode-control")
       (set! err-msg "C1/DEL control character rejected.")]
      [else
       (if (combining-mark-cp? cp)
           (begin
             (set! combining-run (+ combining-run 1))
             (when (> combining-run 3)
               (set! err-rule "waf-unicode-zalgo")
               (set! err-msg "Excessive combining marks (Zalgo run) rejected.")))
           (set! combining-run 0))
       (unless err-rule
         (define sc (classify-cp-script cp))
         (record-script! sc)
         (unless (str-member? sc allowed-scripts)
           (set! err-rule "waf-unicode-script")
           (set! err-msg (string-append "Disallowed Unicode script (" sc ") rejected by policy."))))]))
  (run-iterative
   (lambda () (and (not err-rule) (< i len)))
   (lambda ()
     (let inner ([k 0])
       (when (and (< k 64) (not err-rule) (< i len))
         (define ch (string-ref s i))
         (cond
           [(and decode-json?
                 (char=? ch #\\)
                 (<= (+ i 6) len)
                 (char=? (string-ref s (+ i 1)) #\u))
            (define h0 (hex-digit-val (string-ref s (+ i 2))))
            (define h1 (hex-digit-val (string-ref s (+ i 3))))
            (define h2 (hex-digit-val (string-ref s (+ i 4))))
            (define h3 (hex-digit-val (string-ref s (+ i 5))))
            (if (and h0 h1 h2 h3)
                (let ([cp (+ (* h0 4096) (* h1 256) (* h2 16) h3)])
                  (check-cp! cp)
                  (set! i (+ i 6))
                  (inner (+ k 1)))
                (begin
                  (check-cp! (char->integer ch))
                  (set! i (+ i 1))
                  (inner (+ k 1))))]
           [else
            (check-cp! (char->integer ch))
            (set! i (+ i 1))
            (inner (+ k 1))])))))
  (define observed (sort-strings-asc (hash-map scripts-seen (lambda (k _v) k))))
  (if err-rule
      (values #f err-rule err-msg observed)
      (values #t #f #f observed)))

(define (waf-detect-scripts s)
  (define len (string-length s))
  (define i 0)
  (define seen (hash))
  (run-iterative
   (lambda () (< i len))
   (lambda ()
     (let inner ([k 0])
       (when (and (< k 64) (< i len))
         (define sc (classify-cp-script (char->integer (string-ref s i))))
         (unless (hash-has-key? seen sc)
           (set! seen (hash-set seen sc #t)))
         (set! i (+ i 1))
         (inner (+ k 1))))))
  (sort-strings-asc (hash-map seen (lambda (k _v) k))))

;; ---------------------------------------------------------------------------
;; Pure UTF-8 Percent-Decoder (for Query Values)
;; ---------------------------------------------------------------------------

(define (decode-percent-utf8 s)
  (define len (string-length s))
  (define i 0)
  (define chunks '())
  (define bad-utf8? #f)
  (define (read-pct-byte pos)
    (and (< (+ pos 2) len)
         (char=? (string-ref s pos) #\%)
         (let ([hi (hex-digit-val (string-ref s (+ pos 1)))]
               [lo (hex-digit-val (string-ref s (+ pos 2)))])
           (and hi lo (+ (* hi 16) lo)))))
  (run-iterative
   (lambda () (and (not bad-utf8?) (< i len)))
   (lambda ()
     (let inner ([k 0])
       (when (and (< k 32) (not bad-utf8?) (< i len))
         (define ch (string-ref s i))
         (cond
           [(char=? ch #\+)
            (set! chunks (cons " " chunks))
            (set! i (+ i 1))
            (inner (+ k 1))]
           [(char=? ch #\%)
            (define b0 (read-pct-byte i))
            (cond
              [(not b0)
               (set! bad-utf8? #t)]
              [(< b0 #x80)
               (set! chunks (cons (string (integer->char b0)) chunks))
               (set! i (+ i 3))
               (inner (+ k 1))]
              [(and (>= b0 #xC2) (<= b0 #xDF))
               (define b1 (read-pct-byte (+ i 3)))
               (if (and b1 (= (quotient b1 64) 2))
                   (let ([cp (+ (* (- b0 #xC0) 64) (- b1 #x80))])
                     (set! chunks (cons (string (integer->char cp)) chunks))
                     (set! i (+ i 6))
                     (inner (+ k 1)))
                   (set! bad-utf8? #t))]
              [(and (>= b0 #xE0) (<= b0 #xEF))
               (define b1 (read-pct-byte (+ i 3)))
               (define b2 (read-pct-byte (+ i 6)))
               (if (and b1 b2 (= (quotient b1 64) 2) (= (quotient b2 64) 2))
                   (let ([cp (+ (* (- b0 #xE0) 4096) (* (- b1 #x80) 64) (- b2 #x80))])
                     (if (or (< cp #x800) (surrogate-cp? cp))
                         (set! bad-utf8? #t)
                         (begin
                           (set! chunks (cons (string (integer->char cp)) chunks))
                           (set! i (+ i 9))
                           (inner (+ k 1)))))
                   (set! bad-utf8? #t))]
              [(and (>= b0 #xF0) (<= b0 #xF4))
               (define b1 (read-pct-byte (+ i 3)))
               (define b2 (read-pct-byte (+ i 6)))
               (define b3 (read-pct-byte (+ i 9)))
               (if (and b1 b2 b3
                        (= (quotient b1 64) 2)
                        (= (quotient b2 64) 2)
                        (= (quotient b3 64) 2))
                   (let ([cp (+ (* (- b0 #xF0) 262144)
                                (* (- b1 #x80) 4096)
                                (* (- b2 #x80) 64)
                                (- b3 #x80))])
                     (if (or (< cp #x10000) (> cp #x10FFFF))
                         (set! bad-utf8? #t)
                         (begin
                           (set! chunks (cons (string (integer->char cp)) chunks))
                           (set! i (+ i 12))
                           (inner (+ k 1)))))
                   (set! bad-utf8? #t))]
              [else
               (set! bad-utf8? #t)])]
           [else
            (set! chunks (cons (string ch) chunks))
            (set! i (+ i 1))
            (inner (+ k 1))])))))
  (if bad-utf8?
      (values #f "")
      (values #t (safe-string-append (safe-reverse chunks)))))

;; ---------------------------------------------------------------------------
;; Redaction Helpers (Guaranteed Zero Secret Leakage in Event Logs)
;; ---------------------------------------------------------------------------

(define sensitive-exact-names
  '("cookie" "set-cookie" "authorization" "proxy-authorization"
    "x-admin-token" "x-api-key" "x-auth-token" "x-goog-api-key"
    "password" "passwd" "pass" "token" "secret" "apikey" "api_key"
    "access_token" "refresh_token" "magic_token" "session" "session_token"
    "client_secret" "sig" "signature" "auth" "code" "key" "credential"
    "private_key" "recovery_code"))

(define sensitive-substrings
  '("cookie" "authorization" "password" "passwd" "token" "secret" "api-key" "api_key" "auth"))

(define (waf-sensitive-key? raw-name)
  (define lower (str-downcase (str-trim (to-str raw-name))))
  (cond
    [(string=? lower "") #f]
    [(str-member? lower sensitive-exact-names) #t]
    [(safe-ormap (lambda (sub) (str-contains? lower sub)) sensitive-substrings) #t]
    [else #f]))

(define (waf-redact-headers headers)
  (define cur headers)
  (define acc (hash))
  (run-iterative
   (lambda () (pair? cur))
   (lambda ()
     (let inner ([k 0])
       (when (and (< k 32) (pair? cur))
         (define pair (car cur))
         (define hname (str-downcase (str-trim (to-str (car pair)))))
         (define hval (to-str (cdr pair)))
         (unless (or (string=? hname "") (waf-sensitive-key? hname))
           (set! acc (hash-set acc hname (truncate-string hval 160))))
         (set! cur (cdr cur))
         (inner (+ k 1))))))
  acc)

(define (waf-redact-query-pairs query-pairs)
  (define cur query-pairs)
  (define acc (hash))
  (run-iterative
   (lambda () (pair? cur))
   (lambda ()
     (let inner ([k 0])
       (when (and (< k 32) (pair? cur))
         (define pair (car cur))
         (define qk (str-trim (to-str (car pair))))
         (define qv (to-str (cdr pair)))
         (unless (string=? qk "")
           (if (waf-sensitive-key? qk)
               (set! acc (hash-set acc qk "[REDACTED]"))
               (set! acc (hash-set acc qk (truncate-string qv 120)))))
         (set! cur (cdr cur))
         (inner (+ k 1))))))
  acc)

;; ---------------------------------------------------------------------------
;; Request Constructor & URL Splitting
;; ---------------------------------------------------------------------------

(define (parse-raw-query-string qs)
  (if (or (not (string? qs)) (string=? qs ""))
      '()
      (let ([parts (str-split-char qs #\&)]
            [acc '()])
        (safe-for-each
         (lambda (part)
           (unless (string=? part "")
             (define eq-pos (bounded-find-char part #\= 0))
             (if eq-pos
                 (set! acc (cons (cons (substring part 0 eq-pos)
                                       (substring part (+ eq-pos 1)))
                                 acc))
                 (set! acc (cons (cons part "") acc)))))
         parts)
        (safe-reverse acc))))

(define (split-path-and-query raw-target)
  (define s (if (string? raw-target) raw-target "/"))
  (define q-pos (bounded-find-char s #\? 0))
  (if q-pos
      (values (substring s 0 q-pos) (substring s (+ q-pos 1)))
      (values s "")))

(define (make-waf-request #:method [method "GET"]
                          #:raw-path [raw-path "/"]
                          #:query-pairs [query-pairs #f]
                          #:headers [headers '()]
                          #:content-type [content-type ""]
                          #:body-bytes [body-bytes #f]
                          #:body-text [body-text ""]
                          #:body-keys [body-keys '()]
                          #:json-depth [json-depth 0])
  (define-values (_p qs) (split-path-and-query raw-path))
  (define resolved-q
    (cond
      [(list? query-pairs) query-pairs]
      [(not (string=? qs "")) (parse-raw-query-string qs)]
      [else '()]))
  (define resolved-bytes
    (cond
      [(integer? body-bytes) body-bytes]
      [(string? body-text) (string-length body-text)]
      [else 0]))
  (waf-request (str-upcase-ascii (str-trim (to-str method)))
               (to-str raw-path)
               resolved-q
               (if (list? headers) headers '())
               (str-downcase (str-trim (to-str content-type)))
               resolved-bytes
               (if (string? body-text) body-text "")
               (if (list? body-keys)
                   (safe-map (lambda (k) (to-str k)) body-keys)
                   '())
               (if (integer? json-depth) json-depth 0)))

;; ---------------------------------------------------------------------------
;; Static Policy Compiler (Derived from #lang lsl world-spec)
;; ---------------------------------------------------------------------------

(define standard-entity-form-keys
  '("id" "name" "title" "slug" "description" "body" "summary"
    "published" "properties" "roomid" "ownerid" "portable" "visualprompt"))

(define root-static-extensions
  '(".html" ".css" ".js" ".mjs" ".svg" ".png" ".webp" ".json" ".webmanifest" ".ico"))

(define allowed-static-prefixes
  '("assets" "js" "auth" "modes" "stage" "styles" "templates"))

(define (normalize-route-pattern raw)
  (define trimmed (str-trim (to-str raw)))
  (cond
    [(or (string=? trimmed "") (string=? trimmed "/")) "/"]
    [(str-prefix? trimmed "/")
     (if (and (> (string-length trimmed) 1)
              (char=? (string-ref trimmed (- (string-length trimmed) 1)) #\/))
         (substring trimmed 0 (- (string-length trimmed) 1))
         trimmed)]
    [else (string-append "/" trimmed)]))

(define (kind-prop-key-strings spec kind-sym)
  (define defs (world-kind-properties spec kind-sym))
  (define prop-keys
    (safe-map (lambda (pd) (str-downcase (symbol->string (prop-def-name pd)))) defs))
  (union-sorted-strings standard-entity-form-keys prop-keys))

(define (all-world-prop-key-strings spec)
  (define ks (world-kinds-list spec))
  (define acc standard-entity-form-keys)
  (safe-for-each
   (lambda (kd)
     (set! acc (safe-append acc (kind-prop-key-strings spec (kind-def-name kd)))))
   ks)
  (dedupe-sorted-strings acc))

(define (merge-route-rule-into-map rmap rule)
  (define pat (waf-route-rule-pattern rule))
  (define existing (hash-ref rmap pat #f))
  (if (not existing)
      (hash-set rmap pat
                (waf-route-rule pat
                                (dedupe-sorted-strings (waf-route-rule-methods rule))
                                (dedupe-sorted-strings (waf-route-rule-query-keys rule))
                                (dedupe-sorted-strings (waf-route-rule-form-keys rule))
                                (waf-route-rule-max-body-bytes rule)))
      (hash-set rmap pat
                (waf-route-rule pat
                                (union-sorted-strings (waf-route-rule-methods existing)
                                                      (waf-route-rule-methods rule))
                                (union-sorted-strings (waf-route-rule-query-keys existing)
                                                      (waf-route-rule-query-keys rule))
                                (union-sorted-strings (waf-route-rule-form-keys existing)
                                                      (waf-route-rule-form-keys rule))
                                (max (waf-route-rule-max-body-bytes existing)
                                     (waf-route-rule-max-body-bytes rule))))))

(define (sort-route-rules rules)
  (safe-merge-sort rules
                   (lambda (a b)
                     (string<=? (waf-route-rule-pattern a)
                                (waf-route-rule-pattern b)))))

(define (compile-waf-policy spec
                            #:mode [mode waf-default-mode]
                            #:allowed-scripts [allowed-scripts waf-default-scripts]
                            #:include-static? [include-static? #t]
                            #:include-edge-routes? [include-edge-routes? #f]
                            #:max-path-length [max-path-length default-max-path-length]
                            #:max-query-length [max-query-length default-max-query-length]
                            #:max-header-count [max-header-count default-max-header-count]
                            #:max-header-length [max-header-length default-max-header-length]
                            #:max-body-bytes [max-body-bytes default-max-body-bytes]
                            #:max-json-depth [max-json-depth default-max-json-depth])
  (define rmap (hash))
  (define (add-rule! pat methods qkeys fkeys [limit max-body-bytes])
    (set! rmap
          (merge-route-rule-into-map
           rmap
           (waf-route-rule (normalize-route-pattern pat)
                           methods
                           qkeys
                           fkeys
                           limit))))

  (define all-prop-keys (all-world-prop-key-strings spec))

  ;; 1. Core framework web & API routes
  (add-rule! "/" '("GET" "HEAD" "OPTIONS") '("format" "wiki" "site" "mode" "world" "room" "theme" "view") '() 0)
  (add-rule! "/feed.xml" '("GET" "HEAD" "OPTIONS") '("site" "format") '() 0)
  (add-rule! "/rss.xml" '("GET" "HEAD" "OPTIONS") '("site" "format") '() 0)
  (add-rule! "/p/:slug" '("GET" "HEAD" "OPTIONS") '("format" "site") '() 0)
  (add-rule! "/p/:slug/talk" '("GET" "HEAD" "POST" "OPTIONS") '("format" "site")
             '("author" "body" "target-slug" "created-at")
             max-body-bytes)

  (add-rule! "/api/scene" '("GET" "HEAD" "OPTIONS") '("site" "world" "room") '() 0)
  (add-rule! "/api/worlds" '("GET" "HEAD" "OPTIONS") '() '() 0)
  (add-rule! "/api/blueprint" '("GET" "HEAD" "OPTIONS") '("world" "site") '() 0)
  (add-rule! "/api/sitemap" '("GET" "HEAD" "OPTIONS") '("site") '() 0)
  (add-rule! "/api/search" '("GET" "HEAD" "OPTIONS") '("q" "kind" "limit" "site") '() 0)
  (add-rule! "/api/action" '("POST" "OPTIONS") '()
             (union-sorted-strings '("command" "verb" "direct" "indirect" "payload") all-prop-keys)
             max-body-bytes)
  (add-rule! "/api/intent" '("POST" "OPTIONS") '() '("text" "input" "command" "room") max-body-bytes)
  (add-rule! "/api/voice" '("POST" "OPTIONS") '() '("audio" "transcript" "format" "lang") default-max-voice-bytes)
  (add-rule! "/api/tts" '("POST" "OPTIONS") '() '("text" "backend" "voice" "rate") max-body-bytes)
  (add-rule! "/api/reset" '("POST" "OPTIONS") '() '("confirm" "world") max-body-bytes)
  (add-rule! "/api/mcp" '("GET" "POST" "OPTIONS") '() '("jsonrpc" "id" "method" "params") max-body-bytes)

  ;; Admin observability & WAF management endpoints
  (add-rule! "/api/admin/metrics" '("GET" "OPTIONS") '("window") '() 0)
  (add-rule! "/api/admin/logs" '("GET" "OPTIONS") '("window" "status" "routegroup" "limit") '() 0)
  (add-rule! "/api/admin/waf/status" '("GET" "OPTIONS") '("limit") '() 0)
  (add-rule! "/api/admin/waf/mode" '("POST" "OPTIONS") '() '("mode") max-body-bytes)
  (add-rule! "/api/admin/waf/approve" '("POST" "OPTIONS") '()
             '("fingerprint" "id" "method" "routetemplate" "querykeys" "formkeys" "scripts" "maxbodybytes")
             max-body-bytes)
  (add-rule! "/api/admin/waf/dismiss" '("POST" "OPTIONS") '() '("fingerprint" "id") max-body-bytes)
  (add-rule! "/api/admin/waf/export" '("GET" "OPTIONS") '("format") '() 0)

  ;; 2. Static bundle routes (narrow extensions & directories)
  (when include-static?
    (safe-for-each
     (lambda (ext)
       (add-rule! (string-append "/:file" ext) '("GET" "HEAD" "OPTIONS") '("v") '() 0))
     root-static-extensions)
    (safe-for-each
     (lambda (pfx)
       (add-rule! (string-append "/" pfx "/:path*") '("GET" "HEAD" "OPTIONS") '("v") '() 0))
     allowed-static-prefixes))

  ;; 3. Optional Edge multi-tenant & auth routes
  (when include-edge-routes?
    (add-rule! "/api/health" '("GET" "HEAD" "OPTIONS") '() '() 0)
    (add-rule! "/api/auth/session" '("GET" "OPTIONS") '() '() 0)
    (add-rule! "/api/auth/logout" '("POST" "OPTIONS") '() '() max-body-bytes)
    (add-rule! "/api/sites" '("GET" "POST" "OPTIONS") '("limit" "offset")
               '("slug" "title" "lslsource" "worldid" "published") max-body-bytes)
    (add-rule! "/api/sites/:slug" '("GET" "PUT" "PATCH" "DELETE" "OPTIONS") '()
               '("title" "lslsource" "published" "state") max-body-bytes)
    (add-rule! "/s/:slug" '("GET" "HEAD" "OPTIONS") '("format" "wiki" "room") '() 0)
    (add-rule! "/s/:slug/:path*" '("GET" "HEAD" "OPTIONS") '("format" "wiki") '() 0)
    ;; Zero-JS Edge Storefront (/shop*)
    (add-rule! "/shop" '("GET" "HEAD" "OPTIONS") '("cat" "sort" "page" "q") '() 0)
    (add-rule! "/shop/" '("GET" "HEAD" "OPTIONS") '("cat" "sort" "page" "q") '() 0)
    (add-rule! "/shop/catalog" '("GET" "HEAD" "OPTIONS") '("cat" "sort" "page" "q") '() 0)
    (add-rule! "/shop/products/:category~" '("GET" "HEAD" "OPTIONS") '("sort" "page") '() 0)
    (add-rule! "/shop/products/:category~/:slug~" '("GET" "HEAD" "OPTIONS") '() '() 0)
    (add-rule! "/shop/search" '("GET" "HEAD" "OPTIONS") '("q" "page" "sort" "cat") '() 0)
    (add-rule! "/shop/order" '("GET" "HEAD" "OPTIONS") '() '() 0)
    (add-rule! "/shop/order-history" '("GET" "HEAD" "OPTIONS") '() '() 0)
    (add-rule! "/shop/wishlist" '("GET" "HEAD" "OPTIONS") '() '() 0)
    (add-rule! "/shop/account" '("GET" "HEAD" "OPTIONS") '() '() 0)
    (add-rule! "/shop/analytics" '("GET" "HEAD" "OPTIONS") '() '() 0)
    (add-rule! "/shop/architecture" '("GET" "HEAD" "OPTIONS") '() '() 0)
    (add-rule! "/shop/cart/add/:slug~" '("POST" "OPTIONS") '() '("returnTo" "returnto" "qty") 4096)
    (add-rule! "/shop/cart/update/:slug~" '("POST" "OPTIONS") '() '("returnTo" "returnto" "qty" "delta") 4096)
    (add-rule! "/shop/cart/increase/:slug~" '("POST" "OPTIONS") '() '("returnTo" "returnto") 4096)
    (add-rule! "/shop/cart/decrease/:slug~" '("POST" "OPTIONS") '() '("returnTo" "returnto") 4096)
    (add-rule! "/shop/cart/remove/:slug~" '("POST" "OPTIONS") '() '("returnTo" "returnto") 4096)
    (add-rule! "/shop/cart/clear" '("POST" "OPTIONS") '() '("returnTo" "returnto") 4096)
    (add-rule! "/shop/checkout" '("POST" "OPTIONS") '()
               '("returnTo" "returnto" "costCenter" "costcenter" "customer" "email" "address" "note")
               16384)
    (add-rule! "/shop/theme" '("POST" "OPTIONS") '() '("returnTo" "returnto" "theme") 4096)
    (add-rule! "/shop/splash/dismiss" '("POST" "OPTIONS") '() '("returnTo" "returnto" "next") 4096)
    (add-rule! "/shop/splash/reset" '("POST" "OPTIONS") '() '("returnTo" "returnto" "next") 4096)
    (add-rule! "/shop/wishlist/toggle" '("POST" "OPTIONS") '() '("returnTo" "returnto" "slug") 4096)
    (add-rule! "/shop/wishlist/toggle/:slug~" '("POST" "OPTIONS") '() '("returnTo" "returnto" "slug") 4096)
    (add-rule! "/shop/account/signout" '("POST" "OPTIONS") '() '("returnTo" "returnto") 4096)
    (add-rule! "/shop/account/update" '("POST" "OPTIONS") '()
               '("returnTo" "returnto" "costCenter" "costcenter" "displayName" "displayname")
               4096))

  ;; 4. Compiler-derived world room routes & kind CRUD routes
  (define rooms (world-rooms-list spec))
  (define kinds (world-kinds-list spec))
  (safe-for-each
   (lambda (r)
     (define base-route (normalize-route-pattern (room-def-route r)))
     (define id-route (normalize-route-pattern (string-append "/" (symbol->string (room-def-id r)))))
     (define room-routes
       (if (string=? base-route id-route)
           (list base-route)
           (list base-route id-route)))
     (safe-for-each
      (lambda (rr)
        (unless (string=? rr "/")
          (add-rule! rr '("GET" "HEAD" "OPTIONS") '("format" "wiki" "site" "room") '() 0)
          (safe-for-each
           (lambda (kd)
             (define kname (kind-def-name kd))
             (define ksing (str-downcase (symbol->string kname)))
             (define kplur (str-downcase (pluralize-kind-token kname)))
             (define kforms (kind-prop-key-strings spec kname))
             (define ksegs (if (string=? ksing kplur) (list kplur) (list kplur ksing)))
             (safe-for-each
              (lambda (kseg)
                (define col-pat (string-append rr "/" kseg))
                (define item-pat (string-append col-pat "/:id"))
                (add-rule! col-pat
                           '("GET" "HEAD" "POST" "OPTIONS")
                           '("format" "limit" "offset" "sort" "kind" "q")
                           kforms
                           max-body-bytes)
                (add-rule! item-pat
                           '("GET" "HEAD" "PUT" "PATCH" "DELETE" "OPTIONS")
                           '("format")
                           kforms
                           max-body-bytes))
              ksegs))
           kinds)))
      room-routes))
   rooms)

  ;; 5. Compiler-derived Xanadu stage-link & transclusion routes
  (define stage-links (world-spec-stage-links spec))
  (when (pair? stage-links)
    (add-rule! "/api/sites/public/:handle/:slug/stage" '("GET" "HEAD" "OPTIONS") '("room") '() 0)
    (safe-for-each
     (lambda (sl)
       (define mr (and (stage-link-def? sl) (stage-link-def-mount-route sl)))
       (when (and (string? mr) (valid-xanadu-mount-route? mr))
         (define pat (normalize-route-pattern mr))
         (unless (string=? pat "/")
           (add-rule! pat '("GET" "HEAD" "OPTIONS") '("format" "wiki" "site" "room") '() 0))))
     stage-links))

  (define transclusions (world-spec-transclusions spec))
  (when (pair? transclusions)
    (add-rule! "/api/sites/public/:handle/:slug/transclude/:record"
               '("GET" "HEAD" "OPTIONS")
               '("version" "sha256")
               '()
               0))

  ;; 6. Compiler-derived scoped Allow policy route patterns
  (define allow-policies (world-spec-allow-policies spec))
  (when (pair? allow-policies)
    (define (verb->waf-methods verb)
      (cond
        [(memq verb '(look examine search)) '("GET" "HEAD" "OPTIONS")]
        [(eq? verb 'create) '("POST" "OPTIONS")]
        [(memq verb '(update publish unpublish archive)) '("PUT" "PATCH" "OPTIONS")]
        [(eq? verb 'delete) '("DELETE" "OPTIONS")]
        [else '("GET" "HEAD" "OPTIONS")]))
    (define (safe-scoped-glob->waf-patterns raw-glob)
      (define trimmed (str-trim (to-str raw-glob)))
      (cond
        [(or (string=? trimmed "")
             (not (str-prefix? trimmed "/"))
             (str-contains? trimmed "..")
             (str-contains? trimmed "\\")
             (str-contains? trimmed "%")
             (str-contains? trimmed "?")
             (str-contains? trimmed "#"))
         '()]
        [else
         (define pat (normalize-route-pattern trimmed))
         (define plen (string-length pat))
         (cond
           [(and (>= plen 2) (str-suffix? pat "/*"))
            (define base (if (= plen 2) "/" (substring pat 0 (- plen 2))))
            (if (string=? base "/")
                '()
                (list base (string-append base "/:path*")))]
           [(str-contains? pat "*") '()]
           [(string=? pat "/") '()]
           [else (list pat)])]))
    (safe-for-each
     (lambda (ap)
       (when (allow-policy-def? ap)
         (define sc (allow-policy-def-scope ap))
         (when (and (pair? sc) (eq? (car sc) 'route))
           (define pats (safe-scoped-glob->waf-patterns (cadr sc)))
           (define methods (verb->waf-methods (allow-policy-def-verb ap)))
           (define body-lim (if (or (str-member? "POST" methods)
                                    (str-member? "PUT" methods)
                                    (str-member? "PATCH" methods))
                                max-body-bytes
                                0))
           (define fkeys (if (> body-lim 0) all-prop-keys '()))
           (safe-for-each
            (lambda (pat)
              (add-rule! pat methods '("format" "site" "room") fkeys body-lim))
            pats))))
     allow-policies))

  (define final-routes (sort-route-rules (hash-map rmap (lambda (_k v) v))))
  (define final-scripts (union-sorted-strings waf-default-scripts allowed-scripts))
  (waf-policy (world-spec-title spec)
              1
              (waf-normalize-mode mode)
              final-routes
              waf-standard-methods
              final-scripts
              max-path-length
              max-query-length
              max-header-count
              max-header-length
              max-body-bytes
              max-json-depth
              '()))

(define (waf-policy-with-mode policy new-mode)
  (waf-policy (waf-policy-world-title policy)
              (waf-policy-version policy)
              (waf-normalize-mode new-mode)
              (waf-policy-routes policy)
              (waf-policy-allowed-methods policy)
              (waf-policy-allowed-scripts policy)
              (waf-policy-max-path-length policy)
              (waf-policy-max-query-length policy)
              (waf-policy-max-header-count policy)
              (waf-policy-max-header-length policy)
              (waf-policy-max-body-bytes policy)
              (waf-policy-max-json-depth policy)
              (waf-policy-learned-shapes policy)))

;; ---------------------------------------------------------------------------
;; Path Normalization, Traversal, Probe & Route Template Matching
;; ---------------------------------------------------------------------------

(define probe-exact-segments
  '(".env" ".git" ".svn" ".hg" ".htaccess" ".htpasswd"
    "wp-admin" "wp-login.php" "wp-content" "wp-includes"
    "phpmyadmin" "pma" "xmlrpc.php" "cgi-bin" "actuator"
    "config.php" "server-status" "passwd"))

(define probe-extensions
  '(".php" ".phtml" ".asp" ".aspx" ".jsp" ".cgi" ".bak" ".sql" ".ini" ".env"))

(define (raw-path-security-check raw-path raw-query max-path-len max-query-len)
  (define plen (string-length raw-path))
  (define qlen (string-length raw-query))
  (define lower-path (str-downcase raw-path))
  (define lower-query (str-downcase raw-query))
  (cond
    [(> plen max-path-len)
     (values #f 414 "waf-path-too-long" "Request path exceeds maximum length.")]
    [(> qlen max-query-len)
     (values #f 414 "waf-query-too-long" "Query string exceeds maximum length.")]
    [(or (str-contains? lower-path "%00")
         (str-contains? lower-query "%00"))
     (values #f 400 "waf-unicode-nul" "Percent-encoded NUL rejected in request target.")]
    [(or (str-contains? lower-path "%25")
         (str-contains? lower-query "%25"))
     (values #f 400 "waf-double-encoding" "Double percent-encoding rejected.")]
    [(or (str-contains? raw-path "\\")
         (str-contains? lower-path "%5c"))
     (values #f 400 "waf-path-invalid" "Backslash rejected in request path.")]
    [else
     (define-values (ascii-ok? ascii-rule ascii-msg)
       (waf-check-ascii-safe-text raw-path #:max-len max-path-len #:kind "path"))
     (cond
       [(not ascii-ok?)
        (values #f 400 ascii-rule ascii-msg)]
       [(or (str-contains? lower-path "..")
            (str-contains? lower-path "%2e%2e")
            (str-contains? lower-path "%2e.")
            (str-contains? lower-path ".%2e"))
        (values #f 403 "waf-path-traversal" "Path traversal sequence rejected.")]
       [(or (str-contains? lower-path "/etc/passwd")
            (str-contains? lower-path "/.env")
            (str-contains? lower-path "/.git")
            (str-contains? lower-path "/wp-admin")
            (str-contains? lower-path "/wp-login"))
        (values #f 403 "waf-probe-path" "Known scanner or probe path rejected.")]
       [else
        (define segs (path->segments raw-path))
        (define probe-hit?
          (safe-ormap
           (lambda (seg)
             (define ls (str-downcase seg))
             (or (str-member? ls probe-exact-segments)
                 (str-prefix? ls ".env.")
                 (str-prefix? ls ".git")
                 (safe-ormap (lambda (ext) (str-suffix? ls ext)) probe-extensions)))
           segs))
        (if probe-hit?
            (values #f 403 "waf-probe-path" "Known scanner or probe path rejected.")
            (values #t #f #f #f))])]))

(define (path->segments path-str)
  (define raw-parts (str-split-char path-str #\/))
  (safe-filter (lambda (p) (not (string=? p ""))) raw-parts))

(define (safe-slug-segment? seg)
  (define len (string-length seg))
  (and (> len 0)
       (<= len 128)
       (not (char=? (string-ref seg 0) #\.))
       (not (str-contains? seg ".."))
       (let-values ([(ok? _r _m) (waf-check-ascii-safe-text seg #:max-len 128 #:kind "slug")])
         ok?)))

(define (safe-catalog-slug-segment? seg)
  (define len (string-length seg))
  (and (> len 0)
       (<= len 128)
       (not (char=? (string-ref seg 0) #\.))
       (not (str-contains? seg ".."))
       (let ([i 0] [ok? #t])
         (run-iterative
          (lambda () (and ok? (< i len)))
          (lambda ()
            (let inner ([k 0])
              (when (and (< k 64) ok? (< i len))
                (if (ascii-catalog-slug-char? (string-ref seg i))
                    (begin
                      (set! i (+ i 1))
                      (inner (+ k 1)))
                    (set! ok? #f))))))
         ok?)))

(define static-asset-allowed-extensions
  '(".html" ".css" ".js" ".mjs" ".wasm" ".pdn" ".plx2" ".svg" ".png" ".webp" ".json" ".webmanifest" ".mod" ".ico" ".woff2" ".txt" ".ogg" ".opus" ".mp3"))

(define (safe-static-tail? segs)
  (and (pair? segs)
       (not (safe-ormap (lambda (s) (not (safe-slug-segment? s))) segs))
       (let* ([rev (safe-reverse segs)]
              [last-seg (str-downcase (car rev))])
         (if (safe-ormap (lambda (ext) (str-suffix? last-seg ext)) static-asset-allowed-extensions)
             #t
             #f))))

(define (route-pattern-matches? pattern req-segs)
  (define pat-segs (path->segments pattern))
  (cond
    [(and (null? pat-segs) (null? req-segs)) #t]
    [(and (= (safe-length pat-segs) 1)
          (str-prefix? (car pat-segs) ":file."))
     (define req-ext (substring (car pat-segs) 5)) ; ".js", ".html", etc.
     (and (= (safe-length req-segs) 1)
          (safe-slug-segment? (car req-segs))
          (str-suffix? (str-downcase (car req-segs)) req-ext))]
    [(and (>= (safe-length pat-segs) 2)
          (let ([rev (safe-reverse pat-segs)])
            (string=? (car rev) ":path*")))
     (define pfx-segs (safe-reverse (cdr (safe-reverse pat-segs))))
     (define pfx-len (safe-length pfx-segs))
     (and (> (safe-length req-segs) pfx-len)
          (let loop-pfx ([ps pfx-segs] [rs req-segs])
            (cond
              [(null? ps) (safe-static-tail? rs)]
              [(string=? (str-downcase (car ps)) (str-downcase (car rs)))
               (loop-pfx (cdr ps) (cdr rs))]
              [else #f])))]
    [(not (= (safe-length pat-segs) (safe-length req-segs))) #f]
    [else
     (let loop ([ps pat-segs] [rs req-segs])
       (cond
         [(null? ps) #t]
         [(str-prefix? (car ps) ":")
          (define seg-ok?
            (if (str-suffix? (car ps) "~")
                (safe-catalog-slug-segment? (car rs))
                (safe-slug-segment? (car rs))))
          (if seg-ok?
              (loop (cdr ps) (cdr rs))
              #f)]
         [(string=? (str-downcase (car ps)) (str-downcase (car rs)))
          (loop (cdr ps) (cdr rs))]
         [else #f]))]))

(define (find-matching-route-rule policy path-str)
  (define req-segs (path->segments path-str))
  ;; Prefer exact literal match over parameterized/wildcard matches.
  (define exact-hit
    (safe-ormap
     (lambda (rule)
       (and (not (str-contains? (waf-route-rule-pattern rule) ":"))
            (route-pattern-matches? (waf-route-rule-pattern rule) req-segs)
            rule))
     (waf-policy-routes policy)))
  (or exact-hit
      (safe-ormap
       (lambda (rule)
         (and (str-contains? (waf-route-rule-pattern rule) ":")
              (route-pattern-matches? (waf-route-rule-pattern rule) req-segs)
              rule))
       (waf-policy-routes policy))))

;; ---------------------------------------------------------------------------
;; Header & Smuggling Validation
;; ---------------------------------------------------------------------------

(define (check-headers-security headers max-count max-len)
  (cond
    [(> (safe-length headers) max-count)
     (values #f 431 "waf-header-limit" "Request exceeds maximum header count.")]
    [else
     (define cur headers)
     (define cl-count 0)
     (define has-te? #f)
     (define err-status #f)
     (define err-rule #f)
     (define err-msg #f)
     (run-iterative
      (lambda () (and (not err-rule) (pair? cur)))
      (lambda ()
        (let inner ([k 0])
          (when (and (< k 32) (not err-rule) (pair? cur))
            (define pair (car cur))
            (define raw-name (to-str (car pair)))
            (define raw-val (to-str (cdr pair)))
            (define lname (str-downcase (str-trim raw-name)))
            (define-values (name-ok? name-rule name-msg)
              (waf-check-ascii-safe-text raw-name #:max-len 128 #:kind "header-name"))
            (cond
              [(or (string=? lname "") (not name-ok?))
               (set! err-status 400)
               (set! err-rule (or name-rule "waf-header-invalid"))
               (set! err-msg (or name-msg "Invalid header name."))]
              [(> (string-length raw-val) max-len)
               (set! err-status 431)
               (set! err-rule "waf-header-limit")
               (set! err-msg (string-append "Header '" lname "' exceeds maximum length."))]
              [else
               ;; Check header value: ASCII printable + tab only (no CR, LF, NUL, C0, C1, non-ASCII)
               (define vlen (string-length raw-val))
               (define vi 0)
               (run-iterative
                (lambda () (and (not err-rule) (< vi vlen)))
                (lambda ()
                  (let vinner ([vk 0])
                    (when (and (< vk 64) (not err-rule) (< vi vlen))
                      (define cp (char->integer (string-ref raw-val vi)))
                      (cond
                        [(= cp 0)
                         (set! err-status 400)
                         (set! err-rule "waf-unicode-nul")
                         (set! err-msg "NUL byte rejected in header value.")]
                        [(or (= cp 10) (= cp 13))
                         (set! err-status 400)
                         (set! err-rule "waf-header-invalid")
                         (set! err-msg "CRLF header injection rejected.")]
                        [(and (not (= cp 9)) (or (< cp #x20) (> cp #x7E)))
                         (set! err-status 400)
                         (set! err-rule "waf-header-invalid")
                         (set! err-msg "Control or non-ASCII character rejected in header value.")]
                        [else
                         (set! vi (+ vi 1))
                         (vinner (+ vk 1))])))))
               (unless err-rule
                 (when (string=? lname "content-length")
                   (set! cl-count (+ cl-count 1))
                   (unless (ascii-digits-only? (str-trim raw-val))
                     (set! err-status 400)
                     (set! err-rule "waf-smuggling")
                     (set! err-msg "Invalid Content-Length header value.")))
                 (when (string=? lname "transfer-encoding")
                   (set! has-te? #t))
                 (set! cur (cdr cur))
                 (inner (+ k 1)))])))))
     (cond
       [err-rule (values #f err-status err-rule err-msg)]
       [(> cl-count 1)
        (values #f 400 "waf-smuggling" "Duplicate Content-Length headers rejected.")]
       [(and has-te? (> cl-count 0))
        (values #f 400 "waf-smuggling" "Conflicting Transfer-Encoding and Content-Length headers rejected.")]
       [else (values #t #f #f #f)])]))

;; ---------------------------------------------------------------------------
;; Shape Extraction & Training Mode Fingerprinting
;; ---------------------------------------------------------------------------

(define (infer-route-template policy path-str)
  (define matched (find-matching-route-rule policy path-str))
  (cond
    [matched (waf-route-rule-pattern matched)]
    [else
     (define segs (path->segments path-str))
     (cond
       [(null? segs) "/"]
       [else
        (string-append "/" (str-join segs "/"))])]))

(define (shape-fingerprint method route-tmpl qkeys fkeys)
  (string-append method ":" route-tmpl
                 (if (null? qkeys) "" (string-append "?" (str-join qkeys ",")))
                 (if (null? fkeys) "" (string-append "|" (str-join fkeys ",")))))

(define (binary-content-type? ct)
  (or (str-prefix? ct "audio/")
      (str-prefix? ct "image/")
      (str-prefix? ct "video/")
      (str-prefix? ct "application/octet-stream")))

(define (waf-extract-shape policy req)
  (define method (waf-request-method req))
  (define-values (path-only _qs) (split-path-and-query (waf-request-raw-path req)))
  (define tmpl (infer-route-template policy path-only))
  (define qkeys
    (dedupe-sorted-strings
     (safe-filter (lambda (k) (not (string=? k "")))
                  (safe-map (lambda (p) (str-downcase (str-trim (to-str (car p)))))
                            (waf-request-query-pairs req)))))
  (define fkeys
    (dedupe-sorted-strings
     (safe-filter (lambda (k) (and (not (string=? k "")) (not (waf-sensitive-key? k))))
                  (safe-map (lambda (k) (str-downcase (str-trim (to-str k))))
                            (waf-request-body-keys req)))))
  (define raw-ct (waf-request-content-type req))
  (define semi-pos (bounded-find-char raw-ct #\; 0))
  (define norm-ct (str-trim (if semi-pos (substring raw-ct 0 semi-pos) raw-ct)))
  (define scripts
    (let ([s0 (if (and (not (binary-content-type? norm-ct))
                       (> (string-length (waf-request-body-text req)) 0))
                  (waf-detect-scripts (waf-request-body-text req))
                  '())])
      (define acc s0)
      (safe-for-each
       (lambda (p)
         (define-values (ok? dec) (decode-percent-utf8 (to-str (cdr p))))
         (when (and ok? (> (string-length dec) 0))
           (set! acc (safe-append acc (waf-detect-scripts dec)))))
       (waf-request-query-pairs req))
      (dedupe-sorted-strings acc)))
  (define fp (shape-fingerprint method tmpl qkeys fkeys))
  (hash "fingerprint" fp
        "method" method
        "routeTemplate" tmpl
        "queryKeys" qkeys
        "contentType" norm-ct
        "formKeys" fkeys
        "bodyBytes" (waf-request-body-bytes req)
        "observedScripts" scripts))

;; ---------------------------------------------------------------------------
;; Request Evaluation Engine (off / shadow / learn / enforce)
;; ---------------------------------------------------------------------------

(define (build-event-hash mode action allow? status rule-id reason
                          would-block? would-status would-rule-id
                          req route-tmpl shape-hash observed-scripts promotable?)
  (define-values (path-only _qs) (split-path-and-query (waf-request-raw-path req)))
  (define safe-qkeys
    (dedupe-sorted-strings
     (safe-filter (lambda (k) (not (string=? k "")))
                  (safe-map (lambda (p) (str-downcase (str-trim (to-str (car p)))))
                            (waf-request-query-pairs req)))))
  (define safe-fkeys
    (dedupe-sorted-strings
     (safe-filter (lambda (k) (and (not (string=? k "")) (not (waf-sensitive-key? k))))
                  (safe-map (lambda (k) (str-downcase (str-trim (to-str k))))
                            (waf-request-body-keys req)))))
  (hash "mode" mode
        "action" action
        "allow" allow?
        "status" status
        "ruleId" rule-id
        "reason" reason
        "wouldBlock" would-block?
        "wouldStatus" would-status
        "wouldRuleId" would-rule-id
        "promotable" promotable?
        "method" (waf-request-method req)
        "path" (truncate-string path-only 256)
        "routeTemplate" route-tmpl
        "queryKeys" safe-qkeys
        "queryRedacted" (waf-redact-query-pairs (waf-request-query-pairs req))
        "headersRedacted" (waf-redact-headers (waf-request-headers req))
        "formKeys" safe-fkeys
        "bodyBytes" (waf-request-body-bytes req)
        "observedScripts" observed-scripts
        "fingerprint" (hash-ref shape-hash "fingerprint" "")
        "shape" shape-hash))

(define (rule-promotable? rule-id)
  (or (string=? rule-id "waf-route-disallowed")
      (string=? rule-id "waf-route-method")
      (string=? rule-id "waf-query-key-disallowed")
      (string=? rule-id "waf-form-key-disallowed")
      (string=? rule-id "waf-unicode-script")
      (string=? rule-id "waf-body-too-large")))

(define (waf-evaluate-request policy req #:enforce-routes? [enforce-routes? #t])
  (define mode (waf-normalize-mode (waf-policy-mode policy)))
  (define shape-hash (waf-extract-shape policy req))
  (define route-tmpl (hash-ref shape-hash "routeTemplate" "/"))
  (define base-scripts (hash-ref shape-hash "observedScripts" '()))
  (cond
    [(string=? mode "off")
     (define ev (build-event-hash "off" "allow" #t 200 "waf-off" "WAF disabled."
                                  #f 200 "waf-off" req route-tmpl shape-hash base-scripts #f))
     (waf-decision #t 200 "waf-off" "WAF disabled." "off" ev)]
    [else
     (define-values (path-only raw-qs) (split-path-and-query (waf-request-raw-path req)))
     (define method (waf-request-method req))
     (define v-status #f)
     (define v-rule #f)
     (define v-reason #f)
     (define obs-scripts base-scripts)

     (define (fail! st rid rsn)
       (unless v-rule
         (set! v-status st)
         (set! v-rule rid)
         (set! v-reason rsn)))

     ;; 1. Header count, size, ASCII, and request-smuggling checks
     (let-values ([(ok? st rid rsn)
                   (check-headers-security (waf-request-headers req)
                                           (waf-policy-max-header-count policy)
                                           (waf-policy-max-header-length policy))])
       (unless ok? (fail! st rid rsn)))

     ;; 2. Global HTTP method allowlist
     (unless v-rule
       (unless (str-member? method (waf-policy-allowed-methods policy))
         (fail! 405 "waf-method-not-allowed"
                (string-append "HTTP method '" method "' is not allowed."))))

     ;; 3. Raw path / query length, ASCII, double-encoding, traversal, and probe checks
     (unless v-rule
       (let-values ([(ok? st rid rsn)
                     (raw-path-security-check path-only
                                              raw-qs
                                              (waf-policy-max-path-length policy)
                                              (waf-policy-max-query-length policy))])
         (unless ok? (fail! st rid rsn))))

     ;; 4. Positive-security route & per-route method check (skipped when enforce-routes? is #f)
     (define matched-rule (and (not v-rule) (find-matching-route-rule policy path-only)))
     (when (and (not v-rule) enforce-routes?)
       (cond
         [(not matched-rule)
          (fail! 403 "waf-route-disallowed"
                 (string-append "Route '" path-only "' is not in the compiled allowlist."))]
         [(not (str-member? method (waf-route-rule-methods matched-rule)))
          (fail! 405 "waf-route-method"
                 (string-append "Method '" method "' is not allowed for route '"
                                (waf-route-rule-pattern matched-rule) "'."))]))

     ;; 5. Query key allowlist & query value Unicode policy
     (unless v-rule
       (define allowed-qkeys (if matched-rule (waf-route-rule-query-keys matched-rule) '()))
       (define qps (waf-request-query-pairs req))
       (safe-for-each
        (lambda (pair)
          (unless v-rule
            (define raw-k (to-str (car pair)))
            (define raw-v (to-str (cdr pair)))
            (define lk (str-downcase raw-k))
            (define-values (k-ok? k-rule k-msg)
              (waf-check-ascii-safe-text raw-k #:max-len 64 #:kind "query-key"))
            (cond
              [(or (string=? raw-k "") (not k-ok?))
               (fail! 400 (or k-rule "waf-query-key-invalid") (or k-msg "Invalid query key."))]
              [(and enforce-routes? matched-rule (not (str-member? lk allowed-qkeys)))
               (fail! 400 "waf-query-key-disallowed"
                      (string-append "Query parameter '" lk "' is not allowlisted for '"
                                     (waf-route-rule-pattern matched-rule) "'."))]
              [else
               (define-values (dec-ok? dec-v) (decode-percent-utf8 raw-v))
               (if (not dec-ok?)
                   (fail! 400 "waf-query-encoding" "Invalid percent/UTF-8 encoding in query value.")
                   (let-values ([(u-ok? u-rule u-msg u-scripts)
                                 (waf-check-unicode-text dec-v
                                                         (waf-policy-allowed-scripts policy)
                                                         #:allow-body-ws? #f
                                                         #:decode-json-escapes? #f)])
                     (set! obs-scripts (union-sorted-strings obs-scripts u-scripts))
                     (unless u-ok?
                       (fail! 400 u-rule u-msg))))])))
        qps))

     ;; 6. Body size, JSON depth, form/body key allowlist, and body Unicode policy
     (unless v-rule
       (define route-limit (and matched-rule (waf-route-rule-max-body-bytes matched-rule)))
       (define body-len (waf-request-body-bytes req))
       (define eff-limit
         (cond
           [(and (integer? route-limit) (> route-limit 0)) route-limit]
           [(and enforce-routes?
                 (or (string=? method "GET") (string=? method "HEAD") (string=? method "OPTIONS")))
            (if (and (integer? route-limit) (= route-limit 0)) 0 (waf-policy-max-body-bytes policy))]
           [else (waf-policy-max-body-bytes policy)]))
       (cond
         [(and (> body-len 0) (> body-len eff-limit))
          (fail! 413 "waf-body-too-large"
                 (string-append "Request body exceeds route limit ("
                                (number->string eff-limit) " bytes)."))]
         [(> (waf-request-json-depth req) (waf-policy-max-json-depth policy))
          (fail! 400 "waf-json-depth" "JSON nesting depth exceeds policy limit.")]))

     (unless v-rule
       (define allowed-fkeys (if matched-rule (waf-route-rule-form-keys matched-rule) '()))
       (define bkeys (waf-request-body-keys req))
       (when (pair? bkeys)
         (safe-for-each
          (lambda (raw-k)
            (unless v-rule
              (define lk (str-downcase raw-k))
              (define-values (k-ok? k-rule k-msg)
                (waf-check-ascii-safe-text raw-k #:max-len 64 #:kind "form-key"))
              (cond
                [(or (string=? raw-k "") (not k-ok?))
                 (fail! 400 (or k-rule "waf-form-key-invalid") (or k-msg "Invalid body field name."))]
                [(and enforce-routes? matched-rule (pair? allowed-fkeys) (not (str-member? lk allowed-fkeys)))
                 (fail! 400 "waf-form-key-disallowed"
                        (string-append "Body field '" lk "' is not allowlisted for '"
                                       (waf-route-rule-pattern matched-rule) "'."))]
                [(and enforce-routes? matched-rule (null? allowed-fkeys))
                 (fail! 400 "waf-form-key-disallowed"
                        (string-append "Body fields are not allowlisted for '"
                                       (waf-route-rule-pattern matched-rule) "'."))])))
          bkeys)))

     (unless v-rule
       (define ct (waf-request-content-type req))
       (define btext (waf-request-body-text req))
       (when (and (> (string-length btext) 0) (not (binary-content-type? ct)))
         (define json-like?
           (or (str-contains? ct "json")
               (let ([tr (str-trim btext)])
                 (and (> (string-length tr) 0)
                      (or (char=? (string-ref tr 0) #\{)
                          (char=? (string-ref tr 0) #\[))))))
         (define-values (u-ok? u-rule u-msg u-scripts)
           (waf-check-unicode-text btext
                                   (waf-policy-allowed-scripts policy)
                                   #:allow-body-ws? #t
                                   #:decode-json-escapes? json-like?))
         (set! obs-scripts (union-sorted-strings obs-scripts u-scripts))
         (unless u-ok?
           (fail! 400 u-rule u-msg))))

     (define final-shape
       (hash-set shape-hash "observedScripts" obs-scripts))
     (cond
       [(not v-rule)
        (define act (if (string=? mode "learn") "learn" "allow"))
        (define ev (build-event-hash mode act #t 200 "waf-allow" "Request matches positive-security policy."
                                     #f 200 "waf-allow" req route-tmpl final-shape obs-scripts #f))
        (waf-decision #t 200 "waf-allow" "Request matches positive-security policy." mode ev)]
       [(string=? mode "enforce")
        (define ev (build-event-hash "enforce" "block" #f v-status v-rule v-reason
                                     #t v-status v-rule req route-tmpl final-shape obs-scripts
                                     (rule-promotable? v-rule)))
        (waf-decision #f v-status v-rule v-reason "enforce" ev)]
       [(string=? mode "shadow")
        (define ev (build-event-hash "shadow" "shadow" #t v-status v-rule v-reason
                                     #t v-status v-rule req route-tmpl final-shape obs-scripts
                                     (rule-promotable? v-rule)))
        (waf-decision #t v-status v-rule v-reason "shadow" ev)]
       [else ; "learn"
        (define ev (build-event-hash "learn" "learn" #t v-status v-rule v-reason
                                     #t v-status v-rule req route-tmpl final-shape obs-scripts
                                     (rule-promotable? v-rule)))
        (waf-decision #t v-status v-rule v-reason "learn" ev)])]))

;; ---------------------------------------------------------------------------
;; Deterministic Learning Merge (Narrow Allowlisting, Never Wildcarding)
;; ---------------------------------------------------------------------------

(define (safe-learned-route-template? pat)
  (and (string? pat)
       (> (string-length pat) 0)
       (<= (string-length pat) 256)
       (str-prefix? pat "/")
       (not (str-contains? pat "*")) ; Never wildcard!
       (not (str-contains? pat ".."))
       (not (str-contains? (str-downcase pat) "%25"))
       (not (str-contains? pat "\\"))
       (let-values ([(ok? _st _r _m) (raw-path-security-check pat "" 256 0)])
         ok?)))

(define (safe-learned-key? k)
  (and (string? k)
       (> (string-length k) 0)
       (<= (string-length k) 64)
       (not (string=? k "*"))
       (let-values ([(ok? _r _m) (waf-check-ascii-safe-text k #:max-len 64 #:kind "query-key")])
         ok?)))

(define (normalize-shape-input s)
  (cond
    [(waf-shape? s) s]
    [(hash? s)
     (define inner (if (hash? (hash-ref s "shape" #f)) (hash-ref s "shape") s))
     (define method (str-upcase-ascii (str-trim (to-str (or (hash-ref inner "method" #f)
                                                            (hash-ref inner 'method "GET"))))))
     (define tmpl (normalize-route-pattern (or (hash-ref inner "routeTemplate" #f)
                                               (hash-ref inner 'routeTemplate #f)
                                               (hash-ref inner "route-template" #f)
                                               (hash-ref inner "path" "/"))))
     (define qks (or (hash-ref inner "queryKeys" #f) (hash-ref inner 'queryKeys #f) '()))
     (define fks (or (hash-ref inner "formKeys" #f) (hash-ref inner 'formKeys #f) '()))
     (define ct (str-downcase (str-trim (to-str (or (hash-ref inner "contentType" #f)
                                                    (hash-ref inner 'contentType ""))))))
     (define bbytes (or (hash-ref inner "bodyBytes" #f) (hash-ref inner 'bodyBytes 0)))
     (define scs (or (hash-ref inner "observedScripts" #f) (hash-ref inner 'observedScripts #f)
                     (hash-ref inner "scripts" #f) '()))
     (define norm-q (dedupe-sorted-strings (safe-filter safe-learned-key? (safe-map (lambda (x) (str-downcase (to-str x))) qks))))
     (define norm-f (dedupe-sorted-strings (safe-filter safe-learned-key? (safe-map (lambda (x) (str-downcase (to-str x))) fks))))
     (define norm-s (dedupe-sorted-strings (safe-map to-str scs)))
     (define fp (or (let ([raw-fp (or (hash-ref inner "fingerprint" #f) (hash-ref inner 'fingerprint #f))])
                      (and (string? raw-fp) (> (string-length raw-fp) 0) raw-fp))
                    (shape-fingerprint method tmpl norm-q norm-f)))
     (waf-shape fp method tmpl norm-q ct norm-f (if (integer? bbytes) bbytes 0) norm-s)]
    [else #f]))

(define (waf-merge-learned-shapes policy shapes #:allow-script-promotion? [allow-script-promo? #f])
  (define rmap
    (let ([m (hash)])
      (safe-for-each
       (lambda (r) (set! m (merge-route-rule-into-map m r)))
       (waf-policy-routes policy))
      m))
  (define scripts (waf-policy-allowed-scripts policy))
  (define learned-acc (waf-policy-learned-shapes policy))
  (define seen-fps
    (let ([s (hash)])
      (safe-for-each (lambda (sh) (set! s (hash-set s (waf-shape-fingerprint sh) #t))) learned-acc)
      s))
  (safe-for-each
   (lambda (raw-s)
     (define sh (normalize-shape-input raw-s))
     (when sh
       (define meth (waf-shape-method sh))
       (define tmpl (waf-shape-route-template sh))
       (when (and (str-member? meth waf-standard-methods)
                  (safe-learned-route-template? tmpl))
         (define qkeys (safe-filter safe-learned-key? (waf-shape-query-keys sh)))
         (define fkeys (safe-filter safe-learned-key? (waf-shape-form-keys sh)))
         (define obs-bytes (max 0 (waf-shape-body-bytes sh)))
         (define target-limit
           (if (> obs-bytes 0)
               (min max-learned-body-cap (max default-max-body-bytes (* obs-bytes 2)))
               (if (or (string=? meth "POST") (string=? meth "PUT") (string=? meth "PATCH"))
                   default-max-body-bytes
                   0)))
         (define narrow-rule
           (waf-route-rule tmpl
                           (list meth)
                           qkeys
                           fkeys
                           target-limit))
         (set! rmap (merge-route-rule-into-map rmap narrow-rule))
         (when allow-script-promo?
           (safe-for-each
            (lambda (sc)
              (when (str-member? sc waf-supported-extra-scripts)
                (set! scripts (union-sorted-strings scripts (list sc)))))
            (waf-shape-observed-scripts sh)))
         (unless (hash-has-key? seen-fps (waf-shape-fingerprint sh))
           (set! seen-fps (hash-set seen-fps (waf-shape-fingerprint sh) #t))
           (set! learned-acc (safe-append learned-acc (list sh)))))))
   shapes)
  (define sorted-learned
    (safe-merge-sort learned-acc
                     (lambda (a b)
                       (string<=? (waf-shape-fingerprint a)
                                  (waf-shape-fingerprint b)))))
  (waf-policy (waf-policy-world-title policy)
              (waf-policy-version policy)
              (waf-policy-mode policy)
              (sort-route-rules (hash-map rmap (lambda (_k v) v)))
              (waf-policy-allowed-methods policy)
              scripts
              (waf-policy-max-path-length policy)
              (waf-policy-max-query-length policy)
              (waf-policy-max-header-count policy)
              (waf-policy-max-header-length policy)
              (waf-policy-max-body-bytes policy)
              (waf-policy-max-json-depth policy)
              sorted-learned))

;; ---------------------------------------------------------------------------
;; Portable Serialization (JSON-Ready String-Keyed Hashes)
;; ---------------------------------------------------------------------------

(define (waf-route-rule->data r)
  (hash "pattern" (waf-route-rule-pattern r)
        "methods" (waf-route-rule-methods r)
        "queryKeys" (waf-route-rule-query-keys r)
        "formKeys" (waf-route-rule-form-keys r)
        "maxBodyBytes" (waf-route-rule-max-body-bytes r)))

(define (data->waf-route-rule h)
  (waf-route-rule (to-str (or (hash-ref h "pattern" #f) (hash-ref h 'pattern "/")))
                  (safe-map to-str (or (hash-ref h "methods" #f) (hash-ref h 'methods '())))
                  (safe-map to-str (or (hash-ref h "queryKeys" #f) (hash-ref h 'queryKeys '())))
                  (safe-map to-str (or (hash-ref h "formKeys" #f) (hash-ref h 'formKeys '())))
                  (or (hash-ref h "maxBodyBytes" #f) (hash-ref h 'maxBodyBytes default-max-body-bytes))))

(define (waf-shape->data s)
  (hash "fingerprint" (waf-shape-fingerprint s)
        "method" (waf-shape-method s)
        "routeTemplate" (waf-shape-route-template s)
        "queryKeys" (waf-shape-query-keys s)
        "contentType" (waf-shape-content-type s)
        "formKeys" (waf-shape-form-keys s)
        "bodyBytes" (waf-shape-body-bytes s)
        "observedScripts" (waf-shape-observed-scripts s)))

(define (data->waf-shape h)
  (normalize-shape-input h))

(define (waf-policy->data policy)
  (hash "worldTitle" (waf-policy-world-title policy)
        "version" (waf-policy-version policy)
        "mode" (waf-policy-mode policy)
        "allowedMethods" (waf-policy-allowed-methods policy)
        "allowedScripts" (waf-policy-allowed-scripts policy)
        "limits" (hash "maxPathLength" (waf-policy-max-path-length policy)
                       "maxQueryLength" (waf-policy-max-query-length policy)
                       "maxHeaderCount" (waf-policy-max-header-count policy)
                       "maxHeaderLength" (waf-policy-max-header-length policy)
                       "maxBodyBytes" (waf-policy-max-body-bytes policy)
                       "maxJsonDepth" (waf-policy-max-json-depth policy))
        "routes" (safe-map waf-route-rule->data (waf-policy-routes policy))
        "learnedShapes" (safe-map waf-shape->data (waf-policy-learned-shapes policy))))

(define (data->waf-policy h)
  (define lims (or (hash-ref h "limits" #f) (hash-ref h 'limits (hash))))
  (define raw-routes (or (hash-ref h "routes" #f) (hash-ref h 'routes '())))
  (define raw-shapes (or (hash-ref h "learnedShapes" #f) (hash-ref h 'learnedShapes '())))
  (waf-policy (to-str (or (hash-ref h "worldTitle" #f) (hash-ref h 'worldTitle "")))
              (or (hash-ref h "version" #f) (hash-ref h 'version 1))
              (waf-normalize-mode (or (hash-ref h "mode" #f) (hash-ref h 'mode waf-default-mode)))
              (safe-map data->waf-route-rule raw-routes)
              (safe-map to-str (or (hash-ref h "allowedMethods" #f) (hash-ref h 'allowedMethods waf-standard-methods)))
              (safe-map to-str (or (hash-ref h "allowedScripts" #f) (hash-ref h 'allowedScripts waf-default-scripts)))
              (or (hash-ref lims "maxPathLength" #f) (hash-ref lims 'maxPathLength default-max-path-length))
              (or (hash-ref lims "maxQueryLength" #f) (hash-ref lims 'maxQueryLength default-max-query-length))
              (or (hash-ref lims "maxHeaderCount" #f) (hash-ref lims 'maxHeaderCount default-max-header-count))
              (or (hash-ref lims "maxHeaderLength" #f) (hash-ref lims 'maxHeaderLength default-max-header-length))
              (or (hash-ref lims "maxBodyBytes" #f) (hash-ref lims 'maxBodyBytes default-max-body-bytes))
              (or (hash-ref lims "maxJsonDepth" #f) (hash-ref lims 'maxJsonDepth default-max-json-depth))
              (safe-filter (lambda (x) (if x #t #f)) (safe-map data->waf-shape raw-shapes))))

;; ---------------------------------------------------------------------------
;; Pure Exporters: Caddyfile Snippet & Cloudflare `cf rulesets` JSON
;; ---------------------------------------------------------------------------

(define (pattern->caddy-path pat)
  (cond
    [(string=? pat "/") "/"]
    [(str-contains? pat ":path*")
     (define segs (path->segments pat))
     (define pfx-segs
       (let loop ([xs segs] [acc '()])
         (cond
           [(or (null? xs) (string=? (car xs) ":path*")) (safe-reverse acc)]
           [else (loop (cdr xs) (cons (car xs) acc))])))
     (string-append "/" (str-join pfx-segs "/") "/*")]
    [(str-prefix? pat "/:file.")
     (string-append "/*" (substring pat 6))]
    [(str-contains? pat ":")
     (define segs (path->segments pat))
     (string-append "/"
                    (str-join (safe-map (lambda (s) (if (str-prefix? s ":") "*" s)) segs)
                              "/"))]
    [else pat]))

(define (waf-policy->caddy-snippet policy)
  (define title (waf-policy-world-title policy))
  (define methods-str (str-join (waf-policy-allowed-methods policy) " "))
  (define caddy-paths
    (dedupe-sorted-strings
     (safe-map (lambda (r) (pattern->caddy-path (waf-route-rule-pattern r)))
               (waf-policy-routes policy))))
  (define max-body (waf-policy-max-body-bytes policy))
  (define lines
    (list
     (string-append "# Auto-generated positive-security WAF snippet for " title)
     (string-append "# Mode: " (waf-policy-mode policy)
                    " | Scripts: " (str-join (waf-policy-allowed-scripts policy) ", "))
     "(lsl_waf) {"
     "    @waf_bad_method {"
     (string-append "        not method " methods-str)
     "    }"
     "    respond @waf_bad_method 405"
     ""
     "    @waf_probe_or_traversal {"
     "        path_regexp waf_bad (?i)(\\.\\.|%2e%2e|%25|%00|\\\\|/\\.env|/\\.git|/wp-admin|/wp-login|\\.php$|\\.aspx?$|\\.jsp$)"
     "    }"
     "    respond @waf_probe_or_traversal 403"
     ""
     (string-append "    request_body {")
     (string-append "        max_size " (number->string max-body))
     "    }"
     ""
     "    @waf_allowed_routes {"
     (string-append "        path " (str-join caddy-paths " "))
     "    }"
     "    @waf_disallowed_route {"
     (string-append "        not path " (str-join caddy-paths " "))
     "    }"
     "    respond @waf_disallowed_route 403"
     "}"))
  (str-join lines "\n"))

(define (cf-quote-str s)
  (define len (string-length s))
  (define i 0)
  (define chunks (list "\""))
  (run-iterative
   (lambda () (< i len))
   (lambda ()
     (let inner ([k 0])
       (when (and (< k 64) (< i len))
         (define c (string-ref s i))
         (cond
           [(char=? c #\") (set! chunks (cons "\\\"" chunks))]
           [(char=? c #\\) (set! chunks (cons "\\\\" chunks))]
           [else (set! chunks (cons (string c) chunks))])
         (set! i (+ i 1))
         (inner (+ k 1))))))
  (safe-string-append (safe-reverse (cons "\"" chunks))))

(define (pattern->cf-expr pat)
  (cond
    [(string=? pat "/") "http.request.uri.path eq \"/\""]
    [(str-contains? pat ":path*")
     (define segs (path->segments pat))
     (define pfx-segs
       (let loop ([xs segs] [acc '()])
         (cond
           [(or (null? xs) (string=? (car xs) ":path*")) (safe-reverse acc)]
           [else (loop (cdr xs) (cons (car xs) acc))])))
     (string-append "starts_with(http.request.uri.path, "
                    (cf-quote-str (string-append "/" (str-join pfx-segs "/") "/"))
                    ")")]
    [(str-prefix? pat "/:file.")
     (define ext (substring pat 6))
     (string-append "ends_with(lower(http.request.uri.path), " (cf-quote-str ext) ")")]
    [(str-contains? pat ":")
     (define segs (path->segments pat))
     (define pfx-segs
       (let loop ([xs segs] [acc '()])
         (cond
           [(or (null? xs) (str-prefix? (car xs) ":")) (safe-reverse acc)]
           [else (loop (cdr xs) (cons (car xs) acc))])))
     (string-append "starts_with(http.request.uri.path, "
                    (cf-quote-str (string-append "/" (str-join pfx-segs "/") "/"))
                    ")")]
    [else
     (string-append "http.request.uri.path eq " (cf-quote-str pat))]))

(define (waf-policy->cf-ruleset-json policy)
  (define cf-action (if (string=? (waf-policy-mode policy) "enforce") "block" "log"))
  (define methods-expr
    (string-append "not (http.request.method in {"
                   (str-join (safe-map cf-quote-str (waf-policy-allowed-methods policy)) " ")
                   "})"))
  (define traversal-probe-expr
    (str-join
     (list
      "contains(lower(http.request.uri), \"..\")"
      "contains(lower(http.request.uri), \"%2e%2e\")"
      "contains(lower(http.request.uri), \"%25\")"
      "contains(lower(http.request.uri), \"%00\")"
      "contains(lower(http.request.uri.path), \"/.env\")"
      "contains(lower(http.request.uri.path), \"/.git\")"
      "contains(lower(http.request.uri.path), \"/wp-admin\")"
      "ends_with(lower(http.request.uri.path), \".php\")")
     " or "))
  (define route-clauses
    (dedupe-sorted-strings
     (safe-map (lambda (r) (pattern->cf-expr (waf-route-rule-pattern r)))
               (waf-policy-routes policy))))
  (define allowlist-expr
    (string-append "not (" (str-join route-clauses " or ") ")"))
  (define limits-expr
    (string-append "len(http.request.uri.path) gt " (number->string (waf-policy-max-path-length policy))
                   " or len(http.request.uri.query) gt " (number->string (waf-policy-max-query-length policy))))
  (hash "name" (string-append "LSL Positive-Security WAF - " (waf-policy-world-title policy))
        "kind" "zone"
        "phase" "http_request_firewall_custom"
        "description" (string-append "Compiler-derived positive-security ruleset (mode: "
                                     (waf-policy-mode policy)
                                     ", scripts: "
                                     (str-join (waf-policy-allowed-scripts policy) ",")
                                     ")")
        "rules"
        (list
         (hash "ref" "lsl_waf_methods"
               "description" "Block disallowed HTTP verbs"
               "action" cf-action
               "enabled" #t
               "expression" methods-expr)
         (hash "ref" "lsl_waf_traversal_probes"
               "description" "Block path traversal, double encoding, NUL, and scanner probes"
               "action" cf-action
               "enabled" #t
               "expression" traversal-probe-expr)
         (hash "ref" "lsl_waf_uri_limits"
               "description" "Block oversized path or query string"
               "action" cf-action
               "enabled" #t
               "expression" limits-expr)
         (hash "ref" "lsl_waf_positive_routes"
               "description" "Block requests outside compiler-derived positive route allowlist"
               "action" cf-action
               "enabled" #t
               "expression" allowlist-expr))))
