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
  (check-true (string-contains? (thing-inst-description warp-ad) "Paul Rand"))
  (check-true (string-contains? (thing-inst-description warp-ad) "International Business Machines"))
  (check-false (string-contains? (thing-inst-description warp-ad) "AI-generated"))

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

(test-case "Thinking Machines Ad, Lotus Notes Ad, and Bar Terminal hotspots, poster props, and CHM notice"
  (define s0 (bar:make-world-state))
  (define tm-ad (world-get-thing s0 'thinking-machines-ad))
  (check-not-false tm-ad)
  (check-equal? (thing-inst-room-id tm-ad) 'back-alley)
  (check-false (thing-inst-portable? tm-ad))
  (check-equal? (hash-ref (thing-inst-properties tm-ad) 'poster #f)
                "./assets/posters/thinking-machines-1.webp")
  (check-true (string-contains? (hash-ref (thing-inst-properties tm-ad) 'poster-gallery "")
                                "./assets/posters/thinking-machines-3.webp"))

  (define os2-ad (world-get-thing s0 'os2-warp-ad))
  (check-not-false os2-ad)
  (check-equal? (hash-ref (thing-inst-properties os2-ad) 'poster #f)
                "./assets/posters/os2-warp-ad.webp")

  (define pb-sign (world-get-thing s0 'powerbuilder-sign))
  (check-not-false pb-sign)
  (check-equal? (hash-ref (thing-inst-properties pb-sign) 'poster #f)
                "./assets/posters/powerbuilder-sign.webp")

  (define r-ex-hawker (run-cmd s0 "examine PowerBuilder Hawker"))
  (check-true (action-result-ok? r-ex-hawker))
  (check-true (string-contains? (string-join (action-result-messages r-ex-hawker) " ") "Hot Soup"))

  (define r-syn-seller (run-cmd s0 "talk license seller"))
  (check-true (action-result-ok? r-syn-seller))
  (check-true (string-contains? (car (action-result-messages r-syn-seller)) "PowerBuilder 6.5"))

  (define r-syn-sign (run-cmd s0 "examine cardboard sign"))
  (check-true (action-result-ok? r-syn-sign))
  (check-true (string-contains? (string-join (action-result-messages r-syn-sign) " ") "Hot Soup"))

  (define r-ex-tm (run-cmd s0 "examine Thinking Machines Ad"))
  (check-true (action-result-ok? r-ex-tm))
  (define ex-tm-text (string-join (action-result-messages r-ex-tm) " "))
  (check-true (string-contains? ex-tm-text "Connection Machine"))
  (check-true (string-contains? ex-tm-text "AI-generated"))
  (check-true (string-contains? ex-tm-text "https://www.computerhistory.org/brochures/doc-437295724ba41/"))

  (define r-use-tm (run-cmd s0 "use Connection Machine Ad"))
  (check-true (action-result-ok? r-use-tm))
  (check-true (string-contains? (car (action-result-messages r-use-tm)) "./assets/posters/thinking-machines-1.webp"))

  (define s-bar (action-result-state (run-cmd s0 "west")))
  (define ln-ad (world-get-thing s-bar 'lotus-notes-ad))
  (check-not-false ln-ad)
  (check-equal? (thing-inst-room-id ln-ad) 'leftys-bar)
  (check-false (thing-inst-portable? ln-ad))
  (check-equal? (hash-ref (thing-inst-properties ln-ad) 'poster #f)
                "./assets/posters/lotus-notes-ad.webp")

  (define r-ex-ln (run-cmd s-bar "examine Lotus Notes Ad"))
  (check-true (action-result-ok? r-ex-ln))
  (define ex-ln-text (string-join (action-result-messages r-ex-ln) " "))
  (check-true (string-contains? ex-ln-text "Lotus Notes Release 4"))
  (check-true (string-contains? ex-ln-text "AI-generated"))

  (define r-use-ln (run-cmd s-bar "use Lotus Poster"))
  (check-true (action-result-ok? r-use-ln))
  (check-true (string-contains? (car (action-result-messages r-use-ln)) "./assets/posters/lotus-notes-ad.webp"))

  (define term (world-get-thing s-bar 'bar-terminal))
  (check-not-false term)
  (check-equal? (thing-inst-room-id term) 'leftys-bar)
  (check-false (thing-inst-portable? term))

  (define r-ex-term (run-cmd s-bar "examine Bar Terminal"))
  (check-true (action-result-ok? r-ex-term))
  (define r-use-term (run-cmd s-bar "use Terminal"))
  (check-true (action-result-ok? r-use-term))
  (check-true (string-contains? (car (action-result-messages r-use-term)) "Bar Terminal")))

(test-case "PowerBuilder Hawker Hot Soup trade and Lotus Seller $8 cash trade"
  (define s0 (bar:make-world-state))
  (check-equal? (world-flag s0 'cash #f) 25)
  ;; PowerBuilder License, Lotus License, and Hot Soup begin offstage
  (define pb-lic0 (world-get-thing s0 'powerbuilder-license))
  (define lotus-lic0 (world-get-thing s0 'lotus-license))
  (define soup0 (world-get-thing s0 'hot-soup))
  (check-not-false pb-lic0)
  (check-not-false lotus-lic0)
  (check-not-false soup0)
  (check-false (thing-inst-room-id pb-lic0))
  (check-false (thing-inst-owner-id pb-lic0))
  (check-false (thing-inst-room-id lotus-lic0))
  (check-false (thing-inst-owner-id lotus-lic0))
  (check-false (thing-inst-room-id soup0))
  (check-false (thing-inst-owner-id soup0))

  ;; Talking to PowerBuilder Hawker or using sign without Hot Soup directs player to Lefty ($5)
  (define r-pb-no-soup (run-cmd s0 "talk PowerBuilder Hawker"))
  (check-true (action-result-ok? r-pb-no-soup))
  (check-true (string-contains? (car (action-result-messages r-pb-no-soup)) "Hot Soup"))
  (check-false (thing-inst-owner-id (world-get-thing (action-result-state r-pb-no-soup) 'powerbuilder-license)))

  (define r-sign-no-soup (run-cmd s0 "use PowerBuilder Sign"))
  (check-true (action-result-ok? r-sign-no-soup))
  (check-true (string-contains? (car (action-result-messages r-sign-no-soup)) "Hot Soup"))
  (check-false (thing-inst-owner-id (world-get-thing (action-result-state r-sign-no-soup) 'powerbuilder-license)))

  ;; Ordering Hot Soup outside Leftys Bar is refused with 404
  (define r-soup-alley (run-cmd s0 "order Hot Soup"))
  (check-false (action-result-ok? r-soup-alley))
  (check-equal? (action-result-status r-soup-alley) 404)

  ;; Walk to Leftys Bar, buy Hot Soup ($5), verify cash = 20 and Hot Soup in inventory
  (define s-bar (action-result-state (run-cmd s0 "west")))
  (define r-buy-soup (run-cmd s-bar "buy soup"))
  (check-true (action-result-ok? r-buy-soup))
  (define s-with-soup (action-result-state r-buy-soup))
  (check-equal? (world-flag s-with-soup 'cash #f) 20)
  (check-equal? (thing-inst-owner-id (world-get-thing s-with-soup 'hot-soup)) 'player)

  ;; Ordering Hot Soup when cash < 5 fails cleanly with 422
  (define s-broke (world-set-flag s-bar 'cash 3))
  (define r-soup-broke (run-cmd s-broke "order Hot Soup"))
  (check-false (action-result-ok? r-soup-broke))
  (check-equal? (action-result-status r-soup-broke) 422)
  (check-equal? (world-flag (action-result-state r-soup-broke) 'cash #f) 3)

  ;; Return to Back Alley and trade Hot Soup for PowerBuilder License
  (define s-alley-soup (action-result-state (run-cmd s-with-soup "east")))
  (define r-pb-talk1 (run-cmd s-alley-soup "talk PowerBuilder Hawker"))
  (check-true (action-result-ok? r-pb-talk1))
  (check-true (string-contains? (car (action-result-messages r-pb-talk1)) "PowerBuilder 6.5"))
  (define s1 (action-result-state r-pb-talk1))
  (check-equal? (thing-inst-owner-id (world-get-thing s1 'powerbuilder-license)) 'player)
  (check-false (thing-inst-owner-id (world-get-thing s1 'hot-soup)))
  (check-false (thing-inst-room-id (world-get-thing s1 'hot-soup)))

  ;; Using PowerBuilder License prints 1995 serial certificate gag
  (define r-pb-use (run-cmd s1 "use PowerBuilder License"))
  (check-true (action-result-ok? r-pb-use))
  (check-true (string-contains? (car (action-result-messages r-pb-use)) "PB65-DW95-1995-Y2K"))

  ;; Second talk acknowledges already carrying license
  (define r-pb-talk2 (run-cmd s1 "talk PowerBuilder Hawker"))
  (check-true (action-result-ok? r-pb-talk2))
  (check-true (string-contains? (car (action-result-messages r-pb-talk2)) "already"))

  ;; Using Hot Soup directly in Back Alley also completes the trade
  (define r-soup-use (run-cmd s-alley-soup "use Hot Soup"))
  (check-true (action-result-ok? r-soup-use))
  (define s-soup-used (action-result-state r-soup-use))
  (check-equal? (thing-inst-owner-id (world-get-thing s-soup-used 'powerbuilder-license)) 'player)
  (check-false (thing-inst-owner-id (world-get-thing s-soup-used 'hot-soup)))

  ;; Walk to Leftys Bar, buy Lotus License ($8 cash -> 12 remaining), and use it
  (define s-bar2 (action-result-state (run-cmd s1 "west")))
  (define r-lotus-talk1 (run-cmd s-bar2 "talk Lotus Seller"))
  (check-true (action-result-ok? r-lotus-talk1))
  (check-true (string-contains? (car (action-result-messages r-lotus-talk1)) "Lotus"))
  (define s-lotus (action-result-state r-lotus-talk1))
  (check-equal? (world-flag s-lotus 'cash #f) 12)
  (check-equal? (thing-inst-owner-id (world-get-thing s-lotus 'lotus-license)) 'player)

  (define r-lotus-use (run-cmd s-lotus "use Lotus License"))
  (check-true (action-result-ok? r-lotus-use))
  (check-true (string-contains? (car (action-result-messages r-lotus-use)) "LOTUS-123R5-OS2-WFW"))

  ;; Using Lotus Seller from fresh bar state deducts $8 -> 17 remaining; cash < 8 refuses 422
  (define r-lotus-use-seller (run-cmd s-bar "use Lotus Seller"))
  (check-true (action-result-ok? r-lotus-use-seller))
  (check-equal? (world-flag (action-result-state r-lotus-use-seller) 'cash #f) 17)
  (check-equal? (thing-inst-owner-id (world-get-thing (action-result-state r-lotus-use-seller) 'lotus-license)) 'player)

  (define s-low-cash (world-set-flag s-bar 'cash 7))
  (define r-lotus-refuse-talk (run-cmd s-low-cash "talk Lotus Seller"))
  (check-false (action-result-ok? r-lotus-refuse-talk))
  (check-equal? (action-result-status r-lotus-refuse-talk) 422)
  (define r-lotus-refuse-use (run-cmd s-low-cash "use Lotus Seller"))
  (check-false (action-result-ok? r-lotus-refuse-use))
  (check-equal? (action-result-status r-lotus-refuse-use) 422))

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
  (check-room-separation bar:world-spec 'vip-lounge)
  (check-room-separation bar:world-spec 'larrys-office))

(define (has-open-screen-diff? res tab [mode #f])
  (for/or ([d (in-list (action-result-diffs res))])
    (and (equal? (hash-ref d "type" #f) "open-screen")
         (equal? (hash-ref d "tab" #f) tab)
         (or (not mode) (equal? (hash-ref d "mode" #f) mode)))))

(test-case "Larrys Office (Floppies\"R\"us loft) above The Back Alley opens self-host, Cloudflare vault, admin, and voiceover screens"
  (define s0 (bar:make-world-state))
  (define r-up (run-cmd s0 "up"))
  (check-true (action-result-ok? r-up))
  (define s-office (action-result-state r-up))
  (check-equal? (world-state-current-room s-office) 'larrys-office)

  (define office-room (world-room bar:world-spec 'larrys-office))
  (check-equal? (room-def-route office-room) "/office")

  (define flop-sign (world-get-thing s-office 'floppies-r-us-sign))
  (check-not-false flop-sign)
  (check-equal? (thing-inst-room-id flop-sign) 'larrys-office)
  (check-equal? (hash-ref (thing-inst-properties flop-sign) 'poster #f)
                "./assets/posters/flopperus-sign.webp")

  (define r-ex-sign (run-cmd s-office "examine Floppies R Us Sign"))
  (check-true (action-result-ok? r-ex-sign))
  (check-true (string-contains? (string-join (action-result-messages r-ex-sign) " ")
                                "Floppies\"R\"us"))
  (check-true (string-contains? (string-join (action-result-messages r-ex-sign) " ")
                                "We will distribute it for you wholesale."))

  (define r-use-self-host (run-cmd s-office "use Self Host Desk"))
  (check-true (action-result-ok? r-use-self-host))
  (check-true (has-open-screen-diff? r-use-self-host "publish" "cloudflare-pages"))

  (define r-want-self-host (run-cmd s-office "I want to self-host"))
  (check-true (action-result-ok? r-want-self-host))
  (check-true (has-open-screen-diff? r-want-self-host "publish" "cloudflare-pages"))

  (define r-vault (run-cmd s-office "use Cloudflare Vault Safe"))
  (check-true (action-result-ok? r-vault))
  (check-true (has-open-screen-diff? r-vault "vault" "cloudflare_pages"))

  (define r-vault-phrase (run-cmd s-office "insert secret key"))
  (check-true (action-result-ok? r-vault-phrase))
  (check-true (has-open-screen-diff? r-vault-phrase "vault" "cloudflare_pages"))

  (define r-admin (run-cmd s-office "use Admin Telemetry Console"))
  (check-true (action-result-ok? r-admin))
  (check-true (has-open-screen-diff? r-admin "admin"))

  (define r-media (run-cmd s-office "use Voiceover Tape Deck"))
  (check-true (action-result-ok? r-media))
  (check-true (has-open-screen-diff? r-media "media"))

  (define r-dup (run-cmd s-office "use Floppy Duplicator Tower"))
  (check-true (action-result-ok? r-dup))
  (check-true (string-contains? (car (action-result-messages r-dup)) "SELF-HOST.ZIP"))

  ;; Workbench Desk / Studio Terminal in Larrys Office opens spec, publish, media, self-host
  (define wb-desk (world-get-thing s-office 'workbench-desk))
  (check-not-false wb-desk)
  (check-equal? (thing-inst-room-id wb-desk) 'larrys-office)
  (check-false (thing-inst-portable? wb-desk))

  (define r-wb-spec (run-cmd s-office "use Studio Terminal"))
  (check-true (action-result-ok? r-wb-spec))
  (check-true (has-open-screen-diff? r-wb-spec "spec"))

  (for ([tab (in-list '("spec" "publish" "media" "self-host"))])
    (define r-tab (run-cmd s-office (string-append "open " tab)))
    (check-true (action-result-ok? r-tab) (format "open ~a failed" tab))
    (check-true (has-open-screen-diff? r-tab tab) (format "missing open-screen ~a diff" tab)))

  (define r-down (run-cmd s-office "down"))
  (check-true (action-result-ok? r-down))
  (check-equal? (world-state-current-room (action-result-state r-down)) 'back-alley)

  ;; Legacy save migration restores all Larrys Office fixtures (including Workbench Desk)
  (define pruned-things
    (for/fold ([acc (world-state-things s0)])
              ([tid (in-list '(floppies-r-us-sign
                               self-host-desk
                               cloudflare-vault-safe
                               admin-telemetry-console
                               voiceover-tape-deck
                               floppy-duplicator-tower
                               workbench-desk))])
      (hash-remove acc tid)))
  (define legacy-state
    (struct-copy world-state s0 [things pruned-things]))
  (define reconciled (reconcile-state-fixtures legacy-state))
  (for ([tid (in-list '(floppies-r-us-sign
                        self-host-desk
                        cloudflare-vault-safe
                        admin-telemetry-console
                        voiceover-tape-deck
                        floppy-duplicator-tower
                        workbench-desk))])
    (define inst (world-get-thing reconciled tid))
    (check-not-false inst (format "Missing reconciled fixture ~a" tid))
    (check-equal? (thing-inst-room-id inst) 'larrys-office)))
