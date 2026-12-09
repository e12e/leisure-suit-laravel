#lang racket/base

;; Repository security and hygiene scanner for leisure-suit-laravel.
;;
;; Supports both working-tree/tracked checks (default) and full Git history
;; blob/object checks (--all-history).

(require racket/cmdline
         racket/file
         racket/list
         racket/path
         racket/port
         racket/runtime-path
         racket/set
         racket/string)

(define-runtime-path scripts-dir ".")

;; Dynamically construct secret prefixes and host path patterns so this script
;; never embeds literal secret markers or host paths that self-trigger.
(define SECRET-PATTERN-STRINGS
  (list
   (cons "GitHub classic PAT"
         (string-append "(?<![A-Za-z0-9_])gh" "p_[A-Za-z0-9]{20,}"))
   (cons "GitHub fine-grained PAT"
         (string-append "(?<![A-Za-z0-9_])github_" "pat_[A-Za-z0-9_]{20,}"))
   (cons "GitHub OAuth token"
         (string-append "(?<![A-Za-z0-9_])gh" "o_[A-Za-z0-9]{20,}"))
   (cons "GitHub user-to-server token"
         (string-append "(?<![A-Za-z0-9_])gh" "u_[A-Za-z0-9]{20,}"))
   (cons "GitHub server-to-server token"
         (string-append "(?<![A-Za-z0-9_])gh" "s_[A-Za-z0-9]{20,}"))
   (cons "AWS access key ID"
         (string-append "(?<![A-Za-z0-9_])AK" "IA[0-9A-Z]{16}(?![A-Za-z0-9])"))
   (cons "AWS temporary access key ID"
         (string-append "(?<![A-Za-z0-9_])AS" "IA[0-9A-Z]{16}(?![A-Za-z0-9])"))
   (cons "PEM private key header"
         (string-append "-----BEGIN [A-Z0-9 ]*PRI" "VATE KEY-----"))
   (cons "OpenAI / generic sk- key"
         (string-append "(?<![A-Za-z0-9_-])sk" "-[A-Za-z0-9_-]{20,}"))
   (cons "OpenAI project key"
         (string-append "(?<![A-Za-z0-9_-])sk" "-proj-[A-Za-z0-9_-]{20,}"))
   (cons "Stripe live secret key"
         (string-append "(?<![A-Za-z0-9_])sk" "_live_[0-9A-Za-z]{20,}"))
   (cons "Stripe restricted live key"
         (string-append "(?<![A-Za-z0-9_])rk" "_live_[0-9A-Za-z]{20,}"))
   (cons "Google API key"
         (string-append "(?<![A-Za-z0-9_])AI" "za[0-9A-Za-z_-]{35}"))
   (cons "Slack token"
         (string-append "(?<![A-Za-z0-9_])xo" "x[baprs]-[0-9A-Za-z-]{10,}"))
   (cons "npm token"
         (string-append "(?<![A-Za-z0-9_])npm" "_[A-Za-z0-9]{36}"))
   (cons "PyPI token"
         (string-append "(?<![A-Za-z0-9_])py" "pi-[A-Za-z0-9_-]{32,}"))
   (cons "Bearer token"
         (string-append "\\bBea" "rer\\s+[A-Za-z0-9._-]{20,}"))))

(define SECRET-PATTERNS
  (for/list ([entry (in-list SECRET-PATTERN-STRINGS)])
    (cons (car entry) (pregexp (cdr entry)))))

(define COMBINED-SECRET-RE
  (pregexp
   (string-join (for/list ([entry (in-list SECRET-PATTERN-STRINGS)])
                  (string-append "(?:" (cdr entry) ")"))
                "|")))

