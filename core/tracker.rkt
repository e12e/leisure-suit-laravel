#lang racket/base

(provide
 AMIGA-PAL-CLOCK
 protracker-period-table
 note->period
 period->note
 period->hz
 list-soundtracks
 soundtrack-for-room
 get-soundtrack
 export-soundtrack->mod-bytes)

(require (only-in "strings.rkt" str-downcase str-contains? str-trim normalize-id)
         "world.rkt")

;; ---------------------------------------------------------------------------
;; ProTracker Note-to-Period Table (Amiga PAL Octaves 1..3)
;; ---------------------------------------------------------------------------

(define AMIGA-PAL-CLOCK 7093789.2)

(define protracker-period-table
  '(("C-1" . 856) ("C#1" . 808) ("D-1" . 762) ("D#1" . 720)
    ("E-1" . 678) ("F-1" . 640) ("F#1" . 604) ("G-1" . 570)
    ("G#1" . 538) ("A-1" . 508) ("A#1" . 480) ("B-1" . 453)
    ("C-2" . 428) ("C#2" . 404) ("D-2" . 381) ("D#2" . 360)
    ("E-2" . 339) ("F-2" . 320) ("F#2" . 302) ("G-2" . 285)
    ("G#2" . 269) ("A-2" . 254) ("A#2" . 240) ("B-2" . 226)
    ("C-3" . 214) ("C#3" . 202) ("D-3" . 190) ("D#3" . 180)
    ("E-3" . 170) ("F-3" . 160) ("F#3" . 151) ("G-3" . 143)
    ("G#3" . 135) ("A-3" . 127) ("A#3" . 120) ("B-3" . 113)))

(define (note->period note)
  (cond
    [(or (not note) (equal? note "---") (equal? note "")) 0]
    [else
     (define entry (assoc note protracker-period-table))
     (if entry (cdr entry) 0)]))

(define (period->note period)
  (if (or (not period) (<= period 0))
      "---"
      (let loop ([xs protracker-period-table] [best "---"] [best-diff 99999])
        (if (null? xs)
            best
            (let* ([pair (car xs)]
                   [diff (abs (- period (cdr pair)))])
              (if (< diff best-diff)
                  (loop (cdr xs) (car pair) diff)
                  (loop (cdr xs) best best-diff)))))))

(define (period->hz period)
  (if (or (not period) (<= period 0))
      0.0
      (/ AMIGA-PAL-CLOCK (* 2.0 period))))

