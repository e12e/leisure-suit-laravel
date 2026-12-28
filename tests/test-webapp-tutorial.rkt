#lang racket/base

(require rackunit
         racket/list
         racket/match
         racket/string
         "../core/world.rkt"
         "../core/actions.rkt"
         "../core/rulebooks.rkt"
         "../core/parser.rkt"
         "../scripts/sync-tutorial-wiki.rkt"
         (prefix-in workshop: "../examples/webapp-tutorial.lsl"))

(define (run-cmd state text)
  (define parsed (parse-command state text))
  (check-pred parse-ok? parsed (format "Expected parse-ok for ~s, got ~s" text parsed))
  (execute-action state (parse-ok-action parsed)))

(define (room-hotspot-boxes r)
  (append
   (for/list ([(k hs) (in-hash (room-def-exit-hotspots r))])
     (list (format "exit:~a" k)
           (hotspot-def-x hs) (hotspot-def-y hs) (hotspot-def-w hs) (hotspot-def-h hs)))
   (for/list ([(k hs) (in-hash (room-def-hotspots r))])
     (list (symbol->string k)
           (hotspot-def-x hs) (hotspot-def-y hs) (hotspot-def-w hs) (hotspot-def-h hs)))))

(define (boxes-overlap? a b [pad 0])
  (match-define (list _ ax ay aw ah) a)
  (match-define (list _ bx by bw bh) b)
  (and (< ax (+ bx bw pad))
       (< bx (+ ax aw pad))
       (< ay (+ by bh pad))
       (< by (+ ay ah pad))))

(test-case "webapp-tutorial compiles with DokuWiki design, Comment model, 3 routes, and non-overlapping hotspots"
  (check-true (world-spec? workshop:world-spec))
  (check-equal? (world-spec-title workshop:world-spec) "LSL Web App Workshop")
  (check-equal? (world-spec-design workshop:world-spec) "dokuwiki")
  (check-equal? (world-spec-default-mode workshop:world-spec) "adventure")

  (check-true (world-kind-is-content? workshop:world-spec 'post))
  (check-true (world-kind-is-content? workshop:world-spec 'wikipage))
  (check-true (world-kind-is-content? workshop:world-spec 'comment))

  ;; Verify bundled 12-chapter tutorial handbook + index are published WikiPages in Wiki Stack
  (define s-init (workshop:make-world-state))
  (define wiki-slugs
    (for/list ([th (in-list (world-things-list s-init))]
               #:when (and (eq? (thing-inst-kind th) 'wikipage)
                           (eq? (thing-inst-room-id th) 'wiki-stack)
                           (hash-ref (thing-inst-properties th) 'published #f)))
      (hash-ref (thing-inst-properties th) 'slug "")))
  (for ([expected-slug (in-list '("tutorial-index"
                                  "chapter-00-quickstart-wiki"
                                  "chapter-01-installation"
                                  "chapter-02-lifecycle-rulebooks"
                                  "chapter-03-routing-middleware"
                                  "chapter-04-models-db-search"
                                  "chapter-05-frontend-modes-graphics"
                                  "chapter-06-auth-deployment"
                                  "chapter-07-testing"
                                  "chapter-08-rss-reader"
                                  "chapter-09-chirper"
                                  "chapter-10-blog-comments-rss"
                                  "chapter-11-nsfw-catalog"))])
    (check-true (and (member expected-slug wiki-slugs) #t)
                (format "Expected bundled tutorial wiki page slug ~a" expected-slug)))

  (for ([r (in-list (world-spec-rooms workshop:world-spec))])
    (define boxes (room-hotspot-boxes r))
    (for ([i (in-range (length boxes))])
      (for ([j (in-range (+ i 1) (length boxes))])
        (define a (list-ref boxes i))
        (define b (list-ref boxes j))
        (check-false (boxes-overlap? a b)
                     (format "Hotspot overlap in ~a: ~a vs ~a" (room-def-id r) a b))))))

(test-case "webapp-tutorial 4-step Grace mentor quest, Comment creation, RSS terminal, and rss-reader teleport"
  (define s0 (workshop:make-world-state))
  ;; Step 1 before auth
  (define r-talk1 (run-cmd s0 "talk Grace"))
  (check-true (action-result-ok? r-talk1))
  (check-true (string-contains? (car (action-result-messages r-talk1)) "Step 1"))

  ;; Guest post creation refused 401
  (define r-unauth-post (execute-action s0 (action 'create 'post #f (hasheq 'title "Locked" 'slug "locked" 'body "x"))))
  (check-false (action-result-ok? r-unauth-post))
  (check-equal? (action-result-status r-unauth-post) 401)

  ;; Unlock with Workshop Keycard
  (define r-key (run-cmd s0 "use Workshop Keycard"))
  (check-true (action-result-ok? r-key))
  (define s1 (action-result-state r-key))
  (check-true (world-flag s1 'authenticated #f))

  ;; Step 2 prompt + Post creation
  (define r-talk2 (run-cmd s1 "talk Grace"))
  (check-true (string-contains? (car (action-result-messages r-talk2)) "Step 2"))
  (define r-post (execute-action s1 (action 'create 'post #f (hasheq 'title "RSS Post" 'slug "rss-post" 'body "## Live" 'published #t))))
  (check-true (action-result-ok? r-post))
  (define s2 (action-result-state r-post))
  (check-true (world-flag s2 'post-created #f))

  ;; Step 3 prompt + Comment creation
  (define r-talk3 (run-cmd s2 "talk Grace"))
  (check-true (string-contains? (car (action-result-messages r-talk3)) "Step 3"))
  (define r-comment (execute-action s2 (action 'create 'comment #f (hasheq 'author "Ada" 'target-slug "hello-workshop" 'body "Tested reply." 'published #t))))
  (check-true (action-result-ok? r-comment))
  (define s3 (action-result-state r-comment))
  (check-true (world-flag s3 'comment-posted #f))

  ;; Step 4 prompt -> Syndication Press -> RSS Press Terminal (open-screen "modern") + Wire Reader Portal
  (define r-talk4 (run-cmd s3 "talk Grace"))
  (check-true (string-contains? (car (action-result-messages r-talk4)) "Step 4"))
  (define s-feed (action-result-state (run-cmd s3 "north")))
  (check-equal? (world-state-current-room s-feed) 'syndication-press)

  (define r-term (run-cmd s-feed "use RSS Press Terminal"))
  (check-true (action-result-ok? r-term))
  (define s4 (action-result-state r-term))
  (check-true (world-flag s4 'feed-checked #f))
  (check-true (for/or ([d (in-list (action-result-diffs r-term))])
                (and (equal? (hash-ref d "type" #f) "open-screen")
                     (equal? (hash-ref d "tab" #f) "modern"))))

  (define r-done (run-cmd s4 "use Wire Reader Portal"))
  (check-true (action-result-ok? r-done))
  (check-true (for/or ([d (in-list (action-result-diffs r-done))])
                (and (equal? (hash-ref d "type" #f) "teleport")
                     (equal? (hash-ref d "worldId" #f) "rss-reader")
                     (equal? (hash-ref d "roomRoute" #f) "/inbox")))))

(test-case "webapp-tutorial handbook WikiPages stay in sync with docs/tutorial/*.md"
  (check-true (check-tutorial-wiki-in-sync?)
              "examples/webapp-tutorial.lsl drifted from docs/tutorial/*.md; run racket scripts/sync-tutorial-wiki.rkt --write"))
