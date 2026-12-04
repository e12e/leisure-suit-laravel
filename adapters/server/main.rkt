#lang racket/base

(require racket/cmdline
         (only-in "../../examples/leftys-crud-bar.lsl" world-spec)
         "http.rkt")

(provide run-server)

(define (run-server #:port [port 8080]
                    #:db [db-path "lsl-world.sqlite"]
                    #:static-dir [static-dir #f])
  (start-lsl-server world-spec
                    #:port port
                    #:db db-path
                    #:static-dir static-dir))

(module+ main
  (define port-val 8080)
  (define db-val "lsl-world.sqlite")
  (define static-dir-val #f)

  (command-line
   #:program "lsl-server"
   #:once-each
   [("--port" "-p") p
                   "HTTP listen port (default: 8080)"
                   (define parsed (string->number p))
                   (unless (and parsed (exact-integer? parsed) (<= 1 parsed 65535))
                     (raise-user-error 'lsl-server "Invalid port: ~a" p))
                   (set! port-val parsed)]
   [("--db") path
             "SQLite database path (default: lsl-world.sqlite)"
             (set! db-val path)]
   [("--static-dir") dir
                     "Optional directory for static assets"
                     (set! static-dir-val dir)])

  (run-server #:port port-val
              #:db db-val
              #:static-dir static-dir-val))
