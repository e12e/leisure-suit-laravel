#lang racket/base

(require racket/cmdline
         racket/path
         racket/runtime-path
         web-server/http
         (only-in "../../core/world.rkt" world-spec? str-trim)
         (rename-in "../../examples/leftys-crud-bar.lsl"
                    [world-spec default-world-spec])
         "../ai/pipeline.rkt"
         "../ai/tts.rkt"
         "http.rkt")

(provide load-world-spec
         run-server
         make-request-voice-handler
         make-request-tts-handler)

(define-runtime-path repo-root "../..")

(define (resolve-world-path raw-path)
  (unless (and (string? raw-path) (not (string=? (str-trim raw-path) "")))
    (raise-user-error 'load-world-spec "World file path must be a non-empty string."))
  (define cwd-candidate (simple-form-path raw-path))
  (cond
    [(file-exists? cwd-candidate) cwd-candidate]
    [(relative-path? raw-path)
     (define repo-candidate (simple-form-path (build-path repo-root raw-path)))
     (if (file-exists? repo-candidate)
         repo-candidate
         (raise-user-error 'load-world-spec "World file not found: ~a" raw-path))]
    [else
     (raise-user-error 'load-world-spec "World file not found: ~a" raw-path)]))

(define (load-world-spec raw-path)
  (define resolved (resolve-world-path raw-path))
  (define loaded
    (with-handlers ([exn:fail:user? raise]
                    [exn:fail?
                     (lambda (e)
                       (raise-user-error 'load-world-spec
                                         "Failed to load world file ~a: ~a"
                                         raw-path
                                         (exn-message e)))])
      (dynamic-require resolved
                       'world-spec
                       (lambda ()
                         (raise-user-error 'load-world-spec
                                           "World module does not export world-spec: ~a"
                                           raw-path)))))
  (unless (world-spec? loaded)
    (raise-user-error 'load-world-spec
                      "Exported world-spec from ~a is not a valid world-spec."
                      raw-path))
  loaded)

(define (multipart-request? req)
  (let loop ([hs (request-headers/raw req)])
    (cond
      [(null? hs) #f]
      [(string=? (string-downcase (bytes->string/utf-8 (header-field (car hs))))
                 "content-type")
       (let ([val (string-downcase (bytes->string/utf-8 (header-value (car hs))))])
         (regexp-match? #rx"multipart/form-data" val))]
      [else (loop (cdr hs))])))

(define max-voice-upload-bytes (* 10 1024 1024))

(define (extract-voice-audio-bytes req)
  (define raw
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
  (if (> (bytes-length raw) max-voice-upload-bytes)
      #f
      raw))

(define (make-request-voice-handler [voice-handler (make-server-voice-handler)])
  (lambda (req state)
    (define audio-bytes (extract-voice-audio-bytes req))
    (if (not audio-bytes)
        (response/output
         (lambda (out)
           (write-bytes #"{\"ok\":false,\"status\":413,\"messages\":[\"Voice upload exceeds 10 MB limit.\"]}" out))
         #:code 413
         #:message #"Payload Too Large"
         #:mime-type #"application/json; charset=utf-8")
        (voice-handler state audio-bytes))))

(define (make-request-tts-handler #:runner [runner #f])
  (lambda (params)
    (define text (hash-ref params 'text ""))
    (define backend (hash-ref params 'backend 'auto))
    (define voice (hash-ref params 'voice #f))
    (define rate (hash-ref params 'rate #f))
    (define res
      (tts-synthesize text
                      #:backend backend
                      #:voice voice
                      #:rate rate
                      #:runner runner))
    (if (and (tts-result-ok? res) (bytes? (tts-result-audio-bytes res)))
        (hasheq 'ok #t
                'status 200
                'backend (symbol->string (tts-result-backend res))
                'mimeType (or (tts-result-mime-type res) "audio/wav")
                'audioBytes (tts-result-audio-bytes res))
        (let ([err (or (tts-result-error res) "TTS synthesis failed.")])
          (hasheq 'ok #f
                  'status (if (or (regexp-match? #rx"not available" err)
                                  (regexp-match? #rx"No local TTS backend" err)
                                  (regexp-match? #rx"requires" err)
                                  (regexp-match? #rx"Piper model file not found" err)
                                  (regexp-match? #rx"not configured" err)
                                  (regexp-match? #rx"disabled" err))
                              503
                              502)
                  'backend (symbol->string (tts-result-backend res))
                  'messages (list err))))))

(define (default-static-dir)
  (define dist-dir (simple-form-path (build-path repo-root "dist")))
  (define web-dir (simple-form-path (build-path repo-root "adapters" "browser" "web")))
  (cond
    [(and (directory-exists? dist-dir)
          (file-exists? (build-path dist-dir "index.html")))
     (path->string dist-dir)]
    [(directory-exists? web-dir)
     (path->string web-dir)]
    [else #f]))

(define (run-server #:spec [spec default-world-spec]
                    #:port [port 8080]
                    #:listen-ip [listen-ip "127.0.0.1"]
                    #:db [db-path "lsl-world.sqlite"]
                    #:static-dir [static-dir (default-static-dir)]
                    #:ai-intent-fn [ai-intent-fn (make-server-intent-handler)]
                    #:ai-voice-fn [ai-voice-fn (make-request-voice-handler)]
                    #:ai-tts-fn [ai-tts-fn (make-request-tts-handler)]
                    #:admin-token [admin-token #f]
                    #:cors-origin [cors-origin #f]
                    #:super-admin-emails [super-admin-emails '()])
  (start-lsl-server spec
                    #:port port
                    #:listen-ip listen-ip
                    #:db db-path
                    #:static-dir static-dir
                    #:ai-intent-fn ai-intent-fn
                    #:ai-voice-fn ai-voice-fn
                    #:ai-tts-fn ai-tts-fn
                    #:admin-token admin-token
                    #:cors-origin cors-origin
                    #:super-admin-emails super-admin-emails))

(module+ main
  (define port-val 8080)
  (define listen-ip-val "127.0.0.1")
  (define db-val "lsl-world.sqlite")
  (define static-dir-val (default-static-dir))
  (define env-world (getenv "LSL_WORLD"))
  (define world-path-val
    (and (string? env-world)
         (not (string=? (str-trim env-world) ""))
         (str-trim env-world)))
  (define env-admin-token (getenv "LSL_ADMIN_TOKEN"))
  (define admin-token-val
    (and (string? env-admin-token)
         (not (string=? (str-trim env-admin-token) ""))
         (str-trim env-admin-token)))
  (define env-cors-origin (getenv "LSL_CORS_ORIGIN"))
  (define cors-origin-val
    (and (string? env-cors-origin)
         (not (string=? (str-trim env-cors-origin) ""))
         (str-trim env-cors-origin)))
  (define env-super-admins
    (or (getenv "LSL_SUPER_ADMIN_EMAILS")
        (getenv "LSL_SUPER_ADMIN_EMAIL_HASHES")))
  (define super-admin-emails-val
    (if (and (string? env-super-admins)
             (not (string=? (str-trim env-super-admins) "")))
        (str-trim env-super-admins)
        ""))

  (command-line
   #:program "lsl-server"
   #:once-each
   [("--world") path
                 "Path to .lsl world file (default: LSL_WORLD env or examples/leftys-crud-bar.lsl)"
                 (set! world-path-val path)]
   [("--port" "-p") p
                   "HTTP listen port (default: 8080)"
                   (define parsed (string->number p))
                   (unless (and parsed (exact-integer? parsed) (<= 1 parsed 65535))
                     (raise-user-error 'lsl-server "Invalid port: ~a" p))
                   (set! port-val parsed)]
   [("--listen-ip") ip
                    "Bind address (default: 127.0.0.1; use 0.0.0.0 for all interfaces)"
                    (set! listen-ip-val ip)]
   [("--db") path
             "SQLite database path (default: lsl-world.sqlite)"
             (set! db-val path)]
   [("--static-dir") dir
                     "Optional directory for static assets (default: dist/ if built, else adapters/browser/web)"
                     (set! static-dir-val dir)]
   [("--admin-token") tok
                      "Optional Bearer token protecting mutating HTTP/MCP endpoints (default: LSL_ADMIN_TOKEN env)"
                      (set! admin-token-val tok)]
   [("--cors-origin") origin
                      "Optional exact CORS Access-Control-Allow-Origin (default: LSL_CORS_ORIGIN env or '*')"
                      (set! cors-origin-val origin)]
   [("--super-admin-emails") emails
                             "Optional comma-separated super-admin emails or hashes (default: LSL_SUPER_ADMIN_EMAILS)"
                             (set! super-admin-emails-val emails)])

  (define spec
    (if world-path-val
        (load-world-spec world-path-val)
        default-world-spec))

  (run-server #:spec spec
              #:port port-val
              #:listen-ip listen-ip-val
              #:db db-val
              #:static-dir static-dir-val
              #:admin-token admin-token-val
              #:cors-origin cors-origin-val
              #:super-admin-emails super-admin-emails-val))
