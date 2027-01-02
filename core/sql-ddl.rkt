#lang racket/base

;; Portable PostgreSQL + BYOK Supabase DDL & RLS migration compiler (ADR 0037).
;; Strictly #lang racket/base for Racket CS and RacketScript parity.
;; Zero db, ffi/unsafe, threads, racket/web-server, or continuations.

(require "world.rkt")

(provide
 world-spec->postgres-ddl
 world-spec->supabase-sql
 parse-postgres-dsn
 pg-ddl-statements
 pg-sanitize-ident
 pg-quote-ident
 pg-quote-literal
 pg-kind->table-name
 pg-relation->table-name
 pg-kind-prop-columns)

;; ---------------------------------------------------------------------------
;; Constants & SQL Reserved Words
;; ---------------------------------------------------------------------------

(define pg-reserved-words
  '("abort" "action" "add" "after" "all" "alter" "always" "analyse" "analyze"
    "and" "any" "array" "as" "asc" "asymmetric" "attach" "authorization"
    "autoincrement" "before" "begin" "between" "binary" "both" "by" "cascade"
    "case" "cast" "check" "collate" "collation" "column" "commit" "concurrently"
    "conflict" "constraint" "create" "cross" "current" "current_catalog"
    "current_date" "current_role" "current_schema" "current_time"
    "current_timestamp" "current_user" "database" "default" "deferrable"
    "deferred" "delete" "desc" "detach" "distinct" "do" "each" "else" "end"
    "escape" "except" "exclude" "exclusive" "exists" "explain" "fail" "false"
    "fetch" "filter" "first" "following" "for" "foreign" "freeze" "from" "full"
    "generated" "glob" "grant" "group" "groups" "having" "if" "ignore" "ilike"
    "immediate" "in" "index" "indexed" "initially" "inner" "insert" "instead"
    "intersect" "into" "is" "isnull" "join" "key" "last" "lateral" "leading"
    "left" "like" "limit" "localtime" "localtimestamp" "match" "materialized"
    "natural" "no" "not" "nothing" "notnull" "null" "nulls" "of" "offset" "on"
    "only" "or" "order" "others" "outer" "over" "overlaps" "partition" "placing"
    "plan" "policy" "pragma" "preceding" "primary" "query" "raise" "range"
    "recursive" "references" "regexp" "reindex" "release" "rename" "replace"
    "restrict" "returning" "revoke" "right" "role" "rollback" "row" "rows"
    "savepoint" "schema" "select" "session" "session_user" "set" "similar"
    "some" "symmetric" "table" "tablesample" "temp" "temporary" "then" "ties"
    "to" "trailing" "transaction" "trigger" "true" "unbounded" "union" "unique"
    "update" "user" "using" "vacuum" "values" "variadic" "verbose" "view"
    "virtual" "when" "where" "window" "with" "without"))

