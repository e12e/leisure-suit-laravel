#lang racket/base

(require db
         json
         "../../core/world.rkt")

(provide
 open-world-db
 migrate-world-db!
 load-world-state
 save-world-state!
 reset-world-state!
 kind->sql-table-name
 relation->sql-table-name)

;; ---------------------------------------------------------------------------
;; SQL Identifier Sanitization & Quoting
;; ---------------------------------------------------------------------------

(define sql-reserved-words
  '("abort" "action" "add" "after" "all" "alter" "always" "analyze" "and" "as"
    "asc" "attach" "autoincrement" "before" "begin" "between" "by" "cascade"
    "case" "cast" "check" "collate" "column" "commit" "conflict" "constraint"
    "create" "cross" "current" "current_date" "current_time" "current_timestamp"
    "database" "default" "deferrable" "deferred" "delete" "desc" "detach"
    "distinct" "do" "drop" "each" "else" "end" "escape" "except" "exclude"
    "exclusive" "exists" "explain" "fail" "filter" "first" "following" "for"
    "foreign" "from" "full" "generated" "glob" "group" "groups" "having" "if"
    "ignore" "immediate" "in" "index" "indexed" "initially" "inner" "insert"
    "instead" "intersect" "into" "is" "isnull" "join" "key" "last" "left"
    "like" "limit" "match" "materialized" "natural" "no" "not" "nothing"
    "notnull" "null" "nulls" "of" "offset" "on" "or" "order" "others" "outer"
    "over" "partition" "plan" "pragma" "preceding" "primary" "query" "raise"
    "range" "recursive" "references" "regexp" "reindex" "release" "rename"
    "replace" "restrict" "returning" "right" "rollback" "row" "rows"
    "savepoint" "select" "set" "table" "temp" "temporary" "then" "ties" "to"
    "transaction" "trigger" "unbounded" "union" "unique" "update" "using"
    "vacuum" "values" "view" "virtual" "when" "where" "window" "with" "without"))

