#lang racket/base

(require rackunit
         racket/file
         racket/port
         racket/string
         json
         db
         (except-in "../core/world.rkt" world-spec)
         "../adapters/server/db.rkt"
         "../adapters/cli/artisan.rkt"
         "../examples/leftys-crud-bar.lsl")

(define (find-line-containing text . needles)
  (for/first ([line (in-list (string-split text "\n"))]
              #:when (for/and ([needle (in-list needles)])
                       (string-contains? line needle)))
    line))

(test-case "route:list formats rooms, kind CRUD endpoints, and Before/Check middleware"
  (define direct-table (format-route-table world-spec))
  (define out (open-output-string))
  (define err (open-output-string))
  (define code (run-artisan '("route:list") #:spec world-spec #:out out #:err err))
  (check-equal? code 0)
  (check-equal? (get-output-string err) "")
  (define cli-table (string-trim (get-output-string out)))
  (check-equal? cli-table direct-table)

  ;; Header + room routes
  (check-not-false (find-line-containing cli-table "METHOD" "URI" "ROOM/ACTION" "MIDDLEWARE"))
  (check-not-false (find-line-containing cli-table "GET" "/bar" "Leftys Bar"))
  (check-not-false (find-line-containing cli-table "GET" "/alley" "Back Alley"))
  (check-not-false (find-line-containing cli-table "GET" "/vip" "VIP Lounge" "Check" "authenticated" "401"))

  ;; Kind CRUD routes + Before middleware
  (check-not-false (find-line-containing cli-table "GET" "/bar/drinks" "look drink"))
  (check-not-false (find-line-containing cli-table "POST" "/bar/drinks" "order drink" "Before" "authenticated" "401"))
  (check-not-false (find-line-containing cli-table "GET" "/bar/drinks/:id" "examine drink"))
  (check-not-false (find-line-containing cli-table "PUT" "/bar/drinks/:id" "update drink"))
  (check-not-false (find-line-containing cli-table "DELETE" "/bar/drinks/:id" "delete drink" "Before" "authenticated" "401"))
  (check-not-false (find-line-containing cli-table "GET" "/bar/guests" "look guest"))
  (check-not-false (find-line-containing cli-table "POST" "/bar/guests" "create guest"))
  (check-not-false (find-line-containing cli-table "DELETE" "/bar/guests/:id" "delete guest")))

(test-case "migrate --db :memory: --fresh succeeds cleanly"
  (define out (open-output-string))
  (define err (open-output-string))
  (define code
    (run-artisan '("migrate" "--db" ":memory:" "--fresh")
                 #:spec world-spec
                 #:out out
                 #:err err))
  (check-equal? code 0)
  (check-equal? (get-output-string err) "")
  (check-true (string-contains? (get-output-string out) "Migrated :memory:")))

(test-case "migrate --fresh on temp SQLite file seeds typed tables and resets modified state"
  (define tmp-db (path->string (make-temporary-file "lsl-cli-migrate-~a.sqlite")))
  (dynamic-wind
    void
    (lambda ()
      (define out1 (open-output-string))
      (define err1 (open-output-string))
      (check-equal?
       (run-artisan (list "migrate" "--db" tmp-db "--fresh")
                    #:spec world-spec
                    #:out out1
                    #:err err1)
       0)
      (check-equal? (get-output-string err1) "")
      (check-true (string-contains? (get-output-string out1) "seeded initial state"))

      ;; Verify seeded tables and initial state directly via SQLite
      (define conn1 (sqlite3-connect #:database tmp-db))
      (dynamic-wind
        void
        (lambda ()
          (check-equal? (query-value conn1 "SELECT COUNT(*) FROM lsl_meta") 4)
          (check-equal? (query-value conn1 "SELECT COUNT(*) FROM drinks") 11)
          (check-equal? (query-value conn1 "SELECT COUNT(*) FROM guests") 1)
          (define st0 (load-world-state conn1 world-spec))
          (check-equal? (world-state-current-room st0) 'back-alley)
          (check-false (world-flag st0 'authenticated #t))
          ;; Mutate state, then verify non-fresh migrate preserves it
          (save-world-state! conn1 (world-set-flag st0 'authenticated #t)))
        (lambda ()
          (disconnect conn1)))

      (define out2 (open-output-string))
      (define err2 (open-output-string))
      (check-equal?
       (run-artisan (list "migrate" "--db" tmp-db)
                    #:spec world-spec
                    #:out out2
                    #:err err2)
       0)
      (check-true (string-contains? (get-output-string out2) "kept existing state"))

      (define conn2 (sqlite3-connect #:database tmp-db))
      (dynamic-wind
        void
        (lambda ()
          (define st1 (load-world-state conn2 world-spec))
          (check-true (world-flag st1 'authenticated #f)))
        (lambda ()
          (disconnect conn2)))

      ;; Now migrate --fresh should reset state back to initial
      (define out3 (open-output-string))
      (define err3 (open-output-string))
      (check-equal?
       (run-artisan (list "migrate" "--db" tmp-db "--fresh")
                    #:spec world-spec
                    #:out out3
                    #:err err3)
       0)
      (define conn3 (sqlite3-connect #:database tmp-db))
      (dynamic-wind
        void
        (lambda ()
          (define st2 (load-world-state conn3 world-spec))
          (check-false (world-flag st2 'authenticated #t)))
        (lambda ()
          (disconnect conn3))))
    (lambda ()
      (when (file-exists? tmp-db)
        (delete-file tmp-db)))))

(test-case "tinker --eval persists take id card and use id card (authenticated = #t) across invocations"
  (define tmp-db (path->string (make-temporary-file "lsl-cli-tinker-~a.sqlite")))
  (dynamic-wind
    void
    (lambda ()
      (check-equal?
       (run-artisan (list "migrate" "--db" tmp-db "--fresh")
                    #:spec world-spec
                    #:out (open-output-string)
                    #:err (open-output-string))
       0)

      ;; Invocation 1: take id card
      (define out1 (open-output-string))
      (define err1 (open-output-string))
      (check-equal?
       (run-artisan (list "tinker" "--db" tmp-db "--eval" "take id card")
                    #:spec world-spec
                    #:out out1
                    #:err err1)
       0)
      (check-equal? (get-output-string err1) "")
      (check-true (string-contains? (get-output-string out1) "[200]"))
      (check-true (string-contains? (get-output-string out1) "Taken:"))

      ;; Invocation 2: use id card (must see id-card in player inventory from DB)
      (define out2 (open-output-string))
      (define err2 (open-output-string))
      (check-equal?
       (run-artisan (list "tinker" "--db" tmp-db "--eval" "use id card")
                    #:spec world-spec
                    #:out out2
                    #:err err2)
       0)
      (check-equal? (get-output-string err2) "")
      (check-true (string-contains? (get-output-string out2) "[200]"))
      (check-true (string-contains? (get-output-string out2) "Lefty nods"))

      ;; Verify persisted authenticated flag and inventory ownership in SQLite
      (define conn (open-world-db tmp-db world-spec))
      (dynamic-wind
        void
        (lambda ()
          (define persisted (load-world-state conn world-spec))
          (check-true (world-flag persisted 'authenticated #f))
          (check-equal? (thing-inst-owner-id (world-get-thing persisted 'id-card)) 'player))
        (lambda ()
          (disconnect conn)))

      ;; Invocation 3 & 4: walk into Lefty's Bar and up to VIP Lounge (now unlocked)
      (define out3 (open-output-string))
      (check-equal?
       (run-artisan (list "tinker" "--db" tmp-db "--eval" "go west")
                    #:spec world-spec
                    #:out out3
                    #:err (open-output-string))
       0)
      (check-true (string-contains? (get-output-string out3) "[200]"))

      (define out4 (open-output-string))
      (check-equal?
       (run-artisan (list "tinker" "--db" tmp-db "--eval" "go north")
                    #:spec world-spec
                    #:out out4
                    #:err (open-output-string))
       0)
      (check-true (string-contains? (get-output-string out4) "[200]"))
      (check-true (string-contains? (get-output-string out4) "VIP Lounge")))
    (lambda ()
      (when (file-exists? tmp-db)
        (delete-file tmp-db)))))

(test-case "tinker interactive mode reads lines from current-input-port and ignores failed state mutations"
  (define tmp-db (path->string (make-temporary-file "lsl-cli-repl-~a.sqlite")))
  (dynamic-wind
    void
    (lambda ()
      (define out (open-output-string))
      (define err (open-output-string))
      (define script
        (string-append
         "go west\n"
         "go north\n"
         "go east\n"
         "take id card\n"
         "use id card\n"
         "quit\n"))
      (parameterize ([current-input-port (open-input-string script)])
        (check-equal?
         (run-artisan (list "tinker" "--db" tmp-db)
                      #:spec world-spec
                      #:out out
                      #:err err)
         0))
      (check-equal? (get-output-string err) "")
      (define text (get-output-string out))
      ;; go north before auth should return [401]
      (check-true (string-contains? text "[401]"))
      (check-true (string-contains? text "VIPs only"))
      (check-true (string-contains? text "[200] Taken:"))

      (define conn (open-world-db tmp-db world-spec))
      (dynamic-wind
        void
        (lambda ()
          (define st (load-world-state conn world-spec))
          (check-true (world-flag st 'authenticated #f))
          (check-equal? (world-state-current-room st) 'back-alley))
        (lambda ()
          (disconnect conn))))
    (lambda ()
      (when (file-exists? tmp-db)
        (delete-file tmp-db)))))

(test-case "serve forwards port/db to serve-fn and unknown command returns 1"
  (define out1 (open-output-string))
  (define err1 (open-output-string))
  (define captured #f)
  (check-equal?
   (run-artisan '("serve" "--port" "9090" "--db" "custom.sqlite")
                #:spec world-spec
                #:out out1
                #:err err1
                #:serve-fn (lambda (#:spec _s #:port p #:db d)
                             (set! captured (list p d))))
   0)
  (check-equal? (get-output-string err1) "")
  (check-equal? captured '(9090 "custom.sqlite"))

  (define out2 (open-output-string))
  (define err2 (open-output-string))
  (check-equal?
   (run-artisan '("nonexistent:cmd") #:spec world-spec #:out out2 #:err err2)
   1)
  (check-true (string-contains? (get-output-string err2) "Unknown artisan command")))

(test-case "--world loads alternate .lsl specs before or after subcommand and forwards #:spec to serve"
  (define out1 (open-output-string))
  (define err1 (open-output-string))
  (check-equal?
   (run-artisan '("--world" "examples/blog-wiki.lsl" "route:list") #:out out1 #:err err1)
   0)
  (check-equal? (get-output-string err1) "")
  (define blog-routes (get-output-string out1))
  (check-not-false (find-line-containing blog-routes "GET" "/site" "Editorial Desk"))
  (check-not-false (find-line-containing blog-routes "POST" "/site/posts" "create post" "Before"))

  ;; --world after subcommand and --world=path syntax
  (define out2 (open-output-string))
  (define err2 (open-output-string))
  (check-equal?
   (run-artisan '("route:list" "--world=examples/tiny-linkedin.lsl") #:out out2 #:err err2)
   0)
  (check-equal? (get-output-string err2) "")
  (define li-routes (get-output-string out2))
  (check-not-false (find-line-containing li-routes "GET" "/lobby" "Networking Lobby"))
  (check-not-false (find-line-containing li-routes "GET" "/lobby/contacts" "look contact"))

  ;; serve forwards loaded spec to serve-fn
  (define captured-spec #f)
  (define out3 (open-output-string))
  (define err3 (open-output-string))
  (check-equal?
   (run-artisan '("--world" "examples/blog-wiki.lsl" "serve" "--port" "9191")
                #:out out3
                #:err err3
                #:serve-fn (lambda (#:spec s #:port _p #:db _d)
                             (set! captured-spec s)))
   0)
  (check-equal? (get-output-string err3) "")
  (check-equal? (world-spec-title captured-spec) "LSL Blog & Wiki")

  ;; Missing --world file or missing argument fails cleanly with exit 1
  (define err-missing (open-output-string))
  (check-equal?
   (run-artisan '("--world" "examples/does-not-exist.lsl" "route:list")
                #:out (open-output-string)
                #:err err-missing)
   1)
  (check-true (string-contains? (get-output-string err-missing) "World file not found"))

  (define err-noarg (open-output-string))
  (check-equal?
   (run-artisan '("route:list" "--world")
                #:out (open-output-string)
                #:err err-noarg)
   1)
  (check-true (string-contains? (get-output-string err-noarg) "Missing path argument")))

(test-case "export and import round-trip world state, FTS5 search, and embedded lslSource"
  (define tmp-src-db (path->string (make-temporary-file "lsl-cli-export-src-~a.sqlite")))
  (define tmp-dst-db (path->string (make-temporary-file "lsl-cli-import-dst-~a.sqlite")))
  (define tmp-json (path->string (make-temporary-file "lsl-cli-snap-~a.json")))
  (define tmp-lsl (path->string (make-temporary-file "lsl-cli-extract-~a.lsl")))
  (dynamic-wind
    void
    (lambda ()
      (check-equal?
       (run-artisan (list "migrate" "--db" tmp-src-db "--fresh")
                    #:spec world-spec
                    #:out (open-output-string)
                    #:err (open-output-string))
       0)
      (check-equal?
       (run-artisan (list "tinker" "--db" tmp-src-db "--eval" "take id card")
                    #:spec world-spec
                    #:out (open-output-string)
                    #:err (open-output-string))
       0)
      (check-equal?
       (run-artisan (list "tinker" "--db" tmp-src-db "--eval" "use id card")
                    #:spec world-spec
                    #:out (open-output-string)
                    #:err (open-output-string))
       0)
      (check-equal?
       (run-artisan (list "tinker" "--db" tmp-src-db "--eval" "go west")
                    #:spec world-spec
                    #:out (open-output-string)
                    #:err (open-output-string))
       0)
      (check-equal?
       (run-artisan (list "tinker" "--db" tmp-src-db "--eval" "order Martini")
                    #:spec world-spec
                    #:out (open-output-string)
                    #:err (open-output-string))
       0)

      ;; Export snapshot to JSON file
      (define exp-out (open-output-string))
      (define exp-err (open-output-string))
      (check-equal?
       (run-artisan (list "export" "--db" tmp-src-db "--out" tmp-json)
                    #:spec world-spec
                    #:out exp-out
                    #:err exp-err)
       0)
      (check-equal? (get-output-string exp-err) "")
      (check-true (string-contains? (get-output-string exp-out) "Exported snapshot"))

      ;; Annotate exported JSON with lslSource and null fields as browser Export JSON produces
      (define exported-jsexpr (call-with-input-file tmp-json read-json))
      (check-equal? (hash-ref exported-jsexpr 'currentRoom) "leftys-bar")
      (define with-lsl
        (hash-set exported-jsexpr 'lslSource "#lang lsl\nTitle is \"Extracted World\".\n"))
      (call-with-output-file tmp-json
        #:exists 'replace
        (lambda (p) (write-json with-lsl p)))

      ;; Import into fresh destination DB + extract lslSource
      (define imp-out (open-output-string))
      (define imp-err (open-output-string))
      (check-equal?
       (run-artisan (list "import" "--from" tmp-json "--db" tmp-dst-db "--fresh" "--extract-world" tmp-lsl)
                    #:spec world-spec
                    #:out imp-out
                    #:err imp-err)
       0)
      (check-equal? (get-output-string imp-err) "")
      (check-true (string-contains? (get-output-string imp-out) "Imported"))
      (check-true (string-contains? (file->string tmp-lsl) "Extracted World"))

      ;; Verify destination SQLite state and FTS5 hits match modified state
      (define conn-dst (sqlite3-connect #:database tmp-dst-db))
      (dynamic-wind
        void
        (lambda ()
          (define st (load-world-state conn-dst world-spec))
          (check-equal? (world-state-current-room st) 'leftys-bar)
          (check-true (world-flag st 'authenticated #f))
          (define martini-hits (search-world-db conn-dst st "Martini"))
          (check-true (pair? martini-hits)))
        (lambda ()
          (disconnect conn-dst)))

      ;; Reject mismatched room snapshot cleanly
      (call-with-output-file tmp-json
        #:exists 'replace
        (lambda (p) (write-json (hash-set exported-jsexpr 'currentRoom "nonexistent-room") p)))
      (define bad-err (open-output-string))
      (check-equal?
       (run-artisan (list "import" "--from" tmp-json "--db" tmp-dst-db "--fresh")
                    #:spec world-spec
                    #:out (open-output-string)
                    #:err bad-err)
       1)
      (check-true (string-contains? (get-output-string bad-err) "does not exist")))
    (lambda ()
      (for-each (lambda (p) (when (file-exists? p) (delete-file p)))
                (list tmp-src-db tmp-dst-db tmp-json tmp-lsl)))))

(test-case "artisan format supports stdout, --world, --check, --write/-w, and error safety"
  (define tmp-ok (path->string (make-temporary-file "lsl-cli-fmt-ok-~a.lsl")))
  (define tmp-bad (path->string (make-temporary-file "lsl-cli-fmt-bad-~a.lsl")))
  (define tmp-cmt (path->string (make-temporary-file "lsl-cli-fmt-cmt-~a.lsl")))
  (define messy
    "#lang   lsl\ntitle   is   \"CLI Format Test\"  .\n# Rooms\nhall  is  a  room  at  \"/hall\" .\nthe player starts in hall .\n")
  (define broken "#lang lsl\nTitle is \"unterminated\n")
  (define comment-only "# comment only\n")
  (dynamic-wind
    void
    (lambda ()
      (call-with-output-file tmp-ok #:exists 'replace (lambda (p) (display messy p)))
      (call-with-output-file tmp-bad #:exists 'replace (lambda (p) (display broken p)))
      (call-with-output-file tmp-cmt #:exists 'replace (lambda (p) (display comment-only p)))

      ;; 1. Default stdout without mutating file
      (define out1 (open-output-string))
      (define err1 (open-output-string))
      (check-equal? (run-artisan (list "format" tmp-ok) #:out out1 #:err err1) 0)
      (check-equal? (get-output-string err1) "")
      (define formatted-stdout (get-output-string out1))
      (check-true (string-contains? formatted-stdout "Title is \"CLI Format Test\"."))
      (check-true (string-contains? formatted-stdout "\n\n# Rooms\n"))
      (check-equal? (file->string tmp-ok) messy)

      ;; 2. --world <file> format skips dynamic-require load-world-spec
      (define out-w (open-output-string))
      (define err-w (open-output-string))
      (check-equal? (run-artisan (list "--world" tmp-cmt "format") #:out out-w #:err err-w) 0)
      (check-equal? (get-output-string out-w) "# comment only\n")
      (check-equal? (get-output-string err-w) "")

      ;; 3. --check exits 1 when unformatted, --write formats in-place, then --check exits 0
      (define err-chk1 (open-output-string))
      (check-equal? (run-artisan (list "format" tmp-ok "--check") #:out (open-output-string) #:err err-chk1) 1)
      (check-true (string-contains? (get-output-string err-chk1) "not formatted"))

      (check-equal? (run-artisan (list "format" tmp-ok "--write") #:out (open-output-string) #:err (open-output-string)) 0)
      (check-equal? (file->string tmp-ok) formatted-stdout)
      (check-equal? (run-artisan (list "format" tmp-ok "--check") #:out (open-output-string) #:err (open-output-string)) 0)

      ;; 4. Broken syntax fails with exit 1 and leaves file untouched
      (define err-bad (open-output-string))
      (check-equal? (run-artisan (list "format" tmp-bad "-w") #:out (open-output-string) #:err err-bad) 1)
      (check-true (string-contains? (get-output-string err-bad) "Line 2:"))
      (check-equal? (file->string tmp-bad) broken)

      ;; 5. Missing file fails with exit 1 and descriptive stderr
      (define err-miss (open-output-string))
      (check-equal? (run-artisan (list "format" "nonexistent-world-file.lsl") #:out (open-output-string) #:err err-miss) 1)
      (check-true (> (string-length (string-trim (get-output-string err-miss))) 0))

      ;; 6. Usage mentions format
      (define help-out (open-output-string))
      (check-equal? (run-artisan '("--help") #:out help-out #:err (open-output-string)) 0)
      (check-true (string-contains? (get-output-string help-out) "format")))
    (lambda ()
      (for-each (lambda (p) (when (file-exists? p) (delete-file p)))
                (list tmp-ok tmp-bad tmp-cmt)))))
