#lang racket/base

(require racket/cmdline
         (only-in "../core/world.rkt" make-initial-state world-state-current-room)
         (only-in "../examples/leftys-crud-bar.lsl" world-spec)
         "../adapters/ai/stt.rkt"
         "../adapters/ai/intent.rkt"
         "../adapters/ai/tts.rkt"
         "../adapters/ai/pipeline.rkt")

(module+ main
  (define audio-path #f)
  (define text-cmd #f)
  (define tts-enabled? #f)
  (define use-llm? #t)

  (command-line
   #:program "voice_smoke"
   #:once-each
   [("--audio") path
                "Audio file path to transcribe and execute via whisper-cli"
                (set! audio-path path)]
   [("--text") cmd
               "Natural-language text command to execute (default: \"look\")"
               (set! text-cmd cmd)]
   [("--tts") "Speak action output via macOS say"
              (set! tts-enabled? #t)]
   [("--no-llm") "Skip Ollama and use deterministic parser only"
                 (set! use-llm? #f)])

  (when (and audio-path text-cmd)
    (raise-user-error 'voice_smoke "Specify either --audio or --text, not both."))

  (define initial (make-initial-state world-spec))
  (define turn
    (if audio-path
        (run-voice-turn initial
                        audio-path
                        #:use-llm? use-llm?
                        #:tts? tts-enabled?)
        (run-nl-turn initial
                     (or text-cmd "look")
                     #:use-llm? use-llm?
                     #:tts? tts-enabled?)))

  (define status (hash-ref turn 'status))
  (define ok? (hash-ref turn 'ok))
  (define stt-res (hash-ref turn 'stt #f))
  (define intent-res (hash-ref turn 'intent #f))
  (define tts-res (hash-ref turn 'tts #f))
  (define next-state (hash-ref turn 'state initial))

  (printf "status: ~a (ok: ~a, room: ~a)\n"
          status
          ok?
          (world-state-current-room next-state))
  (when stt-res
    (printf "stt: ok=~a text=~s error=~s\n"
            (stt-result-ok? stt-res)
            (stt-result-text stt-res)
            (stt-result-error stt-res)))
  (when intent-res
    (printf "intent: ok=~a source=~a action=~s error=~s\n"
            (intent-result-ok? intent-res)
            (intent-result-source intent-res)
            (intent-result-action intent-res)
            (intent-result-error intent-res)))
  (for-each (lambda (m) (printf "message: ~a\n" m))
            (hash-ref turn 'messages '()))
  (when tts-res
    (printf "tts: ok=~a backend=~a error=~s\n"
            (tts-result-ok? tts-res)
            (tts-result-backend tts-res)
            (tts-result-error tts-res)))

  (when (or (= status 400) (= status 422) (>= status 500))
    (exit 1)))
