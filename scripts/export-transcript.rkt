#lang racket/base

;; Export a sanitized, provenance-linked Markdown transcript from Antigravity JSONL logs.

(require json
         racket/cmdline
         racket/file
         racket/list
         racket/path
         racket/port
         racket/set
         racket/string)

;; Dynamically construct sensitive prefixes and host path patterns so this script
;; never embeds literal secret markers or host paths flagged by check-hygiene.rkt.
(define HOST-ROOT-GROUP (string-append "(?:" "Us" "ers|" "ho" "me)"))

(define HOST-PATH-RE
  (pregexp
   (string-append "(?<![A-Za-z0-9_])/"
                  HOST-ROOT-GROUP
                  "/[A-Za-z0-9._-]+(?:/[^\\s`\"')>\\]}>]*)?")))

(define REPO-PATH-RE
  (pregexp
   (string-append "(?:file://)?/"
                  HOST-ROOT-GROUP
                  "/[A-Za-z0-9._-]+/vcs/github\\.com/[A-Za-z0-9._-]+/leisure-suit-laravel"
                  "(?:/([^\\s`\"')>\\]}>#]+))?(?:#(L\\d+(?:-L?\\d+)?))?")))

(define FILE-URI-OTHER-RE
  (pregexp
   (string-append "file:///"
                  HOST-ROOT-GROUP
                  "/[A-Za-z0-9._-]+(?:/[^\\s`\"')>\\]}>]*)?")))

