#lang racket/base

(require db
         json
         racket/string
         "../../core/world.rkt"
         "../../core/search.rkt")

(provide
 open-world-db
 migrate-world-db!
 load-world-state
 save-world-state!
 reset-world-state!
 kind->sql-table-name
 relation->sql-table-name
 fts5-available?
 search-world-db)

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
  '("lsl_meta" "lsl_entities" "lsl_relations" "lsl_search_fts"))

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

(define (fts5-available? conn)
  (> (query-value
      conn
      "SELECT COUNT(*) FROM sqlite_master WHERE type = 'table' AND name = 'lsl_search_fts'")
     0))

(define fts-preferred-prop-keys
  '(body summary headline skills bio role company code title name))

(define (fts-prop-val->text v)
  (cond
    [(string? v) v]
    [(number? v) (number->string v)]
    [(boolean? v) (if v "true" "false")]
    [(symbol? v) (symbol->string v)]
    [(list? v) (str-join (map fts-prop-val->text v) " ")]
    [(not v) ""]
    [else (format "~a" v)]))

(define (format-props-for-fts props)
  (define h (if (hash? props) props (hasheq)))
  (define sorted
    (sort (hasheq->alist h)
          string<=?
          #:key (lambda (p) (symbol->string (car p)))))
  (define ordered-keys
    (for/list ([k (in-list fts-preferred-prop-keys)]
               #:when (hash-has-key? h k))
      k))
  (define remaining-pairs
    (for/list ([p (in-list sorted)]
               #:unless (memq (car p) fts-preferred-prop-keys))
      p))
  (define ordered-texts
    (for/fold ([acc '()])
              ([k (in-list ordered-keys)])
      (define txt (str-trim (fts-prop-val->text (hash-ref h k ""))))
      (if (string=? txt "") acc (cons txt acc))))
  (define rest-texts
    (for/fold ([acc '()])
              ([p (in-list remaining-pairs)])
      (define txt (str-trim (fts-prop-val->text (cdr p))))
      (if (string=? txt "") acc (cons txt acc))))
  (append (reverse ordered-texts) (reverse rest-texts)))

(define (non-blank-title-str v)
  (and (string? v)
       (let ([t (str-trim v)])
         (and (> (string-length t) 0) v))))

(define (resolve-display-title props fallback-name [fallback-id ""])
  (define h (if (hash? props) props (hasheq)))
  (or (non-blank-title-str (hash-ref h 'title #f))
      (non-blank-title-str (hash-ref h 'role #f))
      (non-blank-title-str (hash-ref h 'name #f))
      (non-blank-title-str fallback-name)
      (non-blank-title-str fallback-id)
      ""))

(define (thing-display-title inst)
  (resolve-display-title (thing-inst-properties inst)
                         (thing-inst-name inst)
                         (symbol->string (thing-inst-id inst))))

(define (thing-room-metadata spec rid)
  (if rid
      (let ([r (world-room spec rid)])
        (if r
            (string-append (symbol->string rid) " "
                           (room-def-name r) " "
                           (room-def-route r))
            (symbol->string rid)))
      "inventory"))

(define (thing-fts-body spec inst)
  (define name-str (or (thing-inst-name inst) ""))
  (define room-meta (thing-room-metadata spec (thing-inst-room-id inst)))
  (define desc-str (or (thing-inst-description inst) ""))
  (define props-str (str-join (format-props-for-fts (thing-inst-properties inst)) " "))
  (define non-empty
    (for/list ([part (in-list (list name-str room-meta desc-str props-str))]
               #:when (not (string=? (str-trim part) "")))
      part))
  (str-join non-empty " "))

(define (sync-fts-index! conn state)
  (define spec (world-state-spec state))
  (define things (world-things-list state))
  (query-exec conn "DELETE FROM lsl_search_fts")
  (for ([inst (in-list things)])
    (define eid (symbol->string (thing-inst-id inst)))
    (define kstr (symbol->string (thing-inst-kind inst)))
    (define title (thing-display-title inst))
    (define rid (thing-inst-room-id inst))
    (define rid-str (if rid (symbol->string rid) ""))
    (define body (thing-fts-body spec inst))
    (query-exec conn
                "INSERT INTO lsl_search_fts (entity_id, kind, name, room_id, body) VALUES (?, ?, ?, ?, ?)"
                eid
                kstr
                title
                rid-str
                body)))

(define (drop-all-user-tables! conn)
  ;; Drop FTS5 virtual table first so SQLite removes shadow tables (lsl_search_fts_*)
  ;; before scanning sqlite_master; dropping shadow tables directly raises error 1.
  (query-exec conn "DROP TABLE IF EXISTS \"lsl_search_fts\"")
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
    (query-exec conn ddl))
  (with-handlers ([exn:fail? (lambda (_e) #f)])
    (query-exec
     conn
     "CREATE VIRTUAL TABLE IF NOT EXISTS lsl_search_fts USING fts5(entity_id, kind, name, room_id, body, tokenize='unicode61')"))
  (when (fts5-available? conn)
    (define fts-count (query-value conn "SELECT COUNT(*) FROM lsl_search_fts"))
    (define ent-count (query-value conn "SELECT COUNT(*) FROM lsl_entities"))
    (when (and (= fts-count 0) (> ent-count 0))
      (define existing-state (load-world-state conn spec))
      (call-with-transaction
       conn
       (lambda ()
         (sync-fts-index! conn existing-state))))))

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
                     (symbol->string (cdr pair)))))

     ;; Atomically refresh FTS5 index when available.
     (when (fts5-available? conn)
       (sync-fts-index! conn state)))))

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

;; ---------------------------------------------------------------------------
;; Full-Text Search (SQLite FTS5 + LIKE Fallback)
;; ---------------------------------------------------------------------------

(define (resolve-search-spec spec-or-state)
  (cond
    [(world-spec? spec-or-state) spec-or-state]
    [(world-state? spec-or-state) (world-state-spec spec-or-state)]
    [else
     (raise-argument-error 'search-world-db
                           "(or/c world-spec? world-state?)"
                           spec-or-state)]))

(define (as-kind-filter-sym v)
  (cond
    [(not v) #f]
    [(symbol? v) v]
    [(string? v)
     (let ([t (str-trim v)])
       (if (string=? t "") #f (normalize-id t)))]
    [else #f]))

(define (resolve-matching-kinds spec kind-filter)
  (define filter-sym (as-kind-filter-sym kind-filter))
  (if (not filter-sym)
      #f
      (let ([target (if (world-kind-def spec filter-sym)
                        filter-sym
                        (singularize-kind-token filter-sym))])
        (for/list ([kd (in-list (world-kinds-list spec))]
                   #:when (world-kind-is-a? spec (kind-def-name kd) target))
          (symbol->string (kind-def-name kd))))))

(define (escape-fts5-token tok)
  (define no-nul
    (list->string
     (for/list ([c (in-string tok)] #:unless (char=? c #\nul))
       c)))
  (define escaped (string-replace no-nul "\"" "\"\""))
  (string-append "\"" escaped "\"*"))

(define (escape-like-pattern term-lower)
  (define escaped
    (list->string
     (apply append
            (for/list ([c (in-string term-lower)])
              (if (or (char=? c #\\) (char=? c #\%) (char=? c #\_))
                  (list #\\ c)
                  (list c))))))
  (string-append "%" escaped "%"))

(define (count-term-matches text-lower terms)
  (for/sum ([t (in-list terms)])
    (if (str-contains? text-lower t) 1 0)))

(define (find-ci-index haystack needle)
  (define h-lower (str-downcase haystack))
  (define n-lower (str-downcase needle))
  (define hlen (string-length h-lower))
  (define nlen (string-length n-lower))
  (cond
    [(or (= nlen 0) (> nlen hlen)) #f]
    [else
     (let loop ([i 0])
       (cond
         [(> (+ i nlen) hlen) #f]
         [(string=? (substring h-lower i (+ i nlen)) n-lower) i]
         [else (loop (+ i 1))]))]))

(define (like-build-snippet prop-texts desc-text title room-text query-lower terms)
  (define src
    (or (for/first ([p (in-list prop-texts)]
                    #:when (str-contains? (str-downcase p) query-lower))
          p)
        (for/first ([p (in-list prop-texts)]
                    #:when (> (count-term-matches (str-downcase p) terms) 0))
          p)
        (and (not (string=? (str-trim desc-text) ""))
             (> (count-term-matches (str-downcase desc-text) terms) 0)
             desc-text)
        (and (> (count-term-matches (str-downcase title) terms) 0)
             title)
        (and (> (count-term-matches (str-downcase room-text) terms) 0)
             room-text)
        (and (not (string=? (str-trim desc-text) "")) desc-text)
        title))
  (define text (str-trim (or src "")))
  (define len (string-length text))
  (cond
    [(= len 0) ""]
    [else
     (define idx
       (or (find-ci-index text query-lower)
           (for/fold ([best #f])
                     ([t (in-list terms)])
             (define pos (find-ci-index text t))
             (if (and pos (or (not best) (< pos best))) pos best))))
     (if (not idx)
         (if (> len 80)
             (string-append (substring text 0 77) "...")
             text)
         (let* ([match-len (if (find-ci-index text query-lower)
                               (string-length query-lower)
                               (or (for/first ([t (in-list terms)]
                                               #:when (equal? (find-ci-index text t) idx))
                                     (string-length t))
                                   1))]
                [start (min (max 0 (- idx 24)) len)]
                [end (max start (min (+ idx match-len 40) len))]
                [slice (substring text start end)])
           (string-append (if (> start 0) "..." "")
                          slice
                          (if (< end len) "..." ""))))]))

(define (search-world-db-fts5 conn matching-kinds terms)
  (define fts-query (str-join (map escape-fts5-token terms) " "))
  (define kind-clause
    (if matching-kinds
        (string-append " AND lsl_search_fts.kind IN ("
                       (str-join (map (lambda (_) "?") matching-kinds) ", ")
                       ")")
        ""))
  (define sql
    (string-append
     "SELECT lsl_search_fts.entity_id, lsl_search_fts.kind, lsl_search_fts.name, "
     "lsl_search_fts.room_id, "
     "bm25(lsl_search_fts, 4.0, 3.0, 5.0, 2.5, 2.0) AS r, "
     "snippet(lsl_search_fts, 4, '', '', '...', 12) AS snip, "
     "e.name, e.props_json "
     "FROM lsl_search_fts "
     "LEFT JOIN lsl_entities e ON e.id = lsl_search_fts.entity_id "
     "WHERE lsl_search_fts MATCH ?"
     kind-clause
     " ORDER BY r ASC, lsl_search_fts.entity_id ASC"))
  (define rows (apply query-rows conn sql (cons fts-query (or matching-kinds '()))))
  (for/list ([row (in-list rows)])
    (define eid-str (vector-ref row 0))
    (define kind-str (vector-ref row 1))
    (define fts-name-str (vector-ref row 2))
    (define rid-raw (vector-ref row 3))
    (define bm25-raw (vector-ref row 4))
    (define snip-raw (vector-ref row 5))
    (define ent-name-raw (vector-ref row 6))
    (define ent-props-raw (vector-ref row 7))
    (define title-str
      (if (and (string? ent-props-raw) (not (sql-null? ent-props-raw)))
          (let ([props-hash
                 (with-handlers ([exn:fail? (lambda (_e) (hasheq))])
                   (ensure-symbol-hasheq (string->jsexpr ent-props-raw)))])
            (resolve-display-title props-hash
                                   (if (string? ent-name-raw) ent-name-raw fts-name-str)
                                   eid-str))
          fts-name-str))
    (define room-sym (sql-nullable-sym rid-raw))
    (define score
      (let ([flipped (if (number? bm25-raw) (- bm25-raw) 0.0)])
        (if (> flipped 0.0) (exact->inexact flipped) 0.0001)))
    (define snippet
      (if (and (string? snip-raw) (not (string=? (str-trim snip-raw) "")))
          snip-raw
          title-str))
    (search-hit (string->symbol eid-str)
                (string->symbol kind-str)
                title-str
                room-sym
                score
                snippet)))

(define (search-world-db-like conn spec matching-kinds query-lower terms-lower)
  (define bounded-terms
    (if (> (length terms-lower) 16)
        (for/list ([_ (in-range 16)] [t (in-list terms-lower)]) t)
        terms-lower))
  (define-values (where-parts params-rev)
    (let ([init-parts
           (if matching-kinds
               (list (string-append "kind IN ("
                                    (str-join (map (lambda (_) "?") matching-kinds) ", ")
                                    ")"))
               '())]
          [init-params (if matching-kinds (reverse matching-kinds) '())])
      (for/fold ([parts init-parts]
                 [params init-params])
                ([term (in-list bounded-terms)])
        (define pat (escape-like-pattern term))
        (define matching-room-ids
          (for/list ([rdef (in-list (world-rooms-list spec))]
                     #:when (or (str-contains? (str-downcase (symbol->string (room-def-id rdef))) term)
                                (str-contains? (str-downcase (room-def-name rdef)) term)
                                (str-contains? (str-downcase (room-def-route rdef)) term)))
            (symbol->string (room-def-id rdef))))
        (define room-clause
          (if (null? matching-room-ids)
              ""
              (string-append " OR room_id IN ("
                             (str-join (map (lambda (_) "?") matching-room-ids) ", ")
                             ")")))
        (define term-clause
          (string-append
           "(LOWER(id) LIKE ? ESCAPE '\\' OR "
           "LOWER(kind) LIKE ? ESCAPE '\\' OR "
           "LOWER(name) LIKE ? ESCAPE '\\' OR "
           "LOWER(COALESCE(room_id, 'inventory')) LIKE ? ESCAPE '\\' OR "
           "LOWER(description) LIKE ? ESCAPE '\\' OR "
           "LOWER(props_json) LIKE ? ESCAPE '\\'"
           room-clause
           ")"))
        (define next-params
          (append (reverse matching-room-ids)
                  (list pat pat pat pat pat pat)
                  params))
        (values (cons term-clause parts) next-params))))
  (define sql
    (string-append
     "SELECT id, kind, name, room_id, description, props_json "
     "FROM lsl_entities WHERE "
     (str-join (reverse where-parts) " AND ")
     " ORDER BY id ASC"))
  (define rows (apply query-rows conn sql (reverse params-rev)))
  (define multi-term? (> (length terms-lower) 1))
  (define hits
    (for/fold ([acc '()])
              ([row (in-list rows)])
      (define id-str (vector-ref row 0))
      (define kind-str (vector-ref row 1))
      (define name-str (vector-ref row 2))
      (define rid-sym (sql-nullable-sym (vector-ref row 3)))
      (define desc-str (vector-ref row 4))
      (define props-hash (ensure-symbol-hasheq (string->jsexpr (vector-ref row 5))))
      (define title (resolve-display-title props-hash name-str id-str))
      (define room-text (thing-room-metadata spec rid-sym))
      (define prop-texts (format-props-for-fts props-hash))
      (define props-text (str-join prop-texts " "))
      (define title-lower (str-downcase title))
      (define name-lower (str-downcase name-str))
      (define id-lower (str-downcase id-str))
      (define kind-lower (str-downcase kind-str))
      (define room-lower (str-downcase room-text))
      (define desc-lower (str-downcase desc-str))
      (define props-lower (str-downcase props-text))
      (define searchable-fields
        (list title-lower name-lower id-lower kind-lower room-lower desc-lower props-lower))
      (define all-terms-match?
        (for/and ([term (in-list terms-lower)])
          (for/or ([field (in-list searchable-fields)])
            (str-contains? field term))))
      (if (not all-terms-match?)
          acc
          (let ()
            (define score
              (+ (if (string=? title-lower query-lower) 10.0 0.0)
                 (if (and multi-term? (str-contains? title-lower query-lower)) 4.0 0.0)
                 (* 5.0 (count-term-matches title-lower terms-lower))
                 (if (string=? id-lower query-lower) 6.0 0.0)
                 (* 4.0 (count-term-matches id-lower terms-lower))
                 (* 3.0 (count-term-matches kind-lower terms-lower))
                 (* 2.5 (count-term-matches room-lower terms-lower))
                 (if (and multi-term? (str-contains? props-lower query-lower)) 2.5 0.0)
                 (* 2.0 (count-term-matches props-lower terms-lower))
                 (if (and multi-term? (str-contains? desc-lower query-lower)) 2.0 0.0)
                 (* 1.5 (count-term-matches desc-lower terms-lower))
                 0.5))
            (define snippet
              (like-build-snippet prop-texts desc-str title room-text query-lower terms-lower))
            (cons (search-hit (string->symbol id-str)
                              (string->symbol kind-str)
                              title
                              rid-sym
                              (exact->inexact score)
                              snippet)
                  acc)))))
  (sort hits
        (lambda (a b)
          (if (= (search-hit-score a) (search-hit-score b))
              (string<=? (symbol->string (search-hit-id a))
                         (symbol->string (search-hit-id b)))
              (> (search-hit-score a) (search-hit-score b))))))

(define (search-world-db conn spec-or-state query-string [kind-filter #f] #:force-like? [force-like? #f])
  (define spec (resolve-search-spec spec-or-state))
  (define raw-q
    (cond
      [(string? query-string) query-string]
      [query-string (format "~a" query-string)]
      [else ""]))
  (define trimmed-q (str-trim raw-q))
  (define terms (str-split-ws trimmed-q))
  (cond
    [(or (string=? trimmed-q "") (null? terms)) '()]
    [else
     (define matching-kinds (resolve-matching-kinds spec kind-filter))
     (cond
       [(and matching-kinds (null? matching-kinds)) '()]
       [(and (not force-like?) (fts5-available? conn))
        (with-handlers ([exn:fail?
                         (lambda (_e)
                           (define q-lower (str-downcase trimmed-q))
                           (search-world-db-like conn spec matching-kinds q-lower (map str-downcase terms)))])
          (search-world-db-fts5 conn matching-kinds terms))]
       [else
        (define q-lower (str-downcase trimmed-q))
        (search-world-db-like conn spec matching-kinds q-lower (map str-downcase terms))])]))
