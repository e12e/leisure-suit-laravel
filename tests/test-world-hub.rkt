#lang racket/base

(require rackunit
         racket/file
         racket/list
         racket/runtime-path
         racket/string
         "../core/world.rkt"
         "../core/actions.rkt"
         "../core/effects.rkt"
         "../core/parser.rkt"
         "../core/rulebooks.rkt"
         "../core/lsl-compiler.rkt"
         (prefix-in bar: "../examples/leftys-crud-bar.lsl")
         (prefix-in blog: "../examples/blog-wiki.lsl")
         (prefix-in linkedin: "../examples/tiny-linkedin.lsl")
         (prefix-in oregon: "../examples/oregon-trail.lsl")
         (prefix-in larry: "../examples/where-in-the-world-is-larry.lsl")
         (prefix-in chirper: "../examples/chirper.lsl")
         (prefix-in rss: "../examples/rss-reader.lsl")
         (prefix-in corp: "../examples/corporate-wiki.lsl")
         (prefix-in client: "../examples/client-homepage.lsl")
         (prefix-in workshop: "../examples/webapp-tutorial.lsl")
         (prefix-in nsfw: "../examples/nsfw-catalog.lsl"))

(define-runtime-path bar-lsl-path "../examples/leftys-crud-bar.lsl")
(define-runtime-path blog-lsl-path "../examples/blog-wiki.lsl")

(define (run-cmd state text)
  (define parsed (parse-command state text))
  (check-pred parse-ok? parsed (format "Expected parse-ok for ~s, got ~s" text parsed))
  (execute-action state (parse-ok-action parsed)))

(define (thing-corpus t)
  (define parts
    (list (thing-inst-name t)
          (thing-inst-description t)))
  (define prop-strs
    (for/list ([(_k v) (in-hash (thing-inst-properties t))])
      (format "~a" v)))
  (string-join (append parts prop-strs) "\n"))

(define (world-corpus state)
  (string-join (map thing-corpus (world-things-list state)) "\n"))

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

(define (check-no-room-hotspot-overlap spec [ignored-by-room (hash)])
  (for ([r (in-list (world-spec-rooms spec))])
    (define ignored-pairs (hash-ref ignored-by-room (room-def-id r) '()))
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
                       (format "Desktop hotspot overlap in ~a: ~a ~a vs ~a ~a"
                               (room-def-id r) (car a) ra (car b) rb))
          (check-false (boxes-overlap? ma mb)
                       (format "390x844 mobile min-44px hotspot overlap in ~a: ~a ~a vs ~a ~a"
                               (room-def-id r) (car a) ma (car b) mb))
          (check-true (or (>= dx 14.0) (>= dy 24.0))
                      (format "Center separation < (14%, 24%) in ~a: ~a vs ~a (dx=~a dy=~a)"
                              (room-def-id r) (car a) (car b) dx dy))
          (check-true (or (>= mdx 14.0) (>= mdy 24.0))
                      (format "390x844 mobile center separation < (14%, 24%) in ~a: ~a vs ~a (mdx=~a mdy=~a)"
                              (room-def-id r) (car a) (car b) mdx mdy)))))))

