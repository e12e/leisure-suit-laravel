#lang racket/base

(require racket/file
         racket/path
         racket/port
         racket/string
         racket/system
         "tts-types.rkt"
         "tts-edge-native.rkt"
         "tts-sherpa.rkt")

(provide
 (struct-out tts-result)
 default-say-bin
 default-edge-tts-bin
 default-edge-native-enabled?
 default-sherpa-lib-path
 default-sherpa-model-path
 default-piper-bin
 default-piper-model-path
 default-tts-timeout-secs
 valid-tts-voice?
 build-say-args
 build-edge-tts-args
 build-piper-args
 default-process-runner
 tts-speak
 tts-synthesize)

(define max-proc-output-bytes 65536)
(define max-audio-output-bytes (* 10 1024 1024))
(define valid-say-file-formats '("WAVE" "AIFF" "caff" "m4af"))

(define (ensure-path-string p)
  (if (path? p) (path->string p) p))

(define (non-empty-env name)
  (define raw (getenv name))
  (and (string? raw)
       (let ([trimmed (string-trim raw)])
         (and (not (string=? trimmed "")) trimmed))))

(define (default-say-bin)
  (or (non-empty-env "LSL_SAY_BIN") "/usr/bin/say"))

(define (default-edge-tts-bin)
  (or (non-empty-env "LSL_EDGE_TTS_BIN")
      (let ([p (find-executable-path "edge-tts")])
        (and p (path->string p)))
      "edge-tts"))

(define (default-edge-native-enabled?)
  (define raw (non-empty-env "LSL_EDGE_NATIVE_TTS"))
  (and raw
       (not (not (member (string-downcase raw) '("1" "true" "yes" "on"))))))

(define (default-piper-bin)
  (or (non-empty-env "LSL_PIPER_BIN")
      (let ([p (find-executable-path "piper")])
        (and p (path->string p)))
      "piper"))

(define (default-piper-model-path)
  (non-empty-env "LSL_PIPER_MODEL"))

(define (default-tts-timeout-secs)
  (define raw (non-empty-env "LSL_TTS_TIMEOUT_SECS"))
  (define parsed (and raw (string->number raw)))
  (if (and parsed (rational? parsed) (<= 1 parsed 120))
      parsed
      30))

(define (non-empty-str? v)
  (and v
       (let ([s (ensure-path-string v)])
         (and (string? s) (not (string=? (string-trim s) ""))))))

(define (contains-nul? s)
  (for/or ([c (in-string s)])
    (char=? c #\nul)))

(define (valid-tts-voice? v [backend #f])
  (and v
       (let ([s (ensure-path-string v)])
         (and (string? s)
              (not (contains-nul? s))
              (not (string-contains? s "\r"))
              (not (string-contains? s "\n"))
              (let ([trimmed (string-trim s)])
                (and (not (string=? trimmed ""))
                     (<= (string-length trimmed) 128)
                     (not (char=? (string-ref trimmed 0) #\-))
                     (not (string-contains? trimmed "/"))
                     (not (string-contains? trimmed "\\"))
                     (if (memq backend '(edge-tts edge-native))
                         (regexp-match? #px"^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$" trimmed)
                         (regexp-match? #px"^[A-Za-z0-9][A-Za-z0-9 ._()_-]{0,127}$" trimmed))))))))

(define (valid-tts-path? p)
  (and p
       (let ([s (ensure-path-string p)])
         (and (string? s)
              (let ([trimmed (string-trim s)])
                (and (not (string=? trimmed ""))
                     (not (contains-nul? trimmed))
                     (not (string-contains? trimmed "\r"))
                     (not (string-contains? trimmed "\n"))
                     (not (char=? (string-ref trimmed 0) #\-))))))))

(define (valid-rate-multiplier? rate)
  (and (rational? rate)
       (<= 0.5 rate 2.0)))

(define (build-say-args text
                        #:voice [voice #f]
                        #:out-file [out-file #f]
                        #:rate [rate #f]
                        #:file-format [file-format #f]
                        #:data-format [data-format #f])
  (define raw-text-str (if (string? text) text (format "~a" text)))
  (when (contains-nul? raw-text-str)
    (raise-user-error 'build-say-args "TTS text must not contain NUL bytes."))
  (when (non-empty-str? voice)
    (unless (valid-tts-voice? voice 'macos-say)
      (raise-user-error 'build-say-args "Invalid TTS voice: ~s" voice)))
  (when (non-empty-str? out-file)
    (unless (valid-tts-path? out-file)
      (raise-user-error 'build-say-args "Invalid TTS output path: ~s" out-file)))
  (when rate
    (unless (and (exact-integer? rate) (<= 80 rate 450))
      (raise-user-error 'build-say-args "Invalid say WPM rate (expected integer in 80..450): ~s" rate)))
  (when file-format
    (unless (and (string? file-format) (member file-format valid-say-file-formats))
      (raise-user-error 'build-say-args "Invalid say file-format: ~s" file-format)))
  (when data-format
    (unless (and (string? data-format) (regexp-match? #px"^[A-Za-z0-9@/_-]{1,32}$" data-format))
      (raise-user-error 'build-say-args "Invalid say data-format: ~s" data-format)))
  (define text-str
    (if (and (> (string-length raw-text-str) 0)
             (char=? (string-ref raw-text-str 0) #\-))
        (string-append " " raw-text-str)
        raw-text-str))
  (define with-voice
    (if (non-empty-str? voice)
        (list "-v" (string-trim (ensure-path-string voice)))
        '()))
  (define with-rate
    (if rate
        (list "-r" (number->string rate))
        '()))
  (define with-file-format
    (if file-format
        (list (string-append "--file-format=" file-format))
        '()))
  (define with-data-format
    (if data-format
        (list (string-append "--data-format=" data-format))
        '()))
  (define with-out
    (if (non-empty-str? out-file)
        (list "-o" (ensure-path-string out-file))
        '()))
  (append with-voice with-rate with-file-format with-data-format with-out (list text-str)))

(define (build-edge-tts-args text
                             #:voice [voice #f]
                             #:out-file out-file
                             #:rate [rate #f])
  (define text-str (if (string? text) text (format "~a" text)))
  (when (contains-nul? text-str)
    (raise-user-error 'build-edge-tts-args "TTS text must not contain NUL bytes."))
  (when (string=? (string-trim text-str) "")
    (raise-user-error 'build-edge-tts-args "TTS text is empty."))
  (unless (and (non-empty-str? out-file) (valid-tts-path? out-file))
    (raise-user-error 'build-edge-tts-args "Invalid edge-tts output path: ~s" out-file))
  (when (non-empty-str? voice)
    (unless (valid-tts-voice? voice 'edge-tts)
      (raise-user-error 'build-edge-tts-args "Invalid edge-tts voice: ~s" voice)))
  (when rate
    (unless (valid-rate-multiplier? rate)
      (raise-user-error 'build-edge-tts-args "Invalid edge-tts rate multiplier: ~s" rate)))
  (define with-voice
    (if (non-empty-str? voice)
        (list "--voice" (string-trim (ensure-path-string voice)))
        '()))
  (define with-rate
    (if rate
        (let* ([pct (inexact->exact (round (* 100 (- rate 1.0))))]
               [pct-str (if (>= pct 0) (format "+~a%" pct) (format "~a%" pct))])
          (list (string-append "--rate=" pct-str)))
        '()))
  (append (list "--no-progress" (string-append "--text=" text-str))
          with-voice
          with-rate
          (list "--write-media" (ensure-path-string out-file))))

(define (build-piper-args #:model model-path
                          #:out-file out-file
                          #:rate [rate #f])
  (unless (and (non-empty-str? model-path) (valid-tts-path? model-path))
    (raise-user-error 'build-piper-args "Invalid piper model path: ~s" model-path))
  (unless (and (non-empty-str? out-file) (valid-tts-path? out-file))
    (raise-user-error 'build-piper-args "Invalid piper output path: ~s" out-file))
  (when rate
    (unless (valid-rate-multiplier? rate)
      (raise-user-error 'build-piper-args "Invalid piper rate multiplier: ~s" rate)))
  (define with-rate
    (if rate
        (let ([length-scale (/ 1.0 rate)])
          (list "--length_scale" (real->decimal-string length-scale 2)))
        '()))
  (append (list "--model" (string-trim (ensure-path-string model-path))
                "--output_file" (ensure-path-string out-file))
          with-rate))

(define (read-bounded-port-string in)
  (define out (open-output-bytes))
  (define buf (make-bytes 4096))
  (let loop ([total 0])
    (define n (read-bytes-avail! buf in))
    (unless (eof-object? n)
      (when (< total max-proc-output-bytes)
        (define keep (min n (- max-proc-output-bytes total)))
        (write-bytes buf out 0 keep))
      (loop (+ total n))))
  (bytes->string/utf-8 (get-output-bytes out) #\?))

(define (resolve-executable-bin bin)
  (define s (and (non-empty-str? bin) (string-trim (ensure-path-string bin))))
  (cond
    [(not s) #f]
    [(or (string-contains? s "/") (string-contains? s "\\"))
     (and (file-exists? s)
          (memq 'execute (file-or-directory-permissions s))
          s)]
    [else
     (let ([found (find-executable-path s)])
       (and found (path->string found)))]))

(define (default-process-runner bin args
                                #:stdin-text [stdin-text #f]
                                #:timeout-secs [timeout-secs (default-tts-timeout-secs)])
  (define effective-timeout
    (if (and (rational? timeout-secs) (> timeout-secs 0))
        timeout-secs
        30))
  (define exe-path
    (let ([s (and (non-empty-str? bin) (string-trim (ensure-path-string bin)))])
      (cond
        [(not s) #f]
        [(or (string-contains? s "/") (string-contains? s "\\")) s]
        [else (or (resolve-executable-bin s) s)])))
  (define proc-cust (make-custodian))
  (dynamic-wind
    void
    (lambda ()
      (with-handlers ([exn:fail?
                       (lambda (e)
                         (values 1 "" (exn-message e)))])
        (parameterize ([current-custodian proc-cust])
          (define proc-list (apply process* (or exe-path "") args))
          (define stdout-in (list-ref proc-list 0))
          (define stdin-out (list-ref proc-list 1))
          (define stderr-in (list-ref proc-list 3))
          (define control (list-ref proc-list 4))
          (define in-thread
            (thread
             (lambda ()
               (dynamic-wind
                 void
                 (lambda ()
                   (when (string? stdin-text)
                     (with-handlers ([exn:fail? void])
                       (write-string stdin-text stdin-out)
                       (flush-output stdin-out))))
                 (lambda ()
                   (with-handlers ([exn:fail? void])
                     (close-output-port stdin-out)))))))
          (define stdout-str "")
          (define stderr-str "")
          (define out-thread
            (thread
             (lambda ()
               (set! stdout-str (read-bounded-port-string stdout-in))
               (close-input-port stdout-in))))
          (define err-thread
            (thread
             (lambda ()
               (set! stderr-str (read-bounded-port-string stderr-in))
               (close-input-port stderr-in))))
          (define waiter-thread
            (thread
             (lambda ()
               (thread-wait in-thread)
               (thread-wait out-thread)
               (thread-wait err-thread)
               (control 'wait))))
          (cond
            [(sync/timeout effective-timeout waiter-thread)
             (define exit-code
               (if (eq? (control 'status) 'done-ok)
                   0
                   (or (control 'exit-code) 1)))
             (values exit-code stdout-str stderr-str)]
            [else
             (with-handlers ([exn:fail? void]) (control 'kill))
             (values 124 "" (format "Subprocess timed out after ~as" effective-timeout))]))))
    (lambda ()
      (with-handlers ([exn:fail? void])
        (custodian-shutdown-all proc-cust)))))

(define (format-proc-error tool-name code out err)
  (define err-trimmed (string-trim err))
  (define out-trimmed (string-trim out))
  (define detail (if (string=? err-trimmed "") out-trimmed err-trimmed))
  (if (string=? detail "")
      (format "~a exited with code ~a" tool-name code)
      (format "~a failed (~a): ~a" tool-name code detail)))

(define (normalize-backend-sym b)
  (cond
    [(eq? b 'say) 'macos-say]
    [(eq? b 'sherpa) 'sherpa-onnx]
    [(string? b)
     (let ([lower (string-downcase (string-trim b))])
       (cond
         [(string=? lower "say") 'macos-say]
         [(string=? lower "macos-say") 'macos-say]
         [(string=? lower "edge-native") 'edge-native]
         [(or (string=? lower "sherpa-onnx") (string=? lower "sherpa")) 'sherpa-onnx]
         [(string=? lower "edge-tts") 'edge-tts]
         [(string=? lower "piper") 'piper]
         [(string=? lower "auto") 'auto]
         [else (string->symbol lower)]))]
    [else b]))

(define (resolve-auto-backend #:say-bin say-bin
                              #:edge-tts-bin edge-tts-bin
                              #:piper-bin piper-bin
                              #:piper-model piper-model
                              #:edge-native? [edge-native? (default-edge-native-enabled?)]
                              #:sherpa-lib [sherpa-lib (default-sherpa-lib-path)]
                              #:sherpa-model [sherpa-model (default-sherpa-model-path)]
                              #:sherpa-tokens [sherpa-tokens (default-sherpa-tokens-path sherpa-model)]
                              #:sherpa-generate-fn [sherpa-generate-fn #f])
  (define env-pref (non-empty-env "LSL_TTS_BACKEND"))
  (define pref-sym (and env-pref (normalize-backend-sym env-pref)))
  (cond
    [(and pref-sym (memq pref-sym '(edge-native sherpa-onnx edge-tts piper macos-say)))
     pref-sym]
    [edge-native?
     'edge-native]
    [(or sherpa-generate-fn
         (sherpa-onnx-ready? #:lib-path sherpa-lib
                             #:model-path sherpa-model
                             #:tokens-path sherpa-tokens))
     'sherpa-onnx]
    [(resolve-executable-bin edge-tts-bin)
     'edge-tts]
    [(and (resolve-executable-bin piper-bin)
          (non-empty-str? piper-model)
          (file-exists? piper-model))
     'piper]
    [(resolve-executable-bin say-bin)
     'macos-say]
    [else #f]))

(define (invoke-runner runner bin args stdin-text timeout-secs)
  (cond
    [(not runner)
     (default-process-runner bin args #:stdin-text stdin-text #:timeout-secs timeout-secs)]
    [(procedure-arity-includes? runner 3)
     (runner bin args stdin-text)]
    [else
     (runner bin args)]))

(define (backend-mime-type backend file-format)
  (case backend
    [(edge-native edge-tts) "audio/mpeg"]
    [(sherpa-onnx piper) "audio/wav"]
    [(macos-say) (if (equal? file-format "WAVE") "audio/wav" "audio/aiff")]
    [else #f]))

(define (read-generated-audio out-str backend file-format)
  (cond
    [(or (not out-str) (not (file-exists? out-str)))
     (values #f #f "TTS backend did not produce output file.")]
    [else
     (define sz (file-size out-str))
     (cond
       [(<= sz 0)
        (values #f #f "TTS backend produced an empty audio file.")]
       [(> sz max-audio-output-bytes)
        (values #f #f "TTS audio output exceeds 10 MB limit.")]
       [else
        (values (file->bytes out-str) (backend-mime-type backend file-format) #f)])]))

(define (tts-speak text
                   #:backend [backend 'macos-say]
                   #:voice [voice #f]
                   #:out-file [out-file #f]
                   #:rate [rate #f]
                   #:file-format [file-format #f]
                   #:data-format [data-format #f]
                   #:say-bin [say-bin (default-say-bin)]
                   #:edge-tts-bin [edge-tts-bin (default-edge-tts-bin)]
                   #:edge-native? [edge-native? (default-edge-native-enabled?)]
                   #:edge-native-host [edge-native-host (default-edge-native-host)]
                   #:edge-native-port [edge-native-port (default-edge-native-port)]
                   #:edge-native-tls? [edge-native-tls? (default-edge-native-tls?)]
                   #:sherpa-lib [sherpa-lib (default-sherpa-lib-path)]
                   #:sherpa-model [sherpa-model (default-sherpa-model-path)]
                   #:sherpa-tokens [sherpa-tokens (default-sherpa-tokens-path sherpa-model)]
                   #:sherpa-data-dir [sherpa-data-dir (default-sherpa-data-dir)]
                   #:sherpa-provider [sherpa-provider (default-sherpa-provider)]
                   #:sherpa-num-threads [sherpa-num-threads (default-sherpa-num-threads)]
                   #:sherpa-generate-fn [sherpa-generate-fn #f]
                   #:piper-bin [piper-bin (default-piper-bin)]
                   #:piper-model [piper-model (default-piper-model-path)]
                   #:timeout-secs [timeout-secs (default-tts-timeout-secs)]
                   #:collect-bytes? [collect-bytes? #f]
                   #:runner [runner #f])
  (define out-str (and (non-empty-str? out-file) (ensure-path-string out-file)))
  (define text-str (if (string? text) text (format "~a" text)))
  (define req-backend (normalize-backend-sym backend))
  (define resolved-backend
    (if (eq? req-backend 'auto)
        (resolve-auto-backend #:say-bin say-bin
                              #:edge-tts-bin edge-tts-bin
                              #:piper-bin piper-bin
                              #:piper-model piper-model
                              #:edge-native? edge-native?
                              #:sherpa-lib sherpa-lib
                              #:sherpa-model sherpa-model
                              #:sherpa-tokens sherpa-tokens
                              #:sherpa-generate-fn sherpa-generate-fn)
        req-backend))
  (cond
    [(not resolved-backend)
     (tts-result #f 'auto out-str
                 "No local TTS backend is available (checked edge-native [opt-in], sherpa-onnx, edge-tts, piper, macos-say)."
                 #f #f)]
    [(contains-nul? text-str)
     (tts-result #f resolved-backend out-str "TTS text must not contain NUL bytes." #f #f)]
    [(string=? (string-trim text-str) "")
     (tts-result #f resolved-backend out-str "TTS text is empty." #f #f)]
    [(and rate (not (valid-rate-multiplier? rate)))
     (tts-result #f resolved-backend out-str
                 "TTS rate must be a finite number between 0.5 and 2.0."
                 #f #f)]
    [(eq? resolved-backend 'edge-native)
     (define res
       (edge-native-synthesize text-str
                               #:voice (or voice default-edge-native-voice)
                               #:rate rate
                               #:out-file out-str
                               #:host edge-native-host
                               #:port edge-native-port
                               #:tls? edge-native-tls?
                               #:timeout-secs timeout-secs))
     (if (and (tts-result-ok? res) out-str (not collect-bytes?))
         (tts-result #t 'edge-native out-str #f #f #f)
         res)]
    [(eq? resolved-backend 'sherpa-onnx)
     (define res
       (sherpa-onnx-synthesize text-str
                               #:voice voice
                               #:rate rate
                               #:out-file out-str
                               #:lib-path sherpa-lib
                               #:model-path sherpa-model
                               #:tokens-path sherpa-tokens
                               #:data-dir sherpa-data-dir
                               #:provider sherpa-provider
                               #:num-threads sherpa-num-threads
                               #:generate-fn sherpa-generate-fn))
     (if (and (tts-result-ok? res) out-str (not collect-bytes?))
         (tts-result #t 'sherpa-onnx out-str #f #f #f)
         res)]
    [(memq resolved-backend '(macos-say edge-tts piper))
     (with-handlers ([exn:fail:user?
                      (lambda (e)
                        (tts-result #f resolved-backend out-str (exn-message e) #f #f))])
       (define-values (tool-name bin args stdin-text)
         (case resolved-backend
           [(macos-say)
            (define say-wpm
              (and rate (max 80 (min 450 (inexact->exact (round (* 180 rate)))))))
            (values "say"
                    say-bin
                    (build-say-args text-str
                                    #:voice voice
                                    #:out-file out-str
                                    #:rate say-wpm
                                    #:file-format file-format
                                    #:data-format data-format)
                    #f)]
           [(edge-tts)
            (unless out-str
              (raise-user-error 'tts-speak "TTS backend 'edge-tts' requires #:out-file."))
            (values "edge-tts"
                    edge-tts-bin
                    (build-edge-tts-args text-str
                                         #:voice voice
                                         #:out-file out-str
                                         #:rate rate)
                    #f)]
           [(piper)
            (unless out-str
              (raise-user-error 'tts-speak "TTS backend 'piper' requires #:out-file."))
            (unless (non-empty-str? piper-model)
              (raise-user-error 'tts-speak "TTS backend 'piper' requires LSL_PIPER_MODEL or #:piper-model."))
            (when (and (not runner) (not (file-exists? piper-model)))
              (raise-user-error 'tts-speak "Piper model file not found: ~a" piper-model))
            (values "piper"
                    piper-bin
                    (build-piper-args #:model piper-model
                                      #:out-file out-str
                                      #:rate rate)
                    text-str)]))
       (define-values (code out err)
         (invoke-runner runner bin args stdin-text timeout-secs))
       (cond
         [(not (zero? code))
          (tts-result #f resolved-backend out-str (format-proc-error tool-name code out err) #f #f)]
         [collect-bytes?
          (define-values (audio-bytes mime-type read-err)
            (read-generated-audio out-str resolved-backend file-format))
          (if read-err
              (tts-result #f resolved-backend out-str read-err #f #f)
              (tts-result #t resolved-backend out-str #f audio-bytes mime-type))]
         [else
          (tts-result #t resolved-backend out-str #f #f #f)]))]
    [(eq? resolved-backend 'kokoro)
     (tts-result #f
                 resolved-backend
                 out-str
                 (format "TTS backend '~a' is not yet implemented (planned ONNX backend)." resolved-backend)
                 #f
                 #f)]
    [else
     (tts-result #f
                 resolved-backend
                 out-str
                 (format "Unsupported TTS backend: ~a" resolved-backend)
                 #f
                 #f)]))

(define (tts-synthesize text
                        #:backend [backend 'auto]
                        #:voice [voice #f]
                        #:rate [rate #f]
                        #:say-bin [say-bin (default-say-bin)]
                        #:edge-tts-bin [edge-tts-bin (default-edge-tts-bin)]
                        #:edge-native? [edge-native? (default-edge-native-enabled?)]
                        #:edge-native-host [edge-native-host (default-edge-native-host)]
                        #:edge-native-port [edge-native-port (default-edge-native-port)]
                        #:edge-native-tls? [edge-native-tls? (default-edge-native-tls?)]
                        #:sherpa-lib [sherpa-lib (default-sherpa-lib-path)]
                        #:sherpa-model [sherpa-model (default-sherpa-model-path)]
                        #:sherpa-tokens [sherpa-tokens (default-sherpa-tokens-path sherpa-model)]
                        #:sherpa-data-dir [sherpa-data-dir (default-sherpa-data-dir)]
                        #:sherpa-provider [sherpa-provider (default-sherpa-provider)]
                        #:sherpa-num-threads [sherpa-num-threads (default-sherpa-num-threads)]
                        #:sherpa-generate-fn [sherpa-generate-fn #f]
                        #:piper-bin [piper-bin (default-piper-bin)]
                        #:piper-model [piper-model (default-piper-model-path)]
                        #:timeout-secs [timeout-secs (default-tts-timeout-secs)]
                        #:runner [runner #f])
  (define req-backend (normalize-backend-sym backend))
  (define resolved-backend
    (if (eq? req-backend 'auto)
        (resolve-auto-backend #:say-bin say-bin
                              #:edge-tts-bin edge-tts-bin
                              #:piper-bin piper-bin
                              #:piper-model piper-model
                              #:edge-native? edge-native?
                              #:sherpa-lib sherpa-lib
                              #:sherpa-model sherpa-model
                              #:sherpa-tokens sherpa-tokens
                              #:sherpa-generate-fn sherpa-generate-fn)
        req-backend))
  (cond
    [(not resolved-backend)
     (tts-result #f 'auto #f
                 "No local TTS backend is available (checked edge-native [opt-in], sherpa-onnx, edge-tts, piper, macos-say)."
                 #f #f)]
    [(eq? resolved-backend 'edge-native)
     (tts-speak text
                #:backend 'edge-native
                #:voice voice
                #:rate rate
                #:edge-native-host edge-native-host
                #:edge-native-port edge-native-port
                #:edge-native-tls? edge-native-tls?
                #:timeout-secs timeout-secs
                #:collect-bytes? #t)]
    [(eq? resolved-backend 'sherpa-onnx)
     (tts-speak text
                #:backend 'sherpa-onnx
                #:voice voice
                #:rate rate
                #:sherpa-lib sherpa-lib
                #:sherpa-model sherpa-model
                #:sherpa-tokens sherpa-tokens
                #:sherpa-data-dir sherpa-data-dir
                #:sherpa-provider sherpa-provider
                #:sherpa-num-threads sherpa-num-threads
                #:sherpa-generate-fn sherpa-generate-fn
                #:collect-bytes? #t)]
    [(not (memq resolved-backend '(macos-say edge-tts piper)))
     (tts-speak text
                #:backend resolved-backend
                #:voice voice
                #:rate rate
                #:say-bin say-bin
                #:edge-tts-bin edge-tts-bin
                #:edge-native? edge-native?
                #:edge-native-host edge-native-host
                #:edge-native-port edge-native-port
                #:edge-native-tls? edge-native-tls?
                #:sherpa-lib sherpa-lib
                #:sherpa-model sherpa-model
                #:sherpa-tokens sherpa-tokens
                #:sherpa-data-dir sherpa-data-dir
                #:sherpa-provider sherpa-provider
                #:sherpa-num-threads sherpa-num-threads
                #:sherpa-generate-fn sherpa-generate-fn
                #:piper-bin piper-bin
                #:piper-model piper-model
                #:timeout-secs timeout-secs
                #:runner runner)]
    [else
     (define template
       (if (eq? resolved-backend 'edge-tts)
           "lsl-tts-~a.mp3"
           "lsl-tts-~a.wav"))
     (define tmp-file (make-temporary-file template))
     (define tmp-str (path->string tmp-file))
     (dynamic-wind
       void
       (lambda ()
         (define res
           (tts-speak text
                      #:backend resolved-backend
                      #:voice voice
                      #:out-file tmp-str
                      #:rate rate
                      #:file-format (and (eq? resolved-backend 'macos-say) "WAVE")
                      #:data-format (and (eq? resolved-backend 'macos-say) "LEI16@22050")
                      #:say-bin say-bin
                      #:edge-tts-bin edge-tts-bin
                      #:piper-bin piper-bin
                      #:piper-model piper-model
                      #:timeout-secs timeout-secs
                      #:collect-bytes? #t
                      #:runner runner))
         (tts-result (tts-result-ok? res)
                     (tts-result-backend res)
                     #f
                     (tts-result-error res)
                     (tts-result-audio-bytes res)
                     (tts-result-mime-type res)))
       (lambda ()
         (when (file-exists? tmp-file)
           (with-handlers ([exn:fail:filesystem? void])
             (delete-file tmp-file)))))]))
