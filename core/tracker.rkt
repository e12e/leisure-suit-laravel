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
       [(string=? spec "K") (make-cell "C-2" 4 0 0)]
       [(string=? spec "S") (make-cell "E-2" 5 0 0)]
       [(string=? spec "H") (make-cell "G-2" 6 0 0)]
       [(string=? spec "OH") (make-cell "F-2" 6 12 42)]
       [else (make-cell spec sample-default 0 0)])]
    [(pair? spec)
     (define note (car spec))
     (define rest (cdr spec))
     (define eff (if (pair? rest) (car rest) 0))
     (define prm (if (and (pair? rest) (pair? (cdr rest))) (cadr rest) 0))
     (make-cell note sample-default eff prm)]
    [else empty-cell]))

(define (expand-16-to-64 ch-lead1 ch-lead2 ch-arp1 ch-arp2 ch-bass1 ch-bass2 ch-drum)
  (define lead-all (append ch-lead1 ch-lead2 ch-lead1 ch-lead2))
  (define arp-all (append ch-arp1 ch-arp2 ch-arp1 ch-arp2))
  (define bass-all (append ch-bass1 ch-bass2 ch-bass1 ch-bass2))
  (define drum-all (append ch-drum ch-drum ch-drum ch-drum))
  (let loop ([i 0] [ls lead-all] [as arp-all] [bs bass-all] [ds drum-all] [acc '()])
    (if (or (>= i 64) (null? ls) (null? as) (null? bs) (null? ds))
        (reverse acc)
        (let* ([c0 (cell-from-spec (car ls) 1)]
               [c1 (cell-from-spec (car as) 2)]
               [c2 (cell-from-spec (car bs) 3)]
               [c3 (cell-from-spec (car ds) 4)])
          (loop (+ i 1)
                (cdr ls)
                (cdr as)
                (cdr bs)
                (cdr ds)
                (cons (list c0 c1 c2 c3) acc))))))

;; ---------------------------------------------------------------------------
;; Original 80s Chiptune Compositions
;; ---------------------------------------------------------------------------

(define (build-alley-vice-rows)
  ;; D minor nocturnal Miami Vice pulse (112 BPM)
  (expand-16-to-64
   '("D-3" "---" "F-3" "---" "A-3" "---" "G-3" "F-3"
     "D-3" "---" "C-3" "---" "D-3" "---" "---" "---")
   '("A-3" "---" "G-3" "---" "F-3" "---" "E-3" "F-3"
     "D-3" "---" "A-2" "---" "C-3" "---" "D-3" "---")
   '(("D-2" 0 #x47) "---" "A-2" "---" ("D-2" 0 #x37) "---" "F-2" "---"
     ("C-2" 0 #x47) "---" "G-2" "---" ("A#1" 0 #x47) "---" "F-2" "---")
   '(("D-2" 0 #x37) "---" "A-2" "---" ("G-1" 0 #x37) "---" "D-2" "---"
     ("A-1" 0 #x47) "---" "E-2" "---" ("D-2" 0 #x37) "---" "A-2" "---")
   '("D-1" "D-1" "D-2" "D-1" "D-1" "D-1" "D-2" "D-1"
     "C-1" "C-1" "C-2" "C-1" "A#1" "A#1" "A-1" "G-1")
   '("D-1" "D-1" "D-2" "D-1" "F-1" "F-1" "F-2" "F-1"
     "G-1" "G-1" "A-1" "A-1" "D-1" "D-1" "A-1" "D-2")
   '("K" "H" "H" "H" "S" "H" "K" "H"
     "K" "H" "K" "H" "S" "H" "OH" "H")))

