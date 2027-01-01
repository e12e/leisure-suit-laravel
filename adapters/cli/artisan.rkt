#lang racket/base

(require (for-syntax racket/base racket/path racket/port)
         racket/cmdline
         racket/file
         racket/path
         racket/port
         racket/string
         racket/format
         racket/runtime-path
         setup/dirs
         json
         db
         "../../core/world.rkt"
         "../../core/actions.rkt"
         "../../core/rulebooks.rkt"
         "../../core/parser.rkt"
         "../../core/format.rkt"
         "../../core/lsl-compiler.rkt"
         "../../core/tal-html-parse.rkt"
         "../../core/tal-metal.rkt"
         "../../core/tal-context.rkt"
         "../../core/tal-builtins.rkt"
         "../../core/tal-render.rkt"
         "../../packs/shop/templates.rkt"
         "../../packs/shop/render.rkt"
         (only-in "../../lang/reader.rkt" resolve-world-templates-dir)
         "../server/db.rkt")

(define-syntax (include-default-lsl-source stx)
  (define src (syntax-source stx))
  (define base-dir
    (cond
      [(path? src) (or (path-only src) (current-directory))]
      [(string? src) (or (path-only (string->path src)) (current-directory))]
      [else (current-directory)]))
  (define full-path (build-path base-dir 'up 'up "examples" "leftys-crud-bar.lsl"))
  (define content
    (call-with-input-file full-path
      (lambda (in) (port->string in))))
  (datum->syntax stx content))

(define default-world-spec
  (lsl-compile-result-spec (compile-lsl-source (include-default-lsl-source))))

(provide
 format-route-table
 run-artisan
 default-world-spec
 extract-world-arg
 cmd-route-list
 cmd-migrate
 cmd-tinker
 cmd-serve
 cmd-export
 cmd-import
 cmd-format
 cmd-render-site)

(define default-db-path "lsl-world.sqlite")

(define-runtime-path artisan-self "artisan.rkt")

