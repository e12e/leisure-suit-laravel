#lang racket/base

;; Native PostgreSQL adapter mirroring adapters/server/db.rkt (ADR 0037).
;; Side effects and Racket `db` driver usage are isolated here in adapters/.

(require db
         json
         "../../core/world.rkt"
         "../../core/search.rkt"
         "../../core/sql-ddl.rkt")

(provide
 postgres-dsn?
 open-pg-world-db
 migrate-pg-world-db!
 load-pg-world-state
 save-pg-world-state!
 search-pg-world-db)

;; ---------------------------------------------------------------------------
;; DSN Detection & Connection
;; ---------------------------------------------------------------------------

(define (postgres-dsn? v)
  (and (string? v)
       (let ([lower (str-downcase (str-trim v))])
         (or (str-prefix? lower "postgres://")
             (str-prefix? lower "postgresql://")))))

(define (open-pg-world-db dsn spec #:supabase? [supabase? #f])
  (define cfg (parse-postgres-dsn dsn))
  (define user (hash-ref cfg 'user ""))
  (define password (hash-ref cfg 'password ""))
  (define host (hash-ref cfg 'host))
  (define port (hash-ref cfg 'port 5432))
  (define database (hash-ref cfg 'database))
  (define ssl? (hash-ref cfg 'ssl? #f))
  (define conn
    (postgresql-connect
     #:user user
     #:password (if (string=? password "") #f password)
     #:server host
     #:port port
     #:database database
     #:ssl (if ssl? 'yes 'no)))
  (migrate-pg-world-db! conn spec #:supabase? supabase?)
  (define meta-count (query-value conn "SELECT COUNT(*) FROM \"lsl_meta\""))
  (when (= meta-count 0)
    (save-pg-world-state! conn (make-initial-state spec)))
  conn)

;; ---------------------------------------------------------------------------
;; Normalization Helpers (matching adapters/server/db.rkt)
;; ---------------------------------------------------------------------------

(define pg-base-kind-columns
  '("id" "entity_name" "room_id" "owner_id"))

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

(define (sql-nullable-sym v)
  (cond
    [(sql-null? v) #f]
    [(not v) #f]
    [(string? v) (if (string=? v "") #f (string->symbol v))]
    [else #f]))

(define (pg-prop->sql-param pd col-name inst)
  (define pname (prop-def-name pd))
  (define base (prop-base-type (prop-def-type pd)))
  (define props (thing-inst-properties inst))
  (define has-prop? (and (hash? props) (hash-has-key? props pname)))
  (define val (if has-prop? (hash-ref props pname) (prop-def-default pd)))
  (case base
    [(boolean) (if val #t #f)]
    [(number)
     (if (number? val)
         (exact->inexact val)
         sql-null)]
    [else
     (cond
       [(string? val)
        (if (and (string=? col-name "name") (string=? val ""))
            (or (thing-inst-name inst) "")
            val)]
       [(not val)
        (if (string=? col-name "name")
            (or (thing-inst-name inst) "")
            sql-null)]
       [else (format "~a" val)])]))

(define (pg-placeholders count [start 1])
  (str-join
   (for/list ([i (in-range start (+ start count))])
     (string-append "$" (number->string i)))
   ", "))

;; ---------------------------------------------------------------------------
;; Migration, Save, Load
;; ---------------------------------------------------------------------------

(define (duplicate-policy-error? e)
  (and (exn:fail:sql? e)
       (equal? (exn:fail:sql-sqlstate e) "42710")))

(define (migrate-pg-world-db! conn spec #:supabase? [supabase? #f])
  (define stmts (pg-ddl-statements spec #:supabase? supabase?))
  (for ([stmt (in-list stmts)])
    (if (and supabase? (str-contains? stmt "CREATE POLICY "))
        (with-handlers ([duplicate-policy-error? (lambda (_e) (void))])
          (query-exec conn stmt))
        (query-exec conn stmt))))

(define (save-pg-world-state! conn state)
  (define spec (world-state-spec state))
  (define things (world-things-list state))
  (call-with-transaction
   conn
   (lambda ()
     ;; Clear dependent join tables, per-kind tables, and core tables.
     (for ([rd (in-list (world-relations-list spec))])
       (define tbl (pg-relation->table-name (relation-def-name rd)))
       (query-exec conn (string-append "DELETE FROM " (pg-quote-ident tbl))))
     (for ([kd (in-list (world-kinds-list spec))])
       (define tbl (pg-kind->table-name (kind-def-name kd)))
       (query-exec conn (string-append "DELETE FROM " (pg-quote-ident tbl))))
     (query-exec conn "DELETE FROM \"lsl_relations\"")
     (query-exec conn "DELETE FROM \"lsl_entities\"")
     (query-exec conn "DELETE FROM \"lsl_meta\"")

     ;; Populate lsl_meta.
     (query-exec conn
                 "INSERT INTO \"lsl_meta\" (\"key\", \"value\") VALUES ($1, $2)"
                 "current_room"
                 (symbol->string (world-state-current-room state)))
     (query-exec conn
                 "INSERT INTO \"lsl_meta\" (\"key\", \"value\") VALUES ($1, $2)"
                 "next_id"
                 (number->string (world-state-next-id state)))
     (query-exec conn
                 "INSERT INTO \"lsl_meta\" (\"key\", \"value\") VALUES ($1, $2)"
                 "flags_json"
                 (jsexpr->string (normalize-jsexpr (world-state-flags state))))
     (query-exec conn
                 "INSERT INTO \"lsl_meta\" (\"key\", \"value\") VALUES ($1, $2)"
                 "log_json"
                 (jsexpr->string (normalize-jsexpr (world-state-log state))))

     ;; Populate lsl_entities.
     (for ([inst (in-list things)])
       (query-exec conn
                   "INSERT INTO \"lsl_entities\" (\"id\", \"kind\", \"name\", \"room_id\", \"owner_id\", \"description\", \"portable\", \"props_json\")
                    VALUES ($1, $2, $3, $4, $5, $6, $7, $8::jsonb)"
                   (symbol->string (thing-inst-id inst))
                   (symbol->string (thing-inst-kind inst))
                   (or (thing-inst-name inst) "")
                   (if (thing-inst-room-id inst) (symbol->string (thing-inst-room-id inst)) sql-null)
                   (if (thing-inst-owner-id inst) (symbol->string (thing-inst-owner-id inst)) sql-null)
                   (or (thing-inst-description inst) "")
                   (if (thing-inst-portable? inst) #t #f)
                   (jsexpr->string (normalize-jsexpr (thing-inst-properties inst)))))

     ;; Populate lsl_relations.
     (for ([rel-entry (in-list (hasheq->alist (world-state-relations state)))])
       (define rname-str (symbol->string (car rel-entry)))
       (for ([pair (in-list (cdr rel-entry))])
         (query-exec conn
                     "INSERT INTO \"lsl_relations\" (\"rel_name\", \"from_id\", \"to_id\")
                      VALUES ($1, $2, $3)
                      ON CONFLICT (\"rel_name\", \"from_id\", \"to_id\") DO NOTHING"
                     rname-str
                     (symbol->string (car pair))
                     (symbol->string (cdr pair)))))

     ;; Populate generated per-kind typed tables.
     (for ([kd (in-list (world-kinds-list spec))])
       (define kname (kind-def-name kd))
       (define tbl (pg-kind->table-name kname))
       (define prop-cols (pg-kind-prop-columns spec kname))
       (define col-names (append pg-base-kind-columns (map cadr prop-cols)))
       (define insert-sql
         (string-append "INSERT INTO "
                        (pg-quote-ident tbl)
                        " ("
                        (str-join (map pg-quote-ident col-names) ", ")
                        ") VALUES ("
                        (pg-placeholders (length col-names))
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
                    (pg-prop->sql-param (car entry) (cadr entry) inst))
                  prop-cols))
           (apply query-exec conn insert-sql (append base-vals prop-vals)))))

     ;; Populate generated relation join tables.
     (for ([rd (in-list (world-relations-list spec))])
       (define rname (relation-def-name rd))
       (define tbl (pg-relation->table-name rname))
       (define pairs (hash-ref (world-state-relations state) rname '()))
       (define insert-sql
         (string-append "INSERT INTO "
                        (pg-quote-ident tbl)
                        " (\"from_id\", \"to_id\") VALUES ($1, $2) "
                        "ON CONFLICT (\"from_id\", \"to_id\") DO NOTHING"))
       (for ([pair (in-list pairs)])
         (query-exec conn
                     insert-sql
                     (symbol->string (car pair))
                     (symbol->string (cdr pair))))))))

(define (load-pg-world-state conn spec)
  (define meta-rows (query-rows conn "SELECT \"key\", \"value\" FROM \"lsl_meta\""))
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
     "SELECT \"id\", \"kind\", \"name\", \"room_id\", \"owner_id\", \"description\", \"portable\", \"props_json\"::text
      FROM \"lsl_entities\"
      ORDER BY \"id\" ASC"))
  (define things-hash
    (for/fold ([acc (hasheq)])
              ([row (in-list entity-rows)])
      (define id-sym (string->symbol (vector-ref row 0)))
      (define kind-sym (string->symbol (vector-ref row 1)))
      (define name-str (vector-ref row 2))
      (define room-sym (sql-nullable-sym (vector-ref row 3)))
      (define owner-sym (sql-nullable-sym (vector-ref row 4)))
      (define desc-str (vector-ref row 5))
      (define portable-raw (vector-ref row 6))
      (define portable? (if (boolean? portable-raw) portable-raw (not (equal? portable-raw 0))))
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
     "SELECT \"rel_name\", \"from_id\", \"to_id\"
      FROM \"lsl_relations\"
      ORDER BY \"rel_name\" ASC, \"from_id\" ASC, \"to_id\" ASC"))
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

;; ---------------------------------------------------------------------------
;; Full-Text Search (PostgreSQL tsvector + plainto_tsquery + GIN index)
;; ---------------------------------------------------------------------------

(define (resolve-search-spec spec-or-state)
  (cond
    [(world-spec? spec-or-state) spec-or-state]
    [(world-state? spec-or-state) (world-state-spec spec-or-state)]
    [else
     (raise-argument-error 'search-pg-world-db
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

(define (non-blank-str v)
  (and (string? v)
       (not (sql-null? v))
       (> (string-length (str-trim v)) 0)
       v))

(define (resolve-pg-display-title props fallback-name fallback-id)
  (define h (if (hash? props) props (hasheq)))
  (or (non-blank-str (hash-ref h 'title #f))
      (non-blank-str (hash-ref h 'role #f))
      (non-blank-str (hash-ref h 'name #f))
      (non-blank-str fallback-name)
      (non-blank-str fallback-id)
      ""))

(define (search-pg-world-db conn spec-or-state query-string [kind-filter #f])
  (define spec (resolve-search-spec spec-or-state))
  (define raw-q
    (cond
      [(string? query-string) query-string]
      [query-string (format "~a" query-string)]
      [else ""]))
  (define trimmed-q (str-trim raw-q))
  (cond
    [(string=? trimmed-q "") '()]
    [else
     (define matching-kinds (resolve-matching-kinds spec kind-filter))
     (cond
       [(and matching-kinds (null? matching-kinds)) '()]
       [else
        (define kind-clause
          (if matching-kinds
              (string-append " AND \"kind\" IN ("
                             (pg-placeholders (length matching-kinds) 2)
                             ")")
              ""))
        (define sql
          (string-append
           "SELECT \"id\", \"kind\", \"name\", \"room_id\", "
           "ts_rank(\"search_tsv\", plainto_tsquery('english', $1)) AS rank_score, "
           "ts_headline('english', coalesce(NULLIF(\"description\", ''), \"name\"), "
           "plainto_tsquery('english', $1), 'MaxWords=16, MinWords=6, ShortWord=2') AS snip, "
           "\"props_json\"::text "
           "FROM \"lsl_entities\" "
           "WHERE \"search_tsv\" @@ plainto_tsquery('english', $1)"
           kind-clause
           " ORDER BY rank_score DESC, \"id\" ASC"))
        (define rows (apply query-rows conn sql (cons trimmed-q (or matching-kinds '()))))
        (for/list ([row (in-list rows)])
          (define eid-str (vector-ref row 0))
          (define kind-str (vector-ref row 1))
          (define name-str (vector-ref row 2))
          (define room-sym (sql-nullable-sym (vector-ref row 3)))
          (define rank-raw (vector-ref row 4))
          (define snip-raw (vector-ref row 5))
          (define props-raw (vector-ref row 6))
          (define props-hash
            (if (and (string? props-raw) (not (sql-null? props-raw)))
                (with-handlers ([exn:fail? (lambda (_e) (hasheq))])
                  (ensure-symbol-hasheq (string->jsexpr props-raw)))
                (hasheq)))
          (define title (resolve-pg-display-title props-hash name-str eid-str))
          (define score (if (number? rank-raw) (exact->inexact rank-raw) 0.0))
          (define snippet (or (non-blank-str snip-raw) title))
          (search-hit (string->symbol eid-str)
                      (string->symbol kind-str)
                      title
                      room-sym
                      score
                      snippet))])]))
