#lang racket/base

(require rackunit
         racket/file
         racket/list
         racket/runtime-path
         racket/string
         "../core/world.rkt"
         "../core/actions.rkt"
         "../core/rulebooks.rkt"
         "../core/parser.rkt"
         "../core/search.rkt"
         "../core/lsl-compiler.rkt"
         (prefix-in client: "../examples/client-homepage.lsl"))

(define-runtime-path client-lsl-path "../examples/client-homepage.lsl")

(define (run-cmd state text)
  (define parsed (parse-command state text))
  (check-pred parse-ok? parsed (format "Expected parse-ok for ~s, got ~s" text parsed))
  (execute-action state (parse-ok-action parsed)))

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

(define (check-no-room-hotspot-overlap spec)
  (for ([r (in-list (world-spec-rooms spec))])
    (define boxes (room-hotspot-boxes r))
    (for ([i (in-range (length boxes))])
      (for ([j (in-range (+ i 1) (length boxes))])
        (define a (list-ref boxes i))
        (define b (list-ref boxes j))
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
                            (room-def-id r) (car a) (car b) mdx mdy))))))

(test-case "client-homepage compiles via #lang lsl and compile-lsl-source with clean metadata, schema, and routes"
  (check-true (world-spec? client:world-spec))
  (check-equal? (world-spec-title client:world-spec) "Northwind Studio")
  (check-equal? (world-spec-subtitle client:world-spec) "Independent Design & Web Engineering")
  (check-equal? (world-spec-intro client:world-spec)
                "We design fast, accessible websites and digital products for small teams.")
  (check-equal? (world-spec-default-mode client:world-spec) "browse")
  (check-equal? (world-spec-default-scope client:world-spec) "all")
  (check-equal? (world-spec-theme client:world-spec) "editorial")
  (check-equal? (world-spec-map-title client:world-spec) "Site Pages")
  (check-equal? (world-spec-soundtrack client:world-spec) "pina-colada-cove")
  (check-equal? (world-spec-status-kinds client:world-spec) '(page service))

  (define src (file->string client-lsl-path))
  (check-false (string-contains? src "Lighter Fluid"))
  (check-false (string-contains? src "lsl://"))

  (define compiled (compile-lsl-source src))
  (check-true (lsl-compile-result-ok? compiled)
              (format "Compile errors: ~s" (lsl-compile-result-errors compiled)))
  (check-equal? (world-spec-title (lsl-compile-result-spec compiled)) "Northwind Studio")

  ;; Schema checks for Page and Service
  (check-true (world-kind-is-a? client:world-spec 'page 'content))
  (check-true (world-kind-is-content? client:world-spec 'page))
  (check-true (world-kind-is-a? client:world-spec 'service 'thing))
  (check-false (world-kind-is-content? client:world-spec 'service))

  (check-equal? (map prop-def-name (world-kind-properties client:world-spec 'page))
                '(title slug nav-label nav-order summary body published))
  (check-equal? (map prop-def-name (world-kind-properties client:world-spec 'service))
                '(title slug summary price-note link published))

  ;; Routes & motifs
  (define home-room (world-find-room-by-route client:world-spec "/studio"))
  (define services-room (world-find-room-by-route client:world-spec "/services"))
  (define about-room (world-find-room-by-route client:world-spec "/about"))
  (check-not-false home-room)
  (check-not-false services-room)
  (check-not-false about-room)
  (check-equal? (room-def-backdrop home-room) "motif:studio")
  (check-equal? (room-def-backdrop services-room) "motif:office")
  (check-equal? (room-def-backdrop about-room) "motif:archive"))

(test-case "client-homepage hotspot and exit geometry passes (14%, 24%) desktop & mobile separation in every room"
  (check-no-room-hotspot-overlap client:world-spec))

(test-case "client-homepage allows public browsing across /studio, /services, /about and enforces 401/403/422 guards and search"
  (define s0 (client:make-world-state))
  (check-equal? (world-state-current-room s0) 'home)
  (check-false (world-flag s0 'authenticated #f))

  ;; Open browsing across all three routes without auth
  (define r-services (run-cmd s0 "go east"))
  (check-true (action-result-ok? r-services))
  (check-equal? (action-result-status r-services) 200)
  (check-equal? (world-state-current-room (action-result-state r-services)) 'services)

  (define r-back-home (run-cmd (action-result-state r-services) "go west"))
  (check-true (action-result-ok? r-back-home))
  (check-equal? (world-state-current-room (action-result-state r-back-home)) 'home)

  (define r-about (run-cmd (action-result-state r-back-home) "go north"))
  (check-true (action-result-ok? r-about))
  (check-equal? (action-result-status r-about) 200)
  (check-equal? (world-state-current-room (action-result-state r-about)) 'about)

  ;; Unauthenticated mutations return 401 with Site Pass unlock hint
  (define denied-page-post
    (dispatch-http-intent s0
                          "POST"
                          "/studio/pages"
                          (hasheq 'title "FAQ"
                                  'slug "faq"
                                  'nav-label "FAQ"
                                  'nav-order 5
                                  'summary "Common client questions."
                                  'body "## FAQ\n\nAnswers."
                                  'published #t)))
  (check-false (action-result-ok? denied-page-post))
  (check-equal? (action-result-status denied-page-post) 401)
  (check-equal? (hash-ref (action-result-unlock-hint denied-page-post) "thingId" #f) "site-pass")

  (define denied-service-post
    (dispatch-http-intent s0
                          "POST"
                          "/services/services"
                          (hasheq 'title "Brand Refresh"
                                  'slug "brand-refresh"
                                  'summary "Typography and palette update."
                                  'price-note "$1,200 flat"
                                  'link "https://example.org/services/brand"
                                  'published #t)))
  (check-false (action-result-ok? denied-service-post))
  (check-equal? (action-result-status denied-service-post) 401)

  (define denied-page-put
    (dispatch-http-intent s0 "PUT" "/studio/pages/home-page" (hasheq 'title "Changed")))
  (check-false (action-result-ok? denied-page-put))
  (check-equal? (action-result-status denied-page-put) 401)

  (define denied-service-del
    (dispatch-http-intent s0 "DELETE" "/studio/services/website-design"))
  (check-false (action-result-ok? denied-service-del))
  (check-equal? (action-result-status denied-service-del) 401)

  ;; Local demo unlock via Site Pass
  (define r-pass (run-cmd s0 "use Site Pass"))
  (check-true (action-result-ok? r-pass))
  (define s-local (action-result-state r-pass))
  (check-true (world-flag s-local 'authenticated #f))
  (check-true (world-flag s-local 'owner #f))

  ;; 422 validation: missing required title & duplicate unique slug
  (define r-missing-title
    (dispatch-http-intent s-local
                          "POST"
                          "/studio/pages"
                          (hasheq 'slug "no-title" 'body "Missing title.")))
  (check-false (action-result-ok? r-missing-title))
  (check-equal? (action-result-status r-missing-title) 422)

  (define r-dup-page-slug
    (dispatch-http-intent s-local
                          "POST"
                          "/studio/pages"
                          (hasheq 'title "Duplicate Home"
                                  'slug "home"
                                  'nav-label "Dup"
                                  'nav-order 9
                                  'summary "Duplicate."
                                  'body "Duplicate slug."
                                  'published #t)))
  (check-false (action-result-ok? r-dup-page-slug))
  (check-equal? (action-result-status r-dup-page-slug) 422)
  (check-true (string-contains? (car (action-result-messages r-dup-page-slug)) "must be unique"))

  (define r-dup-service-slug
    (dispatch-http-intent s-local
                          "POST"
                          "/services/services"
                          (hasheq 'title "Duplicate Design"
                                  'slug "website-design"
                                  'summary "Duplicate service slug."
                                  'price-note "$100"
                                  'link "https://example.org/dup"
                                  'published #t)))
  (check-false (action-result-ok? r-dup-service-slug))
  (check-equal? (action-result-status r-dup-service-slug) 422)
  (check-true (string-contains? (car (action-result-messages r-dup-service-slug)) "must be unique"))

  ;; Session-enforced 403 ownership checks (alice vs bob)
  (define s-alice
    (world-set-flag
     (world-set-flag (world-set-flag s-local 'session-auth-enforced #t)
                     'session-user-id "alice")
     'authenticated #t))
  (define r-alice-page
    (dispatch-http-intent s-alice
                          "POST"
                          "/studio/pages"
                          (hasheq 'id "case-studies"
                                  'title "Case Studies"
                                  'slug "case-studies"
                                  'nav-label "Work"
                                  'nav-order 5
                                  'summary "Selected client launches."
                                  'body "## Case Studies\n\nRecent launches."
                                  'published #t)))
  (check-true (action-result-ok? r-alice-page))
  (check-equal? (action-result-status r-alice-page) 201)
  (define s-with-alice-page (action-result-state r-alice-page))
  (check-equal? (thing-inst-owner-id (world-get-thing s-with-alice-page 'case-studies)) 'alice)

  (define r-alice-svc
    (dispatch-http-intent s-with-alice-page
                          "POST"
                          "/services/services"
                          (hasheq 'id "design-sprint"
                                  'title "Design Sprint"
                                  'slug "design-sprint"
                                  'summary "One-week UX prototype."
                                  'price-note "$1,800 flat"
                                  'link "https://example.org/services/sprint"
                                  'published #t)))
  (check-true (action-result-ok? r-alice-svc))
  (check-equal? (action-result-status r-alice-svc) 201)
  (define s-created (action-result-state r-alice-svc))

  (define s-bob (world-set-flag s-created 'session-user-id "bob"))
  (define r-bob-page-put
    (dispatch-http-intent s-bob "PUT" "/studio/pages/case-studies" (hasheq 'title "Hijacked")))
  (check-false (action-result-ok? r-bob-page-put))
  (check-equal? (action-result-status r-bob-page-put) 403)

  (define r-bob-page-del
    (dispatch-http-intent s-bob "DELETE" "/studio/pages/case-studies"))
  (check-false (action-result-ok? r-bob-page-del))
  (check-equal? (action-result-status r-bob-page-del) 403)

  (define r-bob-svc-put
    (dispatch-http-intent s-bob "PUT" "/services/services/design-sprint" (hasheq 'title "Hijacked")))
  (check-false (action-result-ok? r-bob-svc-put))
  (check-equal? (action-result-status r-bob-svc-put) 403)

  (define r-bob-svc-del
    (dispatch-http-intent s-bob "DELETE" "/services/services/design-sprint"))
  (check-false (action-result-ok? r-bob-svc-del))
  (check-equal? (action-result-status r-bob-svc-del) 403)

  ;; Owner alice can update and delete
  (define r-alice-upd
    (dispatch-http-intent s-created "PUT" "/studio/pages/case-studies" (hasheq 'title "Selected Work")))
  (check-true (action-result-ok? r-alice-upd))
  (check-equal? (action-result-status r-alice-upd) 200)

  (define r-alice-del
    (dispatch-http-intent (action-result-state r-alice-upd) "DELETE" "/services/services/design-sprint"))
  (check-true (action-result-ok? r-alice-del))
  (check-equal? (action-result-status r-alice-del) 200)

  ;; search-world across Pages and Services
  (define page-hits (search-world s-created "Studio" 'page))
  (check-equal? (length page-hits) 4)
  (define service-hits (search-world s-created "Core Web Vitals" 'service))
  (check-equal? (length service-hits) 1))