(define (detect-repo-root)
  (define candidates
    (filter values
            (list (with-handlers ([exn:fail? (lambda (_) #f)])
                    (define p (collection-file-path "info.rkt" "lsl" #:fail (lambda (_) #f)))
                    (and p (path-only p)))
                  (with-handlers ([exn:fail? (lambda (_) #f)])
                    (simplify-path (build-path (path-only artisan-self) 'up 'up)))
                  (with-handlers ([exn:fail? (lambda (_) #f)])
                    (simple-form-path (current-directory))))))
  (for/first ([c (in-list candidates)]
              #:when (and (path? c)
                          (directory-exists? c)
                          (file-exists? (build-path c "info.rkt"))
                          (directory-exists? (build-path c "core"))))
    c))

(define (resolve-world-path raw-path)
  (unless (and (string? raw-path) (not (string=? (str-trim raw-path) "")))
    (raise-user-error 'artisan "World file path must be a non-empty string."))
  (define cwd-candidate (simple-form-path raw-path))
  (define repo-root (detect-repo-root))
  (cond
    [(file-exists? cwd-candidate) cwd-candidate]
    [(and repo-root (relative-path? raw-path))
     (define repo-candidate (simple-form-path (build-path repo-root raw-path)))
     (if (file-exists? repo-candidate)
         repo-candidate
         (raise-user-error 'artisan "World file not found: ~a" raw-path))]
    [else
     (raise-user-error 'artisan "World file not found: ~a" raw-path)]))

(define (load-world-spec raw-path)
  (define resolved (resolve-world-path raw-path))
  (define loaded
    (with-handlers ([exn:fail:user? raise]
                    [exn:fail?
                     (lambda (e)
                       (raise-user-error 'artisan
                                         "Failed to load world file ~a: ~a"
                                         raw-path
                                         (exn-message e)))])
      (dynamic-require resolved
                       'world-spec
                       (lambda ()
                         (raise-user-error 'artisan
                                           "World module does not export world-spec: ~a"
                                           raw-path)))))
  (unless (world-spec? loaded)
    (raise-user-error 'artisan
                      "Exported world-spec from ~a is not a valid world-spec."
                      raw-path))
  loaded)

;; ---------------------------------------------------------------------------
;; Route & Middleware Derivation (route:list)
;; ---------------------------------------------------------------------------

(define (ensure-leading-slash route)
  (define trimmed (string-trim (or route "")))
  (cond
    [(string=? trimmed "") "/"]
    [(string-prefix? trimmed "/") trimmed]
    [else (string-append "/" trimmed)]))

(define (join-route-segments base-route sub-seg)
  (define base (ensure-leading-slash base-route))
  (if (string=? base "/")
      (string-append "/" sub-seg)
      (string-append base "/" sub-seg)))

(define (pick-base-room-route spec)
  (define rooms (world-rooms-list spec))
  (cond
    [(null? rooms) "/"]
    [else
     (define counts
       (for/fold ([acc (hasheq)])
                 ([t (in-list (world-spec-initial-things spec))])
         (define rid (thing-inst-room-id t))
         (if rid
             (hash-set acc rid (+ 1 (hash-ref acc rid 0)))
             acc)))
     (define best-room
       (let loop ([rs (cdr rooms)]
                  [best (car rooms)]
                  [best-count (hash-ref counts (room-def-id (car rooms)) 0)])
         (if (null? rs)
             best
             (let* ([r (car rs)]
                    [c (hash-ref counts (room-def-id r) 0)])
               (if (> c best-count)
                   (loop (cdr rs) r c)
                   (loop (cdr rs) best best-count))))))
     (ensure-leading-slash (room-def-route best-room))]))

(define (rule-matches-room? r room-id)
  (define rverb (rule-def-verb r))
  (define ts (rule-def-target-spec r))
  (cond
    [(memq rverb '(go * any))
     (or (not ts)
         (eq? ts 'any)
         (eq? ts '*)
         (eq? ts room-id)
         (and (pair? ts)
              (memq (car ts) '(id room))
              (eq? (as-sym (cadr ts)) room-id)))]
    [(eq? rverb 'look)
     (or (eq? ts room-id)
         (and (pair? ts)
              (memq (car ts) '(id room))
              (eq? (as-sym (cadr ts)) room-id)))]
    [else #f]))

(define (rule-matches-kind-verb? spec r verb kind-sym)
  (define rverb (rule-def-verb r))
  (define ts (rule-def-target-spec r))
  (and (or (eq? rverb verb)
           (eq? rverb '*)
           (eq? rverb 'any))
       (or (not ts)
           (eq? ts 'any)
           (eq? ts '*)
           (eq? ts kind-sym)
           (and (symbol? ts)
                (world-kind-def spec ts)
                (world-kind-is-a? spec kind-sym ts))
           (and (pair? ts)
                (eq? (car ts) 'kind)
                (world-kind-is-a? spec kind-sym (as-sym (cadr ts)))))))

(define (has-rule-for-kind-verb? spec verb kind-sym)
  (for/or ([r (in-list (world-spec-rules spec))])
    (rule-matches-kind-verb? spec r verb kind-sym)))

(define (pick-kind-post-verb spec kind-sym)
  (if (and (has-rule-for-kind-verb? spec 'order kind-sym)
           (not (has-rule-for-kind-verb? spec 'create kind-sym)))
      'order
      'create))

(define (gerund-verb verb)
  (case verb
    [(go) "entering"]
    [(travel) "traveling"]
    [(order) "ordering"]
    [(delete) "deleting"]
    [(create) "creating"]
    [(update) "updating"]
    [(examine) "examining"]
    [(look) "looking"]
    [(use) "using"]
    [(talk) "talking"]
    [(search) "searching"]
    [(take) "taking"]
    [(drop) "dropping"]
    [else (symbol->string verb)]))

(define (format-condition cond-expr)
  (cond
    [(eq? cond-expr #t) "always"]
    [(eq? cond-expr #f) "never"]
    [(pair? cond-expr)
     (case (car cond-expr)
       [(flag-not) (format "not ~a" (cadr cond-expr))]
       [(flag-is) (format "~a=~a" (cadr cond-expr) (caddr cond-expr))]
       [(not) (format "not (~a)" (format-condition (cadr cond-expr)))]
       [else (format "~s" cond-expr)])]
    [else (format "~s" cond-expr)]))

(define (extract-refuse-status eff)
  (cond
    [(and (pair? eff) (eq? (car eff) 'refuse) (pair? (cdr eff)))
     (cadr eff)]
    [(and (pair? eff) (eq? (car eff) 'seq))
     (for/or ([sub (in-list (cdr eff))])
       (extract-refuse-status sub))]
    [else #f]))

(define (format-middleware-rule r)
  (define phase-str
    (case (rule-def-phase r)
      [(before) "Before"]
      [(check) "Check"]
      [else (symbol->string (rule-def-phase r))]))
  (define verb-str (gerund-verb (rule-def-verb r)))
  (define cond-str (format-condition (rule-def-condition r)))
  (define status-code (extract-refuse-status (rule-def-effect r)))
  (if status-code
      (format "~a ~a (~a -> ~a)" phase-str verb-str cond-str status-code)
      (format "~a ~a (~a)" phase-str verb-str cond-str)))

(define (format-middleware-list rules)
  (if (null? rules)
      "-"
      (string-join (map format-middleware-rule rules) ", ")))

(define (guard-rules spec)
  (for/list ([r (in-list (world-spec-rules spec))]
             #:when (memq (rule-def-phase r) '(before check)))
    r))

(define (build-route-rows spec)
  (define guards (guard-rules spec))
  (define room-rows
    (for/list ([rdef (in-list (world-rooms-list spec))])
      (define rid (room-def-id rdef))
      (define uri (ensure-leading-slash (room-def-route rdef)))
      (define matching
        (for/list ([r (in-list guards)]
                   #:when (rule-matches-room? r rid))
          r))
      (list "GET" uri (room-def-name rdef) (format-middleware-list matching))))

  (define base-route (pick-base-room-route spec))
  (define kind-rows
    (apply append
           (for/list ([kd (in-list (world-kinds-list spec))])
             (define kname (kind-def-name kd))
             (define kstr (symbol->string kname))
             (define plural (pluralize-kind-token kname))
             (define col-uri (join-route-segments base-route plural))
             (define item-uri (string-append col-uri "/:id"))
             (define post-verb (pick-kind-post-verb spec kname))
             (define specs
               (list (list "GET" col-uri 'look (format "look ~a" kstr))
                     (list "POST" col-uri post-verb (format "~a ~a" post-verb kstr))
                     (list "GET" item-uri 'examine (format "examine ~a" kstr))
                     (list "PUT" item-uri 'update (format "update ~a" kstr))
                     (list "DELETE" item-uri 'delete (format "delete ~a" kstr))))
             (for/list ([entry (in-list specs)])
               (define method (car entry))
               (define uri (cadr entry))
               (define verb (caddr entry))
               (define action-label (cadddr entry))
               (define matching
                 (for/list ([r (in-list guards)]
                            #:when (rule-matches-kind-verb? spec r verb kname))
                   r))
               (list method uri action-label (format-middleware-list matching))))))

  (append room-rows kind-rows))

(define (format-route-table spec)
  (define header '("METHOD" "URI" "ROOM/ACTION" "MIDDLEWARE"))
  (define rows (cons header (build-route-rows spec)))
  (define col-widths
    (for/list ([idx (in-range 4)])
      (apply max
             (for/list ([row (in-list rows)])
               (string-length (list-ref row idx))))))
  (define lines
    (for/list ([row (in-list rows)])
      (define padded
        (for/list ([col (in-list row)]
                   [w (in-list col-widths)]
                   [idx (in-range 4)])
          (if (= idx 3)
              col
              (~a col #:min-width (+ w 2) #:align 'left))))
      (string-trim (apply string-append padded) #:left? #f)))
  (string-join lines "\n"))

;; ---------------------------------------------------------------------------
;; Database Connection Helper
;; ---------------------------------------------------------------------------

(define (connect-sqlite db-path)
  (if (or (eq? db-path 'memory)
          (equal? db-path ":memory:"))
      (sqlite3-connect #:database 'memory)
      (sqlite3-connect #:database db-path #:mode 'create)))

;; ---------------------------------------------------------------------------
;; Subcommands
;; ---------------------------------------------------------------------------

(define (cmd-route-list sub-args spec out _err)
  (command-line
   #:program "artisan route:list"
   #:argv sub-args
   #:args ()
   (void))
  (displayln (format-route-table spec) out)
  0)

(define (cmd-migrate sub-args spec out _err)
  (define db-path default-db-path)
  (define fresh? #f)
  (command-line
   #:program "artisan migrate"
   #:argv sub-args
   #:once-each
   [("--db") path "SQLite database path or :memory: (default: lsl-world.sqlite)"
             (set! db-path path)]
   [("--fresh") "Drop all world tables before migrating and re-seeding"
                (set! fresh? #t)]
   #:args ()
   (void))
  (define conn (connect-sqlite db-path))
  (dynamic-wind
    void
    (lambda ()
      (migrate-world-db! conn spec #:fresh? fresh?)
      (define meta-count (query-value conn "SELECT COUNT(*) FROM lsl_meta"))
      (define seeded? (or fresh? (= meta-count 0)))
      (when seeded?
        (save-world-state! conn (make-initial-state spec)))
      (fprintf out
               "Migrated ~a~a (~a).~n"
               db-path
               (if fresh? " [fresh]" "")
               (if seeded? "seeded initial state" "kept existing state"))
      0)
    (lambda ()
      (disconnect conn))))

(define (eval-tinker-line conn state raw-line out)
  (let ([parsed (parse-command state (string-trim raw-line))])
    (cond
      [(parse-ok? parsed)
       (define res (execute-action state (parse-ok-action parsed)))
       (define ok? (action-result-ok? res))
       (define status (action-result-status res))
       (define msgs (action-result-messages res))
       (define msg-str
         (if (null? msgs)
             (if ok? "OK" "Error")
             (string-join msgs " ")))
       (fprintf out "[~a] ~a~n" status msg-str)
       (if ok?
           (let ([next-state (action-result-state res)])
             (save-world-state! conn next-state)
             (values #t next-state))
           (values #f state))]
      [(parse-ambiguous? parsed)
       (fprintf out "[422] ~a~n" (parse-ambiguous-prompt parsed))
       (values #f state)]
      [(parse-error? parsed)
       (fprintf out "[400] ~a~n" (parse-error-message parsed))
       (values #f state)]
      [else
       (fprintf out "[400] Unrecognized parse result.~n")
       (values #f state)])))

(define (cmd-tinker sub-args spec out _err)
  (define db-path default-db-path)
  (define eval-cmd #f)
  (command-line
   #:program "artisan tinker"
   #:argv sub-args
   #:once-each
   [("--db") path "SQLite database path or :memory: (default: lsl-world.sqlite)"
             (set! db-path path)]
   [("--eval") cmd "Evaluate a single command and exit"
               (set! eval-cmd cmd)]
   #:args ()
   (void))
  (define conn (open-world-db db-path spec))
  (dynamic-wind
    void
    (lambda ()
      (define state0 (load-world-state conn spec))
      (if eval-cmd
          (let-values ([(_ok? _st) (eval-tinker-line conn state0 eval-cmd out)])
            0)
          (let loop ([st state0])
            (display "> " out)
            (flush-output out)
            (define line (read-line (current-input-port) 'any))
            (define trimmed (if (eof-object? line) "" (string-trim line)))
            (cond
              [(eof-object? line) 0]
              [(string=? trimmed "") (loop st)]
              [(member (string-downcase trimmed) '("quit" "exit")) 0]
              [else
               (define-values (_ok? next-st) (eval-tinker-line conn st line out))
               (loop next-st)]))))
    (lambda ()
      (disconnect conn))))

(define (cmd-serve sub-args spec out _err [serve-fn #f])
  (define port 8080)
  (define db-path default-db-path)
  (command-line
   #:program "artisan serve"
   #:argv sub-args
   #:once-each
   [("--port") p "HTTP port (default: 8080)"
               (define n (string->number p))
               (unless (and n (exact-integer? n) (> n 0) (<= n 65535))
                 (raise-user-error 'serve "Invalid port: ~a" p))
               (set! port n)]
   [("--db") path "SQLite database path (default: lsl-world.sqlite)"
             (set! db-path path)]
   #:args ()
   (void))
  (cond
    [(procedure? serve-fn)
     (serve-fn #:spec spec #:port port #:db db-path)
     0]
    [else
     (define repo-root (detect-repo-root))
     (define server-main-path
       (and repo-root (simple-form-path (build-path repo-root "adapters" "server" "main.rkt"))))
     (define start-fn
       (with-handlers ([exn:fail? (lambda (_e) #f)])
         (and server-main-path
              (file-exists? server-main-path)
              (dynamic-require server-main-path 'run-server (lambda () #f)))))
     (cond
       [(procedure? start-fn)
        (start-fn #:spec spec #:port port #:db db-path)
        0]
       [else
        (displayln "HTTP server not yet wired; implement PR 9 (adapters/server/main.rkt)" out)
        0])]))

(define (data-keys->jsexpr v)
  (cond
    [(hash? v)
     (for/fold ([acc (hasheq)])
               ([(k val) (in-hash v)])
       (define sym-k
         (cond
           [(symbol? k) k]
           [(string? k) (string->symbol k)]
           [else (string->symbol (format "~a" k))]))
       (hash-set acc sym-k (data-keys->jsexpr val)))]
    [(list? v) (map data-keys->jsexpr v)]
    [(symbol? v)
     (if (eq? v 'null) 'null (symbol->string v))]
    [else v]))

(define (jsexpr-keys->string v)
  (cond
    [(hash? v)
     (for/fold ([acc (hash)])
               ([(k val) (in-hash v)])
       (define str-k
         (cond
           [(string? k) k]
           [(symbol? k) (symbol->string k)]
           [else (format "~a" k)]))
       (hash-set acc str-k (jsexpr-keys->string val)))]
    [(list? v) (map jsexpr-keys->string v)]
    [(eq? v 'null) #f]
    [else v]))

(define (cmd-export sub-args spec out _err)
  (define db-path default-db-path)
  (define out-path #f)
  (command-line
   #:program "artisan export"
   #:argv sub-args
   #:once-each
   [("--db") path "SQLite database path or :memory: (default: lsl-world.sqlite)"
             (set! db-path path)]
   [("--out") path "Output JSON snapshot path (default: stdout)"
              (set! out-path path)]
   #:args ()
   (void))
  (define conn (open-world-db db-path spec))
  (dynamic-wind
    void
    (lambda ()
      (define state (load-world-state conn spec))
      (define payload (data-keys->jsexpr (world-state->data state)))
      (define json-str (string-append (jsexpr->string payload) "\n"))
      (if out-path
          (begin
            (call-with-output-file out-path
              #:exists 'replace
              (lambda (p) (display json-str p)))
            (fprintf out "Exported snapshot (~a entities) to ~a.~n"
                     (length (world-things-list state))
                     out-path))
          (display json-str out))
      0)
    (lambda ()
      (disconnect conn))))

(define (cmd-import sub-args spec out _err)
  (define db-path default-db-path)
  (define from-path #f)
  (define fresh? #f)
  (define extract-world-path #f)
  (command-line
   #:program "artisan import"
   #:argv sub-args
   #:once-each
   [("--from") path "Input JSON snapshot path (required)"
               (set! from-path path)]
   [("--db") path "SQLite database path or :memory: (default: lsl-world.sqlite)"
             (set! db-path path)]
   [("--fresh") "Drop all world tables before migrating and importing"
                (set! fresh? #t)]
   [("--extract-world") path "Optional output path for embedded lslSource"
                        (set! extract-world-path path)]
   #:args ()
   (void))
  (unless (and (string? from-path) (not (string=? (string-trim from-path) "")))
    (raise-user-error 'import "Missing required --from <snapshot.json> argument."))
  (unless (file-exists? from-path)
    (raise-user-error 'import "Snapshot file not found: ~a" from-path))
  (define parsed
    (with-handlers ([exn:fail?
                     (lambda (e)
                       (raise-user-error 'import "Invalid JSON in ~a: ~a" from-path (exn-message e)))])
      (call-with-input-file from-path read-json)))
  (unless (hash? parsed)
    (raise-user-error 'import "Snapshot JSON in ~a must be a JSON object." from-path))
  (define str-data (jsexpr-keys->string parsed))
  (define current-room-raw (hash-ref str-data "currentRoom" #f))
  (define things-raw (hash-ref str-data "things" #f))
  (unless (and (string? current-room-raw)
               (not (string=? (string-trim current-room-raw) ""))
               (list? things-raw))
    (raise-user-error 'import
                      "Snapshot JSON in ~a must be an LSL world snapshot (missing currentRoom or things)."
                      from-path))
  (define lsl-src (hash-ref str-data "lslSource" #f))
  (when (and extract-world-path
             (string? lsl-src)
             (not (string=? (string-trim lsl-src) "")))
    (call-with-output-file extract-world-path
      #:exists 'replace
      (lambda (p)
        (display lsl-src p)
        (unless (string-suffix? lsl-src "\n")
          (newline p)))))
  (define imported-state (data->world-state spec str-data))
  (define room-sym (world-state-current-room imported-state))
  (unless (world-room spec room-sym)
    (raise-user-error 'import
                      "Snapshot currentRoom '~a' does not exist in target world '~a'."
                      room-sym
                      (world-spec-title spec)))
  (define conn (connect-sqlite db-path))
  (dynamic-wind
    void
    (lambda ()
      (migrate-world-db! conn spec #:fresh? fresh?)
      (save-world-state! conn imported-state)
      (fprintf out
               "Imported ~a entities (room: ~a) into ~a~a.~n"
               (length (world-things-list imported-state))
               room-sym
               db-path
               (if fresh? " [fresh]" ""))
      0)
    (lambda ()
      (disconnect conn))))

;; ---------------------------------------------------------------------------
;; Source Formatting (artisan format)
;; ---------------------------------------------------------------------------

(define (cmd-format args world-path out err)
  (define check? #f)
  (define write? #f)
  (define file-arg #f)
  (define help? #f)
  (let loop ([rest args])
    (when (pair? rest)
      (define a (car rest))
      (cond
        [(or (string=? a "-h") (string=? a "--help"))
         (set! help? #t)]
        [(string=? a "--check")
         (set! check? #t)
         (loop (cdr rest))]
        [(or (string=? a "--write") (string=? a "-w"))
         (set! write? #t)
         (loop (cdr rest))]
        [(string-prefix? a "-")
         (raise-user-error 'format "Unknown option for format: ~a" a)]
        [file-arg
         (raise-user-error 'format "Unexpected extra file argument for format: ~a" a)]
        [else
         (set! file-arg a)
         (loop (cdr rest))])))
  (cond
    [help?
     (displayln "Usage: artisan format [<file.lsl>] [--check] [--write|-w]" out)
     0]
    [(and check? write?)
     (raise-user-error 'format "Cannot combine --check and --write.")]
    [else
     (define target-arg (or file-arg world-path))
     (unless (and (string? target-arg) (not (string=? (str-trim target-arg) "")))
       (raise-user-error 'format "Usage: artisan format <file.lsl> [--check] [--write|-w]"))
     (define resolved (resolve-world-path target-arg))
     (define raw-src (file->string resolved))
     (define res (format-lsl-source raw-src))
     (cond
       [(not (lsl-format-result-ok? res))
        (for-each
         (lambda (e)
           (fprintf err "Line ~a:~a: ~a~n"
                    (lsl-compile-error-line e)
                    (lsl-compile-error-column e)
                    (lsl-compile-error-message e)))
         (lsl-format-result-errors res))
        1]
       [else
        (define formatted (lsl-format-result-text res))
        (cond
          [check?
           (if (string=? raw-src formatted)
               0
               (begin
                 (fprintf err "File is not formatted: ~a~n" target-arg)
                 1))]
          [write?
           (unless (string=? raw-src formatted)
             (call-with-output-file resolved
               #:exists 'replace
               (lambda (p) (display formatted p))))
           0]
          [else
           (display formatted out)
           0])])]))

;; ---------------------------------------------------------------------------
;; TAL/METAL Site HTML Rendering (artisan render:site)
;; ---------------------------------------------------------------------------

(define (artisan-path-prefix? prefix-parts full-parts)
  (let loop ([ps prefix-parts] [fs full-parts])
    (cond
      [(null? ps) #t]
      [(null? fs) #f]
      [(equal? (car ps) (car fs)) (loop (cdr ps) (cdr fs))]
      [else #f])))

(define (artisan-load-world-templates spec world-dir)
  (define pack-name (string-downcase (string-trim (or (world-spec-template-pack spec) ""))))
  (define pack-registry (hash "shop" shop-tal-templates))
  (define pack-templates (resolve-pack-templates pack-name pack-registry))
  (unless pack-templates
    (raise-user-error 'render:site "Unknown Template pack: ~s" (world-spec-template-pack spec)))
  (define base-templates
    (merge-tal-templates builtin-tal-templates pack-templates))
  (define raw-tdir (string-trim (or (world-spec-templates-dir spec) "")))
  (if (string=? raw-tdir "")
      base-templates
      (let* ([root-dir (or world-dir (current-directory))]
             [resolved-dir (resolve-world-templates-dir root-dir raw-tdir)]
             [real-root (resolve-path (simple-form-path root-dir))]
             [root-parts (explode-path real-root)])
        (unless (directory-exists? resolved-dir)
          (raise-user-error 'render:site "Templates directory not found: ~a" resolved-dir))
        (define overrides
          (for/fold ([acc (hash)])
                    ([p (in-directory resolved-dir)])
            (when (or (link-exists? p) (file-exists? p))
              (define real-p (resolve-path (simple-form-path p)))
              (unless (artisan-path-prefix? root-parts (explode-path real-p))
                (raise-user-error 'render:site "Symlink escape outside world root rejected: ~a" p)))
            (if (and (file-exists? p)
                     (or (equal? (path-get-extension p) #".html")
                         (equal? (path-get-extension p) #".htm")))
                (let* ([rel-p (string-join (map path->string (explode-path (find-relative-path resolved-dir p))) "/")]
                       [base-name (path->string (file-name-from-path p))]
                       [sxml (parse-html->sxml (file->string p) #:allow-scripts? #f)]
                       [acc1 (hash-set acc rel-p sxml)])
                  (if (hash-has-key? acc1 base-name) acc1 (hash-set acc1 base-name sxml)))
                acc)))
        (merge-tal-templates base-templates overrides))))

(define (artisan-custom-template-key merged-sxml raw-name)
  (define k (string-trim (format "~a" (or raw-name ""))))
  (cond
    [(string=? k "") #f]
    [(hash-has-key? merged-sxml k) k]
    [(hash-has-key? merged-sxml (string-downcase k)) (string-downcase k)]
    [(not (string-suffix? (string-downcase k) ".html"))
     (define with-ext (string-append (string-downcase k) ".html"))
     (and (hash-has-key? merged-sxml with-ext) with-ext)]
    [else #f]))

(define (cmd-render-site args spec out _err [world-dir #f])
  (define out-dir #f)
  (let loop ([rest args])
    (when (pair? rest)
      (define a (car rest))
      (cond
        [(or (string=? a "--out") (string=? a "-o"))
         (when (null? (cdr rest))
           (raise-user-error 'render:site "Missing directory path for --out."))
         (set! out-dir (cadr rest))
         (loop (cddr rest))]
        [else
         (raise-user-error 'render:site "Unknown option for render:site: ~a" a)])))
  (define pack-name (string-downcase (string-trim (or (world-spec-template-pack spec) ""))))
  (define merged-templates (artisan-load-world-templates spec world-dir))
  (define st (make-initial-state spec))
  (define pub-things
    (for/list ([th (in-list (world-things-list st))]
               #:when (and (not (eq? (thing-inst-kind th) 'comment))
                           (not (eq? (hash-ref (thing-inst-properties th) 'published #t) #f))))
      th))
  (define (render-one rec home?)
    (define built
      (build-tal-context
       (hasheq 'title (world-spec-title spec)
               'subtitle (world-spec-subtitle spec)
               'intro (world-spec-intro spec)
               'things pub-things
               'all-things pub-things
               'routes (world-rooms-list spec)
               'record rec
               'revisions '()
               'site-version 1
               'slot-overrides (world-spec-slot-overrides spec)
               'layout-bindings (world-spec-layout-bindings spec)
               'static-mode? #t
               'is-home? home?)))
    (define lname (hash-ref built 'layoutName (if home? "landing" "sidebar-toc")))
    (define slot-overrides (hash-ref built 'slotOverrides (world-spec-slot-overrides spec)))
    (define layout-bindings (hash-ref built 'layoutBindings (world-spec-layout-bindings spec)))
    (define ctx (hash-ref built 'context (hash)))
    (define layout-bound
      (and (hash? layout-bindings)
           (or (hash-ref layout-bindings lname #f)
               (hash-ref layout-bindings (string->symbol lname) #f))))
    (define custom-key
      (or (and layout-bound (artisan-custom-template-key merged-templates layout-bound))
          (artisan-custom-template-key merged-templates (world-spec-template spec))))
    (define tkey
      (or custom-key
          (resolve-template-key (world-spec-template spec)
                                (world-spec-design spec)
                                lname
                                layout-bindings)))
    (define final-key (if (hash-has-key? merged-templates tkey) tkey "corporate-page.html"))
    (render-tal-page final-key
                     ctx
                     #:templates-sxml merged-templates
                     #:slot-overrides slot-overrides
                     #:inline-css (if (string=? pack-name "shop") shop-inline-css #f)
                     #:allow-scripts? #f))
  (define index-html (render-one #f #t))
  (cond
    [(not out-dir)
     (display index-html out)
     0]
    [else
     (make-directory* (build-path out-dir "p"))
     (call-with-output-file (build-path out-dir "index.html")
       #:exists 'replace
       (lambda (p) (display index-html p)))
     (for ([th (in-list pub-things)])
       (define props (thing-inst-properties th))
       (define raw-slug (format "~a" (or (hash-ref props 'slug #f) (thing-inst-id th))))
       (define seg (safe-record-path-segment raw-slug (symbol->string (thing-inst-id th))))
       (define page-html (render-one th #f))
       (call-with-output-file (build-path out-dir "p" (string-append seg ".html"))
         #:exists 'replace
         (lambda (p) (display page-html p))))
     (fprintf out "Rendered site index and ~a page(s) into ~a.~n" (length pub-things) out-dir)
     0]))

;; ---------------------------------------------------------------------------
;; CLI Entry Point
;; ---------------------------------------------------------------------------

(define (print-usage out)
  (displayln "Usage: artisan [--world file.lsl] <command> [options]" out)
  (displayln "Options:" out)
  (displayln "  --world <file.lsl>              Load world module (default: examples/leftys-crud-bar.lsl)" out)
  (displayln "Commands:" out)
  (displayln "  route:list                      List derived routes and Before/Check middleware" out)
  (displayln "  migrate [--db path] [--fresh]   Migrate and seed SQLite world database" out)
  (displayln "  import --from json [--db path]  Import browser/CLI JSON snapshot into SQLite" out)
  (displayln "  export [--db path] [--out json] Export SQLite world state as portable JSON" out)
  (displayln "  tinker [--db path] [--eval cmd] Evaluate commands against SQLite world state" out)
  (displayln "  serve [--port 8080] [--db path] Start native HTTP server" out)
  (displayln "  render:site [--out dir]         Render static TAL/METAL HTML5 pages via Racket core" out)
  (displayln "  format [<file.lsl>] [--check] [--write] Deterministically format #lang lsl source" out)
  (displayln "  d1:migrate [options]            Apply schema.sql to Cloudflare D1 via cf CLI" out)
  (displayln "  edge:reset-passkeys [options]   Reset Edge WebAuthn passkeys and sessions in D1" out))

(define (find-racket-exe)
  (define env-bin (getenv "RACKET_BIN"))
  (define console-bin
    (let ([d (find-console-bin-dir)])
      (and d (build-path d "racket"))))
  (define mac-bin (string->path "/Applications/Racket v9.3/bin/racket"))
  (cond
    [(and env-bin (not (string=? env-bin "")) (file-exists? env-bin)) env-bin]
    [(and console-bin (file-exists? console-bin)) (path->string console-bin)]
    [(file-exists? mac-bin) (path->string mac-bin)]
    [(find-executable-path "racket") => path->string]
    [else #f]))

(define (run-delegated-script script-rel-path args out err)
  (define repo-root (detect-repo-root))
  (unless repo-root
    (raise-user-error 'artisan "Delegated scripts require a source checkout: ~a" script-rel-path))
  (define script-path (simple-form-path (build-path repo-root script-rel-path)))
  (unless (file-exists? script-path)
    (raise-user-error 'artisan "Delegated script not found: ~a" script-rel-path))
  (define racket-exe (find-racket-exe))
  (unless racket-exe
    (raise-user-error 'artisan "Could not locate racket executable to run ~a" script-rel-path))
  (define-values (proc stdout-in stdin-out stderr-in)
    (apply subprocess #f #f #f racket-exe (path->string script-path) args))
  (close-output-port stdin-out)
  (define t-out (thread (lambda () (copy-port stdout-in out))))
  (define t-err (thread (lambda () (copy-port stderr-in err))))
  (thread-wait t-out)
  (thread-wait t-err)
  (close-input-port stdout-in)
  (close-input-port stderr-in)
  (subprocess-wait proc)
  (subprocess-status proc))

(define (extract-world-arg args)
  (let loop ([rest args] [world-path #f] [kept-rev '()])
    (cond
      [(null? rest)
       (values world-path (reverse kept-rev))]
      [(string=? (car rest) "--")
       (values world-path (append (reverse kept-rev) rest))]
      [(string=? (car rest) "--world")
       (if (null? (cdr rest))
           (raise-user-error 'artisan "Missing path argument for --world.")
           (loop (cddr rest) (cadr rest) kept-rev))]
      [(string-prefix? (car rest) "--world=")
       (define val (substring (car rest) (string-length "--world=")))
       (when (string=? (string-trim val) "")
         (raise-user-error 'artisan "Missing path argument for --world=."))
       (loop (cdr rest) val kept-rev)]
      [(and (member (car rest) '("--db" "--port" "--eval" "--from" "--out" "--extract-world"))
            (pair? (cdr rest)))
       (loop (cddr rest) world-path (cons (cadr rest) (cons (car rest) kept-rev)))]
      [else
       (loop (cdr rest) world-path (cons (car rest) kept-rev))])))

(define (run-artisan args
                     #:spec [spec default-world-spec]
                     #:out [out (current-output-port)]
                     #:err [err (current-error-port)]
                     #:serve-fn [serve-fn #f])
  (parameterize ([current-output-port out]
                 [current-error-port err])
    (with-handlers ([exn:fail:user?
                     (lambda (e)
                       (displayln (exn-message e) err)
                       1)])
      (define-values (world-path clean-args) (extract-world-arg args))
      (cond
        [(or (null? clean-args)
             (member (car clean-args) '("-h" "--help" "help")))
         (print-usage out)
         0]
        [(string=? (car clean-args) "format")
         (cmd-format (cdr clean-args) world-path out err)]
        [(string=? (car clean-args) "d1:migrate")
         (run-delegated-script "scripts/apply-d1-schema.rkt" (cdr clean-args) out err)]
        [(string=? (car clean-args) "edge:reset-passkeys")
         (run-delegated-script "scripts/reset-edge-passkeys.rkt" (cdr clean-args) out err)]
        [else
         (define active-spec
           (if world-path
               (load-world-spec world-path)
               spec))
         (define cmd (car clean-args))
         (define sub-args (cdr clean-args))
         (cond
           [(string=? cmd "route:list") (cmd-route-list sub-args active-spec out err)]
           [(string=? cmd "migrate") (cmd-migrate sub-args active-spec out err)]
           [(string=? cmd "import") (cmd-import sub-args active-spec out err)]
           [(string=? cmd "export") (cmd-export sub-args active-spec out err)]
           [(string=? cmd "tinker") (cmd-tinker sub-args active-spec out err)]
           [(string=? cmd "serve") (cmd-serve sub-args active-spec out err serve-fn)]
           [(string=? cmd "render:site")
            (define wdir (and world-path (path-only (resolve-world-path world-path))))
            (cmd-render-site sub-args active-spec out err wdir)]
           [else
            (fprintf err "Unknown artisan command: ~a~n" cmd)
            (print-usage err)
            1])]))))

(module+ main
  (define exit-code (run-artisan (vector->list (current-command-line-arguments))))
  (unless (= exit-code 0)
    (exit exit-code)))