(test-case "Lefty's CRUD Bar Narnia Hub: teleport drinks, Web links, PowerBuilder sign, Lotus, Elite, OS/2, WfW"
  (define s0 (bar:make-world-state))
  (check-equal? (world-state-current-room s0) 'back-alley)
  (check-false (world-flag s0 'authenticated #t))
  (check-false (world-get-thing s0 'lighter-fluid))
  (check-no-room-hotspot-overlap
   bar:world-spec
   (hash 'leftys-bar
         '(("thing:lefty" "thing:house-ale")
           ("thing:house-ale" "thing:velvet-martini"))))

  (define scene0 (build-scene-data s0))
  (define world-links (hash-ref scene0 "worldLinks" '()))
  (define expected-teleports
    '(("frontier-whiskey" "oregon-trail" "/independence")
      ("parisian-champagne" "where-is-larry" "/paris")
      ("bohemian-absinthe" "where-is-larry" "/prague")
      ("nordic-schnapps" "where-is-larry" "/oslo")
      ("editorial-espresso" "blog-wiki" "/site")
      ("rolodex-spritzer" "tiny-linkedin" "/lobby")
      ("chirp-fizz" "chirper" "/chirps")
      ("syndication-stout" "rss-reader" "/inbox")
      ("workshop-matcha" "webapp-tutorial" "/blog")
      ("workgroup-coffee" "nsfw-catalog" "/catalog")
      ("handbook-earl-grey" "corporate-wiki" "/")))

  (for ([spec-row (in-list expected-teleports)])
    (define tid-str (car spec-row))
    (define wid (cadr spec-row))
    (define route (caddr spec-row))
    (check-true (for/or ([wl (in-list world-links)])
                  (and (equal? (hash-ref wl "thingId" #f) tid-str)
                       (equal? (hash-ref wl "worldId" #f) wid)
                       (equal? (hash-ref wl "roomRoute" #f) route)))
                (format "Missing worldLink for ~a -> ~a~a" tid-str wid route))
    ;; Guest can use teleport drink directly without authenticating
    (define res (execute-action s0 (action 'use (string->symbol tid-str) #f (hasheq))))
    (check-true (action-result-ok? res))
    (check-equal? (action-result-status res) 200)
    (check-true (for/or ([d (in-list (action-result-diffs res))])
                  (and (equal? (hash-ref d "type" #f) "teleport")
                       (equal? (hash-ref d "worldId" #f) wid)
                       (equal? (hash-ref d "roomRoute" #f) route)))
                (format "Missing teleport diff when using ~a" tid-str)))

  ;; In-bar parser abbreviations (e.g. "drink Absinthe", "drink Champagne") work as guest
  (define s-bar (action-result-state (run-cmd s0 "west")))
  (check-equal? (world-state-current-room s-bar) 'leftys-bar)
  (define r-absinthe (run-cmd s-bar "drink Absinthe"))
  (check-true (action-result-ok? r-absinthe))
  (check-true (for/or ([d (in-list (action-result-diffs r-absinthe))])
                (and (equal? (hash-ref d "type" #f) "teleport")
                     (equal? (hash-ref d "worldId" #f) "where-is-larry")
                     (equal? (hash-ref d "roomRoute" #f) "/prague"))))

  ;; PowerBuilder 6.5 hawker + verbatim 3-line sign + flip-side PBL pitch in The Back Alley
  (define pb-sign (world-get-thing s0 'powerbuilder-sign))
  (check-not-false pb-sign)
  (check-equal? (hash-ref (thing-inst-properties pb-sign) 'poster-gallery #f)
                "./assets/posters/powerbuilder-sign.webp,./assets/posters/powerbuilder-sign-back.webp")
  (define sign-desc (thing-inst-description pb-sign))
  (check-true (string-contains? sign-desc "WILL TRADE GENUINE SYBASE POWERBUILDER 6.5 LICENSES FOR A WARM MEAL"))
  (check-true (string-contains? sign-desc "(No DataWindows were harmed in the making of this sign)"))
  (check-true (string-contains? sign-desc "Please help: My legacy client-server app didn't survive Y2K, and SAP won't return my calls."))
  (define r-flip (run-cmd s0 "flip sign"))
  (check-true (action-result-ok? r-flip))
  (check-true (string-contains? (string-join (action-result-messages r-flip) " ")
                                "WILL DEBUG YOUR UNDOCUMENTED PBL FILES FOR SOUP"))
  (define r-hawker (run-cmd s0 "talk PowerBuilder Hawker"))
  (check-true (action-result-ok? r-hawker))

  ;; Lotus seller, Elite Status Radio, OS/2, and Windows for Workgroups
  (define r-lotus (run-cmd s-bar "talk Lotus Seller"))
  (check-true (action-result-ok? r-lotus))
  (check-true (string-contains? (car (action-result-messages r-lotus)) "Lotus"))
  (define r-radio (run-cmd s-bar "use Elite Status Radio"))
  (check-true (action-result-ok? r-radio))
  (define radio-msg (string-join (action-result-messages r-radio) " "))
  (check-true (string-contains? radio-msg "Elite"))
  (check-true (string-contains? radio-msg "Hal Bertram"))
  (check-true (string-contains? radio-msg "Acornsoft"))
  (check-true (string-contains? radio-msg "BBC Micro"))
  (check-true (string-contains? radio-msg "6,400 kills"))
  (check-true (string-contains? radio-msg "Westminster"))
  (check-true (string-contains? radio-msg "Right on, Commander"))
  (check-false (string-contains? radio-msg "OS/2"))
  (check-false (string-contains? radio-msg "Windows for Workgroups"))
  (define r-radio-listen (run-cmd s-bar "listen to radio"))
  (check-true (action-result-ok? r-radio-listen))
  (define radio-listen-msg (string-join (action-result-messages r-radio-listen) " "))
  (check-true (string-contains? radio-listen-msg "Hal Bertram"))
  (check-true (string-contains? radio-listen-msg "Order of Elite"))
  (check-false (string-contains? radio-listen-msg "OS/2"))
  (check-false (string-contains? radio-listen-msg "Windows for Workgroups"))
  (define r-radio-tune (run-cmd s-bar "tune radio"))
  (check-true (action-result-ok? r-radio-tune))
  (define radio-tune-msg (string-join (action-result-messages r-radio-tune) " "))
  (check-true (string-contains? radio-tune-msg "Hal Bertram"))
  (check-true (string-contains? radio-tune-msg "Order of Elite"))
  (check-false (string-contains? radio-tune-msg "OS/2"))
  (check-false (string-contains? radio-tune-msg "Windows for Workgroups"))
  (define r-radio-exam (run-cmd s-bar "examine radio"))
  (check-true (action-result-ok? r-radio-exam))
  (define radio-exam-msg (string-join (action-result-messages r-radio-exam) " "))
  (check-true (string-contains? radio-exam-msg "Hal Bertram"))
  (check-true (string-contains? radio-exam-msg "3 November 1984"))
  (check-true (string-contains? radio-exam-msg "Order of Elite"))
  (check-true (string-contains? radio-exam-msg "BBC Micro"))
  (check-false (string-contains? radio-exam-msg "OS/2"))
  (check-false (string-contains? radio-exam-msg "Windows for Workgroups"))
  (define r-radio-talk (run-cmd s-bar "talk radio"))
  (check-true (action-result-ok? r-radio-talk))
  (define radio-talk-msg (string-join (action-result-messages r-radio-talk) " "))
  (check-true (string-contains? radio-talk-msg "Hal Bertram"))
  (check-true (string-contains? radio-talk-msg "Order of Elite"))
  (check-true (string-contains? radio-talk-msg "BBC Micro"))
  (check-true (string-contains? radio-talk-msg "Westminster"))
  (check-false (string-contains? radio-talk-msg "OS/2"))
  (check-false (string-contains? radio-talk-msg "Windows for Workgroups"))
  (define radio-inst (world-get-thing s-bar 'elite-status-radio))
  (check-false (string-contains? (thing-inst-description radio-inst) "OS/2"))
  (check-false (string-contains? (thing-inst-description radio-inst) "Windows for Workgroups"))

  (define corpus (world-corpus s0))
  (check-true (string-contains? corpus "OS/2"))
  (check-true (string-contains? corpus "Windows for Workgroups"))

  ;; Bar Map contains Web teleport hyperlinks to every bundled world + Larry cities
  (define bar-map-desc (thing-inst-description (world-get-thing s0 'bar-map)))
  (for ([link-target (in-list '("lsl://world/oregon-trail/independence"
                                "lsl://world/where-is-larry/paris"
                                "lsl://world/where-is-larry/prague"
                                "lsl://world/where-is-larry/oslo"
                                "lsl://world/blog-wiki/site"
                                "lsl://world/webapp-tutorial/blog"
                                "lsl://world/tiny-linkedin/lobby"
                                "lsl://world/chirper/chirps"
                                "lsl://world/rss-reader/inbox"
                                "lsl://world/client-homepage/studio"
                                "lsl://world/nsfw-catalog/catalog"
                                "lsl://world/corporate-wiki/"))])
    (check-true (string-contains? bar-map-desc link-target)
                (format "Bar Map missing Web link ~a" link-target)))

  ;; 3-flight Bar Menu, Lefty ask-about-drinks, and Guest Taps in /bar
  (define r-ask-drinks (run-cmd s-bar "ask Lefty about drinks"))
  (check-true (action-result-ok? r-ask-drinks))
  (define ask-msg (string-join (action-result-messages r-ask-drinks) " "))
  (for ([needle (in-list '("Web & Editorial" "Business & Enterprise" "Adventure & Simulation"
                           "Guest Taps" "Workshop Matcha" "Workgroup Coffee" "Handbook Earl Grey"))])
    (check-true (string-contains? ask-msg needle)
                (format "ask Lefty about drinks missing ~a" needle)))

  (define r-bar-menu (run-cmd s-bar "examine Bar Menu"))
  (check-true (action-result-ok? r-bar-menu))
  (define menu-msg (string-join (action-result-messages r-bar-menu) " "))
  (for ([needle (in-list '("Web & Editorial" "Business & Enterprise" "Adventure & Simulation"
                           "Guest Taps" "Workshop Matcha" "Workgroup Coffee" "Handbook Earl Grey"))])
    (check-true (string-contains? menu-msg needle)
                (format "examine Bar Menu missing ~a" needle)))

  (define r-guest-taps (run-cmd s-bar "use Guest Taps"))
  (check-true (action-result-ok? r-guest-taps))
  (check-true (string-contains? (string-join (action-result-messages r-guest-taps) " ")
                                "/api/sites/public"))

  ;; All 6 project worlds include Terminal in their starting room via Include "terminal".
  (for ([pair (in-list (list (cons "blog-wiki" (blog:make-world-state))
                             (cons "corporate-wiki" (corp:make-world-state))
                             (cons "tiny-linkedin" (linkedin:make-world-state))
                             (cons "nsfw-catalog" (nsfw:make-world-state))
                             (cons "client-homepage" (client:make-world-state))
                             (cons "webapp-tutorial" (workshop:make-world-state))))])
    (define wid (car pair))
    (define st (cdr pair))
    (define term (world-get-thing st 'terminal))
    (check-not-false term (format "Missing Terminal from Include \"terminal\". in ~a" wid))
    (check-equal? (thing-inst-room-id term) (world-state-current-room st)
                  (format "Terminal should start in initial room of ~a" wid))
    (check-false (thing-inst-portable? term))))

(test-case "Lighter Fluid and lsl://world/leftys-bar Web links across all 6 sibling worlds"
  (define sibling-specs
    (list (cons "blog-wiki" (blog:make-world-state))
          (cons "tiny-linkedin" (linkedin:make-world-state))
          (cons "oregon-trail" (oregon:make-world-state))
          (cons "where-is-larry" (larry:make-world-state))
          (cons "chirper" (chirper:make-world-state))
          (cons "rss-reader" (rss:make-world-state))))
  (for ([pair (in-list sibling-specs)])
    (define wid (car pair))
    (define st (cdr pair))
    (define fluid (world-get-thing st 'lighter-fluid))
    (check-not-false fluid (format "Missing lighter-fluid in ~a" wid))
    (check-equal? (thing-inst-room-id fluid) (world-state-current-room st)
                  (format "lighter-fluid should start in initial room of ~a" wid))
    (define sc (build-scene-data st))
    (define wlinks (hash-ref sc "worldLinks" '()))
    (check-true (for/or ([wl (in-list wlinks)])
                  (and (equal? (hash-ref wl "thingId" #f) "lighter-fluid")
                       (equal? (hash-ref wl "worldId" #f) "leftys-bar")))
                (format "worldLinks missing leftys-bar return in ~a" wid))
    (define res (run-cmd st "use Lighter Fluid"))
    (check-true (action-result-ok? res) (format "Guest use Lighter Fluid failed in ~a" wid))
    (check-equal? (action-result-status res) 200)
    (check-true (for/or ([d (in-list (action-result-diffs res))])
                  (and (equal? (hash-ref d "type" #f) "teleport")
                       (equal? (hash-ref d "worldId" #f) "leftys-bar")))
                (format "use Lighter Fluid did not emit teleport diff in ~a" wid))
    (check-true (string-contains? (world-corpus st) "lsl://world/leftys-bar")
                (format "Missing lsl://world/leftys-bar Markdown link in ~a" wid))))

(test-case "blog-wiki.lsl Wave 2 DSL: Include auth/publishing, traits, offline owner badge, and 403 non-owner enforcement"
  (define src (file->string blog-lsl-path))
  (check-true (string-contains? src "Include \"auth\"."))
  (check-true (string-contains? src "Include \"publishing\"."))
  (check-true (string-contains? src "is publishable and versioned"))
  (check-true (string-contains? src "Allow "))

  (define s0 (blog:make-world-state))
  (define r-read (dispatch-http-intent s0 "GET" "/site/posts/racket-dispatch"))
  (check-true (action-result-ok? r-read))
  (check-equal? (action-result-status r-read) 200)

  (define r-unauth (dispatch-http-intent s0 "POST" "/site/posts" (hasheq 'title "Blocked")))
  (check-false (action-result-ok? r-unauth))
  (check-equal? (action-result-status r-unauth) 401)
  (check-equal? (hash-ref (action-result-unlock-hint r-unauth) "thingId" #f) "author-badge")

  ;; Offline single-player badge sets authenticated + owner
  (define s-badge (action-result-state (run-cmd s0 "use author badge")))
  (check-true (world-flag s-badge 'authenticated #f))
  (check-true (world-flag s-badge 'owner #f))
  (define r-drafts (dispatch-http-intent s-badge "GET" "/drafts"))
  (check-true (action-result-ok? r-drafts))
  (check-equal? (action-result-status r-drafts) 200)

  ;; Session-enforced ownership: alice owns her Post, bob gets 403, alice gets 200
  (define s-alice
    (world-set-flag
     (world-set-flag (world-set-flag s-badge 'session-auth-enforced #t)
                     'session-user-id "alice")
     'authenticated #t))
  (define r-alice-post
    (dispatch-http-intent s-alice
                          "POST"
                          "/site/posts"
                          (hasheq 'id "alice-post"
                                  'title "Alice Notes"
                                  'slug "alice-notes"
                                  'body "Authored by Alice."
                                  'published #t)))
  (check-true (action-result-ok? r-alice-post))
  (check-equal? (action-result-status r-alice-post) 201)
  (define s-created (action-result-state r-alice-post))
  (check-equal? (thing-inst-owner-id (world-get-thing s-created 'alice-post)) 'alice)

  (define s-bob (world-set-flag s-created 'session-user-id "bob"))
  (define r-bob-put
    (dispatch-http-intent s-bob "PUT" "/site/posts/alice-post" (hasheq 'title "Hijacked")))
  (check-false (action-result-ok? r-bob-put))
  (check-equal? (action-result-status r-bob-put) 403)

  (define r-bob-del (dispatch-http-intent s-bob "DELETE" "/site/posts/alice-post"))
  (check-false (action-result-ok? r-bob-del))
  (check-equal? (action-result-status r-bob-del) 403)

  (define r-alice-put
    (dispatch-http-intent s-created "PUT" "/site/posts/alice-post" (hasheq 'title "Alice Revised")))
  (check-true (action-result-ok? r-alice-put))
  (check-equal? (action-result-status r-alice-put) 200))

(test-case "tiny-linkedin.lsl Contact creation defaults to /rolodex while Grace Hopper stays in /lobby"
  (define s0 (linkedin:make-world-state))
  (define sc (build-scene-data s0))
  (define contact-meta
    (for/first ([ck (in-list (hash-ref sc "createKinds" '()))]
                #:when (equal? (hash-ref ck "kind" #f) "contact"))
      ck))
  (check-not-false contact-meta)
  (check-equal? (hash-ref contact-meta "defaultRoomId" #f) "contact-rolodex")
  (check-equal? (thing-inst-room-id (world-get-thing s0 'grace-hopper)) 'networking-lobby))

(test-case "GAP-01: chirper.lsl single-player Login Pass allows update/delete of own created Chirp (200) while preserving 403 on pre-seeded Chirps"
  (define s0 (chirper:make-world-state))
  (define s-auth (action-result-state (run-cmd s0 "use The Login Pass")))
  (check-true (world-flag s-auth 'authenticated #f))

  ;; Pre-seeded Hello Chirper remains 403 in single-player mode
  (define r-seed-upd
    (dispatch-http-intent s-auth
                          "PUT"
                          "/chirps/chirps/hello-chirper"
                          (hasheq 'title "Tampered")))
  (check-false (action-result-ok? r-seed-upd))
  (check-equal? (action-result-status r-seed-upd) 403)

  ;; Newly created Chirp gets owner-id 'player and can be updated & deleted
  (define r-create
    (execute-action s-auth
                    (action 'create 'chirp #f
                            (hasheq 'title "Local Player Chirp"
                                    'slug "local-player-chirp"
                                    'message "Single-player post."
                                    'posted-on "2026-12-07"))))
  (check-true (action-result-ok? r-create))
  (check-equal? (action-result-status r-create) 201)
  (define created-id
    (for/first ([d (in-list (action-result-diffs r-create))]
                #:when (equal? (hash-ref d "type" #f) "create"))
      (string->symbol (hash-ref d "id"))))
  (check-not-false created-id)
  (define s-created (action-result-state r-create))
  (check-equal? (thing-inst-owner-id (world-get-thing s-created created-id)) 'local-player)

  (define r-upd
    (execute-action s-created
                    (action 'update created-id #f (hasheq 'title "Edited Local Chirp"))))
  (check-true (action-result-ok? r-upd))
  (check-equal? (action-result-status r-upd) 200)

  (define r-del
    (execute-action (action-result-state r-upd)
                    (action 'delete created-id #f (hasheq))))
  (check-true (action-result-ok? r-del))
  (check-equal? (action-result-status r-del) 200)
  (check-false (world-get-thing (action-result-state r-del) created-id)))

(test-case "All 7 worlds pass desktop, 390x844 mobile min-44px, and (14%, 24%) center-separation hotspot geometry"
  (check-no-room-hotspot-overlap
   bar:world-spec
   (hash 'leftys-bar
         '(("thing:lefty" "thing:house-ale")
           ("thing:house-ale" "thing:velvet-martini"))))
  (for ([pair (in-list (list (cons "blog-wiki" blog:world-spec)
                             (cons "tiny-linkedin" linkedin:world-spec)
                             (cons "oregon-trail" oregon:world-spec)
                             (cons "where-is-larry" larry:world-spec)
                             (cons "chirper" chirper:world-spec)
                             (cons "rss-reader" rss:world-spec)))])
    (check-no-room-hotspot-overlap (cdr pair))))

(test-case "data->world-state reconciles newly added fixtures and poster props on legacy leftys-bar snapshots"
  (define s0 (bar:make-world-state))
  ;; Take ID Card so player state is mutated (in inventory + authenticated), then strip newly added fixtures
  (define r-take (run-cmd s0 "take ID Card"))
  (check-true (action-result-ok? r-take))
  (define r-flash (run-cmd (action-result-state r-take) "use ID Card"))
  (check-true (action-result-ok? r-flash))
  (define s-auth (action-result-state r-flash))
  (define snap (world-state->data s-auth))
  (define removed-ids
    '("powerbuilder-hawker"
      "os2-warp-ad"
      "thinking-machines-ad"
      "lotus-notes-ad"
      "os2-neon-billboard"
      "hot-soup"
      "powerbuilder-license"
      "lotus-license"
      "house-ale"))
  (define legacy-things
    (for/list ([td (in-list (hash-ref snap "things" '()))]
               #:unless (member (hash-ref td "id" "") removed-ids))
      (define tid (hash-ref td "id" ""))
      (cond
        [(string=? tid "powerbuilder-sign")
         (hash-set (hash-set td "description" "Old cardboard sign.")
                   "properties"
                   (hash))]
        [(string=? tid "elite-status-radio")
         (hash-set (hash-set (hash-set td "kind" "thing")
                             "portable" #t)
                   "description" "Old radio.")]
        [else td])))
  (define legacy-data (hash-set snap "things" legacy-things))
  (define restored (reconcile-state-fixtures (data->world-state bar:world-spec legacy-data)))

  ;; Preserves player state and keeps deleted mutable Drink absent
  (check-true (world-flag restored 'authenticated))
  (check-equal? (thing-inst-owner-id (world-get-thing restored 'id-card)) 'player)
  (check-false (world-get-thing restored 'house-ale))

  ;; Reconciles newly added PowerBuilder Hawker and talk interaction
  (define hawker (world-get-thing restored 'powerbuilder-hawker))
  (check-not-false hawker)
  (check-equal? (thing-inst-room-id hawker) 'back-alley)
  (define r-hawker (run-cmd restored "talk PowerBuilder Hawker"))
  (check-true (action-result-ok? r-hawker))
  (check-true (string-contains? (string-join (action-result-messages r-hawker) " ") "Hot Soup"))

  ;; Reconciles PowerBuilder Sign 3-line cardboard text and poster prop
  (define pb-sign (world-get-thing restored 'powerbuilder-sign))
  (check-not-false pb-sign)
  (check-equal? (hash-ref (thing-inst-properties pb-sign) 'poster #f)
                "./assets/posters/powerbuilder-sign.webp")
  (check-equal? (hash-ref (thing-inst-properties pb-sign) 'poster-gallery #f)
                "./assets/posters/powerbuilder-sign.webp,./assets/posters/powerbuilder-sign-back.webp")
  (check-true (string-contains? (thing-inst-description pb-sign)
                                "WILL TRADE GENUINE SYBASE POWERBUILDER 6.5 LICENSES FOR A WARM MEAL"))
  (check-true (string-contains? (thing-inst-description pb-sign)
                                "(No DataWindows were harmed in the making of this sign)"))
  (check-true (string-contains? (thing-inst-description pb-sign)
                                "Please help: My legacy client-server app didn't survive Y2K, and SAP won't return my calls."))

  ;; Reconciles alley/bar/VIP posters & gallery
  (check-equal? (hash-ref (thing-inst-properties (world-get-thing restored 'os2-warp-ad)) 'poster #f)
                "./assets/posters/os2-warp-ad.webp")
  (define tm-ad (world-get-thing restored 'thinking-machines-ad))
  (check-equal? (hash-ref (thing-inst-properties tm-ad) 'poster #f)
                "./assets/posters/thinking-machines-1.webp")
  (check-equal? (hash-ref (thing-inst-properties tm-ad) 'poster-gallery #f)
                "./assets/posters/thinking-machines-1.webp,./assets/posters/thinking-machines-2.webp,./assets/posters/thinking-machines-3.webp")
  (check-equal? (hash-ref (thing-inst-properties (world-get-thing restored 'lotus-notes-ad)) 'poster #f)
                "./assets/posters/lotus-notes-ad.webp")
  (check-equal? (hash-ref (thing-inst-properties (world-get-thing restored 'os2-neon-billboard)) 'poster #f)
                "./assets/posters/os2-neon-billboard.webp")

  ;; Upgrades Elite Status Radio to scenery and preserves Hal Bertram winner rulebook
  (define radio (world-get-thing restored 'elite-status-radio))
  (check-equal? (thing-inst-kind radio) 'scenery)
  (check-false (thing-inst-portable? radio))

  ;; Reconciles off-stage quest items so buying Hot Soup and trading for PowerBuilder License succeeds end-to-end
  (check-not-false (world-get-thing restored 'hot-soup))
  (check-not-false (world-get-thing restored 'powerbuilder-license))
  (check-not-false (world-get-thing restored 'lotus-license))
  (define r-west (run-cmd restored "go west"))
  (check-true (action-result-ok? r-west))
  (define r-soup (run-cmd (action-result-state r-west) "order Hot Soup"))
  (check-true (action-result-ok? r-soup))
  (define r-back (run-cmd (action-result-state r-soup) "go east"))
  (check-true (action-result-ok? r-back))
  (define r-trade (run-cmd (action-result-state r-back) "talk PowerBuilder Hawker"))
  (check-true (action-result-ok? r-trade))
  (check-equal? (thing-inst-owner-id (world-get-thing (action-result-state r-trade) 'powerbuilder-license))
                'player))