(define (build-leftys-lounge-rows)
  ;; F7 Leisure Suit Larry lounge-jazz swing groove (108 BPM)
  (expand-16-to-64
   '("C-3" "---" "A-2" "F-2" "G-2" "---" "A-2" "---"
     "D#3" "---" "D-3" "C-3" "A-2" "---" "---" "---")
   '("F-3" "---" "D#3" "D-3" "C-3" "---" "A-2" "---"
     "G-2" "A-2" "C-3" "D-3" "C-3" "---" "F-2" "---")
   '(("F-2" 0 #x47) "---" "---" ("A-2" 0 #x37) "---" "C-2" "---" "---"
     ("D#2" 0 #x37) "---" "D-2" "---" ("C-2" 0 #x47) "---" "G-2" "---")
   '(("A#1" 0 #x47) "---" "F-2" "---" ("C-2" 0 #x47) "---" "G-2" "---"
     ("C-2" 0 #x47) "---" "A#2" "---" ("F-2" 0 #x47) "---" "---" "---")
   '("F-1" "---" "A-1" "---" "C-2" "---" "D-2" "---"
     "D#2" "---" "C-2" "---" "A-1" "---" "G-1" "---")
   '("A#1" "---" "D-2" "---" "C-2" "---" "G-1" "---"
     "C-2" "---" "G-1" "---" "F-1" "---" "C-2" "---")
   '("K" "H" "H" "S" "H" "H" "K" "H"
     "H" "H" "S" "H" "K" "H" "OH" "H")))

(define (build-vip-velvet-rows)
  ;; A minor smooth midnight VIP synth pad (94 BPM)
  (expand-16-to-64
   '("E-3" "---" "---" "G-3" "E-3" "---" "D-3" "---"
     "C-3" "---" "---" "B-2" "A-2" "---" "---" "---")
   '("A-3" "---" "G-3" "---" "E-3" "---" "D-3" "C-3"
     "B-2" "---" "E-2" "---" "A-2" "---" "---" "---")
   '(("A-1" 0 #x37) "---" "E-2" "---" "C-2" "---" "G-2" "---"
     ("F-1" 0 #x47) "---" "C-2" "---" "E-2" "---" "A-2" "---")
   '(("D-2" 0 #x37) "---" "A-2" "---" "F-2" "---" "C-2" "---"
     ("E-1" 0 #x47) "---" "B-1" "---" "G#2" "---" "E-2" "---")
   '("A-1" "---" "---" "---" "E-2" "---" "G-1" "---"
     "F-1" "---" "---" "---" "C-2" "---" "E-1" "---")
   '("D-1" "---" "---" "---" "A-1" "---" "F-1" "---"
     "E-1" "---" "---" "---" "B-1" "---" "G#1" "---")
   '("K" "---" "H" "---" "S" "---" "H" "---"
     "K" "---" "H" "K" "S" "---" "OH" "---")))

(define (build-space-editorial-rows)
  ;; C minor Space Quest adventure synth (122 BPM)
  (expand-16-to-64
   '("C-3" "D#3" "G-3" "---" "F-3" "D#3" "D-3" "---"
     "C-3" "G-2" "A#2" "C-3" "D#3" "---" "G-3" "---")
   '("G#3" "---" "G-3" "F-3" "D#3" "---" "C-3" "D-3"
     "D#3" "D-3" "C-3" "B-2" "C-3" "---" "---" "---")
   '("C-2" "D#2" "G-2" "D#2" "C-2" "D#2" "G-2" "D#2"
     "G#1" "C-2" "D#2" "C-2" "A#1" "D-2" "F-2" "D-2")
   '("G#1" "C-2" "D#2" "C-2" "F-1" "G#1" "C-2" "G#1"
     "G-1" "B-1" "D-2" "B-1" "C-2" "G-2" "C-3" "G-2")
   '("C-1" "---" "C-2" "---" "C-1" "C-1" "G-1" "---"
     "G#1" "---" "G#2" "---" "A#1" "---" "F-1" "---")
   '("G#1" "---" "G#2" "---" "F-1" "---" "F-2" "---"
     "G-1" "---" "G-2" "---" "C-1" "G-1" "C-2" "---")
   '("K" "H" "S" "H" "K" "K" "S" "H"
     "K" "H" "S" "H" "K" "H" "S" "OH")))

