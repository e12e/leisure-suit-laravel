#lang racket/base

(require racket/file
         racket/port
         "../../core/world.rkt"
         "../../core/actions.rkt"
         "../../core/rulebooks.rkt"
         "../../core/parser.rkt"
         "stt.rkt"
         "intent.rkt"
         "tts.rkt")

(provide
 run-nl-turn
 run-voice-turn
 make-server-intent-handler
 make-server-voice-handler)

;; ---------------------------------------------------------------------------
;; Intent & STT Normalization Helpers
;; ---------------------------------------------------------------------------

(define (deterministic-intent state text)
  (define res (parse-command state text))
  (cond
    [(parse-ok? res)
     (intent-result #t (parse-ok-action res) 'deterministic-fallback #f #f)]
    [(parse-ambiguous? res)
     (intent-result #f #f 'rejected #f (parse-ambiguous-prompt res))]
    [(parse-error? res)
     (intent-result #f #f 'rejected #f (parse-error-message res))]
    [else
     (intent-result #f #f 'rejected #f "Could not parse command.")]))

(define (resolve-intent state text use-llm? intent-fn)
  (cond
    [intent-fn
     (define out (intent-fn state text))
     (cond
       [(intent-result? out) out]
       [(action? out) (intent-result #t out 'custom #f #f)]
       [(not out) (intent-result #f #f 'rejected #f "Could not parse intent.")]
       [else (intent-result #f #f 'rejected #f "Unexpected intent handler output.")])]
    [use-llm?
     (parse-intent-with-llm state text)]
    [else
     (deterministic-intent state text)]))

(define (normalize-stt-result raw)
  (cond
    [(stt-result? raw) raw]
    [(string? raw) (stt-result #t raw #f)]
    [(not raw) (stt-result #f "" "Speech transcription failed.")]
    [else (stt-result #f "" "Unexpected STT handler output.")]))

(define (turn->action-result fallback-state turn)
  (define res (hash-ref turn 'result #f))
  (if (action-result? res)
      res
      (action-result #f
                     (hash-ref turn 'status 400)
                     fallback-state
                     (hash-ref turn 'messages '())
                     '()
                     (build-scene-data fallback-state))))

;; ---------------------------------------------------------------------------
;; NL & Voice Turn Pipelines
;; ---------------------------------------------------------------------------

(define (run-nl-turn state text
                     #:use-llm? [use-llm? #t]
                     #:intent-fn [intent-fn #f]
                     #:tts? [tts? #f]
                     #:tts-fn [tts-fn #f])
  (define ires (resolve-intent state text use-llm? intent-fn))
  (cond
    [(not (intent-result-ok? ires))
     (hasheq 'ok #f
             'status 400
             'intent ires
             'result #f
             'tts #f
             'messages (list (or (intent-result-error ires) "Could not understand command."))
             'state state)]
    [else
     (define act (intent-result-action ires))
     ;; Guaranteed deterministic gate: every action passes Before/Check/Instead/Carry out/Report.
     (define res (execute-action state act))
     (define msgs (action-result-messages res))
     (define spoken-text (str-join msgs " "))
     (define tts-res
       (if (and tts? (not (string=? (str-trim spoken-text) "")))
           ((or tts-fn tts-speak) spoken-text)
           #f))
     (hasheq 'ok (action-result-ok? res)
             'status (action-result-status res)
             'intent ires
             'result res
             'tts tts-res
             'messages msgs
             'state (action-result-state res))]))

(define (run-voice-turn state audio-path
                        #:stt-fn [stt-fn #f]
                        #:intent-fn [intent-fn #f]
                        #:use-llm? [use-llm? #t]
                        #:tts? [tts? #f]
                        #:tts-fn [tts-fn #f])
  (define sres
    (normalize-stt-result
     (if stt-fn
         (stt-fn audio-path)
         (transcribe-audio audio-path))))
  (define transcript (or (stt-result-text sres) ""))
  (cond
    [(or (not (stt-result-ok? sres))
         (string=? (str-trim transcript) ""))
     (define err-msg
       (if (not (stt-result-ok? sres))
           (or (stt-result-error sres) "Speech transcription failed.")
           "No speech detected in audio."))
     (hasheq 'ok #f
             'status 422
             'stt sres
             'intent #f
             'result #f
             'tts #f
             'messages (list err-msg)
             'state state)]
    [else
     (define nl-res
       (run-nl-turn state
                    transcript
                    #:use-llm? use-llm?
                    #:intent-fn intent-fn
                    #:tts? tts?
                    #:tts-fn tts-fn))
     (hash-set nl-res 'stt sres)]))

;; ---------------------------------------------------------------------------
;; Server Handler Adapters
;; ---------------------------------------------------------------------------

(define (make-server-intent-handler #:use-llm? [use-llm? #t]
                                     #:intent-fn [intent-fn #f]
                                     #:tts? [tts? #f]
                                     #:tts-fn [tts-fn #f])
  (lambda (state text)
    (define turn
      (run-nl-turn state
                   text
                   #:use-llm? use-llm?
                   #:intent-fn intent-fn
                   #:tts? tts?
                   #:tts-fn tts-fn))
    (turn->action-result state turn)))

(define (make-server-voice-handler #:stt-fn [stt-fn #f]
                                    #:intent-fn [intent-fn #f]
                                    #:use-llm? [use-llm? #t]
                                    #:tts? [tts? #f]
                                    #:tts-fn [tts-fn #f])
  (lambda (state audio-bytes)
    (cond
      [(or (not audio-bytes)
           (not (bytes? audio-bytes))
           (zero? (bytes-length audio-bytes)))
       (action-result #f
                      400
                      state
                      (list "Empty audio payload.")
                      '()
                      (build-scene-data state))]
      [else
       (define tmp-audio (make-temporary-file "lsl-voice-~a.wav"))
       (dynamic-wind
         void
         (lambda ()
           (call-with-output-file tmp-audio
             (lambda (out) (write-bytes audio-bytes out))
             #:exists 'truncate/replace)
           (define turn
             (run-voice-turn state
                             (path->string tmp-audio)
                             #:stt-fn stt-fn
                             #:intent-fn intent-fn
                             #:use-llm? use-llm?
                             #:tts? tts?
                             #:tts-fn tts-fn))
           (turn->action-result state turn))
         (lambda ()
           (when (file-exists? tmp-audio)
             (with-handlers ([exn:fail:filesystem? void])
               (delete-file tmp-audio)))))])))
