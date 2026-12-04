#lang racket/base

(require racket/cmdline
         web-server/http
         (only-in "../../examples/leftys-crud-bar.lsl" world-spec)
         "../ai/pipeline.rkt"
         "http.rkt")

(provide run-server
         make-request-voice-handler)

(define (multipart-request? req)
  (let loop ([hs (request-headers/raw req)])
    (cond
      [(null? hs) #f]
      [(string=? (string-downcase (bytes->string/utf-8 (header-field (car hs))))
                 "content-type")
       (let ([val (string-downcase (bytes->string/utf-8 (header-value (car hs))))])
         (regexp-match? #rx"multipart/form-data" val))]
      [else (loop (cdr hs))])))

(define (extract-voice-audio-bytes req)
  (cond
    [(multipart-request? req)
     (define bindings
       (with-handlers ([exn:fail? (lambda (_) '())])
         (request-bindings/raw req)))
     (define file-binding
       (let loop ([bs bindings])
         (cond
           [(null? bs) #f]
           [(binding:file? (car bs)) (car bs)]
           [else (loop (cdr bs))])))
     (if file-binding
         (binding:file-content file-binding)
         (or (request-post-data/raw req) #""))]
    [else
     (or (request-post-data/raw req) #"")]))

(define (make-request-voice-handler [voice-handler (make-server-voice-handler)])
  (lambda (req state)
    (voice-handler state (extract-voice-audio-bytes req))))

(define (default-static-dir)
  (and (directory-exists? "adapters/browser/web")
       "adapters/browser/web"))

(define (run-server #:port [port 8080]
                    #:db [db-path "lsl-world.sqlite"]
                    #:static-dir [static-dir (default-static-dir)]
                    #:ai-intent-fn [ai-intent-fn (make-server-intent-handler)]
                    #:ai-voice-fn [ai-voice-fn (make-request-voice-handler)])
  (start-lsl-server world-spec
                    #:port port
                    #:db db-path
                    #:static-dir static-dir
                    #:ai-intent-fn ai-intent-fn
                    #:ai-voice-fn ai-voice-fn))

(module+ main
  (define port-val 8080)
  (define db-val "lsl-world.sqlite")
  (define static-dir-val (default-static-dir))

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