(define (build-rolodex-synth-rows)
  ;; E minor neon synthpop directory theme (118 BPM)
  (expand-16-to-64
   '("B-2" "---" "E-3" "G-3" "F#3" "---" "D-3" "---"
     "E-3" "---" "B-2" "G-2" "A-2" "---" "---" "---")
   '("G-3" "---" "F#3" "E-3" "D-3" "---" "B-2" "---"
     "C-3" "---" "D-3" "F#3" "E-3" "---" "---" "---")
   '("E-2" "G-2" "B-2" "E-3" "D-2" "F#2" "A-2" "D-3"
     "C-2" "E-2" "G-2" "C-3" "B-1" "D#2" "F#2" "B-2")
   '("C-2" "E-2" "G-2" "B-2" "D-2" "F#2" "A-2" "D-3"
     "E-2" "G-2" "B-2" "E-3" "E-2" "B-2" "G-2" "E-2")
   '("E-1" "E-1" "E-2" "E-1" "D-1" "D-1" "D-2" "D-1"
     "C-1" "C-1" "C-2" "C-1" "B-1" "B-1" "B-2" "B-1")
   '("C-1" "C-1" "C-2" "C-1" "D-1" "D-1" "D-2" "D-1"
     "E-1" "E-1" "E-2" "E-1" "B-1" "B-1" "E-1" "E-2")
   '("K" "H" "H" "H" "S" "H" "K" "H"
     "K" "K" "S" "H" "K" "H" "S" "OH")))

(define (build-la-midnight-rain-rows)
  ;; F minor 90s LA street-noir synthpad & nocturnal brass lead (88 BPM)
  (expand-16-to-64
   '("C-3" "---" "---" "G-3" "F-3" "---" "D#3" "---"
     "C#3" "---" "C-3" "---" "G#2" "---" "G-2" "---")
   '("G-3" "---" "F-3" "D#3" "C#3" "---" "C-3" "---"
     "G#2" "---" "G-2" "F-2" "G-2" "---" "---" "---")
   '(("F-1" 0 #x47) "---" "C-2" "---" "G#2" "---" "D#2" "---"
     ("C#1" 0 #x47) "---" "G#1" "---" "C-2" "---" "G-2" "---")
   '(("A#1" 0 #x37) "---" "F-2" "---" "C#2" "---" "G#2" "---"
     ("C-1" 0 #x47) "---" "G-1" "---" "E-2" "---" "C-2" "---")
   '("F-1" "---" "---" "F-1" "D#1" "---" "---" "D#1"
     "C#1" "---" "---" "C#1" "C-1" "---" "G-1" "---")
   '("A#1" "---" "---" "A#1" "G#1" "---" "---" "G#1"
     "C-1" "---" "G-1" "---" "F-1" "---" "C-2" "---")
   '("K" "---" "H" "---" "S" "---" "H" "K"
     "K" "---" "H" "---" "S" "---" "OH" "H")))