(define FORBIDDEN-EXTENSIONS
  '(".bin" ".gguf" ".wav" ".sqlite" ".sqlite3" ".db" ".pem" ".key" ".p12" ".pfx"))

(define FORBIDDEN-DIRS
  (set ".cloudflare" ".wrangler" "models" "dist" "js-build" "compiled"))

(define HOST-PATH-RE
  (pregexp (string-append "(?<![A-Za-z0-9_])/(?:" "Us" "ers|" "ho" "me)/[A-Za-z0-9._-]*")))

(define SHA-USES-RE
  #px"^[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+(?:/[A-Za-z0-9_.-]+)*@[0-9a-f]{40}$")
(define USES-LINE-RE #px"^\\s*(?:-\\s*)?uses:\\s*(.+?)\\s*$")
(define TOP-PERMISSIONS-RE
  #px"^permissions:\\s*(?:#.*)?$|^permissions:\\s*\\{.*\\}\\s*(?:#.*)?$")

(define RUNNABLE-PREFIXES
  '("core/" "lang/" "adapters/" "scripts/" "tests/" "examples/" ".github/workflows/"))
(define RUNNABLE-EXTENSIONS '(".toml" ".yml" ".yaml" ".json"))

(define (run-git repo-root args [stdin-bytes #f])
  (define git-exe
    (or (find-executable-path "git")
        (error 'check-hygiene "git executable not found")))
  (parameterize ([current-directory repo-root])
    (define-values (proc out-port in-port err-port)
      (apply subprocess #f #f #f git-exe args))
    (define writer-thd
      (thread
       (lambda ()
         (when stdin-bytes
           (write-bytes stdin-bytes in-port))
         (close-output-port in-port))))
    (define out-box (box #""))
    (define err-box (box #""))
    (define out-thd (thread (lambda () (set-box! out-box (port->bytes out-port)))))
    (define err-thd (thread (lambda () (set-box! err-box (port->bytes err-port)))))
    (thread-wait writer-thd)
    (thread-wait out-thd)
    (thread-wait err-thd)
    (close-input-port out-port)
    (close-input-port err-port)
    (subprocess-wait proc)
    (define code (subprocess-status proc))
    (unless (zero? code)
      (error 'run-git
             "git ~a failed (exit ~a): ~a"
             args
             code
             (bytes->string/utf-8 (unbox err-box) #\?)))
    (unbox out-box)))

(define (split-lines text)
  (define in (open-input-string text))
  (let loop ([acc '()])
    (define line (read-line in 'any))
    (if (eof-object? line)
        (reverse acc)
        (loop (cons line acc)))))

(define (redact-match text)
  (define len (string-length text))
  (define prefix
    (if (>= len 6)
        (substring text 0 6)
        (substring text 0 (min 4 len))))
  (format "~a***(len=~a)" prefix len))

(define (list-tracked-files repo-root)
  (define raw (run-git repo-root '("ls-files" "-z")))
  (define decoded (bytes->string/utf-8 raw #\uFFFD))
  (filter (lambda (p) (not (string=? p ""))) (regexp-split #rx"\0" decoded)))

(define (scan-text-for-secrets text location)
  (if (not (regexp-match? COMBINED-SECRET-RE text))
      '()
      (let ([findings-rev '()])
        (for ([line (in-list (split-lines text))] [lineno (in-naturals 1)])
          (when (regexp-match? COMBINED-SECRET-RE line)
            (for ([entry (in-list SECRET-PATTERNS)])
              (define label (car entry))
              (define pat (cdr entry))
              (for ([pos (in-list (regexp-match-positions* pat line))])
                (define matched (substring line (car pos) (cdr pos)))
                (set! findings-rev
                      (cons (format "~a:~a: ~a (~a)" location lineno label (redact-match matched))
                            findings-rev))))))
        (reverse findings-rev))))

(define (is-forbidden-artifact-path rel-path)
  (define parts (string-split rel-path "/" #:trim? #f))
  (define name (if (null? parts) rel-path (last parts)))
  (define lower-name (string-downcase name))
  (cond
    [(or (string=? name ".env") (string-prefix? name ".env.") (string=? name ".dev.vars"))
     (format "forbidden env/secrets filename (~a)" name)]
    [(ormap (lambda (ext) (string-suffix? lower-name ext)) FORBIDDEN-EXTENSIONS)
     (format "forbidden binary/state/key extension (~a)" name)]
    [(for/or ([parent (in-list (if (> (length parts) 1) (drop-right parts 1) '()))])
       (and (set-member? FORBIDDEN-DIRS parent) parent))
     => (lambda (dir) (format "forbidden build/model/state directory (~a/)" dir))]
    [else #f]))

(define (is-runnable-config-or-source rel-path)
  (or (member rel-path '("mise.toml" "info.rkt"))
      (ormap (lambda (ext) (string-suffix? rel-path ext)) RUNNABLE-EXTENSIONS)
      (ormap (lambda (pfx) (string-prefix? rel-path pfx)) RUNNABLE-PREFIXES)))

(define (bytes-index-of-byte bs target-byte start)
  (define total (bytes-length bs))
  (let loop ([i start])
    (cond
      [(>= i total) #f]
      [(= (bytes-ref bs i) target-byte) i]
      [else (loop (add1 i))])))

(define (split-once-space line)
  (define len (string-length line))
  (let loop ([i 0])
    (cond
      [(>= i len) (values line "")]
      [(char=? (string-ref line i) #\space)
       (values (substring line 0 i) (substring line (add1 i)))]
      [else (loop (add1 i))])))

(define (check-secrets repo-root tracked-files all-history?)
  (define findings-rev '())
  (for ([rel-path (in-list tracked-files)])
    (define full-path (build-path repo-root rel-path))
    (when (file-exists? full-path)
      (define text (bytes->string/utf-8 (file->bytes full-path) #\uFFFD))
      (for ([f (in-list (scan-text-for-secrets text (format "working-tree:~a" rel-path)))])
        (set! findings-rev (cons f findings-rev)))))

  (define commit-count 0)
  (define blob-count 0)

  (when all-history?
    (define cnt-str
      (string-trim (bytes->string/utf-8 (run-git repo-root '("rev-list" "--count" "--all")) #\uFFFD)))
    (set! commit-count (or (string->number cnt-str) 0))
    (define obj-raw
      (bytes->string/utf-8 (run-git repo-root '("rev-list" "--objects" "--all")) #\uFFFD))
    (define sha->paths (make-hash))
    (define ordered-shas-rev '())
    (for ([line (in-list (split-lines obj-raw))])
      (unless (string=? (string-trim line) "")
        (define-values (sha obj-path) (split-once-space line))
        (unless (hash-has-key? sha->paths sha)
          (hash-set! sha->paths sha (mutable-set))
          (set! ordered-shas-rev (cons sha ordered-shas-rev)))
        (unless (string=? obj-path "")
          (set-add! (hash-ref sha->paths sha) obj-path))))

    (define ordered-shas (reverse ordered-shas-rev))
    (unless (null? ordered-shas)
      (define batch-input
        (string->bytes/utf-8 (string-append (string-join ordered-shas "\n") "\n")))
      (define data (run-git repo-root '("cat-file" "--batch") batch-input))
      (define total (bytes-length data))
      (let loop ([pos 0])
        (when (< pos total)
          (define nl (bytes-index-of-byte data 10 pos))
          (when nl
            (define header (bytes->string/utf-8 (subbytes data pos nl) #\uFFFD))
            (define next-pos (add1 nl))
            (define header-parts (string-split header " " #:trim? #f))
            (cond
              [(or (< (length header-parts) 3) (string=? (cadr header-parts) "missing"))
               (loop next-pos)]
              [else
               (define obj-sha (car header-parts))
               (define obj-type (cadr header-parts))
               (define size (string->number (caddr header-parts)))
               (define content-end (+ next-pos size))
               (when (string=? obj-type "blob")
                 (set! blob-count (add1 blob-count))
                 (define content (subbytes data next-pos (min total content-end)))
                 (define paths (sort (set->list (hash-ref sha->paths obj-sha (set))) string<?))
                 (define label-path (if (null? paths) "<unnamed>" (car paths)))
                 (define text (bytes->string/utf-8 content #\uFFFD))
                 (define short-sha (substring obj-sha 0 (min 12 (string-length obj-sha))))
                 (for ([f (in-list (scan-text-for-secrets
                                    text
                                    (format "git-blob:~a(~a)" short-sha label-path)))])
                   (set! findings-rev (cons f findings-rev))))
               (loop (add1 content-end))]))))))

  (values (reverse findings-rev) commit-count blob-count))

(define (check-forbidden-artifacts repo-root tracked-files all-history?)
  (define findings-rev '())
  (define seen-paths (mutable-set))

  (for ([rel-path (in-list tracked-files)])
    (set-add! seen-paths rel-path)
    (define reason (is-forbidden-artifact-path rel-path))
    (when reason
      (set! findings-rev (cons (format "tracked:~a: ~a" rel-path reason) findings-rev))))

  (define historical-paths (mutable-set))
  (when all-history?
    (define obj-raw
      (bytes->string/utf-8 (run-git repo-root '("rev-list" "--objects" "--all")) #\uFFFD))
    (for ([line (in-list (split-lines obj-raw))])
      (define-values (_sha raw-path) (split-once-space line))
      (define obj-path (string-trim raw-path))
      (unless (or (string=? obj-path "") (set-member? historical-paths obj-path))
        (set-add! historical-paths obj-path)
        (unless (set-member? seen-paths obj-path)
          (define reason (is-forbidden-artifact-path obj-path))
          (when reason
            (set! findings-rev (cons (format "history:~a: ~a" obj-path reason) findings-rev)))))))

  (values (reverse findings-rev) (set-count historical-paths)))

(define (strip-yaml-inline-comment value)
  (define len (string-length value))
  (let loop ([idx 0] [in-single? #f] [in-double? #f])
    (cond
      [(>= idx len) (string-trim value)]
      [else
       (define ch (string-ref value idx))
       (cond
         [(and (char=? ch #\') (not in-double?))
          (loop (add1 idx) (not in-single?) in-double?)]
         [(and (char=? ch #\") (not in-single?))
          (loop (add1 idx) in-single? (not in-double?))]
         [(and (char=? ch #\#) (not in-single?) (not in-double?))
          (if (or (= idx 0) (char-whitespace? (string-ref value (sub1 idx))))
              (string-trim (substring value 0 idx))
              (loop (add1 idx) in-single? in-double?))]
         [else (loop (add1 idx) in-single? in-double?)])])))

(define (unquote-yaml-scalar value)
  (define len (string-length value))
  (if (and (>= len 2)
           (or (and (char=? (string-ref value 0) #\") (char=? (string-ref value (sub1 len)) #\"))
               (and (char=? (string-ref value 0) #\') (char=? (string-ref value (sub1 len)) #\'))))
      (substring value 1 (sub1 len))
      value))

(define (count-leading-spaces s)
  (define len (string-length s))
  (let loop ([i 0])
    (if (and (< i len) (char=? (string-ref s i) #\space))
        (loop (add1 i))
        i)))

(define (check-workflows repo-root)
  (define workflows-dir (build-path repo-root ".github" "workflows"))
  (define workflow-files
    (if (directory-exists? workflows-dir)
        (sort
         (for/list ([p (in-list (directory-list workflows-dir #:build? #t))]
                    #:when (and (file-exists? p)
                                (let ([s (path->string p)])
                                  (or (string-suffix? s ".yml")
                                      (string-suffix? s ".yaml")))))
           p)
         (lambda (a b) (string<? (path->string a) (path->string b))))
        '()))
  (cond
    [(null? workflow-files)
     (values '(".github/workflows/: no workflow YAML files found") '())]
    [else
     (define findings-rev '())
     (define checked-paths-rev '())
     (for ([wf (in-list workflow-files)])
       (define rel-wf
         (string-replace (path->string (find-relative-path repo-root wf)) "\\" "/"))
       (set! checked-paths-rev (cons rel-wf checked-paths-rev))
       (define lines (split-lines (file->string wf)))

       (define has-top-permissions? #f)
       (define in-jobs? #f)
       (define jobs-indent 0)
       (define current-job #f)
       (define job-indent 0)
       (define job-has-permissions (make-hash))

       (for ([raw-line (in-list lines)] [lineno (in-naturals 1)])
         (define stripped (string-trim raw-line))
         (unless (or (string=? stripped "") (string-prefix? stripped "#"))
           (define indent (count-leading-spaces raw-line))

           (when (and (= indent 0) (regexp-match? TOP-PERMISSIONS-RE stripped))
             (set! has-top-permissions? #t)
             (when (or (string-contains? stripped "write-all")
                       (string-contains? stripped "read-all"))
               (set! findings-rev
                     (cons (format "~a:~a: overly broad permissions (~a)"
                                   rel-wf
                                   lineno
                                   stripped)
                           findings-rev))))

           (cond
             [(and (= indent 0) (string=? stripped "jobs:"))
              (set! in-jobs? #t)
              (set! jobs-indent indent)
              (set! current-job #f)]
             [else
              (when (and (= indent 0) (not (string=? stripped "jobs:")))
                (set! in-jobs? #f)
                (set! current-job #f))

              (when in-jobs?
                (cond
                  [(and (> indent jobs-indent)
                        (not current-job)
                        (string-suffix? stripped ":"))
                   (set! job-indent indent)
                   (set! current-job
                         (string-trim (substring stripped 0 (sub1 (string-length stripped)))))
                   (hash-set! job-has-permissions current-job #f)]
                  [(and (= indent job-indent) (string-suffix? stripped ":"))
                   (set! current-job
                         (string-trim (substring stripped 0 (sub1 (string-length stripped)))))
                   (hash-set! job-has-permissions current-job #f)]
                  [(and current-job (> indent job-indent))
                   (when (string-prefix? stripped "permissions:")
                     (hash-set! job-has-permissions current-job #t)
                     (when (or (string-contains? stripped "write-all")
                               (string-contains? stripped "read-all"))
                       (set! findings-rev
                             (cons (format "~a:~a: overly broad job permissions (~a)"
                                           rel-wf
                                           lineno
                                           stripped)
                                   findings-rev))))]))

              (define uses-match (regexp-match USES-LINE-RE raw-line))
              (when uses-match
                (define raw-target (strip-yaml-inline-comment (cadr uses-match)))
                (define target (unquote-yaml-scalar raw-target))
                (unless (string-prefix? target "./")
                  (unless (regexp-match? SHA-USES-RE target)
                    (set! findings-rev
                          (cons (format "~a:~a: action not pinned to 40-char lowercase commit SHA (~a)"
                                        rel-wf
                                        lineno
                                        target)
                                findings-rev)))))])))

       (unless has-top-permissions?
         (when (or (hash-empty? job-has-permissions)
                   (not (andmap values (hash-values job-has-permissions))))
           (set! findings-rev
                 (cons (format "~a: missing explicit top-level or per-job permissions block" rel-wf)
                       findings-rev)))))

     (values (reverse findings-rev) (reverse checked-paths-rev))]))

(define (check-host-paths repo-root tracked-files)
  (define findings-rev '())
  (define scanned 0)
  (for ([rel-path (in-list tracked-files)])
    (when (is-runnable-config-or-source rel-path)
      (define full-path (build-path repo-root rel-path))
      (when (file-exists? full-path)
        (set! scanned (add1 scanned))
        (define text (bytes->string/utf-8 (file->bytes full-path) #\uFFFD))
        (for ([line (in-list (split-lines text))] [lineno (in-naturals 1)])
          (define m (regexp-match HOST-PATH-RE line))
          (when m
            (set! findings-rev
                  (cons (format "~a:~a: host-specific user path (~a)" rel-path lineno (car m))
                        findings-rev)))))))
  (values (reverse findings-rev) scanned))

(define (main)
  (define all-history? #f)
  (command-line
   #:program "check-hygiene.rkt"
   #:once-each
   [("--all-history") "Scan all Git commits, blobs, and historical object paths in addition to tracked files."
                      (set! all-history? #t)])

  (define repo-root (simplify-path (build-path scripts-dir 'up)))
  (define tracked-files (list-tracked-files repo-root))

  (define-values (secret-findings commit-count blob-count)
    (check-secrets repo-root tracked-files all-history?))
  (define-values (artifact-findings hist-path-count)
    (check-forbidden-artifacts repo-root tracked-files all-history?))
  (define-values (workflow-findings workflow-paths)
    (check-workflows repo-root))
  (define-values (host-findings runnable-count)
    (check-host-paths repo-root tracked-files))

  (define has-findings?
    (not (and (null? secret-findings)
              (null? artifact-findings)
              (null? workflow-findings)
              (null? host-findings))))

  (if (not (null? secret-findings))
      (for ([item (in-list secret-findings)])
        (eprintf "[fail] secret: ~a\n" item))
      (if all-history?
          (printf "[ok] 0 secret patterns across ~a tracked files (~a commits / ~a blobs scanned)\n"
                  (length tracked-files)
                  commit-count
                  blob-count)
          (printf "[ok] 0 secret patterns across ~a tracked files\n" (length tracked-files))))

  (if (not (null? artifact-findings))
      (for ([item (in-list artifact-findings)])
        (eprintf "[fail] artifact: ~a\n" item))
      (if all-history?
          (printf "[ok] 0 forbidden artifacts across ~a tracked paths (~a historical object paths)\n"
                  (length tracked-files)
                  hist-path-count)
          (printf "[ok] 0 forbidden artifacts across ~a tracked paths\n" (length tracked-files))))

  (if (not (null? workflow-findings))
      (for ([item (in-list workflow-findings)])
        (eprintf "[fail] workflow: ~a\n" item))
      (printf "[ok] ~a workflow file(s) (~a) actions pinned to 40-char commit SHAs with explicit permissions\n"
              (length workflow-paths)
              (string-join workflow-paths ", ")))

  (if (not (null? host-findings))
      (for ([item (in-list host-findings)])
        (eprintf "[fail] host-path: ~a\n" item))
      (printf "[ok] 0 host-specific user paths across ~a runnable config/source files\n"
              runnable-count))

  (exit (if has-findings? 1 0)))

(main)