(define core-table-names
  '("lsl_meta" "lsl_entities" "lsl_relations"))

(define base-kind-columns
  '("id" "entity_name" "room_id" "owner_id"))

(define (safe-ident-char? c)
  (or (and (char>=? c #\a) (char<=? c #\z))
      (and (char>=? c #\0) (char<=? c #\9))
      (char=? c #\_)))

(define (sanitize-sql-ident raw [fallback "item"])
  (define lowered (str-downcase raw))
  (define chars
    (map (lambda (c) (if (safe-ident-char? c) c #\_))
         (string->list lowered)))
  (define s (list->string chars))
  (cond
    [(string=? s "") fallback]
    [(let ([c0 (string-ref s 0)])
       (and (char>=? c0 #\0) (char<=? c0 #\9)))
     (string-append "t_" s)]
    [else s]))

(define (quote-sql-ident name)
  (define escaped
    (list->string
     (apply append
            (map (lambda (c) (if (char=? c #\") (list #\" #\") (list c)))
                 (string->list name)))))
  (string-append "\"" escaped "\""))

(define (kind->sql-table-name kind)
  (define sym
    (cond
      [(symbol? kind) kind]
      [(string? kind) (string->symbol kind)]
      [else (string->symbol (format "~a" kind))]))
  (define sanitized (sanitize-sql-ident (pluralize-kind-token sym) "items"))
  (if (or (member sanitized sql-reserved-words)
          (member sanitized core-table-names))
      (string-append "kind_" sanitized)
      sanitized))

(define (relation->sql-table-name rel-name)
  (define raw
    (cond
      [(symbol? rel-name) (symbol->string rel-name)]
      [(string? rel-name) rel-name]
      [else (format "~a" rel-name)]))
  (define tbl (string-append (sanitize-sql-ident raw "rel") "_relations"))
  (if (or (member tbl sql-reserved-words)
          (member tbl core-table-names))
      (string-append "rel_" tbl)
      tbl))

;; ---------------------------------------------------------------------------
;; Spec & JSON Normalization Helpers
;; ---------------------------------------------------------------------------

(define (world-relations-list spec)
  (define rels (world-spec-relations spec))
  (if (hash? rels)
      (hash-map rels (lambda (_k v) v))
      rels))

(define (normalize-jsexpr v)
  (cond
    [(hash? v)
     (for/fold ([acc (hasheq)])
               ([(k val) (in-hash v)])
       (define sym-k
         (cond
           [(symbol? k) k]
           [(string? k) (string->symbol k)]
           [else (string->symbol (format "~a" k))]))
       (hash-set acc sym-k (normalize-jsexpr val)))]
    [(list? v) (map normalize-jsexpr v)]
    [(symbol? v) (symbol->string v)]
    [(or (string? v) (number? v) (boolean? v) (eq? v 'null)) v]
    [else (format "~a" v)]))

(define (ensure-symbol-hasheq h)
  (if (hash? h)
      (for/fold ([acc (hasheq)])
                ([(k v) (in-hash h)])
        (define sym-k
          (cond
            [(symbol? k) k]
            [(string? k) (string->symbol k)]
            [else (string->symbol (format "~a" k))]))
        (hash-set acc sym-k v))
      (hasheq)))

;; Returns list of (list prop-def col-name sql-type) for a kind,
;; avoiding collisions with base columns and duplicate sanitized column names.
(define (kind-prop-columns spec kind-name)
  (define defs (world-kind-properties spec kind-name))
  (let loop ([ds defs] [seen base-kind-columns] [acc '()])
    (if (null? ds)
        (reverse acc)
        (let* ([pd (car ds)]
               [col (sanitize-sql-ident (symbol->string (prop-def-name pd)) "prop")])
          (if (member col seen)
              (loop (cdr ds) seen acc)
              (let ([sql-type
                     (case (prop-def-type pd)
                       [(text) (if (string=? col "name") "TEXT NOT NULL" "TEXT")]
                       [(number) "REAL"]
                       [(boolean) "INTEGER"]
                       [else "TEXT"])])
                (loop (cdr ds)
                      (cons col seen)
                      (cons (list pd col sql-type) acc))))))))

;; ---------------------------------------------------------------------------
;; Connection, Migration, Save, Load, Reset
;; ---------------------------------------------------------------------------

(define (open-world-db path-or-memory spec)
  (define conn
    (if (or (eq? path-or-memory 'memory)
            (equal? path-or-memory ":memory:"))
        (sqlite3-connect #:database 'memory)
        (sqlite3-connect #:database path-or-memory #:mode 'create)))
  (migrate-world-db! conn spec)
  (define meta-count (query-value conn "SELECT COUNT(*) FROM lsl_meta"))
  (when (= meta-count 0)
    (save-world-state! conn (make-initial-state spec)))
  conn)

(define (drop-all-user-tables! conn)
  (define all-tables
    (query-list conn
                "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'"))
  ;; Drop dependent tables before core tables so foreign keys remain satisfied.
  (for ([tbl (in-list all-tables)])
    (unless (member tbl core-table-names)
      (query-exec conn (string-append "DROP TABLE IF EXISTS " (quote-sql-ident tbl)))))
  (for ([tbl (in-list '("lsl_relations" "lsl_entities" "lsl_meta"))])
    (query-exec conn (string-append "DROP TABLE IF EXISTS " (quote-sql-ident tbl)))))

(define (migrate-world-db! conn spec #:fresh? [fresh? #f])
  (query-exec conn "PRAGMA foreign_keys = ON")
  (when fresh?
    (drop-all-user-tables! conn))
  (query-exec
   conn
   "CREATE TABLE IF NOT EXISTS lsl_meta (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL
    )")
  (query-exec
   conn
   "CREATE TABLE IF NOT EXISTS lsl_entities (
      id TEXT PRIMARY KEY,
      kind TEXT NOT NULL,
      name TEXT NOT NULL,
      room_id TEXT,
      owner_id TEXT,
      description TEXT NOT NULL,
      portable INTEGER NOT NULL,
      props_json TEXT NOT NULL
    )")
  (query-exec
   conn
   "CREATE TABLE IF NOT EXISTS lsl_relations (
      rel_name TEXT NOT NULL,
      from_id TEXT NOT NULL REFERENCES lsl_entities(id) ON DELETE CASCADE,
      to_id TEXT NOT NULL REFERENCES lsl_entities(id) ON DELETE CASCADE,
      PRIMARY KEY (rel_name, from_id, to_id)
    )")
  (for ([kd (in-list (world-kinds-list spec))])
    (define kname (kind-def-name kd))
    (define tbl (kind->sql-table-name kname))
    (define prop-cols (kind-prop-columns spec kname))
    (define base-defs
      (list "id TEXT PRIMARY KEY REFERENCES lsl_entities(id) ON DELETE CASCADE"
            "entity_name TEXT NOT NULL"
            "room_id TEXT"
            "owner_id TEXT"))
    (define prop-defs
      (map (lambda (entry)
             (string-append (quote-sql-ident (cadr entry)) " " (caddr entry)))
           prop-cols))
    (define ddl
      (string-append "CREATE TABLE IF NOT EXISTS "
                     (quote-sql-ident tbl)
                     " ("
                     (str-join (append base-defs prop-defs) ", ")
                     ")"))
    (query-exec conn ddl))
  (for ([rd (in-list (world-relations-list spec))])
    (define tbl (relation->sql-table-name (relation-def-name rd)))
    (define ddl
      (string-append "CREATE TABLE IF NOT EXISTS "
                     (quote-sql-ident tbl)
                     " ("
                     "from_id TEXT NOT NULL REFERENCES lsl_entities(id) ON DELETE CASCADE, "
                     "to_id TEXT NOT NULL REFERENCES lsl_entities(id) ON DELETE CASCADE, "
                     "PRIMARY KEY (from_id, to_id)"
                     ")"))
    (query-exec conn ddl)))

(define (prop->sql-param pd col-name inst)
  (define pname (prop-def-name pd))
  (define ptype (prop-def-type pd))
  (define props (thing-inst-properties inst))
  (define has-prop? (and (hash? props) (hash-has-key? props pname)))
  (define val (if has-prop? (hash-ref props pname) (prop-def-default pd)))
  (case ptype
    [(boolean) (if val 1 0)]
    [(number)
     (cond
       [(number? val) (exact->inexact val)]
       [else sql-null])]
    [(text)
     (cond
       [(string? val)
        (if (and (string=? col-name "name") (string=? val ""))
            (or (thing-inst-name inst) "")
            val)]
       [(not val)
        (if (string=? col-name "name")
            (or (thing-inst-name inst) "")
            sql-null)]
       [else (format "~a" val)])]
    [else
     (if val (format "~a" val) sql-null)]))

(define (save-world-state! conn state)
  (define spec (world-state-spec state))
  (define things (world-things-list state))
  (call-with-transaction
   conn
   (lambda ()
     ;; Clear join tables, per-kind tables, and core tables.
     (for ([rd (in-list (world-relations-list spec))])
       (define tbl (relation->sql-table-name (relation-def-name rd)))
       (query-exec conn (string-append "DELETE FROM " (quote-sql-ident tbl))))
     (for ([kd (in-list (world-kinds-list spec))])
       (define tbl (kind->sql-table-name (kind-def-name kd)))
       (query-exec conn (string-append "DELETE FROM " (quote-sql-ident tbl))))
     (query-exec conn "DELETE FROM lsl_relations")
     (query-exec conn "DELETE FROM lsl_entities")
     (query-exec conn "DELETE FROM lsl_meta")

     ;; Populate lsl_meta.
     (query-exec conn
                 "INSERT INTO lsl_meta (key, value) VALUES (?, ?)"
                 "current_room"
                 (symbol->string (world-state-current-room state)))
     (query-exec conn
                 "INSERT INTO lsl_meta (key, value) VALUES (?, ?)"
                 "next_id"
                 (number->string (world-state-next-id state)))
     (query-exec conn
                 "INSERT INTO lsl_meta (key, value) VALUES (?, ?)"
                 "flags_json"
                 (jsexpr->string (normalize-jsexpr (world-state-flags state))))
     (query-exec conn
                 "INSERT INTO lsl_meta (key, value) VALUES (?, ?)"
                 "log_json"
                 (jsexpr->string (normalize-jsexpr (world-state-log state))))

     ;; Populate lsl_entities.
     (for ([inst (in-list things)])
       (query-exec conn
                   "INSERT INTO lsl_entities (id, kind, name, room_id, owner_id, description, portable, props_json)
                    VALUES (?, ?, ?, ?, ?, ?, ?, ?)"
                   (symbol->string (thing-inst-id inst))
                   (symbol->string (thing-inst-kind inst))
                   (or (thing-inst-name inst) "")
                   (if (thing-inst-room-id inst) (symbol->string (thing-inst-room-id inst)) sql-null)
                   (if (thing-inst-owner-id inst) (symbol->string (thing-inst-owner-id inst)) sql-null)
                   (or (thing-inst-description inst) "")
                   (if (thing-inst-portable? inst) 1 0)
                   (jsexpr->string (normalize-jsexpr (thing-inst-properties inst)))))

     ;; Populate lsl_relations.
     (for ([rel-entry (in-list (hasheq->alist (world-state-relations state)))])
       (define rname-str (symbol->string (car rel-entry)))
       (for ([pair (in-list (cdr rel-entry))])
         (query-exec conn
                     "INSERT OR IGNORE INTO lsl_relations (rel_name, from_id, to_id) VALUES (?, ?, ?)"
                     rname-str
                     (symbol->string (car pair))
                     (symbol->string (cdr pair)))))

     ;; Populate generated per-kind typed tables.
     (for ([kd (in-list (world-kinds-list spec))])
       (define kname (kind-def-name kd))
       (define tbl (kind->sql-table-name kname))
       (define prop-cols (kind-prop-columns spec kname))
       (define col-names
         (append base-kind-columns (map cadr prop-cols)))
       (define placeholders
         (str-join (map (lambda (_) "?") col-names) ", "))
       (define insert-sql
         (string-append "INSERT INTO "
                        (quote-sql-ident tbl)
                        " ("
                        (str-join (map quote-sql-ident col-names) ", ")
                        ") VALUES ("
                        placeholders
                        ")"))
       (for ([inst (in-list things)])
         (when (world-kind-is-a? spec (thing-inst-kind inst) kname)
           (define base-vals
             (list (symbol->string (thing-inst-id inst))
                   (or (thing-inst-name inst) "")
                   (if (thing-inst-room-id inst) (symbol->string (thing-inst-room-id inst)) sql-null)
                   (if (thing-inst-owner-id inst) (symbol->string (thing-inst-owner-id inst)) sql-null)))
           (define prop-vals
             (map (lambda (entry)
                    (prop->sql-param (car entry) (cadr entry) inst))
                  prop-cols))
           (apply query-exec conn insert-sql (append base-vals prop-vals)))))

     ;; Populate generated relation join tables.
     (for ([rd (in-list (world-relations-list spec))])
       (define rname (relation-def-name rd))
       (define tbl (relation->sql-table-name rname))
       (define pairs (hash-ref (world-state-relations state) rname '()))
       (define insert-sql
         (string-append "INSERT OR IGNORE INTO "
                        (quote-sql-ident tbl)
                        " (from_id, to_id) VALUES (?, ?)"))
       (for ([pair (in-list pairs)])
         (query-exec conn
                     insert-sql
                     (symbol->string (car pair))
                     (symbol->string (cdr pair))))))))

(define (sql-nullable-sym v)
  (cond
    [(sql-null? v) #f]
    [(not v) #f]
    [(string? v) (if (string=? v "") #f (string->symbol v))]
    [else #f]))

(define (load-world-state conn spec)
  (define meta-rows (query-rows conn "SELECT key, value FROM lsl_meta"))
  (define meta
    (for/fold ([acc (hash)])
              ([row (in-list meta-rows)])
      (hash-set acc (vector-ref row 0) (vector-ref row 1))))

  (define current-room
    (let ([r (hash-ref meta "current_room" #f)])
      (if (and (string? r) (not (string=? r "")))
          (string->symbol r)
          (world-spec-initial-room spec))))

  (define next-id
    (let ([n (hash-ref meta "next_id" #f)])
      (or (and (string? n) (string->number n)) 1)))

  (define flags
    (let ([fjson (hash-ref meta "flags_json" #f)])
      (if (string? fjson)
          (ensure-symbol-hasheq (string->jsexpr fjson))
          (if (hash? (world-spec-initial-flags spec))
              (world-spec-initial-flags spec)
              (alist->hasheq (world-spec-initial-flags spec))))))

  (define log
    (let ([ljson (hash-ref meta "log_json" #f)])
      (if (string? ljson)
          (let ([parsed (string->jsexpr ljson)])
            (if (list? parsed) parsed '()))
          '())))

  (define entity-rows
    (query-rows
     conn
     "SELECT id, kind, name, room_id, owner_id, description, portable, props_json
      FROM lsl_entities
      ORDER BY rowid ASC"))
  (define things-hash
    (for/fold ([acc (hasheq)])
              ([row (in-list entity-rows)])
      (define id-sym (string->symbol (vector-ref row 0)))
      (define kind-sym (string->symbol (vector-ref row 1)))
      (define name-str (vector-ref row 2))
      (define room-sym (sql-nullable-sym (vector-ref row 3)))
      (define owner-sym (sql-nullable-sym (vector-ref row 4)))
      (define desc-str (vector-ref row 5))
      (define portable? (not (= (vector-ref row 6) 0)))
      (define props-hash (ensure-symbol-hasheq (string->jsexpr (vector-ref row 7))))
      (hash-set acc
                id-sym
                (thing-inst id-sym
                            kind-sym
                            name-str
                            room-sym
                            owner-sym
                            props-hash
                            desc-str
                            portable?))))

  (define initial-rels
    (for/fold ([acc (hasheq)])
              ([rd (in-list (world-relations-list spec))])
      (hash-set acc (relation-def-name rd) '())))
  (define rel-rows
    (query-rows
     conn
     "SELECT rel_name, from_id, to_id
      FROM lsl_relations
      ORDER BY rowid ASC"))
  (define rels-rev
    (for/fold ([acc initial-rels])
              ([row (in-list rel-rows)])
      (define rsym (string->symbol (vector-ref row 0)))
      (define pair (cons (string->symbol (vector-ref row 1))
                         (string->symbol (vector-ref row 2))))
      (hash-set acc rsym (cons pair (hash-ref acc rsym '())))))
  (define rels-hash
    (for/fold ([acc (hasheq)])
              ([(k v) (in-hash rels-rev)])
      (hash-set acc k (reverse v))))

  (world-state spec current-room things-hash rels-hash flags next-id log))

(define (reset-world-state! conn spec)
  (define init-state (make-initial-state spec))
  (save-world-state! conn init-state)
  init-state)
