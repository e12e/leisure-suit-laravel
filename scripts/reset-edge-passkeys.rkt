#lang racket/base

;; Operator script for resetting Edge WebAuthn passkeys and sessions in Cloudflare D1.
;; Intended for RP ID / domain migrations where existing passkeys bound to an
;; earlier relying party domain become invalid. Uses Racket and `cf` CLI.

(require json
         racket/cmdline
         racket/file
         racket/path
         racket/port
         racket/runtime-path
         racket/string)

(provide main)

(define-runtime-path script-dir ".")
(define repo-root (simplify-path (build-path script-dir "..")))

(define uuid-rx
  #px"^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$")

(define d1-id-extract-rx
  #px"bindings\\.d1\\s*\\(\\s*\\{[^}]*?\\bid\\s*:\\s*[\"']([^\"']+)[\"']")

(define (cf-bin root)
  (define local-bin
    (build-path root "adapters" "edge" "cloudflare" "node_modules" ".bin" "cf"))
  (cond
    [(file-exists? local-bin) (path->string local-bin)]
    [(find-executable-path "cf") => path->string]
    [else "cf"]))

(define (resolve-database-id root explicit [legacy-db-name ""])
  (define explicit-trimmed (string-trim explicit))
  (define legacy-trimmed (string-trim legacy-db-name))
  (cond
    [(and (not (string=? explicit-trimmed ""))
          (regexp-match? uuid-rx explicit-trimmed))
     explicit-trimmed]
    [(and (not (string=? legacy-trimmed ""))
          (regexp-match? uuid-rx legacy-trimmed))
     legacy-trimmed]
    [(not (string=? explicit-trimmed ""))
     (raise-user-error 'reset-edge-passkeys "Invalid D1 database UUID: ~a" explicit-trimmed)]
    [else
     (define config-path
       (build-path root "adapters" "edge" "cloudflare" "cloudflare.config.ts"))
     (unless (file-exists? config-path)
       (raise-user-error 'reset-edge-passkeys
                         "Missing ~a; pass --database-id explicitly."
                         (path->string config-path)))
     (define m (regexp-match d1-id-extract-rx (file->string config-path)))
     (unless (and m (regexp-match? uuid-rx (cadr m)))
       (raise-user-error 'reset-edge-passkeys
                         "Could not extract D1 database UUID from ~a; pass --database-id explicitly."
                         (path->string config-path)))
     (cadr m)]))

(define (run-d1-sql root database-id remote? sql)
  (define edge-dir (build-path root "adapters" "edge" "cloudflare"))
  (define binary (cf-bin root))
  (define exe-path
    (if (string=? binary "cf")
        (or (find-executable-path "cf")
            (raise-user-error 'reset-edge-passkeys
                              "Could not locate `cf` binary."))
        binary))
  (define args
    (append (list "d1" (if remote? "query" "raw") database-id)
            (if remote? '() '("--local"))
            (list "--sql" sql)))
  (define env (environment-variables-copy (current-environment-variables)))
  (unless (environment-variables-ref env #"CF_SEND_TELEMETRY")
    (environment-variables-set! env #"CF_SEND_TELEMETRY" #"false"))
  (define-values (proc stdout-in stdin-out stderr-in)
    (parameterize ([current-directory edge-dir]
                   [current-environment-variables env])
      (apply subprocess #f #f #f exe-path args)))
  (close-output-port stdin-out)
  (define out-box (box ""))
  (define err-box (box ""))
  (define t-out (thread (lambda () (set-box! out-box (port->string stdout-in)))))
  (define t-err (thread (lambda () (set-box! err-box (port->string stderr-in)))))
  (thread-wait t-out)
  (thread-wait t-err)
  (close-input-port stdout-in)
  (close-input-port stderr-in)
  (subprocess-wait proc)
  (values (subprocess-status proc) (unbox out-box) (unbox err-box)))

(define (parse-d1-rows stdout-str)
  (define payload
    (with-handlers ([exn:fail? (lambda (_) #f)])
      (string->jsexpr stdout-str)))
  (define entry
    (if (and (list? payload) (pair? payload))
        (car payload)
        payload))
  (cond
    [(not (hash? entry)) '()]
    [else
     (define results (hash-ref entry 'results #f))
     (cond
       [(list? results)
        (filter hash? results)]
       [(hash? results)
        (define columns (hash-ref results 'columns #f))
        (define raw-rows (hash-ref results 'rows #f))
        (if (and (list? columns) (list? raw-rows))
            (for/list ([row (in-list raw-rows)]
                       #:when (list? row))
              (for/hasheq ([col (in-list columns)]
                           [val (in-list row)])
                (values (string->symbol (format "~a" col)) val)))
            '())]
       [else '()])]))

(define (existing-tables root database-id remote?)
  (define-values (code out-str err-str)
    (run-d1-sql root
                database-id
                remote?
                "SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name;"))
  (unless (= code 0)
    (define msg
      (cond
        [(not (string=? (string-trim err-str) "")) err-str]
        [(not (string=? (string-trim out-str) "")) out-str]
        [else "Failed to query sqlite_master"]))
    (error 'reset-edge-passkeys "~a" msg))
  (for/list ([row (in-list (parse-d1-rows out-str))]
             #:when (let ([n (hash-ref row 'name #f)])
                      (and (string? n) (not (string=? n "")))))
    (hash-ref row 'name)))

(define (count-sites root database-id remote?)
  (define-values (code out-str err-str)
    (run-d1-sql root database-id remote? "SELECT COUNT(*) AS cnt FROM sites;"))
  (unless (= code 0)
    (define msg
      (cond
        [(not (string=? (string-trim err-str) "")) err-str]
        [(not (string=? (string-trim out-str) "")) out-str]
        [else "Failed to count sites"]))
    (error 'reset-edge-passkeys "~a" msg))
  (define rows (parse-d1-rows out-str))
  (if (null? rows)
      0
      (let ([v (hash-ref (car rows) 'cnt 0)])
        (cond
          [(exact-integer? v) v]
          [(number? v) (inexact->exact (truncate v))]
          [(string? v) (or (string->number v) 0)]
          [else 0]))))

(define (build-delete-statements mode tables)
  (define ordered
    (append '("step_up_grants" "sessions" "auth_challenges" "passkey_credentials")
            (if (string=? mode "full-reset")
                '("user_recovery_codes" "mcp_tokens" "user_secrets" "users")
                '())))
  (for/list ([tbl (in-list ordered)]
             #:when (member tbl tables))
    (format "DELETE FROM ~a;" tbl)))

(define (main [argv (vector->list (current-command-line-arguments))])
  (define database-id-arg "")
  (define db-name-arg "")
  (define mode-arg "credentials-only")
  (define remote? #f)
  (define local? #f)
  (define dry-run? #f)
  (define confirm? #f)
  (define force? #f)

  (command-line
   #:program "reset-edge-passkeys.rkt"
   #:argv argv
   #:once-each
   [("--database-id") id
                      "D1 database UUID (defaults to the D1 id in cloudflare.config.ts)."
                      (set! database-id-arg id)]
   [("--db-name") name
                  "Deprecated alias retained for CLI compatibility; ignored when --database-id or cloudflare.config.ts id is present."
                  (set! db-name-arg name)]
   [("--mode") m
               "credentials-only keeps users/sites; full-reset also removes users (default: credentials-only)."
               (set! mode-arg m)]
   [("--remote")
    "Target remote Cloudflare D1 database via `cf d1 query`."
    (set! remote? #t)]
   [("--local")
    "Target local D1 simulation via `cf d1 raw --local` (default)."
    (set! local? #t)]
   [("--dry-run")
    "Print planned SQL statements without mutating D1."
    (set! dry-run? #t)]
   [("--confirm")
    "Required flag to actually execute destructive DELETE statements."
    (set! confirm? #t)]
   [("--force")
    "Allow full-reset even when sites table is non-empty."
    (set! force? #t)]
   #:args ()
   (void))

  (cond
    [(not (member mode-arg '("credentials-only" "full-reset")))
     (fprintf (current-error-port)
              "[error] Invalid --mode '~a' (expected credentials-only or full-reset).~n"
              mode-arg)
     2]
    [(and remote? local?)
     (fprintf (current-error-port)
              "[error] --remote and --local are mutually exclusive.~n")
     2]
    [else
     (define target-remote? (and remote? (not local?)))
     (define database-id
       (with-handlers ([exn:fail?
                        (lambda (e)
                          (fprintf (current-error-port) "[error] ~a~n" (exn-message e))
                          #f)])
         (resolve-database-id repo-root database-id-arg db-name-arg)))
     (cond
       [(not database-id) 2]
       [else
        (define tables
          (with-handlers ([exn:fail?
                           (lambda (e)
                             (fprintf (current-error-port) "[error] ~a~n" (exn-message e))
                             #f)])
            (existing-tables repo-root database-id target-remote?)))
        (cond
          [(not tables) 1]
          [(and (string=? mode-arg "full-reset")
                (member "sites" tables)
                (not force?)
                (let ([cnt (with-handlers ([exn:fail? (lambda (_) 0)])
                             (count-sites repo-root database-id target-remote?))])
                  (and (> cnt 0) cnt)))
           => (lambda (sites-cnt)
                (fprintf (current-error-port)
                         "[refused] ~a has ~a row(s) in sites; use --mode credentials-only or pass --force.~n"
                         database-id
                         sites-cnt)
                2)]
          [else
           (define stmts (build-delete-statements mode-arg tables))
           (cond
             [(null? stmts)
              (displayln "[ok] No matching auth tables found; nothing to delete.")
              0]
             [else
              (define combined-sql (string-join stmts " "))
              (cond
                [(or dry-run? (not confirm?))
                 (define prefix (if dry-run? "[dry-run]" "[preview]"))
                 (printf "~a Target: ~a (~a)~n"
                         prefix
                         (if target-remote? "remote" "local")
                         database-id)
                 (printf "~a SQL: ~a~n" prefix combined-sql)
                 (cond
                   [(and (not confirm?) (not dry-run?))
                    (displayln "[preview] Re-run with --confirm to execute." (current-error-port))
                    2]
                   [else 0])]
                [else
                 (define-values (code out-str err-str)
                   (run-d1-sql repo-root database-id target-remote? combined-sql))
                 (cond
                   [(not (= code 0))
                    (display out-str)
                    (display err-str (current-error-port))
                    code]
                   [else
                    (define verify-sql
                      (string-append
                       "SELECT (SELECT COUNT(*) FROM users) AS users, "
                       "(SELECT COUNT(*) FROM passkey_credentials) AS creds, "
                       "(SELECT COUNT(*) FROM sessions) AS sessions, "
                       "(SELECT COUNT(*) FROM auth_challenges) AS challenges;"))
                    (define-values (vcode vout _verr)
                      (run-d1-sql repo-root database-id target-remote? verify-sql))
                    (displayln (string-trim out-str))
                    (define vtrimmed (string-trim vout))
                    (unless (string=? vtrimmed "")
                      (displayln vtrimmed))
                    vcode])])])])])]))

(module+ main
  (define code (main))
  (unless (= code 0)
    (exit code)))
