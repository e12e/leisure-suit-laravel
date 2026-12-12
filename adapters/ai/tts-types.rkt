#lang racket/base

(provide (struct-out tts-result))

(struct tts-result (ok? backend output-path error audio-bytes mime-type) #:transparent)