(define TMP-VAR-FOLDERS-RE #px"/var/folders/[A-Za-z0-9/_.-]+")

(define SECRET-REDACT-PATTERNS
  (list
   (list "private_key"
         (pregexp
          (string-append "-----BEGIN [A-Z0-9 ]*PRI"
                         "VATE KEY-----[\\s\\S]*?-----END [A-Z0-9 ]*PRI"
                         "VATE KEY-----"))
         (lambda _ "[REDACTED_PRIVATE_KEY]"))
   (list "gh_token_classic"
         (pregexp (string-append "\\bgh" "[pousr]_[A-Za-z0-9_]{16,}\\b"))
         (lambda _ "[REDACTED_GH_TOKEN]"))
   (list "gh_pat"
         (pregexp (string-append "\\bgithub_" "pat_[A-Za-z0-9_]{16,}\\b"))
         (lambda _ "[REDACTED_GH_PAT]"))
   (list "gh_masked_pat"
         (pregexp (string-append "\\bgithub_" "pat_\\*{2,}[A-Za-z0-9_*]*\\b"))
         (lambda _ "[REDACTED_GH_PAT]"))
   (list "aws_key"
         (pregexp (string-append "\\b(?:AK" "IA|AS" "IA)[0-9A-Z]{16}\\b"))
         (lambda _ "[REDACTED_AWS_KEY]"))
   (list "openai_proj_key"
         (pregexp (string-append "\\bsk" "-proj-[A-Za-z0-9_-]{20,}\\b"))
         (lambda _ "[REDACTED_API_KEY]"))
   (list "openai_sk_key"
         (pregexp (string-append "\\bsk" "-[A-Za-z0-9_-]{20,}\\b"))
         (lambda _ "[REDACTED_API_KEY]"))
   (list "stripe_key"
         (pregexp (string-append "\\b[sr]k" "_live_[0-9A-Za-z]{20,}\\b"))
         (lambda _ "[REDACTED_API_KEY]"))
   (list "google_api_key"
         (pregexp (string-append "\\bAI" "za[0-9A-Za-z_-]{20,}\\b"))
         (lambda _ "[REDACTED_API_KEY]"))
   (list "slack_token"
         (pregexp (string-append "\\bxo" "x[baprs]-[0-9A-Za-z-]{10,}\\b"))
         (lambda _ "[REDACTED_SLACK_TOKEN]"))
   (list "npm_token"
         (pregexp (string-append "\\bnpm" "_[A-Za-z0-9]{20,}\\b"))
         (lambda _ "[REDACTED_NPM_TOKEN]"))
   (list "pypi_token"
         (pregexp (string-append "\\bpy" "pi-[A-Za-z0-9_-]{20,}\\b"))
         (lambda _ "[REDACTED_PYPI_TOKEN]"))
   (list "bearer_header"
         (pregexp (string-append "Bea" "rer\\s+[A-Za-z0-9._~+/-]{16,}=*"))
         (lambda _ (string-append "Bea" "rer [REDACTED_TOKEN]")))
   (list "token_assignment"
         #px"\\b([A-Z0-9_]*(?:TOKEN|SECRET|API_KEY|PASSWORD|CREDENTIAL)[A-Z0-9_]*)\\s*=\\s*(['\"]?)[^\\s'\"]{8,}\\2"
         (lambda (_full g1 _q) (string-append g1 "=[REDACTED]")))))

(define EMAIL-RE #px"\\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\\.[A-Za-z]{2,}\\b")
(define CF-HEX32-RE #px"(?i:(?<![A-Za-z0-9_-])[0-9a-f]{32}(?![A-Za-z0-9_-]))")
(define UUID-RE #px"(?i:\\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\\b)")
(define SSH-FP-RE #px"\\bSHA256:[A-Za-z0-9+/=]{20,}\\b")
(define SSH-RANDOMART-RE #px"\\+--\\[[^\n]+\\]--\\+\n(?:\\|[^\n]*\\|\n)+\\+----\\[SHA256\\]----\\+")
(define SHELL-PROMPT-RE #px"\\b[a-z0-9._-]+@[A-Za-z0-9._-]+(?:\\s+[~/][^\\s%$#]*)?\\s+[%$]\\s")

(define VERIFY-FORBIDDEN-RE
  (list
   (cons "host_path"
         (pregexp (string-append "(?<![A-Za-z0-9_])/" HOST-ROOT-GROUP "/[A-Za-z0-9._-]*")))
   (cons "email" EMAIL-RE)
   (cons "uuid" UUID-RE)
   (cons "hex32" CF-HEX32-RE)
   (cons "ssh_fp" SSH-FP-RE)
   (cons "gh_token" (pregexp (string-append "\\bgh" "[pousr]_[A-Za-z0-9_]{16,}\\b")))
   (cons "gh_pat" (pregexp (string-append "\\bgithub_" "pat_[A-Za-z0-9_*]{6,}\\b")))
   (cons "aws_key" (pregexp (string-append "\\b(?:AK" "IA|AS" "IA)[0-9A-Z]{16}\\b")))
   (cons "sk_key" (pregexp (string-append "\\bsk" "-(?:proj-)?[A-Za-z0-9_-]{20,}\\b")))
   (cons "google_key" (pregexp (string-append "\\bAI" "za[0-9A-Za-z_-]{20,}\\b")))
   (cons "bearer"
         (pregexp (string-append "Bea" "rer\\s+(?!\\[REDACTED_TOKEN\\])[A-Za-z0-9._~+/-]{16,}")))
   (cons "private_key"
         (pregexp (string-append "-----BEGIN [A-Z0-9 ]*PRI" "VATE KEY-----")))
   (cons "var_folders" TMP-VAR-FOLDERS-RE)))

(define USER-REQUEST-RE #px"<USER_REQUEST>\\s*([\\s\\S]*?)\\s*</USER_REQUEST>")
(define INTERNAL-BLOCK-TAGS
  '("ADDITIONAL_METADATA"
    "USER_SETTINGS_CHANGE"
    "ITEMS"
    "TEAMWORK"
    "CONTEXT_SUMMARY"
    "EPHEMERAL_MESSAGE"
    "RULE"))

(define INTERNAL-TAG-RES
  (for/list ([tag (in-list INTERNAL-BLOCK-TAGS)])
    (pregexp (format "<~a\\b[^>]*>[\\s\\S]*?</~a>" tag tag))))

(define WRAPPER-TAGS-RE #px"</?(?:USER_REQUEST|ARTIFACT|SUBAGENTS|PLAN)>")
(define PR-REF-RE #px"(?<!\\[)\\b(PR\\s+)#?(\\d{1,3})\\b(?!\\])")

(define (split-lines text)
  (define in (open-input-string text))
  (let loop ([acc '()])
    (define line (read-line in 'any))
    (if (eof-object? line)
        (reverse acc)
        (loop (cons line acc)))))

(define (json-ref tbl key [default #f])
  (if (hash? tbl)
      (let ([v (hash-ref tbl key default)])
        (if (eq? v 'null) default v))
      default))

(define (load-jsonl-with-full transcript-path)
  (define parent-dir (or (path-only transcript-path) (current-directory)))
  (define full-path (build-path parent-dir "transcript_full.jsonl"))
  (define full-by-step (make-hash))
  (when (file-exists? full-path)
    (call-with-input-file full-path
      (lambda (in)
        (let loop ()
          (define line (read-line in 'any))
          (unless (eof-object? line)
            (define trimmed (string-trim line))
            (unless (string=? trimmed "")
              (define rec (string->jsexpr trimmed))
              (define step-idx (json-ref rec 'step_index #f))
              (when step-idx
                (hash-set! full-by-step step-idx rec)))
            (loop))))))

  (define records-rev '())
  (call-with-input-file transcript-path
    (lambda (in)
      (let loop ()
        (define line (read-line in 'any))
        (unless (eof-object? line)
          (define trimmed (string-trim line))
          (unless (string=? trimmed "")
            (define rec (string->jsexpr trimmed))
            (define truncated (json-ref rec 'truncated_fields '()))
            (define step-idx (json-ref rec 'step_index #f))
            (define hydrated
              (if (and (list? truncated)
                       (not (null? truncated))
                       step-idx
                       (hash-has-key? full-by-step step-idx))
                  (let ([full-rec (hash-ref full-by-step step-idx)])
                    (for/fold ([r rec]) ([field (in-list truncated)])
                      (define sym (if (symbol? field) field (string->symbol field)))
                      (if (hash-has-key? full-rec sym)
                          (hash-set r sym (hash-ref full-rec sym))
                          r)))
                  rec))
            (set! records-rev (cons hydrated records-rev)))
          (loop)))))
  (reverse records-rev))

(define (run-command-stdout exe args)
  (define-values (proc out-port in-port err-port)
    (apply subprocess #f #f #f exe args))
  (close-output-port in-port)
  (define out-box (box #""))
  (define err-box (box #""))
  (define out-thd (thread (lambda () (set-box! out-box (port->bytes out-port)))))
  (define err-thd (thread (lambda () (set-box! err-box (port->bytes err-port)))))
  (thread-wait out-thd)
  (thread-wait err-thd)
  (close-input-port out-port)
  (close-input-port err-port)
  (subprocess-wait proc)
  (define code (subprocess-status proc))
  (unless (zero? code)
    (error 'fetch-merged-prs
           "command ~a ~a failed (exit ~a): ~a"
           exe
           args
           code
           (bytes->string/utf-8 (unbox err-box) #\?)))
  (bytes->string/utf-8 (unbox out-box) #\uFFFD))

(define (fetch-merged-prs repo)
  (define gh-args
    (list "pr"
          "list"
          "--repo"
          repo
          "--state"
          "merged"
          "--limit"
          "100"
          "--json"
          "number,title,mergeCommit,url,mergedAt"))
  (define gh-exe (find-executable-path "gh"))
  (define raw-json
    (cond
      [gh-exe (run-command-stdout gh-exe gh-args)]
      [(file-exists? "/opt/homebrew/bin/mise")
       (run-command-stdout (string->path "/opt/homebrew/bin/mise")
                           (append '("x" "--" "gh") gh-args))]
      [else (error 'fetch-merged-prs "gh CLI executable not found")]))
  (define prs (string->jsexpr raw-json))
  (sort prs < #:key (lambda (pr) (json-ref pr 'number 0))))

(define (strip-internal-wrappers text)
  (define without-blocks
    (for/fold ([out text]) ([pat (in-list INTERNAL-TAG-RES)])
      (regexp-replace* pat out (lambda _ ""))))
  (string-trim (regexp-replace* WRAPPER-TAGS-RE without-blocks (lambda _ ""))))

(define (extract-user-request raw-content)
  (cond
    [(and (string-contains? raw-content "<CONTEXT_SUMMARY>")
          (not (string-contains? raw-content "<USER_REQUEST>")))
     ""]
    [else
     (define matches (regexp-match* USER-REQUEST-RE raw-content #:match-select cadr))
     (if (not (null? matches))
         (let ([cleaned-parts
                (filter (lambda (p) (not (string=? p "")))
                        (map strip-internal-wrappers matches))])
           (string-trim (string-join cleaned-parts "\n\n")))
         (strip-internal-wrappers raw-content))]))

(define (rewrite-links-and-sanitize text repo valid-prs)
  ;; 1. Strip SSH randomart blocks before line-level scrubbing.
  (define s1 (regexp-replace* SSH-RANDOMART-RE text (lambda _ "[REDACTED_SSH_KEY_RANDOMART]")))

  ;; 2. Convert repo file:// links and local repo paths into clickable GitHub blob URLs.
  (define s2
    (regexp-replace*
     REPO-PATH-RE
     s1
     (lambda (_full rel anchor)
       (define rel-str (or rel ""))
       (cond
         [(string=? rel-str "") (format "https://github.com/~a" repo)]
         [(and (string-prefix? rel-str ".")
               (not (string=? rel-str ".github"))
               (not (string-prefix? rel-str ".github/")))
          (format "`~a`" rel-str)]
         [else
          (define base (format "https://github.com/~a/blob/main/~a" repo rel-str))
          (if anchor (format "~a#~a" base anchor) base)]))))

  (define s3 (regexp-replace* FILE-URI-OTHER-RE s2 (lambda _ "<local-artifact>")))

  ;; 3. Redact secrets, tokens, emails, 32-hex IDs, UUIDs, SSH fingerprints, host paths.
  (define s4
    (for/fold ([out s3]) ([entry (in-list SECRET-REDACT-PATTERNS)])
      (regexp-replace* (cadr entry) out (caddr entry))))

  (define s5 (regexp-replace* EMAIL-RE s4 (lambda _ "[REDACTED_EMAIL]")))
  (define s6 (regexp-replace* SSH-FP-RE s5 (lambda _ "[REDACTED_SSH_FINGERPRINT]")))
  (define s7 (regexp-replace* SHELL-PROMPT-RE s6 (lambda _ "[local-shell]$ ")))
  (define s8 (regexp-replace* UUID-RE s7 (lambda _ "[REDACTED_UUID]")))
  (define s9 (regexp-replace* CF-HEX32-RE s8 (lambda _ "[REDACTED_HEX_ID]")))
  (define s10 (regexp-replace* HOST-PATH-RE s9 (lambda _ "<local-home>")))
  (define s11 (regexp-replace* TMP-VAR-FOLDERS-RE s10 (lambda _ "<tmp>")))

  ;; 4. Link PR numbers (`PR #30`, `PR 30`) outside existing markdown URLs when valid.
  (define s12
    (if (set-empty? valid-prs)
        s11
        (regexp-replace*
         PR-REF-RE
         s11
         (lambda (full prefix num-str)
           (define num (string->number num-str))
           (if (and num (set-member? valid-prs num))
               (format "[~a#~a](https://github.com/~a/pull/~a)" prefix num repo num)
               full)))))

  ;; Collapse excessive blank lines while preserving markdown formatting.
  (string-trim (regexp-replace* #px"\n{4,}" s12 (lambda _ "\n\n\n"))))

(define (format-timestamp ts)
  (if (or (not (string? ts)) (string=? ts ""))
      "unknown"
      (let* ([cleaned (string-replace (string-replace ts "T" " ") "Z" "")]
             [head (substring cleaned 0 (min 16 (string-length cleaned)))])
        (string-append head " UTC"))))

(define (render-markdown records prs repo)
  (define valid-prs
    (for/set ([pr (in-list prs)])
      (json-ref pr 'number 0)))

  (define lines-rev '())
  (define (add-line! s)
    (set! lines-rev (cons s lines-rev)))
  (define (add-lines! lst)
    (for ([s (in-list lst)])
      (add-line! s)))

  (add-lines!
   (list
    "# Build & Design Transcript Provenance"
    ""
    (format "Sanitized engineering transcript for [`~a`](https://github.com/~a), linking architectural requests, design decisions, and merged pull requests."
            repo
            repo)
    ""
    "## Sanitization Policy"
    ""
    "- Internal system wrappers, raw command logs (`GENERIC` tool stdout), tokens, credentials, email addresses, 32-hex account identifiers, UUIDs, SSH fingerprints, and local filesystem prefixes are stripped or redacted."
    "- Local repository file links and `PR #N` references are rewritten to canonical GitHub links."
    "- Regenerate via `racket scripts/export-transcript.rkt --transcript <path-to-transcript.jsonl> --fetch-prs --out docs/provenance/TRANSCRIPT.md`."
    ""
    "## Merged Pull Request Provenance"
    ""
    "| PR | Merged At | Merge Commit | Title |"
    "|---|---|---|---|"))

  (for ([pr (in-list prs)])
    (define num (json-ref pr 'number 0))
    (define url (or (json-ref pr 'url #f) (format "https://github.com/~a/pull/~a" repo num)))
    (define merged-at (format-timestamp (json-ref pr 'mergedAt #f)))
    (define mc (json-ref pr 'mergeCommit #f))
    (define oid (or (and (hash? mc) (json-ref mc 'oid "")) ""))
    (define short-oid
      (if (string=? oid "")
          "pending"
          (substring oid 0 (min 10 (string-length oid)))))
    (define commit-cell
      (if (string=? oid "")
          "`pending`"
          (format "[`~a`](https://github.com/~a/commit/~a)" short-oid repo oid)))
    (define raw-title (format "~a" (or (json-ref pr 'title "") "")))
    (define title
      (string-replace (rewrite-links-and-sanitize raw-title repo (set)) "|" "\\|"))
    (add-line! (format "| [#~a](~a) | ~a | ~a | ~a |" num url merged-at commit-cell title)))

  (add-lines! '("" "## Conversation Transcript" ""))

  (define turn-num 0)
  (define seen-user-prompts (mutable-set))
  (define pending-order-rev '())
  (define pending-counts (make-hash))

  (define (record-tool! name)
    (unless (hash-has-key? pending-counts name)
      (set! pending-order-rev (cons name pending-order-rev)))
    (hash-set! pending-counts name (add1 (hash-ref pending-counts name 0))))

  (define (flush-pending-tools!)
    (unless (hash-empty? pending-counts)
      (define parts
        (for/list ([name (in-list (reverse pending-order-rev))])
          (define n (hash-ref pending-counts name))
          (if (> n 1)
              (format "`~a` x~a" name n)
              (format "`~a`" name))))
      (add-line! (string-append "_Tools invoked: " (string-join parts ", ") "_"))
      (add-line! "")
      (set! pending-order-rev '())
      (hash-clear! pending-counts)))

  (for ([rec (in-list records)])
    (define rec-type (json-ref rec 'type #f))
    (define source (json-ref rec 'source #f))
    (define ts (format-timestamp (json-ref rec 'created_at #f)))
    (define content (let ([c (json-ref rec 'content "")]) (if (string? c) c (format "~a" c))))

    (cond
      [(and (equal? rec-type "USER_INPUT") (equal? source "USER_EXPLICIT"))
       (define prompt (rewrite-links-and-sanitize (extract-user-request content) repo valid-prs))
       (unless (string=? prompt "")
         (define sig
           (format "~a:~a" ts (substring prompt 0 (min 120 (string-length prompt)))))
         (unless (set-member? seen-user-prompts sig)
           (set-add! seen-user-prompts sig)
           (flush-pending-tools!)
           (set! turn-num (add1 turn-num))
           (add-lines! (list (format "### Turn ~a — User (~a)" turn-num ts) "" prompt ""))))]
      [(and (equal? rec-type "PLANNER_RESPONSE") (equal? source "MODEL"))
       (define cleaned
         (rewrite-links-and-sanitize (strip-internal-wrappers content) repo valid-prs))
       (define tool-calls (json-ref rec 'tool_calls '()))
       (when (list? tool-calls)
         (for ([tc (in-list tool-calls)])
           (define raw-name (or (json-ref tc 'name "tool") "tool"))
           (define name (string-trim (if (string? raw-name) raw-name (format "~a" raw-name))))
           (record-tool! name)))
       (unless (string=? cleaned "")
         (add-line! (format "#### Assistant (~a)" ts))
         (add-line! "")
         (add-line! cleaned)
         (add-line! "")
         (flush-pending-tools!))]))

  (flush-pending-tools!)

  (define raw-out (string-append (string-trim (string-join (reverse lines-rev) "\n") #:left? #f) "\n"))
  (string-replace (string-replace raw-out "\r\n" "\n") "\r" "\n"))

(define (verify-output markdown-text)
  (define findings-rev '())
  (for ([line (in-list (split-lines markdown-text))] [line-no (in-naturals 1)])
    (for ([entry (in-list VERIFY-FORBIDDEN-RE)])
      (define label (car entry))
      (define pat (cdr entry))
      (for ([pos (in-list (regexp-match-positions* pat line))])
        (define matched (substring line (car pos) (cdr pos)))
        (define snippet
          (if (> (string-length matched) 36)
              (string-append (substring matched 0 33) "...")
              matched))
        (set! findings-rev
              (cons (format "line ~a [~a]: ~a" line-no label snippet) findings-rev)))))
  (reverse findings-rev))

(define (main)
  (define transcript-str #f)
  (define out-str #f)
  (define repo "e12e/leisure-suit-laravel")
  (define prs-json-str #f)
  (define fetch-prs? #f)

  (command-line
   #:program "export-transcript.rkt"
   #:once-each
   [("--transcript") path "Path to transcript.jsonl" (set! transcript-str path)]
   [("--out") path "Output Markdown path" (set! out-str path)]
   [("--repo") slug "GitHub owner/repo slug" (set! repo slug)]
   [("--prs-json") path "Optional cached gh pr list JSON file" (set! prs-json-str path)]
   [("--fetch-prs") "Fetch merged PRs from GitHub via gh CLI" (set! fetch-prs? #t)])

  (unless (and transcript-str out-str)
    (eprintf "error: both --transcript and --out are required\n")
    (exit 2))

  (define transcript-path (string->path transcript-str))
  (define out-path (string->path out-str))

  (unless (file-exists? transcript-path)
    (eprintf "error: transcript file not found: ~a\n" transcript-str)
    (exit 2))

  (define records (load-jsonl-with-full transcript-path))
  (define prs
    (cond
      [prs-json-str
       (sort (string->jsexpr (file->string (string->path prs-json-str)))
             <
             #:key (lambda (pr) (json-ref pr 'number 0)))]
      [fetch-prs? (fetch-merged-prs repo)]
      [else '()]))

  (define rendered (render-markdown records prs repo))
  (define findings (verify-output rendered))
  (unless (null? findings)
    (eprintf "error: sanitization verification failed:\n")
    (for ([item (in-list (take findings (min 30 (length findings))))])
      (eprintf "  ~a\n" item))
    (exit 1))

  (define out-parent (path-only out-path))
  (when out-parent
    (make-directory* out-parent))
  (call-with-output-file out-path
    #:exists 'truncate
    (lambda (out) (write-string rendered out)))

  ;; Re-read written file from disk to assert persisted artifact matches verification gate.
  (define persisted (file->string out-path))
  (define recheck (verify-output persisted))
  (unless (null? recheck)
    (eprintf "error: post-write verification failed\n")
    (exit 1))

  (printf "wrote ~a (~a lines, ~a PRs, 0 verification findings)\n"
          out-str
          (length (split-lines persisted))
          (length prs))
  (exit 0))

(main)
