#lang racket/base

(require rackunit
         "../core/world.rkt"
         "../core/tracker.rkt"
         (prefix-in bar: "../examples/leftys-crud-bar.lsl")
         (prefix-in blog: "../examples/blog-wiki.lsl")
         (prefix-in linkedin: "../examples/tiny-linkedin.lsl"))

(define EXPECTED-INSTRUMENTS
  '("Rhodes Mk1 Warm"
    "Concorde Pad"
    "Fretless Bass"
    "Beach Marimba"
    "Flugelhorn Air"
    "Bossa Rimshot"
    "Surf Shaker"
    "Felt Kick"))

(define (read-be16 b off)
  (+ (* (bytes-ref b off) 256) (bytes-ref b (+ off 1))))

(define (read-ascii-trimmed b off len)
  (let loop ([i 0] [chars '()])
    (if (>= i len)
        (list->string (reverse chars))
        (let ([byte (bytes-ref b (+ off i))])
          (if (= byte 0)
              (list->string (reverse chars))
              (loop (+ i 1) (cons (integer->char byte) chars)))))))

(define (u8->signed u)
  (if (> u 127) (- u 256) u))

(test-case "protracker period and frequency conversions"
  (check-equal? (note->period "C-2") 428)
  (check-equal? (note->period "A-2") 254)
  (check-equal? (note->period "---") 0)
  (check-equal? (period->note 428) "C-2")
  (check-equal? (period->note 0) "---")
  (define c2-hz (period->hz 428))
  (check-true (and (> c2-hz 8280.0) (< c2-hz 8295.0))))

(test-case "canonical 3-track lounge soundtrack catalog and room bindings"
  (define tracks (list-soundtracks))
  (check-equal? (length tracks) 3)
  (define ids (map (lambda (t) (hash-ref t 'id)) tracks))
  (check-equal? ids '("concorde-first-class" "pina-colada-cove" "mach2-midnight"))

  (check-equal? (hash-ref (get-soundtrack "concorde-first-class") 'bpm) 92)
  (check-equal? (hash-ref (get-soundtrack "pina-colada-cove") 'bpm) 96)
  (check-equal? (hash-ref (get-soundtrack "mach2-midnight") 'bpm) 86)

  (check-equal? (hash-ref (get-soundtrack "concorde-first-class") 'modAsset)
                "./assets/music/concorde-first-class.mod")
  (check-equal? (hash-ref (get-soundtrack "pina-colada-cove") 'modAsset)
                "./assets/music/pina-colada-cove.mod")
  (check-equal? (hash-ref (get-soundtrack "mach2-midnight") 'modAsset)
                "./assets/music/mach2-midnight.mod")

  (check-equal? (soundtrack-for-room bar:world-spec 'back-alley) "mach2-midnight")
  (check-equal? (soundtrack-for-room bar:world-spec 'leftys-bar) "concorde-first-class")
  (check-equal? (soundtrack-for-room bar:world-spec 'larrys-office) "pina-colada-cove")
  (check-equal? (soundtrack-for-room bar:world-spec 'vip-lounge) "mach2-midnight")
  (check-equal? (soundtrack-for-room blog:world-spec 'editorial-desk) "pina-colada-cove")
  (check-equal? (soundtrack-for-room linkedin:world-spec 'networking-lobby) "pina-colada-cove")
  (check-equal? (soundtrack-for-room "custom" "midnight-diner") "mach2-midnight")
  (check-equal? (soundtrack-for-room "custom" "daylight-loft") "pina-colada-cove")
  (check-equal? (soundtrack-for-room "custom" "concorde-cabin") "concorde-first-class")

  ;; Custom world-spec IR override works without hardcoded world IDs
  (define custom-spec
    (world-spec "Synth Cafe" ""
                (list (kind-def 'thing #f '())) '()
                (list (room-def 'patio "Patio" "/patio" "" "patio.svg" (hasheq) (hasheq)
                                "mach2-midnight" #f (hasheq))
                      (room-def 'hall "Hall" "/hall" "" "hall.svg" (hasheq) (hasheq)))
                '() '() 'patio (hasheq)
                "" "adventure" "room" "noir" "" "pina-colada-cove" '()))
  (check-equal? (soundtrack-for-room custom-spec 'patio) "mach2-midnight")
  (check-equal? (soundtrack-for-room custom-spec 'hall) "pina-colada-cove")
  (check-equal? (soundtrack-for-room (make-initial-state custom-spec) #f) "mach2-midnight")

  (for-each (lambda (spec)
              (define id (car spec))
              (define expected-pats (cadr spec))
              (define expected-order (caddr spec))
              (define song (get-soundtrack id))
              (define rows (hash-ref song 'rows))
              (define patterns (hash-ref song 'patterns))
              (define order (hash-ref song 'order))
              (check-equal? (length rows) 64)
              (check-equal? (length (car rows)) 4)
              (check-equal? (length patterns) expected-pats)
              (check-equal? order expected-order)
              (for-each (lambda (pat)
                          (check-equal? (length pat) 64)
                          (check-equal? (length (car pat)) 4))
                        patterns))
            '(("concorde-first-class" 6 (0 1 2 3 4 5))
              ("pina-colada-cove" 4 (0 1 2 3))
              ("mach2-midnight" 4 (0 1 2 3)))))

(test-case "ProTracker M.K. multi-pattern MOD exporter emits valid headers, loops, and zero-crossing PCM"
  (for-each
   (lambda (spec)
     (define song-id (car spec))
     (define expected-title (cadr spec))
     (define expected-len (caddr spec))
     (define expected-pats (cadddr spec))
     (define mod-bytes (export-soundtrack->mod-bytes song-id))
     (check-true (bytes? mod-bytes))
     (check-equal? (subbytes mod-bytes 1080 1084) #"M.K.")
     (check-equal? (read-ascii-trimmed mod-bytes 0 20) expected-title)
     (check-equal? (bytes-ref mod-bytes 950) expected-len)
     (check-equal? (bytes-ref mod-bytes 951) 127)
     (for ([i (in-range expected-len)])
       (check-equal? (bytes-ref mod-bytes (+ 952 i)) i))

     ;; Verify 8 PCM instruments, loop bounds, non-clipping samples, and zero-crossing loops
     (define sample-cursor (+ 1084 (* expected-pats 1024)))
     (for ([idx (in-range 8)]
           [expected-name (in-list EXPECTED-INSTRUMENTS)])
       (define off (+ 20 (* idx 30)))
       (define s-name (read-ascii-trimmed mod-bytes off 22))
       (define s-len (* 2 (read-be16 mod-bytes (+ off 22))))
       (define s-vol (bytes-ref mod-bytes (+ off 25)))
       (define r-off (* 2 (read-be16 mod-bytes (+ off 26))))
       (define r-len (* 2 (read-be16 mod-bytes (+ off 28))))
       (check-equal? s-name expected-name)
       (check-true (> s-len 0))
       (check-equal? (modulo s-len 2) 0)
       (check-true (<= 1 s-vol 64))
       (check-true (<= (+ r-off r-len) s-len))

       ;; Non-clipping signed 8-bit PCM check
       (for ([bi (in-range s-len)])
         (define sv (u8->signed (bytes-ref mod-bytes (+ sample-cursor bi))))
         (check-true (<= -120 sv 120)
                     (format "~a sample ~a byte ~a clipped: ~a" song-id s-name bi sv)))

       ;; Looped melodic instruments (1..5) must have zero-crossing loop boundaries
       (when (< idx 5)
         (check-true (> r-len 2))
         (define loop-start-val (u8->signed (bytes-ref mod-bytes (+ sample-cursor r-off))))
         (define loop-end-val (u8->signed (bytes-ref mod-bytes (+ sample-cursor r-off r-len -1))))
         (check-equal? loop-start-val 0
                       (format "~a ~a loop start is not zero-crossing: ~a" song-id s-name loop-start-val))
         (check-true (< loop-end-val 0)
                     (format "~a ~a loop end must approach 0 from below: ~a" song-id s-name loop-end-val)))

       (set! sample-cursor (+ sample-cursor s-len)))

     (check-equal? sample-cursor (bytes-length mod-bytes)))
   '(("concorde-first-class" "Concorde First Class" 6 6)
     ("pina-colada-cove" "Pina Colada Cove" 4 4)
     ("mach2-midnight" "Mach 2 Midnight" 4 4))))