(define soundtracks-alist
  (list
   (cons "alley-vice"
         (hasheq 'id "alley-vice"
                 'title "Rain on 401 Street"
                 'subtitle "Miami Vice / Back Alley Synth"
                 'bpm 112
                 'speed 6
                 'channels 4
                 'synthPreset "vice"
                 'modAsset "./assets/leftys-theme.mod"
                 'rows (build-alley-vice-rows)))
   (cons "leftys-lounge"
         (hasheq 'id "leftys-lounge"
                 'title "Lefty's Last Call"
                 'subtitle "Leisure Suit Lounge Swing"
                 'bpm 108
                 'speed 6
                 'channels 4
                 'synthPreset "lounge"
                 'modAsset "./assets/leftys-theme.mod"
                 'rows (build-leftys-lounge-rows)))
   (cons "vip-velvet"
         (hasheq 'id "vip-velvet"
                 'title "Velvet Middleware"
                 'subtitle "VIP Mezzanine Nocturne"
                 'bpm 94
                 'speed 6
                 'channels 4
                 'synthPreset "velvet"
                 'modAsset "./assets/leftys-theme.mod"
                 'rows (build-vip-velvet-rows)))
   (cons "space-editorial"
         (hasheq 'id "space-editorial"
                 'title "Press Room Orbit"
                 'subtitle "Space Quest SCI Synth"
                 'bpm 122
                 'speed 6
                 'channels 4
                 'synthPreset "space"
                 'modAsset "./assets/leftys-theme.mod"
                 'rows (build-space-editorial-rows)))
   (cons "rolodex-synth"
         (hasheq 'id "rolodex-synth"
                 'title "Executive Rolodex"
                 'subtitle "80s Corporate Synthwave"
                 'bpm 118
                 'speed 6
                 'channels 4
                 'synthPreset "rolodex"
                 'modAsset "./assets/leftys-theme.mod"
                 'rows (build-rolodex-synth-rows)))
   (cons "la-midnight-rain"
         (hasheq 'id "la-midnight-rain"
                 'title "LA Midnight Rain"
                 'subtitle "Early-90s MT-32 Street-Noir Synth"
                 'bpm 88
                 'speed 6
                 'channels 4
                 'synthPreset "noir-mt32"
                 'modAsset "./assets/leftys-theme.mod"
                 'rows (build-la-midnight-rain-rows)))))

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
      (str-contains? hay "diner")
      (str-contains? hay "street")
      (str-contains? hay "rain")
      (str-contains? hay "midnight")))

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
     (or (and rdef (non-empty-track-str (room-def-soundtrack rdef)))
         (non-empty-track-str (world-spec-soundtrack spec))
         (if (or (string=? (world-spec-theme spec) "noir")
                 (and rdef
                      (room-noir-motif? (room-def-backdrop rdef)
                                        (symbol->string (room-def-id rdef)))))
             "la-midnight-rain"
             "leftys-lounge"))]
    [else
     (define wid (if (string? world-or-id) world-or-id ""))
     (define rid
       (cond
         [(string? room-or-id) room-or-id]
         [(symbol? room-or-id) (symbol->string room-or-id)]
         [else ""]))
     (if (room-noir-motif? wid rid)
         "la-midnight-rain"
         "leftys-lounge")]))

;; ---------------------------------------------------------------------------
;; Pure ProTracker "M.K." Binary .MOD Exporter
;; ---------------------------------------------------------------------------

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
  (define clamped (max -127 (min 127 s)))
  (if (< clamped 0) (+ 256 clamped) clamped))

(define (make-pulse-sample len duty amp)
  (define out (make-bytes len 0))
  (define cut (inexact->exact (floor (* len duty))))
  (let loop ([i 0])
    (when (< i len)
      (bytes-set! out i (signed->u8 (if (< i cut) amp (- amp))))
      (loop (+ i 1))))
  out)

(define (make-triangle-sample len amp)
  (define out (make-bytes len 0))
  (define half (/ len 2.0))
  (let loop ([i 0])
    (when (< i len)
      (define phase (/ i len))
      (define tri
        (cond
          [(< phase 0.25) (* 4.0 phase)]
          [(< phase 0.75) (- 2.0 (* 4.0 phase))]
          [else (- (* 4.0 phase) 4.0)]))
      (bytes-set! out i (signed->u8 (inexact->exact (round (* amp tri)))))
      (loop (+ i 1))))
  out)

(define (make-saw-sample len amp)
  (define out (make-bytes len 0))
  (let loop ([i 0])
    (when (< i len)
      (define saw (- (* 2.0 (/ i len)) 1.0))
      (bytes-set! out i (signed->u8 (inexact->exact (round (* amp saw)))))
      (loop (+ i 1))))
  out)

(define (make-kick-sample len)
  (define out (make-bytes len 0))
  (define pi 3.141592653589793)
  (let loop ([i 0] [phase 0.0])
    (when (< i len)
      (define t (/ i len))
      (define env (* 118.0 (exp (* -5.5 t))))
      (define freq (+ 45.0 (* 125.0 (exp (* -14.0 t)))))
      (define next-phase (+ phase (/ (* 2.0 pi freq) 8287.0)))
      (bytes-set! out i (signed->u8 (inexact->exact (round (* env (sin phase))))))
      (loop (+ i 1) next-phase)))
  out)

(define (make-snare-sample len)
  (define out (make-bytes len 0))
  (define pi 3.141592653589793)
  (let loop ([i 0] [seed 1337])
    (when (< i len)
      (define next-seed (bitwise-and (+ (* seed 1103515245) 12345) #x7FFFFFFF))
      (define n (- (/ (remainder next-seed 256) 128.0) 1.0))
      (define t (/ i len))
      (define env (exp (* -7.0 t)))
      (define body (sin (* 2.0 pi 185.0 (/ i 8287.0))))
      (define val (* 108.0 env (+ (* 0.65 n) (* 0.35 body))))
      (bytes-set! out i (signed->u8 (inexact->exact (round val))))
      (loop (+ i 1) next-seed)))
  out)

(define (make-hihat-sample len)
  (define out (make-bytes len 0))
  (let loop ([i 0] [seed 9001] [prev 0.0])
    (when (< i len)
      (define next-seed (bitwise-and (+ (* seed 1103515245) 12345) #x7FFFFFFF))
      (define raw (- (/ (remainder next-seed 256) 128.0) 1.0))
      (define hp (* 0.55 (- raw prev)))
      (define env (exp (* -11.0 (/ i len))))
      (bytes-set! out i (signed->u8 (inexact->exact (round (* 96.0 env hp)))))
      (loop (+ i 1) next-seed raw)))
  out)

(define (build-default-samples)
  ;; (name bytes-data vol loop-start loop-len)
  (list
   (list "LSL Lead Pulse" (make-pulse-sample 32 0.28 84) 56 0 32)
   (list "LSL Pad Tri" (make-triangle-sample 32 76) 44 0 32)
   (list "LSL Bass Saw" (make-saw-sample 64 96) 60 0 64)
   (list "LSL Kick 80s" (make-kick-sample 1280) 64 0 2)
   (list "LSL Gate Snare" (make-snare-sample 1024) 58 0 2)
   (list "LSL Crisp Hat" (make-hihat-sample 512) 42 0 2)))

(define (encode-cell! buf offset sample period effect param)
  (define s (bitwise-and sample #x1F))
  (define p (bitwise-and period #x0FFF))
  (define e (bitwise-and effect #x0F))
  (define prm (bitwise-and param #xFF))
  (bytes-set! buf offset (bitwise-ior (bitwise-and s #xF0) (bitwise-and (arithmetic-shift p -8) #x0F)))
  (bytes-set! buf (+ offset 1) (bitwise-and p #xFF))
  (bytes-set! buf (+ offset 2) (bitwise-ior (arithmetic-shift (bitwise-and s #x0F) 4) e))
  (bytes-set! buf (+ offset 3) prm))

(define (export-soundtrack->mod-bytes song-id)
  (define track (get-soundtrack song-id))
  (define title (hash-ref track 'title "LSL Track"))
  (define bpm (hash-ref track 'bpm 112))
  (define speed (hash-ref track 'speed 6))
  (define rows (hash-ref track 'rows '()))
  (define samples (build-default-samples))
  (define sample-data-size
    (let loop ([ss samples] [acc 0])
      (if (null? ss)
          acc
          (loop (cdr ss) (+ acc (bytes-length (cadr (car ss))))))))
  (define header-size 1084)
  (define pattern-size 1024)
  (define total-size (+ header-size pattern-size sample-data-size))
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

  ;; 950: song length = 1, 951: restart byte = 127, 952..1079: order 0, 1080..1083: "M.K."
  (bytes-set! buf 950 1)
  (bytes-set! buf 951 127)
  (write-ascii! buf 1080 4 "M.K.")

  ;; 1084..2107: 64 rows x 4 channels x 4 bytes
  (let rloop ([r 0] [rs rows])
    (when (< r 64)
      (define row-cells
        (if (pair? rs)
            (car rs)
            (list empty-cell empty-cell empty-cell empty-cell)))
      (let cloop ([ch 0] [cs row-cells])
        (when (< ch 4)
          (define c (if (pair? cs) (car cs) empty-cell))
          (define off (+ header-size (* r 16) (* ch 4)))
          (define eff (hash-ref c 'effect 0))
          (define prm (hash-ref c 'param 0))
          (define final-eff
            (cond
              [(and (= r 0) (= ch 2) (= eff 0)) #x0F]
              [(and (= r 0) (= ch 3) (= eff 0)) #x0F]
              [else eff]))
          (define final-prm
            (cond
              [(and (= r 0) (= ch 2) (= eff 0)) (max 1 (min 31 speed))]
              [(and (= r 0) (= ch 3) (= eff 0)) (max 32 (min 255 bpm))]
              [else prm]))
          (encode-cell! buf
                        off
                        (hash-ref c 'sample 0)
                        (hash-ref c 'period 0)
                        final-eff
                        final-prm)
          (cloop (+ ch 1) (if (pair? cs) (cdr cs) '()))))
      (rloop (+ r 1) (if (pair? rs) (cdr rs) '()))))

  ;; Append PCM sample data
  (let sloop ([ss samples] [pos (+ header-size pattern-size)])
    (when (pair? ss)
      (define s-bytes (cadr (car ss)))
      (define s-len (bytes-length s-bytes))
      (let copy-loop ([bi 0])
        (when (< bi s-len)
          (bytes-set! buf (+ pos bi) (bytes-ref s-bytes bi))
          (copy-loop (+ bi 1))))
      (sloop (cdr ss) (+ pos s-len))))

  buf)