(define pg-core-table-names
  '("lsl_meta" "lsl_entities" "lsl_relations" "lsl_revisions" "lsl_tickets"))

(define pg-base-kind-columns
  '("id" "entity_name" "room_id" "owner_id" "search_tsv"))

(define pg-max-ident-len 63)

;; ---------------------------------------------------------------------------
;; Pure Character / String Helpers (RacketScript-safe)
;; ---------------------------------------------------------------------------

(define (ascii-lower-char? c)
  (define code (char->integer c))
  (and (>= code 97) (<= code 122)))

(define (ascii-digit-char? c)
  (define code (char->integer c))
  (and (>= code 48) (<= code 57)))

(define (safe-ident-char? c)
  (or (ascii-lower-char? c)
      (ascii-digit-char? c)
      (char=? c #\_)))

(define (str-member? needle lst)
  (define cur lst)
  (define found #f)
  (run-iterative
   (lambda () (and (not found) (pair? cur)))
   (lambda ()
     (if (string=? needle (car cur))
         (set! found #t)
         (set! cur (cdr cur)))))
  found)

(define (collapse-underscores s)
  (define len (string-length s))
  (define i 0)
  (define prev-us? #f)
  (define chars-rev '())
  (run-iterative
   (lambda () (< i len))
   (lambda ()
     (define c (string-ref s i))
     (cond
       [(char=? c #\_)
        (unless prev-us?
          (set! chars-rev (cons #\_ chars-rev))
          (set! prev-us? #t))]
       [else
        (set! chars-rev (cons c chars-rev))
        (set! prev-us? #f)])
     (set! i (+ i 1))))
  (define trimmed-rev
    (let loop ([cs chars-rev])
      (if (and (pair? cs) (char=? (car cs) #\_))
          (loop (cdr cs))
          cs)))
  (define trimmed
    (let loop ([cs (safe-reverse trimmed-rev)])
      (if (and (pair? cs) (char=? (car cs) #\_))
          (loop (cdr cs))
          cs)))
  (list->string trimmed))

(define (truncate-str s max-len)
  (if (> (string-length s) max-len)
      (substring s 0 max-len)
      s))

(define (strip-nul s)
  (define len (string-length s))
  (define i 0)
  (define out-rev '())
  (run-iterative
   (lambda () (< i len))
   (lambda ()
     (define c (string-ref s i))
     (unless (= (char->integer c) 0)
       (set! out-rev (cons c out-rev)))
     (set! i (+ i 1))))
  (list->string (safe-reverse out-rev)))

(define (any->raw-string v)
  (cond
    [(string? v) v]
    [(symbol? v) (symbol->string v)]
    [(number? v) (number->string v)]
    [else (format "~a" v)]))

(define (pg-sanitize-ident raw [fallback "item"] [max-len pg-max-ident-len])
  (define lowered (str-downcase (strip-nul (any->raw-string raw))))
  (define len (string-length lowered))
  (define i 0)
  (define chars-rev '())
  (run-iterative
   (lambda () (< i len))
   (lambda ()
     (define c (string-ref lowered i))
     (set! chars-rev (cons (if (safe-ident-char? c) c #\_) chars-rev))
     (set! i (+ i 1))))
  (define collapsed (collapse-underscores (list->string (safe-reverse chars-rev))))
  (define prefixed
    (cond
      [(string=? collapsed "") fallback]
      [(ascii-digit-char? (string-ref collapsed 0))
       (string-append "t_" collapsed)]
      [else collapsed]))
  (truncate-str prefixed max-len))

(define (pg-quote-ident name)
  (define s (strip-nul (any->raw-string name)))
  (define len (string-length s))
  (define i 0)
  (define out-rev '())
  (run-iterative
   (lambda () (< i len))
   (lambda ()
     (define c (string-ref s i))
     (if (char=? c #\")
         (set! out-rev (cons #\" (cons #\" out-rev)))
         (set! out-rev (cons c out-rev)))
     (set! i (+ i 1))))
  (string-append "\"" (list->string (safe-reverse out-rev)) "\""))

(define (pg-quote-literal val)
  (define s (strip-nul (any->raw-string val)))
  (define len (string-length s))
  (define i 0)
  (define out-rev '())
  (run-iterative
   (lambda () (< i len))
   (lambda ()
     (define c (string-ref s i))
     (if (char=? c #\')
         (set! out-rev (cons #\' (cons #\' out-rev)))
         (set! out-rev (cons c out-rev)))
     (set! i (+ i 1))))
  (string-append "'" (list->string (safe-reverse out-rev)) "'"))

(define (pg-sanitize-comment raw)
  (define s (strip-nul (any->raw-string raw)))
  (define len (string-length s))
  (define i 0)
  (define out-rev '())
  (run-iterative
   (lambda () (< i len))
   (lambda ()
     (define c (string-ref s i))
     (define code (char->integer c))
     (cond
       [(or (= code 10) (= code 13))
        (set! out-rev (cons #\space out-rev))
        (set! i (+ i 1))]
       [(and (char=? c #\-)
             (< (+ i 1) len)
             (char=? (string-ref s (+ i 1)) #\-))
        (set! out-rev (cons #\- (cons #\space (cons #\- out-rev))))
        (set! i (+ i 2))]
       [else
        (set! out-rev (cons c out-rev))
        (set! i (+ i 1))])))
  (str-trim (list->string (safe-reverse out-rev))))

(define (pg-kind->table-name kind)
  (define sym
    (cond
      [(symbol? kind) kind]
      [(string? kind)
       (define cleaned (pg-sanitize-ident kind "item" 54))
       (string->symbol cleaned)]
      [else (string->symbol (pg-sanitize-ident (format "~a" kind) "item" 54))]))
  (define sanitized (pg-sanitize-ident (pluralize-kind-token sym) "items" 58))
  (if (or (str-member? sanitized pg-reserved-words)
          (str-member? sanitized pg-core-table-names))
      (string-append "kind_" (truncate-str sanitized 58))
      sanitized))

(define (pg-relation->table-name rel-name)
  (define base (pg-sanitize-ident (any->raw-string rel-name) "rel" 49))
  (define tbl (string-append base "_relations"))
  (if (or (str-member? tbl pg-reserved-words)
          (str-member? tbl pg-core-table-names))
      (string-append "rel_" (truncate-str tbl 59))
      tbl))

(define (make-pg-index-name prefix tbl [suffix ""])
  (define raw
    (if (string=? suffix "")
        (string-append prefix "_" tbl)
        (string-append prefix "_" tbl "_" suffix)))
  (pg-sanitize-ident raw "idx" pg-max-ident-len))

;; ---------------------------------------------------------------------------
;; Postgres DSN Parser (Pure Portable #lang racket/base)
;; ---------------------------------------------------------------------------

(define (hex-digit-val c)
  (define code (char->integer c))
  (cond
    [(and (>= code 48) (<= code 57)) (- code 48)]
    [(and (>= code 65) (<= code 70)) (+ 10 (- code 65))]
    [(and (>= code 97) (<= code 102)) (+ 10 (- code 97))]
    [else #f]))

(define (percent-decode s)
  (define len (string-length s))
  (define i 0)
  (define out-rev '())
  (run-iterative
   (lambda () (< i len))
   (lambda ()
     (define c (string-ref s i))
     (cond
       [(and (char=? c #\%)
             (< (+ i 2) len))
        (define h1 (hex-digit-val (string-ref s (+ i 1))))
        (define h2 (hex-digit-val (string-ref s (+ i 2))))
        (cond
          [(and h1 h2)
           (define byte-val (+ (* h1 16) h2))
           (when (= byte-val 0)
             (error 'parse-postgres-dsn "DSN contains forbidden NUL byte"))
           (set! out-rev (cons (integer->char byte-val) out-rev))
           (set! i (+ i 3))]
          [else
           (set! out-rev (cons c out-rev))
           (set! i (+ i 1))])]
       [else
        (set! out-rev (cons c out-rev))
        (set! i (+ i 1))])))
  (list->string (safe-reverse out-rev)))

(define (find-last-char s ch)
  (define len (string-length s))
  (define i (- len 1))
  (define found #f)
  (run-iterative
   (lambda () (and (not found) (>= i 0)))
   (lambda ()
     (if (char=? (string-ref s i) ch)
         (set! found i)
         (set! i (- i 1)))))
  found)

(define (parse-port-str port-str)
  (if (string=? port-str "")
      (error 'parse-postgres-dsn "DSN port cannot be empty")
      (let ([len (string-length port-str)]
            [i 0]
            [acc 0]
            [ok? #t])
        (run-iterative
         (lambda () (and ok? (< i len)))
         (lambda ()
           (define c (string-ref port-str i))
           (if (ascii-digit-char? c)
               (begin
                 (set! acc (+ (* acc 10) (- (char->integer c) 48)))
                 (set! i (+ i 1)))
               (set! ok? #f))))
        (cond
          [(or (not ok?) (< acc 1) (> acc 65535))
           (error 'parse-postgres-dsn "Invalid port in Postgres DSN: ~a" port-str)]
          [else acc]))))

(define (parse-hostport hostport)
  (define hp (str-trim hostport))
  (cond
    [(string=? hp "")
     (error 'parse-postgres-dsn "Postgres DSN is missing host")]
    [(char=? (string-ref hp 0) #\[)
     (define close-idx (bounded-find-char hp #\] 1))
     (unless close-idx
       (error 'parse-postgres-dsn "Malformed IPv6 host in Postgres DSN: ~a" hp))
     (define host (substring hp 1 close-idx))
     (when (string=? host "")
       (error 'parse-postgres-dsn "Postgres DSN IPv6 host is empty"))
     (define rest (substring hp (+ close-idx 1)))
     (cond
       [(string=? rest "") (values host 5432)]
       [(char=? (string-ref rest 0) #\:)
        (values host (parse-port-str (substring rest 1)))]
       [else
        (error 'parse-postgres-dsn "Malformed host:port in Postgres DSN: ~a" hp)])]
    [else
     (define colon-idx (bounded-find-char hp #\: 0))
     (cond
       [(not colon-idx)
        (values (percent-decode hp) 5432)]
       [else
        (define host (percent-decode (substring hp 0 colon-idx)))
        (when (string=? host "")
          (error 'parse-postgres-dsn "Postgres DSN is missing host"))
        (define port-str (substring hp (+ colon-idx 1)))
        (values host (parse-port-str port-str))])]))

(define (parse-sslmode-query query-str)
  (if (string=? query-str "")
      #f
      (let ([pairs (str-split-char query-str #\&)]
            [ssl? #f])
        (safe-for-each
         (lambda (pair)
           (unless (string=? pair "")
             (define eq-idx (bounded-find-char pair #\= 0))
             (when eq-idx
               (define k (str-downcase (percent-decode (substring pair 0 eq-idx))))
               (define v (str-downcase (percent-decode (substring pair (+ eq-idx 1)))))
               (when (or (string=? k "sslmode") (string=? k "ssl"))
                 (cond
                   [(or (string=? v "require")
                        (string=? v "verify-ca")
                        (string=? v "verify-full")
                        (string=? v "prefer")
                        (string=? v "true")
                        (string=? v "1"))
                    (set! ssl? #t)]
                   [(or (string=? v "disable")
                        (string=? v "allow")
                        (string=? v "false")
                        (string=? v "0"))
                    (set! ssl? #f)]
                   [else
                    (error 'parse-postgres-dsn "Unsupported sslmode in Postgres DSN: ~a" v)])))))
         pairs)
        ssl?)))

(define (has-control-char? s)
  (define len (string-length s))
  (define i 0)
  (define bad? #f)
  (run-iterative
   (lambda () (and (not bad?) (< i len)))
   (lambda ()
     (define code (char->integer (string-ref s i)))
     (if (or (< code 32) (= code 127))
         (set! bad? #t)
         (set! i (+ i 1)))))
  bad?)

(define (parse-postgres-dsn raw-dsn)
  (unless (string? raw-dsn)
    (raise-argument-error 'parse-postgres-dsn "string?" raw-dsn))
  (define dsn (str-trim raw-dsn))
  (when (or (string=? dsn "") (has-control-char? dsn))
    (error 'parse-postgres-dsn "Invalid Postgres DSN"))
  (define lower (str-downcase dsn))
  (define after-scheme
    (cond
      [(str-prefix? lower "postgres://") (substring dsn 11)]
      [(str-prefix? lower "postgresql://") (substring dsn 13)]
      [else
       (error 'parse-postgres-dsn
              "Unsupported DSN scheme; expected postgres:// or postgresql://")]))
  ;; Strip fragment if present.
  (define hash-idx (bounded-find-char after-scheme #\# 0))
  (define no-frag (if hash-idx (substring after-scheme 0 hash-idx) after-scheme))
  ;; Split query string.
  (define q-idx (bounded-find-char no-frag #\? 0))
  (define auth-path (if q-idx (substring no-frag 0 q-idx) no-frag))
  (define query-str (if q-idx (substring no-frag (+ q-idx 1)) ""))
  ;; Split authority and database path.
  (define slash-idx (bounded-find-char auth-path #\/ 0))
  (unless slash-idx
    (error 'parse-postgres-dsn "Postgres DSN is missing database name"))
  (define authority (substring auth-path 0 slash-idx))
  (define raw-path (substring auth-path (+ slash-idx 1)))
  (when (bounded-find-char raw-path #\/ 0)
    (error 'parse-postgres-dsn "Postgres DSN database name must be a single path segment"))
  (define database (percent-decode raw-path))
  (when (string=? (str-trim database) "")
    (error 'parse-postgres-dsn "Postgres DSN is missing database name"))
  ;; Split userinfo and host:port at last '@'.
  (define at-idx (find-last-char authority #\@))
  (define-values (user password hostport)
    (cond
      [(not at-idx)
       (values "" "" authority)]
      [else
       (define userinfo (substring authority 0 at-idx))
       (define hp (substring authority (+ at-idx 1)))
       (define colon-idx (bounded-find-char userinfo #\: 0))
       (if colon-idx
           (values (percent-decode (substring userinfo 0 colon-idx))
                   (percent-decode (substring userinfo (+ colon-idx 1)))
                   hp)
           (values (percent-decode userinfo) "" hp))]))
  (define-values (host port) (parse-hostport hostport))
  (define ssl? (parse-sslmode-query query-str))
  (hasheq 'user user
          'password password
          'host host
          'port port
          'database database
          'ssl? ssl?))

;; ---------------------------------------------------------------------------
;; Spec Normalization & Per-Kind Column Descriptors
;; ---------------------------------------------------------------------------

(define (spec-kinds-sorted spec)
  (define ks (world-kinds-list spec))
  (safe-merge-sort
   ks
   (lambda (a b)
     (string<=? (pg-kind->table-name (kind-def-name a))
                (pg-kind->table-name (kind-def-name b))))))

(define (spec-relations-sorted spec)
  (define raw (world-spec-relations spec))
  (define rs (if (hash? raw) (hash-map raw (lambda (_k v) v)) raw))
  (safe-merge-sort
   rs
   (lambda (a b)
     (string<=? (pg-relation->table-name (relation-def-name a))
                (pg-relation->table-name (relation-def-name b))))))

(define (pg-sql-type-for-prop pd col)
  (define base (prop-base-type (prop-def-type pd)))
  (cond
    [(eq? base 'number) "DOUBLE PRECISION"]
    [(eq? base 'boolean) "BOOLEAN"]
    [(string=? col "name") "TEXT NOT NULL DEFAULT ''"]
    [else "TEXT"]))

(define (pg-text-like-prop? pd)
  (define base (prop-base-type (prop-def-type pd)))
  (not (or (eq? base 'number) (eq? base 'boolean))))

;; Returns list of (list prop-def col-name pg-sql-type) for a kind including
;; inherited parent properties, avoiding base column and duplicate collisions.
(define (pg-kind-prop-columns spec kind-name)
  (define defs (world-kind-properties spec kind-name))
  (define cur defs)
  (define seen pg-base-kind-columns)
  (define acc '())
  (run-iterative
   (lambda () (pair? cur))
   (lambda ()
     (define pd (car cur))
     (set! cur (cdr cur))
     (define col (pg-sanitize-ident (symbol->string (prop-def-name pd)) "prop" 54))
     (unless (str-member? col seen)
       (set! seen (cons col seen))
       (set! acc (cons (list pd col (pg-sql-type-for-prop pd col)) acc)))))
  (safe-reverse acc))

;; ---------------------------------------------------------------------------
;; PostgreSQL DDL Generation
;; ---------------------------------------------------------------------------

(define (build-search-tsv-expr text-cols)
  (define coalesce-parts
    (safe-map (lambda (c)
                (string-append "coalesce(" (pg-quote-ident c) ", '')"))
              text-cols))
  (string-append
   "\"search_tsv\" tsvector GENERATED ALWAYS AS ("
   "to_tsvector('english', "
   (str-join coalesce-parts " || ' ' || ")
   ")) STORED"))

(define (postgres-core-ddl-statements)
  (list
   (string-append
    "CREATE TABLE IF NOT EXISTS \"lsl_meta\" (\n"
    "  \"key\" TEXT PRIMARY KEY,\n"
    "  \"value\" TEXT NOT NULL\n"
    ");")
   (string-append
    "CREATE TABLE IF NOT EXISTS \"lsl_entities\" (\n"
    "  \"id\" TEXT PRIMARY KEY,\n"
    "  \"kind\" TEXT NOT NULL,\n"
    "  \"name\" TEXT NOT NULL,\n"
    "  \"room_id\" TEXT,\n"
    "  \"owner_id\" TEXT,\n"
    "  \"description\" TEXT NOT NULL DEFAULT '',\n"
    "  \"portable\" BOOLEAN NOT NULL DEFAULT FALSE,\n"
    "  \"props_json\" JSONB NOT NULL DEFAULT '{}'::jsonb,\n"
    "  " (build-search-tsv-expr '("id" "kind" "name" "room_id" "description")) "\n"
    ");")
   "CREATE INDEX IF NOT EXISTS \"idx_lsl_entities_search_tsv\" ON \"lsl_entities\" USING GIN (\"search_tsv\");"
   "CREATE INDEX IF NOT EXISTS \"idx_lsl_entities_kind\" ON \"lsl_entities\" (\"kind\");"
   "CREATE INDEX IF NOT EXISTS \"idx_lsl_entities_room_id\" ON \"lsl_entities\" (\"room_id\");"
   "CREATE INDEX IF NOT EXISTS \"idx_lsl_entities_owner_id\" ON \"lsl_entities\" (\"owner_id\");"
   (string-append
    "CREATE TABLE IF NOT EXISTS \"lsl_relations\" (\n"
    "  \"rel_name\" TEXT NOT NULL,\n"
    "  \"from_id\" TEXT NOT NULL REFERENCES \"lsl_entities\"(\"id\") ON DELETE CASCADE,\n"
    "  \"to_id\" TEXT NOT NULL REFERENCES \"lsl_entities\"(\"id\") ON DELETE CASCADE,\n"
    "  PRIMARY KEY (\"rel_name\", \"from_id\", \"to_id\")\n"
    ");")
   (string-append
    "CREATE TABLE IF NOT EXISTS \"lsl_revisions\" (\n"
    "  \"id\" BIGSERIAL PRIMARY KEY,\n"
    "  \"entity_id\" TEXT NOT NULL REFERENCES \"lsl_entities\"(\"id\") ON DELETE CASCADE,\n"
    "  \"version\" INTEGER NOT NULL,\n"
    "  \"name\" TEXT NOT NULL DEFAULT '',\n"
    "  \"description\" TEXT NOT NULL DEFAULT '',\n"
    "  \"props_json\" JSONB NOT NULL DEFAULT '{}'::jsonb,\n"
    "  \"created_at\" TIMESTAMPTZ NOT NULL DEFAULT NOW(),\n"
    "  UNIQUE (\"entity_id\", \"version\")\n"
    ");")
   (string-append
    "CREATE TABLE IF NOT EXISTS \"lsl_tickets\" (\n"
    "  \"ticket_id\" TEXT PRIMARY KEY,\n"
    "  \"site_id\" TEXT NOT NULL DEFAULT 'default',\n"
    "  \"session_id\" TEXT NOT NULL DEFAULT '',\n"
    "  \"route\" TEXT NOT NULL DEFAULT '/',\n"
    "  \"action_tuple\" JSONB NOT NULL DEFAULT '[]'::jsonb,\n"
    "  \"state_snapshot\" JSONB NOT NULL DEFAULT '{}'::jsonb,\n"
    "  \"rule_trace\" JSONB NOT NULL DEFAULT '[]'::jsonb,\n"
    "  \"error_message\" TEXT NOT NULL DEFAULT '',\n"
    "  \"status\" TEXT NOT NULL DEFAULT 'open',\n"
    "  \"created_at\" TIMESTAMPTZ NOT NULL DEFAULT NOW()\n"
    ");")
   "CREATE INDEX IF NOT EXISTS \"idx_lsl_tickets_site_status_created\" ON \"lsl_tickets\" (\"site_id\", \"status\", \"created_at\" DESC);"))

(define (postgres-kind-ddl-statements spec kd)
  (define kname (kind-def-name kd))
  (define tbl (pg-kind->table-name kname))
  (define qtbl (pg-quote-ident tbl))
  (define prop-cols (pg-kind-prop-columns spec kname))
  (define base-defs
    (list "\"id\" TEXT PRIMARY KEY REFERENCES \"lsl_entities\"(\"id\") ON DELETE CASCADE"
          "\"entity_name\" TEXT NOT NULL"
          "\"room_id\" TEXT"
          "\"owner_id\" TEXT"))
  (define prop-defs
    (safe-map (lambda (entry)
                (string-append (pg-quote-ident (cadr entry)) " " (caddr entry)))
              prop-cols))
  (define tsv-cols
    (safe-append
     '("id" "entity_name" "room_id")
     (safe-map cadr (safe-filter (lambda (entry) (pg-text-like-prop? (car entry)))
                                 prop-cols))))
  (define create-stmt
    (string-append
     "CREATE TABLE IF NOT EXISTS " qtbl " (\n  "
     (str-join (safe-append base-defs
                            (safe-append prop-defs
                                         (list (build-search-tsv-expr tsv-cols))))
               ",\n  ")
     "\n);"))
  (define gin-idx
    (string-append
     "CREATE INDEX IF NOT EXISTS "
     (pg-quote-ident (make-pg-index-name "idx" tbl "search_tsv"))
     " ON " qtbl " USING GIN (\"search_tsv\");"))
  (define unique-idxs
    (safe-map
     (lambda (entry)
       (define pd (car entry))
       (define col (cadr entry))
       (define qcol (pg-quote-ident col))
       (define where-clause
         (if (pg-text-like-prop? pd)
             (string-append " WHERE " qcol " IS NOT NULL AND " qcol " <> ''")
             (string-append " WHERE " qcol " IS NOT NULL")))
       (string-append
        "CREATE UNIQUE INDEX IF NOT EXISTS "
        (pg-quote-ident (make-pg-index-name "idx" tbl (string-append col "_uniq")))
        " ON " qtbl " (" qcol ")" where-clause ";"))
     (safe-filter (lambda (entry) (prop-type-unique? (prop-def-type (car entry))))
                  prop-cols)))
  (safe-append (list create-stmt gin-idx) unique-idxs))

(define (postgres-relation-ddl-statements rd)
  (define tbl (pg-relation->table-name (relation-def-name rd)))
  (define qtbl (pg-quote-ident tbl))
  (list
   (string-append
    "CREATE TABLE IF NOT EXISTS " qtbl " (\n"
    "  \"from_id\" TEXT NOT NULL REFERENCES \"lsl_entities\"(\"id\") ON DELETE CASCADE,\n"
    "  \"to_id\" TEXT NOT NULL REFERENCES \"lsl_entities\"(\"id\") ON DELETE CASCADE,\n"
    "  PRIMARY KEY (\"from_id\", \"to_id\")\n"
    ");")))

;; ---------------------------------------------------------------------------
;; Supabase RLS Policy Compilation
;; ---------------------------------------------------------------------------

(define (policy-verb->sql-cmd verb)
  (define v (if (symbol? verb) (str-downcase (symbol->string verb)) (str-downcase (any->raw-string verb))))
  (cond
    [(str-member? v '("look" "examine" "search" "read" "list" "view")) "SELECT"]
    [(str-member? v '("create" "insert" "comment" "post" "submit" "add")) "INSERT"]
    [(str-member? v '("update" "edit" "publish" "unpublish" "archive" "vote" "modify")) "UPDATE"]
    [(str-member? v '("delete" "remove" "destroy")) "DELETE"]
    [(str-member? v '("all" "manage")) "ALL"]
    [else "SELECT"]))

(define (normalize-jwt-role-token raw)
  (pg-sanitize-ident raw "user" 32))

(define (dedup-strings lst)
  (define cur lst)
  (define acc '())
  (run-iterative
   (lambda () (pair? cur))
   (lambda ()
     (define s (car cur))
     (set! cur (cdr cur))
     (unless (str-member? s acc)
       (set! acc (cons s acc)))))
  (safe-reverse acc))

;; Returns (values to-clause expr-str) for a list of role symbols.
(define (roles->rls-clause roles-list)
  (define raw-roles
    (cond
      [(list? roles-list) roles-list]
      [(symbol? roles-list) (list roles-list)]
      [else '()]))
  (define has-anyone? #f)
  (define has-auth? #f)
  (define has-owner? #f)
  (define jwt-roles '())
  (safe-for-each
   (lambda (r)
     (define tok (str-downcase (any->raw-string r)))
     (cond
       [(str-member? tok '("anyone" "public" "guest" "guests" "everyone" "everybody"))
        (set! has-anyone? #t)]
       [(str-member? tok '("authenticated" "user" "users" "member" "members" "logged-in" "logged_in"))
        (set! has-auth? #t)]
       [(str-member? tok '("owner" "owners" "author" "authors" "creator" "creators"))
        (set! has-owner? #t)]
       [(str-member? tok '("admin" "admins"))
        (set! jwt-roles (cons "admin" jwt-roles))]
       [(str-member? tok '("editor" "editors"))
        (set! jwt-roles (cons "editor" jwt-roles))]
       [(str-member? tok '("super-admin" "super_admin" "superadmin"))
        (set! jwt-roles (cons "super_admin" jwt-roles))]
       [(str-member? tok '("moderator" "moderators"))
        (set! jwt-roles (cons "moderator" jwt-roles))]
       [else
        (set! jwt-roles (cons (normalize-jwt-role-token tok) jwt-roles))]))
   raw-roles)
  (define clean-jwt (sort-strings-asc (dedup-strings jwt-roles)))
  (cond
    [has-anyone?
     (values "TO anon, authenticated" "true")]
    [else
     (define preds '())
     (when has-auth?
       (set! preds (cons "auth.uid() IS NOT NULL" preds)))
     (when has-owner?
       (set! preds (cons "auth.uid()::text = \"owner_id\"" preds)))
     (when (pair? clean-jwt)
       (define quoted (safe-map pg-quote-literal clean-jwt))
       (set! preds
             (cons (string-append "coalesce(auth.jwt() ->> 'role', '') IN ("
                                  (str-join quoted ", ")
                                  ")")
                   preds)))
     (define ordered (safe-reverse preds))
     (cond
       [(null? ordered)
        (values "TO authenticated" "false")]
       [(null? (cdr ordered))
        (values "TO authenticated" (car ordered))]
       [else
        (values "TO authenticated"
                (string-append "(" (str-join ordered " OR ") ")"))])]))

(define (matching-route-room-ids spec glob-str)
  (define rooms (world-rooms-list spec))
  (define matched '())
  (safe-for-each
   (lambda (r)
     (when (route-glob-match? glob-str (room-def-route r))
       (set! matched (cons (symbol->string (room-def-id r)) matched))))
   rooms)
  (sort-strings-asc (dedup-strings matched)))

;; Returns (values scope-comment scope-pred-or-#f)
(define (scope->rls-clause spec scope)
  (cond
    [(not scope)
     (values #f #f)]
    [(and (pair? scope) (eq? (car scope) 'room) (pair? (cdr scope)))
     (define rid (any->raw-string (cadr scope)))
     (values (string-append "-- scope: room " (pg-sanitize-comment rid))
             (string-append "\"room_id\" = " (pg-quote-literal rid)))]
    [(and (pair? scope) (eq? (car scope) 'route) (pair? (cdr scope)))
     (define glob-str (any->raw-string (cadr scope)))
     (define matched-ids (matching-route-room-ids spec glob-str))
     (define cmt (string-append "-- scope: route " (pg-sanitize-comment glob-str)))
     (if (pair? matched-ids)
         (values cmt
                 (string-append "\"room_id\" IN ("
                                (str-join (safe-map pg-quote-literal matched-ids) ", ")
                                ")"))
         (values (string-append cmt " (no static room matched; fail-closed)")
                 "false"))]
    [else
     (values (string-append "-- scope: " (pg-sanitize-comment (format "~a" scope)))
             #f)]))

(define (combine-rls-predicates parts)
  (define non-empty (safe-filter (lambda (p) (and (string? p) (not (string=? p "")))) parts))
  (cond
    [(null? non-empty) "false"]
    [(str-member? "false" non-empty) "false"]
    [else
     (define simplified (safe-filter (lambda (p) (not (string=? p "true"))) non-empty))
     (cond
       [(null? simplified) "true"]
       [(null? (cdr simplified)) (car simplified)]
       [else (string-append "(" (str-join simplified " AND ") ")")])]))

(define (descendant-kind-names spec target-kind)
  (define matched '())
  (safe-for-each
   (lambda (kd)
     (when (world-kind-is-a? spec (kind-def-name kd) target-kind)
       (set! matched (cons (symbol->string (kind-def-name kd)) matched))))
   (spec-kinds-sorted spec))
  (sort-strings-asc (dedup-strings matched)))

(define (build-create-policy-stmt policy-name tbl cmd to-clause pred comment-lines)
  (define qname (pg-quote-ident policy-name))
  (define qtbl (pg-quote-ident tbl))
  (define body
    (cond
      [(string=? cmd "INSERT")
       (string-append "WITH CHECK (" pred ")")]
      [(or (string=? cmd "SELECT") (string=? cmd "DELETE"))
       (string-append "USING (" pred ")")]
      [else
       (string-append "USING (" pred ") WITH CHECK (" pred ")")]))
  (define stmt
    (string-append "CREATE POLICY " qname " ON " qtbl
                   " FOR " cmd " " to-clause " " body ";"))
  (if (null? comment-lines)
      stmt
      (string-append (str-join comment-lines "\n") "\n" stmt)))

(define (mark-grant granted-map tbl cmd)
  (define cmds (if (string=? cmd "ALL") '("SELECT" "INSERT" "UPDATE" "DELETE") (list cmd)))
  (define cur-map granted-map)
  (safe-for-each
   (lambda (c)
     (define key (string-append tbl "|" c))
     (set! cur-map (hash-set cur-map key #t)))
   cmds)
  cur-map)

(define (has-grant? granted-map tbl cmd)
  (hash-ref granted-map (string-append tbl "|" cmd) #f))

(define (supabase-rls-statements spec)
  (define kind-defs (spec-kinds-sorted spec))
  (define rel-defs (spec-relations-sorted spec))
  (define kind-tables (safe-map (lambda (kd) (pg-kind->table-name (kind-def-name kd))) kind-defs))
  (define rel-tables (safe-map (lambda (rd) (pg-relation->table-name (relation-def-name rd))) rel-defs))
  (define all-tables (safe-append pg-core-table-names (safe-append kind-tables rel-tables)))

  (define enable-rls-stmts
    (safe-map (lambda (tbl)
                (string-append "ALTER TABLE " (pg-quote-ident tbl) " ENABLE ROW LEVEL SECURITY;"))
              all-tables))

  ;; Compile Allow policies.
  (define raw-policies (world-spec-allow-policies spec))
  (define policy-idx 0)
  (define granted-map (hash))
  (define compiled-stmts '())

  (define (emit-policy! tbl cmd to-clause pred label comment-lines)
    (set! policy-idx (+ policy-idx 1))
    (define safe-lbl (pg-sanitize-ident label "policy" 18))
    (define pfx (string-append "p_" (pg-sanitize-ident tbl "tbl" 20)
                               "_" (str-downcase cmd)
                               "_" (number->string policy-idx)))
    (define pname (pg-sanitize-ident (string-append pfx "_" safe-lbl) "policy" pg-max-ident-len))
    (set! granted-map (mark-grant granted-map tbl cmd))
    (set! compiled-stmts
          (cons (build-create-policy-stmt pname tbl cmd to-clause pred comment-lines)
                compiled-stmts)))

  (safe-for-each
   (lambda (ap)
     (when (allow-policy-def? ap)
       (define cmd (policy-verb->sql-cmd (allow-policy-def-verb ap)))
       (define ts (allow-policy-def-target-spec ap))
       (define label (any->raw-string (allow-policy-def-label ap)))
       (define-values (to-clause role-pred) (roles->rls-clause (allow-policy-def-roles ap)))
       (define-values (scope-cmt scope-pred) (scope->rls-clause spec (allow-policy-def-scope ap)))
       (define base-cmts
         (let ([cs (list (string-append "-- allow: " (pg-sanitize-comment label)
                                        " (" (pg-sanitize-comment (allow-policy-def-verb ap)) ")"))])
           (if scope-cmt (safe-append cs (list scope-cmt)) cs)))
       (cond
         [(and (pair? ts) (eq? (car ts) 'kind) (pair? (cdr ts)))
          (define ksym (cadr ts))
          (define ktbl (pg-kind->table-name ksym))
          (define pred (combine-rls-predicates (list role-pred scope-pred)))
          (when (world-kind-def spec ksym)
            (emit-policy! ktbl cmd to-clause pred label base-cmts))
          (define desc-kinds (descendant-kind-names spec ksym))
          (define kind-pred
            (if (pair? desc-kinds)
                (string-append "\"kind\" IN ("
                               (str-join (safe-map pg-quote-literal desc-kinds) ", ")
                               ")")
                (string-append "\"kind\" = " (pg-quote-literal (symbol->string ksym)))))
          (define ent-pred (combine-rls-predicates (list kind-pred role-pred scope-pred)))
          (emit-policy! "lsl_entities" cmd to-clause ent-pred label base-cmts)]
         [(and (pair? ts) (eq? (car ts) 'id) (pair? (cdr ts)))
          (define id-str (any->raw-string (cadr ts)))
          (define id-pred (string-append "\"id\" = " (pg-quote-literal id-str)))
          (define ent-pred (combine-rls-predicates (list id-pred role-pred scope-pred)))
          (emit-policy! "lsl_entities" cmd to-clause ent-pred label base-cmts)]
         [else
          (define ent-pred (combine-rls-predicates (list role-pred scope-pred)))
          (emit-policy! "lsl_entities" cmd to-clause ent-pred label base-cmts)])))
   (if (list? raw-policies) raw-policies '()))

  ;; Default-deny policies for lsl_tickets (always closed to anon/authenticated).
  (define deny-stmts
    (list
     (build-create-policy-stmt
      "lsl_tickets_default_deny"
      "lsl_tickets"
      "ALL"
      "TO anon, authenticated"
      "false"
      '("-- default-deny: halted-session tickets are service_role / admin only"))
     (build-create-policy-stmt
      "lsl_meta_default_deny"
      "lsl_meta"
      "ALL"
      "TO anon, authenticated"
      "false"
      '("-- default-deny: runtime metadata is service_role only"))))

  ;; Default-deny for ungranted mutations / reads on all other tables.
  (define entity-and-kind-tables (cons "lsl_entities" kind-tables))
  (safe-for-each
   (lambda (tbl)
     (safe-for-each
      (lambda (cmd)
        (unless (has-grant? granted-map tbl cmd)
          (define pname (pg-sanitize-ident
                         (string-append "deny_" (pg-sanitize-ident tbl "tbl" 38)
                                        "_" (str-downcase cmd))
                         "deny_policy"
                         pg-max-ident-len))
          (set! deny-stmts
                (safe-append
                 deny-stmts
                 (list (build-create-policy-stmt
                        pname
                        tbl
                        cmd
                        "TO anon, authenticated"
                        "false"
                        '()))))))
      '("SELECT" "INSERT" "UPDATE" "DELETE")))
   entity-and-kind-tables)

  (safe-for-each
   (lambda (tbl)
     (safe-for-each
      (lambda (cmd)
        (define pname (pg-sanitize-ident
                       (string-append "deny_" (pg-sanitize-ident tbl "tbl" 38)
                                      "_" (str-downcase cmd))
                       "deny_policy"
                       pg-max-ident-len))
        (set! deny-stmts
              (safe-append
               deny-stmts
               (list (build-create-policy-stmt
                      pname
                      tbl
                      cmd
                      "TO anon, authenticated"
                      "false"
                      '())))))
      '("INSERT" "UPDATE" "DELETE")))
   (safe-append '("lsl_relations" "lsl_revisions") rel-tables))

  (safe-append enable-rls-stmts (safe-append (safe-reverse compiled-stmts) deny-stmts)))

;; ---------------------------------------------------------------------------
;; Public DDL Entry Points
;; ---------------------------------------------------------------------------

(define (pg-ddl-statements spec #:supabase? [supabase? #f])
  (define base-stmts (postgres-core-ddl-statements))
  (define kind-stmts
    (let ([acc '()])
      (safe-for-each
       (lambda (kd)
         (set! acc (safe-append acc (postgres-kind-ddl-statements spec kd))))
       (spec-kinds-sorted spec))
      acc))
  (define rel-stmts
    (let ([acc '()])
      (safe-for-each
       (lambda (rd)
         (set! acc (safe-append acc (postgres-relation-ddl-statements rd))))
       (spec-relations-sorted spec))
      acc))
  (define ddl-stmts (safe-append base-stmts (safe-append kind-stmts rel-stmts)))
  (if supabase?
      (safe-append ddl-stmts (supabase-rls-statements spec))
      ddl-stmts))

(define (world-spec->postgres-ddl spec)
  (define header
    (string-append
     "-- Generated by #lang lsl (ADR 0037) — PostgreSQL DDL\n"
     "-- World: " (pg-sanitize-comment (world-spec-title spec))))
  (define stmts (pg-ddl-statements spec #:supabase? #f))
  (string-append (str-join (cons header stmts) "\n\n") "\n"))

(define (world-spec->supabase-sql spec)
  (define header
    (string-append
     "-- Generated by #lang lsl (ADR 0037) — Supabase PostgreSQL DDL + RLS\n"
     "-- World: " (pg-sanitize-comment (world-spec-title spec))))
  (define stmts (pg-ddl-statements spec #:supabase? #t))
  (string-append (str-join (cons header stmts) "\n\n") "\n"))
