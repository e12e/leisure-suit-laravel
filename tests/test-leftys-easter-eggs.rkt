#lang racket/base

(require rackunit
         racket/list
         racket/string
         "../core/world.rkt"
         "../core/actions.rkt"
         "../core/parser.rkt"
         "../core/rulebooks.rkt"
         (prefix-in bar: "../examples/leftys-crud-bar.lsl"))

(define (run-cmd state text)
  (define parsed (parse-command state text))
  (check-pred parse-ok? parsed (format "Expected parse-ok for ~s, got ~s" text parsed))
  (execute-action state (parse-ok-action parsed)))

(define (has-teleport-diff? res wid route)
  (for/or ([d (in-list (action-result-diffs res))])
    (and (equal? (hash-ref d "type" #f) "teleport")
         (equal? (hash-ref d "worldId" #f) wid)
         (equal? (hash-ref d "roomRoute" #f) route))))

(define mobile-min-w (/ (* 44.0 100.0) 360.0))
(define mobile-min-h (/ (* 44.0 100.0) 202.5))

(define (effective-mobile-box r)
  (define x (exact->inexact (car r)))
  (define y (exact->inexact (cadr r)))
  (define w (exact->inexact (caddr r)))
  (define h (exact->inexact (cadddr r)))
  (define ew (min 100.0 (max w mobile-min-w)))
  (define eh (min 100.0 (max h mobile-min-h)))
  (define ex (min (max 0.0 x) (- 100.0 ew)))
  (define ey (min (max 0.0 y) (- 100.0 eh)))
  (list ex ey ew eh))

(define (box-center r)
  (cons (+ (car r) (/ (caddr r) 2.0))
        (+ (cadr r) (/ (cadddr r) 2.0))))

(define (boxes-overlap? a b)
  (define ax1 (car a))
  (define ay1 (cadr a))
  (define ax2 (+ ax1 (caddr a)))
  (define ay2 (+ ay1 (cadddr a)))
  (define bx1 (car b))
  (define by1 (cadr b))
  (define bx2 (+ bx1 (caddr b)))
  (define by2 (+ by1 (cadddr b)))
  (and (< ax1 bx2) (< bx1 ax2) (< ay1 by2) (< by1 ay2)))

(define (room-hotspot-boxes r)
  (append
   (for/list ([(k hs) (in-hash (room-def-exit-hotspots r))])
     (cons (format "exit:~a" k)
           (list (hotspot-def-x hs) (hotspot-def-y hs) (hotspot-def-w hs) (hotspot-def-h hs))))
   (for/list ([(k hs) (in-hash (room-def-hotspots r))])
     (cons (format "thing:~a" k)
           (list (hotspot-def-x hs) (hotspot-def-y hs) (hotspot-def-w hs) (hotspot-def-h hs))))))

(define (check-room-separation spec room-id [ignored-pairs '()])
  (define r (world-room spec room-id))
  (check-not-false r (format "Missing room ~a" room-id))
  (define boxes (room-hotspot-boxes r))
  (for ([i (in-range (length boxes))])
    (for ([j (in-range (+ i 1) (length boxes))])
      (define a (list-ref boxes i))
      (define b (list-ref boxes j))
      (unless (or (member (list (car a) (car b)) ignored-pairs)
                  (member (list (car b) (car a)) ignored-pairs))
        (define ra (cdr a))
        (define rb (cdr b))
        (define ma (effective-mobile-box ra))
        (define mb (effective-mobile-box rb))
        (define ca (box-center ra))
        (define cb (box-center rb))
        (define mca (box-center ma))
        (define mcb (box-center mb))
        (define dx (abs (- (car ca) (car cb))))
        (define dy (abs (- (cdr ca) (cdr cb))))
        (define mdx (abs (- (car mca) (car mcb))))
        (define mdy (abs (- (cdr mca) (cdr mcb))))
        (check-false (boxes-overlap? ra rb)
                     (format "Desktop overlap in ~a: ~a ~a vs ~a ~a" room-id (car a) ra (car b) rb))
        (check-false (boxes-overlap? ma mb)
                     (format "Mobile min-44px overlap in ~a: ~a ~a vs ~a ~a" room-id (car a) ma (car b) mb))
        (check-true (or (>= dx 14.0) (>= dy 24.0))
                    (format "Center separation < (14%, 24%) in ~a: ~a vs ~a (dx=~a dy=~a)"
                            room-id (car a) (car b) dx dy))
        (check-true (or (>= mdx 14.0) (>= mdy 24.0))
                    (format "Mobile center separation < (14%, 24%) in ~a: ~a vs ~a (mdx=~a mdy=~a)"
                            room-id (car a) (car b) mdx mdy))))))

(test-case "OS/2 Warp Ad in The Back Alley and OS/2 Neon Billboard in The VIP Lounge"
  (define s0 (bar:make-world-state))
  (define warp-ad (world-get-thing s0 'os2-warp-ad))
  (check-not-false warp-ad)
  (check-equal? (thing-inst-room-id warp-ad) 'back-alley)
  (check-false (thing-inst-portable? warp-ad))

  (define r-ex-ad (run-cmd s0 "examine OS/2 Warp Ad"))
  (check-true (action-result-ok? r-ex-ad))
  (define ex-ad-text (string-join (action-result-messages r-ex-ad) " "))
  (check-true (string-contains? ex-ad-text "OS/2 Warp 3"))
  (check-true (string-contains? ex-ad-text "WebExplorer"))

  (define r-use-ad (run-cmd s0 "use Warp Ad"))
  (check-true (action-result-ok? r-use-ad))
  (check-true (string-contains? (car (action-result-messages r-use-ad)) "OS/2 Warp 3"))

  ;; Unlock VIP Lounge and verify OS/2 Neon Billboard
  (define s-auth (action-result-state (run-cmd s0 "use The ID Card")))
  (define s-bar (action-result-state (run-cmd s-auth "west")))
  (define s-vip (action-result-state (run-cmd s-bar "north")))
  (check-equal? (world-state-current-room s-vip) 'vip-lounge)

  (define billboard (world-get-thing s-vip 'os2-neon-billboard))
  (check-not-false billboard)
  (check-equal? (thing-inst-room-id billboard) 'vip-lounge)
  (check-false (thing-inst-portable? billboard))

  (define r-ex-bb (run-cmd s-vip "examine OS/2 Neon Billboard"))
  (check-true (action-result-ok? r-ex-bb))
  (define ex-bb-text (string-join (action-result-messages r-ex-bb) " "))
  (check-true (string-contains? ex-bb-text "OS/2 Warp Connect"))
  (check-true (string-contains? ex-bb-text "Lotus SmartSuite"))

  (define r-use-bb (run-cmd s-vip "use Neon Billboard"))
  (check-true (action-result-ok? r-use-bb))
  (check-true (string-contains? (car (action-result-messages r-use-bb)) "OS/2 Warp Connect")))

(test-case "PowerBuilder Hawker, PowerBuilder Sign, and Lotus Seller grant and validate 1995 licenses"
  (define s0 (bar:make-world-state))
  ;; Both licenses begin offstage (not in inventory and not placed on stage)
  (define pb-lic0 (world-get-thing s0 'powerbuilder-license))
  (define lotus-lic0 (world-get-thing s0 'lotus-license))
  (check-not-false pb-lic0)
  (check-not-false lotus-lic0)
  (check-false (thing-inst-room-id pb-lic0))
  (check-false (thing-inst-owner-id pb-lic0))
  (check-false (thing-inst-room-id lotus-lic0))
  (check-false (thing-inst-owner-id lotus-lic0))

  ;; Talking to PowerBuilder Hawker transfers PowerBuilder License to inventory
  (define r-pb-talk1 (run-cmd s0 "talk PowerBuilder Hawker"))
  (check-true (action-result-ok? r-pb-talk1))
  (check-true (string-contains? (car (action-result-messages r-pb-talk1)) "PowerBuilder 6.5"))
  (define s1 (action-result-state r-pb-talk1))
  (check-equal? (thing-inst-owner-id (world-get-thing s1 'powerbuilder-license)) 'player)

  ;; Using PowerBuilder License prints 1995 serial certificate gag
  (define r-pb-use (run-cmd s1 "use PowerBuilder License"))
  (check-true (action-result-ok? r-pb-use))
  (check-true (string-contains? (car (action-result-messages r-pb-use)) "PB65-DW95-1995-Y2K"))

  ;; Second talk acknowledges already carrying license
  (define r-pb-talk2 (run-cmd s1 "talk PowerBuilder Hawker"))
  (check-true (action-result-ok? r-pb-talk2))
  (check-true (string-contains? (car (action-result-messages r-pb-talk2)) "already"))

  ;; Using PowerBuilder Sign from fresh state also grants PowerBuilder License
  (define r-sign-use (run-cmd s0 "use PowerBuilder Sign"))
  (check-true (action-result-ok? r-sign-use))
  (check-equal? (thing-inst-owner-id (world-get-thing (action-result-state r-sign-use) 'powerbuilder-license)) 'player)

  ;; Walk to Leftys Bar, get Lotus License from Lotus Seller, and use it
  (define s-bar (action-result-state (run-cmd s1 "west")))
  (define r-lotus-talk1 (run-cmd s-bar "talk Lotus Seller"))
  (check-true (action-result-ok? r-lotus-talk1))
  (check-true (string-contains? (car (action-result-messages r-lotus-talk1)) "Lotus"))
  (define s-lotus (action-result-state r-lotus-talk1))
  (check-equal? (thing-inst-owner-id (world-get-thing s-lotus 'lotus-license)) 'player)

  (define r-lotus-use (run-cmd s-lotus "use Lotus License"))
  (check-true (action-result-ok? r-lotus-use))
  (check-true (string-contains? (car (action-result-messages r-lotus-use)) "LOTUS-123R5-OS2-WFW"))

  ;; Using Lotus Seller from fresh bar state also grants Lotus License
  (define s-bar-fresh (action-result-state (run-cmd s0 "west")))
  (define r-lotus-use-seller (run-cmd s-bar-fresh "use Lotus Seller"))
  (check-true (action-result-ok? r-lotus-use-seller))
  (check-equal? (thing-inst-owner-id (world-get-thing (action-result-state r-lotus-use-seller) 'lotus-license)) 'player))

(test-case "drink/sip synonyms on Client Cold Brew and Frontier Whiskey plus Bar Map client-homepage link"
  (define s0 (bar:make-world-state))
  (define s-auth (action-result-state (run-cmd s0 "use The ID Card")))
  (define s-bar (action-result-state (run-cmd s-auth "west")))

  ;; Frontier Whiskey via drink and sip synonyms
  (define r-drink-whiskey (run-cmd s-bar "drink Frontier Whiskey"))
  (check-true (action-result-ok? r-drink-whiskey))
  (check-true (has-teleport-diff? r-drink-whiskey "oregon-trail" "/independence"))

  (define r-sip-whiskey (run-cmd s-bar "sip Whiskey"))
  (check-true (action-result-ok? r-sip-whiskey))
  (check-true (has-teleport-diff? r-sip-whiskey "oregon-trail" "/independence"))

  ;; Client Cold Brew in The VIP Lounge via drink and sip synonyms
  (define s-vip (action-result-state (run-cmd s-bar "north")))
  (define cold-brew (world-get-thing s-vip 'client-cold-brew))
  (check-not-false cold-brew)
  (check-equal? (thing-inst-room-id cold-brew) 'vip-lounge)

  (define r-drink-cb (run-cmd s-vip "drink Client Cold Brew"))
  (check-true (action-result-ok? r-drink-cb))
  (check-true (has-teleport-diff? r-drink-cb "client-homepage" "/studio"))
  (check-true (string-contains? (car (action-result-messages r-drink-cb)) "Northwind Studio"))

  (define r-sip-cb (run-cmd s-vip "sip Cold Brew"))
  (check-true (action-result-ok? r-sip-cb))
  (check-true (has-teleport-diff? r-sip-cb "client-homepage" "/studio"))

  ;; Bar Map & worldLinks include client-homepage
  (define bar-map-desc (thing-inst-description (world-get-thing s0 'bar-map)))
  (check-true (string-contains? bar-map-desc "[Client Homepage](lsl://world/client-homepage/studio)"))
  (define r-map (run-cmd s0 "use The Bar Map"))
  (check-true (action-result-ok? r-map))
  (check-true (string-contains? (car (action-result-messages r-map)) "Client Homepage"))

  (define scene (build-scene-data s-vip))
  (define wlinks (hash-ref scene "worldLinks" '()))
  (check-true (for/or ([wl (in-list wlinks)])
                (and (equal? (hash-ref wl "thingId" #f) "client-cold-brew")
                     (equal? (hash-ref wl "worldId" #f) "client-homepage")
                     (equal? (hash-ref wl "roomRoute" #f) "/studio")))))

(test-case "Hotspot and exit (14%, 24%) center separation in Back Alley, Leftys Bar, and VIP Lounge"
  (check-room-separation bar:world-spec 'back-alley)
  (check-room-separation
   bar:world-spec
   'leftys-bar
   '(("thing:lefty" "thing:house-ale")
     ("thing:house-ale" "thing:velvet-martini")))
  (check-room-separation bar:world-spec 'vip-lounge))
