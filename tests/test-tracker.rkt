#lang racket/base

(require rackunit
         "../core/tracker.rkt")

(test-case "protracker period and frequency conversions"
  (check-equal? (note->period "C-2") 428)
  (check-equal? (note->period "A-2") 254)
  (check-equal? (note->period "---") 0)
  (check-equal? (period->note 428) "C-2")
  (check-equal? (period->note 0) "---")
  (define c2-hz (period->hz 428))
  (check-true (and (> c2-hz 8280.0) (< c2-hz 8295.0))))

(test-case "soundtrack catalog and room bindings"
  (define tracks (list-soundtracks))
  (check-equal? (length tracks) 6)
  (define ids (map (lambda (t) (hash-ref t 'id)) tracks))
  (check-not-false (member "alley-vice" ids))
  (check-not-false (member "leftys-lounge" ids))
  (check-not-false (member "vip-velvet" ids))
  (check-not-false (member "space-editorial" ids))
  (check-not-false (member "rolodex-synth" ids))
  (check-not-false (member "la-midnight-rain" ids))

  (check-equal? (soundtrack-for-room "leftys-bar" "back-alley") "alley-vice")
  (check-equal? (soundtrack-for-room "leftys-bar" "leftys-bar") "leftys-lounge")
  (check-equal? (soundtrack-for-room "leftys-bar" "vip-lounge") "vip-velvet")
  (check-equal? (soundtrack-for-room "blog-wiki" "editorial-desk") "space-editorial")
  (check-equal? (soundtrack-for-room "tiny-linkedin" "networking-lobby") "rolodex-synth")
  (check-equal? (soundtrack-for-room "custom" "midnight-diner") "la-midnight-rain")

  (for-each (lambda (id)
              (define song (get-soundtrack id))
              (define rows (hash-ref song 'rows))
              (check-equal? (length rows) 64)
              (check-equal? (length (car rows)) 4))
            ids))

(test-case "ProTracker M.K. binary MOD exporter generates valid 4ch module"
  (define mod-bytes (export-soundtrack->mod-bytes "leftys-lounge"))
  (check-true (bytes? mod-bytes))
  (check-true (> (bytes-length mod-bytes) 4000))
  ;; 1080..1083 must be M.K.
  (check-equal? (subbytes mod-bytes 1080 1084) #"M.K.")
  ;; Title starts with "Lefty's Last Call"
  (check-equal? (subbytes mod-bytes 0 17) #"Lefty's Last Call")
  ;; Song length at byte 950 is 1
  (check-equal? (bytes-ref mod-bytes 950) 1))
