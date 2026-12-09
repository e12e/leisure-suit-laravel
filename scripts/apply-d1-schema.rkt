#lang racket/base

;; Apply adapters/edge/cloudflare/schema.sql to Cloudflare D1 via the `cf` CLI.

(require racket/cmdline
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
    [else
     (raise-user-error
      'apply-d1-schema
      "Could not locate `cf` binary. Run `npm --prefix adapters/edge/cloudflare ci` or `npm install --global cf@latest`.")]))

(define (resolve-database-id root explicit)
  (define candidate (string-trim explicit))
  (cond
    [(not (string=? candidate ""))
     (unless (regexp-match? uuid-rx candidate)
       (raise-user-error 'apply-d1-schema "Invalid D1 database UUID: ~a" candidate))
     candidate]
    [else
     (define config-path
       (build-path root "adapters" "edge" "cloudflare" "cloudflare.config.ts"))
     (unless (file-exists? config-path)
       (raise-user-error 'apply-d1-schema
                         "Missing ~a; pass --database-id explicitly."
                         (path->string config-path)))
     (define text (file->string config-path))
     (define m (regexp-match d1-id-extract-rx text))
     (unless (and m (regexp-match? uuid-rx (cadr m)))
       (raise-user-error 'apply-d1-schema
                         "Could not extract D1 database UUID from ~a; pass --database-id explicitly."
                         (path->string config-path)))
     (cadr m)]))

(define (split-sql-statements sql-text)
  (define cleaned-lines
    (for/list ([line (in-list (string-split sql-text #rx"\r?\n"))]
               #:unless (string-prefix? (string-trim line #:right? #f) "--"))
      line))
  (define body (string-join cleaned-lines "\n"))
  (define len (string-length body))
  (define current (open-output-string))
  (define stmts-rev '())
  (define in-single-quote? #f)
  (let loop ([i 0])
    (when (< i len)
      (define ch (string-ref body i))
      (write-char ch current)
      (cond
        [(char=? ch #\')
         (if (and in-single-quote?
                  (< (+ i 1) len)
                  (char=? (string-ref body (+ i 1)) #\'))
             (begin
               (write-char #\' current)
               (loop (+ i 2)))
             (begin
               (set! in-single-quote? (not in-single-quote?))
               (loop (+ i 1))))]
        [(and (char=? ch #\;) (not in-single-quote?))
         (define stmt (string-trim (get-output-string current)))
         (set! current (open-output-string))
         (unless (string=? stmt "")
           (set! stmts-rev (cons stmt stmts-rev)))
         (loop (+ i 1))]
        [else
         (loop (+ i 1))])))
  (define trailing (string-trim (get-output-string current)))
  (unless (string=? trailing "")
    (define final-stmt
      (if (string-suffix? trailing ";")
          trailing
          (string-append trailing ";")))
    (set! stmts-rev (cons final-stmt stmts-rev)))
  (reverse stmts-rev))

(define (batch-statements statements [max-chars 16000])
  (let loop ([rest statements] [chunk-rev '()] [chunk-len 0] [batches-rev '()])
    (cond
      [(null? rest)
       (define final-batches
         (if (null? chunk-rev)
             batches-rev
             (cons (string-join (reverse chunk-rev) " ") batches-rev)))
       (reverse final-batches)]
      [else
       (define stmt (car rest))
       (define stmt-len (+ (string-length stmt) 1))
       (if (and (pair? chunk-rev) (> (+ chunk-len stmt-len) max-chars))
           (loop (cdr rest)
                 (list stmt)
                 stmt-len
                 (cons (string-join (reverse chunk-rev) " ") batches-rev))
           (loop (cdr rest)
                 (cons stmt chunk-rev)
                 (+ chunk-len stmt-len)
                 batches-rev))])))

(define (run-cf-command binary edge-dir args)
  (define env (environment-variables-copy (current-environment-variables)))
  (unless (environment-variables-ref env #"CF_SEND_TELEMETRY")
    (environment-variables-set! env #"CF_SEND_TELEMETRY" #"false"))
  (define-values (proc stdout-in stdin-out stderr-in)
    (parameterize ([current-directory edge-dir]
                   [current-environment-variables env])
      (apply subprocess #f #f #f binary args)))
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

(define (main [argv (vector->list (current-command-line-arguments))])
  (define database-id-arg "")
  (define file-arg "adapters/edge/cloudflare/schema.sql")
  (define local? #f)
  (define dry-run? #f)

  (command-line
   #:program "apply-d1-schema.rkt"
   #:argv argv
   #:once-each
   [("--database-id") id
                      "Target D1 database UUID (defaults to the D1 binding id in cloudflare.config.ts)."
                      (set! database-id-arg id)]
   [("--file") path
               "Path to SQL schema file (default: adapters/edge/cloudflare/schema.sql)."
               (set! file-arg path)]
   [("--local")
    "Execute against local simulated D1 (`cf d1 raw --local`) instead of remote D1."
    (set! local? #t)]
   [("--dry-run")
    "Preview planned `cf` invocations without executing SQL."
    (set! dry-run? #t)]
   #:args ()
   (void))

  (define schema-path
    (and (not (string=? (string-trim file-arg) ""))
         (let ([p (string->path file-arg)])
           (if (absolute-path? p) p (build-path repo-root p)))))

  (cond
    [(or (not schema-path) (not (file-exists? schema-path)))
     (fprintf (current-error-port)
              "error: schema file not found: ~a~n"
              (if schema-path (path->string schema-path) file-arg))
     2]
    [else
     (with-handlers ([exn:fail:user?
                      (lambda (e)
                        (fprintf (current-error-port) "error: ~a~n" (exn-message e))
                        2)])
       (define database-id (resolve-database-id repo-root database-id-arg))
       (define statements (split-sql-statements (file->string schema-path)))
       (when (null? statements)
         (raise-user-error 'apply-d1-schema "schema file contains no SQL statements"))
       (define batches (batch-statements statements))
       (define edge-dir (build-path repo-root "adapters" "edge" "cloudflare"))
       (define subcommand (if local? "raw" "query"))
       (cond
         [dry-run?
          (define binary
            (with-handlers ([exn:fail? (lambda (_) "cf")])
              (cf-bin repo-root)))
          (define sample-cmd
            (append (list binary "d1" subcommand database-id)
                    (if local? '("--local") '())
                    '("--sql" "<batch>")))
          (printf "[dry-run] database_id=~a target=~a statements=~a batches=~a cmd=~a~n"
                  database-id
                  (if local? "local" "remote")
                  (length statements)
                  (length batches)
                  (string-join sample-cmd " "))
          0]
         [else
          (with-handlers ([exn:fail:user?
                           (lambda (e)
                             (fprintf (current-error-port) "error: ~a~n" (exn-message e))
                             1)])
            (define binary (cf-bin repo-root))
            (define total (length batches))
            (let loop ([rest batches] [idx 1])
              (cond
                [(null? rest) 0]
                [else
                 (define batch-sql (car rest))
                 (define cmd-args
                   (append (list "d1" subcommand database-id)
                           (if local? '("--local") '())
                           (list "--sql" batch-sql)))
                 (define-values (code out-str err-str)
                   (run-cf-command binary edge-dir cmd-args))
                 (cond
                   [(not (= code 0))
                    (define detail
                      (string-trim
                       (if (not (string=? (string-trim err-str) "")) err-str out-str)))
                    (fprintf (current-error-port)
                             "error: batch ~a/~a failed: ~a~n"
                             idx
                             total
                             detail)
                    (if (= code 0) 1 code)]
                   [else
                    (printf "[~a/~a] applied D1 schema batch to ~a~n"
                            idx
                            total
                            database-id)
                    (loop (cdr rest) (+ idx 1))])])))]))]))

(module+ main
  (define code (main))
  (unless (= code 0)
    (exit code)))