;; ---------------------------------------------------------------------------
;; Tracker Pattern Helpers (Pure Portable #lang racket/base)
;; ---------------------------------------------------------------------------
;; Samples (1..8):
;;   1: Rhodes Mk1 Warm   (looped)
;;   2: Concorde Pad      (looped)
;;   3: Fretless Bass     (looped)
;;   4: Beach Marimba     (looped)
;;   5: Flugelhorn Air    (looped)
;;   6: Bossa Rimshot     (one-shot)
;;   7: Surf Shaker       (one-shot)
;;   8: Felt Kick         (one-shot)

(define (make-cell note sample effect param)
  (hasheq 'note note
          'period (note->period note)
          'sample sample
          'effect effect
          'param param))

(define empty-cell
  (make-cell #f 0 0 0))

(define (cell-from-spec spec sample-default)
  (cond
    [(not spec) empty-cell]
    [(string? spec)
     (cond
       [(or (string=? spec "---") (string=? spec "")) empty-cell]
       [(string=? spec "K") (make-cell "C-2" 8 0 0)]
       [(string=? spec "K-") (make-cell "C-2" 8 #x0C 48)]
       [(string=? spec "Kd") (make-cell "C-2" 8 #x0E #xD2)]
       [(string=? spec "R") (make-cell "E-2" 6 #x0C 52)]
       [(string=? spec "R-") (make-cell "E-2" 6 #x0C 34)]
       [(string=? spec "Rd") (make-cell "E-2" 6 #x0E #xD2)]
       [(string=? spec "H") (make-cell "G-2" 7 #x0C 38)]
       [(string=? spec "H+") (make-cell "G-2" 7 #x0C 50)]
       [(string=? spec "H-") (make-cell "G-2" 7 #x0C 22)]
       [(string=? spec "Hd") (make-cell "G-2" 7 #x0E #xD3)]
       [else (make-cell spec sample-default 0 0)])]
    [(pair? spec)
     ;; Supports (note eff param) or (note sample eff param)
     (define note (car spec))
     (define rest (cdr spec))
     (cond
       [(null? rest) (make-cell note sample-default 0 0)]
       [(and (pair? (cdr rest)) (pair? (cddr rest)))
        (make-cell note (car rest) (cadr rest) (caddr rest))]
       [else
        (define eff (car rest))
        (define prm (if (pair? (cdr rest)) (cadr rest) 0))
        (define smp (if (or (not note) (string=? note "---") (string=? note "")) 0 sample-default))
        (make-cell note smp eff prm)])]
    [else empty-cell]))

(define (join-4-bars b0 b1 b2 b3)
  (append b0 b1 b2 b3))

(define (build-pattern-rows ch0 ch1 ch2 ch3 [s0 1] [s1 2] [s2 3] [s3 8])
  (let loop ([i 0] [c0s ch0] [c1s ch1] [c2s ch2] [c3s ch3] [acc '()])
    (if (>= i 64)
        (reverse acc)
        (let ([a (if (pair? c0s) (cell-from-spec (car c0s) s0) empty-cell)]
              [b (if (pair? c1s) (cell-from-spec (car c1s) s1) empty-cell)]
              [c (if (pair? c2s) (cell-from-spec (car c2s) s2) empty-cell)]
              [d (if (pair? c3s) (cell-from-spec (car c3s) s3) empty-cell)])
          (loop (+ i 1)
                (if (pair? c0s) (cdr c0s) '())
                (if (pair? c1s) (cdr c1s) '())
                (if (pair? c2s) (cdr c2s) '())
                (if (pair? c3s) (cdr c3s) '())
                (cons (list a b c d) acc))))))

;; ---------------------------------------------------------------------------
;; Track 1: Concorde First Class (92 BPM, Fmaj9 -> Dm9 -> Bbmaj9 -> C13sus4)
;; 6 distinct 64-row patterns in A-A-B-A-C-A form (order '(0 1 2 3 4 5))
;; ---------------------------------------------------------------------------

(define concorde-bass-a
  (join-4-bars
   '("F-1" "---" "---" ("C-2" #x0C 48) "---" "---" "F-1" "---"
     "A-1" "---" ("C-2" #x03 #x18) "---" "---" "---" ("E-2" #x04 #x52) "---")
   '("D-1" "---" "---" ("A-1" #x0C 48) "---" "---" "D-1" "---"
     "F-1" "---" ("A-1" #x03 #x18) "---" "---" "---" ("C-2" #x04 #x52) "---")
   '("A#1" "---" "---" ("F-2" #x0C 48) "---" "---" "A#1" "---"
     "D-2" "---" ("F-2" #x03 #x18) "---" "---" "---" ("C-2" #x04 #x52) "---")
   '("C-2" "---" "---" ("G-1" #x0C 48) "---" "---" "C-2" "---"
     "A#1" "---" ("G-1" #x03 #x18) "---" "---" "---" ("E-1" #x0C 44) "---")))

(define concorde-bass-b
  (join-4-bars
   '("F-1" "---" "C-2" "---" "F-2" "---" ("E-2" #x03 #x14) "---"
     "D-2" "---" "---" "C-2" "A-1" "---" ("G-1" #x04 #x52) "---")
   '("D-1" "---" "A-1" "---" "D-2" "---" ("E-2" #x03 #x14) "---"
     "F-2" "---" "---" "E-2" "D-2" "---" ("C-2" #x04 #x52) "---")
   '("A#1" "---" "F-1" "---" "A#1" "---" ("C-2" #x03 #x14) "---"
     "D-2" "---" "---" "F-2" "D-2" "---" ("A#1" #x04 #x52) "---")
   '("C-2" "---" "G-1" "---" "A#1" "---" ("C-2" #x03 #x18) "---"
     "G-1" "---" "A#1" "---" "C-2" "---" ("G-1" #x0A #x02) "---")))

(define concorde-pad-a
  (join-4-bars
   '(("A-1" #x0C 34) "---" "---" "---" ("---" #x0A #x10) "---" "---" "---"
     ("E-2" #x0C 36) "---" "---" "---" ("---" #x0A #x01) "---" "---" "---")
   '(("F-1" #x0C 34) "---" "---" "---" ("---" #x0A #x10) "---" "---" "---"
     ("E-2" #x0C 36) "---" "---" "---" ("---" #x0A #x01) "---" "---" "---")
   '(("D-2" #x0C 34) "---" "---" "---" ("---" #x0A #x10) "---" "---" "---"
     ("C-2" #x0C 36) "---" "---" "---" ("---" #x0A #x01) "---" "---" "---")
   '(("F-2" #x0C 34) "---" "---" "---" ("---" #x0A #x10) "---" "---" "---"
     ("E-2" #x0C 36) "---" "---" "---" ("---" #x0A #x02) "---" "---" "---")))

(define concorde-pad-b
  (join-4-bars
   '(("C-2" #x0C 38) "---" "---" "---" ("G-2" #x0C 34) "---" "---" "---"
     ("---" #x0A #x10) "---" "---" "---" ("---" #x0A #x01) "---" "---" "---")
   '(("A-1" #x0C 38) "---" "---" "---" ("E-2" #x0C 34) "---" "---" "---"
     ("---" #x0A #x10) "---" "---" "---" ("---" #x0A #x01) "---" "---" "---")
   '(("F-2" #x0C 38) "---" "---" "---" ("C-2" #x0C 34) "---" "---" "---"
     ("---" #x0A #x10) "---" "---" "---" ("---" #x0A #x01) "---" "---" "---")
   '(("G-2" #x0C 38) "---" "---" "---" ("F-2" #x0C 34) "---" "---" "---"
     ("E-2" #x0C 34) "---" "---" "---" ("---" #x0A #x02) "---" "---" "---")))

(define concorde-drums-main
  (join-4-bars
   '("K" "H-" "R" "Kd" "H+" "H-" "R-" "H"
     "K" "H-" "Rd" "H" "K-" "H+" "R" "H-")
   '("K" "H-" "R" "Kd" "H+" "H-" "R-" "H"
     "K" "H-" "Rd" "H" "K-" "H+" "R-" "H-")
   '("K" "H-" "R" "Kd" "H+" "H-" "R-" "H"
     "K" "H-" "Rd" "H" "K-" "H+" "R" "H-")
   '("K" "H-" "R" "Kd" "H+" "H-" "R-" "H"
     "K" "H-" "Rd" "H" "R+" "H-" "R-" "H+")))

(define concorde-drums-soft
  (join-4-bars
   '("K" "H-" "---" "H-" "R-" "H-" "---" "H-"
     "K-" "H-" "Rd" "H-" "---" "H+" "---" "H-")
   '("K" "H-" "---" "H-" "R-" "H-" "---" "H-"
     "K-" "H-" "Rd" "H-" "---" "H+" "---" "H-")
   '("K" "H-" "---" "H-" "R-" "H-" "---" "H-"
     "K-" "H-" "Rd" "H-" "---" "H+" "---" "H-")
   '("K" "H-" "---" "H-" "R-" "H-" "Rd" "H-"
     "K-" "H-" "R" "H-" "R-" "H+" "---" "H-")))

(define (build-concorde-patterns)
  (list
   ;; Pattern 0 (A1): Rhodes Mk1 intro melody over Fmaj9 -> Dm9 -> Bbmaj9 -> C13sus4
   (build-pattern-rows
    (join-4-bars
     '(("A-2" 1 #x0C 52) "---" "---" ("C-3" 1 #x0E #xD2) "---" "---" ("G-2" 1 #x04 #x52) "---"
       ("---" #x0A #x01) "---" ("A-2" 1 #x0C 48) "---" ("E-2" 1 #x0C 46) "---" "---" "---")
     '(("F-2" 1 #x0C 52) "---" "---" ("A-2" 1 #x0E #xD2) "---" "---" ("E-2" 1 #x04 #x52) "---"
       ("---" #x0A #x01) "---" ("C-3" 1 #x0C 48) "---" ("A-2" 1 #x0C 44) "---" "---" "---")
     '(("D-2" 1 #x0C 52) "---" "---" ("F-2" 1 #x0E #xD2) "---" "---" ("C-3" 1 #x04 #x52) "---"
       ("---" #x0A #x01) "---" ("A-2" 1 #x0C 48) "---" ("F-2" 1 #x0C 44) "---" "---" "---")
     '(("G-2" 1 #x0C 52) "---" "---" ("A#2" 1 #x0E #xD2) "---" "---" ("F-2" 1 #x04 #x52) "---"
       ("---" #x0A #x01) "---" ("E-2" 1 #x0C 48) "---" ("D-2" 1 #x0C 42) "---" "---" "---"))
    concorde-pad-a
    concorde-bass-a
    concorde-drums-soft)
   ;; Pattern 1 (A2): Rhodes + Beach Marimba response
   (build-pattern-rows
    (join-4-bars
     '(("C-3" 1 #x0C 54) "---" ("A-2" 4 #x0C 46) "---" ("G-2" 1 #x0E #xD2) "---" ("E-2" 4 #x04 #x42) "---"
       ("G-2" 1 #x0C 50) "---" ("A-2" 4 #x0C 46) "---" ("C-3" 1 #x04 #x52) "---" ("---" #x0A #x01) "---")
     '(("A-2" 1 #x0C 54) "---" ("F-2" 4 #x0C 46) "---" ("E-2" 1 #x0E #xD2) "---" ("C-2" 4 #x04 #x42) "---"
       ("E-2" 1 #x0C 50) "---" ("F-2" 4 #x0C 46) "---" ("A-2" 1 #x04 #x52) "---" ("---" #x0A #x01) "---")
     '(("F-2" 1 #x0C 54) "---" ("D-2" 4 #x0C 46) "---" ("C-3" 1 #x0E #xD2) "---" ("A-2" 4 #x04 #x42) "---"
       ("A#2" 1 #x0C 50) "---" ("A-2" 4 #x0C 46) "---" ("F-2" 1 #x04 #x52) "---" ("---" #x0A #x01) "---")
     '(("G-2" 1 #x0C 54) "---" ("F-2" 4 #x0C 46) "---" ("E-2" 1 #x0E #xD2) "---" ("D-2" 4 #x04 #x42) "---"
       ("G-2" 1 #x0C 50) "---" ("A-2" 4 #x0C 46) "---" ("E-2" 1 #x04 #x52) "---" ("---" #x0A #x02) "---"))
    concorde-pad-a
    concorde-bass-a
    concorde-drums-main)
   ;; Pattern 2 (B): Elevated Concorde Pad + Flugelhorn Air soaring melody
   (build-pattern-rows
    (join-4-bars
     '(("E-3" 5 #x0C 52) "---" "---" "---" ("G-3" 5 #x03 #x18) "---" ("F-3" 5 #x04 #x63) "---"
       ("E-3" 5 #x0C 48) "---" ("C-3" 5 #x0E #xD2) "---" ("A-2" 5 #x04 #x52) "---" ("---" #x0A #x01) "---")
     '(("D-3" 5 #x0C 52) "---" "---" "---" ("F-3" 5 #x03 #x18) "---" ("E-3" 5 #x04 #x63) "---"
       ("C-3" 5 #x0C 48) "---" ("A-2" 5 #x0E #xD2) "---" ("E-2" 5 #x04 #x52) "---" ("---" #x0A #x01) "---")
     '(("D-3" 5 #x0C 52) "---" "---" "---" ("C-3" 5 #x03 #x18) "---" ("A#2" 5 #x04 #x63) "---"
       ("A-2" 5 #x0C 48) "---" ("F-2" 5 #x0E #xD2) "---" ("C-3" 5 #x04 #x52) "---" ("---" #x0A #x01) "---")
     '(("A#2" 5 #x0C 52) "---" ("A-2" 5 #x03 #x16) "---" ("G-2" 5 #x04 #x63) "---" ("F-2" 5 #x0C 48) "---"
       ("E-2" 5 #x0C 46) "---" ("G-2" 5 #x0E #xD2) "---" ("A-2" 5 #x04 #x52) "---" ("---" #x0A #x02) "---"))
    concorde-pad-b
    concorde-bass-b
    concorde-drums-main)
   ;; Pattern 3 (A3): Rhodes + Flugelhorn call-and-response reprise
   (build-pattern-rows
    (join-4-bars
     '(("A-2" 1 #x0C 52) "---" ("C-3" 1 #x0C 48) "---" ("E-3" 5 #x04 #x52) "---" "---" ("---" #x0A #x01)
       ("G-3" 5 #x03 #x18) "---" ("E-3" 5 #x0C 46) "---" ("C-3" 1 #x0E #xD2) "---" ("A-2" 1 #x0C 44) "---")
     '(("F-2" 1 #x0C 52) "---" ("A-2" 1 #x0C 48) "---" ("C-3" 5 #x04 #x52) "---" "---" ("---" #x0A #x01)
       ("E-3" 5 #x03 #x18) "---" ("C-3" 5 #x0C 46) "---" ("A-2" 1 #x0E #xD2) "---" ("E-2" 1 #x0C 44) "---")
     '(("D-2" 1 #x0C 52) "---" ("F-2" 1 #x0C 48) "---" ("A-2" 5 #x04 #x52) "---" "---" ("---" #x0A #x01)
       ("C-3" 5 #x03 #x18) "---" ("A-2" 5 #x0C 46) "---" ("F-2" 1 #x0E #xD2) "---" ("D-2" 1 #x0C 44) "---")
     '(("G-2" 1 #x0C 52) "---" ("A#2" 1 #x0C 48) "---" ("D-3" 5 #x04 #x52) "---" "---" ("---" #x0A #x01)
       ("C-3" 5 #x03 #x18) "---" ("A#2" 5 #x0C 46) "---" ("G-2" 1 #x0E #xD2) "---" ("E-2" 1 #x0C 44) "---"))
    concorde-pad-a
    concorde-bass-a
    concorde-drums-main)
   ;; Pattern 4 (C): Sunlit Beach Marimba arpeggiated lounge interlude
   (build-pattern-rows
    (join-4-bars
     '(("C-3" 4 #x0C 50) ("E-3" 4 #x0C 44) ("G-3" 4 #x0C 48) ("A-2" 4 #x0E #xD2) ("C-3" 4 #x0C 46) ("G-2" 4 #x0C 42) ("E-3" 4 #x04 #x42) "---"
       ("A-2" 4 #x0C 48) ("C-3" 4 #x0C 44) ("E-3" 4 #x0C 50) ("G-3" 4 #x0E #xD2) ("E-3" 4 #x0C 44) ("C-3" 4 #x0C 40) ("G-2" 4 #x04 #x42) "---")
     '(("A-2" 4 #x0C 50) ("C-3" 4 #x0C 44) ("E-3" 4 #x0C 48) ("F-2" 4 #x0E #xD2) ("A-2" 4 #x0C 46) ("E-2" 4 #x0C 42) ("C-3" 4 #x04 #x42) "---"
       ("F-2" 4 #x0C 48) ("A-2" 4 #x0C 44) ("C-3" 4 #x0C 50) ("E-3" 4 #x0E #xD2) ("C-3" 4 #x0C 44) ("A-2" 4 #x0C 40) ("E-2" 4 #x04 #x42) "---")
     '(("D-3" 4 #x0C 50) ("F-3" 4 #x0C 44) ("A-3" 4 #x0C 48) ("C-3" 4 #x0E #xD2) ("A#2" 4 #x0C 46) ("F-2" 4 #x0C 42) ("D-3" 4 #x04 #x42) "---"
       ("C-3" 4 #x0C 48) ("D-3" 4 #x0C 44) ("F-3" 4 #x0C 50) ("A-3" 4 #x0E #xD2) ("F-3" 4 #x0C 44) ("D-3" 4 #x0C 40) ("C-3" 4 #x04 #x42) "---")
     '(("G-2" 4 #x0C 50) ("A#2" 4 #x0C 44) ("D-3" 4 #x0C 48) ("F-3" 4 #x0E #xD2) ("E-3" 4 #x0C 46) ("D-3" 4 #x0C 42) ("G-2" 4 #x04 #x42) "---"
       ("A#2" 4 #x0C 48) ("C-3" 4 #x0C 44) ("E-3" 4 #x0C 50) ("G-3" 4 #x0E #xD2) ("E-3" 4 #x0C 44) ("C-3" 4 #x0C 40) ("G-2" 4 #x0A #x02) "---"))
    concorde-pad-b
    concorde-bass-b
    concorde-drums-soft)
   ;; Pattern 5 (A4): Warm Rhodes + Pad turnaround outro back to Pattern 0
   (build-pattern-rows
    (join-4-bars
     '(("G-2" 1 #x0C 50) "---" ("A-2" 1 #x0C 52) "---" ("C-3" 1 #x0E #xD2) "---" ("E-3" 1 #x04 #x52) "---"
       ("---" #x0A #x01) "---" ("C-3" 1 #x0C 46) "---" ("G-2" 1 #x0C 44) "---" ("E-2" 1 #x0C 40) "---")
     '(("E-2" 1 #x0C 50) "---" ("F-2" 1 #x0C 52) "---" ("A-2" 1 #x0E #xD2) "---" ("C-3" 1 #x04 #x52) "---"
       ("---" #x0A #x01) "---" ("A-2" 1 #x0C 46) "---" ("E-2" 1 #x0C 44) "---" ("C-2" 1 #x0C 40) "---")
     '(("C-2" 1 #x0C 50) "---" ("D-2" 1 #x0C 52) "---" ("F-2" 1 #x0E #xD2) "---" ("A-2" 1 #x04 #x52) "---"
       ("---" #x0A #x01) "---" ("A#2" 1 #x0C 46) "---" ("F-2" 1 #x0C 44) "---" ("D-2" 1 #x0C 40) "---")
     '(("F-2" 1 #x0C 50) "---" ("G-2" 1 #x0C 52) "---" ("A#2" 1 #x0E #xD2) "---" ("C-3" 1 #x04 #x52) "---"
       ("---" #x0A #x01) "---" ("G-2" 1 #x0C 46) "---" ("E-2" 1 #x0C 42) "---" ("---" #x0A #x03) "---"))
    concorde-pad-a
    concorde-bass-a
    concorde-drums-main)))

;; ---------------------------------------------------------------------------
;; Track 2: Pina Colada Cove (96 BPM, Ebmaj9 -> Cm9 -> Abmaj7 -> Bb13)
;; 4 distinct 64-row patterns (order '(0 1 2 3))
;; ---------------------------------------------------------------------------

(define cove-bass-main
  (join-4-bars
   '("D#1" "---" "---" ("A#1" #x0C 48) "---" "---" "D#1" "---"
     "G-1" "---" ("A#1" #x03 #x18) "---" "---" "---" ("D-2" #x04 #x52) "---")
   '("C-1" "---" "---" ("G-1" #x0C 48) "---" "---" "C-1" "---"
     "D#1" "---" ("G-1" #x03 #x18) "---" "---" "---" ("A#1" #x04 #x52) "---")
   '("G#1" "---" "---" ("D#2" #x0C 48) "---" "---" "G#1" "---"
     "C-2" "---" ("D#2" #x03 #x18) "---" "---" "---" ("G-1" #x04 #x52) "---")
   '("A#1" "---" "---" ("F-1" #x0C 48) "---" "---" "A#1" "---"
     "D-2" "---" ("F-2" #x03 #x18) "---" "---" "---" ("G-1" #x0C 44) "---")))

(define cove-pad-main
  (join-4-bars
   '(("G-1" #x0C 34) "---" "---" "---" ("---" #x0A #x10) "---" "---" "---"
     ("D-2" #x0C 36) "---" "---" "---" ("---" #x0A #x01) "---" "---" "---")
   '(("D#1" #x0C 34) "---" "---" "---" ("---" #x0A #x10) "---" "---" "---"
     ("D-2" #x0C 36) "---" "---" "---" ("---" #x0A #x01) "---" "---" "---")
   '(("C-2" #x0C 34) "---" "---" "---" ("---" #x0A #x10) "---" "---" "---"
     ("G-2" #x0C 36) "---" "---" "---" ("---" #x0A #x01) "---" "---" "---")
   '(("D-2" #x0C 34) "---" "---" "---" ("---" #x0A #x10) "---" "---" "---"
     ("G-2" #x0C 36) "---" "---" "---" ("---" #x0A #x02) "---" "---" "---")))

(define cove-drums-bossa
  (join-4-bars
   '("K" "H-" "R" "Kd" "H+" "H-" "R-" "H"
     "K" "H-" "Rd" "H+" "K-" "H-" "R" "H-")
   '("K" "H-" "R" "Kd" "H+" "H-" "R-" "H"
     "K" "H-" "Rd" "H+" "K-" "H-" "R-" "H-")
   '("K" "H-" "R" "Kd" "H+" "H-" "R-" "H"
     "K" "H-" "Rd" "H+" "K-" "H-" "R" "H-")
   '("K" "H-" "R" "Kd" "H+" "H-" "R-" "H"
     "K" "H-" "Rd" "H+" "R+" "H-" "R-" "H+")))

(define (build-cove-patterns)
  (list
   ;; Pattern 0: Sunlit Beach Marimba bossa hook over Ebmaj9 -> Cm9 -> Abmaj7 -> Bb13
   (build-pattern-rows
    (join-4-bars
     '(("G-2" 4 #x0C 52) "---" ("A#2" 4 #x0C 48) "---" ("D-3" 4 #x0E #xD2) "---" ("F-3" 4 #x04 #x52) "---"
       ("---" #x0A #x01) "---" ("D-3" 4 #x0C 48) "---" ("A#2" 4 #x0C 44) "---" ("G-2" 4 #x0C 40) "---")
     '(("D#2" 4 #x0C 52) "---" ("G-2" 4 #x0C 48) "---" ("A#2" 4 #x0E #xD2) "---" ("D-3" 4 #x04 #x52) "---"
       ("---" #x0A #x01) "---" ("A#2" 4 #x0C 48) "---" ("G-2" 4 #x0C 44) "---" ("D#2" 4 #x0C 40) "---")
     '(("C-2" 4 #x0C 52) "---" ("D#2" 4 #x0C 48) "---" ("G-2" 4 #x0E #xD2) "---" ("C-3" 4 #x04 #x52) "---"
       ("---" #x0A #x01) "---" ("G-2" 4 #x0C 48) "---" ("D#2" 4 #x0C 44) "---" ("C-2" 4 #x0C 40) "---")
     '(("D-2" 4 #x0C 52) "---" ("F-2" 4 #x0C 48) "---" ("G-2" 4 #x0E #xD2) "---" ("C-3" 4 #x04 #x52) "---"
       ("---" #x0A #x01) "---" ("A#2" 4 #x0C 48) "---" ("G-2" 4 #x0C 44) "---" ("F-2" 4 #x0C 40) "---"))
    cove-pad-main
    cove-bass-main
    cove-drums-bossa)
   ;; Pattern 1: Rhodes Mk1 comping + Marimba syncopations
   (build-pattern-rows
    (join-4-bars
     '(("F-3" 1 #x0C 52) "---" ("D-3" 4 #x0C 46) "---" ("A#2" 1 #x0E #xD2) "---" ("G-2" 4 #x0C 44) "---"
       ("D-3" 1 #x0C 50) "---" ("F-3" 4 #x04 #x52) "---" ("G-3" 1 #x0C 48) "---" ("---" #x0A #x01) "---")
     '(("D-3" 1 #x0C 52) "---" ("A#2" 4 #x0C 46) "---" ("G-2" 1 #x0E #xD2) "---" ("D#2" 4 #x0C 44) "---"
       ("A#2" 1 #x0C 50) "---" ("D-3" 4 #x04 #x52) "---" ("D#3" 1 #x0C 48) "---" ("---" #x0A #x01) "---")
     '(("C-3" 1 #x0C 52) "---" ("G-2" 4 #x0C 46) "---" ("D#2" 1 #x0E #xD2) "---" ("C-2" 4 #x0C 44) "---"
       ("G-2" 1 #x0C 50) "---" ("C-3" 4 #x04 #x52) "---" ("D#3" 1 #x0C 48) "---" ("---" #x0A #x01) "---")
     '(("G-2" 1 #x0C 52) "---" ("F-2" 4 #x0C 46) "---" ("D-2" 1 #x0E #xD2) "---" ("G-2" 4 #x0C 44) "---"
       ("C-3" 1 #x0C 50) "---" ("A#2" 4 #x04 #x52) "---" ("G-2" 1 #x0C 48) "---" ("---" #x0A #x02) "---"))
    cove-pad-main
    cove-bass-main
    cove-drums-bossa)
   ;; Pattern 2: Flugelhorn Air coastal terrace chorus
   (build-pattern-rows
    (join-4-bars
     '(("A#2" 5 #x0C 52) "---" "---" ("D-3" 5 #x03 #x18) "---" "---" ("F-3" 5 #x04 #x63) "---"
       ("G-3" 5 #x0C 50) "---" ("F-3" 5 #x0E #xD2) "---" ("D-3" 5 #x04 #x52) "---" ("---" #x0A #x01) "---")
     '(("G-2" 5 #x0C 52) "---" "---" ("A#2" 5 #x03 #x18) "---" "---" ("D-3" 5 #x04 #x63) "---"
       ("D#3" 5 #x0C 50) "---" ("D-3" 5 #x0E #xD2) "---" ("A#2" 5 #x04 #x52) "---" ("---" #x0A #x01) "---")
     '(("G#2" 5 #x0C 52) "---" "---" ("C-3" 5 #x03 #x18) "---" "---" ("D#3" 5 #x04 #x63) "---"
       ("G-3" 5 #x0C 50) "---" ("D#3" 5 #x0E #xD2) "---" ("C-3" 5 #x04 #x52) "---" ("---" #x0A #x01) "---")
     '(("F-3" 5 #x0C 52) "---" ("D-3" 5 #x03 #x16) "---" ("C-3" 5 #x04 #x63) "---" ("A#2" 5 #x0C 48) "---"
       ("G-2" 5 #x0C 46) "---" ("A#2" 5 #x0E #xD2) "---" ("D-3" 5 #x04 #x52) "---" ("---" #x0A #x02) "---"))
    (join-4-bars
     '(("F-2" #x0C 38) "---" "---" "---" ("---" #x0A #x10) "---" "---" "---"
       ("G-2" #x0C 36) "---" "---" "---" ("---" #x0A #x01) "---" "---" "---")
     '(("D-2" #x0C 38) "---" "---" "---" ("---" #x0A #x10) "---" "---" "---"
       ("D#2" #x0C 36) "---" "---" "---" ("---" #x0A #x01) "---" "---" "---")
     '(("D#2" #x0C 38) "---" "---" "---" ("---" #x0A #x10) "---" "---" "---"
       ("C-2" #x0C 36) "---" "---" "---" ("---" #x0A #x01) "---" "---" "---")
     '(("G-2" #x0C 38) "---" "---" "---" ("---" #x0A #x10) "---" "---" "---"
       ("F-2" #x0C 36) "---" "---" "---" ("---" #x0A #x02) "---" "---" "---"))
    cove-bass-main
    cove-drums-bossa)
   ;; Pattern 3: Marimba & Rhodes cascading turnaround
   (build-pattern-rows
    (join-4-bars
     '(("D-3" 4 #x0C 50) ("F-3" 4 #x0C 44) ("G-3" 4 #x0C 48) ("A#2" 1 #x0E #xD2) ("D-3" 1 #x0C 46) ("G-2" 4 #x0C 42) ("F-3" 4 #x04 #x42) "---"
       ("D-3" 1 #x0C 48) ("A#2" 4 #x0C 44) ("G-2" 1 #x0C 46) ("D-3" 4 #x0E #xD2) ("A#2" 4 #x0C 42) "---" ("G-2" 1 #x04 #x42) "---")
     '(("A#2" 4 #x0C 50) ("D-3" 4 #x0C 44) ("D#3" 4 #x0C 48) ("G-2" 1 #x0E #xD2) ("A#2" 1 #x0C 46) ("D#2" 4 #x0C 42) ("D-3" 4 #x04 #x42) "---"
       ("A#2" 1 #x0C 48) ("G-2" 4 #x0C 44) ("D#2" 1 #x0C 46) ("A#2" 4 #x0E #xD2) ("G-2" 4 #x0C 42) "---" ("D#2" 1 #x04 #x42) "---")
     '(("C-3" 4 #x0C 50) ("D#3" 4 #x0C 44) ("G-3" 4 #x0C 48) ("G#2" 1 #x0E #xD2) ("C-3" 1 #x0C 46) ("D#2" 4 #x0C 42) ("G-3" 4 #x04 #x42) "---"
       ("D#3" 1 #x0C 48) ("C-3" 4 #x0C 44) ("G#2" 1 #x0C 46) ("D#3" 4 #x0E #xD2) ("C-3" 4 #x0C 42) "---" ("G-2" 1 #x04 #x42) "---")
     '(("C-3" 4 #x0C 50) ("D-3" 4 #x0C 44) ("G-3" 4 #x0C 48) ("F-3" 1 #x0E #xD2) ("D-3" 1 #x0C 46) ("A#2" 4 #x0C 42) ("G-2" 4 #x04 #x42) "---"
       ("F-2" 1 #x0C 48) ("G-2" 4 #x0C 44) ("A#2" 1 #x0C 46) ("D-3" 4 #x0E #xD2) ("C-3" 1 #x0C 42) "---" ("---" #x0A #x02) "---"))
    cove-pad-main
    cove-bass-main
    cove-drums-bossa)))

;; ---------------------------------------------------------------------------
;; Track 3: Mach 2 Midnight (86 BPM, Fm9 -> Dbmaj7 -> Bbm9 -> C7b9)
;; 4 distinct 64-row patterns (order '(0 1 2 3))
;; ---------------------------------------------------------------------------

(define mach2-bass-main
  (join-4-bars
   '("F-1" "---" "---" ("C-2" #x0C 48) "---" "---" "F-1" "---"
     "G#1" "---" ("C-2" #x03 #x18) "---" "---" "---" ("G-1" #x04 #x52) "---")
   '("C#1" "---" "---" ("G#1" #x0C 48) "---" "---" "C#1" "---"
     "F-1" "---" ("G#1" #x03 #x18) "---" "---" "---" ("C-2" #x04 #x52) "---")
   '("A#1" "---" "---" ("F-2" #x0C 48) "---" "---" "A#1" "---"
     "C#2" "---" ("F-2" #x03 #x18) "---" "---" "---" ("C-2" #x04 #x52) "---")
   '("C-2" "---" "---" ("G-1" #x0C 48) "---" "---" "C-2" "---"
     "E-1" "---" ("G-1" #x03 #x18) "---" "---" "---" ("C#2" #x04 #x52) "---")))

(define mach2-pad-main
  (join-4-bars
   '(("G#1" #x0C 34) "---" "---" "---" ("---" #x0A #x10) "---" "---" "---"
     ("G-2" #x0C 36) "---" "---" "---" ("---" #x0A #x01) "---" "---" "---")
   '(("F-1" #x0C 34) "---" "---" "---" ("---" #x0A #x10) "---" "---" "---"
     ("C-2" #x0C 36) "---" "---" "---" ("---" #x0A #x01) "---" "---" "---")
   '(("C#2" #x0C 34) "---" "---" "---" ("---" #x0A #x10) "---" "---" "---"
     ("C-2" #x0C 36) "---" "---" "---" ("---" #x0A #x01) "---" "---" "---")
   '(("E-2" #x0C 34) "---" "---" "---" ("---" #x0A #x10) "---" "---" "---"
     ("C#2" #x0C 36) "---" "---" "---" ("---" #x0A #x02) "---" "---" "---")))

(define mach2-drums-noir
  (join-4-bars
   '("K" "---" "H-" "Kd" "R" "---" "H" "---"
     "K" "H-" "Rd" "---" "K-" "---" "H+" "H-")
   '("K" "---" "H-" "Kd" "R" "---" "H" "---"
     "K" "H-" "Rd" "---" "K-" "---" "H+" "H-")
   '("K" "---" "H-" "Kd" "R" "---" "H" "---"
     "K" "H-" "Rd" "---" "K-" "---" "H+" "H-")
   '("K" "---" "H-" "Kd" "R" "---" "H" "---"
     "K" "H-" "Rd" "H-" "R-" "H-" "Rd" "H-")))

(define (build-mach2-patterns)
  (list
   ;; Pattern 0: Midnight Rhodes Mk1 chords over Fm9 -> Dbmaj7 -> Bbm9 -> C7b9
   (build-pattern-rows
    (join-4-bars
     '(("C-3" 1 #x0C 52) "---" "---" ("G-2" 1 #x0E #xD2) "---" "---" ("G#2" 1 #x04 #x52) "---"
       ("---" #x0A #x01) "---" ("D#3" 1 #x0C 48) "---" ("C-3" 1 #x0C 44) "---" "---" "---")
     '(("C-3" 1 #x0C 52) "---" "---" ("G#2" 1 #x0E #xD2) "---" "---" ("F-2" 1 #x04 #x52) "---"
       ("---" #x0A #x01) "---" ("C#3" 1 #x0C 48) "---" ("C-3" 1 #x0C 44) "---" "---" "---")
     '(("C-3" 1 #x0C 52) "---" "---" ("F-2" 1 #x0E #xD2) "---" "---" ("C#3" 1 #x04 #x52) "---"
       ("---" #x0A #x01) "---" ("A#2" 1 #x0C 48) "---" ("G#2" 1 #x0C 44) "---" "---" "---")
     '(("C#3" 1 #x0C 52) "---" "---" ("A#2" 1 #x0E #xD2) "---" "---" ("G-2" 1 #x04 #x52) "---"
       ("---" #x0A #x01) "---" ("E-2" 1 #x0C 48) "---" ("G-2" 1 #x0C 42) "---" "---" "---"))
    mach2-pad-main
    mach2-bass-main
    mach2-drums-noir)
   ;; Pattern 1: Muted Flugelhorn Air noir soliloquy
   (build-pattern-rows
    (join-4-bars
     '(("G-3" 5 #x0C 52) "---" "---" "---" ("F-3" 5 #x03 #x18) "---" ("D#3" 5 #x04 #x63) "---"
       ("C-3" 5 #x0C 48) "---" ("G#2" 5 #x0E #xD2) "---" ("G-2" 5 #x04 #x52) "---" ("---" #x0A #x01) "---")
     '(("G#3" 5 #x0C 52) "---" "---" "---" ("F-3" 5 #x03 #x18) "---" ("C#3" 5 #x04 #x63) "---"
       ("C-3" 5 #x0C 48) "---" ("G#2" 5 #x0E #xD2) "---" ("F-2" 5 #x04 #x52) "---" ("---" #x0A #x01) "---")
     '(("F-3" 5 #x0C 52) "---" "---" "---" ("D#3" 5 #x03 #x18) "---" ("C#3" 5 #x04 #x63) "---"
       ("C-3" 5 #x0C 48) "---" ("A#2" 5 #x0E #xD2) "---" ("F-2" 5 #x04 #x52) "---" ("---" #x0A #x01) "---")
     '(("G-2" 5 #x0C 52) "---" ("C#3" 5 #x03 #x18) "---" ("C-3" 5 #x04 #x63) "---" ("A#2" 5 #x0C 48) "---"
       ("G-2" 5 #x0C 46) "---" ("E-2" 5 #x0E #xD2) "---" ("G-2" 5 #x04 #x52) "---" ("---" #x0A #x02) "---"))
    mach2-pad-main
    mach2-bass-main
    mach2-drums-noir)
   ;; Pattern 2: Late-flight Rhodes & Flugelhorn duet
   (build-pattern-rows
    (join-4-bars
     '(("G-2" 1 #x0C 50) "---" ("C-3" 1 #x0C 48) "---" ("G-3" 5 #x04 #x52) "---" "---" ("---" #x0A #x01)
       ("D#3" 5 #x03 #x18) "---" ("C-3" 5 #x0C 46) "---" ("G#2" 1 #x0E #xD2) "---" ("G-2" 1 #x0C 44) "---")
     '(("F-2" 1 #x0C 50) "---" ("G#2" 1 #x0C 48) "---" ("F-3" 5 #x04 #x52) "---" "---" ("---" #x0A #x01)
       ("C#3" 5 #x03 #x18) "---" ("C-3" 5 #x0C 46) "---" ("G#2" 1 #x0E #xD2) "---" ("F-2" 1 #x0C 44) "---")
     '(("C#2" 1 #x0C 50) "---" ("F-2" 1 #x0C 48) "---" ("C#3" 5 #x04 #x52) "---" "---" ("---" #x0A #x01)
       ("C-3" 5 #x03 #x18) "---" ("A#2" 5 #x0C 46) "---" ("F-2" 1 #x0E #xD2) "---" ("C#2" 1 #x0C 44) "---")
     '(("E-2" 1 #x0C 50) "---" ("G-2" 1 #x0C 48) "---" ("C#3" 5 #x04 #x52) "---" "---" ("---" #x0A #x01)
       ("A#2" 5 #x03 #x18) "---" ("G-2" 5 #x0C 46) "---" ("E-2" 1 #x0E #xD2) "---" ("C-2" 1 #x0C 44) "---"))
    (join-4-bars
     '(("D#2" #x0C 38) "---" "---" "---" ("---" #x0A #x10) "---" "---" "---"
       ("C-2" #x0C 36) "---" "---" "---" ("---" #x0A #x01) "---" "---" "---")
     '(("C#2" #x0C 38) "---" "---" "---" ("---" #x0A #x10) "---" "---" "---"
       ("G#1" #x0C 36) "---" "---" "---" ("---" #x0A #x01) "---" "---" "---")
     '(("F-2" #x0C 38) "---" "---" "---" ("---" #x0A #x10) "---" "---" "---"
       ("C#2" #x0C 36) "---" "---" "---" ("---" #x0A #x01) "---" "---" "---")
     '(("G-2" #x0C 38) "---" "---" "---" ("---" #x0A #x10) "---" "---" "---"
       ("E-2" #x0C 36) "---" "---" "---" ("---" #x0A #x02) "---" "---" "---"))
    mach2-bass-main
    mach2-drums-noir)
   ;; Pattern 3: Nocturnal Rhodes & sparse Marimba echo outro
   (build-pattern-rows
    (join-4-bars
     '(("G#2" 1 #x0C 50) "---" ("C-3" 4 #x0C 44) "---" ("D#3" 1 #x0E #xD2) "---" ("G-3" 4 #x04 #x42) "---"
       ("F-3" 1 #x0C 48) "---" ("D#3" 4 #x0C 42) "---" ("C-3" 1 #x0C 46) "---" ("---" #x0A #x01) "---")
     '(("F-2" 1 #x0C 50) "---" ("G#2" 4 #x0C 44) "---" ("C-3" 1 #x0E #xD2) "---" ("F-3" 4 #x04 #x42) "---"
       ("D#3" 1 #x0C 48) "---" ("C#3" 4 #x0C 42) "---" ("C-3" 1 #x0C 46) "---" ("---" #x0A #x01) "---")
     '(("F-2" 1 #x0C 50) "---" ("A#2" 4 #x0C 44) "---" ("C#3" 1 #x0E #xD2) "---" ("F-3" 4 #x04 #x42) "---"
       ("C#3" 1 #x0C 48) "---" ("C-3" 4 #x0C 42) "---" ("A#2" 1 #x0C 46) "---" ("---" #x0A #x01) "---")
     '(("G-2" 1 #x0C 50) "---" ("A#2" 4 #x0C 44) "---" ("C#3" 1 #x0E #xD2) "---" ("E-3" 4 #x04 #x42) "---"
       ("C#3" 1 #x0C 48) "---" ("A#2" 4 #x0C 42) "---" ("G-2" 1 #x0C 44) "---" ("---" #x0A #x03) "---"))
    mach2-pad-main
    mach2-bass-main
    mach2-drums-noir)))

;; ---------------------------------------------------------------------------
;; Canonical 3-Track Lounge Soundtrack Registry
;; ---------------------------------------------------------------------------

(define soundtracks-alist
  (let* ([concorde-pats (build-concorde-patterns)]
         [cove-pats (build-cove-patterns)]
         [mach2-pats (build-mach2-patterns)])
    (list
     (cons "concorde-first-class"
           (hasheq 'id "concorde-first-class"
                   'title "Concorde First Class"
                   'subtitle "Supersonic Cabin / Fmaj9 Lounge"
                   'bpm 92
                   'speed 6
                   'channels 4
                   'synthPreset "concorde"
                   'modAsset "./assets/music/concorde-first-class.mod"
                   'order '(0 1 2 3 4 5)
                   'patterns concorde-pats
                   'rows (car concorde-pats)))
     (cons "pina-colada-cove"
           (hasheq 'id "pina-colada-cove"
                   'title "Pina Colada Cove"
                   'subtitle "Sunlit Loft / Ebmaj9 Bossa"
                   'bpm 96
                   'speed 6
                   'channels 4
                   'synthPreset "cove"
                   'modAsset "./assets/music/pina-colada-cove.mod"
                   'order '(0 1 2 3)
                   'patterns cove-pats
                   'rows (car cove-pats)))
     (cons "mach2-midnight"
           (hasheq 'id "mach2-midnight"
                   'title "Mach 2 Midnight"
                   'subtitle "Noir Night Flight / Fm9 Rhodes"
                   'bpm 86
                   'speed 6
                   'channels 4
                   'synthPreset "mach2"
                   'modAsset "./assets/music/mach2-midnight.mod"
                   'order '(0 1 2 3)
                   'patterns mach2-pats
                   'rows (car mach2-pats))))))

(define (list-soundtracks)
  (map (lambda (entry)
         (define s (cdr entry))
         (hasheq 'id (hash-ref s 'id)
                 'title (hash-ref s 'title)
                 'subtitle (hash-ref s 'subtitle)
                 'bpm (hash-ref s 'bpm)
                 'speed (hash-ref s 'speed)
                 'channels (hash-ref s 'channels)
                 'synthPreset (hash-ref s 'synthPreset)
                 'modAsset (hash-ref s 'modAsset)))
       soundtracks-alist))

(define (get-soundtrack song-id)
  (define entry (assoc song-id soundtracks-alist))
  (if entry
      (cdr entry)
      (cdar soundtracks-alist)))

(define (room-noir-motif? wid rid)
  (define hay (string-append (str-downcase wid) " " (str-downcase rid)))
  (or (str-contains? hay "noir")
      (str-contains? hay "night")
      (str-contains? hay "rain")
      (str-contains? hay "street")
      (str-contains? hay "diner")
      (str-contains? hay "midnight")
      (str-contains? hay "vip")
      (str-contains? hay "alley")))

(define (room-cove-motif? wid rid)
  (define hay (string-append (str-downcase wid) " " (str-downcase rid)))
  (or (str-contains? hay "daylight")
      (str-contains? hay "loft")
      (str-contains? hay "office")
      (str-contains? hay "web")
      (str-contains? hay "editorial")
      (str-contains? hay "cove")
      (str-contains? hay "patio")
      (str-contains? hay "terrace")
      (str-contains? hay "blog")
      (str-contains? hay "wiki")
      (str-contains? hay "rss")
      (str-contains? hay "chirper")
      (str-contains? hay "linkedin")
      (str-contains? hay "catalog")
      (str-contains? hay "corporate")
      (str-contains? hay "client-homepage")
      (str-contains? hay "browse")))

(define (non-empty-track-str v)
  (and (string? v)
       (let ([t (str-trim v)])
         (and (not (string=? t "")) t))))

(define (soundtrack-for-room world-or-id [room-or-id #f])
  (cond
    [(or (world-state? world-or-id) (world-spec? world-or-id))
     (define spec (if (world-state? world-or-id) (world-state-spec world-or-id) world-or-id))
     (define rid-sym
       (cond
         [(symbol? room-or-id) room-or-id]
         [(string? room-or-id)
          (let ([t (str-trim room-or-id)])
            (if (string=? t "") #f (normalize-id t)))]
         [(world-state? world-or-id) (world-state-current-room world-or-id)]
         [else (world-spec-initial-room spec)]))
     (define rdef (and rid-sym (world-room spec rid-sym)))
     (define r-id-str (if rdef (symbol->string (room-def-id rdef)) ""))
     (define r-bd-str (if rdef (room-def-backdrop rdef) ""))
     (or (and rdef (non-empty-track-str (room-def-soundtrack rdef)))
         (non-empty-track-str (world-spec-soundtrack spec))
         (cond
           [(or (string=? (world-spec-theme spec) "noir")
                (room-noir-motif? r-bd-str r-id-str))
            "mach2-midnight"]
           [(or (string=? (world-spec-default-mode spec) "browse")
                (string=? (world-spec-theme spec) "editorial")
                (room-cove-motif? r-bd-str r-id-str))
            "pina-colada-cove"]
           [else "concorde-first-class"]))]
    [else
     (define wid (if (string? world-or-id) world-or-id ""))
     (define rid
       (cond
         [(string? room-or-id) room-or-id]
         [(symbol? room-or-id) (symbol->string room-or-id)]
         [else ""]))
     (cond
       [(room-noir-motif? wid rid) "mach2-midnight"]
       [(room-cove-motif? wid rid) "pina-colada-cove"]
       [else "concorde-first-class"])]))

;; ---------------------------------------------------------------------------
;; Pure ProTracker "M.K." Binary .MOD Exporter (8 Lounge PCM Instruments)
;; ---------------------------------------------------------------------------

(define PI 3.141592653589793)

(define (write-ascii! buf offset width str)
  (define len (string-length str))
  (let loop ([i 0])
    (when (< i width)
      (define b
        (if (< i len)
            (bitwise-and (char->integer (string-ref str i)) #x7F)
            0))
      (bytes-set! buf (+ offset i) b)
      (loop (+ i 1)))))

(define (write-be16! buf offset val)
  (bytes-set! buf offset (bitwise-and (arithmetic-shift val -8) #xFF))
  (bytes-set! buf (+ offset 1) (bitwise-and val #xFF)))

(define (signed->u8 s)
  ;; Clamp within [-120, 120] so 8-bit signed PCM never clips at +/-128.
  (define clamped (max -120 (min 120 s)))
  (if (< clamped 0) (+ 256 clamped) clamped))

(define (make-looped-lounge-sample len cycle-len repeat-offset h1 h2 h3 attack-h4 attack-peak sustain-amp attack-fade-samples)
  ;; Produces deterministic 8-bit signed PCM where:
  ;;   - value at repeat-offset is 0 (sin(0) = 0)
  ;;   - phase across [repeat-offset, repeat-offset + loop-len) is an exact integer
  ;;     multiple of 2*pi, ensuring zero-crossing continuity at loop wraparound.
  (define out (make-bytes len 0))
  (let loop ([i 0])
    (when (< i len)
      (define phase (/ (* 2.0 PI (- i repeat-offset)) cycle-len))
      (define fade-in (if (< i 16) (/ (* 1.0 i) 16.0) 1.0))
      (define env
        (cond
          [(< i repeat-offset)
           (let* ([t (/ (* 1.0 i) (max 1 repeat-offset))]
                  [decay (exp (* -3.8 t))]
                  [smooth (- 1.0 (/ (* 1.0 i) (max 1 repeat-offset)))])
             (* fade-in (+ sustain-amp (* (- attack-peak sustain-amp) decay smooth))))]
          [else sustain-amp]))
      (define bell-env
        (if (< i attack-fade-samples)
            (exp (* -5.5 (/ (* 1.0 i) (max 1 attack-fade-samples))))
            0.0))
      (define wave
        (+ (* h1 (sin phase))
           (* h2 (sin (* 2.0 phase)))
           (* h3 (sin (* 3.0 phase)))
           (* attack-h4 bell-env (sin (* 4.0 phase)))))
      (define raw-sample
        (if (= i repeat-offset)
            0
            (inexact->exact (round (* env wave)))))
      (bytes-set! out i (signed->u8 raw-sample))
      (loop (+ i 1))))
  out)

(define (make-pad-lounge-sample len cycle-len repeat-offset amp)
  (define out (make-bytes len 0))
  (let loop ([i 0])
    (when (< i len)
      (define phase (/ (* 2.0 PI (- i repeat-offset)) cycle-len))
      (define env
        (if (< i repeat-offset)
            (* amp (sin (* 0.5 PI (/ (* 1.0 i) (max 1 repeat-offset)))))
            amp))
      (define wave
        (+ (* 0.72 (sin phase))
           (* 0.20 (sin (* 2.0 phase)))
           (* 0.08 (sin (* 3.0 phase)))))
      (define raw-sample
        (if (= i repeat-offset)
            0
            (inexact->exact (round (* env wave)))))
      (bytes-set! out i (signed->u8 raw-sample))
      (loop (+ i 1))))
  out)

(define (make-rimshot-sample len)
  (define out (make-bytes len 0))
  (let loop ([i 0] [seed 4242])
    (when (< i len)
      (define next-seed (bitwise-and (+ (* seed 1103515245) 12345) #x7FFFFFFF))
      (define n (- (/ (remainder next-seed 256) 128.0) 1.0))
      (define t (/ (* 1.0 i) len))
      (define fade-in (if (< i 8) (/ (* 1.0 i) 8.0) 1.0))
      (define woody
        (+ (* 0.58 (sin (* 2.0 PI 1620.0 (/ i 8287.0))))
           (* 0.30 (sin (* 2.0 PI 760.0 (/ i 8287.0))))
           (* 0.12 n)))
      (define env (* 104.0 fade-in (exp (* -11.5 t))))
      (bytes-set! out i (signed->u8 (inexact->exact (round (* env woody)))))
      (loop (+ i 1) next-seed)))
  out)

(define (make-shaker-sample len)
  (define out (make-bytes len 0))
  (let loop ([i 0] [seed 7717] [prev 0.0])
    (when (< i len)
      (define next-seed (bitwise-and (+ (* seed 1103515245) 12345) #x7FFFFFFF))
      (define raw (- (/ (remainder next-seed 256) 128.0) 1.0))
      (define hp (* 0.52 (- raw prev)))
      (define t (/ (* 1.0 i) len))
      (define win (* (sin (* PI t)) (exp (* -3.2 t))))
      (bytes-set! out i (signed->u8 (inexact->exact (round (* 112.0 win hp)))))
      (loop (+ i 1) next-seed raw)))
  out)

(define (make-felt-kick-sample len)
  (define out (make-bytes len 0))
  (let loop ([i 0] [phase 0.0])
    (when (< i len)
      (define t (/ (* 1.0 i) len))
      (define fade-in (if (< i 12) (/ (* 1.0 i) 12.0) 1.0))
      (define env (* 114.0 fade-in (exp (* -5.2 t))))
      (define freq (+ 44.0 (* 82.0 (exp (* -12.0 t)))))
      (define next-phase (+ phase (/ (* 2.0 PI freq) 8287.0)))
      (bytes-set! out i (signed->u8 (inexact->exact (round (* env (sin phase))))))
      (loop (+ i 1) next-phase)))
  out)

(define (build-default-samples)
  ;; (name bytes-data vol loop-start loop-len)
  ;; All 8 sample lengths and loop intervals are even; looped melodic instruments
  ;; align loop boundaries at exact zero crossings.
  (list
   (list "Rhodes Mk1 Warm"
         (make-looped-lounge-sample 1280 32 1024 0.78 0.20 0.02 0.22 104.0 44.0 512)
         58 1024 256)
   (list "Concorde Pad"
         (make-pad-lounge-sample 512 64 256 76.0)
         44 256 256)
   (list "Fretless Bass"
         (make-looped-lounge-sample 768 64 512 0.76 0.20 0.04 0.05 108.0 62.0 256)
         62 512 256)
   (list "Beach Marimba"
         (make-looped-lounge-sample 1024 32 768 0.84 0.14 0.02 0.28 102.0 30.0 256)
         54 768 256)
   (list "Flugelhorn Air"
         (make-looped-lounge-sample 768 32 512 0.68 0.24 0.08 0.04 94.0 62.0 256)
         56 512 256)
   (list "Bossa Rimshot"
         (make-rimshot-sample 512)
         52 0 2)
   (list "Surf Shaker"
         (make-shaker-sample 384)
         38 0 2)
   (list "Felt Kick"
         (make-felt-kick-sample 1024)
         64 0 2)))

(define (encode-cell! buf offset sample period effect param)
  (define s (bitwise-and sample #x1F))
  (define p (bitwise-and period #x0FFF))
  (define e (bitwise-and effect #x0F))
  (define prm (bitwise-and param #xFF))
  (bytes-set! buf offset (bitwise-ior (bitwise-and s #xF0) (bitwise-and (arithmetic-shift p -8) #x0F)))
  (bytes-set! buf (+ offset 1) (bitwise-and p #xFF))
  (bytes-set! buf (+ offset 2) (bitwise-ior (arithmetic-shift (bitwise-and s #x0F) 4) e))
  (bytes-set! buf (+ offset 3) prm))

(define (max-in-order order)
  (let loop ([xs order] [m 0])
    (if (null? xs)
        m
        (loop (cdr xs) (if (> (car xs) m) (car xs) m)))))

(define (export-soundtrack->mod-bytes song-id)
  (define track (get-soundtrack song-id))
  (define title (hash-ref track 'title "Concorde Lounge"))
  (define bpm (hash-ref track 'bpm 92))
  (define speed (hash-ref track 'speed 6))
  (define order (hash-ref track 'order '(0)))
  (define patterns (hash-ref track 'patterns (list (hash-ref track 'rows '()))))
  (define song-len (max 1 (min 128 (length order))))
  (define pattern-count (max (length patterns) (+ 1 (max-in-order order))))
  (define samples (build-default-samples))
  (define sample-data-size
    (let loop ([ss samples] [acc 0])
      (if (null? ss)
          acc
          (loop (cdr ss) (+ acc (bytes-length (cadr (car ss))))))))
  (define header-size 1084)
  (define pattern-size 1024)
  (define patterns-total-size (* pattern-count pattern-size))
  (define total-size (+ header-size patterns-total-size sample-data-size))
  (define buf (make-bytes total-size 0))

  ;; 0..19: Song title
  (write-ascii! buf 0 20 title)

  ;; 20..949: 31 sample headers (30 bytes each)
  (let loop ([idx 0] [ss samples])
    (when (< idx 31)
      (define off (+ 20 (* idx 30)))
      (cond
        [(pair? ss)
         (define smp (car ss))
         (define s-name (car smp))
         (define s-bytes (cadr smp))
         (define s-vol (caddr smp))
         (define s-loop-start (cadddr smp))
         (define s-loop-len (car (cddddr smp)))
         (write-ascii! buf off 22 s-name)
         (write-be16! buf (+ off 22) (quotient (bytes-length s-bytes) 2))
         (bytes-set! buf (+ off 24) 0)
         (bytes-set! buf (+ off 25) s-vol)
         (write-be16! buf (+ off 26) (quotient s-loop-start 2))
         (write-be16! buf (+ off 28) (max 1 (quotient s-loop-len 2)))
         (loop (+ idx 1) (cdr ss))]
        [else
         (write-be16! buf (+ off 28) 1)
         (loop (+ idx 1) '())])))

  ;; 950: song length, 951: restart byte = 127, 952..1079: order table, 1080..1083: "M.K."
  (bytes-set! buf 950 song-len)
  (bytes-set! buf 951 127)
  (let oloop ([i 0] [os order])
    (when (and (< i 128) (pair? os))
      (bytes-set! buf (+ 952 i) (bitwise-and (car os) #x7F))
      (oloop (+ i 1) (cdr os))))
  (write-ascii! buf 1080 4 "M.K.")

  ;; 1084..(+ 1084 (* pattern-count 1024)): P patterns x 64 rows x 4 channels x 4 bytes
  (let ploop ([p-idx 0] [ps patterns])
    (when (< p-idx pattern-count)
      (define pat-base (+ header-size (* p-idx pattern-size)))
      (define pat-rows (if (pair? ps) (car ps) '()))
      (let rloop ([r 0] [rs pat-rows])
        (when (< r 64)
          (define row-cells
            (if (pair? rs)
                (car rs)
                (list empty-cell empty-cell empty-cell empty-cell)))
          (let cloop ([ch 0] [cs row-cells])
            (when (< ch 4)
              (define c (if (pair? cs) (car cs) empty-cell))
              (define off (+ pat-base (* r 16) (* ch 4)))
              (define eff (hash-ref c 'effect 0))
              (define prm (hash-ref c 'param 0))
              (define final-eff
                (cond
                  [(and (= p-idx 0) (= r 0) (= ch 2) (= eff 0)) #x0F]
                  [(and (= p-idx 0) (= r 0) (= ch 3) (= eff 0)) #x0F]
                  [else eff]))
              (define final-prm
                (cond
                  [(and (= p-idx 0) (= r 0) (= ch 2) (= eff 0)) (max 1 (min 31 speed))]
                  [(and (= p-idx 0) (= r 0) (= ch 3) (= eff 0)) (max 32 (min 255 bpm))]
                  [else prm]))
              (encode-cell! buf
                            off
                            (hash-ref c 'sample 0)
                            (hash-ref c 'period 0)
                            final-eff
                            final-prm)
              (cloop (+ ch 1) (if (pair? cs) (cdr cs) '()))))
          (rloop (+ r 1) (if (pair? rs) (cdr rs) '()))))
      (ploop (+ p-idx 1) (if (pair? ps) (cdr ps) '()))))

  ;; Append PCM sample data
  (let sloop ([ss samples] [pos (+ header-size patterns-total-size)])
    (when (pair? ss)
      (define s-bytes (cadr (car ss)))
      (define s-len (bytes-length s-bytes))
      (let copy-loop ([bi 0])
        (when (< bi s-len)
          (bytes-set! buf (+ pos bi) (bytes-ref s-bytes bi))
          (copy-loop (+ bi 1))))
      (sloop (cdr ss) (+ pos s-len))))

  buf)
