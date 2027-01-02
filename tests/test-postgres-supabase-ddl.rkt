#lang racket/base

(require rackunit
         "../core/world.rkt"
         "../core/sql-ddl.rkt"
         "../adapters/server/pg-db.rkt")

(define (str-has? haystack needle)
  (str-contains? haystack needle))

(define (make-blog-spec)
  (define content-kd
    (kind-def 'content #f
              (list (prop-def 'title 'required-text "")
                    (prop-def 'slug 'required-unique-slug "")
                    (prop-def 'body 'markdown ""))))
  (define post-kd
    (kind-def 'Post 'content
              (list (prop-def 'published 'boolean #f)
                    (prop-def 'views 'number 0)
                    (prop-def 'published-at 'date ""))))
  (define tech-post-kd
    (kind-def 'TechnicalPost 'Post
              (list (prop-def 'repo-url 'url "")
                    (prop-def 'issue-num 'unique-number 0)
                    (prop-def 'group 'text ""))))
  (define talk-note-kd
    (kind-def 'TalkNote 'content
              (list (prop-def 'target-slug 'text "")
                    (prop-def 'created-at 'text ""))))
  (define group-kd
    (kind-def 'group #f
              (list (prop-def 'name 'text ""))))
  (define discuss-rel
    (relation-def 'discusses 'TalkNote 'Post 'many-to-one))
  (define tag-rel
    (relation-def 'tagged-with 'Post 'group 'many-to-many))
  (define lobby
    (room-def 'lobby "Lobby" "/lobby" "Public lobby." "lobby.svg" (hasheq) (hasheq)))
  (define ops
    (room-def 'ops "Ops Room" "/ops/runbooks" "Internal ops." "ops.svg" (hasheq) (hasheq)))
  (define runbooks
    (room-def 'runbooks "Runbooks" "/runbooks" "Runbook library." "rb.svg" (hasheq) (hasheq)))
  (define policies
    (list
     (allow-policy-def 'look '(kind Post) "Public posts" '(anyone) #f)
     (allow-policy-def 'create '(kind TalkNote) "Auth talk notes" '(authenticated) #f)
     (allow-policy-def 'update '(kind Post) "Owner edit post" '(owner) #f)
     (allow-policy-def 'update '(kind TechnicalPost) "Editor ops posts" '(editors) '(route "/ops/*"))
     (allow-policy-def 'delete '(kind Post) "Admin room delete" '(admin) '(room runbooks))))
  (world-spec "Test Blog World"
              "A minimal blog with RLS."
              (list content-kd post-kd tech-post-kd talk-note-kd group-kd)
              (list discuss-rel tag-rel)
              (list lobby ops runbooks)
              '()
              '()
              'lobby
              (hasheq)
              "" "adventure" "room" "sci" "" "" '() '() "" "" "hybrid" ""
              (hasheq) (hasheq) '() '() policies))

;; ---------------------------------------------------------------------------
;; 1. DSN Parsing
;; ---------------------------------------------------------------------------

(test-case "parse-postgres-dsn parses postgres:// and postgresql:// URLs"
  (define d1 (parse-postgres-dsn "postgres://alice:s3cr3t@db.example.com:6543/mydb?sslmode=require"))
  (check-equal? (hash-ref d1 'user) "alice")
  (check-equal? (hash-ref d1 'password) "s3cr3t")
  (check-equal? (hash-ref d1 'host) "db.example.com")
  (check-equal? (hash-ref d1 'port) 6543)
  (check-equal? (hash-ref d1 'database) "mydb")
  (check-true (hash-ref d1 'ssl?))

  (define d2 (parse-postgres-dsn "postgresql://bob@localhost/app_db"))
  (check-equal? (hash-ref d2 'user) "bob")
  (check-equal? (hash-ref d2 'password) "")
  (check-equal? (hash-ref d2 'host) "localhost")
  (check-equal? (hash-ref d2 'port) 5432)
  (check-equal? (hash-ref d2 'database) "app_db")
  (check-false (hash-ref d2 'ssl?))

  (define d3 (parse-postgres-dsn "postgres://u%201:p%40ss%3Aword@[::1]:5433/my%2Ddb?sslmode=disable"))
  (check-equal? (hash-ref d3 'user) "u 1")
  (check-equal? (hash-ref d3 'password) "p@ss:word")
  (check-equal? (hash-ref d3 'host) "::1")
  (check-equal? (hash-ref d3 'port) 5433)
  (check-equal? (hash-ref d3 'database) "my-db")
  (check-false (hash-ref d3 'ssl?))

  (define d4 (parse-postgres-dsn "POSTGRESQL://svc:tok@pg.internal/lsl?sslmode=verify-full"))
  (check-equal? (hash-ref d4 'port) 5432)
  (check-true (hash-ref d4 'ssl?))

  ;; postgres-dsn? predicate from pg-db adapter
  (check-true (postgres-dsn? "postgres://localhost/test"))
  (check-true (postgres-dsn? "postgresql://localhost/test"))
  (check-false (postgres-dsn? ":memory:"))
  (check-false (postgres-dsn? "world.db"))
  (check-false (postgres-dsn? 'memory)))

(test-case "parse-postgres-dsn rejects invalid schemes, missing host/db, bad port, NUL"
  (check-exn exn:fail? (lambda () (parse-postgres-dsn "mysql://u:p@host/db")))
  (check-exn exn:fail? (lambda () (parse-postgres-dsn "sqlite:///tmp/a.db")))
  (check-exn exn:fail? (lambda () (parse-postgres-dsn "http://localhost:5432/db")))
  (check-exn exn:fail? (lambda () (parse-postgres-dsn "postgres://")))
  (check-exn exn:fail? (lambda () (parse-postgres-dsn "postgres:///onlydb")))
  (check-exn exn:fail? (lambda () (parse-postgres-dsn "postgres://u:p@localhost/")))
  (check-exn exn:fail? (lambda () (parse-postgres-dsn "postgres://u:p@localhost")))
  (check-exn exn:fail? (lambda () (parse-postgres-dsn "postgres://u:p@localhost:99999/db")))
  (check-exn exn:fail? (lambda () (parse-postgres-dsn "postgres://u:p@localhost:abc/db")))
  (check-exn exn:fail? (lambda () (parse-postgres-dsn "postgres://u:p@localhost/db%00evil")))
  (check-exn exn:fail? (lambda () (parse-postgres-dsn "postgres://u:p@localhost/db?sslmode=bogus")))
  (check-exn exn:fail? (lambda () (parse-postgres-dsn "postgres://u:p@localhost/a/b"))))

;; ---------------------------------------------------------------------------
;; 2. PostgreSQL DDL Generation
;; ---------------------------------------------------------------------------

(test-case "world-spec->postgres-ddl emits core tables, inherited kinds, unique indexes, tsvector+GIN, relations, lsl_tickets"
  (define spec (make-blog-spec))
  (define ddl (world-spec->postgres-ddl spec))
  (define ddl2 (world-spec->postgres-ddl spec))
  ;; Deterministic output
  (check-equal? ddl ddl2)

  ;; Core tables
  (check-true (str-has? ddl "CREATE TABLE IF NOT EXISTS \"lsl_meta\""))
  (check-true (str-has? ddl "CREATE TABLE IF NOT EXISTS \"lsl_entities\""))
  (check-true (str-has? ddl "CREATE TABLE IF NOT EXISTS \"lsl_relations\""))
  (check-true (str-has? ddl "CREATE TABLE IF NOT EXISTS \"lsl_revisions\""))
  (check-true (str-has? ddl "CREATE TABLE IF NOT EXISTS \"lsl_tickets\""))

  ;; Seaside halted-session ticket columns
  (for ([col '("ticket_id" "site_id" "session_id" "route" "action_tuple"
               "state_snapshot" "rule_trace" "error_message" "status" "created_at")])
    (check-true (str-has? ddl (string-append "\"" col "\""))
                (format "missing lsl_tickets column ~a" col)))

  ;; Inherited kind TechnicalPost -> Post -> content
  (check-true (str-has? ddl "CREATE TABLE IF NOT EXISTS \"technicalposts\""))
  (check-true (str-has? ddl "\"title\" TEXT"))
  (check-true (str-has? ddl "\"slug\" TEXT"))
  (check-true (str-has? ddl "\"published\" BOOLEAN"))
  (check-true (str-has? ddl "\"views\" DOUBLE PRECISION"))
  (check-true (str-has? ddl "\"repo_url\" TEXT"))
  (check-true (str-has? ddl "\"group\" TEXT"))

  ;; Reserved word guard for kind named 'group
  (check-true (str-has? ddl "CREATE TABLE IF NOT EXISTS \"kind_groups\""))

  ;; TalkNote table
  (check-true (str-has? ddl "CREATE TABLE IF NOT EXISTS \"talknotes\""))
  (check-true (str-has? ddl "\"target_slug\" TEXT"))

  ;; Unique indexes (text unique checks <> '', numeric unique checks IS NOT NULL only)
  (check-true (str-has? ddl "CREATE UNIQUE INDEX IF NOT EXISTS \"idx_technicalposts_slug_uniq\" ON \"technicalposts\" (\"slug\") WHERE \"slug\" IS NOT NULL AND \"slug\" <> ''"))
  (check-true (str-has? ddl "CREATE UNIQUE INDEX IF NOT EXISTS \"idx_technicalposts_issue_num_uniq\" ON \"technicalposts\" (\"issue_num\") WHERE \"issue_num\" IS NOT NULL"))

  ;; tsvector generated column + GIN index
  (check-true (str-has? ddl "\"search_tsv\" tsvector GENERATED ALWAYS AS"))
  (check-true (str-has? ddl "USING GIN (\"search_tsv\")"))

  ;; Relation join tables
  (check-true (str-has? ddl "CREATE TABLE IF NOT EXISTS \"discusses_relations\""))
  (check-true (str-has? ddl "CREATE TABLE IF NOT EXISTS \"tagged_with_relations\"")))

;; ---------------------------------------------------------------------------
;; 3. Supabase RLS Compilation
;; ---------------------------------------------------------------------------

(test-case "world-spec->supabase-sql emits RLS, role policies, scoped routes, and default-deny on lsl_tickets"
  (define spec (make-blog-spec))
  (define sql (world-spec->supabase-sql spec))
  ;; Includes every statement from world-spec->postgres-ddl
  (for ([stmt (in-list (pg-ddl-statements spec #:supabase? #f))])
    (check-true (str-has? sql stmt) (format "missing DDL stmt: ~a" stmt)))

  ;; ENABLE ROW LEVEL SECURITY on core, kind, and relation tables
  (for ([tbl '("lsl_meta" "lsl_entities" "lsl_relations" "lsl_revisions" "lsl_tickets"
               "contents" "posts" "technicalposts" "talknotes" "kind_groups"
               "discusses_relations" "tagged_with_relations")])
    (check-true (str-has? sql (string-append "ALTER TABLE \"" tbl "\" ENABLE ROW LEVEL SECURITY;"))
                (format "missing RLS enable on ~a" tbl)))

  ;; anyone -> TO anon, authenticated USING (true)
  (check-true (str-has? sql "ON \"posts\" FOR SELECT TO anon, authenticated USING (true);"))
  ;; authenticated -> TO authenticated WITH CHECK (auth.uid() IS NOT NULL)
  (check-true (str-has? sql "ON \"talknotes\" FOR INSERT TO authenticated WITH CHECK (auth.uid() IS NOT NULL);"))
  ;; owner -> auth.uid()::text = "owner_id" (UPDATE has both USING and WITH CHECK)
  (check-true (str-has? sql "ON \"posts\" FOR UPDATE TO authenticated USING (auth.uid()::text = \"owner_id\") WITH CHECK (auth.uid()::text = \"owner_id\");"))
  ;; editors with route scope /ops/* matches room 'ops'
  (check-true (str-has? sql "-- scope: route /ops/*"))
  (check-true (str-has? sql "coalesce(auth.jwt() ->> 'role', '') IN ('editor')"))
  (check-true (str-has? sql "\"room_id\" IN ('ops')"))
  ;; admin with room scope runbooks (DELETE has USING only)
  (check-true (str-has? sql "-- scope: room runbooks"))
  (check-true (str-has? sql "\"room_id\" = 'runbooks'"))
  ;; Default-deny on lsl_tickets
  (check-true (str-has? sql "CREATE POLICY \"lsl_tickets_default_deny\" ON \"lsl_tickets\" FOR ALL TO anon, authenticated USING (false) WITH CHECK (false);"))
  ;; Default-deny on ungranted mutations
  (check-true (str-has? sql "ON \"talknotes\" FOR DELETE TO anon, authenticated USING (false);")))

;; ---------------------------------------------------------------------------
;; 4. SQL Injection Resistance
;; ---------------------------------------------------------------------------

(test-case "SQL injection attempts in kind, property, room, route, and policy labels are safely sanitized/escaped"
  (define evil-kind (string->symbol "Post\"; DROP TABLE lsl_entities; --"))
  (define evil-prop (string->symbol "title' OR '1'='1; --"))
  (define evil-room-id (string->symbol "ops'; DROP TABLE lsl_tickets; --"))
  (define evil-label "Bad\"; DROP TABLE x; --\n/* evil */")
  (define evil-spec
    (world-spec "World -- comment\nDROP TABLE users;"
                "Intro."
                (list (kind-def evil-kind #f (list (prop-def evil-prop 'unique-text ""))))
                (list (relation-def (string->symbol "rel'; DROP--") evil-kind evil-kind 'many-to-many))
                (list (room-def evil-room-id "Evil Room" "/evil/*" "Desc." "x.svg" (hasheq) (hasheq)))
                '()
                '()
                evil-room-id
                (hasheq)
                "" "adventure" "room" "sci" "" "" '() '() "" "" "hybrid" ""
                (hasheq) (hasheq) '() '()
                (list (allow-policy-def 'update
                                        (list 'kind evil-kind)
                                        evil-label
                                        (list (string->symbol "admin') OR true; --"))
                                        (list 'room evil-room-id)))))
  (define sql (world-spec->supabase-sql evil-spec))
  ;; Malicious identifiers are sanitized down to [a-z0-9_]
  (check-false (str-has? sql "CREATE TABLE IF NOT EXISTS \"Post\";"))
  (check-false (str-has? sql "\nDROP TABLE lsl_entities;"))
  (check-false (str-has? sql "\nDROP TABLE x;"))
  (check-false (str-has? sql "\nDROP TABLE users;"))
  (check-false (str-has? sql "OR '1'='1;"))
  (check-false (str-has? sql "OR true;"))
  ;; Malicious kind name in IN (...) clause is safely quoted as SQL string literal
  (check-true (str-has? sql "\"kind\" IN ('Post\"; DROP TABLE lsl_entities; --')"))
  ;; Room literal quote is doubled safely inside SQL string literal
  (check-true (str-has? sql "\"room_id\" = 'ops''; DROP TABLE lsl_tickets; --'"))
  ;; Single-line comments flatten newlines and neutralize --
  (check-true (str-has? sql "-- World: World - - comment DROP TABLE users;"))
  (check-true (str-has? sql "-- scope: room ops'; DROP TABLE lsl_tickets; - -"))
  (check-false (str-has? sql "\nDROP TABLE lsl_tickets;"))
  ;; Ensure pg-quote-ident and pg-quote-literal escape cleanly
  (check-equal? (pg-quote-ident "a\"b") "\"a\"\"b\"")
  (check-equal? (pg-quote-literal "it's") "'it''s'"))

;; ---------------------------------------------------------------------------
;; 5. Adapter Exports & Sanity (no live Postgres daemon required)
;; ---------------------------------------------------------------------------

(test-case "adapters/server/pg-db.rkt exports required procedures"
  (check-true (procedure? postgres-dsn?))
  (check-true (procedure? open-pg-world-db))
  (check-true (procedure? migrate-pg-world-db!))
  (check-true (procedure? load-pg-world-state))
  (check-true (procedure? save-pg-world-state!))
  (check-true (procedure? search-pg-world-db)))
