#lang racket/base

;; Optional local neural TTS backend using Sherpa-ONNX C API via ffi/unsafe.
;;
;; Strictly lazy-loaded: importing this module never opens the native shared
;; library at require time. If libsherpa-onnx-c-api or model assets are absent
;; (or blocked by OS policy such as Windows WDAC), all entry points return a
;; structured (tts-result #f 'sherpa-onnx ...) fallback without crashing.

(require ffi/unsafe
         racket/bytes
         racket/file
         racket/path
         racket/string
         "tts-types.rkt")

(provide
 default-sherpa-lib-path
 default-sherpa-model-path
 default-sherpa-tokens-path
 default-sherpa-data-dir
 default-sherpa-provider
 default-sherpa-num-threads
 valid-sherpa-path?
 valid-sherpa-voice?
 float-sample->int16
 float-samples->pcm16-bytes
 pcm16->wav-bytes
 float-samples->wav-bytes
 sherpa-onnx-available?
 sherpa-onnx-ready?
 sherpa-onnx-synthesize)

;; ---------------------------------------------------------------------------
;; Environment Defaults & Validation Helpers
;; ---------------------------------------------------------------------------

(define default-sherpa-lib-name "libsherpa-onnx-c-api")
(define max-wav-output-bytes (* 10 1024 1024))

(define (ensure-path-string p)
  (if (path? p) (path->string p) p))

(define (non-empty-env name)
  (define raw (getenv name))
  (and (string? raw)
       (let ([trimmed (string-trim raw)])
         (and (not (string=? trimmed "")) trimmed))))

(define (default-sherpa-lib-path)
  (or (non-empty-env "LSL_SHERPA_LIB") default-sherpa-lib-name))

(define (default-sherpa-model-path)
  (non-empty-env "LSL_SHERPA_MODEL"))

(define (default-sherpa-tokens-path [model-path #f])
  (or (non-empty-env "LSL_SHERPA_TOKENS")
      (and model-path
           (let* ([p (ensure-path-string model-path)]
                  [dir (and (string? p)
                            (not (string=? (string-trim p) ""))
                            (path-only (string->path p)))])
             (and dir
                  (let ([candidate (build-path dir "tokens.txt")])
                    (and (file-exists? candidate)
                         (path->string candidate))))))))

(define (default-sherpa-data-dir)
  (or (non-empty-env "LSL_SHERPA_DATA_DIR") ""))

(define (default-sherpa-provider)
  (or (non-empty-env "LSL_SHERPA_PROVIDER") "cpu"))

(define (default-sherpa-num-threads)
  (define raw (non-empty-env "LSL_SHERPA_THREADS"))
  (define parsed (and raw (string->number raw)))
  (if (and parsed (exact-integer? parsed) (<= 1 parsed 32))
      parsed
      2))

(define (contains-nul? s)
  (for/or ([c (in-string s)])
    (char=? c #\nul)))

(define (valid-sherpa-path? p)
  (and p
       (let ([s (ensure-path-string p)])
         (and (string? s)
              (let ([trimmed (string-trim s)])
                (and (not (string=? trimmed ""))
                     (not (contains-nul? trimmed))
                     (not (string-contains? trimmed "\r"))
                     (not (string-contains? trimmed "\n"))
                     (not (char=? (string-ref trimmed 0) #\-))))))))

(define (valid-sherpa-voice? v)
  (cond
    [(exact-nonnegative-integer? v) #t]
    [(string? v)
     (and (not (contains-nul? v))
          (not (string-contains? v "\r"))
          (not (string-contains? v "\n"))
          (let ([trimmed (string-trim v)])
            (and (not (string=? trimmed ""))
                 (<= (string-length trimmed) 64)
                 (not (char=? (string-ref trimmed 0) #\-))
                 (not (string-contains? trimmed "/"))
                 (not (string-contains? trimmed "\\"))
                 (regexp-match? #px"^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$" trimmed))))]
    [else #f]))

(define (valid-speed? speed)
  (and (rational? speed)
       (<= 0.5 speed 2.0)))

;; ---------------------------------------------------------------------------
;; Pure Racket Float32 PCM -> 16-bit Little-Endian WAV Encoder
;; ---------------------------------------------------------------------------

(define (uint16-le n)
  (integer->integer-bytes (bitwise-and n #xffff) 2 #f #f))

(define (uint32-le n)
  (integer->integer-bytes (bitwise-and n #xffffffff) 4 #f #f))

(define (float-sample->int16 x)
  (cond
    [(not (rational? x)) 0]
    [else
     (define clamped (max -1.0 (min 1.0 (exact->inexact x))))
     (define scaled
       (if (< clamped 0.0)
           (inexact->exact (round (* clamped 32768.0)))
           (inexact->exact (round (* clamped 32767.0)))))
     (max -32768 (min 32767 scaled))]))

(define (float-samples->pcm16-bytes samples)
  (define sample-vec
    (cond
      [(vector? samples) samples]
      [(list? samples) (list->vector samples)]
      [else (raise-argument-error 'float-samples->pcm16-bytes "(or/c vector? list?)" samples)]))
  (define n (vector-length sample-vec))
  (define out (make-bytes (* n 2)))
  (for ([i (in-range n)])
    (define s16 (float-sample->int16 (vector-ref sample-vec i)))
    (define u16 (if (< s16 0) (+ s16 65536) s16))
    (bytes-set! out (* i 2) (bitwise-and u16 #xff))
    (bytes-set! out (+ (* i 2) 1) (bitwise-and (arithmetic-shift u16 -8) #xff)))
  out)

(define (pcm16->wav-bytes pcm-bytes
                          #:sample-rate [sample-rate 22050]
                          #:channels [channels 1])
  (unless (bytes? pcm-bytes)
    (raise-argument-error 'pcm16->wav-bytes "bytes?" pcm-bytes))
  (unless (even? (bytes-length pcm-bytes))
    (raise-user-error 'pcm16->wav-bytes "PCM16 payload must have an even byte length."))
  (unless (and (exact-integer? sample-rate) (<= 8000 sample-rate 192000))
    (raise-user-error 'pcm16->wav-bytes "Invalid WAV sample rate: ~s" sample-rate))
  (unless (and (exact-integer? channels) (<= 1 channels 2))
    (raise-user-error 'pcm16->wav-bytes "Invalid WAV channel count: ~s" channels))
  (define data-len (bytes-length pcm-bytes))
  (define byte-rate (* sample-rate channels 2))
  (define block-align (* channels 2))
  (bytes-append
   #"RIFF"
   (uint32-le (+ 36 data-len))
   #"WAVE"
   #"fmt "
   (uint32-le 16)
   (uint16-le 1)
   (uint16-le channels)
   (uint32-le sample-rate)
   (uint32-le byte-rate)
   (uint16-le block-align)
   (uint16-le 16)
   #"data"
   (uint32-le data-len)
   pcm-bytes))

(define (float-samples->wav-bytes samples
                                  #:sample-rate [sample-rate 22050]
                                  #:channels [channels 1])
  (pcm16->wav-bytes (float-samples->pcm16-bytes samples)
                    #:sample-rate sample-rate
                    #:channels channels))

;; ---------------------------------------------------------------------------
;; Sherpa-ONNX C API Struct Layouts & Strictly Lazy FFI Binding
;; ---------------------------------------------------------------------------

(define-cstruct _SherpaOnnxOfflineTtsVitsModelConfig
  ([model _string/utf-8]
   [lexicon _string/utf-8]
   [tokens _string/utf-8]
   [data_dir _string/utf-8]
   [noise_scale _float]
   [noise_scale_w _float]
   [length_scale _float]
   [dict_dir _string/utf-8]))

(define-cstruct _SherpaOnnxOfflineTtsMatchaModelConfig
  ([acoustic_model _string/utf-8]
   [vocoder _string/utf-8]
   [lexicon _string/utf-8]
   [tokens _string/utf-8]
   [data_dir _string/utf-8]
   [noise_scale _float]
   [length_scale _float]
   [dict_dir _string/utf-8]))

(define-cstruct _SherpaOnnxOfflineTtsKokoroModelConfig
  ([model _string/utf-8]
   [voices _string/utf-8]
   [tokens _string/utf-8]
   [data_dir _string/utf-8]
   [length_scale _float]
   [dict_dir _string/utf-8]
   [lexicon _string/utf-8]
   [lang _string/utf-8]))

(define-cstruct _SherpaOnnxOfflineTtsModelConfig
  ([vits _SherpaOnnxOfflineTtsVitsModelConfig]
   [num_threads _int32]
   [debug _int32]
   [provider _string/utf-8]
   [matcha _SherpaOnnxOfflineTtsMatchaModelConfig]
   [kokoro _SherpaOnnxOfflineTtsKokoroModelConfig]))

(define-cstruct _SherpaOnnxOfflineTtsConfig
  ([model _SherpaOnnxOfflineTtsModelConfig]
   [rule_fsts _string/utf-8]
   [max_num_sentences _int32]
   [rule_fars _string/utf-8]
   [silence_scale _float]))

(define-cstruct _SherpaOnnxGeneratedAudio
  ([samples _pointer]
   [n _int32]
   [sample_rate _int32]))

(define _SherpaOnnxOfflineTts-ptr (_cpointer/null 'SherpaOnnxOfflineTts))

(define (load-sherpa-lib [lib-name (default-sherpa-lib-path)])
  (cond
    [(not (valid-sherpa-path? lib-name)) #f]
    [else
     (with-handlers ([exn:fail? (lambda (_) #f)])
       (ffi-lib (string-trim (ensure-path-string lib-name))
                #:fail (lambda () #f)))]))

(define (resolve-sherpa-bindings lib)
  (and lib
       (let ([create-fn
              (get-ffi-obj "SherpaOnnxCreateOfflineTts"
                           lib
                           (_fun _SherpaOnnxOfflineTtsConfig-pointer
                                 -> _SherpaOnnxOfflineTts-ptr)
                           (lambda () #f))]
             [generate-fn
              (get-ffi-obj "SherpaOnnxOfflineTtsGenerate"
                           lib
                           (_fun _SherpaOnnxOfflineTts-ptr
                                 _string/utf-8
                                 _int32
                                 _float
                                 -> _SherpaOnnxGeneratedAudio-pointer/null)
                           (lambda () #f))]
             [destroy-audio-fn
              (get-ffi-obj "SherpaOnnxDestroyOfflineTtsGeneratedAudio"
                           lib
                           (_fun _SherpaOnnxGeneratedAudio-pointer -> _void)
                           (lambda () #f))]
             [destroy-tts-fn
              (get-ffi-obj "SherpaOnnxDestroyOfflineTts"
                           lib
                           (_fun _SherpaOnnxOfflineTts-ptr -> _void)
                           (lambda () #f))])
         (and create-fn
              generate-fn
              destroy-audio-fn
              destroy-tts-fn
              (hasheq 'create create-fn
                      'generate generate-fn
                      'destroy-audio destroy-audio-fn
                      'destroy-tts destroy-tts-fn)))))

(define (sherpa-onnx-available? #:lib-path [lib-path (default-sherpa-lib-path)])
  (not (not (resolve-sherpa-bindings (load-sherpa-lib lib-path)))))

(define (sherpa-onnx-ready? #:lib-path [lib-path (default-sherpa-lib-path)]
                            #:model-path [model-path (default-sherpa-model-path)]
                            #:tokens-path [tokens-path (default-sherpa-tokens-path model-path)])
  (and (valid-sherpa-path? model-path)
       (file-exists? (string-trim (ensure-path-string model-path)))
       (valid-sherpa-path? tokens-path)
       (file-exists? (string-trim (ensure-path-string tokens-path)))
       (sherpa-onnx-available? #:lib-path lib-path)))

(define (make-vits-tts-config #:model-path model-path
                              #:tokens-path tokens-path
                              #:data-dir [data-dir ""]
                              #:provider [provider "cpu"]
                              #:num-threads [num-threads 2])
  (define vits
    (make-SherpaOnnxOfflineTtsVitsModelConfig
     model-path
     ""
     tokens-path
     (or data-dir "")
     0.667
     0.8
     1.0
     ""))
  (define empty-matcha
    (make-SherpaOnnxOfflineTtsMatchaModelConfig "" "" "" "" "" 0.667 1.0 ""))
  (define empty-kokoro
    (make-SherpaOnnxOfflineTtsKokoroModelConfig "" "" "" "" 1.0 "" "" ""))
  (define model-cfg
    (make-SherpaOnnxOfflineTtsModelConfig
     vits
     num-threads
     0
     (or provider "cpu")
     empty-matcha
     empty-kokoro))
  (make-SherpaOnnxOfflineTtsConfig model-cfg "" 1 "" 0.2))

(define (invoke-native-sherpa bindings
                              #:text text-str
                              #:model-path model-path
                              #:tokens-path tokens-path
                              #:data-dir data-dir
                              #:provider provider
                              #:num-threads num-threads
                              #:speaker-id sid
                              #:speed speed)
  (define cfg
    (make-vits-tts-config #:model-path model-path
                          #:tokens-path tokens-path
                          #:data-dir data-dir
                          #:provider provider
                          #:num-threads num-threads))
  (define create-fn (hash-ref bindings 'create))
  (define generate-fn (hash-ref bindings 'generate))
  (define destroy-audio-fn (hash-ref bindings 'destroy-audio))
  (define destroy-tts-fn (hash-ref bindings 'destroy-tts))
  (define tts-ptr (create-fn cfg))
  (unless tts-ptr
    (error 'sherpa-onnx-synthesize
           "SherpaOnnxCreateOfflineTts returned NULL for model ~a"
           model-path))
  (dynamic-wind
    void
    (lambda ()
      (define audio-ptr (generate-fn tts-ptr text-str sid (exact->inexact speed)))
      (unless audio-ptr
        (error 'sherpa-onnx-synthesize "SherpaOnnxOfflineTtsGenerate returned NULL."))
      (dynamic-wind
        void
        (lambda ()
          (define n (SherpaOnnxGeneratedAudio-n audio-ptr))
          (define sr (SherpaOnnxGeneratedAudio-sample_rate audio-ptr))
          (define samples-ptr (SherpaOnnxGeneratedAudio-samples audio-ptr))
          (unless (and samples-ptr (> n 0) (> sr 0))
            (error 'sherpa-onnx-synthesize "Sherpa-ONNX returned empty audio samples."))
          (when (> (* n 2) max-wav-output-bytes)
            (error 'sherpa-onnx-synthesize "Sherpa-ONNX audio exceeds 10 MB limit."))
          (define samples-vec
            (for/vector #:length n ([i (in-range n)])
              (ptr-ref samples-ptr _float i)))
          (values samples-vec sr))
        (lambda ()
          (destroy-audio-fn audio-ptr))))
    (lambda ()
      (destroy-tts-fn tts-ptr))))

(define (resolve-speaker-id voice speaker-id)
  (cond
    [(exact-nonnegative-integer? speaker-id) speaker-id]
    [(exact-nonnegative-integer? voice) voice]
    [(string? voice)
     (define trimmed (string-trim voice))
     (define parsed (string->number trimmed))
     (if (and parsed (exact-nonnegative-integer? parsed))
         parsed
         0)]
    [else 0]))

(define (sherpa-onnx-synthesize text
                                #:voice [voice #f]
                                #:speaker-id [speaker-id #f]
                                #:rate [rate #f]
                                #:out-file [out-file #f]
                                #:lib-path [lib-path (default-sherpa-lib-path)]
                                #:model-path [model-path (default-sherpa-model-path)]
                                #:tokens-path [tokens-path (default-sherpa-tokens-path model-path)]
                                #:data-dir [data-dir (default-sherpa-data-dir)]
                                #:provider [provider (default-sherpa-provider)]
                                #:num-threads [num-threads (default-sherpa-num-threads)]
                                #:generate-fn [generate-fn #f])
  (define out-str (and out-file (ensure-path-string out-file)))
  (define text-str (if (string? text) text (format "~a" text)))
  (with-handlers ([exn:fail?
                   (lambda (e)
                     (tts-result #f 'sherpa-onnx out-str (exn-message e) #f #f))])
    (cond
      [(contains-nul? text-str)
       (tts-result #f 'sherpa-onnx out-str "TTS text must not contain NUL bytes." #f #f)]
      [(string=? (string-trim text-str) "")
       (tts-result #f 'sherpa-onnx out-str "TTS text is empty." #f #f)]
      [(and out-str (not (valid-sherpa-path? out-str)))
       (tts-result #f 'sherpa-onnx out-str (format "Invalid sherpa-onnx output path: ~s" out-str) #f #f)]
      [(and voice (not (valid-sherpa-voice? voice)))
       (tts-result #f 'sherpa-onnx out-str (format "Invalid sherpa-onnx voice: ~s" voice) #f #f)]
      [(and speaker-id (not (exact-nonnegative-integer? speaker-id)))
       (tts-result #f 'sherpa-onnx out-str (format "Invalid sherpa-onnx speaker-id: ~s" speaker-id) #f #f)]
      [(and rate (not (valid-speed? rate)))
       (tts-result #f 'sherpa-onnx out-str "TTS rate must be a finite number between 0.5 and 2.0." #f #f)]
      [else
       (define effective-speed (or rate 1.0))
       (define effective-sid (resolve-speaker-id voice speaker-id))
       (cond
         [generate-fn
          (define-values (samples sample-rate)
            (generate-fn text-str effective-sid effective-speed))
          (define wav-bytes (float-samples->wav-bytes samples #:sample-rate sample-rate))
          (when (> (bytes-length wav-bytes) max-wav-output-bytes)
            (error 'sherpa-onnx-synthesize "Sherpa-ONNX WAV output exceeds 10 MB limit."))
          (when out-str
            (display-to-file wav-bytes out-str #:exists 'truncate/replace))
          (tts-result #t 'sherpa-onnx out-str #f wav-bytes "audio/wav")]
         [(not (valid-sherpa-path? model-path))
          (tts-result #f 'sherpa-onnx out-str
                      "Sherpa-ONNX backend is not configured (missing LSL_SHERPA_MODEL or #:model-path)."
                      #f #f)]
         [(not (file-exists? (string-trim (ensure-path-string model-path))))
          (tts-result #f 'sherpa-onnx out-str
                      (format "Sherpa-ONNX model file not found: ~a" model-path)
                      #f #f)]
         [(not (and (valid-sherpa-path? tokens-path)
                    (file-exists? (string-trim (ensure-path-string tokens-path)))))
          (tts-result #f 'sherpa-onnx out-str
                      "Sherpa-ONNX tokens file not found (set LSL_SHERPA_TOKENS or place tokens.txt alongside model)."
                      #f #f)]
         [else
          (define lib (load-sherpa-lib lib-path))
          (define bindings (resolve-sherpa-bindings lib))
          (cond
            [(not bindings)
             (tts-result #f 'sherpa-onnx out-str
                         (format "Sherpa-ONNX shared library is not available (~a)." lib-path)
                         #f #f)]
            [else
             (define-values (samples sample-rate)
               (invoke-native-sherpa bindings
                                     #:text text-str
                                     #:model-path (string-trim (ensure-path-string model-path))
                                     #:tokens-path (string-trim (ensure-path-string tokens-path))
                                     #:data-dir data-dir
                                     #:provider provider
                                     #:num-threads num-threads
                                     #:speaker-id effective-sid
                                     #:speed effective-speed))
             (define wav-bytes (float-samples->wav-bytes samples #:sample-rate sample-rate))
             (when out-str
               (display-to-file wav-bytes out-str #:exists 'truncate/replace))
             (tts-result #t 'sherpa-onnx out-str #f wav-bytes "audio/wav")])])])))
